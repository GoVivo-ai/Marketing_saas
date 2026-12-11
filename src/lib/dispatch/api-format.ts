/** The Dispatch API's public shapes — documented in /api/v1/dispatch/openapi.json. Keep them stable. */
import type { PortalDriver, PortalRoute, PortalRun } from "./portal-views";
import { weeklyPay } from "./portal-views";

type RosterBit = { id: string | null; name: string | null; status: string | null; phone: string | null; language: string | null; area: string | null } | null;

export function driverOut(p: PortalDriver, roster: RosterBit) {
  return {
    mdd: p.mdd,
    portalDriverId: p.code,
    name: [p.firstName, p.lastName].filter(Boolean).join(" "),
    eligible: p.eligible,
    eligibleDistricts: p.districts,
    vehicle: {
      make: p.vehicle?.make ?? null,
      model: p.vehicle?.model ?? null,
      color: p.vehicle?.color ?? null,
      plate: p.vehicle?.plate ?? null,
    },
    photoUrl: p.photoUrl,
    roster: roster?.id
      ? { id: roster.id, status: roster.status, phone: roster.phone, language: roster.language, area: roster.area }
      : null,
    updatedAt: p.lastSeenAt.toISOString(),
  };
}

export function runOut(r: PortalRun, driverMdd?: string | null) {
  return {
    id: r.vehicleRunId,
    date: r.runDate,
    route: r.routeName,
    state: r.runState,
    miles: r.miles != null ? Number(r.miles) : null,
    passengers: r.passengers,
    districts: r.districts,
    driver: r.driverCode || r.driverName
      ? { portalDriverId: r.driverCode, mdd: driverMdd ?? null, name: r.driverName, substitute: r.substitute, plate: r.plate }
      : null,
    // A home stop says only that it's a home and when; never where.
    stops: r.stops.map((s) =>
      s.name
        ? { order: s.order, time: s.time, kind: s.kind, place: s.name, home: false, city: s.city, state: s.state }
        : { order: s.order, time: s.time, kind: s.kind, place: null, home: true, city: null, state: null },
    ),
    // Each rider's trip status only; their needs are summed up in the run's requirements/equipment.
    riders: r.riders.map((t) => ({ trip: t.number, state: t.state })),
    requirements: r.requirements,
    equipment: r.equipment,
    updatedAt: r.lastSeenAt.toISOString(),
  };
}

export function routeOut(r: PortalRoute, driverMdd?: string | null) {
  return {
    id: r.portalKey,
    name: r.routeName,
    status: r.status,
    startDate: r.startDate,
    endDate: r.endDate,
    days: r.tripDays,
    pickup: r.pickupAmPm,
    districts: r.districts,
    driver: r.driverCode || r.driverName ? { portalDriverId: r.driverCode, mdd: driverMdd ?? null, name: r.driverName } : null,
    substitutes: r.substitutes.map((s) => ({ portalDriverId: s.code, name: s.name })),
    schedules: r.schedules.map((s) => ({
      days: s.day,
      tripType: s.tripType,
      miles: s.miles,
      estimatedPay: s.pay,
      stops: s.stops,
      firstPickup: s.firstPickup,
      lastDropoff: s.lastDropoff,
    })),
    estimatedWeeklyPay: weeklyPay(r),
    requirements: r.requirements,
    equipment: r.equipment,
    offeredAt: r.offeredAt?.toISOString() ?? null,
    updatedAt: r.lastSeenAt.toISOString(),
  };
}
