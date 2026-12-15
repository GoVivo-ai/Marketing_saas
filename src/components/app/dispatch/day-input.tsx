"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";

/** Pick the day a list shows; writes ?day= (dropped for today) and keeps the other filters. */
export function DayInput({ value, today }: { value: string; today: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  return (
    <span className="relative inline-flex items-center">
      <Input
        type="date"
        value={value}
        max={today}
        aria-label="Day"
        className="h-8 w-auto pr-7"
        onChange={(e) => {
          const next = new URLSearchParams(params.toString());
          if (!e.target.value || e.target.value === today) next.delete("day");
          else next.set("day", e.target.value);
          next.delete("page");
          const qs = next.toString();
          start(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
        }}
      />
      {pending && <Loader2 className="absolute right-2 h-3.5 w-3.5 animate-spin text-muted-foreground" />}
    </span>
  );
}
