import "server-only";

import type { PoolClient } from "pg";
import { appendAuditEvent, LedgerRequestError } from "@/server/ledger/repository";

export type InvitationStatus = "pending" | "opened" | "expired" | "revoked" | "accepted";
/** For a `project_invitation i`. */
export const INVITATION_STATUS = `CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.revoked_at IS NOT NULL THEN 'revoked'
  WHEN i.expires_at <= now() THEN 'expired' WHEN i.opened_at IS NOT NULL THEN 'opened' ELSE 'pending' END`;
export type Invitation = {
  id: string; projectId: string; projectName: string; email: string; userId: string | null; status: InvitationStatus;
  createdAt: string; expiresAt: string; revokedAt: string | null; acceptedAt: string | null;
};
export type Account = {
  id: string; email: string; displayName: string; active: boolean; createdAt: string; lastSeenAt: string | null;
  role: "owner" | "administrator" | null; hasProfile: boolean; canAdminister: boolean;
  /** Until the person first comes in, the viewer may prepare their profile and signature when `canPrepare`. */
  awaitsFirstVisit: boolean; canPrepare: boolean; projects: Array<{ id: string; name: string }>;
};

export async function listPeople(client: PoolClient, workspaceId: string) {
  // One client runs one query at a time.
  const accounts = await client.query<Account>(
    `SELECT u.id, u.email, COALESCE(up.display_name, u.display_name) AS "displayName", u.active,
            u.created_at AS "createdAt", u.last_seen_at AS "lastSeenAt", wm.role,
            (up.user_id IS NOT NULL) AS "hasProfile", app_private.administers_user(u.id) AS "canAdminister",
            app_private.awaits_first_visit(u.id) AS "awaitsFirstVisit", app_private.prepares_user(u.id) AS "canPrepare",
            COALESCE((SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY p.name)
              FROM app.project_membership pm JOIN app.construction_project p ON p.id = pm.project_id
              WHERE pm.user_id = u.id AND p.workspace_id = $1), '[]'::json) AS projects
     FROM app.user_account u
     LEFT JOIN app.user_profile up ON up.user_id = u.id
     LEFT JOIN app.workspace_membership wm ON wm.user_id = u.id AND wm.workspace_id = $1
     WHERE wm.user_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM app.project_membership pm JOIN app.construction_project p ON p.id = pm.project_id
          WHERE pm.user_id = u.id AND p.workspace_id = $1)
        OR EXISTS (SELECT 1 FROM app.project_invitation i JOIN app.construction_project p ON p.id = i.project_id
          WHERE (i.accepted_user_id = u.id OR i.prepared_user_id = u.id) AND p.workspace_id = $1)
     ORDER BY wm.role DESC NULLS LAST, lower(COALESCE(up.display_name, u.display_name))`, [workspaceId],
  );
  const invitations = await client.query<Invitation>(
    `SELECT i.id, i.project_id AS "projectId", p.name AS "projectName", lower(i.email) AS email, i.accepted_user_id AS "userId",
            ${INVITATION_STATUS} AS status,
            i.created_at AS "createdAt", i.expires_at AS "expiresAt", i.revoked_at AS "revokedAt", i.accepted_at AS "acceptedAt"
     FROM app.project_invitation i JOIN app.construction_project p ON p.id = i.project_id
     WHERE p.workspace_id = $1 ORDER BY i.created_at DESC LIMIT 500`, [workspaceId],
  );
  return { accounts: accounts.rows, invitations: invitations.rows };
}

/** Events the person caused, and changes made to their account. */
export async function readHistory(client: PoolClient, workspaceId: string, userId: string) {
  const events = await client.query<{ action: string; occurredAt: string; actorName: string | null; projectName: string | null }>(
    `SELECT e.action, e.occurred_at AS "occurredAt", COALESCE(ap.display_name, a.display_name) AS "actorName", p.name AS "projectName"
     FROM app.audit_event e
     LEFT JOIN app.user_account a ON a.id = e.actor_user_id
     LEFT JOIN app.user_profile ap ON ap.user_id = a.id
     LEFT JOIN app.construction_project p ON p.workspace_id = e.workspace_id
       AND p.id::text = COALESCE(e.details->>'projectId', CASE WHEN e.entity_type = 'construction_project' THEN e.entity_id::text END)
     WHERE e.workspace_id = $1 AND (e.actor_user_id = $2 OR e.details->>'userId' = $2::text
       OR (e.entity_type = 'project_invitation' AND e.entity_id IN (SELECT i.id FROM app.project_invitation i WHERE i.accepted_user_id = $2 OR i.prepared_user_id = $2)))
     ORDER BY e.occurred_at DESC, e.id LIMIT 30`, [workspaceId, userId],
  );
  return events.rows;
}

