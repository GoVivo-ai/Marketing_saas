"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getWorkspaceContext } from "@/lib/data";
import { canUseDispatch, currentUser } from "@/lib/permissions";
import { isDemoSession, DEMO_BLOCKED_MSG } from "@/lib/demo";
import { normalizeLanguage, normalizeMdd, normalizeName, normalizePhone } from "@/lib/dispatch/normalize";
import { searchDriversLite, todayPacific } from "@/lib/dispatch/data";
import { getPortalRun } from "@/lib/dispatch/portal-views";
import { readLookup, requestLookup, type LookupRequest, type LookupState } from "@/lib/dispatch/run-lookup";
import {
  autoLinkDrivers,
  getLeadSuggestions,
  searchLeadsToLink,
  setDriverLead,
  type AutoLinkResult,
  type DriverLeadInfo,
  type LeadSuggestion,
} from "@/lib/dispatch/lead-link";

export type ActionResult = { ok: true; id?: string } | { ok: false; message: string };

const NOTE_KINDS = new Set(["note", "call", "declined", "incident", "compliance", "status"]);
const DRIVER_STATUSES = new Set(["onboarding", "active", "on_hold", "inactive"]);
const ELIGIBILITY = new Set(["eligible", "not_eligible", "not_on_portal", "unknown"]);
const COVER_STATUSES = new Set(["open", "covered", "uncovered"]);

const str = (v: FormDataEntryValue | null | undefined) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? null : s;
};
const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Active workspace + the user, or a refusal. Every write goes through here. */
async function guard(): Promise<
  { ok: true; workspaceId: string; userId: string } | { ok: false; message: string }
> {
  if (await isDemoSession()) return { ok: false, message: DEMO_BLOCKED_MSG };
  const u = await currentUser();
  if (!u) return { ok: false, message: "Sign in again." };
  const { active } = await getWorkspaceContext();
  if (!active) return { ok: false, message: "No workspace selected." };
  if (!(await canUseDispatch(active.id))) return { ok: false, message: "You don't have access to Dispatch." };
  return { ok: true, workspaceId: active.id, userId: u.id };
}

async function ownDriver(workspaceId: string, driverId: string) {
  const [row] = await db()
    .select({ id: schema.drivers.id, name: schema.drivers.name, mdd: schema.drivers.mdd, area: schema.drivers.area, status: schema.drivers.status })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.id, driverId), eq(schema.drivers.workspaceId, workspaceId)))
    .limit(1);
  return row ?? null;
}

function revalidateDispatch(driverId?: string | null) {
  revalidatePath("/dispatch", "layout");
  if (driverId) revalidatePath(`/dispatch/drivers/${driverId}`);
}

// ─── Timeline ────────────────────────────────────────────────────────────

export async function addDriverEvent(
  driverId: string,
  input: { kind: string; body: string; occurredOn?: string | null },
): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  if (!NOTE_KINDS.has(input.kind)) return { ok: false, message: "Unknown entry type." };
  const body = input.body.trim();
  if (!body) return { ok: false, message: "Write something first." };
  if (!(await ownDriver(g.workspaceId, driverId))) return { ok: false, message: "Driver not found." };
  const occurredAt = isDay(input.occurredOn ?? null) ? new Date(`${input.occurredOn}T12:00:00Z`) : new Date();
  const [row] = await db()
    .insert(schema.driverEvents)
    .values({ workspaceId: g.workspaceId, driverId, kind: input.kind, body, occurredAt, authorId: g.userId })
    .returning({ id: schema.driverEvents.id });
  revalidateDispatch(driverId);
  return { ok: true, id: row.id };
}

/** Logged when someone dials a driver from MARTECH, so the profile shows the touch. */
export async function logDriverCall(driverId: string): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  if (!(await ownDriver(g.workspaceId, driverId))) return { ok: false, message: "Driver not found." };
  await db()
    .insert(schema.driverEvents)
    .values({ workspaceId: g.workspaceId, driverId, kind: "call", body: "Called from MARTECH", authorId: g.userId });
  revalidateDispatch(driverId);
  return { ok: true };
}

// ─── Drivers ─────────────────────────────────────────────────────────────

function driverFields(form: FormData) {
  const name = str(form.get("name"));
  const status = str(form.get("status")) ?? "active";
  const eligibility = str(form.get("eligibility")) ?? "unknown";
  return {
    name,
    status: DRIVER_STATUSES.has(status) ? status : "active",
    eligibility: ELIGIBILITY.has(eligibility) ? eligibility : "unknown",
    eligibilityNote: str(form.get("eligibilityNote")),
    mdd: normalizeMdd(form.get("mdd")),
    phone: normalizePhone(form.get("phone")),
    phoneAlt: normalizePhone(form.get("phoneAlt")),
    email: str(form.get("email"))?.toLowerCase() ?? null,
    state: str(form.get("state")),
    area: str(form.get("area")),
    address: str(form.get("address")),
    language: normalizeLanguage(form.get("language")),
    hasRoutes: form.get("hasRoutes") !== "off",
    emergencyName: str(form.get("emergencyName")),
    emergencyPhone: normalizePhone(form.get("emergencyPhone")),
    emergencyRelation: str(form.get("emergencyRelation")),
    notes: str(form.get("notes")),
  };
}

