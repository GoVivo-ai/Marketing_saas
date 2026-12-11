import { getWorkspaceContext } from "@/lib/data";
import { canManageMessageTemplates } from "@/lib/permissions";
import { listAllMessageTemplates } from "@/lib/actions/message-templates";
import { MessageTemplatesManager } from "@/components/app/message-templates-manager";
import { SettingsPageHeader } from "@/components/app/settings/settings-ui";

export const dynamic = "force-dynamic";

/** Settings → Templates: SMS and email texts agents pick from the queue. */
export default async function TemplatesSettingsPage() {
  const { active } = await getWorkspaceContext();
  const canManage = active ? await canManageMessageTemplates(active.id) : false;

  if (!active || !canManage) {
    return (
      <SettingsPageHeader
        title="Message templates"
        description="Only supervisors, admins and Vivo agents can edit the workspace's templates. Agents pick them from the SMS and Email composers."
      />
    );
  }

  const templates = await listAllMessageTemplates(active.id);

  return (
    <>
      <SettingsPageHeader
        title="Message templates"
        description={`SMS and email texts for ${active.name}. Agents pick one in the Contact Queue or on a lead; placeholders fill in with the lead's city and the agent's own name and number.`}
      />
      <MessageTemplatesManager workspaceId={active.id} templates={templates} />
    </>
  );
}
