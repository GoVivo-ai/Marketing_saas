import { formatDistanceToNowStrict } from "date-fns";
import { getWorkspaceContext } from "@/lib/data";
import { currentUser, isPlatformAdmin } from "@/lib/permissions";
import { getLineCandidates, getMessagingSetup, tickIsStale } from "@/lib/dispatch/messaging/data";
import { getAutomationCounts, getFlowContext, getFlows } from "@/lib/dispatch/messaging/flow-data";
import { AutomationsHome } from "@/components/app/dispatch/automations/automations-home";

export const dynamic = "force-dynamic";

export default async function AutomationsPage({ searchParams }: { searchParams: Promise<{ open?: string }> }) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const [setup, lines, flows, ctx, counts, user] = await Promise.all([
    getMessagingSetup(active.id),
    getLineCandidates(),
    getFlows(active.id),
    getFlowContext(active.id),
    getAutomationCounts(active.id),
    currentUser(),
  ]);
  const anyOn = Object.values(setup.features).some((m) => m !== "off") || flows.some((f) => f.mode !== "off");
  const problem =
    setup.lastTickError ??
    (anyOn && setup.lastTickAt && tickIsStale(setup.lastTickAt)
      ? `Automations last checked ${formatDistanceToNowStrict(setup.lastTickAt, { addSuffix: true })}; they should check every minute.`
      : null);

  return (
    <AutomationsHome
      canManage={isPlatformAdmin(user?.role)}
      senderUserId={setup.senderUserId}
      sender={setup.sender ? { phone: setup.sender.phone, name: setup.sender.name, connected: setup.sender.connected } : null}
      lines={lines}
      features={setup.features}
      settings={setup.settings}
      templates={setup.templates}
      flows={flows}
      counts={counts}
      areas={ctx.areas}
      status={{
        lastRun: setup.lastTickAt ? formatDistanceToNowStrict(setup.lastTickAt, { addSuffix: true }) : null,
        problem,
      }}
      initialOpen={sp.open ?? null}
    />
  );
}
