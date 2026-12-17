/**
 * Driver ↔ lead: which lead (and so which channel and campaign) a driver came
 * from. `drivers.lead_id` is the key — the lead's id is the person's single
 * identifier from the first touch on, so nothing new has to be issued.
 *
 * Links are made three ways:
 *  - From now on, by construction: when a lead enters Contractor Compliance
 *    the driver is created (status onboarding) already linked; when the portal
 *    later lists them, their MDD is adopted by that same record (portal-data).
 *  - For drivers already on the roster, automatically, only on a strong key:
 *    the phone (last 10 digits, main or alternate) or the email. A name alone
 *    never links — two people share names — it is offered as a suggestion that
 *    someone confirms on the driver's profile or the Sources tab.
 *  - By hand: pick the lead, or unlink. An unlinked driver is marked `none`
 *    and the matcher leaves them alone for good.
 *
 * A lead belongs to one driver: a lead another driver already holds is never
 * linked again, and two unlinked drivers matching the same lead are left for
 * a person to decide.
 */
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { deriveLeadSource, leadSourceLabel, type LeadSource } from "@/lib/lead-source";
import { normalizeName, normalizePhone } from "./normalize";

export type LinkVia = "phone" | "email" | "cc" | "manual" | "import" | "none";

export const LINK_VIA_LABEL: Record<Exclude<LinkVia, "none">, string> = {
  phone: "matched by phone",
  email: "matched by email",
  cc: "added when the lead entered Contractor Compliance",
  manual: "linked by hand",
  import: "matched by phone in the roster import",
};

export function linkViaLabel(via: string | null): string | null {
  return via && via !== "none" ? (LINK_VIA_LABEL[via as Exclude<LinkVia, "none">] ?? null) : null;
}

// ─── Pure matching ───────────────────────────────────────────────────────

/** Last 10 digits of a US number — how phones are compared. */
export function phoneKey(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return d.slice(1);
  return d.length === 10 ? d : null;
}

export function emailKey(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  return s.includes("@") ? s : null;
}

export interface LeadKey {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  ccStatus: string | null;
  createdAt: Date;
}

export interface DriverKey {
  id: string;
  name: string;
  phone: string | null;
  phoneAlt: string | null;
  email: string | null;
  leadId: string | null;
  leadLinkVia: string | null;
}

export interface LeadIndex {
  byPhone: Map<string, LeadKey[]>;
  byEmail: Map<string, LeadKey[]>;
  byName: Map<string, LeadKey[]>;
}

export function indexLeads(leads: LeadKey[]): LeadIndex {
  const idx: LeadIndex = { byPhone: new Map(), byEmail: new Map(), byName: new Map() };
  const add = (m: Map<string, LeadKey[]>, k: string | null, l: LeadKey) => {
    if (!k) return;
    const list = m.get(k);
    if (list) list.push(l);
    else m.set(k, [l]);
  };
  for (const l of leads) {
    add(idx.byPhone, phoneKey(l.phone), l);
    add(idx.byEmail, emailKey(l.email), l);
    if (l.name) add(idx.byName, normalizeName(l.name) || null, l);
  }
  return idx;
}

/**
 * The same person often arrives more than once (an ad form, then the hiring
 * portal). The lead the team took into Contractor Compliance is the one that
 * became the driver; otherwise the first one, where they were found.
 */
export function preferredLead(candidates: LeadKey[]): LeadKey | null {
  const unique = [...new Map(candidates.map((l) => [l.id, l])).values()];
  if (unique.length === 0) return null;
  return unique.sort(
    (a, b) => Number(!!b.ccStatus) - Number(!!a.ccStatus) || a.createdAt.getTime() - b.createdAt.getTime(),
  )[0];
}

/** A strong match (phone, then email) for one driver, or null. Name never counts here. */
export function strongMatch(driver: Pick<DriverKey, "phone" | "phoneAlt" | "email">, idx: LeadIndex) {
  const byPhone = [phoneKey(driver.phone), phoneKey(driver.phoneAlt)].flatMap((k) => (k ? (idx.byPhone.get(k) ?? []) : []));
  const phoneLead = preferredLead(byPhone);
  if (phoneLead) return { lead: phoneLead, via: "phone" as const };
  const e = emailKey(driver.email);
  const emailLead = preferredLead(e ? (idx.byEmail.get(e) ?? []) : []);
  if (emailLead) return { lead: emailLead, via: "email" as const };
  return null;
}

