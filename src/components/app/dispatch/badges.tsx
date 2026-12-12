import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { BUCKET_TONE, tripBucket, tripStatusLabel } from "@/lib/dispatch/trips";

export function StatusBadge({ status, hasRoutes }: { status: string; hasRoutes?: boolean }) {
  const label = status === "active" && hasRoutes === false ? "No routes" : status.replace("_", " ");
  return (
    <Badge
      variant={status === "active" && hasRoutes !== false ? "default" : "secondary"}
      className="h-4 px-1.5 text-[10px] capitalize"
    >
      {label}
    </Badge>
  );
}

export function EligibilityBadge({ value }: { value: string }) {
  if (value === "eligible")
    return <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400"><span className="size-2 rounded-full bg-emerald-500" />Eligible</span>;
  if (value === "not_eligible")
    return <span className="inline-flex items-center gap-1.5 text-xs text-red-700 dark:text-red-400"><span className="size-2 rounded-full bg-red-500" />Not eligible</span>;
  if (value === "not_on_portal")
    return <span className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400" title="Their MDD isn't on EverDriven's driver list for this provider."><span className="size-2 rounded-full bg-amber-500" />Not on EverDriven</span>;
  return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-2 rounded-full bg-muted-foreground/40" />Not checked</span>;
}

export function TripStatusBadge({ status }: { status: string }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", BUCKET_TONE[tripBucket(status)])}>
      {tripStatusLabel(status)}
    </span>
  );
}
