/** The Dispatch API's contract: served as OpenAPI and rendered on the API tab. */

export interface Endpoint {
  method: "GET";
  path: string;
  summary: string;
  description: string;
  params: { name: string; in: "query" | "path"; required?: boolean; description: string; example?: string }[];
  example: unknown;
}

const WS = { name: "workspace", in: "query" as const, required: true, description: "The client's workspace slug.", example: "acme" };

const driverExample = {
  mdd: "37129",
  portalDriverId: "116512",
  name: "Barbara Fitzpatrick",
  eligible: true,
  eligibleDistricts: ["0626940", "0627060"],
  vehicle: { make: "Nissan", model: "Rogue", color: "White", plate: "8ABC123" },
  photoUrl: null,
  roster: { id: "1f0c…", status: "active", phone: "+15105551234", language: "en", area: "Oakland" },
  updatedAt: "2026-12-11T22:10:00.000Z",
};
const runExample = {
  id: 32973744,
  date: "2026-12-11",
  route: "NCA STAR ACADEMY 02 AM",
  state: "Completed",
  miles: 49.3,
  passengers: 1,
  districts: ["0626940"],
  driver: { portalDriverId: "116512", mdd: "37129", name: "Barbara Fitzpatrick", substitute: false, plate: "8ABC123" },
  stops: [
    { order: 1, time: "06:30", kind: "pickup", place: null, home: true, city: "Hayward", state: "California" },
    { order: 2, time: "08:10", kind: "dropoff", place: "NCA STAR ACADEMY", home: false, city: "Oakland", state: "California" },
  ],
  riders: [{ trip: 68655724, state: "Completed", serviceLevel: "Curb2Curb", monitor: false, requirements: [], equipment: [] }],
  requirements: [],
  equipment: [],
  updatedAt: "2026-12-11T22:10:00.000Z",
};
const routeExample = {
  id: "0be4412e-4d18-4d0c-abfe-8432da22adab",
  name: "NCA STAR ACADEMY 02 AM",
  status: "accepted",
  startDate: "2026-12-03",
  endDate: "2027-06-15",
  days: ["M", "T", "TH", "F"],
  pickup: ["AM"],
  districts: ["0626940"],
  driver: { portalDriverId: "116512", mdd: "37129", name: "Barbara Fitzpatrick" },
  substitutes: [{ portalDriverId: null, name: "Jane Doe" }],
  schedules: [
    {
      days: "M,T,TH",
      tripType: null,
      miles: 49.3,
      estimatedPay: 98.6,
      stops: 2,
      firstPickup: { time: "06:30", name: null, city: "Hayward" },
      lastDropoff: { time: "08:10", name: "NCA STAR ACADEMY", city: "Oakland" },
    },
  ],
  estimatedWeeklyPay: 295.8,
  requirements: [],
  equipment: [],
  offeredAt: null,
  updatedAt: "2026-12-11T22:10:00.000Z",
};

export const ENDPOINTS: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/dispatch/drivers",
    summary: "List drivers",
    description: "Every driver the portal lists for the provider, with eligibility, districts, vehicle and plate, linked to the roster by MDD.",
    params: [
      WS,
      { name: "eligible", in: "query", description: "true or false.", example: "true" },
      { name: "q", in: "query", description: "Name, MDD or portal driver id." },
    ],
    example: { data: [driverExample], count: 1 },
  },
  {
    method: "GET",
    path: "/api/v1/dispatch/drivers/{mdd}",
    summary: "One driver",
    description: "The driver, the standing routes they drive and today's runs.",
    params: [WS, { name: "mdd", in: "path", required: true, description: "The driver's MDD.", example: "37129" }],
    example: { data: { ...driverExample, routes: [routeExample], todaysRuns: [runExample] } },
  },
  {
    method: "GET",
    path: "/api/v1/dispatch/runs",
    summary: "Runs of a day",
    description: "Each run with its stops in order (time, pick-up or drop-off, school or home) and every rider's trip status. Refreshed about every 15 minutes during the day.",
    params: [
      WS,
      { name: "date", in: "query", description: "YYYY-MM-DD, the client's local day. Default: today.", example: "2026-12-11" },
      { name: "state", in: "query", description: "Run state as the portal says it: Scheduled, Accepted, Completed…" },
      { name: "driver", in: "query", description: "A driver's MDD." },
    ],
    example: { data: [runExample], count: 1, date: "2026-12-11" },
  },
  {
    method: "GET",
    path: "/api/v1/dispatch/runs/{id}",
    summary: "One run",
    description: "A run by the portal's vehicle-run id.",
    params: [
      WS,
      { name: "id", in: "path", required: true, description: "Vehicle-run id.", example: "32973744" },
      { name: "date", in: "query", description: "YYYY-MM-DD. Default: today." },
    ],
    example: { data: runExample },
  },
  {
    method: "GET",
    path: "/api/v1/dispatch/routes",
    summary: "Standing routes",
    description: "The routes the provider holds: driver, substitutes, days, times and estimated pay. A first pick-up or last drop-off at a home has no name, only its city.",
    params: [
      WS,
      { name: "q", in: "query", description: "Route or driver name." },
      { name: "unassigned", in: "query", description: "true: only routes without a driver." },
      { name: "ended", in: "query", description: "true: include routes whose end date has passed (left out by default)." },
      { name: "driver", in: "query", description: "A driver's MDD." },
    ],
    example: { data: [routeExample], count: 1 },
  },
  {
    method: "GET",
    path: "/api/v1/dispatch/offers",
    summary: "Open offers",
    description: "Routes the portal is offering the provider right now. Checked every 30 minutes.",
    params: [WS],
    example: { data: [{ ...routeExample, status: "open", driver: null, offeredAt: "2026-12-11T18:00:00.000Z" }], count: 1 },
  },
];

export function openApi(baseUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Vivo Dispatch API",
      version: "1.0.0",
      description:
        "Read-only access to a client's drivers, runs, standing routes and open offers. Portal data is read from EverDriven by the connector on a schedule; `updatedAt` says how fresh each record is. Riders' names, contacts, home addresses and stop notes are never included.",
    },
    servers: [{ url: baseUrl }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "A personal API key from Settings → API access." } },
    },
    paths: Object.fromEntries(
      ENDPOINTS.map((e) => [
        e.path,
        {
          get: {
            summary: e.summary,
            description: e.description,
            parameters: e.params.map((p) => ({
              name: p.name,
              in: p.in,
              required: p.in === "path" || !!p.required,
              description: p.description,
              schema: { type: "string" },
              ...(p.example ? { example: p.example } : {}),
            })),
            responses: {
              "200": { description: "OK", content: { "application/json": { example: e.example } } },
              "401": { description: "Missing or invalid key." },
              "403": { description: "The key's user can't use Dispatch in that workspace." },
              "429": { description: "Over 120 requests a minute." },
            },
          },
        },
      ]),
    ),
  };
}
