/**
 * EverDriven run statuses and what they mean for the team. The portal's
 * spelling varies ("NoShow", "No Show", "At Risk"), so everything compares
 * on a squashed key.
 */

export const statusKey = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().replace(/[^a-z]/g, "");

/**
 * Ours, not the portal's: a run that was in an earlier download of the day
 * and is gone from the latest one (the provider pulled it or reassigned it
 * under another run number).
 */
export const REMOVED_STATUS = "Removed";

/** Offered to the driver and not accepted yet — the bot's reminder trigger. */
const NOT_ACCEPTED = new Set(["scheduled", "atrisk", "offered", "pending", "assigned", "unaccepted"]);
const DECLINED = new Set(["declined", "rejected"]);
const CLOSED = new Set(["completed", "noshow", "canceled", "cancelled", "removed"]);
const MOVING = new Set(["accepted", "tostop", "atstop", "enroute", "inprogress"]);

export type TripBucket = "not_accepted" | "declined" | "in_progress" | "closed" | "other";

export function tripBucket(status: string): TripBucket {
  const k = statusKey(status);
  if (NOT_ACCEPTED.has(k)) return "not_accepted";
  if (DECLINED.has(k)) return "declined";
  if (MOVING.has(k)) return "in_progress";
  if (CLOSED.has(k)) return "closed";
  return "other";
}

/** Plain-language label for a portal status. */
export function tripStatusLabel(status: string): string {
  const k = statusKey(status);
  const labels: Record<string, string> = {
    scheduled: "Not accepted",
    atrisk: "At risk",
    accepted: "Accepted",
    tostop: "To stop",
    atstop: "At stop",
    completed: "Completed",
    noshow: "No show",
    canceled: "Canceled",
    cancelled: "Canceled",
    declined: "Declined",
    removed: "Removed from portal",
  };
  return labels[k] ?? status;
}

/** Badge tone per bucket, shared by every trip table. */
export const BUCKET_TONE: Record<TripBucket, string> = {
  not_accepted: "bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-300",
  declined: "bg-red-100 text-red-900 dark:bg-red-500/15 dark:text-red-300",
  in_progress: "bg-sky-100 text-sky-900 dark:bg-sky-500/15 dark:text-sky-300",
  closed: "bg-muted text-muted-foreground",
  other: "bg-muted text-muted-foreground",
};
