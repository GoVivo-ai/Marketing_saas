"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { Bilingual, FeatureMode } from "@/lib/dispatch/messaging/config";
import { SmsField } from "../messaging/sms-field";

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What each mode means, in the words shown to the team. */
export const MODE_TEXT: Record<FeatureMode, { label: string; hint: string }> = {
  off: { label: "Off", hint: "Does nothing." },
  shadow: { label: "Test", hint: "Writes what it would send to Messages, sends nothing." },
  live: { label: "On", hint: "Sends for real." },
};

/** Off · Test · On. Inbox-style switches pass `twoState` and only get Off · On. */
export function ModeSwitch({
  value,
  onChange,
  disabled,
  twoState,
  label,
}: {
  value: FeatureMode;
  onChange: (m: FeatureMode) => void;
  disabled?: boolean;
  twoState?: boolean;
  label: string;
}) {
  const modes: FeatureMode[] = twoState ? ["off", "live"] : ["off", "shadow", "live"];
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 rounded-lg border bg-muted/40 p-0.5">
      {modes.map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={value === m}
          title={MODE_TEXT[m].hint}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            if (m !== value) onChange(m);
          }}
          className={cn(
            "min-w-10 rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60",
            value === m
              ? m === "live"
                ? "bg-emerald-600 text-white shadow-xs"
                : m === "shadow"
                  ? "bg-violet-600 text-white shadow-xs"
                  : "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {MODE_TEXT[m].label}
        </button>
      ))}
    </div>
  );
}

/** A number that sits inside a sentence: "Text the driver [90] minutes before…". */
export function Num({
  value,
  onChange,
  min = 0,
  max,
  label,
  width = "w-16",
}: {
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  label: string;
  width?: string;
}) {
  return (
    <Input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      aria-label={label}
      value={Number.isFinite(value) ? value : ""}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cn("mx-1 inline-flex h-8 px-2 text-center tabular-nums", width)}
    />
  );
}

/** An hour of the day (0–24) inside a sentence. */
export function Hour({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="mx-1 h-8 rounded-md border bg-background px-2 text-sm tabular-nums"
    >
      {Array.from({ length: 25 }, (_, h) => (
        <option key={h} value={h}>
          {h === 0 ? "12 am" : h === 12 ? "12 pm" : h === 24 ? "midnight" : h < 12 ? `${h} am` : `${h - 12} pm`}
        </option>
      ))}
    </select>
  );
}

export function Chips({
  options,
  value,
  onChange,
  render = (o: string) => o,
  label,
}: {
  options: string[];
  value: string[];
  onChange: (v: string[]) => void;
  render?: (o: string) => string;
  label: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}
            className={cn(
              "h-7 rounded-full border px-3 text-xs transition-colors",
              on ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {render(o)}
          </button>
        );
      })}
    </div>
  );
}

export function DayChips({ value, onChange, label }: { value: number[]; onChange: (v: number[]) => void; label: string }) {
  return (
    <Chips
      label={label}
      options={WEEKDAYS.map((_, i) => String(i))}
      value={value.map(String)}
      onChange={(v) => onChange(v.map(Number).sort())}
      render={(o) => WEEKDAYS[Number(o)]}
    />
  );
}

/** Comma-separated words or phones, edited as text and stored as a list. */
export function ListInput({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  label: string;
}) {
  const [text, setText] = useState(value.join(", "));
  return (
    <Input
      value={text}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split(/[,;]/).map((s) => s.trim()).filter(Boolean));
      }}
      className="h-8"
    />
  );
}

/** A titled block of an editor: a short heading, an optional line under it, then the controls. */
export function Block({ title, hint, children, className }: { title: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-3", className)}>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** One line of a settings sentence; wraps naturally around its inputs. */
export function Sentence({ children }: { children: React.ReactNode }) {
  return <p className="flex flex-wrap items-center gap-y-1.5 text-sm leading-8">{children}</p>;
}

/** The same message in English and Spanish, side by side, plus optional Portuguese below. */
export function BilingualFields({ value, onChange, label, rows = 4 }: { value: Bilingual; onChange: (b: Bilingual) => void; label: string; rows?: number }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">English</span>
        <SmsField value={value.en} onChange={(en) => onChange({ ...value, en })} rows={rows} ariaLabel={`${label}, English`} />
      </div>
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">Spanish</span>
        <SmsField value={value.es} onChange={(es) => onChange({ ...value, es })} rows={rows} ariaLabel={`${label}, Spanish`} />
      </div>
      <div className="space-y-1.5 md:col-span-2">
        <span className="text-xs font-medium text-muted-foreground">Portuguese (optional, empty sends English and Spanish)</span>
        <SmsField value={value.pt} onChange={(pt) => onChange({ ...value, pt })} rows={Math.max(2, rows - 1)} ariaLabel={`${label}, Portuguese`} />
      </div>
    </div>
  );
}

export function Variables({ names }: { names: string[] }) {
  return (
    <p className="text-xs text-muted-foreground">
      Fill-ins: {names.map((v) => (
        <code key={v} className="mr-1 rounded bg-muted px-1 py-0.5 text-[11px]">{`{${v}}`}</code>
      ))}
    </p>
  );
}
