import Link from "next/link";
import { and, eq, isNotNull, ne, or } from "drizzle-orm";
import { ArrowRight } from "lucide-react";
import { db, schema } from "@/lib/db";
import { getWorkspaceContext } from "@/lib/data";
import { canManageWorkspace, isAgentOnly } from "@/lib/permissions";
import {
  getScoreAutomation,
  getScoreAutomationUsage,
} from "@/lib/automations";
import { CompanyProfileForm, WorkspaceLogoForm } from "@/components/app/org-forms";
import { ScoreAutomationForm, type SenderOption } from "@/components/app/score-automation-form";
import { Button } from "@/components/ui/button";
import {
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "@/components/app/settings/settings-ui";

export const dynamic = "force-dynamic";

/**
 * Settings → Workspace: how the active client is set up — its profile and
 * scoring criteria, its logo, and the score automation. (Moved out of the
 * Account page; these actions revalidate the whole layout or keep their own
 * form state, so the page refreshes the same.)
 */
export default async function WorkspaceSettingsPage() {
  const { active } = await getWorkspaceContext();
  const canManage = active && !(await isAgentOnly()) ? await canManageWorkspace(active.id) : false;

  if (!active || !canManage) {
    return (
      <SettingsPageHeader
        title="Workspace"
        description="The workspace is managed by your organization's admins and supervisors."
      />
    );
  }

  const [[w], automationRule, automationUsage, senderRows] = await Promise.all([
    db()
      .select({
        name: schema.workspaces.name,
        industry: schema.workspaces.industry,
        criteria: schema.workspaces.qualificationCriteria,
        logoUrl: schema.workspaces.logoUrl,
        resultLabel: schema.workspaces.resultLabel,
      })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, active.id))
      .limit(1),
    getScoreAutomation(active.id),
    getScoreAutomationUsage(active.id),
    // Who can be the automated-SMS sender: agency users and this workspace's
    // members, flagging who has a phone connected.
    db()
      .selectDistinctOn([schema.users.id], {
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        rcConnectedAt: schema.users.rcConnectedAt,
        dpConnectedAt: schema.users.dpConnectedAt,
      })
      .from(schema.users)
      .leftJoin(
        schema.workspaceMembers,
        and(
          eq(schema.workspaceMembers.userId, schema.users.id),
          eq(schema.workspaceMembers.workspaceId, active.id),
        ),
      )
      .where(or(ne(schema.users.role, "client"), isNotNull(schema.workspaceMembers.id))),
  ]);

  const senders: SenderOption[] = senderRows
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      telephonyConnected: u.rcConnectedAt != null || u.dpConnectedAt != null,
    }))
    .sort(
      (a, b) =>
        Number(b.telephonyConnected) - Number(a.telephonyConnected) || a.name.localeCompare(b.name),
    );

  return (
    <>
      <SettingsPageHeader
        title="Workspace"
        description={
          <>
            How <span className="font-medium text-foreground">{active.name}</span> is set up:
            its profile, what makes a good lead, and what happens once a lead is scored.
          </>
        }
      />

      <SettingsSection
        title="Company profile"
        description="Company details and the qualification criteria that guide AI lead scoring."
      >
        <div className="px-5 py-5">
          <CompanyProfileForm
            workspaceId={active.id}
            name={w?.name ?? active.name}
            industry={w?.industry ?? ""}
            qualificationCriteria={w?.criteria ?? ""}
            resultLabel={w?.resultLabel ?? "Sales"}
          />
        </div>
      </SettingsSection>

      <SettingsSection title="Brand">
        <SettingsRow label="Logo">
          <WorkspaceLogoForm workspaceId={active.id} logoUrl={w?.logoUrl ?? null} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title="Score automation"
        description="Contact leads by their AI score: text them the moment they're scored, or flag them in the Contact Queue with a ready-made script."
      >
        {automationUsage && automationUsage.total > 0 && (
          <div className="grid gap-4 bg-muted/30 px-5 py-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-8">
            <dl className="flex gap-6 sm:block sm:space-y-3">
              <div>
                <dt className="text-xs text-muted-foreground">Auto-contacted</dt>
                <dd className="font-heading text-xl font-semibold tabular-nums">
                  {automationUsage.total}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Last 30 days</dt>
                <dd className="font-heading text-xl font-semibold tabular-nums">
                  {automationUsage.last30Days}
                </dd>
              </div>
            </dl>
            <div className="min-w-0 space-y-1.5">
              <p className="text-xs text-muted-foreground">Most recent</p>
              <ul className="divide-y text-sm">
                {automationUsage.recent.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-3 py-1.5">
                    <Link
                      href={`/leads?lead=${l.id}`}
                      className="min-w-0 truncate transition-colors duration-150 hover:text-primary"
                    >
                      {l.name ?? "Unknown"}
                      {l.aiScore != null && (
                        <span className="text-muted-foreground"> · score {l.aiScore}</span>
                      )}
                    </Link>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {l.autoContactedAt.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                Each send is also on the lead&apos;s timeline, marked as automated.
              </p>
            </div>
          </div>
        )}
        <div className="px-5 py-5">
          <ScoreAutomationForm
            workspaceId={active.id}
            rule={
              automationRule ?? {
                enabled: false,
                direction: "above",
                threshold: 70,
                action: "sms",
                message: "",
                senderUserId: null,
              }
            }
            senders={senders}
          />
        </div>
      </SettingsSection>

      <SettingsSection title="Messaging">
        <SettingsRow
          label="Message templates"
          description="Ready-made SMS and email texts agents pick in the Contact Queue and on the lead page."
        >
          <div className="flex md:justify-end">
            <Button size="sm" variant="outline" render={<Link href="/settings/templates" />}>
              Manage templates
              <ArrowRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
