import { formatDistanceToNow } from "date-fns";
import { RefreshCw, Unplug } from "lucide-react";
import { db, schema, isDatabaseConfigured } from "@/lib/db";
import { InboundWebhookCard } from "@/components/app/inbound-webhook-card";
import { getInboundWebhook, inboundWebhookUrl } from "@/lib/inbound-leads";
import { headers } from "next/headers";
import { getWorkspaceContext } from "@/lib/data";
import { canManageWorkspace, requireFullAccess } from "@/lib/permissions";
import { metaConnector } from "@/lib/integrations/meta";
import {
  getWorkspaceMetaToken,
  getWorkspaceMetaApp,
  getWorkspaceAnthropicKeyPreview,
  getSecretPreview,
} from "@/lib/settings";
import { savePlatformSecret } from "@/lib/actions/settings";
import { isPlatformAdmin } from "@/lib/permissions";
import { auth } from "@/lib/auth";
import {
  connectMetaAccount,
  disconnectConnection,
  syncConnectionNow,
  saveWorkspaceMetaToken,
  saveWorkspaceMetaApp,
  saveWorkspaceAiKey,
} from "@/lib/actions/connections";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/app/submit-button";
import { SyncAlexYahButton } from "@/components/app/sync-alexyah-button";
import {
  SecretPreview,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  StatusPill,
} from "@/components/app/settings/settings-ui";

export const dynamic = "force-dynamic";
// The hiring-portal "Sync now" action runs a full backfill on its first use.
export const maxDuration = 300;

const upcomingPlatforms = [
  { name: "Google Ads", description: "Search, Display, YouTube and Performance Max", detail: "Phase 2" },
  { name: "TikTok Ads", description: "TikTok campaign performance and lead forms", detail: "Phase 3" },
  { name: "LinkedIn Ads", description: "B2B campaigns and Lead Gen Forms", detail: "Phase 3" },
];

/** Public origin of the app, from env or the current request. */
async function publicAppBase() {
  const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");
  if (base) return base;
  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? "http";
  return `${proto}://${h.get("host") ?? "localhost:3000"}`;
}

