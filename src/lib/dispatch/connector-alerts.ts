/**
 * Tells a Slack channel (incoming webhook) or one person (direct message from
 * Vivo's bot) when the portal connector stops working and when it
 * works again, so nobody finds out hours later from an empty Trips page.
 *
 * Each change is announced once: `alerted_state` remembers what the channel
 * last heard, and the update that moves it is conditional, so two requests
 * racing over the same change send a single message. Plain errors (one bad
 * download, a network blip) aren't announced; they usually clear by the next
 * fetch, and the connector page shows them.
 */
import { and, eq, isNotNull, lt, or, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { postSlackDm, postToSlack } from "@/lib/slack";

/** States the channel hears about. "ok" is only announced after one of the others. */
export type AlertState = "ok" | "login_required" | "portal_changed" | "offline";

/** A connector silent for this long is announced as offline (restarts take well under it). */
export const OFFLINE_ALERT_AFTER_MS = 15 * 60_000;

/** Maps what the connector reports onto what the channel hears; null leaves the channel as it is. */
export function alertStateOf(agentState: string | null | undefined): AlertState | null {
  if (agentState === "login_required" || agentState === "portal_changed") return agentState;
  if (agentState === "ok") return "ok";
  return null;
}

export const isSlackWebhookUrl = (url: string) => /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/.test(url);

function connectorUrl() {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "https://platform.govivo.ai").replace(/\/$/, "");
  return `${base}/dispatch/connector`;
}

function message(state: AlertState, prev: string | null, workspace: string): string {
  const link = `<${connectorUrl()}|Open the connector>`;
  switch (state) {
    case "login_required":
      return `:warning: *${workspace} · EverDriven sign-in expired.* Downloads are stopped until someone signs in to the portal on the connector machine (login mode). ${link}`;
    case "portal_changed":
      return `:warning: *${workspace} · EverDriven page changed.* The connector can't find the runs on the portal; it needs a look. ${link}`;
    case "offline":
      return `:red_circle: *${workspace} · EverDriven connector offline.* It hasn't checked in for ${OFFLINE_ALERT_AFTER_MS / 60_000} minutes; the machine may be off or without internet. ${link}`;
    case "ok":
      return prev === "offline"
        ? `:white_check_mark: *${workspace} · EverDriven connector back online.* Downloads continue.`
        : `:white_check_mark: *${workspace} · EverDriven connector working again.* Downloads continue.`;
  }
}

/**
 * Moves the connection's announced state to `next` and posts to Slack when it
 * changed. Best-effort: never throws, so the connector's own request can't
 * fail because of Slack.
 */
export async function announceConnectorState(connectionId: string, next: AlertState): Promise<void> {
  try {
    const rows = await db().execute<Row>(sql`
      with prev as (
        select id, alerted_state from ${schema.portalConnections} where id = ${connectionId} for update
      )
      update ${schema.portalConnections} p
         set alerted_state = ${next}
        from prev
       where p.id = prev.id
         and p.alerted_state is distinct from ${next}
         -- "ok" is only news after a problem was announced.
         and (${next} <> 'ok' or prev.alerted_state is not null)
      returning prev.alerted_state as prev, p.alert_slack_webhook_url as url, p.alert_slack_user_id as "userId", p.enabled as enabled,
        (select name from ${schema.workspaces} w where w.id = p.workspace_id) as workspace
    `);
    const row = rows[0];
    if (!row || !row.enabled || (!row.url && !row.userId)) return;
    const text = message(next, row.prev, row.workspace ?? "Dispatch");
    await Promise.all([row.url && postToSlack(row.url, { text }), row.userId && postSlackDm(row.userId, { text })]);
  } catch (err) {
    console.error("[connector-alerts] failed:", err);
  }
}

type Row = { prev: string | null; url: string | null; userId: string | null; enabled: boolean; workspace: string | null };

/** For the every-minute tick: announces connectors that went silent. */
export async function announceOfflineConnectors(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - OFFLINE_ALERT_AFTER_MS);
  const silent = await db()
    .select({ id: schema.portalConnections.id })
    .from(schema.portalConnections)
    .where(
      and(
        eq(schema.portalConnections.enabled, true),
        or(isNotNull(schema.portalConnections.alertSlackWebhookUrl), isNotNull(schema.portalConnections.alertSlackUserId)),
        isNotNull(schema.portalConnections.lastSeenAt),
        lt(schema.portalConnections.lastSeenAt, since),
        or(isNull(schema.portalConnections.alertedState), ne(schema.portalConnections.alertedState, "offline")),
      ),
    );
  for (const c of silent) await announceConnectorState(c.id, "offline");
  return silent.length;
}

/** The "Send test" button: posts a sample message without touching the announced state. */
export async function sendTestAlert(to: { url?: string | null; userId?: string | null }, workspace: string): Promise<boolean> {
  const send = (m: { text: string }) => (to.userId ? postSlackDm(to.userId, m) : to.url ? postToSlack(to.url, m) : false);
  return send({
    text: `:bell: *${workspace} · EverDriven connector alerts are on.* This channel will hear when the portal sign-in expires, the portal page changes or the connector goes offline, and when it works again.`,
  });
}
