"use server";

import { revalidatePath } from "next/cache";
import { looksLikeSpam } from "@/lib/spam";
import { sendMailAs } from "@/lib/mail-accounts";
import { MailError, MailNotConnectedError } from "@/lib/integrations/mail";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { currentUser, isAgency, getWorkspaceRole } from "@/lib/permissions";
import { isDemoSession, DEMO_BLOCKED_MSG } from "@/lib/demo";
import { geocodeCityCached } from "@/lib/integrations/geocode";
import { resolveLeadRegion } from "@/lib/lead-region";
import {
  placeCall,
  sendText,
  getActiveProvider,
  normalizeE164,
  NoProviderConnectedError,
} from "@/lib/integrations/telephony";
import {
  RingCentralNotConnectedError,
  RingCentralPermissionError,
  isAccountSyncConfigured,
  smsHistoryAcrossAgents,
  smsHistoryForNumber,
  smsHistoryForTeam,
} from "@/lib/integrations/ringcentral";
import { isValidRcaPath } from "@/lib/rca";
import { canSeeAllMessages } from "@/lib/message-visibility";
import { CC_STATUS_LABEL, isCcStatus, type CcStatus } from "@/lib/cc";
import { onLeadCcChange, syncCcDriverStatus } from "@/lib/dispatch/lead-link";
import {
  getLeadRowById,
  searchPipelineLeads as searchPipelineLeadsData,
  type LeadRow,
  type PipelineCard,
  type PipelineDateBasis,
} from "@/lib/data";
import {
  LEAD_CLAIM_TTL_MS,
  OUTREACH_CHANNELS,
  OUTREACH_OUTCOMES,
  type OutreachChannel,
  type OutreachOutcome,
  type LeadActivityItem,
} from "@/lib/outreach";
import { countUnansweredCalls, isUnanswered } from "@/lib/no-answer";

export type LeadContactResult =
  | { ok: true; eventId?: string }
  | {
      ok: false;
      reason: "no_phone" | "bad_phone" | "not_connected" | "error";
      message?: string;
    };

/**
 * Loads the lead and authorizes the current user: agency roles can reach any
 * lead; a client must be a member of the lead's workspace.
 */
async function requireLeadAccess(leadId: string) {
  const session = await auth();
  const userId = session?.user?.id;
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (!userId) throw new Error("Unauthorized");

  const [lead] = await db()
    .select({
      id: schema.leads.id,
      workspaceId: schema.leads.workspaceId,
      phone: schema.leads.phone,
      stageId: schema.leads.stageId,
      callBackAt: schema.leads.callBackAt,
    })
    .from(schema.leads)
    .where(eq(schema.leads.id, leadId))
    .limit(1);
  if (!lead) throw new Error("Lead not found");

  const isAgency =
    role === "agency_admin" || role === "agency_member" || role === "developer";
  if (!isAgency) {
    const [member] = await db()
      .select({ id: schema.workspaceMembers.id })
      .from(schema.workspaceMembers)
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, lead.workspaceId),
          eq(schema.workspaceMembers.userId, userId),
        ),
      )
      .limit(1);
    if (!member) throw new Error("Forbidden");
  }
  return { userId, lead };
}

type LeadStatus = "new" | "contacted" | "qualified" | "won" | "lost";

/** Keep the legacy status enum loosely in sync with the lead's stage. */
function deriveStatus(kind: string, position: number): LeadStatus {
  if (kind === "won") return "won";
  if (kind === "lost") return "lost";
  return position === 0 ? "new" : "contacted";
}

/**
 * Funnel rungs a touch can climb to automatically, as 1-based positions among
 * the workspace's workable open stages (New → Attempted to Contact →
 * Contacted → Interested in the production pipeline). Stages past the ladder
 * (Contractor Compliance, won, lost) are only reached by explicit actions.
 */
const RUNG_ATTEMPTED = 2;
const RUNG_CONTACTED = 3;
const RUNG_INTERESTED = 4;

/**
 * Moves a lead to the stage its latest touch proved — last action wins, in
 * both directions: voicemail/no answer land on "attempted" (even for a lead
 * sitting in Interested), a live answer/reply on "contacted", and offer info
 * sent to a lead who already answered on "interested". Won/lost leads are
 * never touched, and a touch with no outcome yet (a call just placed from the
 * platform) only moves forward — dialing a lead must not demote it before the
 * agent grades the result.
 *
 * Leads in an open stage that opted out of the queue (Contractor Compliance)
 * are never moved either: they are being onboarded in an external system and
 * the team keeps calling them there daily ("next steps explained" chasing), so
 * auto-advancing would demote them out of the compliance column on every
 * follow-up call and hide the activation from the pipeline. They leave that
 * stage only by an explicit action — a manual move, a disqualification, or
 * being hired.
 *
 * A workspace can also have a no-answer stage (`noAnswerAfter`): the Nth
 * unanswered call in a row sends the lead there instead of "attempted".
 */
