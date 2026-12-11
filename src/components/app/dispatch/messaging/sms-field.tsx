"use client";

import { smsInfo } from "@/lib/dispatch/messaging/text";
import { cn } from "@/lib/utils";

export const textareaClass =
  "w-full rounded-md border bg-background px-2.5 py-2 text-sm leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * A message box that says what the carrier will see: length, segments, and
 * whether an accent turned it into a Unicode text (shorter segments, and some
 * carriers reject long ones).
 */
export function SmsField({
  value,
  onChange,
  rows = 4,
  placeholder,
  name,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
  name?: string;
  ariaLabel?: string;
}) {
  const info = smsInfo(value);
  return (
    <div className="space-y-1">
      <textarea
        name={name}
        rows={rows}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        className={textareaClass}
      />
      <p className={cn("flex flex-wrap gap-x-2 text-[11px] text-muted-foreground tabular-nums", info.tooLong && "text-red-600")}>
        <span>
          {info.length} characters · {info.segments} {info.segments === 1 ? "segment" : "segments"}
        </span>
        {info.unicode && (
          <span className="text-amber-700 dark:text-amber-400">
            Unicode because of {info.offenders.slice(0, 6).join(" ")} — shorter segments; some carriers reject long Unicode texts.
          </span>
        )}
      </p>
    </div>
  );
}
