"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  ChevronDown,
  ArrowUp,
  Clock,
  Loader2,
  MessageSquare,
  MessageSquareText,
  PhoneMissed,
  Plus,
  ScanSearch,
  Send,
  StickyNote,
  Trash2,
  Timer,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { FeatureMode } from "@/lib/dispatch/messaging/config";
import {
  ACTION_INFO,
  ACTION_TYPES,
  DAILY_TEXTS_PER_DRIVER,
  DEFAULT_CONDITIONS,
  FLOW_VARIABLES,
  RUN_STATUSES,
  TRIGGER_INFO,
  TRIGGER_TYPES,
  flowProblems,
  type ActionType,
  type FlowAction,
  type FlowConditions,
  type FlowDefinition,
  type FlowTrigger,
  type TriggerType,
} from "@/lib/dispatch/messaging/flows";
import type { FlowPreview, FlowRow } from "@/lib/dispatch/messaging/flow-data";
import { flowActivity, previewFlow } from "@/lib/actions/dispatch-flows";
import { MessageStatus } from "../messaging/bits";
import { textareaClass } from "../messaging/sms-field";
import { BilingualFields, Block, Chips, DayChips, ListInput, ModeSwitch, Num, Sentence, Variables, WEEKDAYS } from "./controls";

export type FlowDraft = { id: string | null; name: string; mode: FeatureMode } & FlowDefinition;
type Activity = Awaited<ReturnType<typeof flowActivity>>;

export const TRIGGER_ICON: Record<TriggerType, typeof Clock> = {
  text_received: MessageSquareText,
  missed_call: PhoneMissed,
  before_pickup: Clock,
  after_dropoff: Timer,
  trip_status: BellRing,
  schedule: CalendarClock,
};
export const ACTION_ICON: Record<ActionType, typeof Clock> = {
  text_driver: Send,
  notify_team: MessageSquare,
  text_phones: Send,
  add_note: StickyNote,
};

export function defaultTrigger(type: TriggerType): FlowTrigger {
  switch (type) {
    case "text_received":
      return { type, match: "keywords", keywords: [], replaceAutoReply: true };
    case "missed_call":
      return { type };
    case "before_pickup":
      return { type, minutes: 30, statuses: ["Scheduled", "At Risk"] };
    case "after_dropoff":
      return { type, minutes: 30, onlyOpen: true };
    case "trip_status":
      return { type, statuses: ["Declined"] };
    case "schedule":
      return { type, weekdays: [1, 2, 3, 4, 5], time: "09:00" };
  }
}
export function defaultAction(type: ActionType): FlowAction {
  switch (type) {
    case "text_driver":
      return { type, message: { en: "", es: "", pt: "" }, delayMinutes: 0 };
    case "notify_team":
      return { type, message: "" };
    case "text_phones":
      return { type, phones: [], message: "" };
    case "add_note":
      return { type, message: "" };
  }
}

