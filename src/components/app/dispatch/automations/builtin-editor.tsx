"use client";

import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  REPLY_INTENTS,
  type Feature,
  type FeatureMode,
  type MessagingSettings,
  type MessagingTemplates,
  type ReplyIntent,
} from "@/lib/dispatch/messaging/config";
import { RUN_STATUSES } from "@/lib/dispatch/messaging/flows";
import { BilingualFields, Block, Chips, DayChips, Hour, ListInput, ModeSwitch, Num, Sentence, Variables, WEEKDAYS_LONG } from "./controls";
import { Warn } from "./flow-editor";

const REPLY_TITLE: Record<ReplyIntent, string> = {
  checking_in: "They're checking in",
  running_late: "They're running late",
  arrived: "They arrived",
  issue: "They report an emergency",
  unknown: "Anything else",
};

export interface BuiltInDraft {
  settings: MessagingSettings;
  templates: MessagingTemplates;
  /** Comma-separated text fields, kept as typed until saved. */
  emergency: string;
  skipDates: string;
}

/**
 * The settings of one standard automation, and only its own: the numbers
 * that shape when it runs and the texts it sends.
 */
export function BuiltInEditor({
  feature,
  mode,
  onMode,
  draft,
  onChange,
  canManage,
  hasTeamChat,
  inboxOn,
}: {
  feature: Feature;
  mode: FeatureMode;
  onMode: (m: FeatureMode) => void;
  draft: BuiltInDraft;
  onChange: (d: BuiltInDraft) => void;
  canManage: boolean;
  hasTeamChat: boolean;
  inboxOn: boolean;
}) {
  const s = draft.settings;
  const t = draft.templates;
  const set = <K extends keyof MessagingSettings>(k: K, v: MessagingSettings[K]) => onChange({ ...draft, settings: { ...s, [k]: v } });
  const setT = (patch: Partial<MessagingTemplates>) => onChange({ ...draft, templates: { ...t, ...patch } });
  const needsInbox = feature === "autoReply" || feature === "missedCall";

  return (
    <fieldset disabled={!canManage} className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2.5">
        <p className="text-sm text-muted-foreground">
          {mode === "live" ? "On: it sends for real." : mode === "shadow" ? "Test: it writes what it would send to Messages, and sends nothing." : "Off: it does nothing."}
        </p>
        <ModeSwitch label="Mode" value={mode} onChange={onMode} disabled={!canManage} />
      </div>
      {needsInbox && !inboxOn && <Warn>Reading texts and calls is off, so this can&apos;t run. Turn it on at the top of Automations.</Warn>}

      {feature === "reminders" && (
        <>
          <Block title="When">
            <Sentence>
              Text the driver
              <Num label="Minutes before pickup" min={5} value={s.reminderLeadMinutes} onChange={(n) => set("reminderLeadMinutes", n)} />
              minutes before pickup, if the run is still
            </Sentence>
            <Chips label="Run status" options={RUN_STATUSES.slice(0, 2)} value={s.reminderStatuses} onChange={(v) => set("reminderStatuses", v)} />
            <p className="text-xs text-muted-foreground">Once per driver and pickup.</p>
          </Block>
          <Block title="Text">
            <BilingualFields label="Pickup reminder" value={t.reminder} onChange={(reminder) => setT({ reminder })} />
            <Variables names={["first_name", "company", "pickup_time"]} />
          </Block>
        </>
      )}

      {feature === "closeNudges" && (
        <>
          <Block title="When" hint="Only drivers marked “Remind to close trips” on their profile.">
            <Sentence>
              <Num label="Minutes after the run ends" value={s.closeNudgeMinutesAfter} onChange={(n) => set("closeNudgeMinutesAfter", n)} />
              minutes after a run ends, if it&apos;s still open. Not after
              <Hour label="Last hour" value={s.closeNudgeCutoffHour} onChange={(n) => set("closeNudgeCutoffHour", n)} />.
            </Sentence>
          </Block>
          <Block title="Text">
            <BilingualFields label="Close-trip reminder" value={t.closeNudge} onChange={(closeNudge) => setT({ closeNudge })} />
            <Variables names={["first_name", "company", "end_time"]} />
          </Block>
        </>
      )}

      {feature === "autoReply" && (
        <>
          <Block title="When">
            <Sentence>
              Answer
              <Num label="Seconds to wait" value={s.autoReplyDelaySeconds} onChange={(n) => set("autoReplyDelaySeconds", n)} />
              seconds after a text arrives, unless someone on the team answered first. At most once every
              <Num label="Minutes between answers" value={s.autoReplyCooldownMinutes} onChange={(n) => set("autoReplyCooldownMinutes", n)} />
              minutes per number.
            </Sentence>
            <p className="text-xs text-muted-foreground">A plain “thanks” and STOP never get an answer.</p>
          </Block>
          <Block title="Quiet hours" hint="The team answers by hand then, so no auto-replies go out.">
            <DayChips label="Quiet days" value={s.quietWeekdays} onChange={(v) => set("quietWeekdays", v)} />
            <Sentence>
              from
              <Input type="time" aria-label="Quiet from" value={s.quietStart} onChange={(e) => set("quietStart", e.target.value)} className="mx-1 h-8 w-28" />
              to
              <Input type="time" aria-label="Quiet until" value={s.quietEnd} onChange={(e) => set("quietEnd", e.target.value)} className="mx-1 h-8 w-28" />
            </Sentence>
          </Block>
          <Block title="Answers" hint="The answer depends on what the driver wrote.">
            {REPLY_INTENTS.map((k) => (
              <details key={k} className="group rounded-lg border">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 text-sm font-medium">
                  {REPLY_TITLE[k]}
                  <span className="line-clamp-1 max-w-[55%] text-xs font-normal text-muted-foreground group-open:hidden">{t.replies[k].en || t.replies[k].es || t.replies[k].pt || "Empty"}</span>
                </summary>
                <div className="space-y-2 border-t p-3">
                  <BilingualFields label={REPLY_TITLE[k]} rows={3} value={t.replies[k]} onChange={(v) => setT({ replies: { ...t.replies, [k]: v } })} />
                </div>
              </details>
            ))}
            <details className="group rounded-lg border">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 text-sm font-medium">
                A number that isn&apos;t a driver
                <span className="line-clamp-1 max-w-[55%] text-xs font-normal text-muted-foreground group-open:hidden">{t.unregistered.en || "Empty"}</span>
              </summary>
              <div className="space-y-2 border-t p-3">
                <p className="text-xs text-muted-foreground">We don&apos;t know who they are: it goes in English and Spanish, or in Portuguese when they wrote in Portuguese.</p>
                <BilingualFields label="Unknown number" rows={3} value={t.unregistered} onChange={(unregistered) => setT({ unregistered })} />
              </div>
            </details>
            <Variables names={["first_name", "time"]} />
          </Block>
        </>
      )}

      {feature === "missedCall" && (
        <>
          <Block title="When">
            <Sentence>
              Right after the line misses a call. Not after
              <Hour label="Last hour" value={s.missedCallCutoffHour} onChange={(n) => set("missedCallCutoffHour", n)} />, and at most once every
              <Num label="Minutes between texts" value={s.missedCallCooldownMinutes} onChange={(n) => set("missedCallCooldownMinutes", n)} />
              minutes per number.
            </Sentence>
          </Block>
          <Block title="Text">
            <BilingualFields label="Missed-call text" value={t.missedCall} onChange={(missedCall) => setT({ missedCall })} />
            <Variables names={["first_name", "company"]} />
          </Block>
        </>
      )}

      {feature === "alerts" && (
        <>
          {!hasTeamChat && <Warn>No team chat is set yet (Settings), so nothing can be posted.</Warn>}
          <Block title="What gets posted" hint="Runs at risk, runs left open, and every text drivers send the line.">
            <Sentence>
              Post a run that&apos;s still open
              <Num label="Minutes overdue" value={s.overdueAlertMinutes} onChange={(n) => set("overdueAlertMinutes", n)} />
              minutes after it should have closed.
            </Sentence>
            <Sentence>
              Post non-urgent things only between
              <Hour label="From" value={s.businessStartHour} onChange={(n) => set("businessStartHour", n)} />
              and
              <Hour label="Until" value={s.businessEndHour} onChange={(n) => set("businessEndHour", n)} />.
            </Sentence>
          </Block>
          <Block title="Emergencies" hint="When a driver reports an emergency, these phones get a text too.">
            <Input value={draft.emergency} aria-label="Emergency phones" onChange={(e) => onChange({ ...draft, emergency: e.target.value })} placeholder="(555) 123-4567, (555) 987-6543" />
          </Block>
        </>
      )}

      {feature === "tips" && (
        <>
          <Block title="When">
            <Sentence>
              Every
              <select
                aria-label="Day"
                value={s.tipWeekday}
                onChange={(e) => set("tipWeekday", Number(e.target.value))}
                className="mx-1 h-8 rounded-md border bg-background px-2 text-sm"
              >
                {WEEKDAYS_LONG.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
              between
              <Hour label="From" value={s.tipStartHour} onChange={(n) => set("tipStartHour", n)} />
              and
              <Hour label="Until" value={s.tipEndHour} onChange={(n) => set("tipEndHour", n)} />, one tip to every active driver.
            </Sentence>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Skip these weeks (a broadcast goes out instead)</span>
              <ListInput
                label="Skip dates"
                value={draft.skipDates ? draft.skipDates.split(/[,\s]+/).filter(Boolean) : []}
                onChange={(v) => onChange({ ...draft, skipDates: v.join(", ") })}
                placeholder="2026-12-23, 2026-12-30"
              />
            </label>
          </Block>
          <Block title={`Tips (${t.tips.length})`} hint="They go out in order, one a week, and start over at the end.">
            {t.tips.map((tip, i) => (
              <div key={i} className="space-y-2 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Tip {i + 1}</span>
                  {canManage && (
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove tip ${i + 1}`} onClick={() => setT({ tips: t.tips.filter((_, j) => j !== i) })}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                <BilingualFields label={`Tip ${i + 1}`} rows={3} value={tip} onChange={(v) => setT({ tips: t.tips.map((x, j) => (j === i ? v : x)) })} />
              </div>
            ))}
            {canManage && (
              <Button type="button" size="sm" variant="outline" onClick={() => setT({ tips: [...t.tips, { en: "", es: "", pt: "" }] })}>
                <Plus className="h-3.5 w-3.5" /> Add a tip
              </Button>
            )}
          </Block>
        </>
      )}

      {feature === "broadcasts" && (
        <Block title="How it works">
          <p className="text-sm text-muted-foreground">
            Broadcasts are written and scheduled in{" "}
            <Link href="/dispatch/broadcasts" className="font-medium text-foreground underline underline-offset-2">
              Messages → Broadcasts
            </Link>
            . This switch decides whether the scheduled ones actually go out. They&apos;re sent {s.sendBatch} a minute, a few seconds apart, so the
            line isn&apos;t flagged.
          </p>
        </Block>
      )}
    </fieldset>
  );
}
