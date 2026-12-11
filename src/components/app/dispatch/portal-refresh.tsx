"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getPortalSync, requestPortalRefresh, type SyncView } from "@/lib/actions/portal-connector";
import type { PortalSyncResult } from "@/lib/db/schema";

export type PortalRefreshState = {
  configured: boolean;
  enabled: boolean;
  online: boolean;
  agentState: string | null;
  lastCheckedAt: string | null;
  inFlightId: string | null;
};

function summary(r: PortalSyncResult | null): string {
  if (!r) return "Updated.";
  if (r.unchanged) return "No changes since the last check.";
  const parts = [
    `${r.parsed} runs`,
    r.inserted ? `${r.inserted} new` : null,
    r.statusChanges ? `${r.statusChanges} status ${r.statusChanges === 1 ? "change" : "changes"}` : null,
    r.declined ? `${r.declined} declined` : null,
    r.newDrivers ? `${r.newDrivers} new ${r.newDrivers === 1 ? "driver" : "drivers"}` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

const PHASE: Record<SyncView["status"], string> = {
  pending: "Waiting for the connector…",
  running: "Downloading from the portal…",
  done: "",
  failed: "",
};

/**
 * "Refresh from EverDriven": queues a fetch, then follows it until the
 * connector reports back. The automatic schedule keeps running regardless.
 */
export function PortalRefresh({ state }: { state: PortalRefreshState }) {
  const router = useRouter();
  const [syncId, setSyncId] = useState<string | null>(state.inFlightId);
  const [status, setStatus] = useState<SyncView["status"] | null>(state.inFlightId ? "pending" : null);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Follow the queued fetch until it ends.
  useEffect(() => {
    if (!syncId) return;
    let cancelled = false;
    const tick = async () => {
      const res = await getPortalSync(syncId);
      if (cancelled) return;
      if (!res.ok) {
        setSyncId(null);
        setStatus(null);
        return;
      }
      setStatus(res.sync.status);
      if (res.sync.status === "done") {
        toast.success("EverDriven updated", { description: summary(res.sync.result) });
        setSyncId(null);
        router.refresh();
      } else if (res.sync.status === "failed") {
        toast.error("Couldn't refresh from EverDriven", { description: res.sync.error ?? undefined });
        setSyncId(null);
      } else {
        timer.current = setTimeout(tick, 2500);
      }
    };
    timer.current = setTimeout(tick, 1500);
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [syncId, router]);

  if (!state.configured) {
    return (
      <p className="text-xs text-muted-foreground">
        EverDriven isn&apos;t connected.{" "}
        <Link href="/dispatch/connector" className="underline underline-offset-2 hover:text-foreground">
          Set up the connector
        </Link>
      </p>
    );
  }

  const busy = !!syncId || pending;
  const blocked = !state.enabled || !state.online;
  const statusLine = busy
    ? PHASE[status ?? "pending"] || PHASE.pending
    : !state.enabled
      ? "Connector paused"
      : !state.online
        ? "Connector offline"
        : state.agentState === "login_required"
          ? "Portal sign-in expired"
          : state.lastCheckedAt
            ? `Checked ${formatDistanceToNowStrict(new Date(state.lastCheckedAt), { addSuffix: true })}`
            : "Not checked yet";
  const tone = busy
    ? "bg-sky-500"
    : blocked || state.agentState === "login_required"
      ? "bg-amber-500"
      : "bg-emerald-500";

  const refresh = () =>
    start(async () => {
      const res = await requestPortalRefresh();
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      setStatus(res.sync.status);
      setSyncId(res.sync.id);
    });

  return (
    <div className="flex items-center gap-3">
      <span className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
        <span className={cn("relative inline-flex h-2 w-2 rounded-full", tone)}>
          {busy && <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", tone)} />}
        </span>
        {statusLine}
      </span>
      <Button
        size="sm"
        variant="outline"
        onClick={refresh}
        disabled={busy || blocked}
        title={blocked ? statusLine : "Download the latest runs from the EverDriven portal now"}
      >
        <RefreshCw className={cn("h-3.5 w-3.5 transition-transform", busy && "animate-spin")} />
        {busy ? "Refreshing" : "Refresh from EverDriven"}
      </Button>
    </div>
  );
}
