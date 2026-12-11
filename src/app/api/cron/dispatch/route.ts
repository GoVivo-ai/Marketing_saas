import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { runDispatchTick } from "@/lib/dispatch/messaging/engine";

export const maxDuration = 120;

/**
 * The dispatch messaging tick: reads the line, plans what the automations
 * owe and sends what's due. Called every minute by the database's scheduler
 * (pg_cron + pg_net in Supabase) — Vercel's own crons can't run that often
 * on this plan. Safe to call more often: each workspace holds a lease and
 * every message has a dedup key.
 *
 * The scheduler authenticates with its own DISPATCH_CRON_SECRET, so rotating
 * it never touches the Vercel crons; CRON_SECRET works too.
 *
 *   curl -X POST /api/cron/dispatch -H "Authorization: Bearer $DISPATCH_CRON_SECRET"
 */
function tickAuthorized(req: NextRequest): boolean {
  if (cronAuthorized(req)) return true;
  const secret = process.env.DISPATCH_CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export async function GET(req: NextRequest) {
  if (!tickAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, workspaces: await runDispatchTick() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/dispatch] failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const POST = GET;
