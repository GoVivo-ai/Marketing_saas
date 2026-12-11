import { formatDistanceToNowStrict } from "date-fns";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { currentUser, isPlatformAdmin } from "@/lib/permissions";
import { displayPhone } from "@/lib/dispatch/normalize";
import { getLineCandidates, getMessagingSetup, tickIsStale } from "@/lib/dispatch/messaging/data";
import { AutomationsForm } from "@/components/app/dispatch/messaging/automations-form";

export const dynamic = "force-dynamic";

export default async function AutomationsPage() {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const [setup, lines, user] = await Promise.all([getMessagingSetup(active.id), getLineCandidates(), currentUser()]);
  const canManage = isPlatformAdmin(user?.role);
  const anyOn = Object.values(setup.features).some((m) => m !== "off");
  const stale = anyOn && tickIsStale(setup.lastTickAt);
  const tone = !anyOn
    ? "bg-muted-foreground"
    : setup.lastTickError || stale
      ? "bg-amber-500"
      : "bg-emerald-500";
  const summary = setup.lastTickSummary
    ? Object.entries(setup.lastTickSummary)
        .map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`)
        .join(" · ")
    : null;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <span className={cn("h-2.5 w-2.5 rounded-full", tone)} />
            {anyOn ? "Driver messaging is running" : "Driver messaging is off"}
          </CardTitle>
          <CardDescription className="space-y-1">
            <span className="block">
              {setup.sender
                ? `Line ${displayPhone(setup.sender.phone)} (${setup.sender.name})${setup.sender.connected ? "" : " — not connected to RingCentral"}.`
                : "No sending line yet."}{" "}
              {setup.lastTickAt
                ? `Last run ${formatDistanceToNowStrict(setup.lastTickAt, { addSuffix: true })}${summary ? `: ${summary}` : ""}.`
                : anyOn
                  ? "It hasn't run yet."
                  : ""}
            </span>
            {stale && setup.lastTickAt && (
              <span className="block text-amber-700 dark:text-amber-400">It should run every minute — check the scheduler.</span>
            )}
            {setup.lastTickError && (
              <span className="block whitespace-pre-line text-amber-700 dark:text-amber-400">{setup.lastTickError}</span>
            )}
          </CardDescription>
        </CardHeader>
      </Card>
      {!canManage && (
        <p className="text-sm text-muted-foreground">Only Vivo admins can change these settings.</p>
      )}
      <AutomationsForm
        canManage={canManage}
        senderUserId={setup.senderUserId}
        lines={lines}
        features={setup.features}
        settings={setup.settings}
        templates={setup.templates}
      />
    </div>
  );
}
