import { getWorkspaceContext } from "@/lib/data";
import { currentUser, isPlatformAdmin } from "@/lib/permissions";
import { getFlowContext, getFlows } from "@/lib/dispatch/messaging/flow-data";
import { FlowBuilder } from "@/components/app/dispatch/messaging/flow-builder";

export const dynamic = "force-dynamic";

export default async function FlowsPage() {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const [flows, ctx, user] = await Promise.all([getFlows(active.id), getFlowContext(active.id), currentUser()]);
  const canManage = isPlatformAdmin(user?.role);
  return (
    <div className="space-y-4">
      {!canManage && <p className="text-sm text-muted-foreground">Only Vivo admins can change automations.</p>}
      <FlowBuilder flows={flows} canManage={canManage} areas={ctx.areas} inboxOn={ctx.inboxOn} hasTeamChat={ctx.hasTeamChat} />
    </div>
  );
}
