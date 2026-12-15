/**
 * Geocodes a targeted city to lat/lng via OpenStreetMap Nominatim — no API key
 * required. Used by the sync to place each ad set's audience location on the
 * map. Nominatim's usage policy caps us at ~1 request/second and requires a
 * descriptive User-Agent, so calls are serialized through a small throttle.
 */

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "vivo-marketing-os/1.0 (geo targeting map)";
const MIN_INTERVAL_MS = 1100;

let lastCall = 0;
// Callers queue on one chain, so connections syncing in parallel still hit
// Nominatim one at a time instead of reading the same lastCall and firing together.
let queue: Promise<void> = Promise.resolve();

function throttle(): Promise<void> {
  const turn = queue.then(async () => {
    const wait = lastCall + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
  });
  queue = turn;
  return turn;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeoCity extends LatLng {
  /** State/region Nominatim placed the city in ("California"), if known. */
  region: string | null;
}

interface NominatimHit {
  lat: string;
  lon: string;
  /** "city" | "town" | "county" | "state" | … — what the place actually is. */
  addresstype?: string;
  type?: string;
  address?: Record<string, string>;
}

/** Nominatim result kinds that are a populated place rather than a region. */
const PLACE_TYPES = new Set([
  "city",
  "town",
  "village",
  "hamlet",
  "municipality",
  "suburb",
  "borough",
  "locality",
  "neighbourhood",
  "census-designated place",
]);

/**
 * Nominatim ranks by importance, so "San Bernardino, California" answers with
 * San Bernardino COUNTY (a pin in the Mojave, 85 mi from the city) before the
 * city itself. Ad sets target cities, so prefer the first populated place —
 * unless the name itself asks for a county ("Douglas County").
 */
export function pickPlace<T extends NominatimHit>(hits: T[], city: string): T | undefined {
  if (!hits.length) return undefined;
  if (/\bcounty\b/i.test(city)) return hits[0];
  return (
    hits.find((h) => PLACE_TYPES.has((h.addresstype ?? h.type ?? "").toLowerCase())) ?? hits[0]
  );
}

/**
 * Resolve a city to coordinates. Returns null when nothing is found so callers
 * can persist the ad set without a map pin rather than failing the sync.
 */
export async function geocodeCity(
  city: string,
  region?: string | null,
  country?: string | null,
): Promise<GeoCity | null> {
  const q = [city, region, country].filter(Boolean).join(", ");
  if (!q) return null;
  await throttle();
  try {
    const url = `${NOMINATIM}?q=${encodeURIComponent(q)}&format=json&addressdetails=1&limit=5`;
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) return null;
    const data = (await res.json()) as NominatimHit[];
    const hit = pickPlace(data, city);
    if (!hit) return null;
    return {
      lat: Number(hit.lat),
      lng: Number(hit.lon),
      region: hit.address?.state ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Cached geocode: reads/writes the `geocache` table so each distinct place is
 * resolved against Nominatim only once. Lazy `db` import keeps this module
 * usable without a DB when callers only need the raw {@link geocodeCity}.
 */
export async function geocodeCityCached(
  city: string,
  region?: string | null,
  country?: string | null,
  opts: {
    /**
     * Entries cached before the state was recorded come back with region
     * null; pass true to re-resolve those once (a Nominatim call) so the
     * lead's state can be derived. Off by default so the sync stays fast.
     */
    wantRegion?: boolean;
  } = {},
): Promise<GeoCity | null> {
  const q = [city, region, country].filter(Boolean).join(", ").toLowerCase().trim();
  if (!q) return null;

  const { db, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");

  const [cached] = await db()
    .select({
      lat: schema.geocache.lat,
      lng: schema.geocache.lng,
      region: schema.geocache.region,
      name: schema.geocache.name,
    })
    .from(schema.geocache)
    .where(eq(schema.geocache.query, q))
    .limit(1);
  if (cached) {
    // "-" marks a lookup that answered without a state, so we don't retry it.
    const settled = cached.region != null;
    if (settled || !opts.wantRegion)
      return {
        lat: Number(cached.lat),
        lng: Number(cached.lng),
        region: cached.region === "-" ? null : cached.region,
      };
    const fresh = await geocodeCity(city, region, country);
    await db()
      .update(schema.geocache)
      .set({ region: fresh?.region ?? "-" })
      .where(eq(schema.geocache.query, q));
    return {
      lat: Number(cached.lat),
      lng: Number(cached.lng),
      region: fresh?.region ?? null,
    };
  }

  const geo = await geocodeCity(city, region, country);
  if (!geo) return null;

  await db()
    .insert(schema.geocache)
    .values({
      query: q,
      lat: geo.lat.toFixed(6),
      lng: geo.lng.toFixed(6),
      region: geo.region ?? "-",
    })
    .onConflictDoNothing();
  return geo;
}

export interface GeoPlace extends GeoCity {
  /** The city/town the place resolves to, when Nominatim knows it. */
  city: string | null;
}

/**
 * Resolve a postal/ZIP code to coordinates and its city name. Newer Meta
 * forms ask for a ZIP instead of a city, so this is the fallback that keeps
 * the lead's location (and the radius verdict) working.
 */
export async function geocodeZip(
  zip: string,
  country?: string | null,
): Promise<GeoPlace | null> {
  const q = [zip, country ?? "USA"].filter(Boolean).join(", ");
  await throttle();
  try {
    const url = `${NOMINATIM}?q=${encodeURIComponent(q)}&format=json&addressdetails=1&limit=1`;
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{
      lat: string;
      lon: string;
      address?: Record<string, string>;
    }>;
    const hit = data[0];
    if (!hit) return null;
    const a = hit.address ?? {};
    const city =
      a.city ?? a.town ?? a.village ?? a.suburb ?? a.county ?? null;
    return {
      lat: Number(hit.lat),
      lng: Number(hit.lon),
      city,
      region: a.state ?? null,
    };
  } catch {
    return null;
  }
}

/** Cached ZIP geocode — same geocache table, `zip:`-prefixed query key. */
export async function geocodeZipCached(
  zip: string,
  country?: string | null,
): Promise<GeoPlace | null> {
  const q = `zip:${zip.trim().toLowerCase()},${(country ?? "usa").toLowerCase()}`;

  const { db, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");

  const [cached] = await db()
    .select({
      lat: schema.geocache.lat,
      lng: schema.geocache.lng,
      name: schema.geocache.name,
      region: schema.geocache.region,
    })
    .from(schema.geocache)
    .where(eq(schema.geocache.query, q))
    .limit(1);
  if (cached)
    return {
      lat: Number(cached.lat),
      lng: Number(cached.lng),
      city: cached.name,
      region: cached.region === "-" ? null : cached.region,
    };

  const geo = await geocodeZip(zip, country);
  if (!geo) return null;

  await db()
    .insert(schema.geocache)
    .values({
      query: q,
      lat: geo.lat.toFixed(6),
      lng: geo.lng.toFixed(6),
      name: geo.city,
      region: geo.region ?? "-",
    })
    .onConflictDoNothing();
  return geo;
}

/**
 * A named public place (a school) to coordinates: free-text Nominatim search
 * on "name, city, state zip", cached under a `place:` key. Misses are cached
 * too (`-` region, 0,0) so a name OSM doesn't know isn't asked about again —
 * callers fall back to the ZIP. Never call this with a private address.
 */
export async function geocodePlaceCached(parts: {
  name: string;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): Promise<LatLng | null> {
  const text = [parts.name, parts.city, [parts.state, parts.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const q = `place:${text.toLowerCase().replace(/\s+/g, " ").trim()}`;

  const { db, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const [cached] = await db()
    .select({ lat: schema.geocache.lat, lng: schema.geocache.lng, name: schema.geocache.name })
    .from(schema.geocache)
    .where(eq(schema.geocache.query, q))
    .limit(1);
  if (cached) return cached.name === "-" ? null : { lat: Number(cached.lat), lng: Number(cached.lng) };

  await throttle();
  let hit: { lat: string; lon: string } | undefined;
  try {
    const url = `${NOMINATIM}?q=${encodeURIComponent(text)}&format=json&countrycodes=us&limit=1`;
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) return null; // not cached: a hiccup shouldn't stick
    hit = ((await res.json()) as { lat: string; lon: string }[])[0];
  } catch {
    return null;
  }
  await db()
    .insert(schema.geocache)
    .values({
      query: q,
      lat: hit ? Number(hit.lat).toFixed(6) : "0",
      lng: hit ? Number(hit.lon).toFixed(6) : "0",
      name: hit ? parts.name : "-",
      region: parts.state ?? "-",
    })
    .onConflictDoNothing();
  return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
}
