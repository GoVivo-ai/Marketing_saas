import { getWorkspaceContext } from "@/lib/data";
import {
  canManageMessageTemplates,
  canManageWorkspace,
  currentUser,
  isAgentOnly,
  isOperations,
  isWorkspaceAgent,
} from "@/lib/permissions";
import { SettingsNav, type SettingsNavGroup } from "@/components/app/settings/settings-nav";

/**
 * One shell for every Settings page: the section list on the left, the page
 * on the right. Each link follows the same rule its page (and the main
 * sidebar) already applies, so nobody is shown a section they'd be bounced
 * out of.
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const [{ active }, me, agentOnly] = await Promise.all([
    getWorkspaceContext(),
    currentUser(),
    isAgentOnly(),
  ]);
  const [canManage, canTemplates, wsAgent] = active
    ? await Promise.all([
        canManageWorkspace(active.id),
        canManageMessageTemplates(active.id),
        isWorkspaceAgent(active.id),
      ])
    : [false, false, false];
  const operations = isOperations(me?.role);

  const workspaceItems: SettingsNavGroup["items"] = [];
  if (active && canManage && !agentOnly)
    workspaceItems.push({ key: "workspace", href: "/settings/workspace", label: "Workspace" });
  if (active && canTemplates)
    workspaceItems.push({ key: "templates", href: "/settings/templates", label: "Message templates" });
  if (active && canManage && !operations)
    workspaceItems.push({ key: "integrations", href: "/settings", label: "Connections" });

  const groups: SettingsNavGroup[] = [
    {
      label: "You",
      items: [{ key: "account", href: "/settings/general", label: "Account" }],
    },
  ];
  if (workspaceItems.length && active) groups.push({ label: active.name, items: workspaceItems });
  if (!wsAgent && !operations)
    groups.push({
      label: "Organization",
      items: [
        {
          key: "team",
          href: "/settings/team",
          label: me?.role === "client" ? "Team" : "Clients & Team",
        },
      ],
    });

  return (
    <div className="grid gap-6 lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:gap-10">
      <aside className="min-w-0">
        <SettingsNav groups={groups} />
      </aside>
      <div className="min-w-0 max-w-4xl space-y-10 pb-16">{children}</div>
    </div>
  );
}