/** Leads with exactly the driver's name — only ever offered, never linked on their own. */
export function nameMatches(driverName: string, idx: LeadIndex): LeadKey[] {
  const k = normalizeName(driverName);
  return k ? (idx.byName.get(k) ?? []) : [];
}

export interface PlannedLink {
  driverId: string;
  leadId: string;
  via: "phone" | "email";
}

/**
 * Which unlinked drivers can be linked automatically. Skips drivers someone
 * unlinked (`none`), leads another driver already holds, and any lead two
 * drivers would both claim (a shared family phone, say) — those wait for a person.
 */
export function planAutoLinks(drivers: DriverKey[], leads: LeadKey[]): { links: PlannedLink[]; ambiguous: string[] } {
  const idx = indexLeads(leads);
  const taken = new Set(drivers.filter((d) => d.leadId).map((d) => d.leadId!));
  const claims = new Map<string, PlannedLink[]>();
  for (const d of drivers) {
    if (d.leadId || d.leadLinkVia === "none") continue;
    const m = strongMatch(d, idx);
    if (!m || taken.has(m.lead.id)) continue;
    const list = claims.get(m.lead.id) ?? [];
    list.push({ driverId: d.id, leadId: m.lead.id, via: m.via });
    claims.set(m.lead.id, list);
  }
  const links: PlannedLink[] = [];
  const ambiguous: string[] = [];
  for (const list of claims.values()) {
    if (list.length === 1) links.push(list[0]);
    else ambiguous.push(...list.map((l) => l.driverId));
  }
  return { links, ambiguous };
}

// ─── Database ────────────────────────────────────────────────────────────

async function loadLeadKeys(workspaceId: string): Promise<LeadKey[]> {
  return db()
    .select({
      id: schema.leads.id,
      name: schema.leads.name,
      phone: schema.leads.phone,
      email: schema.leads.email,
      ccStatus: schema.leads.ccStatus,
      createdAt: schema.leads.createdAt,
    })
    .from(schema.leads)
    .where(eq(schema.leads.workspaceId, workspaceId));
}

async function loadDriverKeys(workspaceId: string): Promise<DriverKey[]> {
  return db()
    .select({
      id: schema.drivers.id,
      name: schema.drivers.name,
      phone: schema.drivers.phone,
      phoneAlt: schema.drivers.phoneAlt,
      email: schema.drivers.email,
      leadId: schema.drivers.leadId,
      leadLinkVia: schema.drivers.leadLinkVia,
    })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId));
}

export interface AutoLinkResult {
  checked: number;
  linked: number;
  byPhone: number;
  byEmail: number;
  ambiguous: number;
}

/**
 * Links every unlinked driver of a workspace that has a strong match. Safe to
 * run any time (nightly, after an edit, from the Sources tab): it only fills
 * empty links. `onlyDriverIds` limits the writes, not the view — leads held by
 * other drivers still count as taken.
 */
