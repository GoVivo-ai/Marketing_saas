"use client";

import { useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { searchDrivers } from "@/lib/actions/dispatch";

export type PickedDriver = { id: string; name: string; mdd: string | null; area: string | null };

/**
 * Type a name or MDD, pick a driver. Posts `${name}Id` (the driver) and
 * `${name}Name` (free text, for someone not on the roster yet).
 */
export function DriverPicker({
  name,
  label,
  initial,
  initialText,
  onPick,
  required,
}: {
  name: string;
  label: string;
  initial?: PickedDriver | null;
  initialText?: string | null;
  onPick?: (d: PickedDriver | null) => void;
  required?: boolean;
}) {
  const [picked, setPicked] = useState<PickedDriver | null>(initial ?? null);
  const [text, setText] = useState(initial ? "" : (initialText ?? ""));
  const [results, setResults] = useState<PickedDriver[]>([]);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Search on input, debounced; a stale response never overwrites a newer one.
  const latest = useRef("");
  const onType = (value: string) => {
    setText(value);
    if (timer.current) clearTimeout(timer.current);
    const q = value.trim();
    latest.current = q;
    if (q.length < 2) {
      setResults([]);
      setOpen(false);
      return;
    }
    timer.current = setTimeout(async () => {
      const found = await searchDrivers(q);
      if (latest.current !== q) return;
      setResults(found);
      setOpen(true);
    }, 200);
  };

  const choose = (d: PickedDriver | null) => {
    setPicked(d);
    setOpen(false);
    if (d) setText("");
    onPick?.(d);
  };

  return (
    <div className="relative space-y-1.5">
      <span className="text-xs font-medium">{label}</span>
      <input type="hidden" name={`${name}Id`} value={picked?.id ?? ""} />
      <input type="hidden" name={`${name}Name`} value={picked ? picked.name : text} />
      {picked ? (
        <div className="flex h-9 items-center justify-between rounded-md border bg-background px-2.5 text-sm">
          <span className="truncate">
            {picked.name}
            <span className="ml-2 font-mono text-xs text-muted-foreground">{picked.mdd ?? "no MDD"}</span>
          </span>
          <button
            type="button"
            onClick={() => choose(null)}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            aria-label={`Clear ${label}`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={text}
            onChange={(e) => onType(e.target.value)}
            onFocus={() => results.length && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            placeholder="Name or MDD"
            required={required}
            className="h-9 w-full rounded-md border bg-background pr-2.5 pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            aria-label={label}
          />
          {open && results.length > 0 && (
            <ul className="absolute z-50 mt-1 max-h-56 w-full overflow-auto rounded-md border bg-popover p-1 shadow-md">
              {results.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(d)}
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className="truncate">{d.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {d.mdd ?? "—"} · {d.area ?? "no area"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
