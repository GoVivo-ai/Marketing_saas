"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Phone, Plug, Unplug } from "lucide-react";
import { disconnectDialpad } from "@/lib/actions/dialpad";
import { Button } from "@/components/ui/button";
import { IntegrationHeader, StatusPill } from "@/components/app/settings/settings-ui";

const MESSAGES: Record<string, { type: "success" | "error" | "info"; text: string }> = {
  connected: { type: "success", text: "Dialpad connected." },
  error: { type: "error", text: "Could not connect Dialpad. Try again." },
  invalid_state: { type: "error", text: "Dialpad session expired. Try again." },
  not_configured: {
    type: "error",
    text: "Dialpad is not configured on this server.",
  },
};

export function DialpadConnectCard({
  connected,
  fromNumber,
}: {
  connected: boolean;
  fromNumber: string | null;
}) {
  const params = useSearchParams();

  useEffect(() => {
    const dp = params.get("dp");
    if (!dp) return;
    const msg = MESSAGES[dp];
    if (msg) toast[msg.type](msg.text);
    // Clean the query param so the toast doesn't re-fire on refresh.
    window.history.replaceState(null, "", "/settings/general");
  }, [params]);

  return (
    <IntegrationHeader
      icon={Phone}
      name="Dialpad"
      status={
        connected ? (
          fromNumber ? (
            <StatusPill tone="ok">Connected</StatusPill>
          ) : (
            <StatusPill tone="warn">No number found</StatusPill>
          )
        ) : (
          <StatusPill tone="off">Not connected</StatusPill>
        )
      }
      description={
        connected && fromNumber ? (
          <>
            Calls and texts go out from{" "}
            <span className="font-medium text-foreground">{fromNumber}</span>.
          </>
        ) : (
          "An alternative to RingCentral: calls ring your Dialpad app or phone first, then dial the lead."
        )
      }
      action={
        connected ? (
          <form action={disconnectDialpad}>
            <Button variant="ghost" size="sm" type="submit" className="text-muted-foreground">
              <Unplug className="mr-1 h-3.5 w-3.5" />
              Disconnect
            </Button>
          </form>
        ) : (
          <Button size="sm" variant="outline" render={<a href="/api/dialpad/start" />}>
            <Plug className="mr-1 h-3.5 w-3.5" />
            Connect
          </Button>
        )
      }
    />
  );
}
