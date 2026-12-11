"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { addDriverEvent } from "@/lib/actions/dispatch";

const KINDS = [
  { value: "note", label: "Note" },
  { value: "call", label: "Call" },
  { value: "declined", label: "Declined a run" },
  { value: "incident", label: "Incident" },
  { value: "compliance", label: "Compliance" },
];

/** "Tal día declinó la ruta, tal día tal cosa" — the line every profile grows from. */
export function DriverNoteForm({ driverId, today }: { driverId: string; today: string }) {
  const router = useRouter();
  const [kind, setKind] = useState("note");
  const [body, setBody] = useState("");
  const [day, setDay] = useState(today);
  const [pending, start] = useTransition();

  const submit = () =>
    start(async () => {
      const res = await addDriverEvent(driverId, { kind, body, occurredOn: day });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      setBody("");
      setKind("note");
      setDay(today);
      router.refresh();
    });

  return (
    <form
      className="space-y-2 rounded-lg border bg-muted/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
        }}
        rows={2}
        placeholder="What happened? e.g. Called to say the car is in the shop until Monday."
        className="w-full resize-y rounded-md border bg-background px-2.5 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-label="Timeline entry"
      />
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className="h-7 rounded-md border bg-background px-2 text-xs"
          aria-label="Entry type"
        >
          {KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <input
          type="date"
          value={day}
          max={today}
          onChange={(e) => setDay(e.target.value)}
          className="h-7 rounded-md border bg-background px-2 text-xs"
          aria-label="Day it happened"
        />
        <Button type="submit" size="sm" className="ml-auto" disabled={pending || !body.trim()}>
          {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Add to timeline
        </Button>
      </div>
    </form>
  );
}
