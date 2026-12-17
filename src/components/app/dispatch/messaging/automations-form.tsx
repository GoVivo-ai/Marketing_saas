"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Play, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  FEATURES,
  FEATURE_INFO,
  REPLY_INTENTS,
  type Bilingual,
  type Feature,
  type FeatureMode,
  type MessagingSettings,
  type MessagingTemplates,
} from "@/lib/dispatch/messaging/config";
import { runMessagingTickNow, saveMessagingSetup, sendTestText } from "@/lib/actions/dispatch-messaging";
import { SmsField } from "./sms-field";

const lbl = "text-xs font-medium text-muted-foreground";
const selectClass = "h-8 w-full rounded-md border bg-background px-2 text-sm";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const MODE_LABEL: Record<FeatureMode, string> = { off: "Off", shadow: "Shadow", live: "Live" };

function ModeSwitch({
  value,
  onChange,
  modes,
  disabled,
  label,
}: {
  value: FeatureMode;
  onChange: (m: FeatureMode) => void;
  modes: FeatureMode[];
  disabled?: boolean;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border bg-muted/40 p-0.5">
      {modes.map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={value === m}
          disabled={disabled}
          onClick={() => onChange(m)}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed",
            value === m
              ? m === "live"
                ? "bg-emerald-600 text-white shadow-sm"
                : m === "shadow"
                  ? "bg-violet-600 text-white shadow-sm"
                  : "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {m === "live" && modes.length === 2 ? "On" : MODE_LABEL[m]}
        </button>
      ))}
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  suffix,
  min = 0,
  max,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  suffix?: string;
  min?: number;
  max?: number;
}) {
  return (
    <label className="space-y-1.5">
      <span className={lbl}>{label}</span>
      <span className="flex items-center gap-1.5">
        <Input
          type="number"
          min={min}
          max={max}
          value={Number.isFinite(value) ? value : ""}
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-8 w-20 tabular-nums"
        />
        {suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}
      </span>
    </label>
  );
}

function BilingualEditor({
  title,
  hint,
  value,
  onChange,
}: {
  title: string;
  hint?: string;
  value: Bilingual;
  onChange: (b: Bilingual) => void;
}) {
  return (
    <details className="group rounded-lg border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium">
        {title}
        <span className="line-clamp-1 max-w-[60%] text-xs font-normal text-muted-foreground group-open:hidden">
          {value.en || value.es || value.pt || "Empty"}
        </span>
      </summary>
      <div className="grid gap-3 border-t p-3 sm:grid-cols-2">
        {hint && <p className="text-[11px] text-muted-foreground sm:col-span-2">{hint}</p>}
        <div className="space-y-1.5">
          <span className={lbl}>English</span>
          <SmsField value={value.en} onChange={(en) => onChange({ ...value, en })} rows={5} ariaLabel={`${title} — English`} />
        </div>
        <div className="space-y-1.5">
          <span className={lbl}>Spanish</span>
          <SmsField value={value.es} onChange={(es) => onChange({ ...value, es })} rows={5} ariaLabel={`${title} — Spanish`} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <span className={lbl}>Portuguese (optional)</span>
          <SmsField value={value.pt} onChange={(pt) => onChange({ ...value, pt })} rows={4} ariaLabel={`${title} — Portuguese`} />
        </div>
      </div>
    </details>
  );
}

const REPLY_TITLE: Record<(typeof REPLY_INTENTS)[number], string> = {
  checking_in: "Reply · checking in",
  running_late: "Reply · running late",
  arrived: "Reply · arrived",
  issue: "Reply · emergency",
  unknown: "Reply · anything else",
};

export interface LineOption {
  id: string;
  name: string;
  email: string;
  phone: string | null;
}

