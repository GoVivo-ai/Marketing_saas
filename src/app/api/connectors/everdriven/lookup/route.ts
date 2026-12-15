import { NextRequest, NextResponse } from "next/server";
import { connectionFromRequest } from "@/lib/dispatch/connector";
import { saveLookup } from "@/lib/dispatch/run-lookup";

/**
 * POST /api/connectors/everdriven/lookup — the answer for one run a person
 * asked to see in full. Body: { id, stops, passengers } or { id, error }.
 * Only the run view's shape is kept, and only until the page shows it.
 */
export async function POST(req: NextRequest) {
  const conn = await connectionFromRequest(req);
  if (!conn) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const saved = await saveLookup(conn, body);
  return NextResponse.json({ saved }, { status: saved ? 200 : 404 });
}
