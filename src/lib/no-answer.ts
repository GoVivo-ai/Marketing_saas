/**
 * The "no answer" rule: after N unanswered calls in a row a lead stops being
 * chased and lands in the workspace's no-answer stage (the one with
 * `noAnswerAfter` set). Pure, so the rule can be checked on its own.
 */

/** Call outcomes that count as an attempt nobody picked up. */
const UNANSWERED = new Set(["no_answer", "voicemail"]);
/** Outcomes that prove a live lead, on any channel — the count starts over. */
const ALIVE = new Set(["answered", "replied"]);

export const isUnanswered = (outcome: string | null | undefined) =>
  outcome != null && UNANSWERED.has(outcome);

export interface NoAnswerEvent {
  type: string;
  payload: unknown;
  createdAt: Date;
}

/**
 * Unanswered calls since the lead last answered (or was last taken out of the
 * no-answer stage by hand), optionally only those inside the last
 * `windowHours`. Only graded calls count: texts, emails and calls without an
 * outcome yet are ignored. `events` must come newest first.
 */
export function countUnansweredCalls(
  events: NoAnswerEvent[],
  opts: { noAnswerStageId: string; windowHours?: number | null; now?: Date },
): number {
  const now = (opts.now ?? new Date()).getTime();
  const since = opts.windowHours ? now - opts.windowHours * 3_600_000 : -Infinity;
  let count = 0;
  for (const e of events) {
    if (e.createdAt.getTime() < since) break;
    const p = (e.payload ?? {}) as Record<string, unknown>;
    if (e.type === "status_change") {
      if (p.fromStageId === opts.noAnswerStageId) break;
      continue;
    }
    const outcome = typeof p.outcome === "string" ? p.outcome : null;
    if (outcome && ALIVE.has(outcome)) break;
    if (e.type === "call" && isUnanswered(outcome)) count++;
  }
  return count;
}
