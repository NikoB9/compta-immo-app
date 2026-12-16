BEGIN;

ALTER TABLE app.user_account ADD COLUMN last_seen_at timestamptz;
-- A revoked invitation also has its expiry brought forward, so acceptance keeps a single validity test.
ALTER TABLE app.project_invitation
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN opened_at timestamptz;

CREATE FUNCTION app_private.is_workspace_owner(target_workspace_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM workspace_membership m WHERE m.workspace_id = target_workspace_id
    AND m.user_id = app_private.actor_user_id() AND m.role = 'owner')
$$;

-- Workspaces a person belongs to or has been invited into. Past guests stay known.
CREATE FUNCTION app_private.user_workspaces(target_user_id uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  SELECT workspace_id FROM workspace_membership WHERE user_id = target_user_id
  UNION SELECT p.workspace_id FROM project_membership m JOIN construction_project p ON p.id = m.project_id WHERE m.user_id = target_user_id
  UNION SELECT p.workspace_id FROM project_invitation i JOIN construction_project p ON p.id = i.project_id WHERE i.accepted_user_id = target_user_id
$$;

CREATE FUNCTION app_private.knows_user(target_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, app_private, pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM user_workspaces(target_user_id) AS w(id) WHERE owns_workspace(w.id))
$$;

-- Suspension and profiles are shared by every workspace of a person. Only someone who
-- manages all of them may change these. Nobody administers an owner or themselves, and
-- an administrator does not administer another administrator.
CREATE FUNCTION app_private.administers_user(target_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, app_private, pg_catalog AS $$
  SELECT target_user_id <> actor_user_id() AND knows_user(target_user_id)
    AND NOT EXISTS (SELECT 1 FROM user_workspaces(target_user_id) AS w(id) WHERE NOT owns_workspace(w.id))
    AND NOT EXISTS (SELECT 1 FROM workspace_membership m WHERE m.user_id = target_user_id
      AND (m.role = 'owner' OR NOT is_workspace_owner(m.workspace_id)))
$$;

-- Called for a verified identity without an active account. It records that the person
-- got through Cloudflare Access and tells the page what to say.
CREATE FUNCTION app_private.note_unprovisioned_visit(verified_email text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_account u WHERE lower(u.email) = lower(trim(verified_email)) AND NOT u.active) THEN RETURN 'suspended'; END IF;
  UPDATE project_invitation SET opened_at = COALESCE(opened_at, now())
    WHERE lower(email) = lower(trim(verified_email)) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  RETURN CASE WHEN FOUND THEN 'invited' ELSE 'unknown' END;
END $$;

CREATE FUNCTION app_private.note_visit() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  UPDATE user_account SET last_seen_at = now() WHERE id = app_private.actor_user_id()
    AND (last_seen_at IS NULL OR last_seen_at < now() - interval '10 minutes')
$$;

REVOKE ALL ON FUNCTION app_private.is_workspace_owner(uuid), app_private.user_workspaces(uuid), app_private.knows_user(uuid),
  app_private.administers_user(uuid), app_private.note_unprovisioned_visit(text), app_private.note_visit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.is_workspace_owner(uuid), app_private.knows_user(uuid),
  app_private.administers_user(uuid), app_private.note_unprovisioned_visit(text), app_private.note_visit() TO app_runtime;

-- Owners could not see the accounts of their project guests.
DROP POLICY user_self_or_workspace_owner_read ON app.user_account;
CREATE POLICY user_self_or_workspace_owner_read ON app.user_account FOR SELECT
  USING (id = app_private.actor_user_id() OR app_private.knows_user(id));
CREATE POLICY user_account_administration ON app.user_account FOR UPDATE
  USING (app_private.administers_user(id)) WITH CHECK (app_private.administers_user(id));

CREATE POLICY user_profile_known_read ON app.user_profile FOR SELECT USING (app_private.knows_user(user_id));
CREATE POLICY user_profile_administration_insert ON app.user_profile FOR INSERT WITH CHECK (app_private.administers_user(user_id));
CREATE POLICY user_profile_administration_update ON app.user_profile FOR UPDATE
  USING (app_private.administers_user(user_id)) WITH CHECK (app_private.administers_user(user_id));

CREATE POLICY workspace_administrator_insert ON app.workspace_membership FOR INSERT
  WITH CHECK (role = 'administrator' AND app_private.is_workspace_owner(workspace_id) AND app_private.administers_user(user_id));
CREATE POLICY workspace_administrator_delete ON app.workspace_membership FOR DELETE
  USING (role = 'administrator' AND app_private.is_workspace_owner(workspace_id));

-- A direct grant is only for people the workspace already knows. Others accept an invitation.
DROP POLICY project_membership_owner_write ON app.project_membership;
CREATE POLICY project_membership_owner_write ON app.project_membership FOR INSERT WITH CHECK (
  app_private.knows_user(user_id) AND EXISTS (
    SELECT 1 FROM app.construction_project p WHERE p.id = project_membership.project_id AND app_private.owns_workspace(p.workspace_id)));

GRANT UPDATE (active) ON app.user_account TO app_runtime;
GRANT INSERT, DELETE ON app.workspace_membership TO app_runtime;
GRANT INSERT ON app.project_membership TO app_runtime;
GRANT SELECT ON app.audit_event TO app_runtime;

CREATE OR REPLACE FUNCTION app_private.accept_project_invitation(target_token_hash text, verified_email text)
RETURNS TABLE(project_id uuid, user_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, app_private, pg_catalog
AS $$
DECLARE
  invite app.project_invitation%ROWTYPE;
  v_accepted_user_id uuid;
  v_workspace_id uuid;
  user_is_active boolean;
BEGIN
  SELECT * INTO invite
  FROM app.project_invitation
  WHERE token_hash = target_token_hash
    AND lower(email) = lower(trim(verified_email))
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO app.user_account (email, display_name)
  VALUES (lower(trim(verified_email)), split_part(lower(trim(verified_email)), '@', 1))
  ON CONFLICT (lower(email)) DO NOTHING
  RETURNING id INTO v_accepted_user_id;

  IF v_accepted_user_id IS NULL THEN
    SELECT id, active INTO v_accepted_user_id, user_is_active
    FROM app.user_account
    WHERE lower(email) = lower(trim(verified_email));
    IF NOT FOUND OR NOT user_is_active THEN
      RAISE EXCEPTION 'Application account is inactive' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO app.project_membership (project_id, user_id, role)
  VALUES (invite.project_id, v_accepted_user_id, 'guest')
  ON CONFLICT ON CONSTRAINT project_membership_pkey DO NOTHING;

  UPDATE app.project_invitation AS invitation
  SET accepted_at = now(), accepted_user_id = v_accepted_user_id
  WHERE id = invite.id;

  SELECT workspace_id INTO v_workspace_id
  FROM app.construction_project
  WHERE id = invite.project_id;

  INSERT INTO app.audit_event (workspace_id, actor_user_id, action, entity_type, entity_id)
  VALUES (v_workspace_id, v_accepted_user_id, 'project_invitation_accepted', 'construction_project', invite.project_id);

  RETURN QUERY SELECT invite.project_id, v_accepted_user_id;
END;
$$;

COMMIT;
