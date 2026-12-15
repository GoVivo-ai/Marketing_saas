/**
 * Loads a client's dispatch spreadsheets into Dispatch:
 *   - drivers data.xlsx  → drivers (Active All Areas, Active No routes, Inactive,
 *                          + Emergency Contacts, Vest & Stickers)
 *   - Ride Covers.xlsx   → driver_covers (COVERS) and timeline events
 *                          (DRIVERS INCIDENTS, Camera installation, App Usage, BAD DRIVERS)
 *   - Interactions.csv   → timeline events (the SharePoint "Interactions" list)
 *
 * Re-runnable: drivers upsert by MDD; everything this script created before
 * (events with meta.source = "import:*", covers with no creator — every cover
 * logged in the app records who created it)
 * is replaced, never duplicated. Hand-entered data is never touched.
 *
 * Run: npx tsx scripts/import-dispatch-roster.ts --workspace <client-slug> \
 *        --drivers "drivers data.xlsx" --covers "Ride Covers.xlsx" \
 *        [--interactions "Interactions.csv"] [--dry-run]
 */
import fs from "node:fs";
import ExcelJS from "exceljs";
import { and, eq, isNotNull, isNull, like, sql } from "drizzle-orm";
import { db, schema } from "../src/lib/db";
import { normalizeLanguage, normalizeMdd, normalizeName, normalizePhone } from "../src/lib/dispatch/normalize";
import type { DriverEquipment } from "../src/lib/db/schema";

if (!process.env.DATABASE_URL) process.loadEnvFile(".env.local");

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const DRY = args.includes("--dry-run");

// ─── cell helpers ─────────────────────────────────────────────────────────

type Cell = ExcelJS.CellValue;
function text(v: Cell): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if ("richText" in v) return v.richText.map((r) => r.text).join("").trim() || null;
    if ("result" in v) return text(v.result as Cell);
    if ("text" in v) return String(v.text).trim() || null;
    if ("error" in v) return null;
  }
  const s = String(v).replace(/ /g, " ").trim();
  return s === "" || s === "#VALUE!" || s.toUpperCase() === "N/A" ? null : s;
}
function day(v: Cell): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v && typeof v === "object" && "result" in v) return day(v.result as Cell);
  const s = text(v);
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}
const num = (v: Cell) => {
  const n = Number(text(v));
  return Number.isFinite(n) ? n : 0;
};
const yes = (v: Cell) => /^(yes|y|si|sí|1|true)$/i.test(text(v) ?? "");

/** Rows of a sheet as header → cell, header row found by its first cell. */
function sheetRows(ws: ExcelJS.Worksheet | undefined, firstHeader: RegExp): Record<string, Cell>[] {
  if (!ws) return [];
  let header: string[] | null = null;
  const out: Record<string, Cell>[] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const values = (row.values as Cell[]).slice(1);
    if (!header) {
      if (firstHeader.test(text(values[0]) ?? "")) header = values.map((v) => (text(v) ?? "").toLowerCase().replace(/\s+/g, " ").trim());
      return;
    }
    const rec: Record<string, Cell> = {};
    header.forEach((h, i) => {
      if (h) rec[h] = values[i] ?? null;
    });
    if (Object.values(rec).some((v) => text(v))) out.push(rec);
  });
  return out;
}
const pick = (r: Record<string, Cell>, ...keys: string[]) => {
  for (const k of keys) if (k in r && text(r[k])) return r[k];
  return null;
};

// ─── main ─────────────────────────────────────────────────────────────────

