"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  BellRing,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Filter,
  Loader2,
  MessageSquare,
  MessageSquareText,
  PhoneMissed,
  Plus,
  Save,
  ScanSearch,
  Send,
  StickyNote,
  Trash2,
  Workflow,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { deleteFlow, flowActivity, previewFlow, saveFlow, setFlowMode } from "@/lib/actions/dispatch-flows";
import { MessageStatus } from "./bits";
import { SmsField, textareaClass } from "./sms-field";

const lbl = "text-xs font-medium text-muted-foreground";
const selectClass = "h-8 rounded-md border bg-background px-2 text-sm";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type Draft = { id: string | null; name: string; mode: FeatureMode } & FlowDefinition;
type Activity = Awaited<ReturnType<typeof flowActivity>>;

const TRIGGER_ICON: Record<TriggerType, typeof Zap> = {
  text_received: MessageSquareText,
  missed_call: PhoneMissed,
  before_pickup: Clock,
  after_dropoff: Clock,
  trip_status: BellRing,
  schedule: CalendarClock,
};
const ACTION_ICON: Record<ActionType, typeof Zap> = {
  text_driver: Send,
  notify_team: MessageSquare,
  text_phones: Send,
  add_note: StickyNote,
};

function defaultTrigger(type: TriggerType): FlowTrigger {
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
function defaultAction(type: ActionType): FlowAction {
  switch (type) {
    case "text_driver":
      return { type, message: { en: "", es: "" }, delayMinutes: 0 };
    case "notify_team":
      return { type, message: "" };
    case "text_phones":
      return { type, phones: [], message: "" };
    case "add_note":
      return { type, message: "" };
  }
}

/** Starting points: each is a whole flow, ready to adjust. */
const TEMPLATES: { title: string; blurb: string; draft: Omit<Draft, "id" | "mode"> }[] = [
  {
    title: "Declined run → tell the team",
    blurb: "A run shows as declined: post it to the chat and note it on the driver.",
    draft: {
      name: "Declined run alert",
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
    title: "Driver texts HELP",
    blurb: "Answer right away and alert the team with what they wrote.",
    draft: {
      name: "Help keyword",
      trigger: { type: "text_received", match: "keywords", keywords: ["help", "ayuda"], replaceAutoReply: true },
      conditions: DEFAULT_CONDITIONS,
      actions: [
        {
          type: "text_driver",
          message: {
            en: "Got it {first_name}, someone from dispatch will call you shortly.",
            es: "Recibido {first_name}, alguien de dispatch te llamara en breve.",
          },
          delayMinutes: 0,
        },
        { type: "notify_team", message: "🆘 {driver} asked for help: “{text}”" },
      ],
      cooldownMinutes: 15,
    },
  },
  {
    title: "Still not accepted 30 min before pickup",
    blurb: "Warn the team so someone calls before the run is at risk.",
    draft: {
      name: "Unaccepted run warning",
      trigger: { type: "before_pickup", minutes: 30, statuses: ["Scheduled", "At Risk"] },
      conditions: DEFAULT_CONDITIONS,
      actions: [{ type: "notify_team", message: "⏰ {driver} still hasn't accepted {run} — pickup at {pickup_time}." }],
      cooldownMinutes: 0,
    },
  },
  {
    title: "Friday thank-you",
    blurb: "A short thanks to every active driver at the end of the week.",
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
          },
          delayMinutes: 0,
        },
      ],
      cooldownMinutes: 0,
    },
  },
];

function blank(): Draft {
  return { id: null, name: "New flow", mode: "off", trigger: defaultTrigger("text_received"), conditions: DEFAULT_CONDITIONS, actions: [], cooldownMinutes: 60 };
}
const toDraft = (f: FlowRow): Draft => ({
  id: f.id,
  name: f.name,
  mode: f.mode,
  trigger: f.trigger,
  conditions: f.conditions,
  actions: f.actions,
  cooldownMinutes: f.cooldownMinutes,
});

