import {
  automationAccessToken,
  rcRaw,
  RingCentralError,
  RingCentralPermissionError,
} from "@/lib/integrations/ringcentral";
import { MAX_SMS_CHARS } from "./text";

/**
 * The dispatch line: one teammate's RingCentral connection, used by the
 * automations to send, read what arrives and post to the team chat.
 */
export interface Line {
  accessToken: string;
  phone: string;
}

export class LineError extends Error {
  /** 429 / 5xx: worth retrying on a later tick. */
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "LineError";
  }
}

export async function openLine(senderUserId: string | null): Promise<Line> {
  if (!senderUserId) throw new LineError("No sending line is set — pick one in Messaging settings.");
  try {
    const { accessToken, fromNumber } = await automationAccessToken(senderUserId);
    if (!fromNumber) throw new LineError("The sending line's RingCentral account has no number.");
    return { accessToken, phone: fromNumber };
  } catch (err) {
    if (err instanceof LineError) throw err;
    if (err instanceof RingCentralError) throw new LineError(err.message);
    throw new LineError("The sending line isn't connected to RingCentral.");
  }
}

async function failure(res: Response, what: string): Promise<LineError> {
  const text = (await res.text()).slice(0, 300);
  let detail = text;
  try {
    const j = JSON.parse(text) as { message?: string; errors?: { message?: string }[] };
    detail = j.errors?.[0]?.message ?? j.message ?? text;
  } catch {
    /* not JSON */
  }
  if (res.status === 403) return new LineError(`${what}: RingCentral refused (permission missing) — ${detail}`);
  return new LineError(`${what}: RingCentral ${res.status} — ${detail}`, res.status === 429 || res.status >= 500);
}

export async function sendSms(line: Line, to: string, text: string): Promise<string> {
  const res = await rcRaw(line.accessToken, "/restapi/v1.0/account/~/extension/~/sms", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      from: { phoneNumber: line.phone },
      to: [{ phoneNumber: to }],
      text: text.slice(0, MAX_SMS_CHARS),
    }),
  });
  if (!res.ok) throw await failure(res, "Text not sent");
  const j = (await res.json()) as { id?: number | string };
  return String(j.id ?? "");
}

/**
 * MMS: the /sms endpoint with a multipart/mixed body — the JSON message, then
 * the file. Same shape the old bot used in production for PDFs and images.
 */
export async function sendMms(
  line: Line,
  to: string,
  text: string,
  file: { name: string; type: string; base64: string },
): Promise<string> {
  const boundary = `Boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const json = JSON.stringify({
    from: { phoneNumber: line.phone },
    to: [{ phoneNumber: to }],
    text: text.slice(0, MAX_SMS_CHARS),
  });
  const safeName = file.name.replace(/["\r\n]/g, "");
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}\r\n`),
    Buffer.from(
      `--${boundary}\r\nContent-Type: ${file.type}\r\nContent-Disposition: attachment; filename="${safeName}"\r\n\r\n`,
    ),
    Buffer.from(file.base64, "base64"),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await rcRaw(line.accessToken, "/restapi/v1.0/account/~/extension/~/sms", {
    method: "POST",
    headers: { "Content-Type": `multipart/mixed; boundary=${boundary}`, Accept: "application/json" },
    body,
  });
  if (!res.ok) throw await failure(res, "MMS not sent");
  const j = (await res.json()) as { id?: number | string };
  return String(j.id ?? "");
}

export async function postToChat(line: Line, chatId: string, text: string): Promise<string> {
  const res = await rcRaw(line.accessToken, `/team-messaging/v1/chats/${encodeURIComponent(chatId)}/posts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw await failure(res, "Chat post failed");
  const j = (await res.json()) as { id?: string };
  return String(j.id ?? "");
}

export interface LineText {
  id: string;
  direction: "in" | "out";
  /** The other party. */
  phone: string;
  at: Date;
  text: string;
}

/** Texts on the line since `since`, both directions, oldest first. */
export async function fetchLineTexts(line: Line, since: Date): Promise<LineText[]> {
  const params = new URLSearchParams({
    messageType: "SMS",
    dateFrom: since.toISOString(),
    perPage: "250",
  });
  let url: string | null = `/restapi/v1.0/account/~/extension/~/message-store?${params}`;
  const out: LineText[] = [];
  for (let page = 0; url && page < 8; page++) {
    const res: Response = await rcRaw(line.accessToken, url, { headers: { Accept: "application/json" } });
    if (res.status === 403) throw new RingCentralPermissionError();
    if (!res.ok) throw await failure(res, "Reading the line's texts");
    const data = (await res.json()) as {
      records?: {
        id?: number | string;
        direction?: string;
        creationTime?: string;
        subject?: string;
        from?: { phoneNumber?: string };
        to?: { phoneNumber?: string }[];
      }[];
      navigation?: { nextPage?: { uri?: string } };
    };
    for (const r of data.records ?? []) {
      if (r.id == null || !r.creationTime) continue;
      const inbound = r.direction === "Inbound";
      const phone = inbound ? r.from?.phoneNumber : r.to?.[0]?.phoneNumber;
      if (!phone) continue;
      out.push({
        id: String(r.id),
        direction: inbound ? "in" : "out",
        phone,
        at: new Date(r.creationTime),
        text: r.subject ?? "",
      });
    }
    url = data.navigation?.nextPage?.uri ?? null;
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export interface MissedCall {
  id: string;
  from: string;
  at: Date;
  result: string;
}

const MISSED = new Set(["missed", "voicemail", "hang up", "abandoned"]);

/** Inbound calls to the line that nobody picked up, since `since`. */
export async function fetchMissedCalls(line: Line, since: Date): Promise<MissedCall[]> {
  const params = new URLSearchParams({
    view: "Simple",
    type: "Voice",
    direction: "Inbound",
    perPage: "250",
    dateFrom: since.toISOString(),
  });
  const res = await rcRaw(line.accessToken, `/restapi/v1.0/account/~/extension/~/call-log?${params}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw await failure(res, "Reading the line's calls");
  const data = (await res.json()) as {
    records?: {
      id?: string;
      telephonySessionId?: string;
      startTime?: string;
      result?: string;
      from?: { phoneNumber?: string };
    }[];
  };
  return (data.records ?? [])
    .filter((r) => r.startTime && r.from?.phoneNumber && MISSED.has((r.result ?? "").toLowerCase()))
    .map((r) => ({
      id: String(r.telephonySessionId ?? r.id),
      from: r.from!.phoneNumber!,
      at: new Date(r.startTime!),
      result: r.result!,
    }));
}
