"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  BellRing,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Clock,
  FilePlus2,
  Lightbulb,
  Loader2,
  Megaphone,
  MessageSquareReply,
  PhoneMissed,
  Plus,
  Settings2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { displayPhone } from "@/lib/dispatch/normalize";
import type { Feature, FeatureMode, MessagingSettings, MessagingTemplates } from "@/lib/dispatch/messaging/config";
import type { FlowRow } from "@/lib/dispatch/messaging/flow-data";
import type { TriggerType } from "@/lib/dispatch/messaging/flows";
import { saveMessagingSetup, setAutomationMode } from "@/lib/actions/dispatch-messaging";
import { deleteFlow, saveFlow, setFlowMode } from "@/lib/actions/dispatch-flows";
import { ModeSwitch, WEEKDAYS_LONG } from "./controls";
import { BuiltInEditor, type BuiltInDraft } from "./builtin-editor";
import { FlowCanvas } from "./flow-canvas";
import { FLOW_TEMPLATES, FlowEditor, TRIGGER_ICON, blankFlow, flowSentence, toFlowDraft, type FlowDraft } from "./flow-editor";
import { SettingsEditor, type LineOption } from "./settings-editor";

type Counts = Record<string, { sent: number; test: number }>;
type Group = "runs" | "replies" | "team" | "schedule";

const GROUPS: { key: Group; title: string; hint: string }[] = [
  { key: "runs", title: "Around runs", hint: "Before a pickup, after a drop-off, when a run changes." },
  { key: "replies", title: "When a driver texts or calls", hint: "Needs reading texts and calls on." },
  { key: "team", title: "Team alerts", hint: "Posts to the team chat." },
  { key: "schedule", title: "On a schedule", hint: "Set days and times." },
];

const TRIGGER_GROUP: Record<TriggerType, Group> = {
  before_pickup: "runs",
  after_dropoff: "runs",
  trip_status: "runs",
  text_received: "replies",
  missed_call: "replies",
  schedule: "schedule",
};

/** The standard automations, as rows: what they're called, what they do in one line, where they sit. */
const BUILT_INS: { feature: Exclude<Feature, "inbox">; name: string; icon: typeof Clock; group: Group; kinds: string[]; sentence: (s: MessagingSettings) => string }[] = [
  {
    feature: "reminders",
    name: "Pickup reminder",
    icon: Clock,
    group: "runs",
    kinds: ["reminder"],
    sentence: (s) => `${s.reminderLeadMinutes} min before pickup, if the run isn't accepted → text the driver`,
  },
  {
    feature: "closeNudges",
    name: "Close-trip reminder",
    icon: ClipboardCheck,
    group: "runs",
    kinds: ["close_nudge"],
    sentence: (s) => `${s.closeNudgeMinutesAfter} min after a run ends, if it's still open → text the driver`,
  },
  {
    feature: "autoReply",
    name: "Auto-reply",
    icon: MessageSquareReply,
    group: "replies",
    kinds: ["auto_reply"],
    sentence: (s) => `A driver texts → answer after ${s.autoReplyDelaySeconds} s, unless someone already did`,
  },
  {
    feature: "missedCall",
    name: "Missed-call text",
    icon: PhoneMissed,
    group: "replies",
    kinds: ["missed_call_text"],
    sentence: () => "The line misses a call → ask the driver to text instead",
  },
  {
    feature: "alerts",
    name: "Team chat alerts",
    icon: BellRing,
    group: "team",
    kinds: ["alert", "relay", "escalation"],
    sentence: () => "Runs at risk or left open, and drivers' texts → post to the team chat",
  },
  {
    feature: "tips",
    name: "Weekly tip",
    icon: Lightbulb,
    group: "schedule",
    kinds: ["tip"],
    sentence: (s) => `Every ${WEEKDAYS_LONG[s.tipWeekday]} → one tip to every active driver`,
  },
  {
    feature: "broadcasts",
    name: "Broadcasts",
    icon: Megaphone,
    group: "schedule",
    kinds: ["broadcast"],
    sentence: (s) => `A broadcast is due → send it, ${s.sendBatch} texts a minute`,
  },
];

type Panel =
  | { type: "builtin"; feature: Exclude<Feature, "inbox">; mode: FeatureMode; draft: BuiltInDraft }
  | { type: "flow"; draft: FlowDraft }
  | { type: "new" }
  | { type: "settings"; sender: string; settings: MessagingSettings };

