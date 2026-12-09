"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { format, isSameDay } from "date-fns";
import { Loader2, MessageSquare, RefreshCw } from "lucide-react";
import { getLeadTextHistory, type LeadTextHistoryResult } from "@/lib/actions/leads";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Why the team's extensions weren't read — so an admin knows what to fix. */
function fallbackNote(reason: "no_jwt" | "no_client" | undefined): string {
  if (reason === "no_jwt")
    return "The company RingCentral credential (RINGCENTRAL_JWT) isn't set on this deployment.";
  if (reason === "no_client")
    return "The RingCentral app client ID isn't set for the active environment.";
  return "";
}

/**
 * The lead's RingCentral text conversation (sent and received), read live
 * from RingCentral — including texts sent outside the platform. Mounted only
 * when its tab is open, so RingCentral is asked once per look.
 */
export function LeadTexts({ leadId }: { leadId: string }) {
  const [result, setResult] = useState<LeadTextHistoryResult | null>(null);
  const [loading, startLoad] = useTransition();

  const load = useCallback(
    () =>
      startLoad(async () => {
        setResult(await getLeadTextHistory(leadId));
      }),
    [leadId],
  );

  useEffect(() => {
    let active = true;
    getLeadTextHistory(leadId).then((r) => {
      if (active) setResult(r);
    });
    return () => {
      active = false;
    };
  }, [leadId]);

  const header = (
    <div className="flex items-center justify-between">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        RingCentral texts
      </h4>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-xs"
        disabled={loading || result === null}
        onClick={load}
      >
        <RefreshCw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} />
        Refresh
      </Button>
    </div>
  );

  if (result === null) {
    return (
      <div className="space-y-3">
        {header}
        <p className="flex items-center gap-1.5 py-2 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading texts from RingCentral…
        </p>
      </div>
    );
  }

  if (!result.ok) {
    const msg =
      result.reason === "no_phone"
        ? "This lead has no valid phone number."
        : result.reason === "not_connected"
          ? "Connect RingCentral in Settings to see this lead's texts."
          : result.reason === "no_permission"
            ? "RingCentral didn't allow reading messages. An admin needs to add the ReadMessages permission to the RingCentral app."
            : `Couldn't load texts from RingCentral${result.message ? `: ${result.message}` : "."}`;
    return (
      <div className="space-y-3">
        {header}
        <p className="py-2 text-sm text-muted-foreground">{msg}</p>
      </div>
    );
  }

  if (result.messages.length === 0) {
    return (
      <div className="space-y-3">
        {header}
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <MessageSquare className="h-6 w-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            No texts with this number in the last 12 months.
          </p>
          {result.source === "agent" && (
            <p className="text-xs text-muted-foreground">
              Only your own RingCentral extension was checked. {fallbackNote(result.fallbackReason)}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {header}
      <ul className="space-y-2">
        {result.messages.map((m, i) => {
          const at = new Date(m.at);
          const prev = result.messages[i - 1];
          const newDay = !prev || !isSameDay(new Date(prev.at), at);
          const out = m.direction === "outbound";
          return (
            <li key={m.id}>
              {newDay && (
                <p className="my-2 text-center text-[11px] font-medium text-muted-foreground">
                  {format(at, "EEE, MMM d, yyyy")}
                </p>
              )}
              <div className={cn("flex", out ? "justify-end" : "justify-start")}>
                <div
                  className={cn(
                    "max-w-[85%] rounded-2xl px-3 py-2 text-sm",
                    out
                      ? "rounded-br-sm bg-primary text-primary-foreground"
                      : "rounded-bl-sm bg-muted text-foreground",
                  )}
                >
                  <p className="whitespace-pre-line break-words">{m.text || "(no text)"}</p>
                  <p
                    className={cn(
                      "mt-0.5 text-right text-[10px] tabular-nums",
                      out ? "text-primary-foreground/70" : "text-muted-foreground",
                    )}
                  >
                    {out && m.agent ? `${m.agent} · ` : ""}
                    {format(at, "h:mm a")}
                    {out && m.status && m.status !== "Delivered" && m.status !== "Sent"
                      ? ` · ${m.status}`
                      : ""}
                  </p>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {result.source === "agent" && (
        <p className="text-xs text-muted-foreground">
          Showing texts from your own RingCentral extension only. {fallbackNote(result.fallbackReason)}
        </p>
      )}
      {result.unreadable > 0 && (
        <p className="text-xs text-muted-foreground">
          RingCentral didn&apos;t allow reading {result.unreadable} agent extension
          {result.unreadable === 1 ? "" : "s"}; their texts may be missing.
        </p>
      )}
    </div>
  );
}
