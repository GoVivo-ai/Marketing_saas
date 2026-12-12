import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isOnline } from "./connector";

/** What the Trips header and the Connector tab need — never the token hash. */
export async function getConnectorState(workspaceId: string) {
  const d = db();
  const [conn] = await d
    .select()
    .from(schema.portalConnections)
    .where(and(eq(schema.portalConnections.workspaceId, workspaceId), eq(schema.portalConnections.provider, "everdriven")))
    .limit(1);
  if (!conn) return null;

  const [lastDone] = await d
    .select({ finishedAt: schema.portalSyncs.finishedAt })
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), eq(schema.portalSyncs.status, "done")))
    .orderBy(desc(schema.portalSyncs.finishedAt))
    .limit(1);
  const [inFlight] = await d
    .select()
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), inArray(schema.portalSyncs.status, ["pending", "running"])))
    .orderBy(desc(schema.portalSyncs.requestedAt))
    .limit(1);

  return {
    id: conn.id,
    enabled: conn.enabled,
    online: isOnline(conn),
    lastSeenAt: conn.lastSeenAt,
    agentState: conn.agentState,
    agentError: conn.agentError,
    agentVersion: conn.agentVersion,
    tokenPreview: conn.tokenPreview,
    intervalMinutes: conn.intervalMinutes,
    windowStartHour: conn.windowStartHour,
    windowEndHour: conn.windowEndHour,
    timezone: conn.timezone,
    lastCheckedAt: lastDone?.finishedAt ?? null,
    inFlightId: inFlight?.id ?? null,
    datasets: conn.datasets ?? {},
    // Whether alerts are on; the URL itself never leaves the server.
    alertsTo: conn.alertSlackUserId || conn.alertSlackWebhookUrl ? (conn.alertSlackLabel ?? "a Slack channel") : null,
  };
}

export type ConnectorState = NonNullable<Awaited<ReturnType<typeof getConnectorState>>>;

export async function getRecentSyncs(workspaceId: string, limit = 30) {
  return db()
    .select({
      id: schema.portalSyncs.id,
      trigger: schema.portalSyncs.trigger,
      status: schema.portalSyncs.status,
      requestedAt: schema.portalSyncs.requestedAt,
      startedAt: schema.portalSyncs.startedAt,
      finishedAt: schema.portalSyncs.finishedAt,
      result: schema.portalSyncs.result,
      error: schema.portalSyncs.error,
      requestedBy: schema.users.name,
    })
    .from(schema.portalSyncs)
    .leftJoin(schema.users, eq(schema.users.id, schema.portalSyncs.requestedById))
    .where(eq(schema.portalSyncs.workspaceId, workspaceId))
    .orderBy(desc(schema.portalSyncs.requestedAt))
    .limit(limit);
}
