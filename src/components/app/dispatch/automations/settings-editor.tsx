"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Play, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MessagingSettings } from "@/lib/dispatch/messaging/config";
import { runMessagingTickNow, sendTestText } from "@/lib/actions/dispatch-messaging";
import { Block, Num, Sentence } from "./controls";

export interface LineOption {
  id: string;
  name: string;
  email: string;
  phone: string | null;
}

/** What every automation shares: the line that sends, the team chat, the pace. */
export function SettingsEditor({
  sender,
  onSender,
  savedSender,
  lines,
  settings,
  onSettings,
  canManage,
}: {
  sender: string;
  onSender: (id: string) => void;
  savedSender: string | null;
  lines: LineOption[];
  settings: MessagingSettings;
  onSettings: (s: MessagingSettings) => void;
  canManage: boolean;
}) {
  const router = useRouter();
  const [testPhone, setTestPhone] = useState("");
  const [pending, start] = useTransition();
  const set = <K extends keyof MessagingSettings>(k: K, v: MessagingSettings[K]) => onSettings({ ...settings, [k]: v });

  const test = () =>
    start(async () => {
      const r = await sendTestText(testPhone, "Test from the dispatch line.");
      if (r.ok) toast.success("Test text sent.");
      else toast.error(r.message);
    });
  const runNow = () =>
    start(async () => {
      const r = await runMessagingTickNow();
      if (r.ok) toast.success(r.info ?? "Done.");
      else toast.error(r.message);
      router.refresh();
    });

  return (
    <fieldset disabled={!canManage} className="space-y-7">
      <Block title="Sending line" hint="The RingCentral number drivers see. Their replies to it come back to Messages.">
        <select
          aria-label="Sending line"
          value={sender}
          onChange={(e) => onSender(e.target.value)}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
        >
          <option value="">No line, so nothing can be sent</option>
          {lines.map((l) => (
            <option key={l.id} value={l.id}>
              {l.phone} · {l.name}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={testPhone}
            onChange={(e) => setTestPhone(e.target.value)}
            placeholder="Your phone"
            inputMode="tel"
            aria-label="Phone for a test text"
            className="h-8 w-48"
          />
          <Button type="button" size="sm" variant="outline" onClick={test} disabled={pending || !testPhone || !savedSender}>
            <Send className="h-3.5 w-3.5" /> Send a test text
          </Button>
          {!savedSender && <span className="text-xs text-muted-foreground">Save a line first.</span>}
        </div>
      </Block>

      <Block title="Team chat" hint="The RingCentral chat where alerts and drivers' texts are posted.">
        <Input
          aria-label="Team chat id"
          value={settings.dispatchChatId}
          onChange={(e) => set("dispatchChatId", e.target.value.trim())}
          placeholder="Chat id, e.g. 162998853638"
        />
      </Block>

      <Block title="Pace" hint="Tips and broadcasts go out a few at a time so carriers don't flag the line.">
        <Sentence>
          Send
          <Num label="Texts per minute" min={1} max={40} value={settings.sendBatch} onChange={(n) => set("sendBatch", n)} />
          texts a minute.
        </Sentence>
      </Block>

      <Block title="Time zone" hint="Each driver's state sets their own; this is for everyone else.">
        <p className="text-sm">{settings.timezone.replace(/_/g, " ")}</p>
      </Block>

      {canManage && (
        <Block title="Run now" hint="Automations check every minute on their own. This runs one check right away.">
          <Button type="button" size="sm" variant="outline" onClick={runNow} disabled={pending}>
            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Run automations now
          </Button>
        </Block>
      )}
    </fieldset>
  );
}
