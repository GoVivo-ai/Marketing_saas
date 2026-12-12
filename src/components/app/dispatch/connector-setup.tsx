"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { issueConnectorToken, updateConnectorAlerts, updateConnectorSchedule } from "@/lib/actions/portal-connector";

/** Creates the connection or replaces its token; shows the new token exactly once. */
export function IssueTokenButton({ hasToken, appUrl }: { hasToken: boolean; appUrl: string }) {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const close = () => {
    setToken(null);
    router.refresh();
  };
  const [pending, start] = useTransition();

  const issue = () => {
    if (hasToken && !window.confirm("Replace the token? The connector stops working until it gets the new one.")) return;
    start(async () => {
      const res = await issueConnectorToken();
      if (!res.ok) toast.error(res.message);
      else setToken(res.token);
    });
  };

  const env = token ? `MARTECH_URL=${appUrl}\nCONNECTOR_TOKEN=${token}` : "";
  const copy = async () => {
    await navigator.clipboard.writeText(env);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <>
      <Button variant={hasToken ? "outline" : "default"} size={hasToken ? "sm" : "default"} onClick={issue} disabled={pending}>
        <KeyRound className="h-3.5 w-3.5" />
        {hasToken ? "Replace token" : "Set up the connector"}
      </Button>
      <Dialog open={!!token} onOpenChange={(open) => !open && close()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Connector token</DialogTitle>
            <DialogDescription>
              Put these two lines in the connector&apos;s <code className="text-xs">.env</code> on the machine that runs it.
              The token is shown only now; if it&apos;s lost, replace it.
            </DialogDescription>
          </DialogHeader>
          <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed select-all">{env}</pre>
          <DialogFooter>
            <Button variant="outline" onClick={copy}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </Button>
            <Button onClick={close}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const hourLabel = (h: number) => {
  if (h === 0 || h === 24) return "12 a.m.";
  if (h === 12) return "12 p.m.";
  return h < 12 ? `${h} a.m.` : `${h - 12} p.m.`;
};
const HOURS = Array.from({ length: 25 }, (_, h) => h);
const INTERVALS = [5, 10, 15, 20, 30, 45, 60];

const selectClass = "h-9 rounded-md border bg-background px-2 text-sm";

export function ScheduleForm({
  enabled,
  intervalMinutes,
  windowStartHour,
  windowEndHour,
  timezone,
  canManage,
}: {
  enabled: boolean;
  intervalMinutes: number;
  windowStartHour: number;
  windowEndHour: number;
  timezone: string;
  canManage: boolean;
}) {
  const [pending, start] = useTransition();
  const submit = (formData: FormData) =>
    start(async () => {
      const res = await updateConnectorSchedule(formData);
      if (res.ok) toast.success("Schedule saved — the connector picks it up on its next check.");
      else toast.error(res.message);
    });

  return (
    <form action={submit} className="space-y-4">
      <fieldset disabled={!canManage || pending} className="space-y-4">
        <label className="flex items-start gap-3">
          <input type="checkbox" name="enabled" defaultChecked={enabled} className="mt-0.5 h-4 w-4 accent-primary" />
          <span>
            <span className="text-sm font-medium">Automatic downloads</span>
            <span className="block text-xs text-muted-foreground">
              Off pauses everything, the Refresh button included.
            </span>
          </span>
        </label>
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Every</span>
            <select name="intervalMinutes" defaultValue={intervalMinutes} className={selectClass}>
              {INTERVALS.map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">From</span>
            <select name="windowStartHour" defaultValue={windowStartHour} className={selectClass}>
              {HOURS.slice(0, 24).map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Until</span>
            <select name="windowEndHour" defaultValue={windowEndHour === 0 ? 24 : windowEndHour} className={selectClass}>
              {HOURS.slice(1).map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </label>
          <span className="pb-2 text-xs text-muted-foreground">{timezone.replace("_", " ")} time</span>
        </div>
      </fieldset>
      {canManage && (
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save schedule"}
        </Button>
      )}
    </form>
  );
}

/** Who hears on Slack when the connector stops working and when it recovers. */
export function AlertsForm({ to, canManage }: { to: string | null; canManage: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  const run = (extra: Record<string, string>) =>
    start(async () => {
      const fd = new FormData();
      fd.set("destination", value);
      for (const [k, v] of Object.entries(extra)) fd.set(k, v);
      const res = await updateConnectorAlerts(fd);
      if (!res.ok) return void toast.error(res.message);
      toast.success(res.message);
      if (!extra.test) {
        setValue("");
        router.refresh();
      }
    });

  return (
    <div className="space-y-3">
      <p className="text-sm">
        {to ? (
          <span className="font-medium text-emerald-700 dark:text-emerald-400">On · {to}</span>
        ) : (
          <span className="text-muted-foreground">Off</span>
        )}
      </p>
      {canManage && (
        <>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={to ? "Type a new destination to change it" : "Slack email, or a webhook URL"}
            disabled={pending}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            A person&apos;s Slack email gets a direct message from Vivo&apos;s bot. For a channel, paste an incoming
            webhook URL (Slack: Apps → Incoming Webhooks).
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending || !value} onClick={() => run({})}>
              Save
            </Button>
            <Button size="sm" variant="outline" disabled={pending || (!value && !to)} onClick={() => run({ test: "1" })}>
              Send test
            </Button>
            {to && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run({ clear: "1" })}>
                Turn off
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
