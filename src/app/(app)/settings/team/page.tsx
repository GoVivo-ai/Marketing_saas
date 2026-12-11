import { formatDistanceToNow } from "date-fns";
import { and, eq } from "drizzle-orm";
import { Plus } from "lucide-react";
import { db, schema } from "@/lib/db";
import { getWorkspaceContext } from "@/lib/data";
import {
  canManageWorkspace,
  currentUser,
  isPlatformAdmin,
  requireFullAccess,
} from "@/lib/permissions";
import { setWorkspaceActive } from "@/lib/actions/admin";
import {
  CreateUserForm,
  CreateWorkspaceForm,
  DeleteWorkspaceButton,
  DeleteUserButton,
  ResetPasswordButton,
  UserRoleSelect,
} from "@/components/app/admin-forms";
import {
  CreateOrgUserForm,
  EditOrgUserDialog,
  DeleteOrgUserButton,
  ResetOrgPasswordButton,
} from "@/components/app/org-forms";
import { Button } from "@/components/ui/button";
import {
  SettingsPageHeader,
  SettingsSection,
  StatusPill,
} from "@/components/app/settings/settings-ui";
import { Badge } from "@/components/ui/badge";
import { RoleMatrix } from "@/components/app/role-matrix";

export const dynamic = "force-dynamic";

const roleLabel: Record<string, string> = {
  agency_admin: "Admin",
  agency_member: "Agency",
  client: "Client",
  developer: "Developer",
  operations: "Operations",
};

