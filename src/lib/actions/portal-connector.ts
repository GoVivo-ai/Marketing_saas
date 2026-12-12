"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { PortalSyncResult } from "@/lib/db/schema";
import { getWorkspaceContext } from "@/lib/data";
import { canUseDispatch, currentUser, isPlatformAdmin } from "@/lib/permissions";
import { isDemoSession, DEMO_BLOCKED_MSG } from "@/lib/demo";
import { MANUAL_COOLDOWN_MS, isOnline } from "@/lib/dispatch/connector";
import { mintToken } from "@/lib/dispatch/connector";
import { isSlackWebhookUrl, sendTestAlert } from "@/lib/dispatch/connector-alerts";
import { findSlackUserByEmail } from "@/lib/slack";

type Fail = { ok: false; message: string };

async function guard(opts: { manage?: boolean } = {}): Promise<
  { ok: true; workspaceId: string; userId: string } | Fail
> {
  if (await isDemoSession()) return { ok: false, message: DEMO_BLOCKED_MSG };
  const u = await currentUser();
  if (!u) return { ok: false, message: "Sign in again." };
  const { active } = await getWorkspaceContext();
  if (!active) return { ok: false, message: "No workspace selected." };
  if (!(await canUseDispatch(active.id))) return { ok: false, message: "You don't have access to Dispatch." };
  // Tokens and the schedule are Vivo's to manage, not the dispatch desk's.
  if (opts.manage && !isPlatformAdmin(u.role)) return { ok: false, message: "Only Vivo admins can change the connector." };
  return { ok: true, workspaceId: active.id, userId: u.id };
}

async function connectionOf(workspaceId: string) {
  const [conn] = await db()
    .select()
    .from(schema.portalConnections)
    .where(and(eq(schema.portalConnections.workspaceId, workspaceId), eq(schema.portalConnections.provider, "everdriven")))
    .limit(1);
  return conn ?? null;
}

const revalidate = () => revalidatePath("/dispatch", "layout");

// ── setup ────────────────────────────────────────────────────────────────────

/** Creates the connection, or replaces its token. The token is returned once and never again. */
export async function issueConnectorToken(): Promise<{ ok: true; token: string } | Fail> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  const { token, hash, preview } = mintToken();
  const existing = await connectionOf(g.workspaceId);
  if (existing) {
    await db()
      .update(schema.portalConnections)
      .set({ tokenHash: hash, tokenPreview: preview, updatedAt: new Date() })
      .where(eq(schema.portalConnections.id, existing.id));
  } else {
    await db().insert(schema.portalConnections).values({
      workspaceId: g.workspaceId,
      provider: "everdriven",
      tokenHash: hash,
      tokenPreview: preview,
      createdById: g.userId,
    });
  }
  // No revalidate here: re-rendering the page would unmount the dialog that
  // shows the token. The button refreshes the page once the dialog closes.
  return { ok: true, token };
}

export async function updateConnectorSchedule(formData: FormData): Promise<{ ok: true } | Fail> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  const conn = await connectionOf(g.workspaceId);
  if (!conn) return { ok: false, message: "Set up the connector first." };

  const int = (k: string) => Number.parseInt(String(formData.get(k) ?? ""), 10);
  const interval = int("intervalMinutes");
  const start = int("windowStartHour");
  const end = int("windowEndHour");
  if (!Number.isFinite(interval) || interval < 5 || interval > 120)
    return { ok: false, message: "The interval must be between 5 and 120 minutes." };
  if (![start, end].every((h) => Number.isFinite(h) && h >= 0 && h <= 24) || start === end)
    return { ok: false, message: "Pick a start and an end hour that differ." };

  await db()
    .update(schema.portalConnections)
    .set({
      intervalMinutes: interval,
      windowStartHour: start,
      windowEndHour: end % 24,
      enabled: formData.get("enabled") === "on",
      updatedAt: new Date(),
    })
    .where(eq(schema.portalConnections.id, conn.id));
  revalidate();
  return { ok: true };
}

// ── alerts ───────────────────────────────────────────────────────────────────

/**
 * Sets or clears who is told when the connector stops working: a Slack
 * channel (incoming webhook URL) or one person (their Slack email; Vivo's bot
 * messages them directly). One destination at a time. With `test`, posts a
 * sample message to what was typed (or what's saved) instead.
 */