async function main() {
  const slug = arg("workspace");
  if (!slug) throw new Error("--workspace <client workspace slug> is required");
  const driversPath = arg("drivers");
  const coversPath = arg("covers");
  const interactionsPath = arg("interactions");
  if (!driversPath) throw new Error("--drivers <path to drivers data.xlsx> is required");

  const d = db();
  const [ws] = await d.select().from(schema.workspaces).where(eq(schema.workspaces.slug, slug)).limit(1);
  if (!ws) throw new Error(`workspace "${slug}" not found`);
  console.log(`Workspace: ${ws.name} (${ws.id})${DRY ? " — DRY RUN" : ""}`);

  // ── Drivers ──
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(driversPath);
  type Draft = typeof schema.drivers.$inferInsert & { equipment: DriverEquipment };
  const drafts = new Map<string, Draft>(); // by MDD

  const sources: [string, { status?: string; hasRoutes: boolean }][] = [
    ["Active All Areas", { hasRoutes: true }],
    ["Active No routes", { hasRoutes: false }],
    ["Inactive", { status: "inactive", hasRoutes: false }],
  ];
  for (const [sheet, base] of sources) {
    for (const r of sheetRows(book.getWorksheet(sheet), /^name$/i)) {
      const name = text(r["name"]);
      const mdd = normalizeMdd(text(pick(r, "driver mdd", "mdd")));
      if (!name || !mdd) continue;
      const rawStatus = (text(r["status"]) ?? "").toLowerCase();
      const status = base.status ?? (rawStatus === "hold" ? "on_hold" : rawStatus === "inactive" ? "inactive" : "active");
      const phones = (text(pick(r, "telephone #", "phone")) ?? "").split(/\n|\/|,/).map((p) => normalizePhone(p)).filter(Boolean) as string[];
      const comments = (text(r["comments"]) ?? "").replace(/Source:.*$/i, "").trim() || null;
      const prev = drafts.get(mdd);
      drafts.set(mdd, {
        workspaceId: ws.id,
        mdd,
        name,
        normName: normalizeName(name),
        phone: phones[0] ?? prev?.phone ?? null,
        phoneAlt: phones[1] ?? prev?.phoneAlt ?? null,
        email: text(r["email"])?.toLowerCase() ?? prev?.email ?? null,
        state: text(r["state"]) ?? prev?.state ?? null,
        area: text(r["area"]) ?? prev?.area ?? null,
        address: text(r["address"]) ?? prev?.address ?? null,
        // Inactive wins over active; "no routes" wins over "has routes" for the same person.
        status: prev?.status === "inactive" ? "inactive" : status,
        hasRoutes: prev ? prev.hasRoutes! && base.hasRoutes : base.hasRoutes,
        language: normalizeLanguage(text(pick(r, "preferred language"))) ?? prev?.language ?? null,
        emergencyName: text(pick(r, "emergency contact fullname")) ?? prev?.emergencyName ?? null,
        emergencyPhone: normalizePhone(text(r["emergency contact phone number"])) ?? prev?.emergencyPhone ?? null,
        emergencyRelation: text(r["relationship"]) ?? prev?.emergencyRelation ?? null,
        equipment: {
          ...(prev?.equipment ?? {}),
          ...(text(r["camera"]) ? { camera: yes(r["camera"]) } : {}),
          ...(num(r["car seat"]) ? { carSeats: num(r["car seat"]) } : {}),
          ...(num(r["car seat booster"]) ? { boosters: num(r["car seat booster"]) } : {}),
          ...(num(r["buckle guard"]) ? { buckleGuard: num(r["buckle guard"]) } : {}),
          ...(num(r["hooks"]) ? { hooks: num(r["hooks"]) } : {}),
          ...(text(r["safety vest"]) ? { vest: yes(r["safety vest"]) || num(r["safety vest"]) > 0 } : {}),
        },
        notes: [prev?.notes, comments].filter(Boolean).join("\n") || null,
      });
    }
  }
  const byNorm = new Map([...drafts.values()].map((x) => [x.normName, x]));

  for (const r of sheetRows(book.getWorksheet("Emergency Contacts"), /^driver name$/i)) {
    const x = byNorm.get(normalizeName(text(r["driver name"]) ?? ""));
    if (!x) continue;
    x.emergencyName ??= text(r["emergency contact full name"]);
    x.emergencyPhone ??= normalizePhone(text(r["emergency contact phone"]));
    x.emergencyRelation ??= text(r["relationship"]);
  }
  for (const r of sheetRows(book.getWorksheet("Vest & Stickers"), /^name$/i)) {
    const x = byNorm.get(normalizeName(text(r["name"]) ?? ""));
    if (!x) continue;
    const vest = text(r["has a vest?"]);
    const sticker = text(r["has a sticker?"]);
    if (vest) x.equipment.vest = yes(vest);
    if (text(r["size"])) x.equipment.vestSize = text(r["size"])!;
    if (sticker && sticker.toLowerCase() !== "has a sticker?") x.equipment.sticker = yes(sticker);
  }

  console.log(`Drivers in the spreadsheet: ${drafts.size}`);

  // Link each driver to the lead Vivo prospected, by phone (last 10 digits).
  const leads = await d
    .select({ id: schema.leads.id, phone: schema.leads.phone })
    .from(schema.leads)
    .where(and(eq(schema.leads.workspaceId, ws.id), isNotNull(schema.leads.phone)));
  const leadByPhone = new Map(leads.map((l) => [(l.phone ?? "").replace(/\D/g, "").slice(-10), l.id]));
  let linked = 0;
  for (const x of drafts.values()) {
    const key = (x.phone ?? "").replace(/\D/g, "").slice(-10);
    const leadId = key.length === 10 ? leadByPhone.get(key) : undefined;
    if (leadId) {
      x.leadId = leadId;
      x.leadLinkVia = "import";
      x.leadLinkedAt = new Date();
      linked++;
    }
  }
  console.log(`Linked to their lead by phone: ${linked}`);

  if (!DRY) {
    for (const x of drafts.values()) {
      const set: Partial<Draft> = { ...x };
      delete set.workspaceId;
      delete set.mdd;
      await d
        .insert(schema.drivers)
        .values(x)
        .onConflictDoUpdate({ target: [schema.drivers.workspaceId, schema.drivers.mdd], set: { ...set, updatedAt: new Date() } });
    }
  }

  const roster = DRY
    ? [...drafts.values()].map((x, i) => ({ id: `dry-${i}`, normName: x.normName, mdd: x.mdd ?? null, area: x.area ?? null }))
    : await d
        .select({ id: schema.drivers.id, normName: schema.drivers.normName, mdd: schema.drivers.mdd, area: schema.drivers.area })
        .from(schema.drivers)
        .where(eq(schema.drivers.workspaceId, ws.id));
  const rosterByNorm = new Map(roster.map((r) => [r.normName, r]));
  const rosterByMdd = new Map(roster.filter((r) => r.mdd).map((r) => [r.mdd!, r]));
  // Spreadsheets abbreviate: "ABDUL MAHMOOD" for "Abdul Rahman Mahmood". Match on
  // first + last word when the full name misses and that pair is unique.
  const firstLast = (n: string) => {
    const w = n.split(" ");
    return w.length > 1 ? `${w[0]} ${w[w.length - 1]}` : n;
  };
  const fl = new Map<string, (typeof roster)[number] | null>();
  for (const r of roster) {
    const k = firstLast(r.normName);
    fl.set(k, fl.has(k) ? null : r);
  }
  const findDriver = (name: string | null, mdd?: string | null) => {
    if (mdd && rosterByMdd.has(mdd)) return rosterByMdd.get(mdd)!;
    if (!name) return null;
    const n = normalizeName(name);
    return rosterByNorm.get(n) ?? fl.get(firstLast(n)) ?? null;
  };

  const events: (typeof schema.driverEvents.$inferInsert)[] = [];
  const covers: (typeof schema.driverCovers.$inferInsert)[] = [];
  let unmatchedEvents = 0;

  // ── Ride Covers ──
  if (coversPath) {
    const rc = new ExcelJS.Workbook();
    await rc.xlsx.readFile(coversPath);
    for (const r of sheetRows(rc.getWorksheet("COVERS"), /^date$/i)) {
      const driverName = text(r["driver name"]);
      const affectedOn = day(r["day to rescue"]) ?? day(r["date"]);
      const calledOn = day(r["date"]) ?? affectedOn;
      if (!driverName || !affectedOn || !calledOn) continue;
      const driver = findDriver(driverName);
      const rescueName = text(r["rescue driver"]);
      const rescueMdd = normalizeMdd(text(r["mdd"]));
      const rescue = findDriver(rescueName, rescueMdd);
      const pay = Number((text(r["payment"]) ?? "").replace(/[$,\s]/g, ""));
      covers.push({
        workspaceId: ws.id,
        calledOn,
        affectedOn,
        company: (text(r["company"]) ?? "EverDriven").replace(/^EVER\s*DRIVEN$/i, "EverDriven"),
        driverId: driver?.id.startsWith("dry-") ? null : (driver?.id ?? null),
        driverName,
        area: text(r["area"]) ?? driver?.area ?? null,
        reason: text(r["reason"]),
        rescueDriverId: rescue?.id.startsWith("dry-") ? null : (rescue?.id ?? null),
        rescueDriverName: rescueName,
        rescueMdd: rescueMdd ?? rescue?.mdd ?? null,
        payment: Number.isFinite(pay) && pay > 0 ? pay.toFixed(2) : null,
        comments: text(r["confirmed & comments"]),
        status: rescueName ? "covered" : "uncovered",
      });
    }

    const ev = (driverName: string | null, kind: string, body: string, on: string | null, source: string, by?: string | null, mdd?: string | null) => {
      const driver = findDriver(driverName, mdd);
      if (!driver || driver.id.startsWith("dry-")) {
        unmatchedEvents++;
        return;
      }
      events.push({
        workspaceId: ws.id,
        driverId: driver.id,
        kind,
        body,
        occurredAt: new Date(`${on ?? "2026-01-01"}T12:00:00Z`),
        meta: { source: `import:${source}`, ...(by ? { by } : {}) },
      });
    };
    for (const r of sheetRows(rc.getWorksheet("DRIVERS INCIDENTS"), /^date$/i)) {
      const body = [text(r["accidente"]), text(r["damages"]), text(r["on time performance"]), text(r["route name"]) ? `Run: ${text(r["route name"])}` : null]
        .filter(Boolean)
        .join(" · ");
      if (body) ev(text(r["nombre de driver"]), "incident", body, day(r["date"]), "ride-covers", null, normalizeMdd(text(r["mdd"])));
    }
    for (const r of sheetRows(rc.getWorksheet("Camera installation"), /^mdd$/i)) {
      const body = [`Camera (EverDriven): ${text(r["camera status (everdriven)"]) ?? "?"}`, text(r["available date"]), text(r["vehicle model"]), text(r["comments"])]
        .filter(Boolean)
        .join(" · ");
      ev(text(r["driver"]), "compliance", body, day(r["date of contact"]), "ride-covers", text(r["contacted by"]), normalizeMdd(text(r["mdd"])));
    }
    for (const r of sheetRows(rc.getWorksheet("App Usage"), /^number$/i)) {
      const usage = Number(text(r["app usage %"]));
      const body = [`App usage ${Number.isFinite(usage) ? Math.round(usage * 100) + "%" : "?"}`, text(r["comments"])].filter(Boolean).join(" — ");
      ev(text(r["driver name"]), "note", body, null, "ride-covers", text(r["contact"]), normalizeMdd(text(r["mdd"])));
    }
    for (const r of sheetRows(rc.getWorksheet("BAD DRIVERS"), /^driver name$/i)) {
      const body = [`Flagged for removal: ${text(r["reason for removal"]) ?? "no reason given"}`, text(r["equipment return"]), text(r["status"])]
        .filter(Boolean)
        .join(" · ");
      ev(text(r["driver name"]), "note", body, null, "ride-covers");
    }
  }

  // ── SharePoint interactions ──
  if (interactionsPath) {
    const raw = fs.readFileSync(interactionsPath, "utf8").replace(/^﻿/, "");
    const lines = raw.split(/\r?\n/);
    // Quoted multi-line fields: parse the whole file, not line by line.
    const recs: string[][] = [];
    let cur: string[] = [];
    let field = "";
    let q = false;
    const all = lines.join("\n");
    for (let i = 0; i < all.length; i++) {
      const ch = all[i];
      if (q) {
        if (ch === '"' && all[i + 1] === '"') {
          field += '"';
          i++;
        } else if (ch === '"') q = false;
        else field += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") {
        cur.push(field);
        field = "";
      } else if (ch === "\n") {
        cur.push(field);
        recs.push(cur);
        cur = [];
        field = "";
      } else field += ch;
    }
    if (field || cur.length) recs.push([...cur, field]);
    const hdr = recs[0].map((h) => h.trim().toLowerCase());
    const at = (r: string[], h: string) => (r[hdr.indexOf(h)] ?? "").trim();
    for (const r of recs.slice(1)) {
      const name = at(r, "driver's name");
      const desc = at(r, "description")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim();
      if (!name || !desc || /dispatch/i.test(name)) continue;
      const cat = at(r, "category").toLowerCase();
      const kind = cat.includes("incident") ? "incident" : cat.includes("call") ? "call" : "note";
      const sub = at(r, "sub-category").replace(/[[\]"]/g, "").trim();
      const body = [sub && sub !== "Other" ? `${sub}:` : null, desc].filter(Boolean).join(" ");
      const ev = findDriver(name);
      if (!ev || ev.id.startsWith("dry-")) {
        unmatchedEvents++;
        continue;
      }
      events.push({
        workspaceId: ws.id,
        driverId: ev.id,
        kind,
        body,
        occurredAt: new Date(`${day(at(r, "creation date")) ?? day(at(r, "created")) ?? "2026-01-01"}T12:00:00Z`),
        meta: { source: "import:sharepoint", by: at(r, "created by") || undefined, status: at(r, "status") || undefined },
      });
    }
  }

  console.log(`Covers: ${covers.length} (${covers.filter((c) => c.driverId).length} matched to a driver, ${covers.filter((c) => c.rescueDriverId).length} rescues matched)`);
  console.log(`Timeline events: ${events.length} (${unmatchedEvents} skipped — driver not on the roster)`);

  if (DRY) return;

  // Replace what earlier runs of this script created; never touch hand-entered rows.
  await d
    .delete(schema.driverEvents)
    .where(and(eq(schema.driverEvents.workspaceId, ws.id), like(sql`${schema.driverEvents.meta}->>'source'`, "import:%")));
  if (coversPath) {
    await d
      .delete(schema.driverCovers)
      .where(and(eq(schema.driverCovers.workspaceId, ws.id), isNull(schema.driverCovers.createdById)));
  }
  for (let i = 0; i < covers.length; i += 500) await d.insert(schema.driverCovers).values(covers.slice(i, i + 500));
  for (let i = 0; i < events.length; i += 500) await d.insert(schema.driverEvents).values(events.slice(i, i + 500));
  // Attach any already-ingested trips to the drivers that now exist.
  await d.execute(sql`
    update ${schema.trips} t set driver_id = dr.id
    from ${schema.drivers} dr
    where t.workspace_id = ${ws.id} and dr.workspace_id = ${ws.id}
      and t.driver_id is null and t.driver_mdd is not null and t.driver_mdd = dr.mdd`);
  console.log("Done.");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
