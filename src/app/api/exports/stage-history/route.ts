import { eq } from "drizzle-orm";
import { db, schema, isDatabaseConfigured } from "@/lib/db";
import { businessDay } from "@/lib/business-time";
import { hasFullAccess } from "@/lib/mcp/server";
import {
  buildStageHistory,
  StageHistoryError,
  toCsv,
  verifyExportToken,
} from "@/lib/stage-history-export";

/**
 * CSV download behind the short-lived signed link that the MCP tool
 * `export_stage_history` returns. The link proves who asked and for what;
 * access is checked again here, so a revoked user's old link stops working.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!isDatabaseConfigured()) return new Response("Database not configured", { status: 503 });
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const t = verifyExportToken(token);
  if (!t) return new Response("This link is invalid or has expired. Ask the MCP tool for a new one.", { status: 403 });

  const [user] = await db()
    .select({ id: schema.users.id, role: schema.users.role })
    .from(schema.users)
    .where(eq(schema.users.id, t.u))
    .limit(1);
  if (!user || !(await hasFullAccess({ userId: user.id, role: user.role }, t.w))) {
    return new Response("You no longer have access to this workspace.", { status: 403 });
  }
  const [ws] = await db()
    .select({ slug: schema.workspaces.slug })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, t.w))
    .limit(1);

  try {
    const out = await buildStageHistory(t.w, {
      start: new Date(t.s),
      end: new Date(t.e),
      reachedStage: t.r ?? null,
    });
    // Name by the business days asked for (the range ends at 23:59 Pacific,
    // which is already the next day in UTC).
    const name = `stage-history-${ws?.slug ?? "workspace"}-${businessDay(new Date(t.s))}_${businessDay(new Date(t.e))}.csv`;
    return new Response(toCsv(out.columns, out.rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof StageHistoryError) return new Response(e.message, { status: 400 });
    throw e;
  }
}
