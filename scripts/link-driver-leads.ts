/**
 * Links roster drivers to the lead they came from, by phone or email (see
 * src/lib/dispatch/lead-link.ts). The nightly post-sync cron does the same;
 * this is for a first back-fill or a check. Dry run unless --apply.
 *
 * Run: npx tsx scripts/link-driver-leads.ts --workspace <client-slug> [--apply]
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../src/lib/db";
import { autoLinkDrivers, getSourceReport } from "../src/lib/dispatch/lead-link";

if (!process.env.DATABASE_URL) process.loadEnvFile(".env.local");

const args = process.argv.slice(2);
const slug = args[args.indexOf("--workspace") + 1];
const APPLY = args.includes("--apply");

async function main() {
  if (!slug || slug.startsWith("--")) throw new Error("Pass --workspace <slug>.");
  const [ws] = await db().select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.slug, slug));
  if (!ws) throw new Error(`No workspace "${slug}".`);
  const { links, ...r } = await autoLinkDrivers(ws.id, { dryRun: !APPLY });
  console.log(`${APPLY ? "Linked" : "Would link"}: ${r.linked} (phone ${r.byPhone}, email ${r.byEmail}) of ${r.checked} unlinked drivers; ${r.ambiguous} ambiguous (left for review).`);
  void links;
  const report = await getSourceReport(ws.id);
  console.log(`Roster: ${report.linked}/${report.total} linked${APPLY ? "" : " (before this run)"}.`);
  for (const s of report.sources) console.log(`  ${s.label.padEnd(22)} active ${String(s.active).padStart(4)}  total ${String(s.total).padStart(4)}`);
  console.log(`Same-name suggestions waiting for review: ${report.review.length}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
