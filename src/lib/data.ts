import { cookies } from "next/headers";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { auth } from "@/lib/auth";
import { db, schema, isDatabaseConfigured } from "@/lib/db";
import { PRIORITY_MATCH_MIN } from "@/lib/contact-priority-config";
import { haversineKm } from "@/lib/geo";
import { deliveryStatus, type Delivery } from "@/lib/delivery";
import {
  deriveLeadSource,
  LEAD_SOURCES,
  type LeadSource,
} from "@/lib/lead-source";
import { MIN_VEHICLE_YEAR, vehicleAnswer } from "@/lib/vehicle";
import { scheduleAnswer, type ScheduleAnswer } from "@/lib/schedule";
import { LEAD_CLAIM_TTL_MS } from "@/lib/outreach";
import {
  businessDay,
  endOfBusinessDay,
  startOfBusinessDay,
} from "@/lib/business-time";

/**
 * Ad platforms deliver campaign names in snake/underscore case
 * (e.g. "US_Miami_Owners_2024"). Show them with plain spaces so they read
 * naturally in the UI. Display-only — the stored name is left untouched.
 */
export function formatCampaignName(name: string | null | undefined): string {
  return (name ?? "").replaceAll("_", " ").replace(/\s+/g, " ").trim();
}

/**
 * Read-side data layer for the product pages. Every function is scoped to
 * one workspace.
 */

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  accentColor: string | null;
  /** Brand logo as a data URL (shown white next to the Vivo logo). */
  logoUrl: string | null;
  /** Has at least one active platform connection. */
  connected: boolean;
}

export interface Kpi {
  value: number;
  deltaPct: number;
}

export interface OverviewData {
  kpis: { spend: Kpi; leads: Kpi; cpl: Kpi; ctr: Kpi };
  series: { date: string; spend: number; leads: number }[];
  topCampaigns: {
    id: string;
    name: string;
    platform: string;
    objective: string | null;
    status: string;
    spend: number;
    leads: number;
    cpl: number;
  }[];
  insights: { kind: string; severity: string; title: string; body: string }[];
  lastSyncedAt: Date | null;
}

export interface CampaignRow {
  id: string;
  name: string;
  platform: string;
  status: string;
  /** What Ads Manager shows under "Delivery" — see lib/delivery.ts. */
  delivery: Delivery;
  objective: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  cpl: number;
  trend: number;
}

/** A campaign's header info for its detail page. */
export interface CampaignDetail {
  id: string;
  name: string;
  platform: string;
  status: string;
  /** What Ads Manager shows under "Delivery" — see lib/delivery.ts. */
  delivery: Delivery;
  objective: string | null;
  scoringCriteria: string | null;
}

/** One ad set with 30-day metrics and its audience-location geometry. */
export interface AdSetRow {
  id: string;
  name: string;
  status: string;
  /** What Ads Manager shows under "Delivery" — see lib/delivery.ts. */
  delivery: Delivery;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  cpl: number;
  city: string | null;
  region: string | null;
  country: string | null;
  radius: number | null;
  distanceUnit: string | null;
  lat: number | null;
  lng: number | null;
}

export interface LeadRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  campaign: string;
  platform: string;
  /** Acquisition channel — see lib/lead-source.ts. */
  source: string;
  externalId: string | null;
  status: string;
  stageId: string | null;
  stageName: string | null;
  stageColor: string | null;
  /** Contractor Compliance sub-pipeline state (null if never in CC). */
  ccStatus: string | null;
  aiScore: number | null;
  aiReason: string | null;
  aiSuggestedAction: string | null;
  formData: Record<string, unknown> | null;
  /**
   * The CURRENT lead-gen form questions of the lead's campaign (synced from
   * the platform), so the editor can offer every question — answered or not.
   */
  formQuestions: { key: string; label?: string; type?: string }[] | null;
  assignedTo: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** RCA disqualification reason (Lvl 1/2/3), set on lost/not-qualified leads. */
  disqualL1: string | null;
  disqualL2: string | null;
  disqualL3: string | null;
  /** Where the lead sits relative to its ad set's audience radius. */
  geo: LeadGeo | null;
}

/** A lead's position relative to the targeted audience radius. */
export interface LeadGeo {
  status: "within" | "near" | "outside" | "no_location" | "no_target";
  /** City the lead reported in the form. */
  leadCity: string | null;
  /** State/region the lead reported (manual/public leads). */
  leadRegion: string | null;
  /** City the ad set targeted. */
  targetCity: string | null;
  /** Effective radius used for the verdict (includes the default fallback). */
  radius: number | null;
  /** False when the ad set had no explicit radius and a default was assumed. */
  radiusKnown: boolean;
  unit: "mile" | "kilometer" | null;
  /** Distance from the lead's city to the target centre, in `unit`. */
  distance: number | null;
}

/** A lead's answer to the vehicle-year eligibility question. */
export interface VehicleFit {
  /** eligible = answered Yes, too_old = answered No, unknown = not asked. */
  status: "eligible" | "too_old" | "unknown";
  /** Threshold model year the form asked about (e.g. 2012). */
  minYear: number;
}

/**
 * Classify a lead by its Yes/No answer to the Meta "vehicle model year N or
 * newer?" question. The answer is the verdict; the threshold year comes from
 * the question text (falling back to MIN_VEHICLE_YEAR for display).
 */
function vehicleFit(formData: Record<string, unknown> | null): VehicleFit {
  const { meets, year } = vehicleAnswer(formData);
  const status = meets == null ? "unknown" : meets ? "eligible" : "too_old";
  return { status, minYear: year ?? MIN_VEHICLE_YEAR };
}

const dateStr = (d: Date) => d.toISOString().slice(0, 10);
/** A filter bound as the metrics day it falls on (Meta's clock, not UTC). */
const rangeDay = businessDay;
const daysAgo = (n: number) => daysBefore(new Date(), n);
const daysBefore = (from: Date, n: number) => {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() - n);
  return d;
};
const deltaPct = (current: number, previous: number) =>
  previous > 0 ? ((current - previous) / previous) * 100 : current > 0 ? 100 : 0;

// ─────────────────────────────────────────────────────────────────────────
// Workspace context
// ─────────────────────────────────────────────────────────────────────────

export async function getWorkspaceContext(): Promise<{
  workspaces: WorkspaceInfo[];
  active: WorkspaceInfo | null;
}> {
  const requested = (await cookies()).get("ws")?.value;

  if (!isDatabaseConfigured()) {
    return { workspaces: [], active: null };
  }

  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role ?? "client";
  const userId = session?.user?.id;

  let rows: Omit<WorkspaceInfo, "connected">[];
  if (role === "client") {
    rows = userId
      ? await db()
          .select({
            id: schema.workspaces.id,
            name: schema.workspaces.name,
            slug: schema.workspaces.slug,
            accentColor: schema.workspaces.accentColor,
            logoUrl: schema.workspaces.logoUrl,
          })
          .from(schema.workspaces)
          .innerJoin(
            schema.workspaceMembers,
            eq(schema.workspaceMembers.workspaceId, schema.workspaces.id),
          )
          .where(eq(schema.workspaceMembers.userId, userId))
      : [];
  } else {
    rows = await db()
      .select({
        id: schema.workspaces.id,
        name: schema.workspaces.name,
        slug: schema.workspaces.slug,
        accentColor: schema.workspaces.accentColor,
        logoUrl: schema.workspaces.logoUrl,
      })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.isActive, true));
  }

  const activeConnections = await db()
    .select({ workspaceId: schema.connections.workspaceId })
    .from(schema.connections)
    .where(eq(schema.connections.status, "active"));
  const connectedIds = new Set(activeConnections.map((c) => c.workspaceId));

  // Connected workspaces first, then alphabetical.
  const workspaces: WorkspaceInfo[] = rows
    .map((w) => ({ ...w, connected: connectedIds.has(w.id) }))
    .sort(
      (a, b) =>
        Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name),
    );

  // Explicit selection wins; otherwise default to the first connected
  // workspace so a fresh login lands on real data.
  const active =
    workspaces.find((w) => w.slug === requested) ?? workspaces[0] ?? null;

  return { workspaces, active };
}

// ─────────────────────────────────────────────────────────────────────────
// Overview (last 30 days, deltas vs the 30 days before)
// ─────────────────────────────────────────────────────────────────────────

