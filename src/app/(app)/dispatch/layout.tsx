import { getWorkspaceContext } from "@/lib/data";
import { requireDispatchAccess } from "@/lib/permissions";
import { DispatchTabs } from "@/components/app/dispatch/dispatch-tabs";

export default async function DispatchLayout({ children }: { children: React.ReactNode }) {
  const { active } = await getWorkspaceContext();
  await requireDispatchAccess(active?.id);
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{active?.name} — Dispatch</h1>
        <p className="text-sm text-muted-foreground">
          Every driver in one place, from hired lead to taking runs.
        </p>
      </div>
      <DispatchTabs />
      {children}
    </div>
  );
}
