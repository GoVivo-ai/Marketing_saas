import { getWorkspaceContext } from "@/lib/data";
import { canUseDispatch } from "@/lib/permissions";
import { DispatchTabs } from "@/components/app/dispatch/dispatch-tabs";

export default async function DispatchLayout({ children }: { children: React.ReactNode }) {
  const { active } = await getWorkspaceContext();
  // No redirect: an operations account has nowhere else to go, so it would
  // bounce. While the module is in development everyone else gets a notice.
  if (!active || !(await canUseDispatch(active.id))) {
    return (
      <div className="mx-auto mt-16 max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold">Dispatch is in development</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The new Dispatch module isn&apos;t available to your account yet.
        </p>
      </div>
    );
  }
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