export async function autoLinkDrivers(
  workspaceId: string,
  opts: { onlyDriverIds?: string[]; dryRun?: boolean; userId?: string | null } = {},
): Promise<AutoLinkResult & { links: PlannedLink[] }> {
  const [drivers, leads] = await Promise.all([loadDriverKeys(workspaceId), loadLeadKeys(workspaceId)]);
  const plan = planAutoLinks(drivers, leads);
  const only = opts.onlyDriverIds ? new Set(opts.onlyDriverIds) : null;
  const links = only ? plan.links.filter((l) => only.has(l.driverId)) : plan.links;
  const result = {
    checked: drivers.filter((d) => !d.leadId && d.leadLinkVia !== "none" && (!only || only.has(d.id))).length,
    linked: links.length,
    byPhone: links.filter((l) => l.via === "phone").length,
    byEmail: links.filter((l) => l.via === "email").length,
    ambiguous: plan.ambiguous.filter((id) => !only || only.has(id)).length,
    links,
  };
  if (opts.dryRun || links.length === 0) return result;

  const now = new Date();
  for (let i = 0; i < links.length; i += 500) {
    const chunk = JSON.stringify(links.slice(i, i + 500).map((l) => ({ id: l.driverId, lead: l.leadId, via: l.via })));
    // Only fills empty links: a person may have linked or unlinked meanwhile.
    await db().execute(sql`
      update ${schema.drivers} as d set
        lead_id = c.lead,
        lead_link_via = c.via,
        lead_linked_at = ${now.toISOString()}::timestamptz,
        updated_at = ${now.toISOString()}::timestamptz
      from jsonb_to_recordset(${chunk}::jsonb) as c(id text, lead text, via text)
      where d.id = c.id and d.lead_id is null and d.lead_link_via is distinct from 'none'`);
  }
  await db()
    .insert(schema.driverEvents)
    .values(
      links.map((l) => ({
        workspaceId,
        driverId: l.driverId,
        kind: "status",
        body: `Linked to the lead they came from (${LINK_VIA_LABEL[l.via]}).`,
        occurredAt: now,
        authorId: opts.userId ?? null,
        meta: { source: "lead-link", leadId: l.leadId, via: l.via },
      })),
    );
  return result;
}

/** Workspaces that keep a driver roster — the only ones the lead link applies to. */
export async function workspacesWithRoster(): Promise<string[]> {
  const rows = await db().selectDistinct({ id: schema.drivers.workspaceId }).from(schema.drivers);
  return rows.map((r) => r.id);
}

async function hasRoster(workspaceId: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: schema.drivers.id })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId))
    .limit(1);
  return !!row;
}

export type CcDriverOutcome =
  | { action: "none"; reason: "no_roster" | "not_in_cc" | "no_name" | "same_name_unlinked" }
  | { action: "already"; driverId: string }
  | { action: "linked"; driverId: string; via: "phone" | "email" }
  | { action: "created"; driverId: string };

/**
 * A lead in Contractor Compliance is on its way to being a driver: give it a
 * roster record now (status onboarding, linked to the lead), so the link
 * exists from the start instead of being guessed later. Reuses an unlinked
 * driver with the same phone or email; a driver with only the same name is
 * left for a person to confirm rather than duplicated. Workspaces without a
 * roster are skipped.
 */
export async function ensureDriverForCcLead(leadId: string, userId: string | null): Promise<CcDriverOutcome> {
  const [lead] = await db()
    .select({
      id: schema.leads.id,
      workspaceId: schema.leads.workspaceId,
      name: schema.leads.name,
      phone: schema.leads.phone,
      email: schema.leads.email,
      ccStatus: schema.leads.ccStatus,
      createdAt: schema.leads.createdAt,
    })
    .from(schema.leads)
    .where(eq(schema.leads.id, leadId))
    .limit(1);
  if (!lead || !lead.ccStatus) return { action: "none", reason: "not_in_cc" };
  if (!(await hasRoster(lead.workspaceId))) return { action: "none", reason: "no_roster" };

  const [held] = await db()
    .select({ id: schema.drivers.id })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.workspaceId, lead.workspaceId), eq(schema.drivers.leadId, lead.id)))
    .limit(1);
  if (held) return { action: "already", driverId: held.id };

  const drivers = await loadDriverKeys(lead.workspaceId);
  const unlinked = drivers.filter((d) => !d.leadId && d.leadLinkVia !== "none");
  const idx = indexLeads([lead]);
  const strong = unlinked.filter((d) => strongMatch(d, idx));
  const now = new Date();
  if (strong.length === 1) {
    const via = strongMatch(strong[0], idx)!.via;
    await db()
      .update(schema.drivers)
      .set({ leadId: lead.id, leadLinkVia: via, leadLinkedAt: now, updatedAt: now })
      .where(and(eq(schema.drivers.id, strong[0].id), isNull(schema.drivers.leadId)));
    await db().insert(schema.driverEvents).values({
      workspaceId: lead.workspaceId,
      driverId: strong[0].id,
      kind: "status",
      body: `Linked to the lead they came from (${LINK_VIA_LABEL[via]}) when it entered Contractor Compliance.`,
      authorId: userId,
      meta: { source: "lead-link", leadId: lead.id, via },
    });
    return { action: "linked", driverId: strong[0].id, via };
  }
  if (strong.length > 1) return { action: "none", reason: "same_name_unlinked" };

  const name = lead.name?.replace(/\s+/g, " ").trim();
  if (!name) return { action: "none", reason: "no_name" };
  const norm = normalizeName(name);
  if (unlinked.some((d) => normalizeName(d.name) === norm)) return { action: "none", reason: "same_name_unlinked" };

  const [row] = await db()
    .insert(schema.drivers)
    .values({
      workspaceId: lead.workspaceId,
      leadId: lead.id,
      leadLinkVia: "cc",
      leadLinkedAt: now,
      name,
      normName: norm,
      phone: normalizePhone(lead.phone),
      email: emailKey(lead.email),
      status: "onboarding",
      eligibility: "unknown",
    })
    .returning({ id: schema.drivers.id });
  await db().insert(schema.driverEvents).values({
    workspaceId: lead.workspaceId,
    driverId: row.id,
    kind: "status",
    body: "Added to the roster when their lead entered Contractor Compliance.",
    authorId: userId,
    meta: { source: "lead-link", leadId: lead.id, via: "cc" },
  });
  return { action: "created", driverId: row.id };
}

