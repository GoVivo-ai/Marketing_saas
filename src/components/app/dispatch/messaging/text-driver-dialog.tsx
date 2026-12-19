"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MessageSquarePlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { textDriver } from "@/lib/actions/dispatch-messaging";
import { DriverPicker, type PickedDriver } from "../driver-picker";
import { SmsField } from "./sms-field";

/** Text one driver from the dispatch line; it lands in the log like any other. */
export function TextDriverDialog({ driver, size = "sm", label }: { driver?: PickedDriver | null; size?: "sm" | "xs"; label?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<PickedDriver | null>(driver ?? null);
  const [body, setBody] = useState("");
  const [pending, start] = useTransition();

  const send = () =>
    start(async () => {
      if (!picked) {
        toast.error("Pick a driver.");
        return;
      }
      const res = await textDriver(picked.id, body);
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(`Sent to ${picked.name}.`);
      setBody("");
      setOpen(false);
      router.refresh();
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size={size} variant="outline">
            <MessageSquarePlus className="h-3.5 w-3.5" />
            {label ?? `Text ${driver ? "driver" : "a driver"}`}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{driver ? `Text ${driver.name}` : "Text a driver"}</DialogTitle>
          <DialogDescription>Goes out from the dispatch line now and stays in the messages log.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {!driver && <DriverPicker name="driver" label="Driver" onPick={setPicked} required />}
          <SmsField value={body} onChange={setBody} rows={5} ariaLabel="Message" placeholder="Write the message…" />
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" size="sm" type="button">Cancel</Button>} />
          <Button size="sm" onClick={send} disabled={pending || !body.trim() || !picked}>
            {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