export default async function TeamPage() {
  const me = await currentUser();
  const role = me?.role;

  // Clients manage only their own organization's users.
  if (role === "client") return <ClientTeam userId={me!.id} />;

  if (!isPlatformAdmin(role)) {
    return (
      <SettingsPageHeader
        title="Clients & Team"
        description="Only agency admins can manage workspaces and user accounts."
      />
    );
  }

  const [workspaces, users, memberships, activeConnections] = await Promise.all([
    db().select().from(schema.workspaces),
    db()
      .select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
      })
      .from(schema.users),
    db()
      .select({
        userId: schema.workspaceMembers.userId,
        workspaceName: schema.workspaces.name,
      })
      .from(schema.workspaceMembers)
      .innerJoin(
        schema.workspaces,
        eq(schema.workspaceMembers.workspaceId, schema.workspaces.id),
      ),
    db()
      .select({ workspaceId: schema.connections.workspaceId })
      .from(schema.connections)
      .where(eq(schema.connections.status, "active")),
  ]);

  const connectedIds = new Set(activeConnections.map((c) => c.workspaceId));
  const workspacesByUser = new Map<string, string[]>();
  for (const m of memberships) {
    const list = workspacesByUser.get(m.userId) ?? [];
    list.push(m.workspaceName);
    workspacesByUser.set(m.userId, list);
  }

  const activeWorkspaces = workspaces.filter((w) => w.isActive);

  return (
    <>
      <SettingsPageHeader
        title="Clients & Team"
        description="One workspace per client of Vivo, and the accounts that can reach it. Temporary passwords are shown once — share them securely."
      />

      <SettingsSection
        title="Client workspaces"
        description="Deactivating hides a workspace everywhere without deleting its data."
        aside={<span className="text-xs text-muted-foreground tabular-nums">{activeWorkspaces.length} active</span>}
      >
        <ul className="divide-y">
          {workspaces.map((ws) => (
            <li key={ws.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
              <span
                className="size-2.5 shrink-0 rounded-full ring-2 ring-background"
                style={{ backgroundColor: ws.accentColor ?? "#04d98b" }}
                aria-hidden
              />
              <div className="min-w-0 flex-1 basis-40">
                <p className={ws.isActive ? "truncate text-sm font-medium" : "truncate text-sm font-medium text-muted-foreground"}>
                  {ws.name}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {ws.slug}
                  {ws.industry ? ` · ${ws.industry}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {!ws.isActive ? (
                  <StatusPill tone="off">Inactive</StatusPill>
                ) : connectedIds.has(ws.id) ? (
                  <StatusPill tone="ok">Ads connected</StatusPill>
                ) : (
                  <StatusPill tone="off">No ad account</StatusPill>
                )}
                <form action={setWorkspaceActive}>
                  <input type="hidden" name="workspaceId" value={ws.id} />
                  <input type="hidden" name="isActive" value={String(!ws.isActive)} />
                  <Button variant="ghost" size="sm" type="submit" className="text-muted-foreground">
                    {ws.isActive ? "Deactivate" : "Reactivate"}
                  </Button>
                </form>
                <DeleteWorkspaceButton workspaceId={ws.id} name={ws.name} />
              </div>
            </li>
          ))}
        </ul>
        <AddDisclosure label="New workspace">
          <CreateWorkspaceForm />
        </AddDisclosure>
      </SettingsSection>

      <SettingsSection
        title="User accounts"
        description="Client users only see the workspace they're assigned to. Agency accounts see every client."
        aside={<span className="text-xs text-muted-foreground tabular-nums">{users.length} {users.length === 1 ? "account" : "accounts"}</span>}
      >
        <ul className="divide-y">
          {users.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
              <Initials name={u.name} />
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">
                  {u.name}
                  {u.id === me!.id && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {u.email}
                  {u.role === "client" && (
                    <> · {(workspacesByUser.get(u.id) ?? ["No workspace"]).join(", ")}</>
                  )}
                  {" · added "}
                  {formatDistanceToNow(u.createdAt, { addSuffix: true })}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {u.id === me!.id || (u.role === "developer" && role !== "developer") ? (
                  <Badge variant={u.role === "client" ? "secondary" : "default"}>
                    {roleLabel[u.role] ?? u.role}
                  </Badge>
                ) : (
                  <UserRoleSelect
                    userId={u.id}
                    role={u.role}
                    options={[
                      { value: "client", label: "Client" },
                      { value: "agency_member", label: "Agency" },
                      { value: "operations", label: "Operations" },
                      { value: "agency_admin", label: "Admin" },
                      // Granting developer stays developer-only.
                      ...(role === "developer" ? [{ value: "developer", label: "Developer" }] : []),
                    ]}
                  />
                )}
                <ResetPasswordButton userId={u.id} />
                {u.id !== me!.id && <DeleteUserButton userId={u.id} name={u.name} />}
              </div>
            </li>
          ))}
        </ul>
        <AddDisclosure label="New account">
          <CreateUserForm workspaces={activeWorkspaces.map((w) => ({ id: w.id, name: w.name }))} />
        </AddDisclosure>
      </SettingsSection>

      <RoleMatrix />
    </>
  );
}

const wsRoleLabel: Record<string, string> = {
  admin: "Admin",
  supervisor: "Supervisor",
  agent: "Agent",
};

/** Client-facing org view: only this workspace's users; supervisors/admins manage. */
async function ClientTeam({ userId }: { userId: string }) {
  const { active } = await getWorkspaceContext();
  if (!active) {
    return <SettingsPageHeader title="Team" description="No workspace assigned." />;
  }

  await requireFullAccess(active.id);
  const canManage = await canManageWorkspace(active.id);
  const members = await db()
    .select({
      id: schema.users.id,
      name: schema.users.name,
      email: schema.users.email,
      createdAt: schema.users.createdAt,
      wsRole: schema.workspaceMembers.role,
    })
    .from(schema.workspaceMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
    .where(
      and(
        eq(schema.workspaceMembers.workspaceId, active.id),
        eq(schema.users.role, "client"),
      ),
    );

  return (
    <>
      <SettingsPageHeader
        title="Team"
        description={
          canManage
            ? `The people who can use ${active.name}. Agents only see Leads, Contact Queue and Pipeline. Temporary passwords are shown once — share them securely.`
            : `The people who can use ${active.name}. Only supervisors and admins can manage them.`
        }
      />

      <SettingsSection
        title="Users"
        aside={<span className="text-xs text-muted-foreground tabular-nums">{members.length} {members.length === 1 ? "user" : "users"}</span>}
      >
        <ul className="divide-y">
          {members.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
              <Initials name={u.name} />
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">
                  {u.name}
                  {u.id === userId && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {u.email} · added {formatDistanceToNow(u.createdAt, { addSuffix: true })}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={u.wsRole === "agent" ? "secondary" : "default"}>
                  {wsRoleLabel[u.wsRole] ?? u.wsRole}
                </Badge>
                {canManage && u.id !== userId && (
                  <>
                    <EditOrgUserDialog
                      workspaceId={active.id}
                      userId={u.id}
                      name={u.name}
                      email={u.email}
                      wsRole={u.wsRole}
                    />
                    <ResetOrgPasswordButton workspaceId={active.id} userId={u.id} />
                    <DeleteOrgUserButton workspaceId={active.id} userId={u.id} name={u.name} />
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
        {canManage && (
          <AddDisclosure label="New user">
            <CreateOrgUserForm workspaceId={active.id} />
          </AddDisclosure>
        )}
      </SettingsSection>

      <RoleMatrix />
    </>
  );
}

/** Two letters on a soft tile: enough to scan a list of people by eye. */
function Initials({ name }: { name: string }) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/8 text-xs font-semibold text-primary"
    >
      {letters || "?"}
    </span>
  );
}

/**
 * "Add" form folded under the list it adds to: the list stays the first
 * thing you see, the form is one click away.
 */
function AddDisclosure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="group bg-muted/20">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-sm font-medium text-primary transition-colors duration-150 select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
        <Plus className="h-4 w-4 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-open:rotate-45" />
        {label}
      </summary>
      <div className="border-t px-5 py-5">{children}</div>
    </details>
  );
}
