import { AutomationsNav } from "@/components/app/dispatch/messaging/automations-nav";

export default function AutomationsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-5">
      <AutomationsNav />
      {children}
    </div>
  );
}
