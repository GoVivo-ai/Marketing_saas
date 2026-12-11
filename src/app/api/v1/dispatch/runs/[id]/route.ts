import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { apiContext, isDay, ok, todayIn } from "@/lib/dispatch/api";
import { runOut } from "@/lib/dispatch/api-format";

/** GET /api/v1/dispatch/runs/{id}?workspace=&date= — one run (the portal's vehicle-run id). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req);
  if (ctx instanceof Response) return ctx;
  const id = Number((await params).id);
  const date = ctx.url.searchParams.get("date") ?? todayIn();
  if (!Number.isInteger(id) || !isDay(date)) return NextResponse.json({ error: "Use a numeric run id and date=YYYY-MM-DD." }, { status: 400 });
  const [row] = await db()
    .select({ run: schema.portalRuns, mdd: schema.drivers.mdd })
    .from(schema.portalRuns)
    .leftJoin(schema.drivers, eq(schema.drivers.id, schema.portalRuns.driverId))
    .where(and(eq(schema.portalRuns.workspaceId, ctx.workspace.id), eq(schema.portalRuns.runDate, date), eq(schema.portalRuns.vehicleRunId, id)))
    .limit(1);
  if (!row) return NextResponse.json({ error: `No run ${id} on ${date}.` }, { status: 404 });
  return ok(runOut(row.run, row.mdd));
}