async function maybeAutoAdvance(
  lead: { id: string; workspaceId: string; stageId: string | null },
  userId: string,
  outcome?: OutreachOutcome | "interested",
  channel?: OutreachChannel,
) {
  const stages = await db()
    .select({
      id: schema.stages.id,
      position: schema.stages.position,
      kind: schema.stages.kind,
      workable: schema.stages.workable,
      parked: schema.stages.parked,
      noAnswerAfter: schema.stages.noAnswerAfter,
      noAnswerWindowHours: schema.stages.noAnswerWindowHours,
    })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, lead.workspaceId))
    .orderBy(asc(schema.stages.position));
  const current = stages.find((s) => s.id === lead.stageId);
  if (!current || current.kind !== "open") return;
  // Out of the queue (Contractor Compliance) or on hold (Future Follow-Up)
  // → out of the ladder's reach; the agent decides where it goes next.
  if (!current.workable || current.parked) return;
  const ladder = stages.filter(
    (s) => s.kind === "open" && s.workable && !s.parked && s.noAnswerAfter == null,
  );
  const currentRung = ladder.findIndex((s) => s.id === current.id) + 1;
  if (current.noAnswerAfter != null) {
    // Given up on: only a sign of life brings the lead back to the ladder.
    if (outcome !== "answered" && outcome !== "replied" && outcome !== "interested") return;
  } else if (currentRung === 0) return;

  let rung = RUNG_ATTEMPTED;
  if (outcome === "answered" || outcome === "replied") rung = RUNG_CONTACTED;
  else if (outcome === "interested") rung = RUNG_INTERESTED;
  // Info sent counts as interest only once the lead already answered —
  // otherwise it's just another attempt.
  else if (outcome === "sent")
    rung = currentRung >= RUNG_CONTACTED ? RUNG_INTERESTED : RUNG_ATTEMPTED;

  if (outcome === undefined && currentRung >= rung) return;
  let next: (typeof stages)[number] | undefined = ladder[rung - 1];
  let reason = "auto_contacted";

  // One unanswered call too many: the lead leaves the queue for good (until
  // it answers or someone moves it back).
  const noAnswerStage = stages.find((s) => s.kind === "open" && s.noAnswerAfter != null);
  if (noAnswerStage && channel === "call" && isUnanswered(outcome)) {
    const events = await db()
      .select({
        type: schema.leadEvents.type,
        payload: schema.leadEvents.payload,
        createdAt: schema.leadEvents.createdAt,
      })
      .from(schema.leadEvents)
      .where(
        and(
          eq(schema.leadEvents.leadId, lead.id),
          inArray(schema.leadEvents.type, [...OUTREACH_CHANNELS, "status_change"]),
        ),
      )
      .orderBy(desc(schema.leadEvents.createdAt))
      .limit(200);
    const missed = countUnansweredCalls(events, {
      noAnswerStageId: noAnswerStage.id,
      windowHours: noAnswerStage.noAnswerWindowHours,
    });
    if (missed >= noAnswerStage.noAnswerAfter!) {
      next = noAnswerStage;
      reason = "no_answer_limit";
    }
  }
  if (!next || next.id === current.id) return;
  await db()
    .update(schema.leads)
    .set({
      stageId: next.id,
      status: deriveStatus(next.kind, next.position),
      updatedAt: new Date(),
    })
    .where(eq(schema.leads.id, lead.id));
  await db().insert(schema.leadEvents).values({
    leadId: lead.id,
    userId,
    type: "status_change",
    // fromStageId lets undoLeadOutreach revert the advance.
    payload: {
      fromStageId: current.id,
      toStageId: next.id,
      reason,
    },
  });
}

export type LeadStageResult =
  | { ok: true }
  | { ok: false; reason: "invalid_stage" | "error"; message?: string };

/** Moves a lead to a stage (drag & drop or the detail Select) and logs it. */
export async function moveLeadToStage(
  leadId: string,
  stageId: string,
): Promise<LeadStageResult> {
  const { userId, lead } = await requireLeadAccess(leadId);
  const [stage] = await db()
    .select({
      id: schema.stages.id,
      workspaceId: schema.stages.workspaceId,
      kind: schema.stages.kind,
      workable: schema.stages.workable,
      parked: schema.stages.parked,
      position: schema.stages.position,
    })
    .from(schema.stages)
    .where(eq(schema.stages.id, stageId))
    .limit(1);
  if (!stage || stage.workspaceId !== lead.workspaceId)
    return { ok: false, reason: "invalid_stage" };
  if (lead.stageId === stageId) return { ok: true };
  // Dropped into the holding column without a date: come back in 30 days
  // unless a future callback is already set. The queue's "follow up later"
  // flow picks the date explicitly instead.
  const intoHold = stage.parked;

  // Dragging into the compliance column starts its sub-pipeline: a lead with
  // no cc_status yet begins at "activated" (a returning one keeps its state).
  // It also fixes the lead's owner: whoever brought it into CC keeps it, no
  // matter who logs calls or notes on it afterwards.
  const intoCc = stage.kind === "open" && !stage.workable;
  try {
    await db()
      .update(schema.leads)
      .set({
        stageId,
        ...(intoCc
          ? {
              ccStatus: sql`coalesce(cc_status, 'activated')`,
              assignedToId: sql`coalesce(assigned_to_id, ${userId})`,
            }
          : {}),
        ...(intoHold
          ? {
              callBackAt: sql`case when call_back_at > now() then call_back_at else now() + interval '30 days' end`,
            }
          : {}),
        status: deriveStatus(stage.kind, stage.position),
        updatedAt: new Date(),
      })
      .where(eq(schema.leads.id, leadId));
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "status_change",
      payload: { fromStageId: lead.stageId, toStageId: stageId },
    });
    // Into Contractor Compliance: the lead gets its driver record (Dispatch).
    if (intoCc) await onLeadCcChange(leadId, userId);
    // Lost: an onboarding record that never reached the portal is retired.
    if (stage.kind === "lost") await syncCcDriverStatus(leadId, "abandoned", userId).catch(() => {});
    revalidatePath("/leads/pipeline");
    revalidatePath("/leads");
    revalidatePath("/leads/queue");
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/** The stages a lead can be moved to — its workspace's stages, in order. */
export async function getLeadStages(
  leadId: string,
): Promise<{ id: string; name: string; color: string | null; kind: string }[]> {
  const { lead } = await requireLeadAccess(leadId);
  return db()
    .select({
      id: schema.stages.id,
      name: schema.stages.name,
      color: schema.stages.color,
      kind: schema.stages.kind,
    })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, lead.workspaceId))
    .orderBy(asc(schema.stages.position));
}

export type LeadClaimResult =
  | { ok: true }
  /** Someone else holds a live claim — show who, don't steal it. */
  | { ok: false; by: string };

/**
 * Soft-claims a lead for the current agent so no one else contacts it at the
 * same time. Free, expired or own claims are (re)taken atomically; a live
 * claim by someone else is reported back, never overridden. Expires via
 * {@link LEAD_CLAIM_TTL_MS} — abandoning a lead frees it on its own.
 */
export async function claimLead(leadId: string): Promise<LeadClaimResult> {
  const { userId } = await requireLeadAccess(leadId);
  const cutoff = new Date(Date.now() - LEAD_CLAIM_TTL_MS);
  const taken = await db()
    .update(schema.leads)
    .set({ workingById: userId, workingAt: new Date() })
    .where(
      and(
        eq(schema.leads.id, leadId),
        or(
          isNull(schema.leads.workingById),
          eq(schema.leads.workingById, userId),
          isNull(schema.leads.workingAt),
          lt(schema.leads.workingAt, cutoff),
        ),
      ),
    )
    .returning({ id: schema.leads.id });
  if (taken.length > 0) return { ok: true };

  const [holder] = await db()
    .select({ name: schema.users.name })
    .from(schema.leads)
    .leftJoin(schema.users, eq(schema.leads.workingById, schema.users.id))
    .where(eq(schema.leads.id, leadId))
    .limit(1);
  return { ok: false, by: holder?.name ?? "Another agent" };
}