export async function updateConnectorAlerts(formData: FormData): Promise<{ ok: true; message: string } | Fail> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  const conn = await connectionOf(g.workspaceId);
  if (!conn) return { ok: false, message: "Set up the connector first." };

  const typed = String(formData.get("destination") ?? "").trim();
  let to: { url: string | null; userId: string | null; label: string } | null = null;
  if (typed) {
    if (isSlackWebhookUrl(typed)) to = { url: typed, userId: null, label: "a Slack channel" };
    else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) {
      const found = await findSlackUserByEmail(typed.toLowerCase());
      if (!found.ok) return { ok: false, message: found.error };
      to = { url: null, userId: found.id, label: found.name };
    } else {
      return { ok: false, message: "Paste a Slack incoming webhook URL, or the Slack email of the person to message." };
    }
  }

  if (formData.get("test") === "1") {
    const target = to ?? { url: conn.alertSlackWebhookUrl, userId: conn.alertSlackUserId };
    if (!target.url && !target.userId) return { ok: false, message: "Type who should get the alerts first." };
    const [ws] = await db()
      .select({ name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, g.workspaceId))
      .limit(1);
    return (await sendTestAlert(target, ws?.name ?? "Dispatch"))
      ? { ok: true, message: "Test sent — check Slack." }
      : { ok: false, message: "Slack didn't accept it. Check the destination." };
  }

  const clear = formData.get("clear") === "1";
  if (!clear && !to) return { ok: false, message: "Type who should get the alerts first." };
  await db()
    .update(schema.portalConnections)
    .set({
      alertSlackWebhookUrl: clear ? null : to!.url,
      alertSlackUserId: clear ? null : to!.userId,
      alertSlackLabel: clear ? null : to!.label,
      // A new destination starts fresh: it hears about the next change, not old ones.
      alertedState: clear ? null : alertedStateFor(conn.agentState),
      updatedAt: new Date(),
    })
    .where(eq(schema.portalConnections.id, conn.id));
  revalidate();
  return { ok: true, message: clear ? "Alerts off." : `Alerts on — ${to!.label} will hear about it.` };
}

/** What a freshly configured channel should count as already known. */
function alertedStateFor(agentState: string | null): string | null {
  return agentState === "ok" ? "ok" : null;
}

// ── "Refresh from EverDriven" ────────────────────────────────────────────────

export type SyncView = {
  id: string;
  status: "pending" | "running" | "done" | "failed";
  trigger: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  result: PortalSyncResult | null;
  error: string | null;
};

const toView = (s: typeof schema.portalSyncs.$inferSelect): SyncView => ({
  id: s.id,
  status: s.status as SyncView["status"],
  trigger: s.trigger,
  requestedAt: s.requestedAt.toISOString(),
  startedAt: s.startedAt?.toISOString() ?? null,
  finishedAt: s.finishedAt?.toISOString() ?? null,
  result: s.result ?? null,
  error: s.error,
});

/** Queues a fetch for the connector's next poll (or returns the one already queued). */
export async function requestPortalRefresh(): Promise<{ ok: true; sync: SyncView } | Fail> {
  const g = await guard();
  if (!g.ok) return g;
  const conn = await connectionOf(g.workspaceId);
  if (!conn) return { ok: false, message: "The EverDriven connector isn't set up for this client." };
  if (!conn.enabled) return { ok: false, message: "The connector is paused." };
  if (!isOnline(conn)) return { ok: false, message: "The connector is offline, so nothing would pick this up." };

  const d = db();
  // One at a time: if a fetch is queued or running, everyone follows that one.
  const [inFlight] = await d
    .select()
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), inArray(schema.portalSyncs.status, ["pending", "running"])))
    .orderBy(desc(schema.portalSyncs.requestedAt))
    .limit(1);
  if (inFlight) return { ok: true, sync: toView(inFlight) };

  const [lastManual] = await d
    .select({ requestedAt: schema.portalSyncs.requestedAt })
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), eq(schema.portalSyncs.trigger, "manual")))
    .orderBy(desc(schema.portalSyncs.requestedAt))
    .limit(1);
  const wait = lastManual ? lastManual.requestedAt.getTime() + MANUAL_COOLDOWN_MS - Date.now() : 0;
  if (wait > 0) {
    return { ok: false, message: `Just refreshed — try again in ${Math.ceil(wait / 1000)} s.` };
  }

  const [sync] = await d
    .insert(schema.portalSyncs)
    .values({ connectionId: conn.id, workspaceId: g.workspaceId, trigger: "manual", requestedById: g.userId })
    .returning();
  return { ok: true, sync: toView(sync) };
}

/** What the button polls while a refresh is in flight. */
export async function getPortalSync(syncId: string): Promise<{ ok: true; sync: SyncView } | Fail> {
  const g = await guard();
  if (!g.ok) return g;
  const [sync] = await db()
    .select()
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.id, syncId), eq(schema.portalSyncs.workspaceId, g.workspaceId)))
    .limit(1);
  if (!sync) return { ok: false, message: "Not found." };
  if (sync.status === "done") revalidate();
  return { ok: true, sync: toView(sync) };
}
