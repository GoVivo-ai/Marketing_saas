"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { format } from "date-fns";
import { CalendarDays, ListChecks, Loader2, Phone, PhoneCall } from "lucide-react";
import { toast } from "sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LeadDetailSheet } from "@/components/app/lead-detail-sheet";
import { getLeadDetail } from "@/lib/actions/leads";
import { OUTCOME_CHIPS } from "@/lib/outreach";
import type { LeadRow, WorkedLead } from "@/lib/data";
import { cn } from "@/lib/utils";

const CHANNEL_LABEL: Record<string, string> = {
  call: "Call",
  sms: "SMS",
  email: "Email",
  whatsapp: "WhatsApp",
};

/** Business day picker for the Worked view — writes `day` to the URL. */
export function WorkedDayPicker({ day, today }: { day: string; today: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const onChange = (value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value && value !== today) params.set("day", value);
    else params.delete("day");
    const query = params.toString();
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname));
  };

  return (
    <label className="flex items-center gap-1.5">
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        <CalendarDays className="h-3.5 w-3.5" />
        Day
      </span>
      <Input
        type="date"
        value={day}
        max={today}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-auto text-xs"
        aria-label="Day worked"
      />
      {pending && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
    </label>
  );
}

/**
 * Leads the team worked on one day, with every attempt of that day (time,
 * channel, outcome, agent) — so a lead tried in the morning without an
 * answer can be tried again in the afternoon. Clicking a row opens the same
 * LeadDetailSheet the queue uses.
 */
export function WorkedList({ items }: { items: WorkedLead[] }) {
  const [detail, setDetail] = useState<LeadRow | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [, startDetail] = useTransition();

  const openDetail = (leadId: string) => {
    setLoadingId(leadId);
    startDetail(async () => {
      const row = await getLeadDetail(leadId);
      setLoadingId(null);
      if (row) setDetail(row);
      else toast.error("Couldn't load the lead's details.");
    });
  };

  if (!items.length) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-2 py-16 text-center">
          <ListChecks className="h-8 w-8 text-muted-foreground" />
          <p className="font-medium">No leads worked.</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            Calls, texts and emails logged on this day appear here. Try another
            day or agent.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="pt-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Lead</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead>Attempts that day</TableHead>
              <TableHead className="text-right">Callback</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow
                key={item.id}
                className="cursor-pointer align-top"
                onClick={() => openDetail(item.id)}
              >
                <TableCell>
                  <p className="flex items-center gap-1.5 font-medium hover:text-primary hover:underline">
                    {item.name}
                    {loadingId === item.id && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                    )}
                  </p>
                  {item.phone && (
                    <p className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Phone className="h-3 w-3" />
                      {item.phone}
                    </p>
                  )}
                  {item.campaign && (
                    <p className="max-w-[220px] truncate text-xs text-muted-foreground">
                      {item.campaign}
                    </p>
                  )}
                </TableCell>
                <TableCell className="text-sm">
                  {item.stageName ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.stageColor ?? "#94a3b8" }}
                      />
                      {item.stageName}
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>
                  <ul className="space-y-1">
                    {item.attempts.map((a, i) => {
                      const chip = OUTCOME_CHIPS.find((c) => c.outcome === a.outcome);
                      return (
                        <li key={i} className="flex items-center gap-1.5 text-sm">
                          <span
                            className={cn(
                              "h-1.5 w-1.5 shrink-0 rounded-full",
                              chip?.dot ?? "bg-muted-foreground/40",
                            )}
                          />
                          <time
                            dateTime={new Date(a.at).toISOString()}
                            className="w-16 shrink-0 font-medium tabular-nums"
                          >
                            {format(new Date(a.at), "h:mm a")}
                          </time>
                          <span className="text-muted-foreground">
                            {CHANNEL_LABEL[a.channel] ?? a.channel}
                            {chip ? ` · ${chip.label}` : ""}
                            {a.agent ? ` · ${a.agent}` : ""}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </TableCell>
                <TableCell className="text-right text-sm">
                  {item.callBackAt ? (
                    <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                      <PhoneCall className="h-3.5 w-3.5" />
                      {format(new Date(item.callBackAt), "EEE MMM d, h:mm a")}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>

      {/* Full lead detail as a slide-over — same sheet the queue opens. */}
      <LeadDetailSheet
        lead={detail}
        onClose={() => setDetail(null)}
        onPatch={(patch) => setDetail((d) => (d ? { ...d, ...patch } : d))}
      />
    </Card>
  );
}
