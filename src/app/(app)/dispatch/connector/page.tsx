import { formatDistanceToNowStrict } from "date-fns";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { currentUser, isPlatformAdmin } from "@/lib/permissions";
import { agentStateLabel } from "@/lib/dispatch/connector";
import { getConnectorState, getRecentSyncs } from "@/lib/dispatch/connector-data";
import type { PortalSyncResult } from "@/lib/db/schema";
import { AlertsForm, IssueTokenButton, ScheduleForm } from "@/components/app/dispatch/connector-setup";
import { PortalRefresh } from "@/components/app/dispatch/portal-refresh";
import { DATASETS, DATASET_NAMES } from "@/lib/dispatch/portal-data";

export const dynamic = "force-dynamic";

function resultLine(r: PortalSyncResult | null) {
  if (!r) return "—";
  if (r.unchanged) return "No changes";
  return [
    `${r.parsed} runs`,
    r.inserted ? `${r.inserted} new` : null,
    r.statusChanges ? `${r.statusChanges} changed` : null,
    r.declined ? `${r.declined} declined` : null,
    r.removed ? `${r.removed} removed` : null,
    r.newDrivers ? `${r.newDrivers} new drivers` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const STATUS_TONE: Record<string, string> = {
  done: "text-emerald-700 dark:text-emerald-400",
  failed: "text-red-700 dark:text-red-400",
  running: "text-sky-700 dark:text-sky-400",
  pending: "text-muted-foreground",
};

export default async function ConnectorPage() {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const [state, syncs, user] = await Promise.all([
    getConnectorState(active.id),
    getRecentSyncs(active.id),
    currentUser(),
  ]);
  const canManage = isPlatformAdmin(user?.role);
  // The address the connector must call: this deployment's own (a branch preview has its own URL).
  const appUrl =
    process.env.VERCEL_ENV === "preview" && process.env.VERCEL_BRANCH_URL
      ? `https://${process.env.VERCEL_BRANCH_URL}`
      : (process.env.NEXT_PUBLIC_APP_URL ?? "https://platform.govivo.ai");

  if (!state) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Connect the EverDriven portal</CardTitle>
          <CardDescription className="max-w-2xl">
            EverDriven has no API and blocks cloud servers, so a small connector on a Vivo machine downloads the
            &ldquo;all runs&rdquo; file and sends it here. Setting it up gives you a token for that machine; the schedule
            is then managed from this page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canManage ? (
            <IssueTokenButton hasToken={false} appUrl={appUrl} />
          ) : (
            <p className="text-sm text-muted-foreground">Ask a Vivo admin to set it up.</p>
          )}
        </CardContent>
      </Card>
    );
  }

  // Times in the client's zone (the server runs in UTC on Vercel).
  const when = new Intl.DateTimeFormat("en-US", {
    timeZone: state.timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const healthy = state.online && state.enabled && (state.agentState === "ok" || state.agentState === null);
  const health = !state.enabled
    ? { tone: "bg-muted-foreground", text: "Paused" }
    : !state.online
      ? { tone: "bg-amber-500", text: "Offline" }
      : healthy
        ? { tone: "bg-emerald-500", text: "Online" }
        : { tone: "bg-amber-500", text: agentStateLabel(state.agentState) };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-5">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span className={cn("h-2.5 w-2.5 rounded-full", health.tone)} />
                  EverDriven connector · {health.text}
                </CardTitle>
                <CardDescription>
                  {state.lastSeenAt
                    ? `Last heard from ${formatDistanceToNowStrict(state.lastSeenAt, { addSuffix: true })}`
                    : "It hasn't contacted Martech yet — start it with the token."}
                  {state.agentVersion ? ` · v${state.agentVersion}` : ""}
                </CardDescription>
              </div>
              <PortalRefresh
                state={{
                  configured: true,
                  enabled: state.enabled,
                  online: state.online,
                  agentState: state.agentState,
                  lastCheckedAt: state.lastCheckedAt?.toISOString() ?? null,
                  inFlightId: state.inFlightId,
                }}
              />
            </div>
          </CardHeader>
          {state.agentState && state.agentState !== "ok" && (
            <CardContent>
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                <p className="font-medium">{agentStateLabel(state.agentState)}</p>
                {state.agentState === "login_required" ? (
                  <p className="mt-1 text-xs">
                    Someone has to sign in to the portal once on the connector machine (login mode); downloads resume
                    by themselves after that.
                  </p>
                ) : (
                  state.agentError && <p className="mt-1 text-xs">{state.agentError}</p>
                )}
              </div>
            </CardContent>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Portal data</CardTitle>
            <CardDescription>
              Read from the portal&apos;s own API with the same session, inside the schedule window. Connector v2.1 or later.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {DATASET_NAMES.map((name) => {
                const d = state.datasets[name] ?? {};
                return (
                  <li key={name} className="flex flex-wrap items-start justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="font-medium">{DATASETS[name].label}</p>
                      <p className="text-xs text-muted-foreground">
                        {DATASETS[name].description} Every {DATASETS[name].minutes >= 60 ? `${DATASETS[name].minutes / 60} h` : `${DATASETS[name].minutes} min`}.
                      </p>
                      {d.error && <p className="text-xs text-red-700 dark:text-red-400">{d.error}</p>}
                    </div>
                    <span className="text-right text-xs text-muted-foreground tabular-nums">
                      {d.deliveredAt ? (
                        <>
                          {d.count ?? 0} items
                          <br />
                          {formatDistanceToNowStrict(new Date(d.deliveredAt), { addSuffix: true })}
                        </>
                      ) : (
                        "Not read yet"
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent downloads</CardTitle>
            <CardDescription>Automatic and on request, newest first.</CardDescription>
          </CardHeader>
          <CardContent>
            {syncs.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead className="text-right">Took</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {syncs.map((s) => {
                    const took =
                      s.startedAt && s.finishedAt
                        ? Math.max(1, Math.round((s.finishedAt.getTime() - s.startedAt.getTime()) / 1000))
                        : null;
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="text-xs whitespace-nowrap tabular-nums">
                          {when.format(s.requestedAt)}
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap">
                          {s.trigger === "manual" ? `Refresh · ${s.requestedBy ?? "someone"}` : "Schedule"}
                        </TableCell>
                        <TableCell className={cn("max-w-md text-xs", STATUS_TONE[s.status])}>
                          {s.status === "done"
                            ? resultLine(s.result)
                            : s.status === "failed"
                              ? (s.error ?? "Failed")
                              : s.status === "running"
                                ? "Downloading…"
                                : "Waiting for the connector…"}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          {took ? `${took} s` : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">No downloads yet.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-5">
        <Card>
          <CardHeader>
            <CardTitle>Schedule</CardTitle>
            <CardDescription>When the connector downloads by itself. Refresh works at any hour.</CardDescription>
          </CardHeader>
          <CardContent>
            <ScheduleForm
              enabled={state.enabled}
              intervalMinutes={state.intervalMinutes}
              windowStartHour={state.windowStartHour}
              windowEndHour={state.windowEndHour}
              timezone={state.timezone}
              canManage={canManage}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Alerts</CardTitle>
            <CardDescription>
              A Slack message (to a channel or to one person) when the portal sign-in expires, the portal page changes or the connector goes offline for
              15 minutes, and another when it works again.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AlertsForm to={state.alertsTo} canManage={canManage} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Token</CardTitle>
            <CardDescription>
              The connector&apos;s only credential; it identifies this client. Ends in{" "}
              <span className="font-mono">{state.tokenPreview}</span>.
            </CardDescription>
          </CardHeader>
          {canManage && (
            <CardContent>
              <IssueTokenButton hasToken appUrl={appUrl} />
            </CardContent>
          )}
        </Card>
      </div>
    </div>
  );
}
