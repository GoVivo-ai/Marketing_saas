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
  mdd: "10001",
  portalDriverId: "900001",
  name: "Jane Doe",
  eligible: true,
  eligibleDistricts: ["0600001", "0600002"],
  vehicle: { make: "Toyota", model: "Sienna", color: "White", plate: "TEST001" },
  photoUrl: null,
  roster: { id: "3f2a7c1e-0000-4000-8000-000000000001", status: "active", phone: "+15550100123", language: "en", area: "Springfield" },
  updatedAt: "2026-12-11T22:10:00.000Z",
};
const runExample = {
  id: 10000001,
  date: "2026-12-11",
  route: "EXAMPLE ACADEMY 01 AM",
  state: "Completed",
  miles: 49.3,
  passengers: 1,
  districts: ["0600001"],
  driver: { portalDriverId: "900001", mdd: "10001", name: "Jane Doe", substitute: false, plate: "TEST001" },
  stops: [
    { order: 1, time: "06:30", kind: "pickup", place: null, home: true, city: null, state: null },
    { order: 2, time: "08:10", kind: "dropoff", place: "EXAMPLE ACADEMY", home: false, city: "Springfield", state: "California" },
  ],
  riders: [{ trip: 20000001, state: "Completed" }],
  requirements: [],
  equipment: [],
  updatedAt: "2026-12-11T22:10:00.000Z",
};
const routeExample = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "EXAMPLE ACADEMY 01 AM",
  status: "accepted",
  startDate: "2026-12-03",
  endDate: "2027-06-15",
  days: ["M", "T", "TH", "F"],
  pickup: ["AM"],
  districts: ["0600001"],
  driver: { portalDriverId: "900001", mdd: "10001", name: "Jane Doe" },
  substitutes: [{ portalDriverId: null, name: "John Roe" }],
  schedules: [
    {
      days: "M,T,TH",
      tripType: null,
      miles: 49.3,
      estimatedPay: 98.6,
      stops: 2,
      firstPickup: { time: "06:30", name: null, city: "Riverside" },
      lastDropoff: { time: "08:10", name: "EXAMPLE ACADEMY", city: "Springfield" },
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
    params: [WS, { name: "mdd", in: "path", required: true, description: "The driver's MDD.", example: "10001" }],
    example: { data: { ...driverExample, routes: [routeExample], todaysRuns: [runExample] } },
  },
  {
    method: "GET",
    path: "/api/v1/dispatch/runs",
    summary: "Runs of a day",
    description: "Each run with its stops in order (time, pick-up or drop-off, school or home — a home stop has no place or city) and each rider's trip status. Refreshed about every 15 minutes during the day.",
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
      { name: "id", in: "path", required: true, description: "Vehicle-run id.", example: "10000001" },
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
        "Read-only access to a client's drivers, runs, standing routes and open offers, for platform admins and the client's admins. Takes personal API keys only. Portal data is read from EverDriven by the connector on a schedule; `updatedAt` says how fresh each record is. Riders' names, contacts, home addresses, stop notes and individual needs are never included.",
    },
    servers: [{ url: baseUrl }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "A personal API key from Settings → API access (OAuth tokens are not accepted)." } },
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
              "403": { description: "The workspace doesn't exist or the key's user can't read it." },
              "429": { description: "Over 120 requests a minute for the key, or too many failed attempts from the address." },
            },
          },
        },
      ]),
    ),
  };
}
