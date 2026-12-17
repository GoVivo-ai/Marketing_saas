/**
 * Adds stages.no_answer_after / no_answer_window_hours and, for one workspace,
 * creates its "Never Answer" stage right after the second stage of the ladder
 * ("Attempted to Contact"). Idempotent. Moves no leads: the rule only acts on
 * calls logged from then on.
 *
 * Prints the plan by default; writes only with --apply.
 * Two steps, in this order:
 *   1. BEFORE deploying (the app selects the new columns):
 *      npx tsx scripts/migrate-no-answer-stage.ts --columns-only [--apply]
 *   2. AFTER the deploy is live (older code would take the new stage for a
 *      rung of the ladder and send leads who answered there):
 *      npx tsx scripts/migrate-no-answer-stage.ts --workspace <slug> --calls 6 [--hours 48] [--apply]
 */
process.loadEnvFile(".env.local");

import postgres from "postgres";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const slug = arg("workspace");
  const calls = Number(arg("calls") ?? 6);
  const hours = arg("hours") ? Number(arg("hours")) : null;
  const apply = process.argv.includes("--apply");
  const columnsOnly = process.argv.includes("--columns-only");
  if (!slug && !columnsOnly) throw new Error("--workspace <slug> is required");
  if (!Number.isInteger(calls) || calls < 1) throw new Error("--calls must be a positive integer");
  if (hours != null && (!Number.isInteger(hours) || hours < 1))
    throw new Error("--hours must be a positive integer");

  const sql = postgres(process.env.DATABASE_URL!, { prepare: false });
  const addColumns = async (q: postgres.Sql | postgres.TransactionSql) => {
    await q`alter table stages add column if not exists no_answer_after integer`;
    await q`alter table stages add column if not exists no_answer_window_hours integer`;
  };
  try {
    if (columnsOnly) {
      console.log("stages: no_answer_after, no_answer_window_hours");
      if (!apply) return console.log("Dry run. Add --apply to write.");
      await sql.begin(async (tx) => {
        await tx`set local lock_timeout = '5s'`;
        await addColumns(tx);
      });
      return console.log("Done.");
    }
    const stages = await sql<
      { id: string; workspace_id: string; name: string; kind: string; workable: boolean; parked: boolean; position: number }[]
    >`select s.id, s.workspace_id, s.name, s.kind, s.workable, s.parked, s.position
      from stages s join workspaces w on w.id = s.workspace_id
      where w.slug = ${slug!} order by s.position`;
    const after = stages.filter((s) => s.kind === "open" && s.workable && !s.parked)[1];
    if (!after) throw new Error(`Workspace "${slug}" has no second open stage to place it after`);
    const exists = stages.some((s) => s.name.toLowerCase() === "never answer");
    console.log(
      exists
        ? `${slug}: "Never Answer" already exists — only the columns are ensured`
        : `${slug}: "Never Answer" after "${after.name}" — ${calls} calls, ${hours ? `${hours} h window` : "no time limit"}`,
    );
    if (!apply) return console.log("Dry run. Add --apply to write.");

    await sql.begin(async (tx) => {
      await addColumns(tx);
      if (exists) return;
      await tx`update stages set position = position + 1
        where workspace_id = ${after.workspace_id} and position > ${after.position}`;
      await tx`insert into stages (id, workspace_id, name, color, kind, workable, parked, position, no_answer_after, no_answer_window_hours)
        values (gen_random_uuid()::text, ${after.workspace_id}, 'Never Answer', '#94a3b8', 'open', true, false, ${after.position + 1}, ${calls}, ${hours})`;
    });
    console.log("Done.");
  } finally {
    await sql.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
