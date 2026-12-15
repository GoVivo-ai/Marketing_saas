/**
 * Points for a run's map. Schools (named stops) are placed exactly; a home is
 * only ever an approximate area — the centre of its ZIP code, or of its city
 * for runs read before the connector sent ZIPs. No street address is
 * requested from the portal, stored, or sent to the geocoder.
 */
import { geocodeCityCached, geocodePlaceCached, geocodeZipCached } from "@/lib/integrations/geocode";
import type { PortalRunStop } from "@/lib/db/schema";

export interface RunMapPoint {
  order: number;
  time: string | null;
  kind: string;
  /** School name; null for a home. */
  name: string | null;
  lat: number;
  lng: number;
  /** True for homes and for schools the geocoder couldn't place by name. */
  approximate: boolean;
  /** What the approximate area is: "ZIP 33012" or "Hialeah". */
  area: string | null;
}

const ABBREV: [RegExp, string][] = [
  [/\bES\b/g, "Elementary School"],
  [/\bMS\b/g, "Middle School"],
  [/\bHS\b/g, "High School"],
  [/\bCTR\b/g, "Center"],
  [/\bACAD\b/g, "Academy"],
  [/\bELEM\b/g, "Elementary"],
];

/**
 * Portal stop names read "PARA PARAMOUNT HS" or "VENT SHERIDAN WAY ES ALT":
 * a district code, the school, an abbreviation, and notes. Turn that into
 * what a map search understands ("Paramount High School").
 */
export function schoolSearchName(raw: string): string {
  let s = raw.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const words = s.split(" ");
  // A leading district code: 2–5 capitals followed by the actual name.
  if (words.length > 1 && /^[A-Z]{2,5}$/.test(words[0])) s = words.slice(1).join(" ");
  s = s.replace(/\b(ALT|AM|PM|BLUE DAY|GOLD DAY)\b/g, " ");
  for (const [re, full] of ABBREV) s = s.replace(re, full);
  return s
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

/** Most new places geocoded in one call (Nominatim allows ~1/s); the rest come on the next open. */
const MAX_LOOKUPS = 12;

function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}

async function area(stop: PortalRunStop) {
  if (stop.zip) {
    const z = await geocodeZipCached(stop.zip, "USA");
    if (z) return { lat: z.lat, lng: z.lng, area: `ZIP ${stop.zip}` };
  }
  if (stop.city) {
    const c = await geocodeCityCached(stop.city, stop.state, "USA");
    if (c) return { lat: c.lat, lng: c.lng, area: stop.city };
  }
  return null;
}

export async function runMapPoints(stops: PortalRunStop[]): Promise<{ points: RunMapPoint[]; missing: number }> {
  const points: RunMapPoint[] = [];
  let missing = 0;
  let budget = MAX_LOOKUPS;
  // The same school or ZIP often appears twice in a run: resolve each once.
  const memo = new Map<string, Promise<{ lat: number; lng: number; area: string | null; exact: boolean } | null>>();
  for (const s of [...stops].sort((a, b) => a.order - b.order)) {
    const key = s.name ? `p|${s.name}|${s.city}|${s.state}|${s.zip}` : `a|${s.zip}|${s.city}|${s.state}`;
    if (!memo.has(key)) {
      if (budget <= 0) {
        missing++;
        continue;
      }
      budget--;
      memo.set(
        key,
        (async () => {
          if (s.name) {
            const p = await geocodePlaceCached({ name: schoolSearchName(s.name), city: s.city, state: s.state, zip: s.zip });
            // A same-named school in another town is worse than an approximate area.
            const near = p ? await area(s) : null;
            if (p && (!near || km(p, near) <= 40)) return { ...p, area: null, exact: true };
          }
          const a = await area(s);
          return a ? { ...a, exact: false } : null;
        })(),
      );
    }
    const hit = await memo.get(key)!;
    if (!hit) {
      missing++;
      continue;
    }
    points.push({
      order: s.order,
      time: s.time,
      kind: s.kind,
      name: s.name,
      lat: hit.lat,
      lng: hit.lng,
      approximate: !hit.exact,
      area: hit.exact ? null : hit.area,
    });
  }
  return { points, missing };
}
