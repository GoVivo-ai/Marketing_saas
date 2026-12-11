import { createHash, randomBytes } from "node:crypto";
import {
  getRingCentralTokens,
  updateRingCentralAccessToken,
  clearRingCentralTokens,
  getRingCentralEnv,
  type RingCentralEnv,
} from "@/lib/settings";

/**
 * RingCentral connector — OAuth 2.0 (Authorization Code + PKCE), RingOut
 * (click-to-call) and SMS. Raw fetch, no SDK (mirrors the Meta connector).
 *
 * App-level config (env): RINGCENTRAL_CLIENT_ID, RINGCENTRAL_CLIENT_SECRET,
 * RINGCENTRAL_SERVER_URL (https://platform.ringcentral.com for production or
 * https://platform.devtest.ringcentral.com for sandbox).
 */

export class RingCentralNotConnectedError extends Error {
  constructor() {
    super("RingCentral is not connected");
    this.name = "RingCentralNotConnectedError";
  }
}

export class RingCentralError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RingCentralError";
  }
}

export class BadPhoneError extends Error {
  constructor(raw: string) {
    super(`Phone number is not in E.164 format: ${raw}`);
    this.name = "BadPhoneError";
  }
}

interface RcConfig {
  clientId: string;
  clientSecret: string;
  server: string;
}

const DEFAULT_SERVER: Record<RingCentralEnv, string> = {
  production: "https://platform.ringcentral.com",
  sandbox: "https://platform.devtest.ringcentral.com",
};

/** Resolve the credential set + server URL for the active environment. */
function envConfig(env: RingCentralEnv): RcConfig {
  if (env === "sandbox") {
    return {
      clientId: process.env.RINGCENTRAL_SANDBOX_CLIENT_ID ?? "",
      clientSecret: process.env.RINGCENTRAL_SANDBOX_CLIENT_SECRET ?? "",
      server: (
        process.env.RINGCENTRAL_SANDBOX_SERVER_URL ?? DEFAULT_SERVER.sandbox
      ).replace(/\/$/, ""),
    };
  }
  return {
    clientId: process.env.RINGCENTRAL_CLIENT_ID ?? "",
    clientSecret: process.env.RINGCENTRAL_CLIENT_SECRET ?? "",
    server: (
      process.env.RINGCENTRAL_SERVER_URL ?? DEFAULT_SERVER.production
    ).replace(/\/$/, ""),
  };
}

/** Active config, honoring the admin-global environment toggle. */
async function rcConfig(): Promise<RcConfig> {
  const cfg = envConfig(await getRingCentralEnv());
  if (!cfg.server) throw new RingCentralError("RingCentral server URL is not set");
  return cfg;
}

/**
 * Whether the active environment can start an OAuth connect.
 *
 * The secret is optional on purpose: a public (PKCE) app has none, and
 * requiring one here is what kept the "Connect RingCentral" button dark.
 */
export async function isRingCentralConfigured(): Promise<boolean> {
  const cfg = envConfig(await getRingCentralEnv());
  return Boolean(cfg.clientId && cfg.server);
}

const basicAuthHeader = (cfg: RcConfig) =>
  "Basic " +
  Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");

const b64url = (buf: Buffer) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// ── PKCE ───────────────────────────────────────────────────────────────────
export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function generateState(): string {
  return b64url(randomBytes(16));
}

