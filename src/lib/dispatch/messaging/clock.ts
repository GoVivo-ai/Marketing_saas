/**
 * Wall-clock time in any IANA zone, without a date library. Trips carry a
 * local date ("2026-12-11") and a local time ("03:05PM") in the driver's
 * zone; everything else compares instants.
 */

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsFormat(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday */
  weekday: number;
  /** yyyy-MM-dd */
  ymd: string;
  /** Minutes since local midnight. */
  minutes: number;
}

export function zonedParts(d: Date, tz: string): ZonedParts {
  const raw = Object.fromEntries(partsFormat(tz).formatToParts(d).map((p) => [p.type, p.value]));
  const n = (k: string) => Number(raw[k]);
  const year = n("year");
  const month = n("month");
  const day = n("day");
  const hour = n("hour") % 24;
  const minute = n("minute");
  return {
    year,
    month,
    day,
    hour,
    minute,
    second: n("second"),
    weekday: WEEKDAYS.indexOf(raw.weekday),
    ymd: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    minutes: hour * 60 + minute,
  };
}

function offsetMs(d: Date, tz: string): number {
  const p = zonedParts(d, tz);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(d.getTime() / 1000) * 1000;
}

/** The instant a local date and time happen in `tz` (DST-correct). */
export function zonedInstant(ymd: string, minutesOfDay: number, tz: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutesOfDay / 60), minutesOfDay % 60);
  const first = guess - offsetMs(new Date(guess), tz);
  return new Date(guess - offsetMs(new Date(first), tz));
}

/** "03:05PM", "3:05 pm", "15:05" → minutes since midnight, or null. */
export function parseClock(raw: string | null | undefined): number | null {
  const m = String(raw ?? "")
    .trim()
    .match(/^(\d{1,2}):(\d{2})\s*([ap])?\.?\s*m?\.?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3]?.toLowerCase();
  if (min > 59 || h > 23) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "a" && h === 12) h = 0;
    if (ap === "p" && h !== 12) h += 12;
  }
  return h * 60 + min;
}

/** "HH:MM" → minutes since midnight (settings use 24 h). */
export function hhmm(raw: string, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 7:05 AM */
export function formatClock(minutesOfDay: number): string {
  const h = Math.floor(minutesOfDay / 60);
  const m = minutesOfDay % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** ISO week key, e.g. "2026-W50", and the week number for rotation. */
export function isoWeek(ymd: string): { key: string; week: number } {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dow = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return { key: `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`, week };
}
