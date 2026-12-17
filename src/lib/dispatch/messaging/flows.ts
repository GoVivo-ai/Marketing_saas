/**
 * Custom automations ("flows") built in Dispatch → Automations → Custom flows.
 *
 * A flow is one trigger, a few conditions about the driver and the moment,
 * and a short list of actions. Flows run inside the same messaging engine as
 * the built-in automations: every action becomes a dispatch_messages row with
 * a dedup key, so a flow fires once per event however often the engine ticks;
 * STOP opt-outs, the off/shadow/live switch and the outbox apply the same way.
 *
 * This file is pure (no database): it reads stored JSON safely and decides
 * which flows fire for an event, a trip or the clock. The engine turns those
 * decisions into messages; the builder's preview uses the same functions.
 */
import type { Bilingual, FeatureMode } from "./config";
import { formatClock, parseClock, zonedInstant, zonedParts } from "./clock";
import { firstName, normalizeText } from "./text";
import { statusKey } from "@/lib/dispatch/trips";

// ─── Shape ──────────────────────────────────────────────────────────────

export const TRIGGER_TYPES = ["text_received", "missed_call", "before_pickup", "after_dropoff", "trip_status", "schedule"] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export type FlowTrigger =
  | { type: "text_received"; match: "any" | "keywords"; keywords: string[]; replaceAutoReply: boolean }
  | { type: "missed_call" }
  | { type: "before_pickup"; minutes: number; statuses: string[] }
  | { type: "after_dropoff"; minutes: number; onlyOpen: boolean }
  | { type: "trip_status"; statuses: string[] }
  | { type: "schedule"; weekdays: number[]; time: string };

export const ACTION_TYPES = ["text_driver", "notify_team", "text_phones", "add_note"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export type FlowAction =
  | { type: "text_driver"; message: Bilingual; delayMinutes: number }
  | { type: "notify_team"; message: string }
  | { type: "text_phones"; phones: string[]; message: string }
  | { type: "add_note"; message: string };

export interface FlowConditions {
  /** Roster statuses the driver must have; empty = any but inactive. */
  driverStatuses: string[];
  /** en | es; empty = any. */
  languages: string[];
  /** Areas (case-insensitive); empty = any. */
  areas: string[];
  /** Only drivers already on the portal (with an MDD). */
  requireMdd: boolean;
  /** 0 = Sunday; empty = every day. */
  weekdays: number[];
  /** "HH:MM" local; both empty = any time. */
  from: string;
  to: string;
  /** Skip while the team's quiet hours are on (Automations → settings). */
  respectQuietHours: boolean;
}

export interface FlowDefinition {
  trigger: FlowTrigger;
  conditions: FlowConditions;
  actions: FlowAction[];
  /** The same driver isn't hit by this flow twice within this many minutes. */
  cooldownMinutes: number;
}

export interface Flow extends FlowDefinition {
  id: string;
  name: string;
  mode: FeatureMode;
}

export const TRIGGER_INFO: Record<TriggerType, { label: string; hint: string }> = {
  text_received: { label: "A driver texts the line", hint: "Any text, or one with certain words." },
  missed_call: { label: "The line misses a driver's call", hint: "Right after the call is missed." },
  before_pickup: { label: "Before a pickup", hint: "Minutes before the first pickup of a run." },
  after_dropoff: { label: "After a drop-off", hint: "Minutes after a run's last drop-off." },
  trip_status: { label: "A run changes status", hint: "When the portal shows a run as declined, at risk…" },
  schedule: { label: "On a schedule", hint: "Certain days at a set time, to every driver who fits." },
};

export const ACTION_INFO: Record<ActionType, { label: string; hint: string }> = {
  text_driver: { label: "Text the driver", hint: "In their language; English and Spanish when unknown or when there's no Portuguese text." },
  notify_team: { label: "Post to the team chat", hint: "The dispatch chat set in Automations." },
  text_phones: { label: "Text other phones", hint: "Supervisors, an on-call phone…" },
  add_note: { label: "Add a note to the driver", hint: "Shows on their profile timeline." },
};

/** Run statuses a flow can watch, as the portal spells them. */
export const RUN_STATUSES = ["Scheduled", "At Risk", "Accepted", "Declined", "Completed", "No Show", "Canceled", "Removed"];

export const FLOW_VARIABLES = ["first_name", "driver", "company", "run", "pickup_time", "end_time", "status", "text", "phone"];

/** A text from one flow per driver per day stops here, whatever the flows say. */
export const DAILY_TEXTS_PER_DRIVER = 4;
/** Before/after windows: a pickup this close to the target minute still fires. */
export const TRIP_WINDOW_MINUTES = 5;
/** A status change older than this when the engine sees it doesn't fire. */
export const STATUS_FRESH_MINUTES = 30;
/** A schedule fires in the half hour after its time. */
export const SCHEDULE_WINDOW_MINUTES = 30;

// ─── Reading stored JSON (never trusts it) ──────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 1000) => (typeof v === "string" ? v.slice(0, max) : "");
const strs = (v: unknown, max = 50) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim().slice(0, 120)).slice(0, max) : [];
const int = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
const days = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
const clock = (v: unknown) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : "");
const bilingual = (v: unknown): Bilingual => (isObj(v) ? { en: str(v.en), es: str(v.es), pt: str(v.pt) } : { en: "", es: "", pt: "" });

