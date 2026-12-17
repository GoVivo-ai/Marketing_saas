"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Megaphone, Paperclip, Send, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { BroadcastAudience } from "@/lib/db/schema";
import { cancelBroadcast, createBroadcast, sendTestText } from "@/lib/actions/dispatch-messaging";
import { DriverPicker, type PickedDriver } from "../driver-picker";
import { SmsField } from "./sms-field";

const field = "space-y-1.5";
const lbl = "text-xs font-medium text-muted-foreground";
const selectClass = "h-8 w-full rounded-md border bg-background px-2 text-sm";
const ACCEPT = "image/jpeg,image/png,image/gif,application/pdf";

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** A one-off message to many drivers, paced by the automations. */
export function BroadcastComposer({ areas, defaultStart }: { areas: string[]; defaultStart: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [en, setEn] = useState("");
  const [es, setEs] = useState("");
  const [pt, setPt] = useState("");
  const [type, setType] = useState<BroadcastAudience["type"]>("all");
  const [language, setLanguage] = useState<"en" | "es" | "pt">("es");
  const [pickedAreas, setPickedAreas] = useState<string[]>([]);
  const [drivers, setDrivers] = useState<PickedDriver[]>([]);
  const [pickerKey, setPickerKey] = useState(0);
  const [startLocal, setStartLocal] = useState(defaultStart);
  const [endLocal, setEndLocal] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [testPhone, setTestPhone] = useState("");

  const reset = () => {
    setName("");
    setEn("");
    setEs("");
    setPt("");
    setType("all");
    setPickedAreas([]);
    setDrivers([]);
    setFile(null);
    setEndLocal("");
    setStartLocal(defaultStart);
  };

  const submit = () =>
    start(async () => {
      if (file && file.size > 1_000_000) {
        toast.error("The attachment must be under 1 MB.");
        return;
      }
      const attachment = file ? { name: file.name, type: file.type, base64: await readBase64(file) } : null;
      const res = await createBroadcast({
        name,
        bodyEn: en,
        bodyEs: es,
        bodyPt: pt,
        audience: {
          type,
          ...(type === "language" ? { language } : {}),
          ...(type === "areas" ? { areas: pickedAreas } : {}),
          ...(type === "drivers" ? { driverIds: drivers.map((d) => d.id) } : {}),
        },
        startLocal,
        endLocal: endLocal || null,
        attachment,
      });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success("Broadcast scheduled.");
      reset();
      setOpen(false);
      router.refresh();
    });

  const test = () =>
    start(async () => {
      const body = [en.trim(), es.trim(), pt.trim()].filter(Boolean).join("\n\n---\n\n");
      const res = await sendTestText(testPhone, body);
      if (res.ok) toast.success("Test sent (text only — the attachment goes with the real send).");
      else toast.error(res.message);
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size="sm">
            <Megaphone className="h-3.5 w-3.5" />
            New broadcast
          </Button>
        }
      />
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New broadcast</DialogTitle>
          <DialogDescription>
            Each driver gets it in their language; drivers with no language set get English and Spanish, and so do
            Portuguese speakers when the Portuguese box is empty. It goes out paced, a few per
            minute, and replies show up in the messages log.
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[68vh] gap-4 overflow-y-auto px-0.5 pr-1">
          <label className={field}>
            <span className={lbl}>Name (only the team sees it)</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Holiday schedule" />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className={field}>
              <span className={lbl}>Who gets it</span>
              <select value={type} onChange={(e) => setType(e.target.value as BroadcastAudience["type"])} className={selectClass}>
                <option value="all">Every driver who can be texted</option>
                <option value="language">Drivers who speak one language</option>
                <option value="areas">Drivers in some areas</option>
                <option value="drivers">Specific drivers</option>
              </select>
            </label>
            {type === "language" && (
              <label className={field}>
                <span className={lbl}>Language</span>
                <select value={language} onChange={(e) => setLanguage(e.target.value as "en" | "es" | "pt")} className={selectClass}>
                  <option value="es">Spanish</option>
                  <option value="en">English</option>
                  <option value="pt">Portuguese</option>
                </select>
              </label>
            )}
          </div>
          {type === "areas" && (
            <div className="flex flex-wrap gap-1.5">
              {areas.map((a) => {
                const on = pickedAreas.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setPickedAreas(on ? pickedAreas.filter((x) => x !== a) : [...pickedAreas, a])}
                    className={
                      on
                        ? "rounded-full border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium"
                        : "rounded-full border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                    }
                  >
                    {a}
                  </button>
                );
              })}
              {areas.length === 0 && <p className="text-xs text-muted-foreground">No areas on the roster yet.</p>}
            </div>
          )}
          {type === "drivers" && (
            <div className="space-y-2">
              <DriverPicker
                key={pickerKey}
                name="pick"
                label="Add a driver"
                onPick={(d) => {
                  if (d && !drivers.some((x) => x.id === d.id)) setDrivers([...drivers, d]);
                  setPickerKey((k) => k + 1);
                }}
              />
              <div className="flex flex-wrap gap-1.5">
                {drivers.map((d) => (
                  <span key={d.id} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
                    {d.name}
                    <button type="button" aria-label={`Remove ${d.name}`} onClick={() => setDrivers(drivers.filter((x) => x.id !== d.id))}>
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className={field}>
              <span className={lbl}>English</span>
              <SmsField value={en} onChange={setEn} rows={7} ariaLabel="English message" />
            </div>
            <div className={field}>
              <span className={lbl}>Spanish</span>
              <SmsField value={es} onChange={setEs} rows={7} ariaLabel="Spanish message" />
            </div>
            <div className={`${field} sm:col-span-2`}>
              <span className={lbl}>Portuguese (optional)</span>
              <SmsField value={pt} onChange={setPt} rows={5} ariaLabel="Portuguese message" />
            </div>
          </div>
          <p className="-mt-2 text-[11px] text-muted-foreground">
            <code>{"{first_name}"}</code> is replaced by each driver&apos;s first name.
          </p>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className={field}>
              <span className={lbl}>Starts</span>
              <Input type="datetime-local" value={startLocal} onChange={(e) => setStartLocal(e.target.value)} />
            </label>
            <label className={field}>
              <span className={lbl}>Stop sending at (optional)</span>
              <Input type="datetime-local" value={endLocal} onChange={(e) => setEndLocal(e.target.value)} />
            </label>
            <div className={field}>
              <span className={lbl}>Image or PDF (optional, ≤ 1 MB)</span>
              {file ? (
                <span className="flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs">
                  <Paperclip className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{file.name}</span>
                  <button type="button" className="ml-auto" aria-label="Remove attachment" onClick={() => setFile(null)}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ) : (
                <Input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-xs" />
              )}
            </div>
          </div>
          <p className="-mt-2 text-[11px] text-muted-foreground">Times are the client&apos;s local time.</p>

          <div className="flex flex-wrap items-end gap-2 rounded-lg bg-muted/40 p-3">
            <label className={`${field} min-w-48 flex-1`}>
              <span className={lbl}>Send a test to</span>
              <Input value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="(555) 123-4567" inputMode="tel" />
            </label>
            <Button size="sm" variant="outline" type="button" onClick={test} disabled={pending || !testPhone || (!en && !es)}>
              <Send className="h-3.5 w-3.5" />
              Send test
            </Button>
          </div>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" size="sm" type="button">Cancel</Button>} />
          <Button size="sm" onClick={submit} disabled={pending || !name.trim() || (!en.trim() && !es.trim())}>
            {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Schedule broadcast
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CancelBroadcastButton({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        start(async () => {
          if (!window.confirm("Stop this broadcast? Drivers who already got it keep it; nobody else will.")) return;
          const res = await cancelBroadcast(id);
          if (res.ok) {
            toast.success("Broadcast stopped.");
            router.refresh();
          } else toast.error(res.message);
        })
      }
    >
      {pending && <Loader2 className="h-3 w-3 animate-spin" />}
      Stop
    </Button>
  );
}
