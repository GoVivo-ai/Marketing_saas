import { ArrowDownLeft, ArrowUpRight, MessageSquare, PhoneMissed } from "lucide-react";
import { cn } from "@/lib/utils";
import { KIND_LABEL } from "@/lib/dispatch/messaging/config";

const STATUS: Record<string, { label: string; tone: string }> = {
  sent: { label: "Sent", tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-300" },
  received: { label: "Received", tone: "bg-sky-100 text-sky-900 dark:bg-sky-500/15 dark:text-sky-300" },
  scheduled: { label: "Queued", tone: "bg-muted text-muted-foreground" },
  sending: { label: "Sending", tone: "bg-muted text-muted-foreground" },
  failed: { label: "Failed", tone: "bg-red-100 text-red-900 dark:bg-red-500/15 dark:text-red-300" },
  skipped: { label: "Not sent", tone: "bg-muted text-muted-foreground" },
  shadow: {
    label: "Test only",
    tone: "bg-violet-100 text-violet-900 dark:bg-violet-500/15 dark:text-violet-300",
  },
};

export function MessageStatus({ status, error }: { status: string; error?: string | null }) {
  const s = STATUS[status] ?? { label: status, tone: "bg-muted text-muted-foreground" };
  return (
    <span
      title={error ?? (status === "shadow" ? "Not sent: the automation is in test mode, so it only logs what it would send." : undefined)}
      className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", s.tone)}
    >
      {s.label}
    </span>
  );
}

export const INTENT_LABEL: Record<string, string> = {
  checking_in: "Checking in",
  running_late: "Running late",
  arrived: "Arrived",
  issue: "Emergency",
  courtesy: "Thanks",
  stop: "Opted out",
  unknown: "",
};

export function KindCell({ kind, direction, channel, intent }: { kind: string; direction: string; channel: string; intent?: string | null }) {
  const Icon = channel === "call" ? PhoneMissed : channel === "chat" ? MessageSquare : direction === "in" ? ArrowDownLeft : ArrowUpRight;
  const intentLabel = intent ? INTENT_LABEL[intent] : "";
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
      <Icon
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          direction === "in" ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground",
          intent === "issue" && "text-red-600 dark:text-red-400",
        )}
        aria-hidden
      />
      {KIND_LABEL[kind] ?? kind}
      {intentLabel && <span className={cn("text-muted-foreground", intent === "issue" && "font-medium text-red-700 dark:text-red-400")}>· {intentLabel}</span>}
    </span>
  );
}