export function readTrigger(v: unknown): FlowTrigger {
  const t = isObj(v) ? v : {};
  switch (t.type) {
    case "text_received":
      return {
        type: "text_received",
        match: t.match === "keywords" ? "keywords" : "any",
        keywords: strs(t.keywords, 30),
        replaceAutoReply: t.replaceAutoReply !== false,
      };
    case "missed_call":
      return { type: "missed_call" };
    case "before_pickup":
      return { type: "before_pickup", minutes: int(t.minutes, 5, 600, 60), statuses: strs(t.statuses, 10) };
    case "after_dropoff":
      return { type: "after_dropoff", minutes: int(t.minutes, 0, 600, 30), onlyOpen: t.onlyOpen !== false };
    case "trip_status":
      return { type: "trip_status", statuses: strs(t.statuses, 10).length ? strs(t.statuses, 10) : ["Declined"] };
    case "schedule":
      return { type: "schedule", weekdays: days(t.weekdays), time: clock(t.time) || "09:00" };
    default:
      return { type: "text_received", match: "any", keywords: [], replaceAutoReply: true };
  }
}

export function readAction(v: unknown): FlowAction | null {
  const a = isObj(v) ? v : {};
  switch (a.type) {
    case "text_driver":
      return { type: "text_driver", message: bilingual(a.message), delayMinutes: int(a.delayMinutes, 0, 240, 0) };
    case "notify_team":
      return { type: "notify_team", message: str(a.message) };
    case "text_phones":
      return { type: "text_phones", phones: strs(a.phones, 10), message: str(a.message) };
    case "add_note":
      return { type: "add_note", message: str(a.message) };
    default:
      return null;
  }
}

export const DEFAULT_CONDITIONS: FlowConditions = {
  driverStatuses: [],
  languages: [],
  areas: [],
  requireMdd: false,
  weekdays: [],
  from: "",
  to: "",
  respectQuietHours: false,
};

export function readConditions(v: unknown): FlowConditions {
  const c = isObj(v) ? v : {};
  return {
    driverStatuses: strs(c.driverStatuses, 5).filter((s) => ["active", "onboarding", "inactive"].includes(s)),
    languages: strs(c.languages, 3).filter((s) => s === "en" || s === "es" || s === "pt"),
    areas: strs(c.areas, 30),
    requireMdd: c.requireMdd === true,
    weekdays: days(c.weekdays),
    from: clock(c.from),
    to: clock(c.to),
    respectQuietHours: c.respectQuietHours === true,
  };
}

export function readDefinition(raw: { trigger: unknown; conditions: unknown; actions: unknown; cooldownMinutes?: unknown }): FlowDefinition {
  return {
    trigger: readTrigger(raw.trigger),
    conditions: readConditions(raw.conditions),
    actions: (Array.isArray(raw.actions) ? raw.actions : []).map(readAction).filter((a): a is FlowAction => !!a).slice(0, 8),
    cooldownMinutes: int(raw.cooldownMinutes, 0, 7 * 24 * 60, 60),
  };
}

/** What's missing before a flow can be switched on; empty when it's ready. */
export function flowProblems(f: FlowDefinition): string[] {
  const out: string[] = [];
  const t = f.trigger;
  if (t.type === "text_received" && t.match === "keywords" && t.keywords.length === 0) out.push("Add at least one word to look for.");
  if (t.type === "trip_status" && t.statuses.length === 0) out.push("Pick at least one status.");
  if (t.type === "schedule" && t.weekdays.length === 0) out.push("Pick at least one day.");
  if (f.actions.length === 0) out.push("Add at least one step.");
  f.actions.forEach((a, i) => {
    const n = `Step ${i + 1}`;
    if (a.type === "text_driver" && !a.message.en.trim() && !a.message.es.trim()) out.push(`${n}: write the text.`);
    if ((a.type === "notify_team" || a.type === "add_note" || a.type === "text_phones") && !a.message.trim()) out.push(`${n}: write the message.`);
    if (a.type === "text_phones" && a.phones.length === 0) out.push(`${n}: add a phone number.`);
  });
  return out;
}

