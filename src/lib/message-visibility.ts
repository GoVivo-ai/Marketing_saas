/**
 * Who may see other people's messages.
 *
 * The rule (GoVivo, 2026-12-09): every user — agents and admins alike — sees
 * only their own messages. The one exception is Juan Pablo "Juancho" Rivas,
 * who isn't a regular agent and sees the whole team's. Kept as an explicit
 * list on purpose: widening it is a decision, not a role side effect.
 */
const SEES_ALL_MESSAGES = new Set<string>([
  "c9a640a4-4c8d-45fb-a34d-6fecf9b5006b", // Juan Pablo "Juancho" Rivas
]);

export function canSeeAllMessages(userId: string): boolean {
  return SEES_ALL_MESSAGES.has(userId);
}