/** Releases the current agent's claim (skip/moved on). Others' claims stay. */
export async function releaseLead(leadId: string): Promise<void> {
  const { userId } = await requireLeadAccess(leadId);
  await db()
    .update(schema.leads)
    .set({ workingById: null, workingAt: null })
    .where(
      and(eq(schema.leads.id, leadId), eq(schema.leads.workingById, userId)),
    );
}

export type LeadCcResult =
  | { ok: true; stageName: string }
  | { ok: false; message: string };

/**
 * "Not interested right now — try again later": moves the lead to the
 * workspace's holding stage (the one flagged `parked`, e.g. Future
 * Follow-Up) and sets when it should come back. Until then the queue leaves
 * it alone; on the date it returns as a due follow-up. Logged on the lead so
 * the reason (car in the shop, afternoons only…) shows in its history.
 */
export async function parkLeadForLater(
  leadId: string,
  input: { at: string; note?: string },
): Promise<LeadCcResult> {
  const at = new Date(input.at);
  if (Number.isNaN(at.getTime())) return { ok: false, message: "Pick a valid date." };
  if (at.getTime() < Date.now() - 60_000)
    return { ok: false, message: "The follow-up date is in the past." };
  const note = input.note?.trim() || null;
  if (note && note.length > 2000)
    return { ok: false, message: "Note is too long (2000 chars max)." };
  const { userId, lead } = await requireLeadAccess(leadId);
  const [target] = await db()
    .select({
      id: schema.stages.id,
      name: schema.stages.name,
      kind: schema.stages.kind,
      position: schema.stages.position,
    })
    .from(schema.stages)
    .where(and(eq(schema.stages.workspaceId, lead.workspaceId), eq(schema.stages.parked, true)))
    .orderBy(asc(schema.stages.position))
    .limit(1);
  if (!target)
    return {
      ok: false,
      message: "No holding stage configured — check “Hold” on a stage in Edit stages first.",
    };
  try {
    await db()
      .update(schema.leads)
      .set({
        stageId: target.id,
        callBackAt: at,
        status: deriveStatus(target.kind, target.position),
        updatedAt: new Date(),
      })
      .where(eq(schema.leads.id, leadId));
    const when = at.toLocaleString("en-US", { dateStyle: "medium" });
    const events: (typeof schema.leadEvents.$inferInsert)[] = [
      {
        leadId,
        userId,
        type: "note",
        payload: {
          text: `Follow up later — back on ${when}${note ? ` — ${note}` : ""}`,
          callbackAt: at.toISOString(),
        },
      },
    ];
    if (lead.stageId !== target.id)
      events.unshift({
        leadId,
        userId,
        type: "status_change",
        payload: { fromStageId: lead.stageId, toStageId: target.id, reason: "parked" },
      });
    await db().insert(schema.leadEvents).values(events);
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    revalidatePath("/leads/queue");
    return { ok: true, stageName: target.name };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Marks a lead as activated in Contractor Compliance: moves it to the
 * workspace's compliance stage (the stage opted out of the contact queue via
 * `workable = false`, else the first won stage). One click from the queue or
 * the lead detail — the counterpart of a disqualification, so agents never
 * need to visit the Kanban to record it. `ccStatus` records where inside the
 * CC onboarding the lead sits (the sub-pipeline); a lead already in the
 * compliance stage just gets its sub-status updated.
 */
export async function markLeadCcActivated(
  leadId: string,
  ccStatus: CcStatus = "activated",
): Promise<LeadCcResult> {
  const { userId, lead } = await requireLeadAccess(leadId);
  const stages = await db()
    .select({
      id: schema.stages.id,
      name: schema.stages.name,
      kind: schema.stages.kind,
      workable: schema.stages.workable,
      position: schema.stages.position,
    })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, lead.workspaceId))
    .orderBy(asc(schema.stages.position));
  const target =
    stages.find((s) => !s.workable && s.kind !== "lost") ??
    stages.find((s) => s.kind === "won");
  if (!target)
    return {
      ok: false,
      message:
        "No compliance stage configured — uncheck “Queue” on that stage in Edit stages first.",
    };
  try {
    if (lead.stageId === target.id) {
      // Already in the compliance column — this touch only advances the
      // sub-pipeline (e.g. Next Steps Explained → Completing A1s).
      await db()
        .update(schema.leads)
        .set({ ccStatus, updatedAt: new Date() })
        .where(eq(schema.leads.id, leadId));
      await onLeadCcChange(leadId, userId);
      revalidatePath("/leads/pipeline");
      return { ok: true, stageName: target.name };
    }
    await db()
      .update(schema.leads)
      .set({
        stageId: target.id,
        ccStatus,
        // The agent who got the lead into CC owns it from here on.
        assignedToId: sql`coalesce(assigned_to_id, ${userId})`,
        status: deriveStatus(target.kind, target.position),
        updatedAt: new Date(),
      })
      .where(eq(schema.leads.id, leadId));
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "status_change",
      payload: {
        fromStageId: lead.stageId,
        toStageId: target.id,
        reason: "cc_activated",
        ccStatus,
      },
    });
    await onLeadCcChange(leadId, userId);
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    revalidatePath("/leads/queue");
    return { ok: true, stageName: target.name };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Moves a lead along the Contractor Compliance sub-pipeline without touching
 * its stage — the card stays in the compliance column, only its sub-status
 * badge changes. Used from the lead detail once the lead is already in CC.
 */