// ─── Deciding what fires ────────────────────────────────────────────────

export interface FlowDriver {
  id: string;
  name: string;
  phone: string | null;
  language: string | null;
  state: string | null;
  area: string | null;
  status: string;
  mdd: string | null;
  smsOptOut: boolean;
}

export interface FlowTrip {
  id: string;
  tripDate: string;
  run: string;
  start: string | null;
  end: string | null;
  status: string;
  statusChangedAt: Date;
  driverId: string | null;
  driverName: string | null;
}

export interface FlowEnv {
  now: Date;
  company: string;
  /** The driver's zone (their state's, else the workspace's). */
  zoneFor: (d: FlowDriver | null | undefined) => string;
  /** Workspace zone, for flows without a driver. */
  timezone: string;
  isQuiet: (at: Date) => boolean;
  byId: Map<string, FlowDriver>;
}

/** One flow firing for one event: the engine turns it into messages. */
export interface FlowFire {
  flow: Flow;
  driver: FlowDriver | null;
  /** Unique per flow and event: the base of every message's dedup key. */
  key: string;
  /** When the event happened (a delay counts from here). */
  at: Date;
  vars: Record<string, string>;
  meta: Record<string, unknown>;
}

/** Why a driver/moment doesn't fit the flow's conditions; null when it does. */
export function conditionMiss(c: FlowConditions, driver: FlowDriver | null, at: Date, env: FlowEnv): string | null {
  if (driver) {
    if (c.driverStatuses.length ? !c.driverStatuses.includes(driver.status) : driver.status === "inactive")
      return `Driver is ${driver.status}`;
    if (c.languages.length && !c.languages.includes(driver.language ?? "")) return "Different language";
    if (c.areas.length && !c.areas.some((a) => a.toLowerCase() === (driver.area ?? "").toLowerCase())) return "Different area";
    if (c.requireMdd && !driver.mdd) return "Not on the portal yet";
  }
  const local = zonedParts(at, env.zoneFor(driver));
  if (c.weekdays.length && !c.weekdays.includes(local.weekday)) return "Not one of the flow's days";
  if (c.from || c.to) {
    const from = c.from ? parseClock(c.from)! : 0;
    const to = c.to ? parseClock(c.to)! : 24 * 60;
    const inside = from <= to ? local.minutes >= from && local.minutes < to : local.minutes >= from || local.minutes < to;
    if (!inside) return "Outside the flow's hours";
  }
  if (c.respectQuietHours && env.isQuiet(at)) return "Quiet hours";
  return null;
}

function driverVars(d: FlowDriver | null, env: FlowEnv, fallbackName?: string | null) {
  return {
    first_name: firstName(d?.name ?? fallbackName),
    driver: d?.name ?? fallbackName ?? "",
    company: env.company,
    phone: d?.phone ?? "",
  };
}

/** Whole words or phrases, ignoring case, accents and punctuation ("help!" has "help"; "helpful" doesn't). */
export function keywordHit(text: string, keywords: string[]): boolean {
  const words = (v: string) => normalizeText(v).replace(/[^a-z0-9]+/g, " ").trim();
  const t = ` ${words(text)} `;
  return keywords.some((k) => {
    const n = words(k);
    return n !== "" && t.includes(` ${n} `);
  });
}

/** Flows fired by a text or a missed call reaching the line. */
export function firesForEvent(
  flows: Flow[],
  ev: { kind: "text"; id: string; at: Date; driver: FlowDriver | null; text: string; phone: string } | { kind: "call"; id: string; at: Date; driver: FlowDriver | null; phone: string },
  env: FlowEnv,
): FlowFire[] {
  const out: FlowFire[] = [];
  for (const f of flows) {
    const t = f.trigger;
    if (ev.kind === "text" && t.type === "text_received") {
      if (t.match === "keywords" && !keywordHit(ev.text, t.keywords)) continue;
    } else if (!(ev.kind === "call" && t.type === "missed_call")) continue;
    // Only drivers on the roster: the line's owner also gets texts that have nothing to do with dispatch.
    if (!ev.driver) continue;
    if (conditionMiss(f.conditions, ev.driver, ev.at, env)) continue;
    out.push({
      flow: f,
      driver: ev.driver,
      key: `flow:${f.id}:${ev.kind === "text" ? "t" : "c"}:${ev.id}`,
      at: ev.at,
      vars: { ...driverVars(ev.driver, env), text: ev.kind === "text" ? ev.text.slice(0, 300) : "", phone: ev.phone, run: "", pickup_time: "", end_time: "", status: "" },
      meta: { event: ev.kind === "text" ? "text" : "missed_call" },
    });
  }
  return out;
}

