"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { setDriverTextingFlags } from "@/lib/actions/dispatch-messaging";

function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 py-2">
      <span className="min-w-0">
        <span className="block text-sm">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 disabled:opacity-50",
          checked ? "bg-primary" : "bg-muted-foreground/30",
        )}
      >
        <span
          className={cn(
            "inline-block h-4 w-4 rounded-full bg-background shadow-sm transition-transform duration-150 ease-out",
            checked ? "translate-x-[18px]" : "translate-x-0.5",
          )}
        />
      </button>
    </label>
  );
}

export function TextingFlags({ driverId, closeNudge, smsOptOut }: { driverId: string; closeNudge: boolean; smsOptOut: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [flags, setFlags] = useState({ closeNudge, smsOptOut });
  const change = (patch: Partial<typeof flags>) => {
    const prev = flags;
    setFlags({ ...flags, ...patch });
    start(async () => {
      const res = await setDriverTextingFlags(driverId, patch);
      if (!res.ok) {
        setFlags(prev);
        toast.error(res.message);
      } else router.refresh();
    });
  };
  return (
    <div className="divide-y">
      <Toggle
        label="Remind to close trips"
        hint="Texted after each run ends if it's still open."
        checked={flags.closeNudge}
        onChange={(v) => change({ closeNudge: v })}
        disabled={pending}
      />
      <Toggle
        label="Don't text this driver"
        hint="No automations or broadcasts. Set on its own when they reply STOP."
        checked={flags.smsOptOut}
        onChange={(v) => change({ smsOptOut: v })}
        disabled={pending}
      />
    </div>
  );
}
