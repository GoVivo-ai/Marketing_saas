/**
 * The Vivo softphone floats above every sheet and dialog so an agent can dial
 * and use the keypad while a lead's record is open. Pressing it, though,
 * counts as an "outside" press for whatever sheet is open — which would close
 * the lead the agent is working. Sheets and dialogs run their close requests
 * through this to ignore presses (and focus moves) that land in the phone.
 */
export const SOFTPHONE_ATTR = "data-softphone";

export function isInsideSoftphone(event: Event | undefined | null): boolean {
  const target = event?.target;
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest(`[${SOFTPHONE_ATTR}]`) !== null
  );
}