/**
 * Flows fired by today's runs. `preview` ignores the "is it time yet" checks
 * and reports, for each run that will fire today, when it will.
 */
export function firesForTrips(flows: Flow[], trips: FlowTrip[], env: FlowEnv, preview = false): FlowFire[] {
  const out: FlowFire[] = [];
  const now = env.now.getTime();
  for (const f of flows) {
    const t = f.trigger;
    if (t.type !== "before_pickup" && t.type !== "after_dropoff" && t.type !== "trip_status") continue;
    const seen = new Set<string>();
    for (const trip of trips) {
      const driver = trip.driverId ? (env.byId.get(trip.driverId) ?? null) : null;
      const zone = env.zoneFor(driver);
      let at: Date;
      let key: string;
      if (t.type === "trip_status") {
        const wanted = new Set(t.statuses.map(statusKey));
        if (!wanted.has(statusKey(trip.status))) continue;
        at = trip.statusChangedAt;
        if (!preview && now - at.getTime() > STATUS_FRESH_MINUTES * 60_000) continue;
        key = `flow:${f.id}:ts:${trip.tripDate}:${trip.id}:${statusKey(trip.status)}`;
      } else {
        if (!driver) continue;
        const clockAt = parseClock(t.type === "before_pickup" ? trip.start : trip.end);
        if (clockAt === null) continue;
        if (t.type === "before_pickup" && t.statuses.length && !t.statuses.map(statusKey).includes(statusKey(trip.status))) continue;
        if (t.type === "after_dropoff" && t.onlyOpen && ["completed", "noshow", "canceled", "cancelled", "removed", "declined"].includes(statusKey(trip.status))) continue;
        const base = zonedInstant(trip.tripDate, clockAt, zone).getTime();
        at = new Date(t.type === "before_pickup" ? base - t.minutes * 60_000 : base + t.minutes * 60_000);
        if (!preview && Math.abs(now - at.getTime()) > TRIP_WINDOW_MINUTES * 60_000) continue;
        // One per driver and time, even with two runs at that time.
        key = `flow:${f.id}:${t.type === "before_pickup" ? "bp" : "ad"}:${trip.tripDate}:${trip.driverId}:${clockAt}`;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      if (conditionMiss(f.conditions, driver, preview ? at : env.now, env)) continue;
      const startMin = parseClock(trip.start);
      const endMin = parseClock(trip.end);
      out.push({
        flow: f,
        driver,
        key,
        at,
        vars: {
          ...driverVars(driver, env, trip.driverName),
          run: trip.run,
          pickup_time: startMin === null ? (trip.start ?? "") : formatClock(startMin),
          end_time: endMin === null ? (trip.end ?? "") : formatClock(endMin),
          status: trip.status,
          text: "",
        },
        meta: { event: t.type, run: trip.run, start: trip.start, status: trip.status, tripId: trip.id },
      });
    }
  }
  return out;
}

/** Flows on a schedule: every driver who fits, once a day, in the half hour after the set time. */
export function firesForSchedule(flows: Flow[], drivers: FlowDriver[], env: FlowEnv, preview = false): FlowFire[] {
  const out: FlowFire[] = [];
  for (const f of flows) {
    const t = f.trigger;
    if (t.type !== "schedule") continue;
    const target = parseClock(t.time) ?? 9 * 60;
    for (const d of drivers) {
      if (!d.phone) continue;
      const local = zonedParts(env.now, env.zoneFor(d));
      if (!t.weekdays.includes(local.weekday) && !preview) continue;
      const at = zonedInstant(local.ymd, target, env.zoneFor(d));
      const late = env.now.getTime() - at.getTime();
      if (!preview && (late < 0 || late > SCHEDULE_WINDOW_MINUTES * 60_000)) continue;
      if (conditionMiss({ ...f.conditions, weekdays: preview ? [] : f.conditions.weekdays }, d, preview ? at : env.now, env)) continue;
      out.push({
        flow: f,
        driver: d,
        key: `flow:${f.id}:s:${local.ymd}:${d.id}`,
        at,
        vars: { ...driverVars(d, env), run: "", pickup_time: "", end_time: "", status: "", text: "" },
        meta: { event: "schedule" },
      });
    }
  }
  return out;
}
