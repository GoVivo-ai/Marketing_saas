"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { Link2, Loader2, Search, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LeadSourceBadge } from "@/components/app/lead-source-badge";
import { CC_STATUS_LABEL, isCcStatus } from "@/lib/cc";
import { displayPhone } from "@/lib/dispatch/normalize";
import { findLeadsToLink, linkDriverToLead, unlinkDriverLead } from "@/lib/actions/dispatch";
import type { DriverLeadInfo, LeadSuggestion } from "@/lib/dispatch/lead-link";

const REASON: Record<LeadSuggestion["reason"], string> = {
  phone: "same phone",
  email: "same email",
  name: "same name",
};

function LeadLine({ lead }: { lead: DriverLeadInfo }) {
  return (
    <span className="min-w-0">
      <span className="font-medium">{lead.name ?? "Unnamed lead"}</span>
      <span className="text-muted-foreground">
        {" "}
        · {lead.sourceLabel}
        {lead.campaign ? ` · ${lead.campaign}` : ""} · {format(lead.createdAt, "MMM d, yyyy")}
        {lead.phone ? ` · ${displayPhone(lead.phone)}` : ""}
      </span>
    </span>
  );
}

/**
 * "Came from" on the driver's profile: the lead (channel, campaign, date) the
 * driver came from, how it was linked, and the controls to link or unlink.
 */
export function DriverLeadLink({
  driverId,
  lead,
  via,
  linkedAt,
  suggestions,
  canEdit,
}: {
  driverId: string;
  lead: DriverLeadInfo | null;
  via: string | null;
  linkedAt: Date | null;
  suggestions: LeadSuggestion[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<DriverLeadInfo[]>([]);
  const [looking, setLooking] = useState(false);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const search = (value: string) => {
    setQ(value);
    if (timer.current) clearTimeout(timer.current);
    const n = ++seq.current;
    if (value.trim().length < 2) {
      setResults([]);
      setLooking(false);
      return;
    }
    setLooking(true);
    timer.current = setTimeout(async () => {
      const found = await findLeadsToLink(driverId, value);
      if (n !== seq.current) return; // a newer keystroke owns the list
      setResults(found);
      setLooking(false);
    }, 250);
  };

  const link = (leadId: string) =>
    start(async () => {
      const r = await linkDriverToLead(driverId, leadId);
      if (!r.ok) return void toast.error(r.message);
      toast.success("Linked to the lead.");
      setSearching(false);
      setQ("");
      router.refresh();
    });

  const unlink = () =>
    start(async () => {
      const r = await unlinkDriverLead(driverId);
      if (!r.ok) return void toast.error(r.message);
      toast.success("Unlinked. It won't be matched again automatically.");
      router.refresh();
    });

  if (lead) {
    const cc = isCcStatus(lead.ccStatus) ? CC_STATUS_LABEL[lead.ccStatus] : null;
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <LeadSourceBadge source={lead.source} />
          {lead.campaign && <span className="truncate text-xs text-muted-foreground">{lead.campaign}</span>}
        </div>
        <Link href={`/leads?lead=${lead.id}`} className="block hover:underline">
          Lead {lead.name ?? ""} · {format(lead.createdAt, "MMM d, yyyy")}
        </Link>
        <div className="text-xs text-muted-foreground">
          {[lead.stage, cc].filter(Boolean).join(" · ")}
          {via && via !== "none" && (
            <>
              {lead.stage || cc ? " · " : ""}
              {VIA_TEXT[via] ?? via}
              {linkedAt ? ` ${format(linkedAt, "MMM d")}` : ""}
            </>
          )}
        </div>
        {canEdit && (
          <Button size="xs" variant="ghost" className="-ml-2 text-muted-foreground" onClick={unlink} disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <Unlink />}
            Not this lead
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <span className="text-muted-foreground">
        {via === "none" ? "Unlinked by hand" : "No lead linked"}
      </span>
      {canEdit && suggestions.length > 0 && (
        <ul className="space-y-1">
          {suggestions.map((s) => (
            <li key={s.id} className="flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-xs">
              <div className="min-w-0">
                <LeadLine lead={s} />
                <div className="text-muted-foreground">Possible match — {REASON[s.reason]}</div>
              </div>
              <Button size="xs" variant="outline" onClick={() => link(s.id)} disabled={pending}>
                <Link2 /> Link
              </Button>
            </li>
          ))}
        </ul>
      )}
      {canEdit &&
        (searching ? (
          <div className="space-y-1">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                value={q}
                onChange={(e) => search(e.target.value)}
                placeholder="Name, email or phone"
                className="h-7 w-full rounded-md border bg-background pr-2 pl-7 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                aria-label="Find the lead"
              />
            </div>
            {looking && <div className="text-xs text-muted-foreground">Searching…</div>}
            {!looking && q.trim().length >= 2 && results.length === 0 && (
              <div className="text-xs text-muted-foreground">No free lead matches.</div>
            )}
            <ul className="space-y-1">
              {results.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-xs">
                  <LeadLine lead={r} />
                  <Button size="xs" variant="outline" onClick={() => link(r.id)} disabled={pending}>
                    <Link2 /> Link
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Button size="xs" variant="ghost" className="-ml-2" onClick={() => setSearching(true)}>
            <Search /> Find their lead
          </Button>
        ))}
    </div>
  );
}

const VIA_TEXT: Record<string, string> = {
  phone: "matched by phone",
  email: "matched by email",
  cc: "added from Contractor Compliance",
  manual: "linked by hand",
  import: "matched in the roster import",
};