export async function setLeadCcStatus(
  leadId: string,
  ccStatus: CcStatus,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId, lead } = await requireLeadAccess(leadId);
  if (!isCcStatus(ccStatus)) return { ok: false, message: "Invalid CC status." };
  try {
    await db()
      .update(schema.leads)
      .set({ ccStatus, updatedAt: new Date() })
      .where(eq(schema.leads.id, leadId));
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "note",
      payload: { text: `CC status: ${CC_STATUS_LABEL[ccStatus]}`, ccStatus },
    });
    void lead;
    await onLeadCcChange(leadId, userId);
    revalidatePath("/leads/pipeline");
    revalidatePath("/leads");
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * The agent sent the offer info to a lead who answered ("Requested info by
 * email / SMS" in the queue's follow-up dispositions) — that's expressed
 * interest, so climb the funnel to the Interested rung.
 */
export async function markLeadInterested(
  leadId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { userId, lead } = await requireLeadAccess(leadId);
  try {
    await maybeAutoAdvance(lead, userId, "interested");
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function callLead(leadId: string): Promise<LeadContactResult> {
  if (await isDemoSession())
    return { ok: false, reason: "error", message: DEMO_BLOCKED_MSG };
  const { userId, lead } = await requireLeadAccess(leadId);
  if (!lead.phone) return { ok: false, reason: "no_phone" };

  let to: string;
  try {
    to = normalizeE164(lead.phone);
  } catch {
    return { ok: false, reason: "bad_phone" };
  }

  try {
    const res = await placeCall(userId, to);
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "call",
      payload: { to, callId: res.id, via: res.via },
    });
    await maybeAutoAdvance(lead, userId);
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true };
  } catch (err) {
    if (err instanceof NoProviderConnectedError)
      return { ok: false, reason: "not_connected" };
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Manual activity log — replaces the spreadsheet's outreach columns
// (1st/2nd/3rd outreach, called/VM/contacted, comments, replied) with an
// unbounded chronological timeline the ops team writes directly in the app.
// ─────────────────────────────────────────────────────────────────────────

/** Full chronological history for a lead (newest first), authorized. */
export async function getLeadActivity(
  leadId: string,
): Promise<LeadActivityItem[]> {
  await requireLeadAccess(leadId);
  const events = await db()
    .select({
      id: schema.leadEvents.id,
      type: schema.leadEvents.type,
      payload: schema.leadEvents.payload,
      createdAt: schema.leadEvents.createdAt,
      actor: schema.users.name,
    })
    .from(schema.leadEvents)
    .leftJoin(schema.users, eq(schema.leadEvents.userId, schema.users.id))
    .where(eq(schema.leadEvents.leadId, leadId))
    .orderBy(desc(schema.leadEvents.createdAt));

  // Resolve stage ids referenced by status_change events to names.
  const [{ workspaceId }] = await db()
    .select({ workspaceId: schema.leads.workspaceId })
    .from(schema.leads)
    .where(eq(schema.leads.id, leadId))
    .limit(1);
  const stageRows = await db()
    .select({ id: schema.stages.id, name: schema.stages.name })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, workspaceId));
  const stageName = new Map(stageRows.map((s) => [s.id, s.name]));

  return events.map((e) => {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    let text: string | null = null;
    if (e.type === "note") text = (p.text as string) ?? null;
    else if (e.type === "status_change") {
      const to = stageName.get(p.toStageId as string);
      text = to ? `Moved to ${to}` : "Stage changed";
    } else if (e.type === "disqualified") {
      const path = [p.l1, p.l2, p.l3].filter(Boolean).join(" › ");
      const note = (p.note as string) ?? "";
      text = note ? `${path}\n${note}` : path || null;
    } else if (e.type === "email" && typeof p.subject === "string") {
      // Sent through the platform: subject on top, then the body, trimmed so
      // a long email doesn't swallow the timeline.
      const body = typeof p.text === "string" ? p.text.trim() : "";
      const preview = body.length > 600 ? `${body.slice(0, 600).trimEnd()}…` : body;
      text = preview ? `${p.subject}\n${preview}` : p.subject;
    } else {
      // call / sms / email / whatsapp — prefer the agent's comment, fall back
      // to the SMS body for texts placed through the platform.
      text = (p.note as string) ?? (p.text as string) ?? null;
    }
    return {
      id: e.id,
      type: e.type,
      manual: p.manual === true,
      outcome: (p.outcome as OutreachOutcome) ?? null,
      text,
      actor: e.actor,
      at: e.createdAt.toISOString(),
    };
  });
}

export type LeadLogResult =
  | { ok: true; eventId?: string }
  | { ok: false; message: string };

/** Adds a free-text note (the spreadsheet's Comments / Sub-comments). */
export async function addLeadNote(
  leadId: string,
  text: string,
): Promise<LeadLogResult> {
  const { userId } = await requireLeadAccess(leadId);
  const body = text.trim();
  if (!body) return { ok: false, message: "Note is empty" };
  if (body.length > 2000)
    return { ok: false, message: "Note is too long (2000 chars max)." };
  try {
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "note",
      payload: { text: body },
    });
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Records "call me back at …" from a connected call: the queue parks the lead
 * until then and brings it back as a due callback. Logged as a note too so
 * the promise shows in the lead's history. The next logged touch clears it.
 */