export async function getOverview(
  workspaceId: string,
  range: { start: Date; end: Date },
): Promise<OverviewData> {
  // Current window is [start, end]; the delta compares against the
  // equal-length window immediately before it.
  const startStr = rangeDay(range.start);
  const endStr = rangeDay(range.end);
  const lengthDays = Math.max(
    1,
    Math.round((Date.parse(endStr) - Date.parse(startStr)) / 86_400_000) + 1,
  );
  const prevStartStr = rangeDay(daysBefore(range.start, lengthDays));

  const rows = await db()
    .select({
      campaignId: schema.metricsDaily.campaignId,
      date: schema.metricsDaily.date,
      spend: schema.metricsDaily.spend,
      impressions: schema.metricsDaily.impressions,
      clicks: schema.metricsDaily.clicks,
      leads: schema.metricsDaily.leads,
    })
    .from(schema.metricsDaily)
    .where(
      and(
        eq(schema.metricsDaily.workspaceId, workspaceId),
        gte(schema.metricsDaily.date, prevStartStr),
        lte(schema.metricsDaily.date, endStr),
      ),
    );

  const current = rows.filter((r) => r.date >= startStr && r.date <= endStr);
  const previous = rows.filter((r) => r.date < startStr);

  const totals = (set: typeof rows) =>
    set.reduce(
      (acc, r) => ({
        spend: acc.spend + Number(r.spend),
        impressions: acc.impressions + r.impressions,
        clicks: acc.clicks + r.clicks,
        leads: acc.leads + r.leads,
      }),
      { spend: 0, impressions: 0, clicks: 0, leads: 0 },
    );

  const cur = totals(current);
  const prev = totals(previous);
  const cpl = (t: typeof cur) => (t.leads > 0 ? t.spend / t.leads : 0);
  const ctr = (t: typeof cur) => (t.impressions > 0 ? (t.clicks / t.impressions) * 100 : 0);

  const byDate = new Map<string, { spend: number; leads: number }>();
  for (const r of current) {
    const entry = byDate.get(r.date) ?? { spend: 0, leads: 0 };
    entry.spend += Number(r.spend);
    entry.leads += r.leads;
    byDate.set(r.date, entry);
  }
  const series = [...byDate.entries()]
    .map(([date, v]) => ({ date, spend: Math.round(v.spend * 100) / 100, leads: v.leads }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byCampaign = new Map<string, { spend: number; leads: number }>();
  for (const r of current) {
    const entry = byCampaign.get(r.campaignId) ?? { spend: 0, leads: 0 };
    entry.spend += Number(r.spend);
    entry.leads += r.leads;
    byCampaign.set(r.campaignId, entry);
  }
  const campaignMeta = byCampaign.size
    ? await db()
        .select({
          id: schema.campaigns.id,
          name: schema.campaigns.name,
          platform: schema.campaigns.platform,
          objective: schema.campaigns.objective,
          status: schema.campaigns.status,
        })
        .from(schema.campaigns)
        .where(eq(schema.campaigns.workspaceId, workspaceId))
    : [];
  const topCampaigns = campaignMeta
    .map((c) => {
      const m = byCampaign.get(c.id) ?? { spend: 0, leads: 0 };
      return {
        id: c.id,
        name: formatCampaignName(c.name),
        platform: c.platform,
        objective: c.objective,
        status: c.status,
        spend: Math.round(m.spend * 100) / 100,
        leads: m.leads,
        cpl: m.leads > 0 ? Math.round((m.spend / m.leads) * 100) / 100 : 0,
      };
    })
    .filter((c) => c.spend > 0)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 4);

  const insights = await db()
    .select({
      kind: schema.aiInsights.kind,
      severity: schema.aiInsights.severity,
      title: schema.aiInsights.title,
      body: schema.aiInsights.body,
    })
    .from(schema.aiInsights)
    .where(eq(schema.aiInsights.workspaceId, workspaceId))
    .orderBy(desc(schema.aiInsights.createdAt))
    .limit(3);

  const [latestSync] = await db()
    .select({ lastSyncedAt: schema.connections.lastSyncedAt })
    .from(schema.connections)
    .where(eq(schema.connections.workspaceId, workspaceId))
    .orderBy(desc(schema.connections.lastSyncedAt))
    .limit(1);

  return {
    kpis: {
      spend: { value: cur.spend, deltaPct: deltaPct(cur.spend, prev.spend) },
      leads: { value: cur.leads, deltaPct: deltaPct(cur.leads, prev.leads) },
      cpl: { value: cpl(cur), deltaPct: deltaPct(cpl(cur), cpl(prev)) },
      ctr: { value: ctr(cur), deltaPct: deltaPct(ctr(cur), ctr(prev)) },
    },
    series,
    topCampaigns,
    insights,
    lastSyncedAt: latestSync?.lastSyncedAt ?? null,
  };
}

/** Empty view-model for sessions without a selectable workspace. */
export function getEmptyOverview(): OverviewData {
  const zero = { value: 0, deltaPct: 0 };
  return {
    kpis: { spend: zero, leads: zero, cpl: zero, ctr: zero },
    series: [],
    topCampaigns: [],
    insights: [],
    lastSyncedAt: null,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Campaigns (last 30 days; trend = CPL last 15d vs previous 15d)
// ─────────────────────────────────────────────────────────────────────────

export async function getCampaignRows(
  workspaceId: string,
  range: { start: Date; end: Date },
): Promise<CampaignRow[]> {
  const startStr = rangeDay(range.start);
  const endStr = rangeDay(range.end);
  // Split the window in half so "trend" compares CPL in the recent half vs the
  // earlier half — the same idea as the 15-vs-15 split, generalized to any range.
  const midStr = rangeDay(
    new Date((range.start.getTime() + range.end.getTime()) / 2),
  );

  const [campaigns, rows] = await Promise.all([
    db()
      .select({
        id: schema.campaigns.id,
        name: schema.campaigns.name,
        platform: schema.campaigns.platform,
        status: schema.campaigns.status,
        effectiveStatus: schema.campaigns.effectiveStatus,
        endTime: schema.campaigns.endTime,
        objective: schema.campaigns.objective,
      })
      .from(schema.campaigns)
      .where(eq(schema.campaigns.workspaceId, workspaceId)),
    db()
      .select({
        campaignId: schema.metricsDaily.campaignId,
        date: schema.metricsDaily.date,
        spend: schema.metricsDaily.spend,
        impressions: schema.metricsDaily.impressions,
        clicks: schema.metricsDaily.clicks,
        leads: schema.metricsDaily.leads,
      })
      .from(schema.metricsDaily)
      .where(
        and(
          eq(schema.metricsDaily.workspaceId, workspaceId),
          gte(schema.metricsDaily.date, startStr),
          lte(schema.metricsDaily.date, endStr),
        ),
      ),
  ]);

  return campaigns
    .map((c) => {
      const mine = rows.filter((r) => r.campaignId === c.id);
      const sum = mine.reduce(
        (acc, r) => ({
          spend: acc.spend + Number(r.spend),
          impressions: acc.impressions + r.impressions,
          clicks: acc.clicks + r.clicks,
          leads: acc.leads + r.leads,
        }),
        { spend: 0, impressions: 0, clicks: 0, leads: 0 },
      );
      const recent = mine.filter((r) => r.date >= midStr);
      const older = mine.filter((r) => r.date < midStr);
      const cplOf = (set: typeof mine) => {
        const s = set.reduce((a, r) => a + Number(r.spend), 0);
        const l = set.reduce((a, r) => a + r.leads, 0);
        return l > 0 ? s / l : 0;
      };
      const cplRecent = cplOf(recent);
      const cplOlder = cplOf(older);
      return {
        id: c.id,
        name: formatCampaignName(c.name),
        platform: c.platform,
        status: c.status,
        // Campaigns have no learning stage of their own — that lives on the
        // ad sets below them.
        delivery: deliveryStatus(c.effectiveStatus ?? c.status, null, c.endTime),
        objective: c.objective,
        spend: Math.round(sum.spend * 100) / 100,
        impressions: sum.impressions,
        clicks: sum.clicks,
        leads: sum.leads,
        cpl: sum.leads > 0 ? Math.round((sum.spend / sum.leads) * 100) / 100 : 0,
        trend:
          cplRecent > 0 && cplOlder > 0
            ? Math.round(deltaPct(cplRecent, cplOlder) * 10) / 10
            : 0,
      };
    })
    .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
}

// ─────────────────────────────────────────────────────────────────────────
// Campaign detail → ad sets (one ad set per targeted city)
// ─────────────────────────────────────────────────────────────────────────

/** Campaign header, scoped to the workspace (null if it isn't theirs). */
export async function getCampaignById(
  workspaceId: string,
  campaignId: string,
): Promise<CampaignDetail | null> {
  const [c] = await db()
    .select({
      id: schema.campaigns.id,
      name: schema.campaigns.name,
      platform: schema.campaigns.platform,
      status: schema.campaigns.status,
      effectiveStatus: schema.campaigns.effectiveStatus,
      endTime: schema.campaigns.endTime,
      objective: schema.campaigns.objective,
      scoringCriteria: schema.campaigns.scoringCriteria,
    })
    .from(schema.campaigns)
    .where(
      and(
        eq(schema.campaigns.id, campaignId),
        eq(schema.campaigns.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return c
    ? {
        ...c,
        name: formatCampaignName(c.name),
        delivery: deliveryStatus(c.effectiveStatus ?? c.status, null, c.endTime),
      }
    : null;
}

export interface CampaignFormField {
  key: string;
  /** Question text as the lead sees it (from the synced form definition). */
  label?: string;
  /** A representative answer from a recent lead, shown as context. */
  example?: string;
}

/**
 * The form questions of a campaign, surfaced next to the AI scoring-criteria
 * editor so the operator can see exactly which fields they can reference when
 * writing the prompt. The synced form definition (campaigns.formQuestions) is
 * the source of truth — it tracks the CURRENT form on the platform, so edits
 * to the form show up on the next sync even before new leads arrive. Recent
 * leads only contribute a sample answer per question; when a campaign has no
 * synced definition (older platform, pre-sync) they are the fallback source.
 */
export async function getCampaignFormFields(
  workspaceId: string,
  campaignId: string,
): Promise<CampaignFormField[]> {
  const [[campaign], rows] = await Promise.all([
    db()
      .select({ formQuestions: schema.campaigns.formQuestions })
      .from(schema.campaigns)
      .where(
        and(
          eq(schema.campaigns.id, campaignId),
          eq(schema.campaigns.workspaceId, workspaceId),
        ),
      )
      .limit(1),
    db()
      .select({ formData: schema.leads.formData })
      .from(schema.leads)
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          eq(schema.leads.campaignId, campaignId),
          isNotNull(schema.leads.formData),
        ),
      )
      .orderBy(desc(schema.leads.createdAt))
      .limit(50),
  ]);

  // Newest answer per field key, used as the example shown on each chip.
  const examples = new Map<string, string>();
  for (const r of rows) {
    for (const [key, value] of Object.entries(r.formData ?? {})) {
      if (examples.has(key)) continue;
      examples.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
  }

  const questions = campaign?.formQuestions;
  if (questions?.length) {
    return questions.map((q) => ({
      key: q.key,
      label: q.label,
      example: examples.get(q.key),
    }));
  }
  return [...examples].map(([key, example]) => ({ key, example }));
}

/** Ad sets of a campaign with metrics over a range + audience-location geometry. */
export async function getAdSetRows(
  workspaceId: string,
  campaignId: string,
  range: { start: Date; end: Date },
): Promise<AdSetRow[]> {
  const startStr = rangeDay(range.start);
  const endStr = rangeDay(range.end);

  const [adsets, rows] = await Promise.all([
    db()
      .select({
        id: schema.adsets.id,
        name: schema.adsets.name,
        status: schema.adsets.status,
        effectiveStatus: schema.adsets.effectiveStatus,
        learningStage: schema.adsets.learningStage,
        endTime: schema.adsets.endTime,
        city: schema.adsets.cityName,
        region: schema.adsets.cityRegion,
        country: schema.adsets.cityCountry,
        radius: schema.adsets.radius,
        distanceUnit: schema.adsets.distanceUnit,
        lat: schema.adsets.lat,
        lng: schema.adsets.lng,
      })
      .from(schema.adsets)
      .where(
        and(
          eq(schema.adsets.workspaceId, workspaceId),
          eq(schema.adsets.campaignId, campaignId),
        ),
      ),
    db()
      .select({
        adsetId: schema.adsetMetricsDaily.adsetId,
        spend: schema.adsetMetricsDaily.spend,
        impressions: schema.adsetMetricsDaily.impressions,
        clicks: schema.adsetMetricsDaily.clicks,
        leads: schema.adsetMetricsDaily.leads,
      })
      .from(schema.adsetMetricsDaily)
      .where(
        and(
          eq(schema.adsetMetricsDaily.workspaceId, workspaceId),
          gte(schema.adsetMetricsDaily.date, startStr),
          lte(schema.adsetMetricsDaily.date, endStr),
        ),
      ),
  ]);

  return adsets
    .map((a) => {
      const mine = rows.filter((r) => r.adsetId === a.id);
      const sum = mine.reduce(
        (acc, r) => ({
          spend: acc.spend + Number(r.spend),
          impressions: acc.impressions + r.impressions,
          clicks: acc.clicks + r.clicks,
          leads: acc.leads + r.leads,
        }),
        { spend: 0, impressions: 0, clicks: 0, leads: 0 },
      );
      return {
        id: a.id,
        name: a.name,
        status: a.status,
        delivery: deliveryStatus(
          a.effectiveStatus ?? a.status,
          a.learningStage,
          a.endTime,
        ),
        spend: Math.round(sum.spend * 100) / 100,
        impressions: sum.impressions,
        clicks: sum.clicks,
        leads: sum.leads,
        cpl: sum.leads > 0 ? Math.round((sum.spend / sum.leads) * 100) / 100 : 0,
        city: a.city,
        region: a.region,
        country: a.country,
        radius: a.radius != null ? Number(a.radius) : null,
        distanceUnit: a.distanceUnit,
        lat: a.lat != null ? Number(a.lat) : null,
        lng: a.lng != null ? Number(a.lng) : null,
      };
    })
    .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
}

// ─────────────────────────────────────────────────────────────────────────
// Planner — monthly plan vs. actual executed
// ─────────────────────────────────────────────────────────────────────────

/** The planned funnel (zeroed when the canvas is blank — no plan loaded). */
export interface MonthlyPlanData {
  /** Saved plan id, null while the canvas is a blank draft. */
  id: string | null;
  /** User-facing plan name. */
  name: string;
  budget: number;
  targetCpl: number;
  /** Lead → sale conversion rate as a fraction (0.15 = 15%). */
  conversionRate: number;
  targetLeads: number;
  targetSales: number;
  notes: string | null;
  /** False until a saved plan is loaded into the canvas. */
  exists: boolean;
}

/** The reporting window the actuals were computed over. */
export interface PlannerPeriod {
  /** "YYYY-MM-DD" inclusive start. */
  start: string;
  /** "YYYY-MM-DD" inclusive end. */
  end: string;
  /** True when a custom campaign window (not the whole month) is in effect. */
  custom: boolean;
}

/** What was actually executed in the month, from synced metrics + pipeline. */
export interface MonthActuals {
  spend: number;
  leads: number;
  /** Leads that reached a "won" pipeline stage (created in the month). */
  sales: number;
  cpl: number;
  /** Cost per sale. */
  cpa: number;
  /** Actual lead → sale rate as a fraction. */
  convRate: number;
}

/** One targeted city: its saved goal and what it actually executed. */
export interface CityPlanRow {
  cityName: string;
  /** Full state/region name (e.g. "Florida"), when known. */
  region: string | null;
  targetResults: number;
  actualSpend: number;
  actualLeads: number;
  actualResults: number;
}

/** A pipeline stage with how many of the month's leads sit in it. */
export interface OpsStage {
  name: string;
  kind: string;
  count: number;
}

export interface PlannerData {
  /** Planned month as "YYYY-MM". */
  month: string;
  /** What a "result" is called for this client (e.g. Sales, Hires). */
  resultLabel: string;
  plan: MonthlyPlanData;
  actuals: MonthActuals;
  /** Per-city goals + actuals (cities come from the workspace's ad sets). */
  cities: CityPlanRow[];
  /** Operations funnel — the workspace's pipeline stages with lead counts. */
  opsFunnel: OpsStage[];
  /** The window (custom campaign period or full month) actuals cover. */
  period: PlannerPeriod;
}

/** Inclusive day bounds + exclusive next-month start for a given month. */
function monthBounds(monthStart: Date) {
  const start = new Date(monthStart.getFullYear(), monthStart.getMonth(), 1);
  const nextMonth = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  const end = new Date(nextMonth.getTime() - 86_400_000); // last day of month
  return { start, end, nextMonth };
}

/**
 * Plan + actuals for one workspace, ready for the comparison view. With a
 * `planId` the saved plan is loaded into the canvas (its month becomes the
 * anchor); without one the canvas is a blank draft for `monthStart`.
 */
export async function getPlannerData(
  workspaceId: string,
  monthStart: Date,
  planId?: string,
): Promise<PlannerData> {
  // Fetch the plan first: its month anchors the view and its optional
  // campaign window scopes the actuals.
  const [planRow, wsRow] = await Promise.all([
    planId
      ? db()
          .select()
          .from(schema.monthlyPlans)
          .where(
            and(
              eq(schema.monthlyPlans.id, planId),
              eq(schema.monthlyPlans.workspaceId, workspaceId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    db()
      .select({ resultLabel: schema.workspaces.resultLabel })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId))
      .limit(1),
  ]);
  const p = planRow[0];

  const m = monthBounds(p ? new Date(`${p.month}T00:00:00`) : monthStart);
  const monthStartStr = dateStr(m.start);
  const monthKey = monthStartStr.slice(0, 7);
  // Effective window: the saved campaign period, else the whole calendar month.
  const startStr = p?.periodStart ?? monthStartStr;
  const endStr = p?.periodEnd ?? dateStr(m.end);
  const start = new Date(`${startStr}T00:00:00`);
  const nextMonth = new Date(new Date(`${endStr}T00:00:00`).getTime() + 86_400_000);

  const [metricRow, salesRow, cityTargets, citySpend, cityResults, opsRows] =
    await Promise.all([
    db()
      .select({
        spend: sql<string>`coalesce(sum(${schema.metricsDaily.spend}), 0)`,
        leads: sql<string>`coalesce(sum(${schema.metricsDaily.leads}), 0)`,
      })
      .from(schema.metricsDaily)
      .where(
        and(
          eq(schema.metricsDaily.workspaceId, workspaceId),
          gte(schema.metricsDaily.date, startStr),
          lte(schema.metricsDaily.date, endStr),
        ),
      ),
    db()
      .select({ n: sql<string>`count(*)` })
      .from(schema.leads)
      .innerJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          eq(schema.stages.kind, "won"),
          gte(schema.leads.createdAt, start),
          lt(schema.leads.createdAt, nextMonth),
        ),
      ),
    // Saved per-city goals — keyed to the loaded plan (none on a blank canvas).
    p
      ? db()
          .select({
            cityName: schema.planCityTargets.cityName,
            region: schema.planCityTargets.region,
            targetResults: schema.planCityTargets.targetResults,
          })
          .from(schema.planCityTargets)
          .where(eq(schema.planCityTargets.planId, p.id))
      : Promise.resolve([]),
    // Actual spend & leads per city (via ad sets) for the month.
    db()
      .select({
        cityName: schema.adsets.cityName,
        region: sql<string | null>`max(${schema.adsets.cityRegion})`,
        spend: sql<string>`coalesce(sum(${schema.adsetMetricsDaily.spend}), 0)`,
        leads: sql<string>`coalesce(sum(${schema.adsetMetricsDaily.leads}), 0)`,
      })
      .from(schema.adsetMetricsDaily)
      .innerJoin(schema.adsets, eq(schema.adsetMetricsDaily.adsetId, schema.adsets.id))
      .where(
        and(
          eq(schema.adsetMetricsDaily.workspaceId, workspaceId),
          gte(schema.adsetMetricsDaily.date, startStr),
          lte(schema.adsetMetricsDaily.date, endStr),
        ),
      )
      .groupBy(schema.adsets.cityName),
    // Actual results (won leads) per city for the month.
    db()
      .select({
        cityName: schema.adsets.cityName,
        n: sql<string>`count(*)`,
      })
      .from(schema.leads)
      .innerJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
      .innerJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          eq(schema.stages.kind, "won"),
          gte(schema.leads.createdAt, start),
          lt(schema.leads.createdAt, nextMonth),
        ),
      )
      .groupBy(schema.adsets.cityName),
    // Ops funnel: every pipeline stage with this month's lead count.
    db()
      .select({
        name: schema.stages.name,
        kind: schema.stages.kind,
        position: schema.stages.position,
        count: sql<number>`count(${schema.leads.id})::int`,
      })
      .from(schema.stages)
      .leftJoin(
        schema.leads,
        and(
          eq(schema.leads.stageId, schema.stages.id),
          gte(schema.leads.createdAt, start),
          lt(schema.leads.createdAt, nextMonth),
        ),
      )
      .where(eq(schema.stages.workspaceId, workspaceId))
      .groupBy(schema.stages.id, schema.stages.name, schema.stages.kind, schema.stages.position)
      .orderBy(asc(schema.stages.position)),
  ]);

  const opsFunnel: OpsStage[] = opsRows.map((r) => ({
    name: r.name,
    kind: r.kind,
    count: Number(r.count),
  }));

  // Build the per-city rows: union of cities that have a saved goal, spend or
  // results this month, keyed case-insensitively but displayed in proper case.
  const cityMap = new Map<string, CityPlanRow>();
  const upsertCity = (name: string | null, region?: string | null) => {
    if (!name) return null;
    const key = name.toLowerCase();
    let row = cityMap.get(key);
    if (!row) {
      row = { cityName: name, region: null, targetResults: 0, actualSpend: 0, actualLeads: 0, actualResults: 0 };
      cityMap.set(key, row);
    }
    if (region && !row.region) row.region = region;
    return row;
  };
  for (const t of cityTargets) {
    const row = upsertCity(t.cityName, t.region);
    if (row) row.targetResults = t.targetResults;
  }
  for (const s of citySpend) {
    const row = upsertCity(s.cityName, s.region);
    if (row) {
      row.actualSpend = Math.round(Number(s.spend) * 100) / 100;
      row.actualLeads = Number(s.leads);
    }
  }
  for (const c of cityResults) {
    const row = upsertCity(c.cityName);
    if (row) row.actualResults = Number(c.n);
  }
  const cities = [...cityMap.values()].sort(
    (a, b) => b.targetResults - a.targetResults || a.cityName.localeCompare(b.cityName),
  );

  const plan: MonthlyPlanData = {
    id: p?.id ?? null,
    name: p?.name ?? "",
    budget: p ? Number(p.budget) : 0,
    targetCpl: p ? Number(p.targetCpl) : 0,
    conversionRate: p ? Number(p.conversionRate) : 0,
    targetLeads: p ? p.targetLeads : 0,
    targetSales: p ? p.targetSales : 0,
    notes: p?.notes ?? null,
    exists: Boolean(p),
  };

  const spend = Number(metricRow[0]?.spend ?? 0);
  const leads = Number(metricRow[0]?.leads ?? 0);
  const sales = Number(salesRow[0]?.n ?? 0);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const actuals: MonthActuals = {
    spend: round2(spend),
    leads,
    sales,
    cpl: leads > 0 ? round2(spend / leads) : 0,
    cpa: sales > 0 ? round2(spend / sales) : 0,
    convRate: leads > 0 ? sales / leads : 0,
  };

  return {
    month: monthKey,
    resultLabel: wsRow[0]?.resultLabel ?? "Sales",
    plan,
    actuals,
    cities,
    opsFunnel,
    period: {
      start: startStr,
      end: endStr,
      custom: Boolean(p?.periodStart && p?.periodEnd),
    },
  };
}

/** One saved plan: its headline figures next to what was executed. */
export interface PlannerHistoryRow {
  id: string;
  name: string;
  month: string; // "YYYY-MM"
  budget: number;
  targetLeads: number;
  targetSales: number;
  targetCpl: number;
  spend: number;
  leads: number;
  sales: number;
  cpl: number;
}

/** Every saved plan for a workspace with its actuals, newest month first. */
export async function getPlannerHistory(
  workspaceId: string,
): Promise<PlannerHistoryRow[]> {
  const plans = await db()
    .select()
    .from(schema.monthlyPlans)
    .where(eq(schema.monthlyPlans.workspaceId, workspaceId))
    .orderBy(desc(schema.monthlyPlans.month), desc(schema.monthlyPlans.createdAt));
  if (!plans.length) return [];

  // Actuals grouped by month — two queries cover every saved month at once.
  const [spendRows, salesRows] = await Promise.all([
    db()
      .select({
        m: sql<string>`to_char(${schema.metricsDaily.date}, 'YYYY-MM')`,
        spend: sql<string>`coalesce(sum(${schema.metricsDaily.spend}), 0)`,
        leads: sql<string>`coalesce(sum(${schema.metricsDaily.leads}), 0)`,
      })
      .from(schema.metricsDaily)
      .where(eq(schema.metricsDaily.workspaceId, workspaceId))
      .groupBy(sql`to_char(${schema.metricsDaily.date}, 'YYYY-MM')`),
    db()
      .select({
        m: sql<string>`to_char(${schema.leads.createdAt}, 'YYYY-MM')`,
        n: sql<string>`count(*)`,
      })
      .from(schema.leads)
      .innerJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          eq(schema.stages.kind, "won"),
        ),
      )
      .groupBy(sql`to_char(${schema.leads.createdAt}, 'YYYY-MM')`),
  ]);

  const spendByMonth = new Map(spendRows.map((r) => [r.m, r]));
  const salesByMonth = new Map(salesRows.map((r) => [r.m, Number(r.n)]));
  const round2 = (n: number) => Math.round(n * 100) / 100;

  return plans.map((p) => {
    const month = String(p.month).slice(0, 7);
    const sp = spendByMonth.get(month);
    const spend = round2(Number(sp?.spend ?? 0));
    const leads = Number(sp?.leads ?? 0);
    return {
      id: p.id,
      name: p.name,
      month,
      budget: Number(p.budget),
      targetLeads: p.targetLeads,
      targetSales: p.targetSales,
      targetCpl: Number(p.targetCpl),
      spend,
      leads,
      sales: salesByMonth.get(month) ?? 0,
      cpl: leads > 0 ? round2(spend / leads) : 0,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Leads
// ─────────────────────────────────────────────────────────────────────────

export interface LeadsPage {
  rows: LeadRow[];
  total: number;
  /** Effective (clamped) page that was actually returned. */
  page: number;
  pageSize: number;
  totalPages: number;
}

/** Campaigns that have at least one lead — for the leads filter dropdown. */
export async function getLeadCampaignOptions(
  workspaceId: string,
): Promise<{ id: string; name: string }[]> {
  const rows = await db()
    .selectDistinct({ id: schema.campaigns.id, name: schema.campaigns.name })
    .from(schema.leads)
    .innerJoin(schema.campaigns, eq(schema.leads.campaignId, schema.campaigns.id))
    .where(eq(schema.leads.workspaceId, workspaceId));
  return rows
    .map((r) => ({ id: r.id, name: formatCampaignName(r.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface ScoringTarget {
  id: string;
  name: string;
  status: string | null;
  /** Leads this campaign has brought in — the audience a re-score touches. */
  leads: number;
  /** The campaign has its own prompt (else it scores with the workspace's). */
  hasCriteria: boolean;
}

/**
 * Campaigns a supervisor can point the AI scoring prompt at, from the Contact
 * Queue's scoring panel. Only campaigns with leads — a prompt on an empty
 * campaign has nothing to score.
 */
export async function getScoringTargets(
  workspaceId: string,
): Promise<ScoringTarget[]> {
  const rows = await db()
    .select({
      id: schema.campaigns.id,
      name: schema.campaigns.name,
      status: schema.campaigns.status,
      leads: sql<number>`count(${schema.leads.id})::int`,
      hasCriteria: sql<boolean>`(${schema.campaigns.scoringCriteria} is not null)`,
    })
    .from(schema.campaigns)
    .innerJoin(schema.leads, eq(schema.leads.campaignId, schema.campaigns.id))
    .where(eq(schema.campaigns.workspaceId, workspaceId))
    .groupBy(schema.campaigns.id);
  return rows
    .map((r) => ({ ...r, name: formatCampaignName(r.name) }))
    .sort((a, b) => b.leads - a.leads);
}

/** The workspace-wide scoring prompt as written (not the agent digest). */
export async function getWorkspaceScoringCriteria(
  workspaceId: string,
): Promise<string | null> {
  const [w] = await db()
    .select({ criteria: schema.workspaces.qualificationCriteria })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  return w?.criteria ?? null;
}

export interface ContactPriority {
  id: string;
  name: string;
  prompt: string;
  campaignId: string | null;
  campaignName: string | null;
  regions: string[];
  cities: string[];
  sinceDays: number | null;
  agentId: string | null;
  agentName: string | null;
  active: boolean;
  appliedAt: Date | null;
  appliedCount: number;
  /** Leads currently boosted (> 0) by this priority. */
  matched: number;
  createdBy: string | null;
  createdAt: Date;
}

/** The workspace's contact priorities, newest first. */
export async function getContactPriorities(
  workspaceId: string,
): Promise<ContactPriority[]> {
  const creator = alias(schema.users, "creator");
  const rows = await db()
    .select({
      id: schema.contactPriorities.id,
      name: schema.contactPriorities.name,
      prompt: schema.contactPriorities.prompt,
      campaignId: schema.contactPriorities.campaignId,
      campaignName: schema.campaigns.name,
      regions: schema.contactPriorities.regions,
      cities: schema.contactPriorities.cities,
      sinceDays: schema.contactPriorities.sinceDays,
      agentId: schema.contactPriorities.agentId,
      agentName: schema.users.name,
      active: schema.contactPriorities.active,
      appliedAt: schema.contactPriorities.appliedAt,
      appliedCount: schema.contactPriorities.appliedCount,
      matched: sql<number>`(
        select count(*)::int from lead_priorities lp
        where lp.priority_id = ${schema.contactPriorities.id} and lp.boost > 0)`,
      createdBy: creator.name,
      createdAt: schema.contactPriorities.createdAt,
    })
    .from(schema.contactPriorities)
    .leftJoin(schema.campaigns, eq(schema.contactPriorities.campaignId, schema.campaigns.id))
    .leftJoin(schema.users, eq(schema.contactPriorities.agentId, schema.users.id))
    .leftJoin(creator, eq(schema.contactPriorities.createdById, creator.id))
    .where(eq(schema.contactPriorities.workspaceId, workspaceId))
    .orderBy(desc(schema.contactPriorities.createdAt));
  return rows.map((r) => ({
    ...r,
    campaignName: r.campaignName ? formatCampaignName(r.campaignName) : null,
    regions: r.regions ?? [],
    cities: r.cities ?? [],
  }));
}

/**
 * Active priorities that apply to this user's queue: team-wide ones plus
 * the ones aimed at them. Shown as a banner so agents know what's on top.
 */
export async function getActivePrioritiesFor(
  workspaceId: string,
  userId: string,
): Promise<{ id: string; name: string; mine: boolean }[]> {
  const rows = await db()
    .select({
      id: schema.contactPriorities.id,
      name: schema.contactPriorities.name,
      agentId: schema.contactPriorities.agentId,
    })
    .from(schema.contactPriorities)
    .where(
      and(
        eq(schema.contactPriorities.workspaceId, workspaceId),
        eq(schema.contactPriorities.active, true),
        or(
          isNull(schema.contactPriorities.agentId),
          eq(schema.contactPriorities.agentId, userId),
        ),
      ),
    )
    .orderBy(desc(schema.contactPriorities.createdAt));
  return rows.map((r) => ({ id: r.id, name: r.name, mine: r.agentId === userId }));
}

/** Pipeline stages for the leads stage filter (ordered, with color). */
export async function getLeadStageOptions(
  workspaceId: string,
): Promise<{ id: string; name: string; color: string | null }[]> {
  return db()
    .select({
      id: schema.stages.id,
      name: schema.stages.name,
      color: schema.stages.color,
    })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, workspaceId))
    .orderBy(asc(schema.stages.position));
}

/** Distinct lead cities — the spreadsheet's "Area" slicing for the inbox. */
/**
 * The areas a workspace advertises to: the ad sets' cities as Meta names
 * them. Leads type whatever they like ("Clark County", "ZIP 89101"), so a
 * list built from their answers is noisy and never matches the plan; the
 * ad set city is the normalised name the team configured. A workspace with
 * no ad sets (manual or portal leads only) falls back to the leads' cities.
 */
export async function getLeadCityOptions(
  workspaceId: string,
): Promise<string[]> {
  const dedupe = (names: (string | null)[]) => {
    const byKey = new Map<string, string>();
    for (const n of names) {
      const t = n?.trim();
      if (!t) continue;
      const k = t.toLowerCase();
      if (!byKey.has(k)) byKey.set(k, t);
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b));
  };

  const adsetCities = await db()
    .selectDistinct({ city: schema.adsets.cityName })
    .from(schema.adsets)
    .where(
      and(
        eq(schema.adsets.workspaceId, workspaceId),
        isNotNull(schema.adsets.cityName),
      ),
    );
  const fromAdsets = dedupe(adsetCities.map((r) => r.city));
  if (fromAdsets.length) return fromAdsets;

  const rows = await db()
    .selectDistinct({ city: schema.leads.geoCity })
    .from(schema.leads)
    .where(
      and(
        eq(schema.leads.workspaceId, workspaceId),
        isNotNull(schema.leads.geoCity),
      ),
    );
  return dedupe(rows.map((r) => r.city));
}

/**
 * The acquisition channels this workspace has actually received leads
 * through, so the filter never offers an empty bucket.
 */
export async function getLeadSourceOptions(
  workspaceId: string,
): Promise<LeadSource[]> {
  const rows = await db()
    .selectDistinct({ source: schema.leads.source })
    .from(schema.leads)
    .where(
      and(
        eq(schema.leads.workspaceId, workspaceId),
        isNotNull(schema.leads.source),
      ),
    );
  const present = new Set(rows.map((r) => r.source));
  // Keep the canonical order rather than whatever the scan returned.
  return LEAD_SOURCES.filter((s) => present.has(s));
}

export async function getLeadsPage(
  workspaceId: string,
  opts: {
    start?: Date | null;
    end?: Date | null;
    page?: number;
    pageSize?: number;
    campaignId?: string | null;
    stageId?: string | null;
    city?: string | null;
    /** Acquisition channel — see lib/lead-source.ts. */
    source?: string | null;
    /** Free-text search over the lead's name, email and phone. */
    q?: string | null;
  } = {},
): Promise<LeadsPage> {
  const { start, end, pageSize = 25, campaignId, stageId, city, source, q } = opts;
  // start/end null or omitted → unbounded on that side (all time when both).
  // Filtered against the lead's createdAt timestamp.
  const filters = [eq(schema.leads.workspaceId, workspaceId)];
  if (start) filters.push(gte(schema.leads.createdAt, start));
  if (end) filters.push(lte(schema.leads.createdAt, end));
  if (campaignId) filters.push(eq(schema.leads.campaignId, campaignId));
  if (stageId) filters.push(eq(schema.leads.stageId, stageId));
  // An area is the lead's own city, its ad set's city or the area it applied
  // to — the same rule the queue and the pipeline use.
  if (city) filters.push(cityFilterSql([city]));
  if (source) filters.push(eq(schema.leads.source, source));
  // Find a specific lead by name, email or phone (case-insensitive substring).
  if (q) {
    const like = `%${q}%`;
    const search = or(
      ilike(schema.leads.name, like),
      ilike(schema.leads.email, like),
      ilike(schema.leads.phone, like),
    );
    if (search) filters.push(search);
  }
  const where = and(...filters);

  // The area filter reads the ad set's city, so the count joins it too.
  const [{ total }] = await db()
    .select({ total: sql<number>`count(*)::int` })
    .from(schema.leads)
    .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .where(where);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, opts.page ?? 1), totalPages);

  const rows = await leadRowQuery()
    .where(where)
    .orderBy(desc(schema.leads.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { rows: rows.map(mapLeadRow), total, page, pageSize, totalPages };
}

/** Base query returning leads in the shape the Leads table renders. */
function leadRowQuery() {
  return db()
    .select({
      id: schema.leads.id,
      name: schema.leads.name,
      email: schema.leads.email,
      phone: schema.leads.phone,
      status: schema.leads.status,
      aiScore: schema.leads.aiScore,
      aiReason: schema.leads.aiScoreReason,
      aiSuggestedAction: schema.leads.aiSuggestedAction,
      disqualL1: schema.leads.disqualL1,
      disqualL2: schema.leads.disqualL2,
      disqualL3: schema.leads.disqualL3,
      formData: schema.leads.formData,
      formQuestions: schema.campaigns.formQuestions,
      platform: schema.leads.platform,
      source: schema.leads.source,
      externalId: schema.leads.externalId,
      createdAt: schema.leads.createdAt,
      updatedAt: schema.leads.updatedAt,
      campaign: schema.campaigns.name,
      assignedTo: schema.users.name,
      stageId: schema.leads.stageId,
      stageName: schema.stages.name,
      stageColor: schema.stages.color,
      ccStatus: schema.leads.ccStatus,
      leadCity: schema.leads.geoCity,
      leadRegion: schema.leads.geoRegion,
      leadLat: schema.leads.geoLat,
      leadLng: schema.leads.geoLng,
      targetCity: schema.adsets.cityName,
      targetLat: schema.adsets.lat,
      targetLng: schema.adsets.lng,
      targetRadius: schema.adsets.radius,
      targetUnit: schema.adsets.distanceUnit,
    })
    .from(schema.leads)
    .leftJoin(schema.campaigns, eq(schema.leads.campaignId, schema.campaigns.id))
    .leftJoin(schema.users, eq(schema.leads.assignedToId, schema.users.id))
    .leftJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
    .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .$dynamic();
}

function mapLeadRow(
  r: Awaited<ReturnType<typeof leadRowQuery>>[number],
): LeadRow {
  return {
    id: r.id,
    name: r.name ?? "Unknown",
    email: r.email ?? "—",
    phone: r.phone ?? "—",
    campaign: formatCampaignName(r.campaign) || "—",
    platform: r.platform,
    source:
      r.source ??
      deriveLeadSource(r.platform, r.formData as Record<string, unknown> | null),
    externalId: r.externalId,
    status: r.status,
    stageId: r.stageId,
    stageName: r.stageName,
    stageColor: r.stageColor,
    ccStatus: r.ccStatus,
    aiScore: r.aiScore,
    aiReason: r.aiReason,
    aiSuggestedAction: r.aiSuggestedAction,
    disqualL1: r.disqualL1,
    disqualL2: r.disqualL2,
    disqualL3: r.disqualL3,
    formData: (r.formData ?? null) as Record<string, unknown> | null,
    formQuestions: r.formQuestions ?? null,
    assignedTo: r.assignedTo,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    geo: leadGeo(r),
  };
}

/**
 * One lead in the exact shape the Leads table uses — powers deep links
 * (/leads?lead=<id>, e.g. clicking a name in the Contact Queue) regardless of
 * the table's current filters or pagination.
 */
export async function getLeadRowById(
  workspaceId: string,
  leadId: string,
): Promise<LeadRow | null> {
  const rows = await leadRowQuery()
    .where(
      and(
        eq(schema.leads.workspaceId, workspaceId),
        eq(schema.leads.id, leadId),
      ),
    )
    .limit(1);
  return rows[0] ? mapLeadRow(rows[0]) : null;
}

/** Classify a lead against its ad set's audience radius (near = ≤ 1.5× radius). */
function leadGeo(r: {
  leadCity: string | null;
  leadLat: string | null;
  leadLng: string | null;
  targetCity: string | null;
  targetLat: string | null;
  targetLng: string | null;
  targetRadius: string | null;
  targetUnit: string | null;
  leadRegion: string | null;
}): LeadGeo | null {
  const hasLead = r.leadLat != null && r.leadLng != null;
  const hasTarget = r.targetLat != null && r.targetLng != null;
  const unit = r.targetUnit === "kilometer" ? "kilometer" : "mile";

  if (!hasTarget) {
    return {
      status: "no_target",
      leadCity: r.leadCity,
      leadRegion: r.leadRegion,
      targetCity: r.targetCity,
      radius: null,
      radiusKnown: false,
      unit: null,
      distance: null,
    };
  }
  if (!hasLead) {
    return {
      status: "no_location",
      leadCity: r.leadCity,
      leadRegion: r.leadRegion,
      targetCity: r.targetCity,
      radius: r.targetRadius != null ? Number(r.targetRadius) : null,
      radiusKnown: r.targetRadius != null,
      unit,
      distance: null,
    };
  }

  const km = haversineKm(
    Number(r.leadLat),
    Number(r.leadLng),
    Number(r.targetLat),
    Number(r.targetLng),
  );
  const distance = unit === "kilometer" ? km : km / 1.60934;
  const radiusKnown = r.targetRadius != null;
  // Most city targets have no explicit radius (Meta uses the city default);
  // fall back to a sensible default so we can still give a verdict.
  const radius = radiusKnown ? Number(r.targetRadius) : unit === "kilometer" ? 40 : 25;
  const status =
    distance <= radius ? "within" : distance <= radius * 1.5 ? "near" : "outside";

  return {
    status,
    leadCity: r.leadCity,
    leadRegion: r.leadRegion,
    targetCity: r.targetCity,
    radius,
    radiusKnown,
    unit,
    distance: Math.round(distance * 10) / 10,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Pipeline (Kanban) — stages + leads grouped by stage
// ─────────────────────────────────────────────────────────────────────────

export interface Stage {
  id: string;
  name: string;
  color: string | null;
  kind: string;
  /** Whether leads here still need outreach (false → out of the queue). */
  workable: boolean;
  /** Holding stage: leads wait here until their callback date. */
  parked: boolean;
  /** No-answer stage: leads land here after this many unanswered calls. */
  noAnswerAfter: number | null;
  /** Only calls from the last N hours count (null = no time limit). */
  noAnswerWindowHours: number | null;
  position: number;
}

export interface PipelineCard {
  id: string;
  name: string;
  campaign: string;
  platform: string;
  phone: string;
  email: string;
  aiScore: number | null;
  stageId: string | null;
  /** Contractor Compliance sub-pipeline state (null outside the CC column). */
  ccStatus: string | null;
  /**
   * The lead's fixed owner (set when it entered Contractor Compliance), or
   * null while nobody owns it. Wins over `agentName` on the card.
   */
  ownerName: string | null;
  /** The agent who last worked the lead — shown as an initial on the card. */
  agentName: string | null;
  /** When the lead asked to be contacted again (shown in the holding column). */
  callBackAt: Date | null;
  createdAt: Date;
}

export interface PipelineData {
  stages: Stage[];
  cardsByStage: Record<string, PipelineCard[]>;
  counts: Record<string, number>;
  /**
   * Contractor Compliance sub-pipeline breakdown over the SAME slice as
   * `counts` (not just the loaded cards): cc_status → lead count for the
   * compliance stage. The morning chase list at a glance.
   */
  ccCounts: Record<string, number>;
  cap: number;
}

/** Columns load at most this many cards; the header shows the true total. */
export const PIPELINE_CARD_CAP = 100;

/**
 * City filter that matches a lead through any of its city signals: the lead's
 * own reported city (what the team manages by), the ad set's audience city,
 * or the advertisement area recorded on manual leads. Case/whitespace
 * insensitive so hand-typed values ("LAS VEGAS ") still match. Requires the
 * query to left-join `adsets`.
 */
/**
 * The state a lead belongs to for location filters: its own (reported or
 * derived, see lib/lead-region.ts), else the state its ad set targeted.
 * Requires `adsets` to be left-joined on the query.
 */
export const leadRegionSql = sql<string | null>`coalesce(${schema.leads.geoRegion}, ${schema.adsets.cityRegion})`;

function regionFilterSql(regions: string[]): SQL<unknown> {
  return inArray(leadRegionSql, regions);
}

/**
 * Leads located in / advertised to one of these cities: the lead's own city,
 * its ad set's city, or the advertisement area of an imported lead.
 * Exported for the contact-priority audience (same rule as the queue filter).
 */
export function leadCityFilterSql(cities: string[]): SQL<unknown> {
  return cityFilterSql(cities);
}

function cityFilterSql(cities: string[]): SQL<unknown> {
  const wanted = cities.map((c) => c.trim().toLowerCase());
  return or(
    inArray(sql`lower(btrim(${schema.leads.geoCity}))`, wanted),
    inArray(sql`lower(btrim(${schema.adsets.cityName}))`, wanted),
    inArray(
      sql`lower(btrim(${schema.leads.formData} ->> 'advertisement_area'))`,
      wanted,
    ),
  )!;
}

/** Filters that carve out the slice of leads a pipeline view shows. */
export interface PipelineFilters {
  /** Restrict to leads whose ad set targets one of these states/cities. */
  regions?: string[] | null;
  cities?: string[] | null;
  /** Restrict to leads one of these agents (user ids) has worked. */
  agents?: string[] | null;
  /** Restrict to leads created inside this window (inclusive). */
  start?: Date | null;
  end?: Date | null;
  /**
   * What the date window applies to: when the lead was created (default) or
   * when it entered the stage it sits in now — "what did the team move
   * yesterday", which created_at can't answer for leads that are weeks old.
   */
  dateBy?: PipelineDateBasis;
  /**
   * Narrow the Contractor Compliance column to one sub-status. Other columns
   * and the header breakdown are untouched — the badges stay a full picture.
   */
  ccStatus?: string | null;
}

/**
 * The lead is this agent's: they own it, or — while nobody owns it — they
 * are the last one who logged an event on it. Exactly the person whose
 * initial the card shows, so filtering by an agent never surfaces cards
 * with somebody else's initial (the team's complaint about the old
 * "anyone who ever touched it" match).
 */
function agentFilterSql(agents: string[]): SQL<unknown> {
  const ids = sql.join(agents.map((a) => sql`${a}`), sql`, `);
  return sql`coalesce(
    ${schema.leads.assignedToId},
    (select e.user_id from ${schema.leadEvents} e
      where e.lead_id = ${schema.leads.id} and e.user_id is not null
      order by e.created_at desc limit 1)
  ) in (${ids})`;
}

export type PipelineDateBasis = "created" | "stage";

/**
 * When the lead entered its current stage: the latest status_change into
 * that stage, or its creation for leads that never moved (still "New").
 * Bulk backfills logged status_change too, so history is complete.
 */
const stageEnteredAtSql = sql`coalesce(
  (select max(e.created_at) from lead_events e
    where e.lead_id = ${schema.leads.id}
      and e.type = 'status_change'
      and e.payload->>'toStageId' = ${schema.leads.stageId}),
  ${schema.leads.createdAt})`;

/** Shared lead slice: location (via the ad set's targeting) + date window. */
function pipelineLeadFilters(workspaceId: string, opts: PipelineFilters) {
  // Dates go through the column's own mapping for created_at; the raw
  // stage-entry expression needs them as ISO text (same as drizzle emits).
  const byStage = opts.dateBy === "stage";
  const after = (d: Date) =>
    byStage
      ? sql`${stageEnteredAtSql} >= ${d.toISOString()}::timestamp`
      : gte(schema.leads.createdAt, d);
  const before = (d: Date) =>
    byStage
      ? sql`${stageEnteredAtSql} <= ${d.toISOString()}::timestamp`
      : lte(schema.leads.createdAt, d);
  return [
    eq(schema.leads.workspaceId, workspaceId),
    opts.regions?.length ? regionFilterSql(opts.regions) : undefined,
    opts.cities?.length
      ? cityFilterSql(opts.cities)
      : undefined,
    opts.agents?.length ? agentFilterSql(opts.agents) : undefined,
    opts.start ? after(opts.start) : undefined,
    opts.end ? before(opts.end) : undefined,
  ];
}

function pipelineCardQuery() {
  return db()
    .select({
      id: schema.leads.id,
      name: schema.leads.name,
      phone: schema.leads.phone,
      email: schema.leads.email,
      platform: schema.leads.platform,
      aiScore: schema.leads.aiScore,
      stageId: schema.leads.stageId,
      ccStatus: schema.leads.ccStatus,
      callBackAt: schema.leads.callBackAt,
      ownerName: schema.users.name,
      // Whoever logged the lead's most recent event — the "worked by" initial
      // on the card when nobody owns it. Correlated per card, but each column
      // is capped so the board runs at most ~stages × cap of these lookups.
      // NB: literal "leads"."id" — in a SELECT list drizzle renders the
      // column ref without its table prefix, which is ambiguous here.
      agentName: sql<string | null>`(
        select u.name from lead_events e
        join users u on u.id = e.user_id
        where e.lead_id = "leads"."id"
        order by e.created_at desc limit 1
      )`,
      createdAt: schema.leads.createdAt,
      campaign: schema.campaigns.name,
    })
    .from(schema.leads)
    .leftJoin(schema.campaigns, eq(schema.leads.campaignId, schema.campaigns.id))
    .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .leftJoin(schema.users, eq(schema.leads.assignedToId, schema.users.id))
    .$dynamic();
}

function mapPipelineCard(
  r: Awaited<ReturnType<typeof pipelineCardQuery>>[number],
): PipelineCard {
  return {
    id: r.id,
    name: r.name ?? "Unknown",
    campaign: formatCampaignName(r.campaign) || "—",
    platform: r.platform,
    phone: r.phone ?? "—",
    email: r.email ?? "—",
    aiScore: r.aiScore,
    stageId: r.stageId,
    ccStatus: r.ccStatus,
    ownerName: r.ownerName,
    agentName: r.agentName,
    callBackAt: r.callBackAt,
    createdAt: r.createdAt,
  };
}

/**
 * Agents offered by the pipeline's agent filter: every user who has logged at
 * least one event on a lead of this workspace — so the list mirrors who has
 * actually worked leads, without needing a formal member roster.
 */
export async function getWorkspaceAgentOptions(
  workspaceId: string,
): Promise<{ id: string; name: string }[]> {
  const rows = await db()
    .selectDistinct({ id: schema.users.id, name: schema.users.name })
    .from(schema.leadEvents)
    .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
    .innerJoin(schema.users, eq(schema.leadEvents.userId, schema.users.id))
    .where(eq(schema.leads.workspaceId, workspaceId));
  return rows
    .filter((r): r is { id: string; name: string } => !!r.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One contact attempt on a worked lead (call / SMS / email / WhatsApp). */
export interface WorkedAttempt {
  at: Date;
  channel: string;
  /** Logged outcome; platform-placed touches carry none until the agent logs it. */
  outcome: string | null;
  agent: string | null;
}

/** A lead the team touched on a given day, with every attempt of that day. */
export interface WorkedLead {
  id: string;
  name: string;
  phone: string | null;
  campaign: string | null;
  stageName: string | null;
  stageColor: string | null;
  /** Pending callback time (null once it has passed). */
  callBackAt: Date | null;
  /** That day's attempts, oldest first — so morning vs. afternoon reads at a glance. */
  attempts: WorkedAttempt[];
}

const WORKED_CHANNELS = ["call", "sms", "email", "whatsapp"];

/**
 * Leads worked on one business day (Pacific, like the reports), optionally
 * by a set of agents: every contact attempt of that day, grouped per lead,
 * newest activity first. Lets a supervisor or agent see who was tried in the
 * morning without an answer and try them again at the opposite time of day.
 */
export async function getWorkedLeads(
  workspaceId: string,
  opts: { day: string; agents?: string[] | null },
): Promise<WorkedLead[]> {
  if (!isDatabaseConfigured()) return [];
  const start = startOfBusinessDay(opts.day);
  const end = endOfBusinessDay(opts.day);
  const rows = await db()
    .select({
      leadId: schema.leads.id,
      name: schema.leads.name,
      phone: schema.leads.phone,
      campaign: schema.campaigns.name,
      stageName: schema.stages.name,
      stageColor: schema.stages.color,
      callBackAt: schema.leads.callBackAt,
      at: schema.leadEvents.createdAt,
      channel: schema.leadEvents.type,
      payload: schema.leadEvents.payload,
      agent: schema.users.name,
    })
    .from(schema.leadEvents)
    .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
    .leftJoin(schema.campaigns, eq(schema.leads.campaignId, schema.campaigns.id))
    .leftJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
    .leftJoin(schema.users, eq(schema.leadEvents.userId, schema.users.id))
    .where(
      and(
        eq(schema.leads.workspaceId, workspaceId),
        inArray(schema.leadEvents.type, WORKED_CHANNELS),
        gte(schema.leadEvents.createdAt, start),
        lte(schema.leadEvents.createdAt, end),
        opts.agents?.length
          ? inArray(schema.leadEvents.userId, opts.agents)
          : undefined,
      ),
    )
    .orderBy(asc(schema.leadEvents.createdAt))
    .limit(5000);

  const now = Date.now();
  const byLead = new Map<string, WorkedLead>();
  for (const r of rows) {
    const payload = (r.payload ?? {}) as Record<string, unknown>;
    let lead = byLead.get(r.leadId);
    if (!lead) {
      lead = {
        id: r.leadId,
        name: r.name ?? "Unknown",
        phone: r.phone,
        campaign: formatCampaignName(r.campaign) || null,
        stageName: r.stageName,
        stageColor: r.stageColor,
        // Only a callback still ahead is worth showing.
        callBackAt:
          r.callBackAt && r.callBackAt.getTime() > now ? r.callBackAt : null,
        attempts: [],
      };
      byLead.set(r.leadId, lead);
    }
    lead.attempts.push({
      at: r.at,
      channel: r.channel,
      outcome: typeof payload.outcome === "string" ? payload.outcome : null,
      agent: r.agent,
    });
  }
  const last = (l: WorkedLead) => l.attempts[l.attempts.length - 1].at.getTime();
  return [...byLead.values()].sort((a, b) => last(b) - last(a));
}

/** How many distinct leads were worked on a business day (the queue's tile). */
export async function countWorkedLeads(
  workspaceId: string,
  day: string,
): Promise<number> {
  if (!isDatabaseConfigured()) return 0;
  const [row] = await db()
    .select({
      n: sql<number>`count(distinct ${schema.leadEvents.leadId})::int`,
    })
    .from(schema.leadEvents)
    .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
    .where(
      and(
        eq(schema.leads.workspaceId, workspaceId),
        inArray(schema.leadEvents.type, WORKED_CHANNELS),
        gte(schema.leadEvents.createdAt, startOfBusinessDay(day)),
        lte(schema.leadEvents.createdAt, endOfBusinessDay(day)),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Matches a lead by any identifier a person would paste in: part of the name,
 * part of the email, or a phone number in any format (both sides are reduced
 * to digits, so "(323) 961-0026" finds "+13239610026"). A query with fewer
 * than 4 digits is not treated as a phone — it would match almost everything.
 */
export function leadIdentifierMatch(query: string): SQL<unknown> {
  const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const digits = query.replace(/\D/g, "");
  return or(
    ilike(schema.leads.name, like),
    ilike(schema.leads.email, like),
    digits.length >= 4
      ? sql`regexp_replace(coalesce(${schema.leads.phone}, ''), '\\D', '', 'g') LIKE ${"%" + digits + "%"}`
      : undefined,
  )!;
}

export async function getPipeline(
  workspaceId: string,
  opts: PipelineFilters = {},
): Promise<PipelineData> {
  const stages = await db()
    .select({
      id: schema.stages.id,
      name: schema.stages.name,
      color: schema.stages.color,
      kind: schema.stages.kind,
      workable: schema.stages.workable,
      parked: schema.stages.parked,
      noAnswerAfter: schema.stages.noAnswerAfter,
      noAnswerWindowHours: schema.stages.noAnswerWindowHours,
      position: schema.stages.position,
    })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, workspaceId))
    .orderBy(asc(schema.stages.position));

  const leadFilters = pipelineLeadFilters(workspaceId, opts);

  const ccStage = stages.find((s) => s.kind === "open" && !s.workable);
  const [countRows, ccRows] = await Promise.all([
    db()
      .select({
        stageId: schema.leads.stageId,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.leads)
      .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
      .where(and(...leadFilters))
      .groupBy(schema.leads.stageId),
    ccStage
      ? db()
          .select({
            ccStatus: schema.leads.ccStatus,
            count: sql<number>`count(*)::int`,
          })
          .from(schema.leads)
          .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
          .where(and(...leadFilters, eq(schema.leads.stageId, ccStage.id)))
          .groupBy(schema.leads.ccStatus)
      : Promise.resolve([]),
  ]);
  const counts: Record<string, number> = {};
  for (const r of countRows) if (r.stageId) counts[r.stageId] = r.count;
  const ccCounts: Record<string, number> = {};
  for (const r of ccRows) if (r.ccStatus) ccCounts[r.ccStatus] = r.count;

  // A sub-status filter applies to the CC column only; its total becomes
  // that sub-status count so "N / cap" reads right.
  if (ccStage && opts.ccStatus) {
    counts[ccStage.id] = ccCounts[opts.ccStatus] ?? 0;
  }

  const cardsByStage: Record<string, PipelineCard[]> = {};
  for (const st of stages) {
    const ccFilter =
      ccStage && opts.ccStatus && st.id === ccStage.id
        ? eq(schema.leads.ccStatus, opts.ccStatus)
        : undefined;
    const rows = await pipelineCardQuery()
      .where(and(...leadFilters, eq(schema.leads.stageId, st.id), ccFilter))
      .orderBy(desc(schema.leads.createdAt))
      .limit(PIPELINE_CARD_CAP);
    cardsByStage[st.id] = rows.map(mapPipelineCard);
  }

  return { stages, cardsByStage, counts, ccCounts, cap: PIPELINE_CARD_CAP };
}

/** One pipeline lead, flattened for a download. */
export interface PipelineExportRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  stage: string;
  ccStatus: string | null;
  campaign: string;
  source: string;
  region: string | null;
  city: string | null;
  aiScore: number | null;
  agentName: string | null;
  createdAt: Date;
}

/**
 * Every lead in the board's current slice — no per-column cap, because an
 * export that silently stopped at 100 cards a column would be worse than no
 * export. Same filters as `getPipeline`, so what downloads is what's on
 * screen.
 */
export async function getPipelineLeadsForExport(
  workspaceId: string,
  opts: PipelineFilters = {},
): Promise<PipelineExportRow[]> {
  const rows = await db()
    .select({
      id: schema.leads.id,
      name: schema.leads.name,
      email: schema.leads.email,
      phone: schema.leads.phone,
      stage: schema.stages.name,
      stagePosition: schema.stages.position,
      ccStatus: schema.leads.ccStatus,
      campaign: schema.campaigns.name,
      platform: schema.leads.platform,
      source: schema.leads.source,
      formData: schema.leads.formData,
      region: leadRegionSql,
      city: sql<string | null>`coalesce(${schema.leads.geoCity}, ${schema.adsets.cityName})`,
      aiScore: schema.leads.aiScore,
      agentName: schema.users.name,
      createdAt: schema.leads.createdAt,
    })
    .from(schema.leads)
    .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .leftJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
    .leftJoin(schema.campaigns, eq(schema.leads.campaignId, schema.campaigns.id))
    .leftJoin(schema.users, eq(schema.leads.assignedToId, schema.users.id))
    .where(and(...pipelineLeadFilters(workspaceId, opts)))
    .orderBy(asc(schema.stages.position), desc(schema.leads.createdAt));

  return rows.map((r) => ({
    id: r.id,
    name: r.name ?? "Unknown",
    email: r.email ?? "",
    phone: r.phone ?? "",
    stage: r.stage ?? "No stage",
    ccStatus: r.ccStatus,
    campaign: formatCampaignName(r.campaign),
    source:
      r.source ??
      deriveLeadSource(r.platform, r.formData as Record<string, unknown> | null),
    region: r.region,
    city: r.city,
    aiScore: r.aiScore,
    agentName: r.agentName,
    createdAt: r.createdAt,
  }));
}

/**
 * Search across the whole board by name, email or phone — the team looks a
 * lead up by whichever identifier the external system (Contractor Compliance,
 * the dialer) shows them, so name-only search reads as "the lead isn't in the
 * pipeline at all". Covers the SAME slice the board shows but is not limited
 * to the newest PIPELINE_CARD_CAP cards per column, so an old lead sitting
 * past its column's cap is still findable, and the result says which stage it
 * is in.
 */
export async function searchPipelineLeads(
  workspaceId: string,
  query: string,
  opts: PipelineFilters = {},
): Promise<PipelineCard[]> {
  const q = query.trim();
  if (!q) return [];
  const rows = await pipelineCardQuery()
    .where(
      and(
        ...pipelineLeadFilters(workspaceId, opts),
        isNotNull(schema.leads.stageId),
        leadIdentifierMatch(q),
      ),
    )
    .orderBy(desc(schema.leads.createdAt))
    .limit(PIPELINE_CARD_CAP);
  return rows.map(mapPipelineCard);
}

// ─────────────────────────────────────────────────────────────────────────
// Contact queue — "who to work next", the spreadsheet's 2nd/3rd-outreach
// columns turned into an ordered list: overdue follow-ups first (oldest touch
// first), then untouched leads by AI score. Leads whose last outcome resolved
// the conversation (answered/replied/not interested/wrong number) and leads
// still inside the follow-up window are left out.
// ─────────────────────────────────────────────────────────────────────────

export interface QueueItem {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  campaign: string | null;
  /** For the supervisor's "edit prompt" link on the criteria card. */
  campaignId: string | null;
  stageName: string | null;
  stageColor: string | null;
  aiScore: number | null;
  aiSuggestedAction: string | null;
  /** The campaign's scoring criteria (null → workspace criteria applies). */
  criteria: string | null;
  createdAt: Date;
  geo: LeadGeo | null;
  /** Whether the lead's vehicle meets the minimum-year eligibility rule. */
  vehicle: VehicleFit;
  /** Whether the lead can work the required schedule (time blocks). */
  schedule: ScheduleAnswer;
  /** Outreach touches so far (calls/SMS/emails/WhatsApp, manual or platform). */
  touches: number;
  lastTouchAt: Date | null;
  lastChannel: string | null;
  lastOutcome: string | null;
  /** Agent who made the last touch — so others see who's been working it. */
  lastBy: string | null;
  /** Why the lead is queued: never touched vs. follow-up window elapsed. */
  due: "new" | "follow_up";
  /** The callback the lead asked for — when set, that's why it's due now. */
  callBackAt: Date | null;
  /** Points added by the active contact priorities that apply to this agent. */
  priorityBoost: number;
  /** Names of the priorities that boosted the lead (for the card badge). */
  priorityNames: string[];
  /** Boost at or above PRIORITY_MATCH_MIN: the lead is what the supervisor asked for. */
  priorityMatch: boolean;
}

/** A contacted lead still inside the follow-up window — not workable yet. */
export interface WaitingItem {
  id: string;
  name: string;
  phone: string | null;
  campaign: string | null;
  aiScore: number | null;
  lastTouchAt: Date;
  lastChannel: string | null;
  /** Agent who made the last touch. */
  lastBy: string | null;
  /** When it re-enters the queue as a due follow-up (lastTouch + window). */
  dueAt: Date;
  /** Parked by the follow-up window, or until a callback the lead asked for. */
  reason: "window" | "callback";
}

export interface ContactQueueData {
  items: QueueItem[];
  total: number;
  newCount: number;
  followUpCount: number;
  /** Queued leads that match an active priority (shown first). */
  priorityCount: number;
  /** Touched leads still inside the follow-up window (not queued yet). */
  coolingDown: number;
  /** The waiting leads themselves, soonest to come back first. */
  waiting: WaitingItem[];
}

/** Days to wait after an unresolved touch before the lead re-enters the queue. */
export const FOLLOW_UP_AFTER_DAYS = 2;
const QUEUE_CAP = 100;

const QUEUE_OUTREACH_TYPES = ["call", "sms", "email", "whatsapp"];
/** Last outcomes that take a lead out of the chase loop. */
const RESOLVED_OUTCOMES = new Set([
  "answered",
  "replied",
  "not_interested",
  "wrong_number",
]);

/** The queue's "candidate" condition, shared with the ad-set option list. */
function queueCandidateWhere(workspaceId: string) {
  return and(
    eq(schema.leads.workspaceId, workspaceId),
    isNull(schema.leads.disqualL1),
    // Workable open stages only — a non-workable stage (e.g. "In Contractor
    // Compliance") means the lead is being handled outside the outreach loop.
    // A holding stage counts too: its leads carry a callback date, and the
    // queue parks them until then (see the callBackAt branch below).
    or(
      isNull(schema.leads.stageId),
      and(
        eq(schema.stages.kind, "open"),
        or(eq(schema.stages.workable, true), eq(schema.stages.parked, true)),
        // No-answer stage: out of the queue, unless someone booked a callback.
        or(isNull(schema.stages.noAnswerAfter), isNotNull(schema.leads.callBackAt)),
      ),
    ),
  );
}

/**
 * Ad sets that still have workable leads — the queue's "today I'm working
 * Redondo Beach" slice. Labeled by targeted city when known (geo-per-city
 * accounts name ad sets after their city), with the live lead count.
 */
export async function getQueueAdsetOptions(
  workspaceId: string,
): Promise<{ id: string; label: string; count: number }[]> {
  const rows = await db()
    .select({
      id: schema.adsets.id,
      name: schema.adsets.name,
      city: schema.adsets.cityName,
      count: sql<number>`count(*)::int`,
    })
    .from(schema.leads)
    .innerJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .leftJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
    .where(queueCandidateWhere(workspaceId))
    .groupBy(schema.adsets.id, schema.adsets.name, schema.adsets.cityName);
  return rows
    .map((r) => ({ id: r.id, label: r.city ?? r.name, count: r.count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export interface PromptTemplate {
  id: string;
  name: string;
  content: string;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Saved scoring-prompt templates of a workspace, newest first. */
export async function getPromptTemplates(
  workspaceId: string,
): Promise<PromptTemplate[]> {
  const rows = await db()
    .select({
      id: schema.promptTemplates.id,
      name: schema.promptTemplates.name,
      content: schema.promptTemplates.content,
      createdBy: schema.users.name,
      createdAt: schema.promptTemplates.createdAt,
      updatedAt: schema.promptTemplates.updatedAt,
    })
    .from(schema.promptTemplates)
    .leftJoin(schema.users, eq(schema.promptTemplates.createdById, schema.users.id))
    .where(eq(schema.promptTemplates.workspaceId, workspaceId))
    .orderBy(desc(schema.promptTemplates.updatedAt));
  return rows;
}

/**
 * The workspace-wide qualification criteria for agent-facing surfaces:
 * the short AI digest when available, else the raw prompt.
 */
export async function getWorkspaceCriteria(
  workspaceId: string,
): Promise<string | null> {
  const [w] = await db()
    .select({
      criteria: sql<
        string | null
      >`coalesce(${schema.workspaces.qualificationCriteriaSummary}, ${schema.workspaces.qualificationCriteria})`,
    })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  return w?.criteria ?? null;
}

/**
 * Distinct state (region) / city pairs targeted by ad sets that still have
 * workable leads — options for the queue's location filters.
 */
export async function getQueueGeoOptions(
  workspaceId: string,
): Promise<{ region: string | null; city: string | null }[]> {
  const rows = await db()
    .selectDistinct({
      region: schema.adsets.cityRegion,
      city: schema.adsets.cityName,
    })
    .from(schema.leads)
    .innerJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .leftJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
    .where(queueCandidateWhere(workspaceId));
  return rows;
}

export async function getContactQueue(
  workspaceId: string,
  opts: {
    adsetId?: string | null;
    /** Restrict to leads whose ad set targets one of these states (regions). */
    regions?: string[] | null;
    /** Restrict to leads whose ad set targets one of these cities. */
    cities?: string[] | null;
    /** Free-text search over the lead's name, email and phone. */
    q?: string | null;
    /** Restrict to leads created inside this window (inclusive). */
    start?: Date | null;
    end?: Date | null;
    /**
     * Only one bucket in `items` (the counts still cover the whole queue).
     * Applied before the cap, so a bucket buried under 100 higher-ranked
     * leads still shows up when the agent asks for it.
     */
    bucket?: "new" | "follow_up" | "priority" | null;
  } = {},
): Promise<ContactQueueData> {
  // Someone else's live claim keeps the lead out of THIS agent's queue — the
  // holder still sees it in their own. Expired claims don't hide anything.
  const session = await auth();
  const me = session?.user?.id ?? "";
  const claimCutoff = new Date(Date.now() - LEAD_CLAIM_TTL_MS);
  const notClaimedByOther = or(
    isNull(schema.leads.workingById),
    eq(schema.leads.workingById, me),
    isNull(schema.leads.workingAt),
    lt(schema.leads.workingAt, claimCutoff),
  );

  // Candidates: open-stage (or unstaged) leads that aren't disqualified.
  const leadRows = await db()
    .select({
      id: schema.leads.id,
      name: schema.leads.name,
      phone: schema.leads.phone,
      email: schema.leads.email,
      aiScore: schema.leads.aiScore,
      aiSuggestedAction: schema.leads.aiSuggestedAction,
      callBackAt: schema.leads.callBackAt,
      // The agent-facing digest when available, else the raw prompt.
      criteria: sql<
        string | null
      >`coalesce(${schema.campaigns.scoringCriteriaSummary}, ${schema.campaigns.scoringCriteria})`,
      createdAt: schema.leads.createdAt,
      campaign: schema.campaigns.name,
      campaignId: schema.leads.campaignId,
      stageName: schema.stages.name,
      stageColor: schema.stages.color,
      leadCity: schema.leads.geoCity,
      leadRegion: schema.leads.geoRegion,
      leadLat: schema.leads.geoLat,
      leadLng: schema.leads.geoLng,
      formData: schema.leads.formData,
      // Manual/imported leads have no ad set — fall back to the advertisement
      // area recorded on the lead itself (tracking-sheet import).
      targetCity: sql<
        string | null
      >`coalesce(${schema.adsets.cityName}, ${schema.leads.formData}->>'advertisement_area')`,
      targetLat: schema.adsets.lat,
      targetLng: schema.adsets.lng,
      targetRadius: schema.adsets.radius,
      targetUnit: schema.adsets.distanceUnit,
    })
    .from(schema.leads)
    .leftJoin(schema.campaigns, eq(schema.leads.campaignId, schema.campaigns.id))
    .leftJoin(schema.stages, eq(schema.leads.stageId, schema.stages.id))
    .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
    .where(
      and(
        queueCandidateWhere(workspaceId),
        notClaimedByOther,
        opts.adsetId ? eq(schema.leads.adsetId, opts.adsetId) : undefined,
        opts.regions?.length ? regionFilterSql(opts.regions) : undefined,
        opts.cities?.length
          ? cityFilterSql(opts.cities)
          : undefined,
        opts.q
          ? or(
              ilike(schema.leads.name, `%${opts.q}%`),
              ilike(schema.leads.email, `%${opts.q}%`),
              ilike(schema.leads.phone, `%${opts.q}%`),
            )
          : undefined,
        opts.start ? gte(schema.leads.createdAt, opts.start) : undefined,
        opts.end ? lte(schema.leads.createdAt, opts.end) : undefined,
      ),
    );

  // Touch count + latest touch per lead, in two grouped queries (not per lead).
  const [agg, latest] = await Promise.all([
    db()
      .select({
        leadId: schema.leadEvents.leadId,
        touches: sql<number>`count(*)::int`,
        lastAt: sql<Date>`max(${schema.leadEvents.createdAt})`,
      })
      .from(schema.leadEvents)
      .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          inArray(schema.leadEvents.type, QUEUE_OUTREACH_TYPES),
        ),
      )
      .groupBy(schema.leadEvents.leadId),
    db()
      .selectDistinctOn([schema.leadEvents.leadId], {
        leadId: schema.leadEvents.leadId,
        type: schema.leadEvents.type,
        payload: schema.leadEvents.payload,
        // Which agent made the last touch — shown so another agent picking up
        // the lead knows who already worked it.
        actor: schema.users.name,
      })
      .from(schema.leadEvents)
      .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
      .leftJoin(schema.users, eq(schema.leadEvents.userId, schema.users.id))
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          inArray(schema.leadEvents.type, QUEUE_OUTREACH_TYPES),
        ),
      )
      .orderBy(schema.leadEvents.leadId, desc(schema.leadEvents.createdAt)),
  ]);
  const aggById = new Map(agg.map((a) => [a.leadId, a]));
  const latestById = new Map(latest.map((l) => [l.leadId, l]));

  // Contact priorities in force for THIS agent: team-wide + aimed at them.
  // Summed per lead and added to the score when ordering new leads.
  const boostRows = await db()
    .select({
      leadId: schema.leadPriorities.leadId,
      boost: schema.leadPriorities.boost,
      name: schema.contactPriorities.name,
    })
    .from(schema.leadPriorities)
    .innerJoin(
      schema.contactPriorities,
      eq(schema.leadPriorities.priorityId, schema.contactPriorities.id),
    )
    .where(
      and(
        eq(schema.contactPriorities.workspaceId, workspaceId),
        eq(schema.contactPriorities.active, true),
        gt(schema.leadPriorities.boost, 0),
        or(
          isNull(schema.contactPriorities.agentId),
          eq(schema.contactPriorities.agentId, me),
        ),
      ),
    );
  const boostById = new Map<string, { boost: number; names: string[] }>();
  for (const b of boostRows) {
    const cur = boostById.get(b.leadId) ?? { boost: 0, names: [] };
    cur.boost += b.boost;
    cur.names.push(b.name);
    boostById.set(b.leadId, cur);
  }

  const windowMs = FOLLOW_UP_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const items: QueueItem[] = [];
  const waiting: WaitingItem[] = [];
  let coolingDown = 0;

  for (const r of leadRows) {
    const a = aggById.get(r.id);
    const last = latestById.get(r.id);
    const payload = (last?.payload ?? {}) as Record<string, unknown>;
    // Platform-placed calls/SMS carry no outcome (the agent logs it after) —
    // treated as unresolved, so the lead comes back when the window elapses.
    const lastOutcome = typeof payload.outcome === "string" ? payload.outcome : null;
    const touches = a?.touches ?? 0;
    const lastTouchAt = a ? new Date(a.lastAt) : null;

    let due: QueueItem["due"];
    const callBackAt = r.callBackAt ? new Date(r.callBackAt) : null;
    if (callBackAt) {
      // The lead named a time: park it until then, then it's a due follow-up
      // regardless of the last outcome or the follow-up window.
      if (callBackAt.getTime() > now) {
        coolingDown++;
        waiting.push({
          id: r.id,
          name: r.name ?? "Unknown",
          phone: r.phone,
          campaign: formatCampaignName(r.campaign) || null,
          aiScore: r.aiScore,
          lastTouchAt: lastTouchAt ?? callBackAt,
          lastChannel: last?.type ?? null,
          lastBy: last?.actor ?? null,
          dueAt: callBackAt,
          reason: "callback",
        });
        continue;
      }
      due = "follow_up";
    } else if (touches === 0) {
      due = "new";
    } else if (lastOutcome && RESOLVED_OUTCOMES.has(lastOutcome)) {
      continue; // conversation resolved — advance the stage or disqualify instead
    } else if (now - (lastTouchAt?.getTime() ?? now) >= windowMs) {
      due = "follow_up";
    } else {
      coolingDown++;
      if (lastTouchAt) {
        waiting.push({
          id: r.id,
          name: r.name ?? "Unknown",
          phone: r.phone,
          campaign: formatCampaignName(r.campaign) || null,
          aiScore: r.aiScore,
          lastTouchAt,
          lastChannel: last?.type ?? null,
          lastBy: last?.actor ?? null,
          dueAt: new Date(lastTouchAt.getTime() + windowMs),
          reason: "window",
        });
      }
      continue;
    }

    items.push({
      id: r.id,
      name: r.name ?? "Unknown",
      phone: r.phone,
      email: r.email,
      campaign: formatCampaignName(r.campaign) || null,
      campaignId: r.campaignId,
      stageName: r.stageName,
      stageColor: r.stageColor,
      aiScore: r.aiScore,
      aiSuggestedAction: r.aiSuggestedAction,
      criteria: r.criteria,
      createdAt: r.createdAt,
      geo: leadGeo(r),
      vehicle: vehicleFit(r.formData as Record<string, unknown> | null),
      schedule: scheduleAnswer(r.formData as Record<string, unknown> | null),
      touches,
      lastTouchAt,
      lastChannel: last?.type ?? null,
      lastOutcome,
      lastBy: last?.actor ?? null,
      due,
      callBackAt,
      priorityBoost: boostById.get(r.id)?.boost ?? 0,
      priorityNames: boostById.get(r.id)?.names ?? [],
      priorityMatch: (boostById.get(r.id)?.boost ?? 0) >= PRIORITY_MATCH_MIN,
    });
  }

  // Due callbacks first (a promise to the lead, earliest first), then the
  // leads matching the supervisor's priority this week (best fit first),
  // then overdue follow-ups (longest-waiting first), then fresh leads by
  // score — the queue decides the order so the agent doesn't have to.
  items.sort((x, y) => {
    const xCb = x.due === "follow_up" && !!x.callBackAt;
    const yCb = y.due === "follow_up" && !!y.callBackAt;
    if (xCb !== yCb) return xCb ? -1 : 1;
    if (x.priorityMatch !== y.priorityMatch) return x.priorityMatch ? -1 : 1;
    if (x.priorityMatch && x.priorityBoost !== y.priorityBoost)
      return y.priorityBoost - x.priorityBoost;
    if (x.due !== y.due) return x.due === "follow_up" ? -1 : 1;
    if (x.due === "follow_up") {
      if (!!x.callBackAt !== !!y.callBackAt) return x.callBackAt ? -1 : 1;
      if (x.callBackAt && y.callBackAt)
        return x.callBackAt.getTime() - y.callBackAt.getTime();
      return (x.lastTouchAt?.getTime() ?? 0) - (y.lastTouchAt?.getTime() ?? 0);
    }
    // New leads: score plus the supervisor's priority boost, then newest.
    const rank = (i: QueueItem) => (i.aiScore ?? -1) + i.priorityBoost;
    return rank(y) - rank(x) || y.createdAt.getTime() - x.createdAt.getTime();
  });

  waiting.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());

  const shown = opts.bucket
    ? items.filter((i) =>
        opts.bucket === "priority" ? i.priorityMatch : i.due === opts.bucket,
      )
    : items;

  return {
    items: shown.slice(0, QUEUE_CAP),
    total: items.length,
    newCount: items.filter((i) => i.due === "new").length,
    followUpCount: items.filter((i) => i.due === "follow_up").length,
    priorityCount: items.filter((i) => i.priorityMatch).length,
    coolingDown,
    waiting,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Funnel report — closes the spreadsheet's reporting gap: every lead counts
// from the moment it enters (not only once it completes Contractor
// Compliance), so each stage shows how many leads EVER REACHED it, whether
// they are still there, moved on, or were later lost.
// ─────────────────────────────────────────────────────────────────────────

export interface FunnelStep {
  id: string;
  name: string;
  color: string | null;
  kind: string;
  /** Leads that ever reached this stage (still here, past it, or lost after). */
  count: number;
  /** Share of all leads in the period. */
  pctOfTotal: number;
  /** Conversion from the previous step (null on the first). */
  pctOfPrev: number | null;
}

/**
 * The milestones Felipe reads the funnel by (ops meeting 2026-09-18):
 * received → worked → contacted → … → won. "Worked" is any lead the team
 * acted on, whatever the outcome — including the ones typified as lost —
 * so the board's residual counts never hide the effort.
 */
export interface FunnelMilestones {
  received: number;
  /** Reached the first stage after entry, was touched, or was typified lost. */
  worked: number;
  /** Reached the contact stage, answered a touch, or was lost as "Contacted - …". */
  contacted: number;
  /** Still at the entry stage with nothing logged. */
  notWorked: number;
  won: number;
  /** contacted / worked, the team's contact-effectiveness rate. */
  contactRate: number | null;
}

export interface FunnelReport {
  total: number;
  steps: FunnelStep[];
  milestones: FunnelMilestones;
  lost: {
    count: number;
    pctOfTotal: number;
    /** Top RCA reasons (Lvl 1 › Lvl 3), most frequent first. */
    reasons: { l1: string; l3: string; count: number }[];
    /** Lost leads without an RCA reason recorded yet. */
    unclassified: number;
  };
}

/** Distinct state (region) / city pairs targeted by the workspace's ad sets. */
export async function getWorkspaceGeoOptions(
  workspaceId: string,
): Promise<{ region: string | null; city: string | null }[]> {
  const [fromAdsets, fromManual, fromLeads] = await Promise.all([
    db()
      .selectDistinct({
        region: schema.adsets.cityRegion,
        city: schema.adsets.cityName,
      })
      .from(schema.adsets)
      .where(eq(schema.adsets.workspaceId, workspaceId)),
    // Manual leads carry their targeted area in formData, not an ad set.
    db()
      .selectDistinct({
        city: sql<string>`${schema.leads.formData} ->> 'advertisement_area'`,
      })
      .from(schema.leads)
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          sql`${schema.leads.formData} ->> 'advertisement_area' is not null`,
        ),
      ),
    // The lead's own reported city — what the team actually manages by.
    // Title-cased so hand-typed variants ("LAS VEGAS", "las vegas") collapse.
    // Paired with the lead's own state so the state picker offers every
    // state leads actually live in, not only the ones ad sets target.
    db()
      .selectDistinct({
        region: schema.leads.geoRegion,
        city: sql<string>`initcap(btrim(${schema.leads.geoCity}))`,
      })
      .from(schema.leads)
      .where(
        and(
          eq(schema.leads.workspaceId, workspaceId),
          sql`nullif(btrim(${schema.leads.geoCity}), '') is not null`,
        ),
      ),
  ]);
  // Dedupe (state, city) case-insensitively; ad-set entries first.
  const seen = new Set(
    fromAdsets.map((r) => `${r.region ?? ""}|${r.city?.trim().toLowerCase()}`),
  );
  const extras: { region: string | null; city: string | null }[] = [];
  for (const r of [
    ...fromManual.map((m) => ({ region: null as string | null, city: m.city })),
    ...fromLeads,
  ]) {
    const city = r.city?.trim();
    if (!city) continue;
    const key = `${r.region ?? ""}|${city.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    extras.push({ region: r.region ?? null, city });
  }
  return [
    ...fromAdsets,
    ...extras.sort(
      (a, b) =>
        (a.region ?? "").localeCompare(b.region ?? "") ||
        (a.city ?? "").localeCompare(b.city ?? ""),
    ),
  ];
}

export async function getFunnelReport(
  workspaceId: string,
  opts: {
    start?: Date | null;
    end?: Date | null;
    /** Restrict to leads whose ad set targets one of these states/cities. */
    regions?: string[] | null;
    cities?: string[] | null;
  } = {},
): Promise<FunnelReport> {
  const stages = await db()
    .select({
      id: schema.stages.id,
      name: schema.stages.name,
      color: schema.stages.color,
      kind: schema.stages.kind,
      noAnswerAfter: schema.stages.noAnswerAfter,
      position: schema.stages.position,
    })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, workspaceId))
    .orderBy(asc(schema.stages.position));
  // The funnel path: open stages in order, then the won stage. The no-answer
  // stage is a side exit, not a step: its leads count as worked, no further.
  const path = [
    ...stages.filter((s) => s.kind === "open" && s.noAnswerAfter == null),
    ...stages.filter((s) => s.kind === "won").slice(0, 1),
  ];
  const positionById = new Map(stages.map((s) => [s.id, s.position]));

  const leadFilters = [eq(schema.leads.workspaceId, workspaceId)];
  if (opts.start) leadFilters.push(gte(schema.leads.createdAt, opts.start));
  if (opts.end) leadFilters.push(lte(schema.leads.createdAt, opts.end));
  // Location slice — via the lead's ad set targeting (state/city).
  if (opts.regions?.length)
    leadFilters.push(regionFilterSql(opts.regions));
  if (opts.cities?.length)
    leadFilters.push(cityFilterSql(opts.cities));

  const [leadRows, moveRows, touchRows] = await Promise.all([
    db()
      .select({
        id: schema.leads.id,
        stageId: schema.leads.stageId,
        disqualL1: schema.leads.disqualL1,
        disqualL3: schema.leads.disqualL3,
      })
      .from(schema.leads)
      .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
      .where(and(...leadFilters)),
    // Stage history: a lost lead still counts in every stage it passed
    // through, which the current stageId alone can't tell us.
    db()
      .select({
        leadId: schema.leadEvents.leadId,
        payload: schema.leadEvents.payload,
      })
      .from(schema.leadEvents)
      .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
      .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
      .where(
        and(...leadFilters, eq(schema.leadEvents.type, "status_change")),
      ),
    // Logged touches: a call or message is work even when the stage never
    // moved (the agent typified straight to lost, or the move predates the
    // event log), and an answered one is contact.
    db()
      .select({
        leadId: schema.leadEvents.leadId,
        payload: schema.leadEvents.payload,
      })
      .from(schema.leadEvents)
      .innerJoin(schema.leads, eq(schema.leadEvents.leadId, schema.leads.id))
      .leftJoin(schema.adsets, eq(schema.leads.adsetId, schema.adsets.id))
      .where(
        and(
          ...leadFilters,
          inArray(schema.leadEvents.type, ["call", "sms", "email", "whatsapp"]),
        ),
      ),
  ]);

  // Furthest position each lead ever reached (current stage + history).
  // Sitting in (or moving into) a lost stage isn't funnel progress — a lost
  // stage's position sits past the open ones and would otherwise count the
  // lead as having reached everything before it.
  const lostIds = new Set(
    stages.filter((s) => s.kind === "lost").map((s) => s.id),
  );
  const noAnswerIds = new Set(
    stages.filter((s) => s.noAnswerAfter != null).map((s) => s.id),
  );
  const maxPos = new Map<string, number>();
  const bump = (leadId: string, stageId: unknown) => {
    if (typeof stageId !== "string" || lostIds.has(stageId)) return;
    const pos = noAnswerIds.has(stageId)
      ? path[1]?.position
      : positionById.get(stageId);
    if (pos == null) return;
    const prev = maxPos.get(leadId);
    if (prev == null || pos > prev) maxPos.set(leadId, pos);
  };
  for (const l of leadRows) bump(l.id, l.stageId);
  for (const m of moveRows) {
    const p = (m.payload ?? {}) as Record<string, unknown>;
    bump(m.leadId, p.fromStageId);
    bump(m.leadId, p.toStageId);
  }

  // Credit work the stage history can't show. A lead typified as lost was
  // worked by definition (1,165 of AlexYah's 1,587 lost leads never passed
  // through "Attempted" in the log — they went straight to lost); so was any
  // lead with a logged touch. An answered touch, or a loss recorded as
  // "Contacted - …", means the conversation happened.
  const workedStage = path[1];
  const contactStage =
    path.slice(1).find((st) => /contact/i.test(st.name) && st !== workedStage) ??
    path[2];
  const CONNECTED = new Set(["answered", "replied", "not_interested"]);
  const touched = new Set<string>();
  const connected = new Set<string>();
  for (const t of touchRows) {
    touched.add(t.leadId);
    const outcome = ((t.payload ?? {}) as Record<string, unknown>).outcome;
    if (typeof outcome === "string" && CONNECTED.has(outcome)) connected.add(t.leadId);
  }
  const creditAtLeast = (leadId: string, stage: { position: number } | undefined) => {
    if (!stage) return;
    if ((maxPos.get(leadId) ?? -1) < stage.position) maxPos.set(leadId, stage.position);
  };
  for (const l of leadRows) {
    const lost = l.disqualL1 != null || (l.stageId != null && lostIds.has(l.stageId));
    if (lost || touched.has(l.id)) creditAtLeast(l.id, workedStage);
    if (connected.has(l.id) || (lost && /^contacted\b/i.test(l.disqualL3 ?? "")))
      creditAtLeast(l.id, contactStage);
  }

  const total = leadRows.length;
  const steps: FunnelStep[] = path.map((stage, i) => {
    // Every lead reached the funnel's entry stage by definition.
    const count =
      i === 0
        ? total
        : leadRows.filter((l) => (maxPos.get(l.id) ?? -1) >= stage.position)
            .length;
    return {
      id: stage.id,
      name: stage.name,
      color: stage.color,
      kind: stage.kind,
      count,
      pctOfTotal: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
      pctOfPrev: null,
    };
  });
  for (let i = 1; i < steps.length; i++) {
    steps[i].pctOfPrev =
      steps[i - 1].count > 0
        ? Math.round((steps[i].count / steps[i - 1].count) * 1000) / 10
        : null;
  }

  // Lost breakdown by RCA — the "why" behind the funnel's leaks.
  const lostLeads = leadRows.filter(
    (l) => l.disqualL1 != null || (l.stageId != null && lostIds.has(l.stageId)),
  );
  const reasonCounts = new Map<string, { l1: string; l3: string; count: number }>();
  let unclassified = 0;
  for (const l of lostLeads) {
    if (!l.disqualL1) {
      unclassified++;
      continue;
    }
    const key = `${l.disqualL1}›${l.disqualL3 ?? ""}`;
    const entry = reasonCounts.get(key) ?? {
      l1: l.disqualL1,
      l3: l.disqualL3 ?? "—",
      count: 0,
    };
    entry.count++;
    reasonCounts.set(key, entry);
  }

  const reached = (stage: { position: number } | undefined) =>
    stage
      ? leadRows.filter((l) => (maxPos.get(l.id) ?? -1) >= stage.position).length
      : 0;
  const worked = reached(workedStage);
  const contacted = reached(contactStage);
  const wonStage = path.find((st) => st.kind === "won");
  const milestones: FunnelMilestones = {
    received: total,
    worked,
    contacted,
    notWorked: total - worked,
    won: reached(wonStage),
    contactRate: worked > 0 ? Math.round((contacted / worked) * 1000) / 10 : null,
  };

  return {
    total,
    steps,
    milestones,
    lost: {
      count: lostLeads.length,
      pctOfTotal:
        total > 0 ? Math.round((lostLeads.length / total) * 1000) / 10 : 0,
      reasons: [...reasonCounts.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 8),
      unclassified,
    },
  };
}

