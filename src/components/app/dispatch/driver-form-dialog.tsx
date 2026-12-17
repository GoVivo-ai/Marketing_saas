"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, UserPlus } from "lucide-react";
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
import { createDriver, updateDriver } from "@/lib/actions/dispatch";

export interface DriverDraft {
  id: string;
  name: string;
  mdd: string | null;
  status: string;
  hasRoutes: boolean;
  eligibility: string;
  eligibilityNote: string | null;
  phone: string | null;
  phoneAlt: string | null;
  email: string | null;
  language: string | null;
  state: string | null;
  area: string | null;
  address: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
  emergencyRelation: string | null;
  notes: string | null;
}

const field = "space-y-1.5";
const lbl = "text-xs font-medium";
const selectCls = "h-9 w-full rounded-md border bg-background px-2 text-sm";

export function DriverFormDialog({
  driver,
  lead,
}: {
  driver?: DriverDraft;
  /** Adding a hired lead to the roster: prefill from the lead and link it. */
  lead?: { id: string; name: string | null; phone: string | null; email: string | null };
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();

  const submit = (form: FormData) =>
    start(async () => {
      const res = driver ? await updateDriver(driver.id, form) : await createDriver(form);
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(driver ? "Driver updated" : "Driver added");
      setOpen(false);
      if (!driver && res.id) router.push(`/dispatch/drivers/${res.id}`);
      else router.refresh();
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          driver ? (
            <Button variant="outline" size="sm">
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </Button>
          ) : (
            <Button size="sm" variant="outline">
              <UserPlus className="h-3.5 w-3.5" />
              {lead ? "Add to dispatch roster" : "New driver"}
            </Button>
          )
        }
      />
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{driver ? `Edit ${driver.name}` : "New driver"}</DialogTitle>
          <DialogDescription>
            {driver
              ? "Keep the roster right — everything else reads from here."
              : "Onboarding drivers don't have an MDD yet; add it once EverDriven assigns one."}
          </DialogDescription>
        </DialogHeader>
        <form action={submit} className="grid max-h-[70vh] gap-4 overflow-x-hidden overflow-y-auto px-0.5 pr-1">
          {lead && <input type="hidden" name="leadId" value={lead.id} />}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className={`${field} sm:col-span-2`}>
              <span className={lbl}>Full name</span>
              <Input name="name" required defaultValue={driver?.name ?? lead?.name ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>MDD (EverDriven #)</span>
              <Input name="mdd" inputMode="numeric" defaultValue={driver?.mdd ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Status</span>
              <select name="status" defaultValue={driver?.status ?? (lead ? "onboarding" : "active")} className={selectCls}>
                <option value="onboarding">Onboarding</option>
                <option value="active">Active</option>
                <option value="on_hold">On hold</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <label className={field}>
              <span className={lbl}>Routes</span>
              <select name="hasRoutes" defaultValue={driver && !driver.hasRoutes ? "off" : "on"} className={selectCls}>
                <option value="on">Has routes</option>
                <option value="off">No routes assigned</option>
              </select>
            </label>
            <label className={field}>
              <span className={lbl}>Language</span>
              <select name="language" defaultValue={driver?.language ?? ""} className={selectCls}>
                <option value="">Unknown</option>
                <option value="es">Spanish</option>
                <option value="en">English</option>
                <option value="pt">Portuguese</option>
              </select>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className={field}>
              <span className={lbl}>Eligibility (Contractor Compliance)</span>
              <select name="eligibility" defaultValue={driver?.eligibility ?? "unknown"} className={selectCls}>
                <option value="unknown">Not checked</option>
                <option value="eligible">Eligible</option>
                <option value="not_eligible">Not eligible</option>
                <option value="not_on_portal">Not on EverDriven</option>
              </select>
            </label>
            <label className={`${field} sm:col-span-2`}>
              <span className={lbl}>What&apos;s missing / note</span>
              <Input name="eligibilityNote" defaultValue={driver?.eligibilityNote ?? ""} placeholder="e.g. Camera pending (EverDriven)" />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className={field}>
              <span className={lbl}>Phone</span>
              <Input name="phone" type="tel" defaultValue={driver?.phone ?? lead?.phone ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Other phone</span>
              <Input name="phoneAlt" type="tel" defaultValue={driver?.phoneAlt ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Email</span>
              <Input name="email" type="email" defaultValue={driver?.email ?? lead?.email ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>State</span>
              <Input name="state" defaultValue={driver?.state ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Area</span>
              <Input name="area" defaultValue={driver?.area ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Address</span>
              <Input name="address" defaultValue={driver?.address ?? ""} />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className={field}>
              <span className={lbl}>Emergency contact</span>
              <Input name="emergencyName" defaultValue={driver?.emergencyName ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Their phone</span>
              <Input name="emergencyPhone" type="tel" defaultValue={driver?.emergencyPhone ?? ""} />
            </label>
            <label className={field}>
              <span className={lbl}>Relationship</span>
              <Input name="emergencyRelation" defaultValue={driver?.emergencyRelation ?? ""} />
            </label>
          </div>

          <label className={field}>
            <span className={lbl}>Standing notes</span>
            <textarea
              name="notes"
              rows={2}
              defaultValue={driver?.notes ?? ""}
              placeholder="Things everyone should know, e.g. not available Friday afternoons."
              className="w-full rounded-md border bg-background px-2.5 py-2 text-sm"
            />
          </label>

          <DialogFooter>
            <DialogClose render={<Button variant="ghost" size="sm" type="button">Cancel</Button>} />
            <Button size="sm" type="submit" disabled={pending}>
              {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {driver ? "Save" : "Add driver"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
