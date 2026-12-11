import { NextResponse } from "next/server";
import { apiContext, isDay, ok, todayIn } from "@/lib/dispatch/api";
import { runOut } from "@/lib/dispatch/api-format";
import { getPortalDrivers, getPortalRuns } from "@/lib/dispatch/portal-views";

/** GET /api/v1/dispatch/runs?workspace=&date=YYYY-MM-DD&state=&driver=<mdd> */
export async function GET(req: Request) {
  const ctx = await apiContext(req);
  if (ctx instanceof Response) return ctx;
  const p = ctx.url.searchParams;
  const date = p.get("date") ?? todayIn();
  if (!isDay(date)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  let driverId: string | undefined;
  const mdd = p.get("driver")?.trim();
  if (mdd) {
    const [d] = await getPortalDrivers(ctx.workspace.id, { mdds: [mdd] });
    if (!d?.driver?.id) return ok([], { count: 0, date });
    driverId = d.driver.id;
  }
  const rows = await getPortalRuns(ctx.workspace.id, date, { state: p.get("state")?.trim() || null, driverId });
  return ok(rows.map((r) => runOut(r, mdd ?? null)), { count: rows.length, date });
}
