import { NextRequest, NextResponse, after } from "next/server";
import { connectionFromRequest, deliverRuns, relayToBot, reportFailure } from "@/lib/dispatch/connector";

export const maxDuration = 300;

/**
 * POST /api/connectors/everdriven/runs — multipart: `file` (the portal's
 * "all runs" CSV) and `syncId` (the job from /poll; optional). The token says
 * which client it is; the whole day is replaced by what the file lists.
 */
export async function POST(req: NextRequest) {
  const conn = await connectionFromRequest(req);
  if (!conn) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!conn.enabled) return NextResponse.json({ error: "This connection is turned off in Martech." }, { status: 403 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const syncId = String(form?.get("syncId") ?? "") || null;
  if (!(file instanceof File)) return NextResponse.json({ error: "missing file" }, { status: 400 });

  const csvText = await file.text();
  if (csvText.trim().length < 20) {
    await reportFailure(conn, syncId, "error", "The portal returned an empty file.");
    return NextResponse.json({ error: "empty file" }, { status: 422 });
  }

  try {
    const { sync, result } = await deliverRuns(conn, syncId, csvText);
    // The legacy reminder bot gets the same file, off the response's critical path.
    after(async () => {
      const err = await relayToBot(csvText);
      if (err) console.warn(`[everdriven] ${err}`);
    });
    return NextResponse.json({ syncId: sync.id, result });
  } catch (e) {
    const message = (e as Error).message ?? "ingest failed";
    console.error("[everdriven] ingest failed", e);
    await reportFailure(conn, syncId, "error", `Martech couldn't read the file: ${message}`);
    return NextResponse.json({ error: "ingest failed" }, { status: 500 });
  }
}