export async function createDriver(form: FormData): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  const f = driverFields(form);
  if (!f.name) return { ok: false, message: "Name is required." };
  if (f.mdd) {
    const [dup] = await db()
      .select({ id: schema.drivers.id, name: schema.drivers.name })
      .from(schema.drivers)
      .where(and(eq(schema.drivers.workspaceId, g.workspaceId), eq(schema.drivers.mdd, f.mdd)))
      .limit(1);
    if (dup) return { ok: false, message: `MDD ${f.mdd} already belongs to ${dup.name}.` };
  }
  const leadId = str(form.get("leadId"));
  const [row] = await db()
    .insert(schema.drivers)
    .values({
      ...f,
      name: f.name,
      normName: normalizeName(f.name),
      workspaceId: g.workspaceId,
      leadId,
      eligibilityCheckedAt: f.eligibility !== "unknown" ? new Date() : null,
    })
    .returning({ id: schema.drivers.id });
  await db().insert(schema.driverEvents).values({
    workspaceId: g.workspaceId,
    driverId: row.id,
    kind: "status",
    body: leadId ? "Added to the roster from their lead" : "Added to the roster",
    authorId: g.userId,
  });
  if (leadId)
    await db()
      .update(schema.drivers)
      .set({ leadLinkVia: "manual", leadLinkedAt: new Date() })
      .where(eq(schema.drivers.id, row.id));
  else await linkQuietly(g.workspaceId, row.id, g.userId);
  revalidateDispatch(row.id);
  return { ok: true, id: row.id };
}

export async function updateDriver(driverId: string, form: FormData): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  const prev = await ownDriver(g.workspaceId, driverId);
  if (!prev) return { ok: false, message: "Driver not found." };
  const f = driverFields(form);
  if (!f.name) return { ok: false, message: "Name is required." };
  if (f.mdd && f.mdd !== prev.mdd) {
    const [dup] = await db()
      .select({ name: schema.drivers.name })
      .from(schema.drivers)
      .where(and(eq(schema.drivers.workspaceId, g.workspaceId), eq(schema.drivers.mdd, f.mdd)))
      .limit(1);
    if (dup) return { ok: false, message: `MDD ${f.mdd} already belongs to ${dup.name}.` };
  }
  const [before] = await db()
    .select({ eligibility: schema.drivers.eligibility })
    .from(schema.drivers)
    .where(eq(schema.drivers.id, driverId));
  await db()
    .update(schema.drivers)
    .set({
      ...f,
      name: f.name,
      normName: normalizeName(f.name),
      ...(before?.eligibility !== f.eligibility ? { eligibilityCheckedAt: new Date() } : {}),
      updatedAt: new Date(),
    })
    .where(eq(schema.drivers.id, driverId));
  if (prev.status !== f.status) {
    await db().insert(schema.driverEvents).values({
      workspaceId: g.workspaceId,
      driverId,
      kind: "status",
      body: `Status: ${prev.status} → ${f.status}`,
      authorId: g.userId,
    });
  }
  if (before && before.eligibility !== f.eligibility) {
    await db().insert(schema.driverEvents).values({
      workspaceId: g.workspaceId,
      driverId,
      kind: "compliance",
      body: `Eligibility: ${before.eligibility.replace("_", " ")} → ${f.eligibility.replace("_", " ")}${f.eligibilityNote ? ` — ${f.eligibilityNote}` : ""}`,
      authorId: g.userId,
    });
  }
  // A phone or email added now may be the one their lead carried.
  await linkQuietly(g.workspaceId, driverId, g.userId);
  revalidateDispatch(driverId);
  return { ok: true, id: driverId };
}

/** Links one driver to their lead if a strong match exists; never fails the edit. */
async function linkQuietly(workspaceId: string, driverId: string, userId: string) {
  try {
    await autoLinkDrivers(workspaceId, { onlyDriverIds: [driverId], userId });
  } catch (err) {
    console.error("[dispatch] lead link failed:", err instanceof Error ? err.message : err);
  }
}

// ─── Lead link ───────────────────────────────────────────────────────────

export async function linkDriverToLead(driverId: string, leadId: string): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  const r = await setDriverLead(g.workspaceId, driverId, leadId, g.userId);
  if (r.ok) revalidateDispatch(driverId);
  return r;
}

export async function unlinkDriverLead(driverId: string): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  const r = await setDriverLead(g.workspaceId, driverId, null, g.userId);
  if (r.ok) revalidateDispatch(driverId);
  return r;
}