/**
 * Keeps the onboarding record in step with the lead's Contractor Compliance
 * state: an abandoned onboarding retires the record (inactive); picking it up
 * again brings it back. Only touches drivers not yet on the portal (no MDD)
 * and still in those two states — a real driver's status is never changed here.
 */
export async function syncCcDriverStatus(leadId: string, ccStatus: string, userId: string | null) {
  const [driver] = await db()
    .select({ id: schema.drivers.id, workspaceId: schema.drivers.workspaceId, status: schema.drivers.status })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.leadId, leadId), isNull(schema.drivers.mdd)))
    .limit(1);
  if (!driver) return;
  const to =
    ccStatus === "abandoned" && driver.status === "onboarding"
      ? "inactive"
      : ccStatus !== "abandoned" && driver.status === "inactive"
        ? "onboarding"
        : null;
  if (!to) return;
  await db().update(schema.drivers).set({ status: to, updatedAt: new Date() }).where(eq(schema.drivers.id, driver.id));
  await db().insert(schema.driverEvents).values({
    workspaceId: driver.workspaceId,
    driverId: driver.id,
    kind: "status",
    body:
      to === "inactive"
        ? "Status: onboarding → inactive — their Contractor Compliance onboarding was marked abandoned."
        : "Status: inactive → onboarding — their Contractor Compliance onboarding was picked up again.",
    authorId: userId,
    meta: { source: "lead-link", ccStatus },
  });
}

/**
 * Called after any change to a lead's Contractor Compliance state. Never
 * throws: the lead action already succeeded, and the roster can catch up later.
 */
export async function onLeadCcChange(leadId: string, userId: string | null) {
  try {
    const [lead] = await db()
      .select({ ccStatus: schema.leads.ccStatus })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId))
      .limit(1);
    if (!lead?.ccStatus) return;
    const outcome = await ensureDriverForCcLead(leadId, userId);
    await syncCcDriverStatus(leadId, lead.ccStatus, userId);
    return outcome;
  } catch (err) {
    console.error("[lead-link] CC → driver failed:", err instanceof Error ? err.message : err);
  }
}

// ─── Reads for the UI ────────────────────────────────────────────────────

export interface DriverLeadInfo {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  createdAt: Date;
  source: LeadSource;
  sourceLabel: string;
  campaign: string | null;
  stage: string | null;
  ccStatus: string | null;
}

const leadInfoColumns = {
  id: schema.leads.id,
  name: schema.leads.name,
  phone: schema.leads.phone,
  email: schema.leads.email,
  createdAt: schema.leads.createdAt,
  platform: schema.leads.platform,
  source: schema.leads.source,
  formSource: sql<string | null>`${schema.leads.formData}->>'source'`,
  campaign: schema.campaigns.name,
  stage: schema.stages.name,
  ccStatus: schema.leads.ccStatus,
};

