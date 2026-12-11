import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ingestRunsCsv } from "@/lib/dispatch/ingest";
import { relayToBot } from "@/lib/dispatch/connector";

export const maxDuration = 300;

/**
 * LEGACY uploader endpoint, kept only until the office PC's script is
 * retired. The supported way in is the token-authenticated connector API
 * (/api/connectors/everdriven/*), configured per client in Dispatch →
 * Connector. Contract unchanged: multipart `password` + `file`.
 *
 * Order matters: the reminder bot is relayed first, so its SMS keep working
 * whatever happens to the ingest. The ingest only runs when the deployment
 * names the client workspace (DISPATCH_WORKSPACE_SLUG).
 */

function passwordOk(given: string): boolean {
  const secret = process.env.DISPATCH_UPLOAD_PASSWORD;
  if (!secret) return false; // fail closed until configured
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const FORM_HTML = `<!doctype html><html><body style="font-family:sans-serif;max-width:26rem;margin:3rem auto">
<h2>Upload EverDriven schedule</h2>
<form method="post" enctype="multipart/form-data" style="display:grid;gap:.75rem">
  <label>Password<br><input type="password" name="password" required></label>
  <label>CSV file<br><input type="file" name="file" accept=".csv,text/csv" required></label>
  <button type="submit">Upload</button>
</form>
{msg}
</body></html>`;

const html = (msg: string, status = 200) =>
  new NextResponse(FORM_HTML.replace("{msg}", msg), {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

export async function GET() {
  return html("");
}

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const password = String(form.get("password") ?? "");
  const file = form.get("file");
  if (!passwordOk(password)) return html("<p>❌ Wrong password.</p>", 401);
  if (!(file instanceof File)) return html("<p>❌ Missing CSV file.</p>", 400);
  const csvText = await file.text();

  const relayError = process.env.BOT_UPLOAD_URL ? await relayToBot(csvText, password) : "off";
  const relayLine =
    relayError === "off" ? "" : relayError ? `<p>⚠️ Bot: ${relayError}.</p>` : "<p>↪️ Forwarded to the dispatch bot.</p>";

  const slug = process.env.DISPATCH_WORKSPACE_SLUG?.trim();
  if (!slug) return html(`<p>✅ Received.</p>${relayLine}`);
  const [ws] = await db()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .limit(1);
  if (!ws) return html(`<p>❌ Workspace "${slug}" not found.</p>${relayLine}`, 500);

  const r = await ingestRunsCsv(ws.id, csvText);
  if (r.parsed === 0) {
    return html(`<p>❌ No rows parsed. Make sure the CSV has Date, Start, Driver Name, Status.</p>${relayLine}`, 422);
  }
  return html(
    `<p>✅ ${r.parsed} runs: ${r.inserted} new, ${r.statusChanges} status changes, ${r.newDrivers} new drivers, ${r.unmatched} without a driver.</p>${relayLine}`,
  );
}
