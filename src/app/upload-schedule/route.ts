import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ingestRunsCsv } from "@/lib/dispatch/ingest";

export const maxDuration = 300;

/**
 * The client workspace whose EverDriven portal the connector reads. Set per
 * deployment (DISPATCH_WORKSPACE_SLUG); there is no default, so an unset
 * value fails closed instead of filing runs under the wrong client.
 */
const DISPATCH_WORKSPACE_SLUG = process.env.DISPATCH_WORKSPACE_SLUG?.trim() || null;

async function dispatchWorkspaceId(): Promise<string | null> {
  if (!DISPATCH_WORKSPACE_SLUG) return null;
  const [ws] = await db()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, DISPATCH_WORKSPACE_SLUG))
    .limit(1);
  return ws?.id ?? null;
}

/**
 * EverDriven's "all runs" CSV comes in here (same multipart contract as the
 * dispatch bot — `password` + `file`) and feeds Dispatch → Trips, with history
 * and status changes. While the bot still sends reminders, the optional relay
 * (BOT_UPLOAD_URL) forwards the identical upload to the bot so
 * its Google Sheet and SMS reminders keep working untouched.
 *
 * The uploader is the EverDriven connector (workers/everdriven-sync, on Xpert);
 * it authenticates with DISPATCH_UPLOAD_PASSWORD. The relay to the bot uses
 * BOT_UPLOAD_PASSWORD (the bot's own) and stays off until that is set.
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
  if (!passwordOk(password)) {
    return html("<p>❌ Wrong password.</p>", 401);
  }
  if (!(file instanceof File)) {
    return html("<p>❌ Missing CSV file.</p>", 400);
  }

  const workspaceId = await dispatchWorkspaceId();
  if (!workspaceId) {
    return html(
      DISPATCH_WORKSPACE_SLUG
        ? `<p>❌ Workspace "${DISPATCH_WORKSPACE_SLUG}" not found.</p>`
        : "<p>❌ DISPATCH_WORKSPACE_SLUG is not configured.</p>",
      500,
    );
  }
  const csvText = await file.text();
  const result = await ingestRunsCsv(workspaceId, csvText);
  if (result.parsed === 0) {
    return html(
      "<p>❌ No rows parsed. Make sure the CSV has SR Name, Date, Start, Status.</p>",
      422,
    );
  }

  // Keep the bot alive during the transition: relay the identical upload.
  // The bot has its own password, so the relay only runs once BOT_UPLOAD_PASSWORD
  // is configured — never with the password the uploader sent us.
  let forwarded = "";
  const botUrl = process.env.BOT_UPLOAD_URL;
  const botPassword = process.env.BOT_UPLOAD_PASSWORD;
  if (botUrl && botPassword) {
    try {
      const relay = new FormData();
      relay.set("password", botPassword);
      relay.set("file", new Blob([csvText], { type: "text/csv" }), file.name);
      const res = await fetch(`${botUrl.replace(/\/$/, "")}/upload-schedule`, {
        method: "POST",
        body: relay,
      });
      forwarded = res.ok
        ? "<p>↪️ Forwarded to the dispatch bot.</p>"
        : `<p>⚠️ Bot forward failed: HTTP ${res.status}.</p>`;
    } catch (err) {
      forwarded = `<p>⚠️ Bot forward failed: ${err instanceof Error ? err.message : "error"}.</p>`;
    }
  }

  return html(
    `<p>✅ ${result.parsed} runs: ${result.inserted} new, ${result.statusChanges} status changes, ${result.newDrivers} new drivers added from the portal, ${result.unmatched} without a driver.</p>${forwarded}`,
  );
}