// ─── Plain-language summaries (the node's one-liner) ────────────────────

function triggerSummary(t: FlowTrigger): string {
  switch (t.type) {
    case "text_received":
      return t.match === "any" ? "Any text from a driver" : t.keywords.length ? `A text with “${t.keywords.join("”, “")}”` : "A text with… (add words)";
    case "missed_call":
      return "A missed call from a driver";
    case "before_pickup":
      return `${t.minutes} min before pickup${t.statuses.length ? ` · run ${t.statuses.join(" / ")}` : ""}`;
    case "after_dropoff":
      return `${t.minutes} min after drop-off${t.onlyOpen ? " · run still open" : ""}`;
    case "trip_status":
      return `A run becomes ${t.statuses.join(" / ") || "…"}`;
    case "schedule":
      return `${t.weekdays.length === 7 ? "Every day" : t.weekdays.map((d) => WEEKDAYS[d]).join(", ") || "No days"} at ${t.time}`;
  }
}
function conditionSummary(c: FlowConditions, cooldown: number): string {
  const parts = [
    c.driverStatuses.length ? `${c.driverStatuses.join("/")} drivers` : "Drivers not inactive",
    c.languages.length ? `speaking ${c.languages.map((l) => (l === "es" ? "Spanish" : "English")).join("/")}` : null,
    c.areas.length ? `in ${c.areas.join(", ")}` : null,
    c.requireMdd ? "on the portal" : null,
    c.weekdays.length ? c.weekdays.map((d) => WEEKDAYS[d]).join(", ") : null,
    c.from || c.to ? `${c.from || "00:00"}–${c.to || "24:00"}` : null,
    c.respectQuietHours ? "not in quiet hours" : null,
    cooldown ? `max once per ${cooldown >= 60 && cooldown % 60 === 0 ? `${cooldown / 60} h` : `${cooldown} min`} per driver` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}
function actionSummary(a: FlowAction): string {
  switch (a.type) {
    case "text_driver":
      return `${a.delayMinutes ? `After ${a.delayMinutes} min: ` : ""}“${(a.message.en || a.message.es || "…").slice(0, 70)}”`;
    case "notify_team":
    case "add_note":
      return `“${(a.message || "…").slice(0, 70)}”`;
    case "text_phones":
      return `${a.phones.length ? a.phones.join(", ") : "No phones"} · “${(a.message || "…").slice(0, 50)}”`;
  }
}

// ─── Small parts ────────────────────────────────────────────────────────

function ModeSwitch({ value, onChange, disabled }: { value: FeatureMode; onChange: (m: FeatureMode) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Mode" className="inline-flex rounded-lg border bg-muted/40 p-0.5">
      {(["off", "shadow", "live"] as FeatureMode[]).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={value === m}
          disabled={disabled}
          onClick={() => onChange(m)}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors disabled:cursor-not-allowed",
            value === m
              ? m === "live"
                ? "bg-emerald-600 text-white shadow-sm"
                : m === "shadow"
                  ? "bg-violet-600 text-white shadow-sm"
                  : "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {m}
        </button>
      ))}
    </div>
  );
}

function Chips({ options, value, onChange, render = (o: string) => o }: { options: string[]; value: string[]; onChange: (v: string[]) => void; render?: (o: string) => string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
              on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
            )}
          >
            {render(o)}
          </button>
        );
      })}
    </div>
  );
}

function DayChips({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  return (
    <Chips
      options={WEEKDAYS.map((_, i) => String(i))}
      value={value.map(String)}
      onChange={(v) => onChange(v.map(Number).sort())}
      render={(o) => WEEKDAYS[Number(o)]}
    />
  );
}

function ListInput({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [text, setText] = useState(value.join(", "));
  return (
    <Input
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean));
      }}
      className="h-8"
    />
  );
}

function Variables() {
  return (
    <p className="text-[11px] text-muted-foreground">
      You can use {FLOW_VARIABLES.map((v) => `{${v}}`).join(" ")}
    </p>
  );
}

