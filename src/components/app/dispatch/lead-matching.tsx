"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { linkDriverToLead, runLeadMatching } from "@/lib/actions/dispatch";

/** Links every driver whose phone or email matches a lead. Never touches a link someone set or removed. */
export function MatchLeadsButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await runLeadMatching();
          if (!r.ok) return void toast.error(r.message);
          const { linked, byPhone, byEmail, ambiguous } = r.result;
          toast.success(
            linked
              ? `Linked ${linked} ${linked === 1 ? "driver" : "drivers"} (${byPhone} by phone, ${byEmail} by email).`
              : "No new matches.",
            ambiguous ? { description: `${ambiguous} share a phone or email with another driver — link those by hand.` } : undefined,
          );
          router.refresh();
        })
      }
    >
      {pending ? <Loader2 className="animate-spin" /> : <Sparkles />}
      Match leads now
    </Button>
  );
}

/** One-click confirm of a same-name suggestion from the review list. */
export function ConfirmLeadButton({ driverId, leadId }: { driverId: string; leadId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await linkDriverToLead(driverId, leadId);
          if (!r.ok) return void toast.error(r.message);
          router.refresh();
        })
      }
    >
      {pending ? <Loader2 className="animate-spin" /> : <Link2 />}
      Link
    </Button>
  );
}