type LeadInfoRow = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  createdAt: Date;
  platform: string;
  source: string | null;
  formSource: string | null;
  campaign: string | null;
  stage: string | null;
  ccStatus: string | null;
};

export function leadSourceOf(r: { source: string | null; platform: string; formSource: string | null }): LeadSource {
  return (r.source as LeadSource | null) ?? deriveLeadSource(r.platform, r.formSource ? { source: r.formSource } : null);
}

function toInfo(r: LeadInfoRow): DriverLeadInfo {
  const source = leadSourceOf(r);
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    createdAt: r.createdAt,
    source,
    sourceLabel: leadSourceLabel(source),
    campaign: r.campaign,
    stage: r.stage,
    ccStatus: r.ccStatus,
  };
}

async function leadInfos(workspaceId: string, where: ReturnType<typeof and>, limit = 20) {
  const rows = await db()
    .select(leadInfoColumns)
    .from(schema.leads)
    .leftJoin(schema.campaigns, eq(schema.campaigns.id, schema.leads.campaignId))
    .leftJoin(schema.stages, eq(schema.stages.id, schema.leads.stageId))
    .where(and(eq(schema.leads.workspaceId, workspaceId), where))
    .orderBy(desc(schema.leads.createdAt))
    .limit(limit);
  return rows.map(toInfo);
}

export async function getDriverLead(workspaceId: string, leadId: string): Promise<DriverLeadInfo | null> {
  const [info] = await leadInfos(workspaceId, and(eq(schema.leads.id, leadId)), 1);
  return info ?? null;
}

/** Leads held by another driver can't be offered. */
async function heldLeadIds(workspaceId: string, leadIds: string[], exceptDriverId?: string): Promise<Set<string>> {
  if (leadIds.length === 0) return new Set();
  const rows = await db()
    .select({ leadId: schema.drivers.leadId })
    .from(schema.drivers)
    .where(
      and(
        eq(schema.drivers.workspaceId, workspaceId),
        inArray(schema.drivers.leadId, leadIds),
        ...(exceptDriverId ? [ne(schema.drivers.id, exceptDriverId)] : []),
      ),
    );
  return new Set(rows.map((r) => r.leadId!));
}

export interface LeadSuggestion extends DriverLeadInfo {
  reason: "phone" | "email" | "name";
}

/** Candidates for an unlinked driver: strong matches first (when ambiguous), then same-name leads. */
export async function getLeadSuggestions(
  workspaceId: string,
  driver: Pick<DriverKey, "id" | "name" | "phone" | "phoneAlt" | "email">,
): Promise<LeadSuggestion[]> {
  const phones = [phoneKey(driver.phone), phoneKey(driver.phoneAlt)].filter((p): p is string => !!p);
  const email = emailKey(driver.email);
  const words = normalizeName(driver.name).split(" ").filter((w) => w.length > 1);
  const conds = [
    ...phones.map((p) => ilike(schema.leads.phone, `%${p.slice(0, 3)}%${p.slice(3, 6)}%${p.slice(6)}`)),
    ...(email ? [sql`lower(trim(${schema.leads.email})) = ${email}`] : []),
    // A cheap prefilter on first + last word; the exact name check runs below.
    ...(words.length >= 2
      ? [and(ilike(schema.leads.name, `%${words[0]}%`), ilike(schema.leads.name, `%${words[words.length - 1]}%`))]
      : []),
  ];
  if (conds.length === 0) return [];
  const rows = await db()
    .select({ ...leadInfoColumns })
    .from(schema.leads)
    .leftJoin(schema.campaigns, eq(schema.campaigns.id, schema.leads.campaignId))
    .leftJoin(schema.stages, eq(schema.stages.id, schema.leads.stageId))
    .where(and(eq(schema.leads.workspaceId, workspaceId), or(...conds)))
    .orderBy(desc(schema.leads.createdAt))
    .limit(50);
  const norm = normalizeName(driver.name);
  const out: LeadSuggestion[] = [];
  for (const r of rows) {
    const reason =
      phoneKey(r.phone) && phones.includes(phoneKey(r.phone)!)
        ? "phone"
        : email && emailKey(r.email) === email
          ? "email"
          : r.name && normalizeName(r.name) === norm
            ? "name"
            : null;
    if (reason) out.push({ ...toInfo(r), reason });
  }
  const held = await heldLeadIds(workspaceId, out.map((s) => s.id), driver.id);
  const rank = { phone: 0, email: 1, name: 2 } as const;
  return out.filter((s) => !held.has(s.id)).sort((a, b) => rank[a.reason] - rank[b.reason]).slice(0, 8);
}