/** Starting points: each is a whole automation, ready to adjust. */
export const FLOW_TEMPLATES: { title: string; blurb: string; draft: Omit<FlowDraft, "id" | "mode"> }[] = [
  {
    title: "A run is declined → tell the team",
    blurb: "Post it to the team chat and note it on the driver, so someone finds a cover.",
    draft: {
      name: "Declined run → team",
      trigger: { type: "trip_status", statuses: ["Declined"] },
      conditions: DEFAULT_CONDITIONS,
      actions: [
        { type: "notify_team", message: "{driver} declined {run} (pickup {pickup_time}). Needs a cover." },
        { type: "add_note", message: "Declined {run} (pickup {pickup_time})." },
      ],
      cooldownMinutes: 0,
    },
  },
  {
    title: "A driver texts HELP → answer and alert",
    blurb: "Reply right away and post what they wrote to the team chat.",
    draft: {
      name: "HELP keyword",
      trigger: { type: "text_received", match: "keywords", keywords: ["help", "ayuda", "ajuda"], replaceAutoReply: true },
      conditions: DEFAULT_CONDITIONS,
      actions: [
        {
          type: "text_driver",
          message: {
            en: "Got it {first_name}, someone from dispatch will call you shortly.",
            es: "Recibido {first_name}, alguien de dispatch te llamara en breve.",
            pt: "Recebido {first_name}, alguem do dispatch vai te ligar em breve.",
          },
          delayMinutes: 0,
        },
        { type: "notify_team", message: "{driver} asked for help: “{text}”" },
      ],
      cooldownMinutes: 15,
    },
  },
  {
    title: "Still not accepted 30 min before pickup → warn the team",
    blurb: "So someone calls the driver before the run is at risk.",
    draft: {
      name: "Unaccepted run → team",
      trigger: { type: "before_pickup", minutes: 30, statuses: ["Scheduled", "At Risk"] },
      conditions: DEFAULT_CONDITIONS,
      actions: [{ type: "notify_team", message: "{driver} still hasn't accepted {run}, pickup at {pickup_time}." }],
      cooldownMinutes: 0,
    },
  },
  {
    title: "Friday afternoon → thank every active driver",
    blurb: "A short thank-you at the end of the week.",
    draft: {
      name: "Friday thank-you",
      trigger: { type: "schedule", weekdays: [5], time: "15:00" },
      conditions: { ...DEFAULT_CONDITIONS, driverStatuses: ["active"], requireMdd: true },
      actions: [
        {
          type: "text_driver",
          message: {
            en: "Thanks for another week on the road, {first_name}. Have a great weekend! - {company}",
            es: "Gracias por otra semana en la ruta, {first_name}. Buen fin de semana! - {company}",
            pt: "Obrigado por mais uma semana na rota, {first_name}. Bom fim de semana! - {company}",
          },
          delayMinutes: 0,
        },
      ],
      cooldownMinutes: 0,
    },
  },
];

export function blankFlow(): FlowDraft {
  return {
    id: null,
    name: "",
    mode: "off",
    trigger: defaultTrigger("before_pickup"),
    conditions: DEFAULT_CONDITIONS,
    actions: [defaultAction("text_driver")],
    cooldownMinutes: 60,
  };
}
export const toFlowDraft = (f: FlowRow): FlowDraft => ({
  id: f.id,
  name: f.name,
  mode: f.mode,
  trigger: f.trigger,
  conditions: f.conditions,
  actions: f.actions,
  cooldownMinutes: f.cooldownMinutes,
});

// ─── Plain-language summaries ───────────────────────────────────────────

const days = (d: number[]) =>
  d.length === 7 ? "Every day" : d.join() === "1,2,3,4,5" ? "Weekdays" : d.map((x) => WEEKDAYS[x]).join(", ") || "No days";

