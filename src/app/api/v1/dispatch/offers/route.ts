import { apiContext, ok } from "@/lib/dispatch/api";
import { routeOut } from "@/lib/dispatch/api-format";
import { getRoutes } from "@/lib/dispatch/portal-views";

/** GET /api/v1/dispatch/offers?workspace= — routes the portal is offering the provider right now. */
export async function GET(req: Request) {
  const ctx = await apiContext(req);
  if (ctx instanceof Response) return ctx;
  const rows = await getRoutes(ctx.workspace.id, { status: "open" });
  return ok(rows.map((r) => routeOut(r.route)), { count: rows.length });
}
