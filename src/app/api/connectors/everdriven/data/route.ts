import { NextRequest, NextResponse } from "next/server";
import { connectionFromRequest } from "@/lib/dispatch/connector";
import { DATASET_NAMES, ingestDataset, type Dataset } from "@/lib/dispatch/portal-data";

export const maxDuration = 120;

/**
 * POST /api/connectors/everdriven/data — a dataset the connector read from the
 * portal because a poll asked for it. Body: { dataset, items } or
 * { dataset, error }. Answers with what was saved.
 */
export async function POST(req: NextRequest) {
  const conn = await connectionFromRequest(req);
  if (!conn) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!conn.enabled) return NextResponse.json({ error: "This connection is turned off in Martech." }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { dataset?: string; items?: unknown; error?: unknown } | null;
  if (!body || !DATASET_NAMES.includes(body.dataset as Dataset)) {
    return NextResponse.json({ error: `dataset must be one of: ${DATASET_NAMES.join(", ")}` }, { status: 400 });
  }
  try {
    const result = await ingestDataset(conn, body.dataset as Dataset, body);
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[connector/data] ${body.dataset} failed:`, message);
    return NextResponse.json({ error: "Martech couldn't save this dataset; it's in the server logs." }, { status: 500 });
  }
}
