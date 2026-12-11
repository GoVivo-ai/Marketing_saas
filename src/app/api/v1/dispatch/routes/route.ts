import { apiContext, ok } from "@/lib/dispatch/api";
import { routeOut } from "@/lib/dispatch/api-format";
import { getPortalDrivers, getRoutes } from "@/lib/dispatch/portal-views";

/** GET /api/v1/dispatch/routes?workspace=&q=&unassigned=true&driver=<mdd>&ended=true — standing (accepted) routes. */
export async function GET(req: Request) {
  const ctx = await apiContext(req);
  if (ctx instanceof Response) return ctx;
  const p = ctx.url.searchParams;
  let driverId: string | undefined;
  const mdd = p.get("driver")?.trim();
  if (mdd) {
    const [d] = await getPortalDrivers(ctx.workspace.id, { mdds: [mdd] });
    if (!d?.driver?.id) return ok([], { count: 0 });
    driverId = d.driver.id;
  }
  const rows = await getRoutes(ctx.workspace.id, {
    status: "accepted",
    q: p.get("q")?.trim() || null,
    unassigned: p.get("unassigned") === "true",
    ended: p.get("ended") === "true",
    driverId,
  });
  return ok(rows.map((r) => routeOut(r.route, r.driverMdd)), { count: rows.length });
}