/** Free search for the "Link a lead" picker: name, email or phone digits. */
export async function searchLeadsToLink(workspaceId: string, q: string, driverId?: string): Promise<DriverLeadInfo[]> {
  const s = q.trim();
  if (s.length < 2) return [];
  const like = `%${s.replace(/[%_]/g, "")}%`;
  const digits = s.replace(/\D/g, "");
  const found = await leadInfos(
    workspaceId,
    and(
      or(
        ilike(schema.leads.name, like),
        ilike(schema.leads.email, like),
        ...(digits.length >= 4 ? [sql`regexp_replace(coalesce(${schema.leads.phone}, ''), '\\D', '', 'g') like ${`%${digits}%`}`] : []),
      ),
    ),
    15,
  );
  const held = await heldLeadIds(workspaceId, found.map((l) => l.id), driverId);
  return found.filter((l) => !held.has(l.id));
}

/** Sets or clears a driver's lead by hand. Clearing marks it `none` so the matcher won't redo it. */
export async function setDriverLead(
  workspaceId: string,
  driverId: string,
  leadId: string | null,
  userId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const [driver] = await db()
    .select({ id: schema.drivers.id, leadId: schema.drivers.leadId })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.id, driverId), eq(schema.drivers.workspaceId, workspaceId)))
    .limit(1);
  if (!driver) return { ok: false, message: "Driver not found." };
  const now = new Date();
  if (leadId === null) {
    await db()
      .update(schema.drivers)
      .set({ leadId: null, leadLinkVia: "none", leadLinkedAt: now, updatedAt: now })
      .where(eq(schema.drivers.id, driverId));
    if (driver.leadId)
      await db().insert(schema.driverEvents).values({
        workspaceId,
        driverId,
        kind: "status",
        body: "Unlinked from their lead — it won't be matched again automatically.",
        authorId: userId,
        meta: { source: "lead-link", leadId: driver.leadId, via: "none" },
      });
    return { ok: true };
  }
  const lead = await getDriverLead(workspaceId, leadId);
  if (!lead) return { ok: false, message: "Lead not found in this workspace." };
  const held = await heldLeadIds(workspaceId, [leadId], driverId);
  if (held.size) return { ok: false, message: "That lead is already linked to another driver." };
  await db()
    .update(schema.drivers)
    .set({ leadId, leadLinkVia: "manual", leadLinkedAt: now, updatedAt: now })
    .where(eq(schema.drivers.id, driverId));
  await db().insert(schema.driverEvents).values({
    workspaceId,
    driverId,
    kind: "status",
    body: `Linked by hand to the lead ${lead.name ?? ""} (${lead.sourceLabel}${lead.campaign ? ` · ${lead.campaign}` : ""}).`,
    authorId: userId,
    meta: { source: "lead-link", leadId, via: "manual" },
  });
  return { ok: true };
}

// ─── Sources report ──────────────────────────────────────────────────────

export interface SourceRow {
  source: LeadSource | "unlinked";
  label: string;
  active: number;
  onboarding: number;
  onHold: number;
  inactive: number;
  total: number;
}

export interface CampaignRow {
  campaignId: string;
  name: string;
  active: number;
  total: number;
  spend: number;
  costPerActive: number | null;
}

export interface ReviewRow {
  driverId: string;
  name: string;
  status: string;
  mdd: string | null;
  candidates: { leadId: string; name: string | null; source: string; createdAt: Date }[];
}

/** The window the campaign table covers. */
export const SPEND_PERIODS = {
  "30d": { label: "Last 30 days", days: 30 },
  "90d": { label: "Last 90 days", days: 90 },
  "12m": { label: "Last 12 months", days: 365 },
  all: { label: "All time", days: null },
} as const;
export type SpendPeriod = keyof typeof SPEND_PERIODS;
export const DEFAULT_SPEND_PERIOD: SpendPeriod = "90d";