export async function scheduleLeadCallback(
  leadId: string,
  input: { at: string; note?: string },
): Promise<LeadLogResult> {
  const at = new Date(input.at);
  if (Number.isNaN(at.getTime()))
    return { ok: false, message: "Pick a valid date and time." };
  if (at.getTime() < Date.now() - 60_000)
    return { ok: false, message: "The callback time is in the past." };
  const { userId } = await requireLeadAccess(leadId);
  const note = input.note?.trim() || null;
  if (note && note.length > 2000)
    return { ok: false, message: "Note is too long (2000 chars max)." };
  try {
    await db()
      .update(schema.leads)
      .set({ callBackAt: at, updatedAt: new Date() })
      .where(eq(schema.leads.id, leadId));
    const [event] = await db()
      .insert(schema.leadEvents)
      .values({
        leadId,
        userId,
        type: "note",
        payload: {
          text: `Callback scheduled for ${at.toLocaleString("en-US", {
            dateStyle: "medium",
            timeStyle: "short",
          })}${note ? ` — ${note}` : ""}`,
          callbackAt: at.toISOString(),
        },
      })
      .returning({ id: schema.leadEvents.id });
    revalidatePath("/leads");
    revalidatePath("/leads/queue");
    return { ok: true, eventId: event.id };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export type LeadUpdateResult = { ok: true } | { ok: false; message: string };

/** Empty/whitespace → null, so cleared fields are stored as NULL not "". */
const nullify = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim();
  return t.length ? t : null;
};

/**
 * Edits a lead's contact fields (name/phone/email) and its form responses
 * (`formData`). Agents use this to fix bad or missing data that came in from
 * the ad platform. Overwrites `formData` wholesale with the map the client
 * sends (empty keys dropped); re-sync never touches `formData`, so manual edits
 * are safe from being clobbered.
 */
export async function updateLeadInfo(input: {
  leadId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  formData: Record<string, string>;
}): Promise<LeadUpdateResult> {
  const { lead } = await requireLeadAccess(input.leadId);

  // Keep only non-empty keys, trimmed; values stay strings (as the platform
  // delivers them). Guards against a stray blank row from the editor.
  const formData: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(input.formData ?? {})) {
    const key = rawKey.trim();
    if (key) formData[key] = typeof rawValue === "string" ? rawValue : String(rawValue);
  }

  try {
    await db()
      .update(schema.leads)
      .set({
        name: nullify(input.name),
        phone: nullify(input.phone),
        email: nullify(input.email),
        formData,
        updatedAt: new Date(),
      })
      .where(eq(schema.leads.id, lead.id));
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    revalidatePath("/leads/queue");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Logs a contact attempt the agent made outside the platform (or to record the
 * outcome of one). A positive outcome auto-advances the lead, mirroring how a
 * real conversation moves it down the funnel.
 */
export async function logLeadOutreach(
  leadId: string,
  input: { channel: OutreachChannel; outcome: OutreachOutcome; note?: string },
): Promise<LeadLogResult> {
  if (!OUTREACH_CHANNELS.includes(input.channel))
    return { ok: false, message: "Invalid channel" };
  if (!OUTREACH_OUTCOMES.includes(input.outcome))
    return { ok: false, message: "Invalid outcome" };
  const { userId, lead } = await requireLeadAccess(leadId);
  const note = input.note?.trim() || null;
  if (note && note.length > 2000)
    return { ok: false, message: "Note is too long (2000 chars max)." };
  try {
    const [event] = await db()
      .insert(schema.leadEvents)
      .values({
        leadId,
        userId,
        type: input.channel,
        payload: { manual: true, outcome: input.outcome, note },
      })
      .returning({ id: schema.leadEvents.id });
    // A new touch fulfils (or supersedes) any callback the lead asked for.
    if (lead.callBackAt)
      await db()
        .update(schema.leads)
        .set({ callBackAt: null })
        .where(eq(schema.leads.id, leadId));
    // Terminal outcomes go through the disqualification flow instead; every
    // other outcome proves at least an attempt and climbs the funnel.
    if (input.outcome !== "not_interested" && input.outcome !== "wrong_number")
      await maybeAutoAdvance(lead, userId, input.outcome, input.channel);
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true, eventId: event.id };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Emails the lead from the agent's own connected mailbox (Gmail/Outlook) and
 * logs it as an outbound "email · sent" touch, so the queue moves on exactly
 * as it would after the agent clicked "Email / SMS sent" by hand. The copy
 * lives in the agent's Sent folder; the lead's timeline keeps subject + body.
 */
export async function sendLeadEmail(
  leadId: string,
  input: { subject: string; body: string },
): Promise<LeadLogResult> {
  if (await isDemoSession()) return { ok: false, message: DEMO_BLOCKED_MSG };
  const { userId, lead } = await requireLeadAccess(leadId);
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (!subject) return { ok: false, message: "Add a subject." };
  if (subject.length > 200) return { ok: false, message: "Subject is too long (200 chars max)." };
  if (!body) return { ok: false, message: "Write something in the email." };
  if (body.length > 10_000) return { ok: false, message: "Email is too long (10,000 chars max)." };

  const [row] = await db()
    .select({ email: schema.leads.email })
    .from(schema.leads)
    .where(eq(schema.leads.id, leadId))
    .limit(1);
  const to = row?.email?.trim() ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))
    return { ok: false, message: "This lead has no valid email address." };

  let sent: Awaited<ReturnType<typeof sendMailAs>>;
  try {
    sent = await sendMailAs(userId, { to, subject, text: body });
  } catch (err) {
    if (err instanceof MailNotConnectedError || err instanceof MailError)
      return { ok: false, message: err.message };
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }

  try {
    const [event] = await db()
      .insert(schema.leadEvents)
      .values({
        leadId,
        userId,
        type: "email",
        payload: {
          manual: false,
          outcome: "sent",
          subject,
          text: body,
          to,
          from: sent.from,
          provider: sent.provider,
          messageId: sent.messageId,
        },
      })
      .returning({ id: schema.leadEvents.id });
    if (lead.callBackAt)
      await db()
        .update(schema.leads)
        .set({ callBackAt: null })
        .where(eq(schema.leads.id, leadId));
    await maybeAutoAdvance(lead, userId, "sent");
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true, eventId: event.id };
  } catch (err) {
    // The email already left: tell the agent the log failed, not the send.
    return {
      ok: false,
      message: `Email sent, but it couldn't be logged: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** How long a just-logged touch stays undoable. */
const UNDO_WINDOW_MS = 15 * 60_000;

/**
 * Undoes a touch the agent just mis-logged from the queue: deletes the event
 * and, if that touch auto-advanced the lead, moves it back. Only the author
 * can undo, and only within a short window — corrections after that belong
 * in the activity log as notes, not as rewritten history.
 */
export async function undoLeadOutreach(
  leadId: string,
  eventId?: string | null,
): Promise<LeadLogResult> {
  const { userId, lead } = await requireLeadAccess(leadId);
  try {
    // Prefer the exact event the UI points at; when the client didn't capture
    // an id, fall back to this user's most recent manual touch on the lead so
    // the Undo button still works instead of silently doing nothing.
    const candidates = await db()
      .select({
        id: schema.leadEvents.id,
        leadId: schema.leadEvents.leadId,
        userId: schema.leadEvents.userId,
        type: schema.leadEvents.type,
        payload: schema.leadEvents.payload,
        createdAt: schema.leadEvents.createdAt,
      })
      .from(schema.leadEvents)
      .where(
        eventId
          ? eq(schema.leadEvents.id, eventId)
          : and(
              eq(schema.leadEvents.leadId, leadId),
              eq(schema.leadEvents.userId, userId),
              inArray(schema.leadEvents.type, [...OUTREACH_CHANNELS]),
            ),
      )
      .orderBy(desc(schema.leadEvents.createdAt))
      .limit(eventId ? 1 : 10);

    // The most recent candidate that is actually an undoable manual touch.
    const event = candidates.find((e) => {
      const p = (e.payload ?? {}) as Record<string, unknown>;
      return (
        e.leadId === leadId &&
        e.userId === userId &&
        OUTREACH_CHANNELS.includes(e.type as OutreachChannel) &&
        p.manual === true
      );
    });
    if (!event)
      return { ok: false, message: "This touch can't be undone." };
    if (Date.now() - event.createdAt.getTime() > UNDO_WINDOW_MS)
      return { ok: false, message: "Too late to undo — add a correcting note instead." };

    // If the touch auto-advanced the lead, walk the stage back too.
    const [advance] = await db()
      .select({
        id: schema.leadEvents.id,
        payload: schema.leadEvents.payload,
      })
      .from(schema.leadEvents)
      .where(
        and(
          eq(schema.leadEvents.leadId, leadId),
          eq(schema.leadEvents.type, "status_change"),
        ),
      )
      .orderBy(desc(schema.leadEvents.createdAt))
      .limit(1);
    const advPayload = (advance?.payload ?? {}) as Record<string, unknown>;
    if (
      advance &&
      (advPayload.reason === "auto_contacted" || advPayload.reason === "no_answer_limit") &&
      typeof advPayload.fromStageId === "string" &&
      lead.stageId === advPayload.toStageId
    ) {
      const [fromStage] = await db()
        .select({
          id: schema.stages.id,
          kind: schema.stages.kind,
          position: schema.stages.position,
        })
        .from(schema.stages)
        .where(eq(schema.stages.id, advPayload.fromStageId))
        .limit(1);
      if (fromStage) {
        await db()
          .update(schema.leads)
          .set({
            stageId: fromStage.id,
            status: deriveStatus(fromStage.kind, fromStage.position),
            updatedAt: new Date(),
          })
          .where(eq(schema.leads.id, leadId));
        await db().delete(schema.leadEvents).where(eq(schema.leadEvents.id, advance.id));
      }
    }

    await db().delete(schema.leadEvents).where(eq(schema.leadEvents.id, event.id));
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Records why a lead was lost/not-qualified using the RCA taxonomy
 * (src/lib/rca.ts) — the spreadsheet's RCA Lvl 1/2/3. Stored on the lead for
 * filtering/reporting and appended to the activity log.
 */
export async function setLeadDisqual(
  leadId: string,
  input: { l1: string; l2: string; l3: string; note?: string },
): Promise<LeadLogResult> {
  if (!isValidRcaPath(input.l1, input.l2, input.l3))
    return { ok: false, message: "Invalid disqualification reason" };
  const { userId, lead } = await requireLeadAccess(leadId);
  const note = input.note?.trim() || null;
  if (note && note.length > 2000)
    return { ok: false, message: "Note is too long (2000 chars max)." };
  try {
    await db()
      .update(schema.leads)
      .set({
        disqualL1: input.l1,
        disqualL2: input.l2,
        disqualL3: input.l3,
        updatedAt: new Date(),
      })
      .where(eq(schema.leads.id, leadId));
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "disqualified",
      payload: { l1: input.l1, l2: input.l2, l3: input.l3, note },
    });

    // A disqualified lead also leaves the open pipeline: move it to a
    // lost-kind stage so the Kanban matches the queue's verdict. Out-of-area
    // leads get their own lost column when the workspace has one (named
    // "Outside Current Service Area" or similar) — they aren't uninterested,
    // just unreachable today, and get re-contacted if operations expand.
    // fromStageId lets clearLeadDisqual walk it back on re-open.
    const stages = await db()
      .select({
        id: schema.stages.id,
        name: schema.stages.name,
        kind: schema.stages.kind,
        position: schema.stages.position,
      })
      .from(schema.stages)
      .where(eq(schema.stages.workspaceId, lead.workspaceId))
      .orderBy(asc(schema.stages.position));
    const currentKind = stages.find((s) => s.id === lead.stageId)?.kind;
    const lost = lostStageFor(stages, input.l2);
    if (
      lost &&
      (lead.stageId == null || currentKind === "open" ||
        (currentKind === "lost" && lead.stageId !== lost.id))
    ) {
      await db()
        .update(schema.leads)
        .set({ stageId: lost.id, status: "lost", updatedAt: new Date() })
        .where(eq(schema.leads.id, leadId));
      await db().insert(schema.leadEvents).values({
        leadId,
        userId,
        type: "status_change",
        payload: {
          fromStageId: lead.stageId,
          toStageId: lost.id,
          reason: "disqualified",
        },
      });
    }

    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** RCA level-2 reasons that mean "we don't operate where the lead lives". */
const OUT_OF_AREA_L2 = /location|coverage/i;
/** The lost column that keeps out-of-area leads apart from the uninterested. */
const OUT_OF_AREA_STAGE = /out(side)?\s+(of\s+)?(current\s+)?(operating|service)\s+area|out of area/i;

/** Which lost stage a disqualification lands in — by reason, else the first. */
function lostStageFor<T extends { name: string; kind: string }>(
  stages: T[],
  l2: string,
): T | undefined {
  const lost = stages.filter((s) => s.kind === "lost");
  if (OUT_OF_AREA_L2.test(l2)) {
    const area = lost.find((s) => OUT_OF_AREA_STAGE.test(s.name));
    if (area) return area;
  }
  return lost.find((s) => !OUT_OF_AREA_STAGE.test(s.name)) ?? lost[0];
}

/**
 * Clears a lead's disqualification reason (e.g. it was re-opened) and, if the
 * disqualification parked it in a lost stage, walks it back into the open
 * pipeline — to the stage it was in before, or the first open stage.
 */
export async function clearLeadDisqual(leadId: string): Promise<LeadLogResult> {
  const { userId, lead } = await requireLeadAccess(leadId);
  try {
    await db()
      .update(schema.leads)
      .set({ disqualL1: null, disqualL2: null, disqualL3: null, updatedAt: new Date() })
      .where(eq(schema.leads.id, leadId));
    await db().insert(schema.leadEvents).values({
      leadId,
      userId,
      type: "note",
      payload: { text: "Disqualification reason cleared." },
    });

    const stages = await db()
      .select({
        id: schema.stages.id,
        kind: schema.stages.kind,
        position: schema.stages.position,
      })
      .from(schema.stages)
      .where(eq(schema.stages.workspaceId, lead.workspaceId))
      .orderBy(asc(schema.stages.position));
    const currentKind = stages.find((s) => s.id === lead.stageId)?.kind;
    if (currentKind === "lost") {
      // Prefer the stage it left when it was disqualified.
      const [moved] = await db()
        .select({ payload: schema.leadEvents.payload })
        .from(schema.leadEvents)
        .where(
          and(
            eq(schema.leadEvents.leadId, leadId),
            eq(schema.leadEvents.type, "status_change"),
          ),
        )
        .orderBy(desc(schema.leadEvents.createdAt))
        .limit(1);
      const p = (moved?.payload ?? {}) as Record<string, unknown>;
      const previous =
        p.reason === "disqualified" && typeof p.fromStageId === "string"
          ? stages.find((s) => s.id === p.fromStageId && s.kind === "open")
          : undefined;
      const target = previous ?? stages.find((s) => s.kind === "open");
      if (target) {
        await db()
          .update(schema.leads)
          .set({
            stageId: target.id,
            status: deriveStatus(target.kind, target.position),
            updatedAt: new Date(),
          })
          .where(eq(schema.leads.id, leadId));
        await db().insert(schema.leadEvents).values({
          leadId,
          userId,
          type: "status_change",
          payload: {
            fromStageId: lead.stageId,
            toStageId: target.id,
            reason: "reopened",
          },
        });
      }
    }

    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export interface ManualLeadState {
  error?: string;
  success?: string;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Creates a lead entered by hand (e.g. a direct referral from the client) —
 * the manual counterpart of the Meta sync. The lead lands in the workspace's
 * first open stage with platform "manual" and shows up everywhere synced
 * leads do (inbox, pipeline, contact queue).
 */
export async function createManualLead(
  _prev: ManualLeadState,
  formData: FormData,
): Promise<ManualLeadState> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const u = await currentUser();
  if (!u) return { error: "Unauthorized." };
  if (!isAgency(u.role) && !(await getWorkspaceRole(u.id, workspaceId)))
    return { error: "You don't have access to this workspace." };

  const parsed = parseLeadForm(formData);
  if ("error" in parsed) return { error: parsed.error };

  try {
    const lead = await insertManualLead(workspaceId, parsed, null);
    const note = String(formData.get("note") ?? "").trim();
    if (note) {
      await db().insert(schema.leadEvents).values({
        leadId: lead.id,
        userId: u.id,
        type: "note",
        payload: { text: note },
      });
    }
    return { success: `${parsed.name} added to the pipeline.` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

type ParsedLeadForm = {
  firstName: string;
  lastName: string;
  name: string;
  phone: string;
  email: string;
  city: string;
  state: string;
};

/** Shared validation for the internal Add-lead dialog and the public form. */
function parseLeadForm(
  formData: FormData,
): ParsedLeadForm | { error: string } {
  const firstName = String(formData.get("firstName") ?? "").trim();
  const lastName = String(formData.get("lastName") ?? "").trim();
  const name = [firstName, lastName].filter(Boolean).join(" ");
  const phone = String(formData.get("phone") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const city = String(formData.get("city") ?? "").trim();
  const state = String(formData.get("state") ?? "").trim();

  if (!firstName || !lastName)
    return { error: "First and last name are required." };
  if (!phone && !email)
    return { error: "Add at least one way to contact the lead (phone or email)." };
  if (email && !EMAIL_RE.test(email)) return { error: "Invalid email." };
  return { firstName, lastName, name, phone, email, city, state };
}

/**
 * Inserts a hand-entered lead into the workspace's first open stage. `source`
 * tags where it came from (e.g. "public_form") inside formData.
 */
async function insertManualLead(
  workspaceId: string,
  p: ParsedLeadForm,
  source: string | null,
) {
  // Same landing spot as synced leads: the first open pipeline stage.
  const [defaultStage] = await db()
    .select({ id: schema.stages.id })
    .from(schema.stages)
    .where(
      and(
        eq(schema.stages.workspaceId, workspaceId),
        eq(schema.stages.kind, "open"),
      ),
    )
    .orderBy(asc(schema.stages.position))
    .limit(1);

  const geo = p.city ? await geocodeCityCached(p.city, p.state || null) : null;
  const geoRegion = resolveLeadRegion({
    formState: p.state,
    city: p.city,
    geocodedRegion: geo?.region,
    phone: p.phone,
  });

  const [lead] = await db()
    .insert(schema.leads)
    .values({
      workspaceId,
      platform: "manual",
      // "public_form" marks the shareable /join form — a website capture,
      // not something an agent typed in.
      source: source === "public_form" ? "website" : "manual",
      name: p.name,
      // Keep the explicit split: "Juan Pablo" + "Rivas" can't be recovered
      // from the joined name, and leadNameParts prefers these fields.
      formData: {
        first_name: p.firstName,
        last_name: p.lastName,
        ...(source ? { source } : {}),
      },
      phone: p.phone || null,
      email: p.email || null,
      geoCity: p.city || null,
      geoRegion,
      geoLat: geo ? geo.lat.toFixed(6) : null,
      geoLng: geo ? geo.lng.toFixed(6) : null,
      stageId: defaultStage?.id ?? null,
    })
    .returning({ id: schema.leads.id });

  revalidatePath("/leads");
  revalidatePath("/leads/pipeline");
  revalidatePath("/leads/queue");
  return lead;
}

/**
 * Public counterpart of createManualLead, behind no session: powers the
 * shareable /join/<workspace> form so leads the team captures from ad
 * comments land in MarTech directly. The workspace is resolved by slug, and a
 * honeypot field ("website") quietly drops naive bots.
 */
export async function createPublicLead(
  _prev: ManualLeadState,
  formData: FormData,
): Promise<ManualLeadState> {
  const slug = String(formData.get("workspaceSlug") ?? "").trim();
  // Honeypot: humans never see this field; bots fill it. Pretend success.
  if (String(formData.get("website") ?? "").trim())
    return { success: "Thanks! We'll be in touch shortly." };

  const [ws] = await db()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .limit(1);
  if (!ws) return { error: "This form is no longer available." };

  const parsed = parseLeadForm(formData);
  if ("error" in parsed) return { error: parsed.error };
  // Links in the name or address: a bot. Pretend success, like the honeypot.
  if (looksLikeSpam(parsed))
    return { success: "Thanks! We received your information and will contact you shortly." };

  try {
    await insertManualLead(ws.id, parsed, "public_form");
    return { success: "Thanks! We received your information and will contact you shortly." };
  } catch (err) {
    console.error("[public-lead] insert failed:", err);
    return { error: "Something went wrong — please try again." };
  }
}

export async function smsLead(
  leadId: string,
  text: string,
): Promise<LeadContactResult> {
  if (await isDemoSession())
    return { ok: false, reason: "error", message: DEMO_BLOCKED_MSG };
  const { userId, lead } = await requireLeadAccess(leadId);
  const body = text.trim();
  if (!body) return { ok: false, reason: "error", message: "Message is empty" };
  if (!lead.phone) return { ok: false, reason: "no_phone" };

  let to: string;
  try {
    to = normalizeE164(lead.phone);
  } catch {
    return { ok: false, reason: "bad_phone" };
  }

  let res: Awaited<ReturnType<typeof sendText>>;
  try {
    res = await sendText(userId, to, body);
  } catch (err) {
    if (err instanceof NoProviderConnectedError)
      return { ok: false, reason: "not_connected" };
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  // Same bookkeeping as an in-app email: logged as a sent touch, callback
  // cleared, funnel advanced. The message already left, so a logging failure
  // is reported as exactly that.
  try {
    const [event] = await db()
      .insert(schema.leadEvents)
      .values({
        leadId,
        userId,
        type: "sms",
        payload: {
          manual: false,
          outcome: "sent",
          to,
          text: body,
          messageId: res.id,
          via: res.via,
        },
      })
      .returning({ id: schema.leadEvents.id });
    if (lead.callBackAt)
      await db()
        .update(schema.leads)
        .set({ callBackAt: null })
        .where(eq(schema.leads.id, leadId));
    await maybeAutoAdvance(lead, userId, "sent");
    revalidatePath("/leads");
    revalidatePath("/leads/pipeline");
    return { ok: true, eventId: event.id };
  } catch (err) {
    return {
      ok: false,
      reason: "error",
      message: `SMS sent, but it couldn't be logged: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Full lead detail in the Leads-table row shape — lets other surfaces
 * (e.g. the Pipeline board) open the same LeadDetailSheet on demand.
 */
export async function getLeadDetail(leadId: string): Promise<LeadRow | null> {
  const { lead } = await requireLeadAccess(leadId);
  return getLeadRowById(lead.workspaceId, leadId);
}

/** Board filters as they travel from the page to the client (dates as ISO). */
export interface PipelineSearchFilters {
  regions?: string[];
  cities?: string[];
  agents?: string[];
  start?: string | null;
  end?: string | null;
  dateBy?: PipelineDateBasis;
}

/**
 * Name search across the pipeline, past the board's per-column card cap. Same
 * access rule as the pages: any workspace member (agents included) or agency.
 */
export async function searchPipelineLeads(
  workspaceId: string,
  query: string,
  filters: PipelineSearchFilters = {},
): Promise<PipelineCard[]> {
  const u = await currentUser();
  if (!u) throw new Error("Unauthorized");
  if (!isAgency(u.role) && !(await getWorkspaceRole(u.id, workspaceId))) {
    throw new Error("Forbidden");
  }
  return searchPipelineLeadsData(workspaceId, query, {
    regions: filters.regions,
    cities: filters.cities,
    agents: filters.agents,
    start: filters.start ? new Date(filters.start) : null,
    end: filters.end ? new Date(filters.end) : null,
    dateBy: filters.dateBy === "stage" ? "stage" : "created",
  });
}

/** Whether the current user can send SMS from the platform (RingCentral or Dialpad connected). */
export async function canSendSmsInApp(): Promise<boolean> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return false;
  return (await getActiveProvider(userId)) !== null;
}


export type LeadTextHistoryResult =
  | {
      ok: true;
      messages: {
        id: string;
        direction: "inbound" | "outbound";
        at: string;
        text: string;
        status: string | null;
        /** The agent whose RingCentral extension holds the text, when known. */
        agent: string | null;
      }[];
      /** own = the viewer's messages only; team = everyone's (only for canSeeAllMessages). */
      source: "own" | "team";
      /** Extensions RingCentral wouldn't let us read. */
      unreadable: number;
    }
  | { ok: false; reason: "no_phone" | "not_connected" | "no_permission" | "error"; message?: string };

/**
 * The viewer's own RingCentral text history with the lead (sent and
 * received), straight from RingCentral — up to a year back, so texts sent
 * outside the platform (the RingCentral app, a desk phone) show up too.
 *
 * Everyone sees only their own messages — never a teammate's — except the
 * users canSeeAllMessages() names, who see the whole workspace's. With the
 * account credential extensions are read directly; otherwise each person's
 * own RingCentral connection.
 */
export async function getLeadTextHistory(leadId: string): Promise<LeadTextHistoryResult> {
  const { lead, userId } = await requireLeadAccess(leadId);
  if (!lead.phone) return { ok: false, reason: "no_phone" };
  let e164: string;
  try {
    e164 = normalizeE164(lead.phone);
  } catch {
    return { ok: false, reason: "no_phone" };
  }
  const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
  const toRow = (m: {
    id: string;
    direction: "inbound" | "outbound";
    at: string;
    text: string;
    status: string | null;
  }) => ({ id: m.id, direction: m.direction, at: m.at, text: m.text, status: m.status, agent: null });
  try {
    if (canSeeAllMessages(userId)) return await teamTextHistory(lead.workspaceId, userId, e164, since);
    if (await isAccountSyncConfigured()) {
      const own = await db()
        .select({ extensionId: schema.rcExtensions.extensionId })
        .from(schema.rcExtensions)
        .where(eq(schema.rcExtensions.userId, userId));
      if (own.length > 0) {
        const r = await smsHistoryForTeam(
          e164,
          since,
          own.map((e) => e.extensionId),
        );
        return { ok: true, messages: r.messages.map(toRow), source: "own", unreadable: r.unreadable };
      }
    }
    const r = await smsHistoryForNumber(userId, e164, since);
    return { ok: true, messages: r.map(toRow), source: "own", unreadable: 0 };
  } catch (err) {
    if (err instanceof RingCentralNotConnectedError) return { ok: false, reason: "not_connected" };
    if (err instanceof RingCentralPermissionError) return { ok: false, reason: "no_permission" };
    return { ok: false, reason: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The whole workspace's texts with a lead, labeled by agent. Only for the
 * users canSeeAllMessages() names — getLeadTextHistory checks before calling.
 */
async function teamTextHistory(
  workspaceId: string,
  viewerId: string,
  e164: string,
  since: Date,
): Promise<LeadTextHistoryResult> {
  if (await isAccountSyncConfigured()) {
    const extensions = await db()
      .select({ extensionId: schema.rcExtensions.extensionId, name: schema.users.name })
      .from(schema.rcExtensions)
      .innerJoin(schema.users, eq(schema.users.id, schema.rcExtensions.userId));
    const agentByExtension = new Map(extensions.map((e) => [e.extensionId, e.name]));
    const r = await smsHistoryForTeam(
      e164,
      since,
      extensions.map((e) => e.extensionId),
    );
    return {
      ok: true,
      messages: r.messages.map((m) => ({
        id: m.id,
        direction: m.direction,
        at: m.at,
        text: m.text,
        status: m.status,
        agent: agentByExtension.get(m.extensionId) ?? r.names.get(m.extensionId) ?? null,
      })),
      source: "team",
      unreadable: r.unreadable,
    };
  }
  // The workspace's agents who connected RingCentral in Vivo, plus the viewer.
  const agents = await db()
    .select({ id: schema.users.id, name: schema.users.name })
    .from(schema.users)
    .innerJoin(schema.workspaceMembers, eq(schema.workspaceMembers.userId, schema.users.id))
    .where(
      and(
        eq(schema.workspaceMembers.workspaceId, workspaceId),
        isNotNull(schema.users.rcRefreshTokenEnc),
      ),
    );
  const nameById = new Map(agents.map((a) => [a.id, a.name]));
  const ids = new Set([viewerId, ...agents.map((a) => a.id)]);
  const r = await smsHistoryAcrossAgents([...ids], e164, since);
  return {
    ok: true,
    messages: r.messages.map((m) => ({
      id: m.id,
      direction: m.direction,
      at: m.at,
      text: m.text,
      status: m.status,
      agent: nameById.get(m.userId) ?? null,
    })),
    source: "team",
    unreadable: r.unreadable,
  };
}

