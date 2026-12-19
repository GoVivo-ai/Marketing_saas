import { redirect } from "next/navigation";

/** Custom flows now live in the one Automations list. */
export default function FlowsPage() {
  redirect("/dispatch/automations");
}
