"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getWorkspaceContext } from "@/lib/data";
import { canUseDispatch, currentUser, isPlatformAdmin } from "@/lib/permissions";
import { isDemoSession, DEMO_BLOCKED_MSG } from "@/lib/demo";
import { FEATURE_MODES, type FeatureMode } from "@/lib/dispatch/messaging/config";
import { flowProblems, readDefinition, type FlowDefinition } from "@/lib/dispatch/messaging/flows";
import { getFlowActivity, previewFlowDefinition, type FlowPreview } from "@/lib/dispatch/messaging/flow-data";

type Fail = { ok: false; message: string };
export type FlowResult = { ok: true; id?: string } | Fail;

async function guard(opts: { manage?: boolean } = {}): Promise<{ ok: true; workspaceId: string; userId: string } | Fail> {
  if (await isDemoSession()) return { ok: false, message: DEMO_BLOCKED_MSG };
  const u = await currentUser();
  if (!u) return { ok: false, message: "Sign in again." };
  const { active } = await getWorkspaceContext();
  if (!active) return { ok: false, message: "No workspace selected." };
  if (!(await canUseDispatch(active.id))) return { ok: false, message: "You don't have access to Dispatch." };
  // Same rule as the built-in automations: what texts drivers on its own is Vivo's call.
  if (opts.manage && !isPlatformAdmin(u.role)) return { ok: false, message: "Only Vivo admins can change automations." };
  return { ok: true, workspaceId: active.id, userId: u.id };
}

const revalidate = () => revalidatePath("/dispatch/automations", "layout");

export async function saveFlow(input: {
  id?: string | null;
  name: string;
  mode: FeatureMode;
  definition: FlowDefinition;
}): Promise<FlowResult> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  const name = input.name.trim().slice(0, 120);
  if (!name) return { ok: false, message: "Give the flow a name." };
  const mode: FeatureMode = FEATURE_MODES.includes(input.mode) ? input.mode : "off";
  const def = readDefinition(input.definition as never);
  const problems = flowProblems(def);
  if (mode !== "off" && problems.length) return { ok: false, message: problems[0] };
  const values = {
    name,
    mode,
    trigger: def.trigger as unknown as Record<string, unknown>,
    conditions: def.conditions as unknown as Record<string, unknown>,
    actions: def.actions as unknown as Record<string, unknown>[],
    cooldownMinutes: def.cooldownMinutes,
    updatedById: g.userId,
    updatedAt: new Date(),
  };
  // The engine ticks workspaces from their messaging row: make sure there is one.
  await db().insert(schema.dispatchMessaging).values({ workspaceId: g.workspaceId }).onConflictDoNothing();
  if (input.id) {
    const [row] = await db()
      .update(schema.dispatchFlows)
      .set(values)
      .where(and(eq(schema.dispatchFlows.id, input.id), eq(schema.dispatchFlows.workspaceId, g.workspaceId)))
      .returning({ id: schema.dispatchFlows.id });
    if (!row) return { ok: false, message: "That flow is gone." };
    revalidate();
    return { ok: true, id: row.id };
  }
  const [row] = await db()
    .insert(schema.dispatchFlows)
    .values({ ...values, workspaceId: g.workspaceId, createdById: g.userId })
    .returning({ id: schema.dispatchFlows.id });
  revalidate();
  return { ok: true, id: row.id };
}

export async function setFlowMode(id: string, mode: FeatureMode): Promise<FlowResult> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  if (!FEATURE_MODES.includes(mode)) return { ok: false, message: "Unknown mode." };
  const [row] = await db()
    .select()
    .from(schema.dispatchFlows)
    .where(and(eq(schema.dispatchFlows.id, id), eq(schema.dispatchFlows.workspaceId, g.workspaceId)));
  if (!row) return { ok: false, message: "That flow is gone." };
  const problems = flowProblems(readDefinition(row));
  if (mode !== "off" && problems.length) return { ok: false, message: problems[0] };
  await db()
    .update(schema.dispatchFlows)
    .set({ mode, updatedById: g.userId, updatedAt: new Date() })
    .where(eq(schema.dispatchFlows.id, id));
  revalidate();
  return { ok: true, id };
}

export async function deleteFlow(id: string): Promise<FlowResult> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  // Messages it already queued are skipped by the outbox: a deleted flow counts as off.
  await db().delete(schema.dispatchFlows).where(and(eq(schema.dispatchFlows.id, id), eq(schema.dispatchFlows.workspaceId, g.workspaceId)));
  revalidate();
  return { ok: true };
}

export async function previewFlow(definition: FlowDefinition): Promise<{ ok: true; preview: FlowPreview } | Fail> {
  const g = await guard();
  if (!g.ok) return g;
  return { ok: true, preview: await previewFlowDefinition(g.workspaceId, readDefinition(definition as never)) };
}

export async function flowActivity(id: string) {
  const g = await guard();
  if (!g.ok) return [];
  return getFlowActivity(g.workspaceId, id);
}
