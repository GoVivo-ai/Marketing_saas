"use client";

import { useActionState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Webhook, RefreshCw, Trash2, Loader2, Hash, ChevronRight } from "lucide-react";
import {
  generateInboundWebhook,
  saveInboundSlack,
  deleteInboundWebhook,
  type InboundWebhookState,
} from "@/lib/actions/inbound-webhooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopySecret } from "@/components/app/copy-secret";
import { IntegrationHeader, SettingsRow, StatusPill } from "@/components/app/settings/settings-ui";

const initial: InboundWebhookState = {};

/**
 * Settings card: the workspace's inbound lead webhook. An admin generates
 * the URL here and pastes it into the tool that sends leads — no developer
 * in the loop. Regenerating retires the old URL on the spot.
 */
export function InboundWebhookCard({
  workspaceId,
  workspaceName,
  url,
  slackWebhookUrl,
  receivedCount,
  lastReceivedAt,
}: {
  workspaceId: string;
  workspaceName: string;
  /** Full URL, or null when no webhook exists yet. */
  url: string | null;
  slackWebhookUrl: string | null;
  receivedCount: number;
  lastReceivedAt: string | null;
}) {
  const [gen, generate, generating] = useActionState(generateInboundWebhook, initial);
  const [slack, saveSlack, savingSlack] = useActionState(saveInboundSlack, initial);

  const received =
    receivedCount === 0
      ? "Nothing received yet"
      : `${receivedCount} received${
          lastReceivedAt
            ? ` · last ${formatDistanceToNow(new Date(lastReceivedAt), { addSuffix: true })}`
            : ""
        }`;

  return (
    <>
      <IntegrationHeader
        icon={Webhook}
        name="Incoming leads webhook"
        status={
          url ? <StatusPill tone="ok">Active</StatusPill> : <StatusPill tone="off">Not set up</StatusPill>
        }
        description={`Anything posted to this URL becomes a lead for ${workspaceName}: a website form, a hiring portal, Zapier. New leads land in the first pipeline stage.`}
        action={
          url ? undefined : (
            <form action={generate}>
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <Button type="submit" size="sm" disabled={generating}>
                {generating ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Webhook className="mr-1 h-3.5 w-3.5" />
                )}
                Generate URL
              </Button>
            </form>
          )
        }
      />
      {!url && gen.error && <p className="px-5 py-3 text-sm text-destructive">{gen.error}</p>}

      {url && (
        <SettingsRow
          label="Webhook URL"
          description={
            <span className="inline-flex items-center gap-1">
              <Hash className="h-3 w-3" />
              {received}
            </span>
          }
        >
          <div className="space-y-2.5">
            <CopySecret value={url} label="Webhook URL" className="w-full" />
            <div className="flex flex-wrap items-center gap-1.5">
              <form action={generate}>
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <Button type="submit" variant="outline" size="sm" disabled={generating}>
                  {generating ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1 h-3.5 w-3.5" />
                  )}
                  Regenerate
                </Button>
              </form>
              <form action={deleteInboundWebhook}>
                <input type="hidden" name="workspaceId" value={workspaceId} />
                <Button type="submit" variant="ghost" size="sm" className="text-destructive hover:text-destructive">
                  <Trash2 className="mr-1 h-3.5 w-3.5" />
                  Remove
                </Button>
              </form>
            </div>
            <p className="text-xs text-muted-foreground">
              Regenerating or removing stops the old URL immediately.
            </p>
            {gen.error && <p className="text-sm text-destructive">{gen.error}</p>}
            {gen.success && <p className="text-sm text-success">{gen.success}</p>}
          </div>
        </SettingsRow>
      )}

      {url && (
        <SettingsRow
          label={
            <span className="flex items-center gap-2">
              Slack notifications
              {slackWebhookUrl ? (
                <StatusPill tone="ok">On</StatusPill>
              ) : (
                <StatusPill tone="off">Off</StatusPill>
              )}
            </span>
          }
          description="In Slack: Apps → Incoming Webhooks → pick the channel → paste the URL. Leave it empty to turn notifications off."
        >
          <form action={saveSlack} className="space-y-2">
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <div className="flex flex-wrap items-center gap-2">
              <Input
                name="slackWebhookUrl"
                defaultValue={slackWebhookUrl ?? ""}
                placeholder="https://hooks.slack.com/services/…"
                className="min-w-0 flex-1 basis-60 font-mono text-xs"
              />
              <Button type="submit" size="sm" variant="outline" disabled={savingSlack}>
                {savingSlack && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
                Save
              </Button>
            </div>
            {slack.error && <p className="text-sm text-destructive">{slack.error}</p>}
            {slack.success && <p className="text-sm text-success">{slack.success}</p>}
          </form>
        </SettingsRow>
      )}

      <details className="group px-5 py-3.5 text-sm">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground transition-colors duration-150 select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRight className="h-4 w-4 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-open:rotate-90" />
          What to send
        </summary>
        <div className="mt-3 space-y-2 pl-5.5 text-muted-foreground">
          <p>
            POST a JSON object. These fields fill the lead: <code>first_name</code>,{" "}
            <code>last_name</code> (or <code>name</code>), <code>email</code>,{" "}
            <code>phone</code>, <code>city</code>, <code>state</code>, and{" "}
            <code>id</code> to avoid duplicates on retries. Any other field is
            kept as a form answer on the lead — links (a resume, a LinkedIn
            profile) become clickable.
          </p>
          <p>
            An envelope <code>{"{ \"event\": \"application.created\", \"data\": { … } }"}</code>{" "}
            works too; other events are acknowledged and ignored.
          </p>
          <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs text-foreground">
{`curl -X POST ${url ?? "<webhook url>"} \\
  -H "Content-Type: application/json" \\
  -d '{"id":"123","first_name":"Ana","last_name":"Ruiz","email":"ana@example.com","phone":"+13055550100","role":"Sales Representative"}'`}
          </pre>
        </div>
      </details>
    </>
  );
}