/** One step of the chain: an icon badge, a title, a one-line summary; opens to edit. */
function Node({
  tone,
  icon: Icon,
  kicker,
  title,
  summary,
  open,
  onToggle,
  children,
  tools,
  warning,
}: {
  tone: "trigger" | "filter" | "action";
  icon: typeof Zap;
  kicker: string;
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  tools?: React.ReactNode;
  warning?: string | null;
}) {
  const ring = { trigger: "bg-amber-500", filter: "bg-sky-500", action: "bg-emerald-600" }[tone];
  return (
    <div className={cn("w-full max-w-xl rounded-xl border bg-card shadow-xs transition-shadow", open && "shadow-md ring-1 ring-border")}>
      <div className="flex items-start gap-3 p-3">
        <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-white", ring)}>
          <Icon className="h-4 w-4" />
        </span>
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-left">
          <p className="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">{kicker}</p>
          <p className="text-sm font-medium">{title}</p>
          <p className="truncate text-xs text-muted-foreground">{summary}</p>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          {tools}
          <Button type="button" size="icon-sm" variant="ghost" onClick={onToggle} aria-label={open ? "Close" : "Edit"}>
            {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
        </div>
      </div>
      {warning && (
        <p className="mx-3 mb-3 flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {warning}
        </p>
      )}
      {open && <div className="space-y-3 border-t px-3 py-3">{children}</div>}
    </div>
  );
}

function Connector() {
  return (
    <div className="flex h-7 flex-col items-center" aria-hidden>
      <span className="w-px flex-1 bg-border" />
      <ArrowDown className="-mt-1 h-3 w-3 text-muted-foreground" />
    </div>
  );
}

// ─── Editors ────────────────────────────────────────────────────────────

function TriggerEditor({ t, onChange }: { t: FlowTrigger; onChange: (t: FlowTrigger) => void }) {
  return (
    <div className="space-y-3">
      <label className="block space-y-1.5">
        <span className={lbl}>When</span>
        <select className={cn(selectClass, "w-full")} value={t.type} onChange={(e) => onChange(defaultTrigger(e.target.value as TriggerType))}>
          {TRIGGER_TYPES.map((k) => (
            <option key={k} value={k}>
              {TRIGGER_INFO[k].label}
            </option>
          ))}
        </select>
        <span className="block text-[11px] text-muted-foreground">{TRIGGER_INFO[t.type].hint}</span>
      </label>
      {t.type === "text_received" && (
        <>
          <div className="flex gap-3 text-sm">
            {(["keywords", "any"] as const).map((m) => (
              <label key={m} className="flex items-center gap-1.5">
                <input type="radio" checked={t.match === m} onChange={() => onChange({ ...t, match: m })} />
                {m === "keywords" ? "Has certain words" : "Any text"}
              </label>
            ))}
          </div>
          {t.match === "keywords" && (
            <label className="block space-y-1.5">
              <span className={lbl}>Words (comma-separated; accents and capitals don&apos;t matter)</span>
              <ListInput value={t.keywords} onChange={(keywords) => onChange({ ...t, keywords })} placeholder="help, ayuda" />
            </label>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={t.replaceAutoReply} onChange={(e) => onChange({ ...t, replaceAutoReply: e.target.checked })} />
            <span>
              Instead of the standard auto-reply
              <span className="block text-xs text-muted-foreground">When this flow texts the driver back, the built-in auto-reply stays quiet for that text.</span>
            </span>
          </label>
        </>
      )}
      {(t.type === "before_pickup" || t.type === "after_dropoff") && (
        <label className="flex items-center gap-2 text-sm">
          <Input
            type="number"
            min={t.type === "before_pickup" ? 5 : 0}
            max={600}
            value={t.minutes}
            onChange={(e) => onChange({ ...t, minutes: Number(e.target.value) })}
            className="h-8 w-20 tabular-nums"
          />
          minutes {t.type === "before_pickup" ? "before the pickup" : "after the drop-off"}
        </label>
      )}
      {t.type === "before_pickup" && (
        <div className="space-y-1.5">
          <span className={lbl}>Only runs that are (none = any)</span>
          <Chips options={RUN_STATUSES} value={t.statuses} onChange={(statuses) => onChange({ ...t, statuses })} />
        </div>
      )}
      {t.type === "after_dropoff" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={t.onlyOpen} onChange={(e) => onChange({ ...t, onlyOpen: e.target.checked })} />
          Only if the run is still open (not completed, no-show or canceled)
        </label>
      )}
      {t.type === "trip_status" && (
        <div className="space-y-1.5">
          <span className={lbl}>Becomes</span>
          <Chips options={RUN_STATUSES} value={t.statuses} onChange={(statuses) => onChange({ ...t, statuses })} />
          <span className="block text-[11px] text-muted-foreground">Fires once per run and status, when the portal sync sees the change.</span>
        </div>
      )}
      {t.type === "schedule" && (
        <div className="space-y-2">
          <DayChips value={t.weekdays} onChange={(weekdays) => onChange({ ...t, weekdays })} />
          <label className="flex items-center gap-2 text-sm">
            at
            <Input type="time" value={t.time} onChange={(e) => onChange({ ...t, time: e.target.value })} className="h-8 w-28" />
            <span className="text-xs text-muted-foreground">each driver&apos;s local time</span>
          </label>
        </div>
      )}
    </div>
  );
}

function ConditionsEditor({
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
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className={lbl}>Driver status (none = any but inactive)</span>
        <Chips options={["active", "onboarding", "inactive"]} value={c.driverStatuses} onChange={(driverStatuses) => onChange({ ...c, driverStatuses })} />
      </div>
      <div className="space-y-1.5">
        <span className={lbl}>Language (none = any)</span>
        <Chips options={["en", "es"]} value={c.languages} onChange={(languages) => onChange({ ...c, languages })} render={(o) => (o === "es" ? "Spanish" : "English")} />
      </div>
      {areas.length > 0 && (
        <div className="space-y-1.5">
          <span className={lbl}>Area (none = any)</span>
          <Chips options={areas} value={c.areas} onChange={(a) => onChange({ ...c, areas: a })} />
        </div>
      )}
      <div className="space-y-1.5">
        <span className={lbl}>Days (none = every day)</span>
        <DayChips value={c.weekdays} onChange={(weekdays) => onChange({ ...c, weekdays })} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={lbl}>Only between</span>
        <Input type="time" value={c.from} onChange={(e) => onChange({ ...c, from: e.target.value })} className="h-8 w-28" />
        and
        <Input type="time" value={c.to} onChange={(e) => onChange({ ...c, to: e.target.value })} className="h-8 w-28" />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={c.requireMdd} onChange={(e) => onChange({ ...c, requireMdd: e.target.checked })} />
        Only drivers already on the portal (with an MDD)
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={c.respectQuietHours} onChange={(e) => onChange({ ...c, respectQuietHours: e.target.checked })} />
        Not during the team&apos;s quiet hours (set in Built-in → settings)
      </label>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Don&apos;t hit the same driver again for
        <Input type="number" min={0} value={cooldown} onChange={(e) => onCooldown(Number(e.target.value))} className="h-8 w-20 tabular-nums" />
        minutes
      </label>
    </div>
  );
}

function ActionEditor({ a, onChange }: { a: FlowAction; onChange: (a: FlowAction) => void }) {
  if (a.type === "text_driver")
    return (
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <span className={lbl}>English</span>
            <SmsField value={a.message.en} onChange={(en) => onChange({ ...a, message: { ...a.message, en } })} rows={4} ariaLabel="English text" />
          </div>
          <div className="space-y-1.5">
            <span className={lbl}>Spanish</span>
            <SmsField value={a.message.es} onChange={(es) => onChange({ ...a, message: { ...a.message, es } })} rows={4} ariaLabel="Spanish text" />
          </div>
        </div>
        <Variables />
        <label className="flex items-center gap-2 text-sm">
          Wait
          <Input type="number" min={0} max={240} value={a.delayMinutes} onChange={(e) => onChange({ ...a, delayMinutes: Number(e.target.value) })} className="h-8 w-20 tabular-nums" />
          minutes before sending
        </label>
        <p className="text-[11px] text-muted-foreground">
          Drivers who texted STOP are never texted. At most {DAILY_TEXTS_PER_DRIVER} flow texts per driver a day. Answers to a driver&apos;s text wait like
          auto-replies and are dropped if someone on the team answers first.
        </p>
      </div>
    );
  return (
    <div className="space-y-3">
      {a.type === "text_phones" && (
        <label className="block space-y-1.5">
          <span className={lbl}>Phones (comma-separated)</span>
          <ListInput value={a.phones} onChange={(phones) => onChange({ ...a, phones })} placeholder="+1 555 010 0000" />
        </label>
      )}
      <label className="block space-y-1.5">
        <span className={lbl}>{a.type === "add_note" ? "Note" : "Message"}</span>
        <textarea rows={3} value={a.message} onChange={(e) => onChange({ ...a, message: e.target.value })} className={textareaClass} />
      </label>
      <Variables />
    </div>
  );
}

// ─── The builder ────────────────────────────────────────────────────────

export function FlowBuilder({
  flows,
  canManage,
  areas,
  inboxOn,
  hasTeamChat,
}: {
  flows: FlowRow[];
  canManage: boolean;
  areas: string[];
  inboxOn: boolean;
  hasTeamChat: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<Draft | null>(flows[0] ? toDraft(flows[0]) : null);
  const [open, setOpen] = useState<string | null>("trigger");
  const [preview, setPreview] = useState<FlowPreview | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [busy, setBusy] = useState<"preview" | "activity" | null>(null);
  const saved = flows.find((f) => f.id === draft?.id) ?? null;

  const pick = (d: Draft | null) => {
    setDraft(d);
    setOpen("trigger");
    setPreview(null);
    setActivity(null);
  };
  const edit = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setPreview(null);
  };
  const problems = draft ? flowProblems(draft) : [];
  const dirty = draft && (!saved || JSON.stringify(toDraft(saved)) !== JSON.stringify(draft));

  const save = (mode?: FeatureMode) => {
    if (!draft) return;
    start(async () => {
      const r = await saveFlow({ id: draft.id, name: draft.name, mode: mode ?? draft.mode, definition: draft });
      if (!r.ok) return void toast.error(r.message);
      toast.success(draft.id ? "Flow saved." : "Flow created.");
      setDraft({ ...draft, id: r.id ?? draft.id, mode: mode ?? draft.mode });
      router.refresh();
    });
  };
  const switchMode = (f: FlowRow, mode: FeatureMode) =>
    start(async () => {
      const r = await setFlowMode(f.id, mode);
      if (!r.ok) return void toast.error(r.message);
      if (draft?.id === f.id) setDraft({ ...draft, mode });
      toast.success(mode === "live" ? `“${f.name}” is live.` : mode === "shadow" ? `“${f.name}” is in shadow mode: it logs, doesn't send.` : `“${f.name}” is off.`);
      router.refresh();
    });
  const remove = () => {
    if (!draft?.id) return pick(flows[0] ? toDraft(flows[0]) : null);
    start(async () => {
      const r = await deleteFlow(draft.id!);
      if (!r.ok) return void toast.error(r.message);
      toast.success("Flow deleted.");
      pick(flows.find((f) => f.id !== draft.id) ? toDraft(flows.find((f) => f.id !== draft.id)!) : null);
      router.refresh();
    });
  };
  const runPreview = async () => {
    if (!draft) return;
    setBusy("preview");
    const r = await previewFlow(draft);
    setBusy(null);
    if (!r.ok) return void toast.error(r.message);
    setPreview(r.preview);
  };
  const loadActivity = async () => {
    if (!draft?.id) return;
    setBusy("activity");
    setActivity(await flowActivity(draft.id));
    setBusy(null);
  };

  const t = draft?.trigger;
  const eventTrigger = t?.type === "text_received" || t?.type === "missed_call";

  return (
    <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
      {/* Flow list */}
      <aside className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">Custom flows</h2>
          {canManage && (
            <Button size="sm" variant="outline" onClick={() => pick(blank())}>
              <Plus className="h-3.5 w-3.5" /> New
            </Button>
          )}
        </div>
        {flows.length === 0 && !draft && <p className="text-sm text-muted-foreground">No flows yet. Start from a template or a blank one.</p>}
        <ul className="space-y-1.5">
          {flows.map((f) => {
            const Icon = TRIGGER_ICON[f.trigger.type];
            return (
              <li key={f.id}>
                <div
                  className={cn(
                    "rounded-lg border p-2.5 transition-colors",
                    draft?.id === f.id ? "border-primary/60 bg-accent/60" : "bg-card hover:bg-accent/40",
                  )}
                >
                  <button type="button" onClick={() => pick(toDraft(f))} className="flex w-full items-start gap-2 text-left">
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{f.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{triggerSummary(f.trigger)}</span>
                    </span>
                  </button>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <ModeSwitch value={f.mode} onChange={(m) => switchMode(f, m)} disabled={!canManage || pending} />
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {f.fireCount ? `${f.fireCount} fired` : "Never fired"}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {canManage && (
          <div className="space-y-1.5 pt-2">
            <p className={lbl}>Start from a template</p>
            {TEMPLATES.map((tp) => (
              <button
                key={tp.title}
                type="button"
                onClick={() => pick({ ...tp.draft, id: null, mode: "off" })}
                className="w-full rounded-lg border border-dashed p-2.5 text-left transition-colors hover:bg-accent/40"
              >
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Copy className="h-3.5 w-3.5 text-muted-foreground" /> {tp.title}
                </span>
                <span className="block text-xs text-muted-foreground">{tp.blurb}</span>
              </button>
            ))}
          </div>
        )}
      </aside>

      {/* Canvas */}
      {!draft ? (
        <div className="flex min-h-80 flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-center">
          <Workflow className="h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-medium">Build your own automations</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            A trigger, a few conditions and what to do — texts, a team-chat post, a note. They run with the built-in automations: same line, same STOP
            rules, never twice for the same event.
          </p>
        </div>
      ) : (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Input
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
              disabled={!canManage}
              aria-label="Flow name"
              className="h-9 max-w-sm text-base font-medium"
            />
            <div className="flex flex-wrap items-center gap-2">
              <ModeSwitch value={draft.mode} onChange={(mode) => edit({ mode })} disabled={!canManage} />
              {canManage && (
                <>
                  <Button size="sm" onClick={() => save()} disabled={pending || !dirty}>
                    {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
                  </Button>
                  <Button size="icon-sm" variant="ghost" onClick={remove} disabled={pending} aria-label="Delete flow">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          </div>
          {draft.mode !== "off" && problems.length > 0 && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-300">
              To switch it on: {problems.join(" ")}
            </p>
          )}

          <div className="flex flex-col items-center rounded-xl border bg-[radial-gradient(circle,var(--border)_1px,transparent_1px)] [background-size:18px_18px] p-5">
            <Node
              tone="trigger"
              icon={TRIGGER_ICON[draft.trigger.type]}
              kicker="When"
              title={TRIGGER_INFO[draft.trigger.type].label}
              summary={triggerSummary(draft.trigger)}
              open={open === "trigger"}
              onToggle={() => setOpen(open === "trigger" ? null : "trigger")}
              warning={eventTrigger && !inboxOn ? "The Inbox automation is off, so texts and calls aren't read: turn it on in Built-in." : null}
            >
              <TriggerEditor t={draft.trigger} onChange={(trigger) => edit({ trigger })} />
            </Node>
            <Connector />
            <Node
              tone="filter"
              icon={Filter}
              kicker="Only if"
              title="Conditions"
              summary={conditionSummary(draft.conditions, draft.cooldownMinutes)}
              open={open === "conditions"}
              onToggle={() => setOpen(open === "conditions" ? null : "conditions")}
            >
              <ConditionsEditor
                c={draft.conditions}
                cooldown={draft.cooldownMinutes}
                areas={areas}
                onChange={(conditions) => edit({ conditions })}
                onCooldown={(cooldownMinutes) => edit({ cooldownMinutes })}
              />
            </Node>
            {draft.actions.map((a, i) => (
              <div key={i} className="flex w-full flex-col items-center">
                <Connector />
                <Node
                  tone="action"
                  icon={ACTION_ICON[a.type]}
                  kicker={`Then · step ${i + 1}`}
                  title={ACTION_INFO[a.type].label}
                  summary={actionSummary(a)}
                  open={open === `a${i}`}
                  onToggle={() => setOpen(open === `a${i}` ? null : `a${i}`)}
                  warning={
                    a.type === "notify_team" && !hasTeamChat
                      ? "No team chat is set in Built-in → settings: this step will be skipped."
                      : (a.type === "text_driver" || a.type === "add_note") && draft.trigger.type === "trip_status"
                        ? "Uses the run's driver; runs without one are skipped for this step."
                        : null
                  }
                  tools={
                    canManage && (
                      <>
                        <Button size="icon-sm" variant="ghost" disabled={i === 0} aria-label="Move up" onClick={() => {
                          const next = [...draft.actions];
                          [next[i - 1], next[i]] = [next[i], next[i - 1]];
                          edit({ actions: next });
                        }}>
                          <ChevronUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="icon-sm" variant="ghost" aria-label="Remove step" onClick={() => edit({ actions: draft.actions.filter((_, k) => k !== i) })}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    )
                  }
                >
                  <ActionEditor a={a} onChange={(na) => edit({ actions: draft.actions.map((x, k) => (k === i ? na : x)) })} />
                </Node>
              </div>
            ))}
            {canManage && draft.actions.length < 8 && (
              <>
                <Connector />
                <div className="flex flex-wrap justify-center gap-1.5 rounded-xl border border-dashed bg-card/80 p-2">
                  {ACTION_TYPES.map((k) => {
                    const Icon = ACTION_ICON[k];
                    return (
                      <Button
                        key={k}
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          edit({ actions: [...draft.actions, defaultAction(k)] });
                          setOpen(`a${draft.actions.length}`);
                        }}
                      >
                        <Plus className="h-3 w-3" />
                        <Icon className="h-3.5 w-3.5" /> {ACTION_INFO[k].label}
                      </Button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Try it */}
          <div className="space-y-3 rounded-xl border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium">Try it on today&apos;s data</p>
                <p className="text-xs text-muted-foreground">Shows who it would reach and when. Nothing is sent.</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={runPreview} disabled={busy !== null}>
                  {busy === "preview" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />} Preview
                </Button>
                {draft.id && (
                  <Button size="sm" variant="ghost" onClick={loadActivity} disabled={busy !== null}>
                    {busy === "activity" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />} Activity
                  </Button>
                )}
              </div>
            </div>
            {preview && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  {preview.scope}: <span className="font-medium text-foreground">{preview.total === 0 ? "nothing would fire" : `${preview.total} would fire`}</span>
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
                  Last messages from this flow{saved?.lastFiredAt ? ` · last fired ${saved.lastFiredAt.toLocaleString()}` : ""}.
                </p>
                {activity.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing yet.</p>
                ) : (
                  <ul className="divide-y rounded-lg border text-sm">
                    {activity.map((m) => (
                      <li key={m.id} className="flex items-baseline gap-3 px-3 py-1.5">
                        <span className="w-28 shrink-0 text-xs text-muted-foreground tabular-nums">{m.createdAt.toLocaleString([], { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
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
          </div>
        </section>
      )}
    </div>
  );
}
