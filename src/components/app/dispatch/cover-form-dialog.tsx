"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, Plus } from "lucide-react";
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
import { saveCover } from "@/lib/actions/dispatch";
import { DriverPicker, type PickedDriver } from "./driver-picker";

export interface CoverDraft {
  id: string;
  calledOn: string;
  affectedOn: string;
  receivedBy: string | null;
  driver: PickedDriver | null;
  driverName: string;
  area: string | null;
  reason: string | null;
  runs: string | null;
  rescue: PickedDriver | null;
  rescueDriverName: string | null;
  rescueMdd: string | null;
  changedInPortalBy: string | null;
  payment: string | null;
  comments: string | null;
  status: string;
}

const field = "space-y-1.5";
const lbl = "text-xs font-medium";

/**
 * The Ride Covers row, as a form: who took the call, who can't drive and
 * when, who covers (and their MDD), who swapped it in the portal, the pay.
 */
export function CoverFormDialog({
  today,
  userName,
  cover,
  presetDriver,
}: {
  today: string;
  userName: string;
  cover?: CoverDraft;
  /** Opening from a driver's profile: they're the one who can't make it. */
  presetDriver?: PickedDriver;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [area, setArea] = useState(cover?.area ?? presetDriver?.area ?? "");

  const submit = (form: FormData) =>
    start(async () => {
      const res = await saveCover(cover?.id ?? null, form);
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(cover ? "Absence updated" : "Absence logged");
      setOpen(false);
      router.refresh();
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          cover ? (
            <Button variant="ghost" size="icon-sm" aria-label="Edit absence">
              <Pencil className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <Button size="sm" variant={presetDriver ? "outline" : "default"}>
              <Plus className="h-3.5 w-3.5" />
              Log absence
            </Button>
          )
        }
      />
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{cover ? "Edit absence" : "Log an absence"}</DialogTitle>
          <DialogDescription>
            A driver called the line instead of declining. Log it here; add the rescue driver when
            you find one.
          </DialogDescription>
        </DialogHeader>
        <form action={submit} className="grid max-h-[70vh] gap-4 overflow-x-hidden overflow-y-auto px-0.5 pr-1">
          <fieldset className="grid gap-3 sm:grid-cols-3">
            <legend className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              The call
            </legend>
            <label className={field}>
              <span className={lbl}>Taken by</span>
              <Input name="receivedBy" defaultValue={cover?.receivedBy ?? userName} />
            </label>
            <label className={field}>
              <span className={lbl}>Day they called</span>
              <Input type="date" name="calledOn" defaultValue={cover?.calledOn ?? today} required />
            </label>
            <label className={field}>
              <span className={lbl}>Day they can&apos;t drive</span>
              <Input type="date" name="affectedOn" defaultValue={cover?.affectedOn ?? today} required />
            </label>
          </fieldset>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Driver
            </legend>
            <DriverPicker
              name="driver"
              label="Driver who can't make it"
              initial={cover?.driver ?? presetDriver ?? null}
              initialText={cover?.driver ? null : cover?.driverName}
              onPick={(d) => d?.area && setArea(d.area)}
              required
            />
            <label className={field}>
              <span className={lbl}>Area</span>
              <Input name="area" value={area} onChange={(e) => setArea(e.target.value)} />
            </label>
            <label className={`${field} sm:col-span-2`}>
              <span className={lbl}>Reason</span>
              <Input name="reason" defaultValue={cover?.reason ?? ""} placeholder="Car in the shop, sick, vacation…" />
            </label>
            <label className={`${field} sm:col-span-2`}>
              <span className={lbl}>Run(s) affected</span>
              <Input name="runs" defaultValue={cover?.runs ?? ""} placeholder="e.g. NCA STAR ACADEMY 02 AM / PM" />
            </label>
          </fieldset>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Cover
            </legend>
            <DriverPicker
              name="rescueDriver"
              label="Rescue driver"
              initial={cover?.rescue ?? null}
              initialText={cover?.rescue ? null : cover?.rescueDriverName}
            />
            <label className={field}>
              <span className={lbl}>Changed in the portal by</span>
              <Input name="changedInPortalBy" defaultValue={cover?.changedInPortalBy ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Rescue MDD (if not on the roster)</span>
              <Input name="rescueMdd" inputMode="numeric" defaultValue={cover?.rescueMdd ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Negotiated pay (USD)</span>
              <Input name="payment" inputMode="decimal" defaultValue={cover?.payment ?? ""} placeholder="0.00" />
            </label>
            <label className={field}>
              <span className={lbl}>Status</span>
              <select
                name="status"
                defaultValue={cover?.status ?? ""}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                <option value="">Automatic (covered once there&apos;s a rescue driver)</option>
                <option value="open">Open: looking for a rescue</option>
                <option value="covered">Covered</option>
                <option value="uncovered">Couldn&apos;t be covered</option>
              </select>
            </label>
            <label className={`${field} sm:col-span-2`}>
              <span className={lbl}>Comments</span>
              <textarea
                name="comments"
                rows={2}
                defaultValue={cover?.comments ?? ""}
                className="w-full rounded-md border bg-background px-2.5 py-2 text-sm"
              />
            </label>
          </fieldset>

          <DialogFooter>
            <DialogClose render={<Button variant="ghost" size="sm" type="button">Cancel</Button>} />
            <Button size="sm" type="submit" disabled={pending}>
              {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {cover ? "Save" : "Log absence"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
