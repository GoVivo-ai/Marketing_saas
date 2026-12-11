import { Suspense } from "react";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { getWorkspaceContext } from "@/lib/data";
import {
  getDialpadTokens,
  isDialpadConnected,
  getRingCentralTokens,
  isRingCentralConnected,
  getRingCentralEnv,
} from "@/lib/settings";
import { isRingCentralConfigured } from "@/lib/integrations/ringcentral";
import { canExportPersonalData, currentUser, isAgentOnly } from "@/lib/permissions";
import { RingCentralConnectCard } from "@/components/app/ringcentral-connect-card";
import { MailConnectCard } from "@/components/app/mail-connect-card";
import { getMailAccount } from "@/lib/mail-accounts";
import { configuredMailProviders } from "@/lib/integrations/mail";
import { ChangePasswordForm } from "@/components/app/change-password-form";
import { ApiAccessCard } from "@/components/app/api-access-card";
import { listApiKeys } from "@/lib/api-keys";
import { listConnectedApps } from "@/lib/oauth";
import { isDemoEmail } from "@/lib/demo";
import { DialpadConnectCard } from "@/components/app/dialpad-connect-card";
import {
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "@/components/app/settings/settings-ui";

export const dynamic = "force-dynamic";

/** Public URL of the MCP endpoint, from env or the current request's host. */
async function mcpEndpointUrl() {
  const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");
  if (base) return `${base}/api/mcp`;
  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? "http";
  return `${proto}://${h.get("host") ?? "localhost:3000"}/api/mcp`;
}

/**
 * Settings → Account: everything that belongs to the signed-in person, not
 * to a workspace — password, their own phone and mailbox, API keys. The
 * workspace's own configuration lives in /settings/workspace. (The OAuth
 * callbacks and the server actions of this page all return here.)
 */
export default async function AccountSettingsPage() {
  const session = await auth();
  const userId = session?.user?.id;
  const email = session?.user?.email ?? "";

  // API keys read leads with phone and email, so they follow the same line
  // as downloads: admins only. The demo tour user never gets them either.
  const { active } = await getWorkspaceContext();
  const showApiAccess =
    Boolean(userId) &&
    !isDemoEmail(email) &&
    Boolean(active) &&
    (await canExportPersonalData(active!.id));

  // Agents manage their password, their own RingCentral and mailbox — the
  // personal RC link is what mirrors their calls into Agent Activity.
  const agentOnly = await isAgentOnly();

  const [apiKeys, connectedApps, mcpUrl, mailAccount, rcConnected, dpConnected, rcEnv, rcEnvConfigured, me] =
    await Promise.all([
      showApiAccess && userId ? listApiKeys(userId) : Promise.resolve([]),
      showApiAccess && userId ? listConnectedApps(userId) : Promise.resolve([]),
      mcpEndpointUrl(),
      userId ? getMailAccount(userId) : Promise.resolve(null),
      userId ? isRingCentralConnected(userId) : Promise.resolve(false),
      userId && !agentOnly ? isDialpadConnected(userId) : Promise.resolve(false),
      getRingCentralEnv(),
      isRingCentralConfigured(),
      currentUser(),
    ]);
  const [rcTokens, dpTokens] = await Promise.all([
    userId && rcConnected ? getRingCentralTokens(userId) : Promise.resolve(null),
    userId && dpConnected ? getDialpadTokens(userId) : Promise.resolve(null),
  ]);
  const mailProviders = configuredMailProviders();

  return (
    <>
      <SettingsPageHeader
        title="Account"
        description={
          <>
            Signed in as <span className="font-medium text-foreground">{email}</span>.
            These settings follow you across every workspace.
          </>
        }
      />

      <SettingsSection
        title="Phone & email"
        description="Call, text and email leads from your own number and address. Every touch is logged on the lead."
      >
        <Suspense>
          <RingCentralConnectCard
            connected={rcConnected}
            fromNumber={rcTokens?.fromNumber ?? null}
            isAdmin={!agentOnly && (me?.role === "agency_admin" || me?.role === "developer")}
            env={rcEnv}
            envConfigured={rcEnvConfigured}
          />
        </Suspense>
        {!agentOnly && (
          <Suspense>
            <DialpadConnectCard connected={dpConnected} fromNumber={dpTokens?.fromNumber ?? null} />
          </Suspense>
        )}
        <MailConnectCard account={mailAccount} providers={mailProviders} />
      </SettingsSection>

      <SettingsSection title="Sign-in">
        <SettingsRow
          label="Password"
          description="Choose one you don't use anywhere else."
        >
          <ChangePasswordForm />
        </SettingsRow>
      </SettingsSection>

      {showApiAccess && (
        <SettingsSection
          title="API access"
          description="Connect Claude, ChatGPT, Cursor or any MCP client to query campaigns, leads and reports. Read-only."
          bare
        >
          <ApiAccessCard keys={apiKeys} apps={connectedApps} mcpUrl={mcpUrl} />
        </SettingsSection>
      )}
    </>
  );
}
