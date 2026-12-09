import { addHours, setHours, setMinutes, startOfTomorrow } from "date-fns";

/**
 * One-click callback times; "Custom" opens a date-time field. Shared by the
 * Contact Queue's "Requested a callback" flow and the lead's Activity panel so
 * both offer the same choices.
 */
export function callbackPresets(): { label: string; at: Date }[] {
  const now = new Date();
  const tomorrow = startOfTomorrow();
  const later = setMinutes(setHours(now, 15), 0); // this afternoon, 3 PM
  return [
    { label: "In 1 hour", at: addHours(now, 1) },
    { label: "In 3 hours", at: addHours(now, 3) },
    ...(later.getTime() > now.getTime() + 30 * 60_000
      ? [{ label: "Today 3 PM", at: later }]
      : []),
    { label: "Tomorrow 9 AM", at: setMinutes(setHours(tomorrow, 9), 0) },
    { label: "Tomorrow 2 PM", at: setMinutes(setHours(tomorrow, 14), 0) },
  ];
}