export async function suggestLeadsForDriver(driverId: string): Promise<LeadSuggestion[]> {
  const g = await guard();
  if (!g.ok) return [];
  const [driver] = await db()
    .select({
      id: schema.drivers.id,
      name: schema.drivers.name,
      phone: schema.drivers.phone,
      phoneAlt: schema.drivers.phoneAlt,
      email: schema.drivers.email,
    })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.id, driverId), eq(schema.drivers.workspaceId, g.workspaceId)))
    .limit(1);
  return driver ? getLeadSuggestions(g.workspaceId, driver) : [];
}

export async function findLeadsToLink(driverId: string, q: string): Promise<DriverLeadInfo[]> {
  const g = await guard();
  if (!g.ok) return [];
  return searchLeadsToLink(g.workspaceId, q, driverId);
}

/** "Match leads now" on the Sources tab: links every driver with a phone or email match. */
export async function runLeadMatching(): Promise<{ ok: true; result: AutoLinkResult } | { ok: false; message: string }> {
  const g = await guard();
  if (!g.ok) return g;
  const { links: _links, ...result } = await autoLinkDrivers(g.workspaceId, { userId: g.userId });
  void _links;
  revalidateDispatch();
  return { ok: true, result };
}

export async function searchDrivers(q: string) {
  const g = await guard();
  if (!g.ok || q.trim().length < 2) return [];
  return searchDriversLite(g.workspaceId, q.trim());
}

// ─── Covers ──────────────────────────────────────────────────────────────

export async function saveCover(coverId: string | null, form: FormData): Promise<ActionResult> {
  const g = await guard();
  if (!g.ok) return g;
  const driverId = str(form.get("driverId"));
  const rescueDriverId = str(form.get("rescueDriverId"));
  const driver = driverId ? await ownDriver(g.workspaceId, driverId) : null;
  const rescue = rescueDriverId ? await ownDriver(g.workspaceId, rescueDriverId) : null;
  const driverName = driver?.name ?? str(form.get("driverName"));
  if (!driverName) return { ok: false, message: "Pick the driver who can't make it." };
  const affectedOn = str(form.get("affectedOn"));
  if (!isDay(affectedOn)) return { ok: false, message: "Pick the day they can't drive." };
  const calledOn = str(form.get("calledOn")) ?? todayPacific();
  if (!isDay(calledOn)) return { ok: false, message: "Invalid call date." };
  const paymentRaw = str(form.get("payment"));
  const payment = paymentRaw ? Number(paymentRaw.replace(/[$,\s]/g, "")) : null;
  if (payment !== null && !Number.isFinite(payment)) return { ok: false, message: "Payment must be a number." };
  const rescueDriverName = rescue?.name ?? str(form.get("rescueDriverName"));
  const statusIn = str(form.get("status"));
  const status = statusIn && COVER_STATUSES.has(statusIn) ? statusIn : rescueDriverName ? "covered" : "open";

  const values = {
    calledOn,
    affectedOn,
    receivedBy: str(form.get("receivedBy")),
    company: str(form.get("company")) ?? "EverDriven",
    driverId: driver?.id ?? null,
    driverName,
    area: str(form.get("area")) ?? driver?.area ?? null,
    reason: str(form.get("reason")),
    runs: str(form.get("runs")),
    rescueDriverId: rescue?.id ?? null,
    rescueDriverName,
    rescueMdd: rescue?.mdd ?? normalizeMdd(form.get("rescueMdd")),
    changedInPortalBy: str(form.get("changedInPortalBy")),
    payment: payment === null ? null : payment.toFixed(2),
    comments: str(form.get("comments")),
    status,
    updatedAt: new Date(),
  };

  let id = coverId;
  if (coverId) {
    const res = await db()
      .update(schema.driverCovers)
      .set(values)
      .where(and(eq(schema.driverCovers.id, coverId), eq(schema.driverCovers.workspaceId, g.workspaceId)))
      .returning({ id: schema.driverCovers.id });
    if (!res.length) return { ok: false, message: "Absence not found." };
  } else {
    const [row] = await db()
      .insert(schema.driverCovers)
      .values({ ...values, workspaceId: g.workspaceId, receivedById: g.userId, createdById: g.userId })
      .returning({ id: schema.driverCovers.id });
    id = row.id;
  }
  revalidateDispatch(driver?.id);
  if (rescue) revalidatePath(`/dispatch/drivers/${rescue.id}`);
  return { ok: true, id: id ?? undefined };
}

/** "Show addresses & names" on a run: asks the connector to read that one run from the portal. */
export async function lookUpRun(runId: string): Promise<LookupRequest> {
  const g = await guard();
  if (!g.ok) return { ok: false, message: g.message };
  const row = await getPortalRun(g.workspaceId, runId);
  if (!row) return { ok: false, message: "That run isn't in Dispatch anymore." };
  return requestLookup(g.workspaceId, g.userId, row.run.vehicleRunId);
}

/** Whether the portal has answered; the answer is handed over once and not kept. */
export async function readRunLookup(lookupId: string): Promise<LookupState> {
  const g = await guard();
  if (!g.ok) return { status: "error", message: g.message };
  return readLookup(g.workspaceId, g.userId, lookupId);
}
