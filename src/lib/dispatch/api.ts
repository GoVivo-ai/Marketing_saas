/**
 * Dispatch API (v1): read-only JSON over the roster and the portal data, for
 * Vivo's own tools. Auth is a personal API key (Settings → API access) as
 * `Authorization: Bearer …`; `?workspace=<slug>` picks the client.
 *
 * It returns drivers' personal data in bulk, so it follows the strictest line
 * in the app (the one CSV export and MCP use for contact details): the key's
 * owner must be able to use Dispatch there AND be a platform admin or that
 * workspace's admin. OAuth tokens (issued to AI clients for marketing data)
 * are refused: their consent never covered Dispatch.
 */
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { resolveBearer, type McpPrincipal } from "@/lib/api-keys";
import { isRateLimited, rateLimit } from "@/lib/rate-limit";
import { canUseDispatchRole, DEV_MODULES, getWorkspaceRole, isPlatformAdmin } from "@/lib/permissions";

export interface ApiContext {
  principal: McpPrincipal;
  workspace: { id: string; slug: string; name: string };
  url: URL;
}

const fail = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

const devPreview = () =>
  (process.env.DEV_PREVIEW_EMAILS ?? "victor@govivo.ai")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/** Authenticates the request and resolves the workspace; a Response means stop and return it. */
const FAIL_MAX = 30;
const underFailLimit = (ip: string) => !isRateLimited(`dispatch-api-fail:${ip}`, FAIL_MAX);

/** Platform admins, or the workspace's own admin; never agency/operations staff. */
async function hasFullAccess(p: McpPrincipal, workspaceId: string) {
  if (isPlatformAdmin(p.role)) return true;
  if (p.role === "agency_member" || p.role === "operations") return false;
  return (await getWorkspaceRole(p.userId, workspaceId)) === "admin";
}

/** Authenticates the request and resolves the workspace; a Response means stop and return it. */
export async function apiContext(req: Request): Promise<ApiContext | NextResponse> {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  // Only failed attempts count against the address, so normal use never trips it.
  const failed = (status: number, error: string) => {
    rateLimit(`dispatch-api-fail:${ip}`, FAIL_MAX, 15 * 60_000);
    return fail(status, error);
  };
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return failed(401, "Send a personal API key (Settings → API access) as `Authorization: Bearer <key>`.");
  if (!underFailLimit(ip)) return fail(429, "Too many failed attempts. Try again later.");
  const principal = await resolveBearer(token);
  if (!principal) return failed(401, "Invalid, expired or revoked key.");
  if (principal.via !== "api_key") return failed(401, "This API takes personal API keys only (Settings → API access).");
  if (!rateLimit(`dispatch-api:${principal.keyId}`, 120, 60_000)) return fail(429, "Over 120 requests a minute. Slow down.");

  const url = new URL(req.url);
  const slug = url.searchParams.get("workspace")?.trim();
  if (!slug) return fail(400, "Add ?workspace=<slug> (the client's workspace).");
  const [ws] = await db()
    .select({ id: schema.workspaces.id, slug: schema.workspaces.slug, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(and(eq(schema.workspaces.slug, slug), eq(schema.workspaces.isActive, true)))
    .limit(1);
  // Same answer whether the workspace doesn't exist or the key can't see it.
  const denied = () => failed(403, `This key can't read workspace "${slug}".`);
  if (!ws) return denied();

  // While Dispatch is a dev module, the preview list opens the gate; the role still decides.
  const dispatch =
    (!DEV_MODULES.has("/dispatch") || devPreview().includes(principal.email.toLowerCase())) &&
    canUseDispatchRole(principal.role, await getWorkspaceRole(principal.userId, ws.id));
  if (!dispatch || !(await hasFullAccess(principal, ws.id))) return denied();
  return { principal, workspace: ws, url };
}

export const ok = (data: unknown, meta: Record<string, unknown> = {}) =>
  NextResponse.json({ data, ...meta }, { headers: { "cache-control": "no-store" } });

export const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function todayIn(tz = "America/Los_Angeles") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