export function triggerSentence(t: FlowTrigger): string {
  switch (t.type) {
    case "text_received":
      return t.match === "any" ? "A driver texts the line" : t.keywords.length ? `A driver texts “${t.keywords.join("” or “")}”` : "A driver texts certain words";
    case "missed_call":
      return "The line misses a driver's call";
    case "before_pickup":
      return `${t.minutes} min before pickup${t.statuses.length ? `, if the run is ${t.statuses.join(" or ")}` : ""}`;
    case "after_dropoff":
      return `${t.minutes} min after drop-off${t.onlyOpen ? ", if the run is still open" : ""}`;
    case "trip_status":
      return `A run becomes ${t.statuses.join(" or ") || "…"}`;
    case "schedule":
      return `${days(t.weekdays)} at ${t.time}`;
  }
}
const ACTION_VERB: Record<ActionType, string> = {
  text_driver: "text the driver",
  notify_team: "post to the team chat",
  text_phones: "text other phones",
  add_note: "add a note",
};
export function flowSentence(f: Pick<FlowDraft, "trigger" | "actions">): string {
  const acts = f.actions.map((a) => ACTION_VERB[a.type]);
  return `${triggerSentence(f.trigger)} → ${acts.length ? acts.join(", then ") : "nothing yet"}`;
}
export function conditionSummary(c: FlowConditions, cooldown: number): string {
  const parts = [
    c.driverStatuses.length ? `${c.driverStatuses.join(" or ")} drivers` : null,
    c.languages.length ? c.languages.map((l) => (l === "es" ? "Spanish" : l === "pt" ? "Portuguese" : "English")).join(" or ") + " speakers" : null,
    c.areas.length ? `in ${c.areas.join(", ")}` : null,
    c.requireMdd ? "on the portal" : null,
    c.weekdays.length ? days(c.weekdays) : null,
    c.from || c.to ? `${c.from || "00:00"}–${c.to || "24:00"}` : null,
    c.respectQuietHours ? "outside quiet hours" : null,
    cooldown ? `once per ${cooldown >= 60 && cooldown % 60 === 0 ? `${cooldown / 60} h` : `${cooldown} min`} per driver` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Every driver who isn't inactive, any time";
}

// ─── Editors ────────────────────────────────────────────────────────────

export function TriggerPicker({ value, onChange }: { value: TriggerType; onChange: (t: TriggerType) => void }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-2" role="radiogroup" aria-label="When">
      {TRIGGER_TYPES.map((k) => {
        const Icon = TRIGGER_ICON[k];
        const on = value === k;
        return (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => !on && onChange(k)}
            className={cn(
              "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors",
              on ? "border-foreground bg-accent/60" : "hover:bg-accent/40",
            )}
          >
            <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", on ? "text-foreground" : "text-muted-foreground")} />
            <span>
              <span className="block text-sm font-medium">{TRIGGER_INFO[k].label}</span>
              <span className="block text-xs text-muted-foreground">{TRIGGER_INFO[k].hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function TriggerDetails({ t, onChange }: { t: FlowTrigger; onChange: (t: FlowTrigger) => void }) {
  switch (t.type) {
    case "text_received":
      return (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-4 text-sm">
            {(["keywords", "any"] as const).map((m) => (
              <label key={m} className="flex items-center gap-2">
                <input type="radio" name="match" checked={t.match === m} onChange={() => onChange({ ...t, match: m })} />
                {m === "keywords" ? "Only texts with certain words" : "Any text"}
              </label>
            ))}
          </div>
          {t.match === "keywords" && (
            <div className="space-y-1.5">
              <ListInput label="Words" value={t.keywords} onChange={(keywords) => onChange({ ...t, keywords })} placeholder="help, ayuda" />
              <p className="text-xs text-muted-foreground">Separate them with commas. Capitals and accents don&apos;t matter.</p>
            </div>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={t.replaceAutoReply} onChange={(e) => onChange({ ...t, replaceAutoReply: e.target.checked })} />
            <span>
              Answer instead of the standard auto-reply
              <span className="block text-xs text-muted-foreground">So the driver doesn&apos;t get two answers to the same text.</span>
            </span>
          </label>
        </div>
      );
    case "missed_call":
      return <p className="text-sm text-muted-foreground">Runs right after the line misses a call from a driver on the roster.</p>;
    case "before_pickup":
      return (
        <div className="space-y-2">
          <Sentence>
            <Num label="Minutes before pickup" min={5} max={600} value={t.minutes} onChange={(minutes) => onChange({ ...t, minutes })} />
            minutes before the first pickup, if the run is
          </Sentence>
          <Chips label="Run status" options={RUN_STATUSES} value={t.statuses} onChange={(statuses) => onChange({ ...t, statuses })} />
          <p className="text-xs text-muted-foreground">Pick none to run for any status.</p>
        </div>
      );
    case "after_dropoff":
      return (
        <div className="space-y-2">
          <Sentence>
            <Num label="Minutes after drop-off" max={600} value={t.minutes} onChange={(minutes) => onChange({ ...t, minutes })} />
            minutes after the last drop-off
          </Sentence>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={t.onlyOpen} onChange={(e) => onChange({ ...t, onlyOpen: e.target.checked })} />
            Only if the run is still open (not completed, no-show or canceled)
          </label>
        </div>
      );
    case "trip_status":
      return (
        <div className="space-y-2">
          <p className="text-sm">When a run becomes</p>
          <Chips label="New status" options={RUN_STATUSES} value={t.statuses} onChange={(statuses) => onChange({ ...t, statuses })} />
          <p className="text-xs text-muted-foreground">Once per run and status, as soon as the portal sync sees the change.</p>
        </div>
      );
    case "schedule":
      return (
        <div className="space-y-2">
          <DayChips label="Days" value={t.weekdays} onChange={(weekdays) => onChange({ ...t, weekdays })} />
          <Sentence>
            at
            <Input type="time" aria-label="Time" value={t.time} onChange={(e) => onChange({ ...t, time: e.target.value })} className="mx-1 h-8 w-28" />
            in each driver&apos;s local time, to every driver who fits.
          </Sentence>
        </div>
      );
  }
}

export function ConditionsEditor({
  c,
  cooldown,
  areas,
  onChange,
  onCooldown,
}: {
  c: FlowConditions;
  cooldown: number;
  areas: string[];
  onChange: (c: FlowConditions) => void;
  onCooldown: (n: number) => void;
}) {
  const row = "grid gap-1.5 sm:grid-cols-[120px_minmax(0,1fr)] sm:items-center";
  const lbl = "text-xs font-medium text-muted-foreground";
  return (
    <div className="space-y-3">
      <div className={row}>
        <span className={lbl}>Driver status</span>
        <Chips label="Driver status" options={["active", "onboarding"]} value={c.driverStatuses} onChange={(driverStatuses) => onChange({ ...c, driverStatuses })} render={(o) => o[0].toUpperCase() + o.slice(1)} />
      </div>
      <div className={row}>
        <span className={lbl}>Language</span>
        <Chips label="Language" options={["en", "es", "pt"]} value={c.languages} onChange={(languages) => onChange({ ...c, languages })} render={(o) => (o === "es" ? "Spanish" : o === "pt" ? "Portuguese" : "English")} />
      </div>
      {areas.length > 0 && (
        <div className={row}>
          <span className={lbl}>Area</span>
          <Chips label="Area" options={areas} value={c.areas} onChange={(a) => onChange({ ...c, areas: a })} />
        </div>
      )}
      <div className={row}>
        <span className={lbl}>Days</span>
        <DayChips label="Days" value={c.weekdays} onChange={(weekdays) => onChange({ ...c, weekdays })} />
      </div>
      <div className={row}>
        <span className={lbl}>Hours</span>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          from
          <Input type="time" aria-label="From" value={c.from} onChange={(e) => onChange({ ...c, from: e.target.value })} className="h-8 w-28" />
          to
          <Input type="time" aria-label="To" value={c.to} onChange={(e) => onChange({ ...c, to: e.target.value })} className="h-8 w-28" />
        </span>
      </div>
      <p className="text-xs text-muted-foreground">Leave a line empty to include everyone, every day, any time.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={c.requireMdd} onChange={(e) => onChange({ ...c, requireMdd: e.target.checked })} />
        Only drivers already on the EverDriven portal
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={c.respectQuietHours} onChange={(e) => onChange({ ...c, respectQuietHours: e.target.checked })} />
        Not during quiet hours (when the team answers by hand)
      </label>
      <Sentence>
        Don&apos;t repeat for the same driver within
        <Num label="Minutes between runs for one driver" value={cooldown} onChange={onCooldown} width="w-20" />
        minutes
      </Sentence>
    </div>
  );
}

export function ActionEditor({ a, onChange }: { a: FlowAction; onChange: (a: FlowAction) => void }) {
  if (a.type === "text_driver")
    return (
      <div className="space-y-3">
        <BilingualFields label="Text" value={a.message} onChange={(message) => onChange({ ...a, message })} />
        <Variables names={FLOW_VARIABLES} />
        <Sentence>
          Send it
          <Num label="Minutes to wait" max={240} value={a.delayMinutes} onChange={(delayMinutes) => onChange({ ...a, delayMinutes })} />
          minutes later
          <span className="ml-1 text-xs text-muted-foreground">(0 = right away)</span>
        </Sentence>
      </div>
    );
  return (
    <div className="space-y-3">
      {a.type === "text_phones" && (
        <ListInput label="Phones" value={a.phones} onChange={(phones) => onChange({ ...a, phones })} placeholder="(555) 010-0000, (555) 010-0001" />
      )}
      <textarea
        rows={3}
        aria-label={a.type === "add_note" ? "Note" : "Message"}
        placeholder={a.type === "add_note" ? "What to write on the driver's timeline" : "What to post"}
        value={a.message}
        onChange={(e) => onChange({ ...a, message: e.target.value })}
        className={textareaClass}
      />
      <Variables names={FLOW_VARIABLES} />
    </div>
  );
}

function Fold({ title, summary, children }: { title: string; summary: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-lg border">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 px-3 py-2.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block truncate text-xs text-muted-foreground">{summary}</span>
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="border-t p-3">{children}</div>}
    </section>
  );
}

// ─── The editor ─────────────────────────────────────────────────────────

export function FlowEditor({
  draft,
  onChange,
  canManage,
  areas,
  inboxOn,
  hasTeamChat,
  lastFiredAt,
}: {
  draft: FlowDraft;
  onChange: (d: FlowDraft) => void;
  canManage: boolean;
  areas: string[];
  inboxOn: boolean;
  hasTeamChat: boolean;
  lastFiredAt: Date | null;
}) {
  // A saved automation shows only its trigger; picking another is one click away.
  const [picking, setPicking] = useState(!draft.id);
  const edit = (patch: Partial<FlowDraft>) => onChange({ ...draft, ...patch });
  const t = draft.trigger;
  const eventTrigger = t.type === "text_received" || t.type === "missed_call";
  const problems = flowProblems(draft);

  return (
    <fieldset disabled={!canManage} className="space-y-7">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Name</span>
          <Input value={draft.name} onChange={(e) => edit({ name: e.target.value })} placeholder="e.g. Declined run → team" className="h-9 text-base font-medium" />
        </label>
        <ModeSwitch label="Mode" value={draft.mode} onChange={(mode) => edit({ mode })} disabled={!canManage} />
      </div>

      <Block title="When this happens">
        {picking ? (
          <TriggerPicker value={t.type} onChange={(type) => edit({ trigger: defaultTrigger(type) })} />
        ) : (
          <div className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
            {(() => {
              const Icon = TRIGGER_ICON[t.type];
              return <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />;
            })()}
            <span className="flex-1 text-sm font-medium">{TRIGGER_INFO[t.type].label}</span>
            {canManage && (
              <Button type="button" size="xs" variant="ghost" onClick={() => setPicking(true)}>
                Change
              </Button>
            )}
          </div>
        )}
        <div className="rounded-lg bg-muted/50 p-3">
          <TriggerDetails t={t} onChange={(trigger) => edit({ trigger })} />
        </div>
        {eventTrigger && !inboxOn && (
          <Warn>Reading texts and calls is off, so this can&apos;t run. Turn it on at the top of Automations.</Warn>
        )}
      </Block>

      <Block title="Do this" hint={`Drivers who texted STOP are never texted, and no driver gets more than ${DAILY_TEXTS_PER_DRIVER} automation texts a day.`}>
        <ol className="space-y-3">
          {draft.actions.map((a, i) => {
            const Icon = ACTION_ICON[a.type];
            return (
              <li key={i} className="rounded-lg border">
                <div className="flex items-center gap-2.5 border-b px-3 py-2">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums">{i + 1}</span>
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="flex-1 text-sm font-medium">{ACTION_INFO[a.type].label}</span>
                  {canManage && (
                    <>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={i === 0}
                        aria-label="Move up"
                        onClick={() => {
                          const next = [...draft.actions];
                          [next[i - 1], next[i]] = [next[i], next[i - 1]];
                          edit({ actions: next });
                        }}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button type="button" size="icon-sm" variant="ghost" aria-label="Remove step" onClick={() => edit({ actions: draft.actions.filter((_, k) => k !== i) })}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
                <div className="space-y-2 p-3">
                  {a.type === "notify_team" && !hasTeamChat && <Warn>No team chat is set (Automations → Settings), so this step is skipped.</Warn>}
                  {(a.type === "text_driver" || a.type === "add_note") && t.type === "trip_status" && (
                    <p className="text-xs text-muted-foreground">Uses the run&apos;s driver; runs without one skip this step.</p>
                  )}
                  <ActionEditor a={a} onChange={(na) => edit({ actions: draft.actions.map((x, k) => (k === i ? na : x)) })} />
                </div>
              </li>
            );
          })}
        </ol>
        {canManage && draft.actions.length < 8 && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" size="sm" variant="outline" />}>
              <Plus className="h-3.5 w-3.5" /> Add a step
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-60">
              {ACTION_TYPES.map((k) => {
                const Icon = ACTION_ICON[k];
                return (
                  <DropdownMenuItem key={k} onClick={() => edit({ actions: [...draft.actions, defaultAction(k)] })}>
                    <Icon className="h-4 w-4" />
                    <span>
                      <span className="block">{ACTION_INFO[k].label}</span>
                      <span className="block text-xs text-muted-foreground">{ACTION_INFO[k].hint}</span>
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </Block>

      <Fold title="Only for some drivers or times" summary={conditionSummary(draft.conditions, draft.cooldownMinutes)}>
        <ConditionsEditor
          c={draft.conditions}
          cooldown={draft.cooldownMinutes}
          areas={areas}
          onChange={(conditions) => edit({ conditions })}
          onCooldown={(cooldownMinutes) => edit({ cooldownMinutes })}
        />
      </Fold>

      <FlowTryIt draft={draft} lastFiredAt={lastFiredAt} />

      {draft.mode !== "off" && problems.length > 0 && <Warn>Before it can run: {problems.join(" ")}</Warn>}
    </fieldset>
  );
}

/** "Try it": who the draft would reach with today's data, and what a saved flow already sent. */
export function FlowTryIt({ draft, lastFiredAt }: { draft: FlowDraft; lastFiredAt: Date | null }) {
  const [preview, setPreview] = useState<FlowPreview | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [busy, setBusy] = useState<"preview" | "activity" | null>(null);
  // An edit makes the last preview stale.
  const [previewOf, setPreviewOf] = useState<FlowDraft | null>(null);
  if (preview && previewOf !== draft) {
    setPreview(null);
    setPreviewOf(null);
  }

  const runPreview = async () => {
    setBusy("preview");
    const r = await previewFlow(draft);
    setBusy(null);
    if (!r.ok) return void toast.error(r.message);
    setPreview(r.preview);
    setPreviewOf(draft);
  };
  const loadActivity = async () => {
    if (!draft.id) return;
    setBusy("activity");
    setActivity(await flowActivity(draft.id));
    setBusy(null);
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Try it</h3>
          <p className="text-xs text-muted-foreground">See who it would reach with today&apos;s data. Nothing is sent.</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={runPreview} disabled={busy !== null}>
            {busy === "preview" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />} Preview
          </Button>
          {draft.id && (
            <Button type="button" size="sm" variant="ghost" onClick={loadActivity} disabled={busy !== null}>
              {busy === "activity" && <Loader2 className="h-3.5 w-3.5 animate-spin" />} What it sent
            </Button>
          )}
        </div>
      </div>
      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {preview.scope}: <span className="font-medium text-foreground">{preview.total === 0 ? "it wouldn't run" : `it would run ${preview.total} ${preview.total === 1 ? "time" : "times"}`}</span>
            {preview.total > preview.items.length ? ` (first ${preview.items.length} shown)` : ""}.
          </p>
          {preview.items.length > 0 && (
            <ul className="divide-y rounded-lg border text-sm">
              {preview.items.map((it, k) => (
                <li key={k} className="flex items-baseline gap-3 px-3 py-1.5">
                  <span className="w-16 shrink-0 text-xs text-muted-foreground tabular-nums">{it.when}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{it.who}</span>
                    {it.detail && <span className="text-muted-foreground"> · {it.detail}</span>}
                  </span>
                  {it.note && <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">{it.note}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {activity && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Its latest messages{lastFiredAt ? ` · last ran ${lastFiredAt.toLocaleString()}` : ""}.
          </p>
          {activity.length === 0 ? (
            <p className="text-sm text-muted-foreground">It hasn&apos;t run yet.</p>
          ) : (
            <ul className="divide-y rounded-lg border text-sm">
              {activity.map((m) => (
                <li key={m.id} className="flex items-baseline gap-3 px-3 py-1.5">
                  <span className="w-28 shrink-0 text-xs text-muted-foreground tabular-nums">
                    {m.createdAt.toLocaleString([], { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium">{m.channel === "chat" ? "Team chat" : m.channel === "note" ? `Note · ${m.driverName ?? ""}` : (m.driverName ?? m.phone)}</span>
                    <span className="text-muted-foreground"> · {m.body}</span>
                  </span>
                  <MessageStatus status={m.status} error={m.error} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export function Warn({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-300">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
