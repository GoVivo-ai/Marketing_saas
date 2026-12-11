/**
 * Dispatch API (v1): read-only JSON over the roster and the portal data, for
 * Vivo's own tools. Auth is a personal API key (Settings → API access) or an
 * OAuth access token, as `Authorization: Bearer …`; `?workspace=<slug>` picks
 * the client. The same access rules as the Dispatch pages apply.
 */
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { resolveBearer, type McpPrincipal } from "@/lib/api-keys";
import { rateLimit } from "@/lib/rate-limit";
import { canUseDispatchRole, DEV_MODULES, getWorkspaceRole } from "@/lib/permissions";

export interface ApiContext {
  principal: McpPrincipal;
  workspace: { id: string; slug: string; name: string };
  url: URL;
}

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

const devPreview = () =>
  (process.env.DEV_PREVIEW_EMAILS ?? "victor@govivo.ai")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/** Authenticates the request and resolves the workspace; a Response means stop and return it. */
export async function apiContext(req: Request): Promise<ApiContext | NextResponse> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return fail(401, "Send a personal API key (Settings → API access) as `Authorization: Bearer <key>`.");
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!rateLimit(`dispatch-api-auth:${ip}`, 60, 15 * 60_000)) return fail(429, "Too many attempts. Try again later.");
  const principal = await resolveBearer(token);
  if (!principal) return fail(401, "Invalid, expired or revoked key.");
  if (!rateLimit(`dispatch-api:${principal.keyId}`, 120, 60_000)) return fail(429, "Over 120 requests a minute. Slow down.");

  const url = new URL(req.url);
  const slug = url.searchParams.get("workspace")?.trim();
  if (!slug) return fail(400, "Add ?workspace=<slug> (the client's workspace).");
  const [ws] = await db()
    .select({ id: schema.workspaces.id, slug: schema.workspaces.slug, name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .limit(1);
  if (!ws) return fail(404, `No workspace "${slug}".`);

  const allowed = DEV_MODULES.has("/dispatch")
    ? principal.role === "developer" && devPreview().includes(principal.email.toLowerCase())
    : canUseDispatchRole(principal.role, await getWorkspaceRole(principal.userId, ws.id));
  if (!allowed) return fail(403, "This key's user can't use Dispatch in that workspace.");
  return { principal, workspace: ws, url };
}

export const ok = (data: unknown, meta: Record<string, unknown> = {}) =>
  NextResponse.json({ data, ...meta }, { headers: { "cache-control": "no-store" } });

export const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function todayIn(tz = "America/Los_Angeles") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
