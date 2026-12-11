"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Phone, Plug, Unplug, FlaskConical } from "lucide-react";
import {
  disconnectRingCentral,
  setRingCentralEnvironment,
} from "@/lib/actions/ringcentral";
import { Button } from "@/components/ui/button";
import { IntegrationHeader, StatusPill } from "@/components/app/settings/settings-ui";

const MESSAGES: Record<string, { type: "success" | "error" | "info"; text: string }> = {
  connected: { type: "success", text: "RingCentral connected." },
  connected_no_sms: {
    type: "info",
    text: "RingCentral connected, but your number can't send SMS — calls will work.",
  },
  error: { type: "error", text: "Could not connect RingCentral. Try again." },
  invalid_state: { type: "error", text: "RingCentral session expired. Try again." },
  not_configured: {
    type: "error",
    text: "RingCentral is not configured on this server.",
  },
};

export function RingCentralConnectCard({
  connected,
  fromNumber,
  isAdmin = false,
  env = "production",
  envConfigured = true,
}: {
  connected: boolean;
  fromNumber: string | null;
  /** Agency admins can switch the global Production/Sandbox environment. */
  isAdmin?: boolean;
  env?: "production" | "sandbox";
  /** Whether the active environment has its Client ID/Secret set on the server. */
  envConfigured?: boolean;
}) {
  const params = useSearchParams();

  useEffect(() => {
    const rc = params.get("rc");
    if (!rc) return;
    const msg = MESSAGES[rc];
    if (msg) toast[msg.type](msg.text);
    // Clean the query param so the toast doesn't re-fire on refresh.
    window.history.replaceState(null, "", "/settings/general");
  }, [params]);

  const status = connected ? (
    fromNumber ? (
      <StatusPill tone="ok">Connected</StatusPill>
    ) : (
      <StatusPill tone="warn">No number found</StatusPill>
    )
  ) : (
    <StatusPill tone="off">Not connected</StatusPill>
  );

  return (
    <div>
      <IntegrationHeader
        icon={Phone}
        name="RingCentral"
        status={status}
        description={
          connected && fromNumber ? (
            <>
              Calls and texts go out from{" "}
              <span className="font-medium text-foreground">{fromNumber}</span>. It
              runs the Vivo phone at the bottom-right of every page, and every call
              and text is logged on the lead.
            </>
          ) : (
            "Call and text leads from your own RingCentral number. It runs the Vivo phone at the bottom-right of every page; calls ring your phone first, then dial the lead."
          )
        }
        action={
          connected ? (
            <form action={disconnectRingCentral}>
              <Button variant="ghost" size="sm" type="submit" className="text-muted-foreground">
                <Unplug className="mr-1 h-3.5 w-3.5" />
                Disconnect
              </Button>
            </form>
          ) : (
            <Button size="sm" render={<a href="/api/ringcentral/start" />}>
              <Plug className="mr-1 h-3.5 w-3.5" />
              Connect
            </Button>
          )
        }
      />
      {isAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed bg-muted/30 px-5 py-3 sm:pl-[4.5rem]">
          <div className="min-w-0 space-y-0.5">
            <p className="flex items-center gap-1.5 text-[13px] font-medium">
              <FlaskConical className="h-3.5 w-3.5 text-muted-foreground" />
              Environment · agency-wide
            </p>
            <p className="text-xs text-muted-foreground">
              Sandbox uses RingCentral test accounts. Switching signs everyone out of
              RingCentral.
            </p>
            {!envConfigured && (
              <p className="text-xs text-destructive">
                The {env} environment is missing its Client ID/Secret on the server.
              </p>
            )}
          </div>
          <div className="inline-flex rounded-lg bg-muted p-0.5 ring-1 ring-foreground/5">
            {(["production", "sandbox"] as const).map((e) => (
              <form key={e} action={setRingCentralEnvironment}>
                <input type="hidden" name="env" value={e} />
                <button
                  type="submit"
                  disabled={env === e}
                  aria-pressed={env === e}
                  className={
                    env === e
                      ? "h-7 rounded-md bg-card px-3 text-xs font-medium text-foreground shadow-xs"
                      : "h-7 rounded-md px-3 text-xs font-medium text-muted-foreground transition-[color,transform] duration-150 hover:text-foreground active:scale-[0.97]"
                  }
                >
                  {e === "production" ? "Production" : "Sandbox"}
                </button>
              </form>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