/**
 * Where the roster came from: drivers by acquisition channel and by Meta
 * campaign, plus the unlinked drivers that have a same-name lead waiting for
 * review. The campaign table covers one period: what each campaign spent in
 * it, and the drivers whose lead came in during it — so cost per active
 * driver compares money and drivers from the same window.
 */
export async function getSourceReport(workspaceId: string, period: SpendPeriod = DEFAULT_SPEND_PERIOD) {
  const days = SPEND_PERIODS[period].days;
  const since = days === null ? null : new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const sinceDay = since ? since.toISOString().slice(0, 10) : null;
  const d = db();
  const rows = await d
    .select({
      status: schema.drivers.status,
      leadId: schema.drivers.leadId,
      platform: schema.leads.platform,
      source: schema.leads.source,
      formSource: sql<string | null>`${schema.leads.formData}->>'source'`,
      campaignId: schema.leads.campaignId,
      campaign: schema.campaigns.name,
      leadAt: schema.leads.createdAt,
    })
    .from(schema.drivers)
    .leftJoin(schema.leads, eq(schema.leads.id, schema.drivers.leadId))
    .leftJoin(schema.campaigns, eq(schema.campaigns.id, schema.leads.campaignId))
    .where(eq(schema.drivers.workspaceId, workspaceId));

  const bySource = new Map<string, SourceRow>();
  const byCampaign = new Map<string, CampaignRow>();
  for (const r of rows) {
    const src = r.leadId && r.platform ? leadSourceOf({ source: r.source, platform: r.platform, formSource: r.formSource }) : "unlinked";
    const row =
      bySource.get(src) ??
      bySource
        .set(src, {
          source: src,
          label: src === "unlinked" ? "Not linked to a lead" : leadSourceLabel(src),
          active: 0,
          onboarding: 0,
          onHold: 0,
          inactive: 0,
          total: 0,
        })
        .get(src)!;
    row.total++;
    if (r.status === "active") row.active++;
    else if (r.status === "onboarding") row.onboarding++;
    else if (r.status === "on_hold") row.onHold++;
    else row.inactive++;
    if (r.campaignId && (!since || (r.leadAt && r.leadAt >= since))) {
      const c =
        byCampaign.get(r.campaignId) ??
        byCampaign
          .set(r.campaignId, { campaignId: r.campaignId, name: r.campaign ?? "Campaign", active: 0, total: 0, spend: 0, costPerActive: null })
          .get(r.campaignId)!;
      c.total++;
      if (r.status === "active") c.active++;
    }
  }

  // Every campaign that spent in the period shows up, even with no driver
  // yet: money that hasn't turned into drivers is part of the picture.
  const spend = await d
    .select({
      campaignId: schema.metricsDaily.campaignId,
      name: schema.campaigns.name,
      spend: sql<string>`sum(${schema.metricsDaily.spend})`,
    })
    .from(schema.metricsDaily)
    .innerJoin(schema.campaigns, eq(schema.campaigns.id, schema.metricsDaily.campaignId))
    .where(
      and(
        eq(schema.metricsDaily.workspaceId, workspaceId),
        sinceDay ? gte(schema.metricsDaily.date, sinceDay) : undefined,
      ),
    )
    .groupBy(schema.metricsDaily.campaignId, schema.campaigns.name);
  for (const s of spend) {
    const amount = Number(s.spend ?? 0);
    if (amount <= 0 && !byCampaign.has(s.campaignId)) continue;
    const c =
      byCampaign.get(s.campaignId) ??
      byCampaign
        .set(s.campaignId, { campaignId: s.campaignId, name: s.name, active: 0, total: 0, spend: 0, costPerActive: null })
        .get(s.campaignId)!;
    c.spend = amount;
  }
  for (const c of byCampaign.values()) c.costPerActive = c.active > 0 && c.spend > 0 ? c.spend / c.active : null;

  const sources = [...bySource.values()].sort(
    (a, b) => Number(a.source === "unlinked") - Number(b.source === "unlinked") || b.active - a.active || b.total - a.total,
  );
  const campaigns = [...byCampaign.values()].sort((a, b) => b.active - a.active || b.total - a.total || b.spend - a.spend);
  const total = rows.length;
  const linked = rows.filter((r) => r.leadId).length;

  // Unlinked drivers with a same-name lead nobody holds: the review queue.
  const [drivers, leads] = await Promise.all([loadDriverKeys(workspaceId), loadLeadKeys(workspaceId)]);
  const held = new Set(drivers.filter((x) => x.leadId).map((x) => x.leadId!));
  const idx = indexLeads(leads);
  const pending = drivers
    .filter((x) => !x.leadId && x.leadLinkVia !== "none")
    .map((x) => ({ x, candidates: nameMatches(x.name, idx).filter((l) => !held.has(l.id)) }))
    .filter((p) => p.candidates.length > 0);
  const meta = pending.length
    ? await d
        .select({ id: schema.drivers.id, status: schema.drivers.status, mdd: schema.drivers.mdd })
        .from(schema.drivers)
        .where(inArray(schema.drivers.id, pending.map((p) => p.x.id)))
    : [];
  const metaById = new Map(meta.map((m) => [m.id, m]));
  const candidateIds = [...new Set(pending.flatMap((p) => p.candidates.map((c) => c.id)))];
  const candSource = candidateIds.length
    ? await d
        .select({
          id: schema.leads.id,
          platform: schema.leads.platform,
          source: schema.leads.source,
          formSource: sql<string | null>`${schema.leads.formData}->>'source'`,
        })
        .from(schema.leads)
        .where(inArray(schema.leads.id, candidateIds))
    : [];
  const srcById = new Map(candSource.map((c) => [c.id, leadSourceLabel(leadSourceOf(c))]));
  const review: ReviewRow[] = pending
    .map((p) => ({
      driverId: p.x.id,
      name: p.x.name,
      status: metaById.get(p.x.id)?.status ?? "active",
      mdd: metaById.get(p.x.id)?.mdd ?? null,
      candidates: p.candidates.map((c) => ({ leadId: c.id, name: c.name, source: srcById.get(c.id) ?? "Unknown", createdAt: c.createdAt })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const activeTotal = rows.filter((r) => r.status === "active").length;
  const activeLinked = rows.filter((r) => r.status === "active" && r.leadId).length;
  return { total, linked, activeTotal, activeLinked, period, sources, campaigns, review };
}

/** Drivers whose lead came from one campaign — the roster's "Campaign" filter. */
export function campaignFilterSql(campaignId: string) {
  return sql`exists (select 1 from ${schema.leads} l where l.id = ${schema.drivers.leadId} and l.campaign_id = ${campaignId})`;
}

/** Campaigns that brought at least one driver on the roster, for the filter. */
export async function getDriverCampaigns(workspaceId: string): Promise<{ id: string; name: string; drivers: number }[]> {
  const rows = await db()
    .select({ id: schema.campaigns.id, name: schema.campaigns.name, drivers: sql<number>`count(*)`.mapWith(Number) })
    .from(schema.drivers)
    .innerJoin(schema.leads, eq(schema.leads.id, schema.drivers.leadId))
    .innerJoin(schema.campaigns, eq(schema.campaigns.id, schema.leads.campaignId))
    .where(eq(schema.drivers.workspaceId, workspaceId))
    .groupBy(schema.campaigns.id, schema.campaigns.name)
    .orderBy(desc(sql`count(*)`));
  return rows;
}

/** Driver ids whose lead came through a channel — the roster's "Source" filter. */
export function sourceFilterSql(source: string) {
  if (source === "unlinked") return isNull(schema.drivers.leadId);
  return and(
    isNotNull(schema.drivers.leadId),
    sql`exists (select 1 from ${schema.leads} l where l.id = ${schema.drivers.leadId} and coalesce(l.source, case l.platform::text
      when 'meta' then 'meta_ads' when 'google_ads' then 'google_ads' when 'tiktok' then 'tiktok_ads' when 'linkedin' then 'linkedin_ads'
      else case when l.form_data->>'source' = 'public_form' then 'website' else 'manual' end end) = ${source})`,
  );
}