type Confirm = { title: string; body: string; action: string; run: () => void };

function activity(c?: { sent: number; test: number }) {
  if (!c || (!c.sent && !c.test)) return "Nothing this week";
  if (c.sent) return `${c.sent} sent this week`;
  return `${c.test} logged in test`;
}

export function AutomationsHome({
  canManage,
  senderUserId,
  sender,
  lines,
  features: initialFeatures,
  settings,
  templates,
  flows,
  counts,
  areas,
  status,
  initialOpen,
}: {
  canManage: boolean;
  senderUserId: string | null;
  sender: { phone: string | null; name: string; connected: boolean } | null;
  lines: LineOption[];
  features: Record<Feature, FeatureMode>;
  settings: MessagingSettings;
  templates: MessagingTemplates;
  flows: FlowRow[];
  counts: Counts;
  areas: string[];
  status: { lastRun: string | null; problem: string | null };
  initialOpen: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [features, setFeatures] = useState(initialFeatures);
  const [flowModes, setFlowModes] = useState<Record<string, FeatureMode>>({});
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // Custom flows open on the canvas; the form stays one click away.
  const [flowView, setFlowView] = useState<"canvas" | "form">("canvas");
  const hasTeamChat = Boolean(settings.dispatchChatId);
  const inboxOn = features.inbox !== "off";

  const builtInDraft = (): BuiltInDraft => ({
    settings: structuredClone(settings),
    templates: structuredClone(templates),
    emergency: settings.emergencyPhones.join(", "),
    skipDates: settings.tipSkipDates.join(", "),
  });
  const openBuiltIn = (feature: Exclude<Feature, "inbox">): Panel => ({ type: "builtin", feature, mode: features[feature], draft: builtInDraft() });
  const [panel, setPanel] = useState<Panel | null>(() => {
    const b = BUILT_INS.find((x) => x.feature === initialOpen);
    return b ? { type: "builtin", feature: b.feature, mode: initialFeatures[b.feature], draft: builtInDraft() } : null;
  });

  const modeOf = (f: FlowRow) => flowModes[f.id] ?? f.mode;
  const askLive = (name: string, run: () => void) =>
    setConfirm({
      title: `Turn on “${name}”?`,
      body: `It will start texting drivers for real from ${sender?.phone ? displayPhone(sender.phone) : "the dispatch line"}. If the same message still goes out from another system, turn that off first, or drivers get it twice.`,
      action: "Turn on",
      run,
    });

  const changeBuiltIn = (feature: Feature, mode: FeatureMode, name: string) => {
    const go = () =>
      start(async () => {
        const r = await setAutomationMode(feature, mode);
        if (!r.ok) return void toast.error(r.message);
        setFeatures((p) => ({ ...p, [feature]: mode }));
        toast.success(`${name}: ${mode === "live" ? "on" : mode === "shadow" ? "test" : "off"}.`);
        router.refresh();
      });
    if (mode === "live" && feature !== "inbox") askLive(name, go);
    else go();
  };
  const changeFlow = (f: FlowRow, mode: FeatureMode) => {
    const go = () =>
      start(async () => {
        const r = await setFlowMode(f.id, mode);
        if (!r.ok) return void toast.error(r.message);
        setFlowModes((p) => ({ ...p, [f.id]: mode }));
        toast.success(`${f.name}: ${mode === "live" ? "on" : mode === "shadow" ? "test" : "off"}.`);
        router.refresh();
      });
    if (mode === "live") askLive(f.name, go);
    else go();
  };

  const saveSetup = (patch: { sender?: string; settings: MessagingSettings; templates?: MessagingTemplates; emergency?: string; skipDates?: string }) =>
    saveMessagingSetup({
      senderUserId: (patch.sender ?? senderUserId) || null,
      features,
      settings: {
        ...patch.settings,
        ...(patch.emergency !== undefined ? { emergencyPhones: patch.emergency.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) } : {}),
        ...(patch.skipDates !== undefined ? { tipSkipDates: patch.skipDates.split(/[,;\s]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)) } : {}),
      },
      templates: patch.templates ?? templates,
    });

  const savePanel = () => {
    if (!panel) return;
    if (panel.type === "builtin") {
      const name = BUILT_INS.find((b) => b.feature === panel.feature)!.name;
      const go = () =>
        start(async () => {
          const d = panel.draft;
          const r = await saveSetup({ settings: d.settings, templates: d.templates, emergency: d.emergency, skipDates: d.skipDates });
          if (!r.ok) return void toast.error(r.message);
          if (panel.mode !== features[panel.feature]) {
            const m = await setAutomationMode(panel.feature, panel.mode);
            if (!m.ok) return void toast.error(m.message);
            setFeatures((p) => ({ ...p, [panel.feature]: panel.mode }));
          }
          toast.success(`${name} saved.`);
          setPanel(null);
          router.refresh();
        });
      if (panel.mode === "live" && features[panel.feature] !== "live") askLive(name, go);
      else go();
    } else if (panel.type === "flow") {
      const d = panel.draft;
      const was = d.id ? (flows.find((f) => f.id === d.id) ? modeOf(flows.find((f) => f.id === d.id)!) : "off") : "off";
      const go = () =>
        start(async () => {
          const r = await saveFlow({ id: d.id, name: d.name, mode: d.mode, definition: d });
          if (!r.ok) return void toast.error(r.message);
          if (d.id) setFlowModes((p) => ({ ...p, [d.id!]: d.mode }));
          toast.success(d.id ? `${d.name} saved.` : `${d.name} created.`);
          setPanel(null);
          router.refresh();
        });
      if (d.mode === "live" && was !== "live") askLive(d.name || "this automation", go);
      else go();
    } else if (panel.type === "settings") {
      start(async () => {
        const r = await saveSetup({ sender: panel.sender, settings: panel.settings });
        if (!r.ok) return void toast.error(r.message);
        toast.success("Settings saved.");
        setPanel(null);
        router.refresh();
      });
    }
  };

  const removeFlow = (d: FlowDraft) =>
    setConfirm({
      title: `Delete “${d.name}”?`,
      body: "It stops right away. Messages it already sent stay in the log.",
      action: "Delete",
      run: () =>
        start(async () => {
          const r = await deleteFlow(d.id!);
          if (!r.ok) return void toast.error(r.message);
          toast.success(`${d.name} deleted.`);
          setPanel(null);
          router.refresh();
        }),
    });

  // ─── Rows ─────────────────────────────────────────────────────────────
  type Row = { key: string; name: string; sentence: string; icon: typeof Clock; custom: boolean; mode: FeatureMode; counts: string; open: () => void; onMode: (m: FeatureMode) => void };
  const rows: Record<Group, Row[]> = { runs: [], replies: [], team: [], schedule: [] };
  for (const b of BUILT_INS) {
    rows[b.group].push({
      key: b.feature,
      name: b.name,
      sentence: b.sentence(settings),
      icon: b.icon,
      custom: false,
      mode: features[b.feature],
      counts: activity(
        b.kinds.reduce(
          (a, k) => ({ sent: a.sent + (counts[k]?.sent ?? 0), test: a.test + (counts[k]?.test ?? 0) }),
          { sent: 0, test: 0 },
        ),
      ),
      open: () => setPanel(openBuiltIn(b.feature)),
      onMode: (m) => changeBuiltIn(b.feature, m, b.name),
    });
  }
  for (const f of flows) {
    rows[TRIGGER_GROUP[f.trigger.type]].push({
      key: f.id,
      name: f.name,
      sentence: flowSentence(f),
      icon: TRIGGER_ICON[f.trigger.type],
      custom: true,
      mode: modeOf(f),
      counts: activity(counts[`flow:${f.id}`]),
      open: () => setPanel({ type: "flow", draft: toFlowDraft(f) }),
      onMode: (m) => changeFlow(f, m),
    });
  }

  const openSettings = () => setPanel({ type: "settings", sender: senderUserId ?? "", settings: structuredClone(settings) });
  const ready = [
    {
      ok: Boolean(sender?.connected),
      title: "Sending line",
      text: sender ? `${displayPhone(sender.phone)} · ${sender.name}${sender.connected ? "" : " (RingCentral disconnected)"}` : "Not picked: nothing can be sent.",
      action: <Button size="xs" variant="outline" onClick={openSettings}>{sender ? "Change" : "Pick a line"}</Button>,
    },
    {
      ok: inboxOn,
      title: "Reading texts and calls",
      text: inboxOn ? "Drivers' texts and missed calls come into Messages." : "Off: replies and text or call automations can't run.",
      action: <ModeSwitch twoState label="Reading texts and calls" value={features.inbox} onChange={(m) => changeBuiltIn("inbox", m, "Reading texts and calls")} disabled={!canManage || pending} />,
    },
    {
      ok: hasTeamChat,
      title: "Team chat",
      text: hasTeamChat ? `Posting to chat ${settings.dispatchChatId}.` : "Not set: team alerts are skipped.",
      action: <Button size="xs" variant="outline" onClick={openSettings}>{hasTeamChat ? "Change" : "Set it"}</Button>,
    },
  ];

  const canvasOpen = panel?.type === "flow" && flowView === "canvas";
  const panelTitle =
    panel?.type === "builtin"
      ? BUILT_INS.find((b) => b.feature === panel.feature)!.name
      : panel?.type === "flow"
        ? panel.draft.id
          ? panel.draft.name || "Automation"
          : "New automation"
        : panel?.type === "new"
          ? "New automation"
          : "Settings";
  const panelHint =
    panel?.type === "builtin"
      ? BUILT_INS.find((b) => b.feature === panel.feature)!.sentence(panel.draft.settings)
      : panel?.type === "flow"
        ? flowSentence(panel.draft)
        : panel?.type === "new"
          ? "Start from an example and adjust it, or from scratch."
          : "Shared by every automation.";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted-foreground">
          Texts and alerts that go out on their own. <span className="text-foreground">Test</span> writes what one would send to Messages without
          sending it; switch it to <span className="text-foreground">On</span> once it looks right.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={openSettings}>
            <Settings2 className="h-3.5 w-3.5" /> Settings
          </Button>
          {canManage && (
            <Button size="sm" onClick={() => setPanel({ type: "new" })}>
              <Plus className="h-3.5 w-3.5" /> New automation
            </Button>
          )}
        </div>
      </div>

      {!canManage && <p className="text-sm text-muted-foreground">Only Vivo admins can change automations.</p>}

      <Card className="gap-0 py-0">
        <div className="grid divide-y md:grid-cols-3 md:divide-x md:divide-y-0">
          {ready.map((r) => (
            <div key={r.title} className="flex items-start gap-2.5 p-4">
              {r.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              )}
              <div className="min-w-0 flex-1 space-y-2">
                <div>
                  <p className="text-sm font-medium">{r.title}</p>
                  <p className="text-xs text-muted-foreground">{r.text}</p>
                </div>
                {canManage && r.action}
              </div>
            </div>
          ))}
        </div>
        {(status.problem || status.lastRun) && (
          <p className={cn("border-t px-4 py-2 text-xs", status.problem ? "bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-300" : "text-muted-foreground")}>
            {status.problem ?? `Last check ${status.lastRun}.`}
          </p>
        )}
      </Card>

      {GROUPS.map((g) => (
        <section key={g.key} className="space-y-2">
          <div className="flex items-baseline gap-2 px-1">
            <h2 className="text-sm font-semibold">{g.title}</h2>
            <p className="text-xs text-muted-foreground">{g.hint}</p>
          </div>
          <Card className="gap-0 py-0">
            <ul className="divide-y">
              {rows[g.key].map((r) => (
                <li key={r.key} className="group flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 transition-colors hover:bg-accent/40">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <r.icon className="h-4 w-4" />
                  </span>
                  <button type="button" onClick={r.open} className="min-w-0 flex-1 basis-48 text-left outline-none focus-visible:underline">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{r.name}</span>
                      {r.custom && <span className="rounded border px-1.5 text-[10px] text-muted-foreground">Custom</span>}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{r.sentence}</span>
                  </button>
                  <span className="hidden w-32 shrink-0 text-right text-xs text-muted-foreground tabular-nums lg:block">{r.counts}</span>
                  <span className="ml-11 sm:ml-0">
                    <ModeSwitch label={r.name} value={r.mode} onChange={r.onMode} disabled={!canManage || pending} />
                  </span>
                  <button type="button" onClick={r.open} aria-label={`Edit ${r.name}`} className="hidden rounded p-1 text-muted-foreground hover:text-foreground sm:block">
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      ))}

      <Sheet open={panel !== null} onOpenChange={(o) => !o && setPanel(null)}>
        <SheetContent
          className={cn(
            "w-full gap-0 data-[side=right]:w-full",
            canvasOpen ? "data-[side=right]:sm:max-w-[min(1280px,96vw)]" : "data-[side=right]:sm:max-w-2xl",
          )}
        >
          <SheetHeader className="border-b">
            <div className="flex flex-wrap items-start justify-between gap-3 pr-10">
              <div className="min-w-0">
                <SheetTitle className="text-lg">{panelTitle}</SheetTitle>
                <SheetDescription>{panelHint}</SheetDescription>
              </div>
              {panel?.type === "flow" && (
                <div role="tablist" aria-label="View" className="inline-flex shrink-0 rounded-lg border p-0.5 text-xs font-medium">
                  {(["canvas", "form"] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      role="tab"
                      aria-selected={flowView === v}
                      onClick={() => setFlowView(v)}
                      className={cn(
                        "rounded-md px-3 py-1 transition-colors",
                        flowView === v ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {v === "canvas" ? "Canvas" : "Form"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </SheetHeader>
          <div className={cn("flex-1", canvasOpen ? "min-h-0 overflow-hidden" : "overflow-y-auto px-4 py-5")}>
            {panel?.type === "builtin" && (
              <BuiltInEditor
                feature={panel.feature}
                mode={panel.mode}
                onMode={(mode) => setPanel({ ...panel, mode })}
                draft={panel.draft}
                onChange={(draft) => setPanel({ ...panel, draft })}
                canManage={canManage}
                hasTeamChat={hasTeamChat}
                inboxOn={inboxOn}
              />
            )}
            {panel?.type === "flow" && canvasOpen && (
              <FlowCanvas
                key={panel.draft.id ?? "new"}
                draft={panel.draft}
                onChange={(draft) => setPanel({ type: "flow", draft })}
                canManage={canManage}
                areas={areas}
                inboxOn={inboxOn}
                hasTeamChat={hasTeamChat}
                lastFiredAt={flows.find((f) => f.id === panel.draft.id)?.lastFiredAt ?? null}
              />
            )}
            {panel?.type === "flow" && !canvasOpen && (
              <FlowEditor
                draft={panel.draft}
                onChange={(draft) => setPanel({ type: "flow", draft })}
                canManage={canManage}
                areas={areas}
                inboxOn={inboxOn}
                hasTeamChat={hasTeamChat}
                lastFiredAt={flows.find((f) => f.id === panel.draft.id)?.lastFiredAt ?? null}
              />
            )}
            {panel?.type === "settings" && (
              <SettingsEditor
                sender={panel.sender}
                onSender={(s) => setPanel({ ...panel, sender: s })}
                savedSender={senderUserId}
                lines={lines}
                settings={panel.settings}
                onSettings={(s) => setPanel({ ...panel, settings: s })}
                canManage={canManage}
              />
            )}
            {panel?.type === "new" && (
              <div className="space-y-2">
                {FLOW_TEMPLATES.map((tp) => (
                  <button
                    key={tp.title}
                    type="button"
                    onClick={() => setPanel({ type: "flow", draft: { ...structuredClone(tp.draft), id: null, mode: "off" } })}
                    className="flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent/40"
                  >
                    {(() => {
                      const Icon = TRIGGER_ICON[tp.draft.trigger.type];
                      return <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />;
                    })()}
                    <span>
                      <span className="block text-sm font-medium">{tp.title}</span>
                      <span className="block text-xs text-muted-foreground">{tp.blurb}</span>
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setPanel({ type: "flow", draft: blankFlow() })}
                  className="flex w-full items-start gap-3 rounded-lg border border-dashed p-3 text-left transition-colors hover:bg-accent/40"
                >
                  <FilePlus2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <span>
                    <span className="block text-sm font-medium">Start from scratch</span>
                    <span className="block text-xs text-muted-foreground">Pick when it runs and what it does.</span>
                  </span>
                </button>
              </div>
            )}
          </div>
          {panel && panel.type !== "new" && canManage && (
            <SheetFooter className="flex-row items-center border-t pr-20">
              {panel.type === "flow" && panel.draft.id && (
                <Button variant="ghost" size="sm" className="text-red-700 hover:text-red-800 dark:text-red-400" onClick={() => removeFlow(panel.draft)} disabled={pending}>
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </Button>
              )}
              <span className="flex-1" />
              <Button variant="ghost" size="sm" onClick={() => setPanel(null)} disabled={pending}>
                Cancel
              </Button>
              <Button size="sm" onClick={savePanel} disabled={pending}>
                {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {panel.type === "flow" && !panel.draft.id ? "Create" : "Save"}
              </Button>
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>

      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{confirm?.title}</DialogTitle>
            <DialogDescription>{confirm?.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant={confirm?.action === "Delete" ? "destructive" : "default"}
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                c?.run();
              }}
            >
              {confirm?.action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
