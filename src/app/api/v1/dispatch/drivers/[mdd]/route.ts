import { NextResponse } from "next/server";
import { apiContext, ok, todayIn } from "@/lib/dispatch/api";
import { driverOut, routeOut, runOut } from "@/lib/dispatch/api-format";
import { getPortalDrivers, getPortalRuns, getRoutes } from "@/lib/dispatch/portal-views";

/** GET /api/v1/dispatch/drivers/{mdd}?workspace= — the driver, their standing routes and today's runs. */
export async function GET(req: Request, { params }: { params: Promise<{ mdd: string }> }) {
  const ctx = await apiContext(req);
  if (ctx instanceof Response) return ctx;
  const { mdd } = await params;
  const [row] = await getPortalDrivers(ctx.workspace.id, { mdds: [mdd] });
  if (!row) return NextResponse.json({ error: `No driver with MDD ${mdd} on the portal.` }, { status: 404 });
  const driverId = row.driver?.id ?? undefined;
  const [routes, runs] = driverId
    ? await Promise.all([
        getRoutes(ctx.workspace.id, { status: "accepted", driverId }),
        getPortalRuns(ctx.workspace.id, todayIn(), { driverId }),
      ])
    : [[], []];
  return ok({
    ...driverOut(row.portal, row.driver),
    routes: routes.map((r) => routeOut(r.route, r.driverMdd)),
    todaysRuns: runs.map((r) => runOut(r, mdd)),
  });
}