/** Settings → Connections: per-client credentials and lead sources. */
export default async function ConnectionsPage() {
  // Each client has its own credentials; the page works in the context of the
  // selected client (from the workspace switcher).
  const { active } = await getWorkspaceContext();
  await requireFullAccess(active?.id);
  const canManage = active ? await canManageWorkspace(active.id) : false;

  if (!canManage) {
    return (
      <SettingsPageHeader
        title="Connections"
        description="Connections are managed by your organization's admin. Ask them to connect or change an ad account."
      />
    );
  }


  // The workspace's inbound lead webhook, shown as the full URL to paste.
  const inbound = isDatabaseConfigured() && active ? await getInboundWebhook(active.id) : null;
  const appBase = await publicAppBase();

  const metaToken =
    isDatabaseConfigured() && active
      ? await getWorkspaceMetaToken(active.id)
      : null;
  const metaPreview = metaToken ? `••••••${metaToken.slice(-4)}` : null;
  const metaApp =
    isDatabaseConfigured() && active
      ? await getWorkspaceMetaApp(active.id)
      : { appId: null, appSecret: null };
  const metaAppSecretPreview = metaApp.appSecret
    ? `••••••${metaApp.appSecret.slice(-4)}`
    : null;
  const aiPreview =
    isDatabaseConfigured() && active
      ? await getWorkspaceAnthropicKeyPreview(active.id)
      : null;
  // Agency-wide OpenAI key (bulk lead scoring runs on it when present).
  const session = await auth();
  const platformAdmin = isPlatformAdmin(
    (session?.user as { role?: string } | undefined)?.role,
  );
  const openaiPreview =
    isDatabaseConfigured() && platformAdmin
      ? await getSecretPreview("openai_api_key")
      : null;
  const alexyahPreview =
    isDatabaseConfigured() && platformAdmin
      ? await getSecretPreview("alexyah_api_key")
      : null;
  const ready = isDatabaseConfigured() && Boolean(metaToken);
  let accounts: { externalId: string; name: string; currency: string }[] = [];
  let accountsError: string | null = null;
  let workspaces: { id: string; name: string }[] = [];
  let connections: {
    id: string;
    accountId: string;
    accountName: string | null;
    workspaceId: string;
    status: string;
    lastSyncedAt: Date | null;
  }[] = [];

  if (ready) {
    try {
      [accounts, workspaces, connections] = await Promise.all([
        metaConnector.listAccounts({
          accessToken: metaToken!,
          accountId: "",
        }),
        db()
          .select({ id: schema.workspaces.id, name: schema.workspaces.name })
          .from(schema.workspaces),
        db()
          .select({
            id: schema.connections.id,
            accountId: schema.connections.accountId,
            accountName: schema.connections.accountName,
            workspaceId: schema.connections.workspaceId,
            status: schema.connections.status,
            lastSyncedAt: schema.connections.lastSyncedAt,
          })
          .from(schema.connections),
      ]);
    } catch (err) {
      accountsError = err instanceof Error ? err.message : String(err);
    }
  }

  const workspaceName = new Map(workspaces.map((w) => [w.id, w.name]));
  // Group every active connection by account.
  const connectionsByAccount = new Map<string, typeof connections>();
  for (const c of connections) {
    if (c.status !== "active") continue;
    const list = connectionsByAccount.get(c.accountId) ?? [];
    list.push(c);
    connectionsByAccount.set(c.accountId, list);
  }

  // Surface accounts that are linked in our DB but no longer returned by the
  // Meta API (the partner share was removed) so the connection isn't invisible.
  const liveIds = new Set(accounts.map((a) => a.externalId));
  const orphanAccounts = [...connectionsByAccount.entries()]
    .filter(([id]) => !liveIds.has(id))
    .map(([id, conns]) => ({
      externalId: id,
      name: conns[0].accountName ?? id,
      currency: null as string | null,
      live: false,
    }));
  const displayAccounts = [
    ...accounts.map((a) => ({ ...a, currency: a.currency as string | null, live: true })),
    ...orphanAccounts,
  ];

  // Always scoped to the selected client: only this client's accounts plus
  // unlinked ones (so they can still be assigned to it).
  const filtering = Boolean(active);
  const visibleAccounts = filtering
    ? displayAccounts.filter((acc) => {
        const conns = connectionsByAccount.get(acc.externalId) ?? [];
        if (conns.length === 0) return true; // unlinked → assignable
        return conns.some((c) => c.workspaceId === active!.id);
      })
    : displayAccounts;

  const metaStatus = !metaToken ? (
    <StatusPill tone="off">Not set up</StatusPill>
  ) : accountsError ? (
    <StatusPill tone="error">Can&apos;t reach Meta</StatusPill>
  ) : (
    <StatusPill tone="ok">Connected</StatusPill>
  );

  return (
    <>
      <SettingsPageHeader
        title="Connections"
        description={
          <>
            Where <span className="font-medium text-foreground">{active?.name}</span>&apos;s
            leads and ad data come from. Every credential is encrypted at rest.
          </>
        }
      />

      {active && (
        <SettingsSection
          title="Lead sources"
          description="Leads that arrive from outside Meta: forms, hiring portals, Zapier."
        >
          <InboundWebhookCard
            workspaceId={active.id}
            workspaceName={active.name}
            url={inbound ? inboundWebhookUrl(appBase, inbound.token) : null}
            slackWebhookUrl={inbound?.slackWebhookUrl ?? null}
            receivedCount={inbound?.receivedCount ?? 0}
            lastReceivedAt={inbound?.lastReceivedAt?.toISOString() ?? null}
          />
        </SettingsSection>
      )}

      {active && (
        <SettingsSection
          title="Meta"
          description="Campaign performance and lead-form leads, through this client's own system-user token."
          aside={metaStatus}
        >
          <SecretRow
            label="System-user token"
            description={`Lists and syncs only ${active.name}'s ad accounts.`}
            preview={metaPreview}
            required
          >
            <form action={saveWorkspaceMetaToken} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="workspaceId" value={active.id} />
              <Input
                name="value"
                type="password"
                placeholder={metaPreview ? "Paste a new token to replace it" : "EAA…"}
                className="min-w-0 flex-1 basis-56"
                required
              />
              <Button size="sm" type="submit" variant={metaPreview ? "outline" : "default"}>
                {metaPreview ? "Replace" : "Save"}
              </Button>
            </form>
          </SecretRow>
          <SecretRow
            label="Meta app"
            description="Real-time lead delivery: the leadgen webhook is verified with the app secret."
            preview={metaApp.appId ? `${metaApp.appId} · ${metaAppSecretPreview ?? "no secret"}` : null}
          >
            <form action={saveWorkspaceMetaApp} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="workspaceId" value={active.id} />
              <Input
                name="appId"
                placeholder="App ID"
                defaultValue={metaApp.appId ?? ""}
                className="w-36"
                required
              />
              <Input
                name="appSecret"
                type="password"
                placeholder={metaAppSecretPreview ? "New app secret" : "App secret"}
                className="min-w-0 flex-1 basis-40"
                required
              />
              <Button size="sm" type="submit" variant={metaApp.appId ? "outline" : "default"}>
                {metaApp.appId ? "Replace" : "Save"}
              </Button>
            </form>
          </SecretRow>

          <div className="px-5 py-4">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium">Ad accounts</p>
              <p className="text-[13px] text-muted-foreground">
                The account (and its Page, for leads) must be assigned to the token&apos;s
                system user.
              </p>
            </div>

            {!ready && (
              <EmptyNote>Save the system-user token above to list {active.name}&apos;s ad accounts.</EmptyNote>
            )}
            {accountsError && (
              <p className="rounded-lg bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                Could not reach the Meta API: {accountsError}
              </p>
            )}
            {ready && !accountsError && displayAccounts.length === 0 && (
              <EmptyNote>
                No ad accounts visible yet. Assign them to the system user in GoVivo&apos;s
                Business settings.
              </EmptyNote>
            )}
            {ready && !accountsError && displayAccounts.length > 0 && visibleAccounts.length === 0 && (
              <EmptyNote>
                No ad accounts linked to {active.name} yet. Once its account is shared with the
                GoVivo system user it shows up here to connect.
              </EmptyNote>
            )}

            {visibleAccounts.length > 0 && (
              <ul className="divide-y rounded-lg ring-1 ring-foreground/10">
                {visibleAccounts.map((account) => {
                  const conns = connectionsByAccount.get(account.externalId) ?? [];
                  return (
                    <li key={account.externalId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="truncate text-sm font-medium">{account.name}</p>
                        <p className="font-mono text-xs text-muted-foreground">
                          {account.externalId}
                          {account.currency ? ` · ${account.currency}` : ""}
                        </p>
                      </div>

                      {account.live === false && (
                        <StatusPill tone="error" className="max-w-full">
                          <span title="Re-share this ad account with the GoVivo system user in Meta Business Manager.">
                            Not visible in Meta — re-share it
                          </span>
                        </StatusPill>
                      )}

                      {/* An account is linked to exactly one client. Existing
                          links still render, so a wrong one can be undone. */}
                      {conns.map((conn) => (
                        <div key={conn.id} className="flex flex-wrap items-center gap-2">
                          <StatusPill tone="ok">{workspaceName.get(conn.workspaceId) ?? "Connected"}</StatusPill>
                          <span className="text-xs text-muted-foreground">
                            {conn.lastSyncedAt
                              ? `synced ${formatDistanceToNow(conn.lastSyncedAt, { addSuffix: true })}`
                              : "never synced"}
                          </span>
                          <form action={syncConnectionNow}>
                            <input type="hidden" name="connectionId" value={conn.id} />
                            <SubmitButton
                              variant="outline"
                              pendingText="Syncing…"
                              icon={<RefreshCw className="mr-1 h-3.5 w-3.5" />}
                            >
                              Sync now
                            </SubmitButton>
                          </form>
                          <form action={disconnectConnection}>
                            <input type="hidden" name="connectionId" value={conn.id} />
                            <Button variant="ghost" size="sm" type="submit" className="text-muted-foreground">
                              <Unplug className="mr-1 h-3.5 w-3.5" />
                              Disconnect
                            </Button>
                          </form>
                        </div>
                      ))}

                      {/* Assign to a client only while unlinked; to move it,
                          disconnect it first. */}
                      {conns.length === 0 && account.live !== false && (
                        <form action={connectMetaAccount} className="flex flex-wrap items-center gap-2">
                          <input type="hidden" name="accountId" value={account.externalId} />
                          <input type="hidden" name="accountName" value={account.name} />
                          {filtering && active ? (
                            <>
                              <input type="hidden" name="workspaceId" value={active.id} />
                              <SubmitButton pendingText="Connecting…">Connect to {active.name}</SubmitButton>
                            </>
                          ) : (
                            <>
                              <select
                                name="workspaceId"
                                required
                                className="h-8 rounded-lg border bg-background px-2 text-sm"
                                defaultValue=""
                              >
                                <option value="" disabled>
                                  Assign to workspace…
                                </option>
                                {workspaces.map((w) => (
                                  <option key={w.id} value={w.id}>
                                    {w.name}
                                  </option>
                                ))}
                              </select>
                              <SubmitButton pendingText="Connecting…">Connect</SubmitButton>
                            </>
                          )}
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </SettingsSection>
      )}

      {active && (
        <SettingsSection
          title="AI"
          description="Lead scoring and AI insights."
        >
          <SecretRow
            label="Anthropic API key"
            description={`${active.name}'s own key: scores its leads and writes its insights.`}
            preview={aiPreview}
            required
          >
            <form action={saveWorkspaceAiKey} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="workspaceId" value={active.id} />
              <Input
                name="value"
                type="password"
                placeholder={aiPreview ? "Paste a new key to replace it" : "sk-ant-…"}
                className="min-w-0 flex-1 basis-56"
                required
              />
              <Button size="sm" type="submit" variant={aiPreview ? "outline" : "default"}>
                {aiPreview ? "Replace" : "Save"}
              </Button>
            </form>
          </SecretRow>
          {platformAdmin && (
            <SecretRow
              label="OpenAI API key"
              description="When set, bulk lead scoring for every client runs on it (gpt-5-mini)."
              preview={openaiPreview}
              scope="Agency-wide"
            >
              <form action={savePlatformSecret} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="key" value="openai_api_key" />
                <Input
                  name="value"
                  type="password"
                  placeholder={openaiPreview ? "Paste a new key to replace it" : "sk-…"}
                  className="min-w-0 flex-1 basis-56"
                  required
                />
                <Button size="sm" type="submit" variant={openaiPreview ? "outline" : "default"}>
                  {openaiPreview ? "Replace" : "Save"}
                </Button>
              </form>
            </SecretRow>
          )}
        </SettingsSection>
      )}

      {platformAdmin && (
        <SettingsSection
          title="Hiring portal"
          description="Driver applications from the hiring portal, pulled into the pipeline every night."
        >
          {/* Stored under its legacy key; the label is generic on purpose. */}
          <SecretRow
            label="Portal API key"
            description="The portal's integrations key. Sync now pulls the latest applications without waiting for the night run."
            preview={alexyahPreview}
            scope="Agency-wide"
          >
            <div className="flex flex-wrap items-center gap-2">
              <form action={savePlatformSecret} className="flex min-w-0 flex-1 basis-56 items-center gap-2">
                <input type="hidden" name="key" value="alexyah_api_key" />
                <Input
                  name="value"
                  type="password"
                  placeholder={alexyahPreview ? "Paste a new key to replace it" : "INTEGRATIONS_API_KEY"}
                  className="min-w-0 flex-1"
                  required
                />
                <Button size="sm" type="submit" variant={alexyahPreview ? "outline" : "default"}>
                  {alexyahPreview ? "Replace" : "Save"}
                </Button>
              </form>
              <SyncAlexYahButton disabled={!alexyahPreview} />
            </div>
          </SecretRow>
        </SettingsSection>
      )}

      <SettingsSection title="Coming next" description="Ad platforms on the roadmap.">
        <ul className="divide-y">
          {upcomingPlatforms.map((p) => (
            <li key={p.name} className="flex items-center justify-between gap-4 px-5 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-muted-foreground">{p.name}</p>
                <p className="truncate text-[13px] text-muted-foreground/80">{p.description}</p>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{p.detail}</span>
            </li>
          ))}
        </ul>
      </SettingsSection>
    </>
  );
}

/** A stored secret: what it is and whether it's set, then the form to set it. */
function SecretRow({
  label,
  description,
  preview,
  required = false,
  scope,
  children,
}: {
  label: string;
  description: string;
  preview: string | null;
  /** Missing → an error state rather than a neutral one. */
  required?: boolean;
  scope?: string;
  children: React.ReactNode;
}) {
  return (
    <SettingsRow
      label={
        <span className="flex flex-wrap items-center gap-2">
          {label}
          {scope && <span className="text-xs font-normal text-muted-foreground">· {scope}</span>}
        </span>
      }
      description={description}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {preview ? (
            <>
              <StatusPill tone="ok">Saved</StatusPill>
              <SecretPreview value={preview} />
            </>
          ) : (
            <StatusPill tone={required ? "warn" : "off"}>Not set</StatusPill>
          )}
        </div>
        {children}
      </div>
    </SettingsRow>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground">{children}</p>
  );
}