/** Row policies would silently ignore a forbidden change, so the reason is checked first. */
export async function requireAdministeredUser(client: PoolClient, userId: string) {
  const found = await client.query<{ allowed: boolean }>(
    "SELECT app_private.administers_user(id) AS allowed FROM app.user_account WHERE id = $1", [userId],
  );
  if (!found.rows[0]) throw new LedgerRequestError("Utilisateur introuvable.", 404);
  if (!found.rows[0].allowed) throw new LedgerRequestError(NOT_ADMINISTERED, 409);
}

const NOT_ADMINISTERED = "Ce compte ne peut pas être modifié ici : c’est le vôtre, celui d’un propriétaire, ou il dépend aussi d’un autre espace.";

/** An administrator prepares a profile until the person first comes in. Afterwards the profile is theirs alone. */
export async function requirePreparableUser(client: PoolClient, userId: string) {
  const found = await client.query<{ allowed: boolean; awaits: boolean }>(
    "SELECT app_private.prepares_user(id) AS allowed, app_private.awaits_first_visit(id) AS awaits FROM app.user_account WHERE id = $1", [userId],
  );
  if (!found.rows[0]) throw new LedgerRequestError("Utilisateur introuvable.", 404);
  if (found.rows[0].allowed) return;
  if (!found.rows[0].awaits) {
    throw new LedgerRequestError("Cette personne s’est déjà connectée : son profil et sa signature lui appartiennent. Vous ne pouvez plus les modifier.", 409);
  }
  throw new LedgerRequestError(NOT_ADMINISTERED, 409);
}

export async function setUserActive(client: PoolClient, workspaceId: string, actorId: string, userId: string, active: boolean) {
  await client.query("UPDATE app.user_account SET active = $2 WHERE id = $1", [userId, active]);
  await appendAuditEvent(client, workspaceId, actorId, active ? "user_reactivated" : "user_suspended", userId, { userId }, "user_account");
}

export async function setUserAdministrator(client: PoolClient, workspaceId: string, actorId: string, userId: string, administrator: boolean) {
  const owner = await client.query<{ allowed: boolean }>("SELECT app_private.is_workspace_owner($1) AS allowed", [workspaceId]);
  if (!owner.rows[0].allowed) throw new LedgerRequestError("Seul le propriétaire de l’espace peut nommer ou retirer un administrateur.", 409);
  const changed = administrator
    ? await client.query(
      `INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES ($1, $2, 'administrator')
       ON CONFLICT DO NOTHING`, [workspaceId, userId])
    : await client.query("DELETE FROM app.workspace_membership WHERE workspace_id = $1 AND user_id = $2 AND role = 'administrator'", [workspaceId, userId]);
  if (!changed.rowCount) return;
  await appendAuditEvent(client, workspaceId, actorId, administrator ? "workspace_administrator_added" : "workspace_administrator_removed", userId, { userId }, "user_account");
}

export async function grantProjectAccess(client: PoolClient, workspaceId: string, actorId: string, userId: string, projectId: string) {
  const found = await client.query<{ project: boolean; known: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM app.construction_project WHERE workspace_id = $1 AND id = $2) AS project, app_private.knows_user($3) AS known`,
    [workspaceId, projectId, userId],
  );
  if (!found.rows[0].project) throw new LedgerRequestError("Chantier introuvable.", 404);
  if (!found.rows[0].known) throw new LedgerRequestError("Utilisateur introuvable.", 404);
  const added = await client.query(
    "INSERT INTO app.project_membership (project_id, user_id, role) VALUES ($1, $2, 'guest') ON CONFLICT DO NOTHING", [projectId, userId],
  );
  if (added.rowCount) await appendAuditEvent(client, workspaceId, actorId, "project_membership_granted", projectId, { userId, projectId }, "construction_project");
}
