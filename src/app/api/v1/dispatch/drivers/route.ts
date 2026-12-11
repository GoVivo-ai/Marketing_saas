import { apiContext, ok } from "@/lib/dispatch/api";
import { driverOut } from "@/lib/dispatch/api-format";
import { getPortalDrivers } from "@/lib/dispatch/portal-views";

/** GET /api/v1/dispatch/drivers?workspace=&eligible=true|false&q= */
export async function GET(req: Request) {
  const ctx = await apiContext(req);
  if (ctx instanceof Response) return ctx;
  const p = ctx.url.searchParams;
  const eligible = p.get("eligible") === "true" ? true : p.get("eligible") === "false" ? false : undefined;
  const rows = await getPortalDrivers(ctx.workspace.id, { eligible, q: p.get("q")?.trim() || null });
  return ok(rows.map((r) => driverOut(r.portal, r.driver)), { count: rows.length });
}