export function AutomationsForm({
  canManage,
  senderUserId: initialSender,
  lines,
  features: initialFeatures,
  settings: initialSettings,
  templates: initialTemplates,
}: {
  canManage: boolean;
  senderUserId: string | null;
  lines: LineOption[];
  features: Record<Feature, FeatureMode>;
  settings: MessagingSettings;
  templates: MessagingTemplates;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [sender, setSender] = useState(initialSender ?? "");
  const [features, setFeatures] = useState(initialFeatures);
  const [s, setS] = useState(initialSettings);
  const [t, setT] = useState(initialTemplates);
  const [emergency, setEmergency] = useState(initialSettings.emergencyPhones.join(", "));
  const [skipDates, setSkipDates] = useState(initialSettings.tipSkipDates.join(", "));
  const [testPhone, setTestPhone] = useState("");
  const set = <K extends keyof MessagingSettings>(k: K, v: MessagingSettings[K]) => setS((p) => ({ ...p, [k]: v }));
  const ro = !canManage;

  const save = () =>
    start(async () => {
      const goingLive = FEATURES.filter((f) => features[f] === "live" && initialFeatures[f] !== "live");
      if (
        goingLive.length &&
        !window.confirm(
          `These will start texting drivers for real: ${goingLive.map((f) => FEATURE_INFO[f].label).join(", ")}.\n\nMake sure the same thing is turned off anywhere else, or drivers get it twice. Continue?`,
        )
      )
        return;
      const res = await saveMessagingSetup({
        senderUserId: sender || null,
        features,
        settings: {
          ...s,
          emergencyPhones: emergency.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean),
          tipSkipDates: skipDates.split(/[,;\s]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)),
        },
        templates: t,
      });
      if (res.ok) {
        toast.success("Messaging saved.");
        router.refresh();
      } else toast.error(res.message);
    });

  const runNow = () =>
    start(async () => {
      const res = await runMessagingTickNow();
      if (res.ok) toast.success(res.info ?? "Done.");
      else toast.error(res.message);
      router.refresh();
    });

  const test = () =>
    start(async () => {
      const res = await sendTestText(testPhone, `Test from the dispatch line. ${t.reminder.en.slice(0, 120)}`);
      if (res.ok) toast.success("Test text sent.");
      else toast.error(res.message);
    });

  return (
    <div className="space-y-5 pb-20">
      <Card>
        <CardHeader>
          <CardTitle>Sending line</CardTitle>
          <CardDescription>
            Whose RingCentral connection the automations use. Drivers see that number, and replies to it come back here.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <label className="space-y-1.5">
            <span className={lbl}>Line</span>
            <select value={sender} onChange={(e) => setSender(e.target.value)} className={selectClass} disabled={ro}>
              <option value="">No line — nothing can be sent</option>
              {lines.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.phone} · {l.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <Input
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
              placeholder="Test to (555) 123-4567"
              className="h-8 w-48"
              inputMode="tel"
              aria-label="Test phone"
            />
            <Button size="sm" variant="outline" onClick={test} disabled={pending || !testPhone || !initialSender}>
              <Send className="h-3.5 w-3.5" /> Send test
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Automations</CardTitle>
              <CardDescription className="max-w-2xl">
                <b>Shadow</b> logs what an automation would send without sending it — run it next to the system it
                replaces, compare, then switch it to <b>Live</b> and turn the old one off.
              </CardDescription>
            </div>
            {canManage && (
              <Button size="sm" variant="outline" onClick={runNow} disabled={pending}>
                <Play className="h-3.5 w-3.5" /> Run now
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="divide-y">
          {FEATURES.map((f) => (
            <div key={f} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 max-w-xl">
                <p className="text-sm font-medium">{FEATURE_INFO[f].label}</p>
                <p className="text-xs text-muted-foreground">{FEATURE_INFO[f].description}</p>
              </div>
              <ModeSwitch
                label={FEATURE_INFO[f].label}
                value={features[f]}
                modes={f === "inbox" ? ["off", "live"] : ["off", "shadow", "live"]}
                onChange={(m) => setFeatures((p) => ({ ...p, [f]: m }))}
                disabled={ro}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      <fieldset disabled={ro} className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Timing</CardTitle>
            <CardDescription>Times are the client&apos;s local time ({s.timezone}); each driver&apos;s state sets their zone.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <NumberField label="Reminder before pickup" value={s.reminderLeadMinutes} onChange={(n) => set("reminderLeadMinutes", n)} suffix="min" />
            <NumberField label="Close-trip text after end" value={s.closeNudgeMinutesAfter} onChange={(n) => set("closeNudgeMinutesAfter", n)} suffix="min" />
            <NumberField label="No close-trip texts from" value={s.closeNudgeCutoffHour} onChange={(n) => set("closeNudgeCutoffHour", n)} suffix=":00" max={24} />
            <NumberField label="Overdue-to-close alert after" value={s.overdueAlertMinutes} onChange={(n) => set("overdueAlertMinutes", n)} suffix="min" />
            <NumberField label="Auto-reply waits" value={s.autoReplyDelaySeconds} onChange={(n) => set("autoReplyDelaySeconds", n)} suffix="sec" />
            <NumberField label="One auto-reply per number every" value={s.autoReplyCooldownMinutes} onChange={(n) => set("autoReplyCooldownMinutes", n)} suffix="min" />
            <NumberField label="No missed-call texts from" value={s.missedCallCutoffHour} onChange={(n) => set("missedCallCutoffHour", n)} suffix=":00" max={24} />
            <NumberField label="Chat posts from" value={s.businessStartHour} onChange={(n) => set("businessStartHour", n)} suffix=":00" max={24} />
            <NumberField label="Chat posts until" value={s.businessEndHour} onChange={(n) => set("businessEndHour", n)} suffix=":00" max={24} />
            <NumberField label="Paced texts per minute" value={s.sendBatch} onChange={(n) => set("sendBatch", n)} min={1} max={40} />
            <div className="col-span-2 space-y-1.5 sm:col-span-3">
              <span className={lbl}>Quiet hours for auto-replies (the team answers by hand)</span>
              <div className="flex flex-wrap items-center gap-2">
                {WEEKDAYS.map((d, i) => {
                  const on = s.quietWeekdays.includes(i);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set("quietWeekdays", on ? s.quietWeekdays.filter((x) => x !== i) : [...s.quietWeekdays, i].sort())}
                      className={cn(
                        "rounded-md border px-2 py-1 text-xs",
                        on ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground",
                      )}
                    >
                      {d.slice(0, 3)}
                    </button>
                  );
                })}
                <Input type="time" value={s.quietStart} onChange={(e) => set("quietStart", e.target.value)} className="h-8 w-28" aria-label="Quiet from" />
                <span className="text-xs text-muted-foreground">to</span>
                <Input type="time" value={s.quietEnd} onChange={(e) => set("quietEnd", e.target.value)} className="h-8 w-28" aria-label="Quiet until" />
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Team chat &amp; emergencies</CardTitle>
              <CardDescription>Where alerts and incoming texts are posted, and who gets texted on an emergency.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <label className="space-y-1.5">
                <span className={lbl}>RingCentral team chat id</span>
                <Input value={s.dispatchChatId} onChange={(e) => set("dispatchChatId", e.target.value.trim())} placeholder="162998853638" />
              </label>
              <label className="space-y-1.5">
                <span className={lbl}>Emergency phones (comma-separated)</span>
                <Input value={emergency} onChange={(e) => setEmergency(e.target.value)} placeholder="(555) 123-4567, …" />
              </label>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Weekly tips</CardTitle>
              <CardDescription>One tip a week, in rotation, to every active driver.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1.5">
                  <span className={lbl}>Day</span>
                  <select value={s.tipWeekday} onChange={(e) => set("tipWeekday", Number(e.target.value))} className={selectClass}>
                    {WEEKDAYS.map((d, i) => (
                      <option key={d} value={i}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
                <NumberField label="From" value={s.tipStartHour} onChange={(n) => set("tipStartHour", n)} suffix=":00" max={23} />
                <NumberField label="Until" value={s.tipEndHour} onChange={(n) => set("tipEndHour", n)} suffix=":00" max={24} />
              </div>
              <label className="space-y-1.5">
                <span className={lbl}>Skip these dates (yyyy-mm-dd, a broadcast goes out instead)</span>
                <Input value={skipDates} onChange={(e) => setSkipDates(e.target.value)} placeholder="2026-12-23" />
              </label>
            </CardContent>
          </Card>
        </div>
      </fieldset>

      <fieldset disabled={ro}>
        <Card>
          <CardHeader>
            <CardTitle>Messages</CardTitle>
            <CardDescription>
              Placeholders: <code>{"{first_name}"}</code>, <code>{"{company}"}</code>, <code>{"{pickup_time}"}</code>{" "}
              (reminders), <code>{"{end_time}"}</code> (close-trip), <code>{"{time}"}</code> (replies). Drivers with no
              language set get English and Spanish; Portuguese speakers get the Portuguese version, or English and
              Spanish when it&apos;s empty.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            <BilingualEditor title="Pickup reminder" value={t.reminder} onChange={(v) => setT({ ...t, reminder: v })} />
            <BilingualEditor title="Close-trip reminder" value={t.closeNudge} onChange={(v) => setT({ ...t, closeNudge: v })} />
            <BilingualEditor title="Missed-call text" value={t.missedCall} onChange={(v) => setT({ ...t, missedCall: v })} />
            <BilingualEditor
              title="Reply to an unknown number"
              hint="We don't know who they are: it goes in English and Spanish, or in Portuguese when they wrote in Portuguese."
              value={t.unregistered}
              onChange={(v) => setT({ ...t, unregistered: v })}
            />
            {REPLY_INTENTS.map((k) => (
              <BilingualEditor
                key={k}
                title={REPLY_TITLE[k]}
                value={t.replies[k]}
                onChange={(v) => setT({ ...t, replies: { ...t.replies, [k]: v } })}
              />
            ))}
            <div className="mt-3 space-y-2">
              <p className="text-sm font-medium">Weekly tips ({t.tips.length})</p>
              {t.tips.map((tip, i) => (
                <div key={i} className="flex items-start gap-2">
                  <div className="flex-1">
                    <BilingualEditor
                      title={`Tip ${i + 1}`}
                      value={tip}
                      onChange={(v) => setT({ ...t, tips: t.tips.map((x, j) => (j === i ? v : x)) })}
                    />
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove tip ${i + 1}`}
                    onClick={() => setT({ ...t, tips: t.tips.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={() => setT({ ...t, tips: [...t.tips, { en: "", es: "", pt: "" }] })}>
                <Plus className="h-3.5 w-3.5" /> Add tip
              </Button>
            </div>
          </CardContent>
        </Card>
      </fieldset>

      {canManage && (
        <div className="sticky bottom-4 z-10 flex justify-end pr-16">
          <Button onClick={save} disabled={pending} className="shadow-lg">
            {pending && <Loader2 className="h-4 w-4 animate-spin" />}
            Save messaging
          </Button>
        </div>
      )}
    </div>
  );
}