// ── OAuth ────────────────────────────────────────────────────────────────────
export async function buildAuthorizeUrl(opts: {
  state: string;
  codeChallenge: string;
  redirectUri: string;
}): Promise<string> {
  const cfg = await rcConfig();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: opts.redirectUri,
    state: opts.state,
    code_challenge: opts.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${cfg.server}/restapi/oauth/authorize?${params.toString()}`;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_token_expires_in: number;
  owner_id?: string;
  token_type: string;
}

/**
 * Posts to the token endpoint, authenticating the client the way its type
 * allows.
 *
 * A confidential app proves itself with its secret over Basic auth. A public
 * one — the browser dialer's app is public, because a SPA cannot keep a
 * secret — has none, so it names itself in the body and leans on PKCE for
 * proof. Sending an empty Basic header for a public client is rejected, hence
 * the branch rather than a default.
 */
async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const cfg = await rcConfig();
  const publicClient = !cfg.clientSecret;
  const res = await fetch(`${cfg.server}/restapi/oauth/token`, {
    method: "POST",
    headers: {
      ...(publicClient ? {} : { Authorization: basicAuthHeader(cfg) }),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(
      publicClient ? { ...body, client_id: cfg.clientId } : body,
    ).toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new RingCentralError(`OAuth token error ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

export function exchangeCode(opts: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<TokenResponse> {
  return tokenRequest({
    grant_type: "authorization_code",
    code: opts.code,
    redirect_uri: opts.redirectUri,
    code_verifier: opts.codeVerifier,
  });
}

export function refreshTokens(refreshToken: string): Promise<TokenResponse> {
  return tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
}

// ── Authenticated API calls ──────────────────────────────────────────────────
async function apiFetch(
  path: string,
  accessToken: string,
  init?: RequestInit,
): Promise<unknown> {
  const cfg = await rcConfig();
  const res = await fetch(`${cfg.server}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new RingCentralError(`RingCentral ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

/** Picks the user's best "from" number (prefer SMS+voice capable). */
export async function fetchPrimaryNumber(
  accessToken: string,
): Promise<{ phoneNumber: string; smsCapable: boolean } | null> {
  const data = (await apiFetch(
    "/restapi/v1.0/account/~/extension/~/phone-number?perPage=100",
    accessToken,
  )) as {
    records?: { phoneNumber?: string; features?: string[]; usageType?: string }[];
  };
  const records = (data.records ?? []).filter((r) => r.phoneNumber);
  if (records.length === 0) return null;
  const smsNumber = records.find((r) => r.features?.includes("SmsSender"));
  const direct =
    records.find((r) => r.usageType === "DirectNumber") ?? records[0];
  const chosen = smsNumber ?? direct;
  return {
    phoneNumber: chosen.phoneNumber!,
    smsCapable: Boolean(chosen.features?.includes("SmsSender")),
  };
}

/**
 * Returns a valid access token for the user, refreshing+persisting it when the
 * current one is expired. Throws RingCentralNotConnectedError if unrecoverable.
 */
async function getValidAccessToken(
  userId: string,
): Promise<{ accessToken: string; fromNumber: string | null }> {
  const tokens = await getRingCentralTokens(userId);
  if (!tokens) throw new RingCentralNotConnectedError();

  const skewMs = 60_000;
  if (tokens.expiresAt && tokens.expiresAt.getTime() - skewMs > Date.now()) {
    return { accessToken: tokens.accessToken, fromNumber: tokens.fromNumber };
  }

  if (tokens.refreshExpiresAt && tokens.refreshExpiresAt.getTime() <= Date.now()) {
    await clearRingCentralTokens(userId);
    throw new RingCentralNotConnectedError();
  }

  try {
    const res = await refreshTokens(tokens.refreshToken);
    await updateRingCentralAccessToken(userId, {
      accessToken: res.access_token,
      refreshToken: res.refresh_token,
      expiresInSec: res.expires_in,
      refreshExpiresInSec: res.refresh_token_expires_in,
    });
    return { accessToken: res.access_token, fromNumber: tokens.fromNumber };
  } catch {
    await clearRingCentralTokens(userId);
    throw new RingCentralNotConnectedError();
  }
}

/** Strip formatting; require a leading "+" and 6–15 digits (assume E.164 input). */
export function normalizeE164(raw: string): string {
  const cleaned = raw.replace(/[\s\-().]/g, "");
  if (!/^\+\d{6,15}$/.test(cleaned)) throw new BadPhoneError(raw);
  return cleaned;
}

// ── Actions ──────────────────────────────────────────────────────────────────

/** Click-to-call: rings the user's own RC number first, then dials the lead. */
export async function ringOut(
  userId: string,
  to: string,
): Promise<{ id: string; status: unknown }> {
  const { accessToken, fromNumber } = await getValidAccessToken(userId);
  if (!fromNumber)
    throw new RingCentralError("No RingCentral number is set on your account");
  const res = (await apiFetch(
    "/restapi/v1.0/account/~/extension/~/ring-out",
    accessToken,
    {
      method: "POST",
      body: JSON.stringify({
        from: { phoneNumber: fromNumber },
        to: { phoneNumber: to },
        playPrompt: false,
      }),
    },
  )) as { id: string; status: unknown };
  return res;
}

/** One voice call from the user's RingCentral extension call log. */
// ── JWT (server-to-server) ─────────────────────────────────────────────────

/**
 * Exchanges the app's JWT credential for an access token.
 *
 * The per-user OAuth flow above needs a human to click "connect" and hands
 * back a refresh token that expires if it goes unused — fine for an agent
 * dialling, wrong for a nightly job that must never silently stop. A JWT
 * credential is issued once against an admin extension and never expires, so
 * the account-level call log sync authenticates on its own.
 *
 * The token it returns is short-lived and not worth storing: each sync run
 * asks for a fresh one.
 */
export async function jwtAccessToken(): Promise<string> {
  const assertion = process.env.RINGCENTRAL_JWT;
  if (!assertion) throw new RingCentralNotConnectedError();
  const { access_token } = await tokenRequest({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  return access_token;
}

/** Whether this deployment can talk to RingCentral without a connected user. */
export async function isAccountSyncConfigured(): Promise<boolean> {
  return Boolean(process.env.RINGCENTRAL_JWT) && (await isRingCentralConfigured());
}

export interface RcExtension {
  id: string;
  extensionNumber: string | null;
  name: string | null;
  email: string | null;
  type: string | null;
  status: string | null;
}

/** Every extension on the account — the directory the call log's ids point into. */
export async function fetchAccountExtensions(
  accessToken: string,
): Promise<RcExtension[]> {
  const cfg = await rcConfig();
  const out: RcExtension[] = [];
  let url: string | null =
    `${cfg.server}/restapi/v1.0/account/~/extension?perPage=250`;
  for (let page = 0; url && page < 20; page++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new RingCentralError(
        `Extensions ${res.status}: ${text.slice(0, 300)}`,
      );
    }
    const data = (await res.json()) as {
      records?: {
        id?: number | string;
        extensionNumber?: string;
        name?: string;
        contact?: { email?: string; firstName?: string; lastName?: string };
        type?: string;
        status?: string;
      }[];
      navigation?: { nextPage?: { uri?: string } };
    };
    for (const r of data.records ?? []) {
      if (r.id == null) continue;
      out.push({
        id: String(r.id),
        extensionNumber: r.extensionNumber ?? null,
        name:
          r.name ||
          [r.contact?.firstName, r.contact?.lastName].filter(Boolean).join(" ") ||
          null,
        email: r.contact?.email ?? null,
        type: r.type ?? null,
        status: r.status ?? null,
      });
    }
    url = data.navigation?.nextPage?.uri ?? null;
  }
  return out;
}

export interface RcAccountCallLogRecord extends RcCallLogRecord {
  /** Which extension placed or received the call — how a row finds its agent. */
  extensionId: string | null;
}

/**
 * The whole company's call log, not one extension's.
 *
 * This is the endpoint that closes the gap the widget leaves: it reports every
 * call RingCentral saw, including the ones an agent made from the desk phone or
 * the mobile app, which never touch the browser. Needs the app to hold
 * ReadCallLog and the JWT's extension to be an account admin.
 */
export async function fetchAccountCallLog(
  accessToken: string,
  opts: { dateFrom: Date; dateTo?: Date },
): Promise<RcAccountCallLogRecord[]> {
  const cfg = await rcConfig();
  const params = new URLSearchParams({
    view: "Simple",
    type: "Voice",
    perPage: "1000",
    dateFrom: opts.dateFrom.toISOString(),
  });
  if (opts.dateTo) params.set("dateTo", opts.dateTo.toISOString());

  const out: RcAccountCallLogRecord[] = [];
  let url: string | null =
    `${cfg.server}/restapi/v1.0/account/~/call-log?${params.toString()}`;
  // Hard page cap so a pathological navigation loop can't hang the sync.
  for (let page = 0; url && page < 100; page++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new RingCentralError(
        `Account call log ${res.status}: ${text.slice(0, 300)}`,
      );
    }
    const data = (await res.json()) as RcCallLogPage & {
      records?: { extension?: { id?: number | string } }[];
    };
    for (const r of (data.records ?? []) as (NonNullable<
      RcCallLogPage["records"]
    >[number] & { extension?: { id?: number | string } })[]) {
      if (!r.id || !r.startTime) continue;
      out.push({
        // Same key the widget reports, so both writers land on one row.
        id: r.telephonySessionId ?? r.id,
        direction: r.direction ?? null,
        from: r.from?.phoneNumber ?? r.from?.extensionNumber ?? null,
        to: r.to?.phoneNumber ?? r.to?.extensionNumber ?? null,
        startTime: new Date(r.startTime),
        durationSec: r.duration ?? 0,
        result: r.result ?? null,
        extensionId: r.extension?.id != null ? String(r.extension.id) : null,
      });
    }
    url = data.navigation?.nextPage?.uri ?? null;
  }
  return out;
}

export interface RcCallLogRecord {
  id: string;
  direction: string | null; // "Inbound" | "Outbound"
  from: string | null;
  to: string | null;
  startTime: Date;
  durationSec: number;
  result: string | null; // "Call connected" | "Missed" | "Voicemail" | …
}

interface RcCallLogPage {
  records?: {
    id?: string;
    telephonySessionId?: string;
    direction?: string;
    from?: { phoneNumber?: string; extensionNumber?: string };
    to?: { phoneNumber?: string; extensionNumber?: string };
    startTime?: string;
    duration?: number;
    result?: string;
  }[];
  navigation?: { nextPage?: { uri?: string } };
}

/**
 * Fetches the user's voice call log since `dateFrom`, following pagination.
 * Uses view=Simple (no recordings/legs) — enough for duration + result.
 */
export async function fetchCallLog(
  userId: string,
  opts: { dateFrom: Date; dateTo?: Date },
): Promise<RcCallLogRecord[]> {
  const { accessToken } = await getValidAccessToken(userId);
  const cfg = await rcConfig();
  const params = new URLSearchParams({
    view: "Simple",
    type: "Voice",
    perPage: "250",
    dateFrom: opts.dateFrom.toISOString(),
  });
  if (opts.dateTo) params.set("dateTo", opts.dateTo.toISOString());

  const out: RcCallLogRecord[] = [];
  let url: string | null =
    `${cfg.server}/restapi/v1.0/account/~/extension/~/call-log?${params.toString()}`;
  // Hard page cap so a pathological navigation loop can't hang the sync.
  for (let page = 0; url && page < 20; page++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new RingCentralError(
        `Call log ${res.status}: ${text.slice(0, 300)}`,
      );
    }
    const data = (await res.json()) as RcCallLogPage;
    for (const r of data.records ?? []) {
      if (!r.id || !r.startTime) continue;
      out.push({
        // Prefer the telephony session id: the widget's client-side capture
        // reports the same value, so both sources dedupe onto one row.
        id: r.telephonySessionId ?? r.id,
        direction: r.direction ?? null,
        from: r.from?.phoneNumber ?? r.from?.extensionNumber ?? null,
        to: r.to?.phoneNumber ?? r.to?.extensionNumber ?? null,
        startTime: new Date(r.startTime),
        durationSec: r.duration ?? 0,
        result: r.result ?? null,
      });
    }
    url = data.navigation?.nextPage?.uri ?? null;
  }
  return out;
}

// ── WebRTC softphone ───────────────────────────────────────────────────────

/** Exactly the shape `ringcentral-web-phone` wants as its `sipInfo`. */
export interface SipProvision {
  transport: string;
  domain: string;
  outboundProxy: string;
  /** Fallback proxy — the SDK fails over to it when the primary drops. */
  outboundProxyBackup: string;
  /** For NAT traversal; without them audio dies behind some networks. */
  stunServers: string[];
  username: string;
  authorizationId: string;
  password: string;
  /** The extension this registration belongs to, for display. */
  extensionNumber: string | null;
}

/**
 * SIP credentials for a browser softphone.
 *
 * RingCentral hands these out per registration, not per user, so they are
 * fetched fresh each time a phone comes up rather than stored. Requires the
 * app's VoIP Calling permission. Registering the same extension twice takes
 * the earlier registration down, which is why the dialer must own this and
 * the embedded widget cannot be running at the same time.
 */
export async function sipProvision(userId: string): Promise<SipProvision> {
  const { accessToken } = await getValidAccessToken(userId);
  const data = (await apiFetch("/restapi/v1.0/client-info/sip-provision", accessToken, {
    method: "POST",
    body: JSON.stringify({ sipInfo: [{ transport: "WSS" }] }),
  })) as {
    sipInfo?: {
      transport?: string;
      domain?: string;
      outboundProxy?: string;
      outboundProxyBackup?: string;
      stunServers?: string[];
      username?: string;
      authorizationId?: string;
      password?: string;
    }[];
    device?: { extension?: { extensionNumber?: string } };
  };

  const sip = data.sipInfo?.[0];
  if (!sip?.username || !sip.password || !sip.domain) {
    throw new RingCentralError("SIP provisioning returned no usable credentials");
  }
  return {
    transport: sip.transport ?? "WSS",
    domain: sip.domain,
    outboundProxy: sip.outboundProxy ?? "",
    outboundProxyBackup: sip.outboundProxyBackup ?? "",
    username: sip.username,
    authorizationId: sip.authorizationId ?? "",
    password: sip.password,
    stunServers: sip.stunServers ?? [],
    extensionNumber: data.device?.extension?.extensionNumber ?? null,
  };
}

export async function sendSms(
  userId: string,
  to: string,
  text: string,
): Promise<{ id: string }> {
  const { accessToken, fromNumber } = await getValidAccessToken(userId);
  if (!fromNumber)
    throw new RingCentralError("No RingCentral number is set on your account");
  const res = (await apiFetch(
    "/restapi/v1.0/account/~/extension/~/sms",
    accessToken,
    {
      method: "POST",
      body: JSON.stringify({
        from: { phoneNumber: fromNumber },
        to: [{ phoneNumber: to }],
        text,
      }),
    },
  )) as { id: string };
  return res;
}

// ── SMS history (message store) ──────────────────────────────────────────

export interface RcSmsMessage {
  id: string;
  direction: "inbound" | "outbound";
  at: string;
  text: string;
  status: string | null;
  /** The extension whose message store held it ("~" = the token's own). */
  extensionId: string;
}

/** The RingCentral app lacks the ReadMessages permission. */
export class RingCentralPermissionError extends RingCentralError {
  constructor() {
    super("The RingCentral app needs the ReadMessages permission to show text history.");
    this.name = "RingCentralPermissionError";
  }
}

/**
 * Texts sent to and received from one number in one extension's message
 * store. The message store defaults to the last 24 hours, so the window is
 * always explicit.
 */
async function fetchSmsWithNumber(
  accessToken: string,
  extensionId: string,
  phoneNumber: string,
  dateFrom: Date,
): Promise<RcSmsMessage[]> {
  const cfg = await rcConfig();
  const out: RcSmsMessage[] = [];
  const params = new URLSearchParams({
    messageType: "SMS",
    phoneNumber,
    dateFrom: dateFrom.toISOString(),
    perPage: "100",
  });
  let url: string | null =
    `${cfg.server}/restapi/v1.0/account/~/extension/${encodeURIComponent(extensionId)}/message-store?${params}`;
  for (let page = 0; url && page < 3; page++) {
    const res: Response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const text = await res.text();
      if (res.status === 403) throw new RingCentralPermissionError();
      throw new RingCentralError(`Message store ${res.status}: ${text.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      records?: {
        id?: number | string;
        direction?: string;
        creationTime?: string;
        subject?: string;
        messageStatus?: string;
      }[];
      navigation?: { nextPage?: { uri?: string } };
    };
    for (const r of data.records ?? []) {
      if (r.id == null || !r.creationTime) continue;
      out.push({
        id: String(r.id),
        direction: r.direction === "Inbound" ? "inbound" : "outbound",
        at: r.creationTime,
        text: r.subject ?? "",
        status: r.messageStatus ?? null,
        extensionId,
      });
    }
    url = data.navigation?.nextPage?.uri ?? null;
  }
  return out;
}

/**
 * Texts with one number in the given extensions, oldest first, through the
 * account credential (an admin JWT). Callers pass only extensions the viewer
 * may see. With none given, every enabled user extension on the account is
 * read — for account-level tools only, never for an agent's view.
 */
export async function smsHistoryForTeam(
  phoneNumber: string,
  dateFrom: Date,
  extensionIds: string[],
): Promise<{ messages: RcSmsMessage[]; unreadable: number; names: Map<string, string> }> {
  const names = new Map<string, string>();
  const token = await jwtAccessToken();
  let ids = extensionIds;
  if (ids.length === 0) {
    const all = await fetchAccountExtensions(token);
    const users = all.filter(
      (e) => (e.type ?? "User") === "User" && (e.status ?? "Enabled") === "Enabled",
    );
    for (const e of users) if (e.name) names.set(e.id, e.name);
    ids = users.map((e) => e.id);
  }
  const results: RcSmsMessage[][] = [];
  let unreadable = 0;
  let lastError: unknown = null;
  const queue = [...new Set(ids)];
  const worker = async () => {
    for (let ext = queue.shift(); ext; ext = queue.shift()) {
      try {
        results.push(await fetchSmsWithNumber(token, ext, phoneNumber, dateFrom));
      } catch (err) {
        unreadable++;
        lastError = err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
  // Every extension refused: report why rather than an empty history.
  if (results.length === 0 && lastError) throw lastError;
  const byId = new Map<string, RcSmsMessage>();
  for (const m of results.flat()) byId.set(m.id, m);
  const messages = [...byId.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { messages, unreadable, names };
}

/** The viewer's own texts with one number, through their own connection. */
export async function smsHistoryForNumber(
  userId: string,
  phoneNumber: string,
  dateFrom: Date,
): Promise<RcSmsMessage[]> {
  const { accessToken } = await getValidAccessToken(userId);
  const messages = await fetchSmsWithNumber(accessToken, "~", phoneNumber, dateFrom);
  return messages.sort((a, b) => a.at.localeCompare(b.at));
}
/**
 * A usable access token for a teammate, or null — never disconnecting them.
 *
 * getValidAccessToken() clears an agent's connection when a refresh fails,
 * which is right for the agent's own action but not for a colleague merely
 * opening a lead: a passing failure here must not log someone else out.
 */
async function teammateAccessToken(userId: string): Promise<string | null> {
  const tokens = await getRingCentralTokens(userId);
  if (!tokens) return null;
  const skewMs = 60_000;
  if (tokens.expiresAt && tokens.expiresAt.getTime() - skewMs > Date.now())
    return tokens.accessToken;
  if (tokens.refreshExpiresAt && tokens.refreshExpiresAt.getTime() <= Date.now()) return null;
  try {
    const res = await refreshTokens(tokens.refreshToken);
    await updateRingCentralAccessToken(userId, {
      accessToken: res.access_token,
      refreshToken: res.refresh_token,
      expiresInSec: res.expires_in,
      refreshExpiresInSec: res.refresh_token_expires_in,
    });
    return res.access_token;
  } catch {
    return null;
  }
}

/**
 * Token and number for an automation that sends as a teammate (the dispatch
 * line). Same rule as teammateAccessToken — a failed refresh never
 * disconnects the person — but it says why, so the automation can show it.
 */
export async function automationAccessToken(
  userId: string,
): Promise<{ accessToken: string; fromNumber: string | null }> {
  const tokens = await getRingCentralTokens(userId);
  if (!tokens) throw new RingCentralNotConnectedError();
  const token = await teammateAccessToken(userId);
  if (!token) throw new RingCentralError("The line's RingCentral connection expired — reconnect it in Settings.");
  return { accessToken: token, fromNumber: tokens.fromNumber };
}

/** A raw authenticated call, for callers that need the status or a multipart body. */
export async function rcRaw(accessToken: string, path: string, init?: RequestInit): Promise<Response> {
  const cfg = await rcConfig();
  const url = path.startsWith("http") ? path : `${cfg.server}${path}`;
  return fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, ...(init?.headers ?? {}) },
  });
}

/**
 * Texts with one number across the agents who connected RingCentral in the
 * platform, each read from that agent's own extension with the agent's own
 * connection — the way to see a team's history without an account-level
 * credential. `unreadable` counts agents whose connection couldn't be used.
 */
export async function smsHistoryAcrossAgents(
  agentIds: string[],
  phoneNumber: string,
  dateFrom: Date,
): Promise<{ messages: (RcSmsMessage & { userId: string })[]; unreadable: number }> {
  const results: (RcSmsMessage & { userId: string })[][] = [];
  let unreadable = 0;
  let permissionDenied = 0;
  const queue = [...new Set(agentIds)];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        const token = await teammateAccessToken(id);
        if (!token) {
          unreadable++;
          continue;
        }
        const msgs = await fetchSmsWithNumber(token, "~", phoneNumber, dateFrom);
        results.push(msgs.map((m) => ({ ...m, userId: id })));
      } catch (err) {
        unreadable++;
        if (err instanceof RingCentralPermissionError) permissionDenied++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
  if (results.length === 0 && permissionDenied > 0) throw new RingCentralPermissionError();
  const byId = new Map<string, RcSmsMessage & { userId: string }>();
  for (const m of results.flat()) byId.set(m.id, m);
  return {
    messages: [...byId.values()].sort((a, b) => a.at.localeCompare(b.at)),
    unreadable,
  };
}
