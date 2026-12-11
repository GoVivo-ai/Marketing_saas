"use client";

import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDialNumber, useSoftphoneContext } from "@/components/app/softphone";
import { logDriverCall } from "@/lib/actions/dispatch";

/** Dials the driver through the Vivo phone and leaves the touch on their timeline. */
export function CallDriverButton({
  driverId,
  phone,
  size = "sm",
  variant = "default",
  label = "Call",
}: {
  driverId: string;
  phone: string | null;
  size?: "sm" | "icon-sm" | "default";
  variant?: "default" | "outline" | "ghost";
  label?: string;
}) {
  const dial = useDialNumber();
  const softphone = useSoftphoneContext();
  if (!phone) return null;
  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      title={`Call ${phone}`}
      onClick={() => {
        dial(phone);
        // Only a call that actually goes out belongs on the timeline.
        if (softphone?.status === "registered") void logDriverCall(driverId);
      }}
    >
      <Phone className="h-3.5 w-3.5" />
      {size !== "icon-sm" && label}
    </Button>
  );
}
