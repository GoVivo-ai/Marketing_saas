"use client";

import { Mail, Plug, Unplug } from "lucide-react";
import { disconnectMailAccount } from "@/lib/actions/mail";
import { MAIL_PROVIDER_LABEL, type MailProvider } from "@/lib/integrations/mail";
import type { MailAccountSummary } from "@/lib/mail-accounts";
import { useMailConnectToast } from "@/components/app/mail-connect-toast";
import { Button } from "@/components/ui/button";
import { IntegrationHeader, StatusPill } from "@/components/app/settings/settings-ui";

/** Settings row: connect / disconnect the user's own Gmail or Outlook. */
export function MailConnectCard({
  account,
  providers,
}: {
  account: MailAccountSummary | null;
  /** Providers the server has credentials for. */
  providers: MailProvider[];
}) {
  useMailConnectToast();

  return (
    <div>
      <IntegrationHeader
        icon={Mail}
        name="Email"
        status={
          account ? (
            account.lastError ? (
              <StatusPill tone="warn">Last send failed</StatusPill>
            ) : (
              <StatusPill tone="ok">{MAIL_PROVIDER_LABEL[account.provider]}</StatusPill>
            )
          ) : (
            <StatusPill tone="off">Not connected</StatusPill>
          )
        }
        description={
          account ? (
            <>
              Emails to leads go out from{" "}
              <span className="font-medium text-foreground">{account.address}</span>;
              replies reach your inbox and each send is logged on the lead.
            </>
          ) : providers.length > 0 ? (
            "Email leads from the Contact Queue and the lead page, from your own Gmail or Outlook address."
          ) : (
            "No email provider is configured on this server."
          )
        }
        action={
          account ? (
            <form action={disconnectMailAccount}>
              <Button variant="ghost" size="sm" type="submit" className="text-muted-foreground">
                <Unplug className="mr-1 h-3.5 w-3.5" />
                Disconnect
              </Button>
            </form>
          ) : (
            providers.map((p) => (
              <Button
                key={p}
                size="sm"
                variant={p === providers[0] ? "default" : "outline"}
                render={
                  <a href={`/api/mail/${p}/start?return=${encodeURIComponent("/settings/general")}`} />
                }
              >
                <Plug className="mr-1 h-3.5 w-3.5" />
                {MAIL_PROVIDER_LABEL[p]}
              </Button>
            ))
          )
        }
      />
      {account?.lastError && (
        <p className="border-t px-5 py-2.5 text-xs text-destructive sm:pl-[4.5rem]">
          Last attempt failed: {account.lastError}
        </p>
      )}
    </div>
  );
}
