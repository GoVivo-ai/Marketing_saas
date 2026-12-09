import { and, eq, lt } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { syncConnection, type SyncStats } from "@/lib/sync";

/**
 * A run still "running" after this long was killed with its function (the
 * platform cap is 300 s), so nothing will ever finish it.
 */
const STALE_RUN_MS = 15 * 60_000;

/** Marks orphaned "running" sync runs as failed so the UI stops showing them in flight. */
export async function closeStaleSyncRuns(): Promise<number> {
  const closed = await db()
    .update(schema.syncRuns)
    .set({
      status: "failed",
      finishedAt: new Date(),
      error: "Function timed out before the sync finished",
    })
    .where(
      and(
        eq(schema.syncRuns.status, "running"),
        lt(schema.syncRuns.startedAt, new Date(Date.now() - STALE_RUN_MS)),
      ),
    )
    .returning({ id: schema.syncRuns.id });
  return closed.length;
}

export type ConnectionRunResult =
  | { connection: string; status: "success"; stats: SyncStats }
  | { connection: string; status: "failed"; error: string };

/** Runs one connection's sync and records it in sync_runs. Never throws. */
export async function runConnectionSync(
  connectionId: string,
  opts: Parameters<typeof syncConnection>[1],
): Promise<ConnectionRunResult> {
  const [run] = await db()
    .insert(schema.syncRuns)
    .values({ connectionId })
    .returning();
  try {
    const stats = await syncConnection(connectionId, opts);
    await db()
      .update(schema.syncRuns)
      .set({ status: "success", finishedAt: new Date(), stats })
      .where(eq(schema.syncRuns.id, run.id));
    return { connection: connectionId, status: "success", stats };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db()
      .update(schema.syncRuns)
      .set({ status: "failed", finishedAt: new Date(), error })
      .where(eq(schema.syncRuns.id, run.id));
    return { connection: connectionId, status: "failed", error };
  }
}
