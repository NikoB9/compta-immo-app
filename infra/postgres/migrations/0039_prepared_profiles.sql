BEGIN;

-- The account created from a pending invitation so that an administrator can prepare its profile and signature.
-- It gives no access: the person still comes in by accepting the invitation, and revoking it works as before.
ALTER TABLE app.project_invitation ADD COLUMN prepared_user_id uuid REFERENCES app.user_account(id) ON DELETE RESTRICT;

CREATE FUNCTION app_private.prepared_in_owned_workspace(target_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, app_private, pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM project_invitation i JOIN construction_project p ON p.id = i.project_id
    WHERE i.prepared_user_id = target_user_id AND owns_workspace(p.workspace_id))
$$;

-- True until the person first comes in. Accounts that came in before last_seen_at existed (0032) have it empty,
-- so an accepted invitation, an invitation opened through Cloudflare Access or any action of theirs in the audit
-- log also counts as a visit. It answers only about the caller and the people their workspaces know.
CREATE FUNCTION app_private.awaits_first_visit(target_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, app_private, pg_catalog AS $$
  SELECT (target_user_id = actor_user_id() OR knows_user(target_user_id) OR prepared_in_owned_workspace(target_user_id))
    AND EXISTS (SELECT 1 FROM user_account u WHERE u.id = target_user_id AND u.last_seen_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_invitation i
        WHERE i.accepted_user_id = u.id OR (i.opened_at IS NOT NULL AND lower(i.email) = lower(u.email))))
    AND NOT EXISTS (SELECT 1 FROM audit_event WHERE actor_user_id = target_user_id)
$$;

-- Who writes a profile before the person comes in: their administrator (0032), or for an account prepared from
-- an invitation and known nowhere else, the owners of that invitation's workspace.
CREATE FUNCTION app_private.prepares_user(target_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, app_private, pg_catalog AS $$
  SELECT awaits_first_visit(target_user_id) AND (administers_user(target_user_id)
    OR (prepared_in_owned_workspace(target_user_id) AND NOT EXISTS (SELECT 1 FROM user_workspaces(target_user_id))))
$$;

-- 0032 lets an administrator write the profile of a person they administer. Once that person has come in,
-- the profile is theirs alone: restrictive policies narrow the writes of every other policy to this rule.
CREATE POLICY user_profile_own_after_first_visit_insert ON app.user_profile AS RESTRICTIVE FOR INSERT
  WITH CHECK (user_id = app_private.actor_user_id() OR app_private.awaits_first_visit(user_id));
CREATE POLICY user_profile_own_after_first_visit_update ON app.user_profile AS RESTRICTIVE FOR UPDATE
  USING (user_id = app_private.actor_user_id() OR app_private.awaits_first_visit(user_id))
  WITH CHECK (user_id = app_private.actor_user_id() OR app_private.awaits_first_visit(user_id));

CREATE POLICY user_account_prepared_read ON app.user_account FOR SELECT USING (app_private.prepared_in_owned_workspace(id));
CREATE POLICY user_profile_prepared_read ON app.user_profile FOR SELECT USING (app_private.prepared_in_owned_workspace(user_id));
CREATE POLICY user_profile_prepared_insert ON app.user_profile FOR INSERT WITH CHECK (app_private.prepares_user(user_id));
CREATE POLICY user_profile_prepared_update ON app.user_profile FOR UPDATE
  USING (app_private.prepares_user(user_id)) WITH CHECK (app_private.prepares_user(user_id));

-- The signature image is prepared under the same rule, and is not shown to the administrator afterwards.
CREATE POLICY user_signature_asset_prepared ON app.user_signature_asset
  USING (app_private.prepares_user(user_id)) WITH CHECK (app_private.prepares_user(user_id));

-- A profile needs an account, and an invited person only gets one when accepting. This creates it, alone, for a
-- pending invitation nobody has opened yet. The project membership still comes with the acceptance.
CREATE FUNCTION app_private.prepare_invited_account(target_invitation_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, app_private, pg_catalog AS $$
DECLARE
  invite project_invitation%ROWTYPE;
  v_workspace_id uuid;
  v_user_id uuid;
BEGIN
  SELECT * INTO invite FROM project_invitation
  WHERE id = target_invitation_id AND accepted_at IS NULL AND revoked_at IS NULL AND opened_at IS NULL AND expires_at > now()
  FOR UPDATE;
  SELECT workspace_id INTO v_workspace_id FROM construction_project WHERE id = invite.project_id;
  IF invite.id IS NULL OR NOT owns_workspace(v_workspace_id) THEN
    RAISE EXCEPTION 'Invitation is not pending' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO user_account (email, display_name)
  VALUES (lower(trim(invite.email)), split_part(lower(trim(invite.email)), '@', 1))
  ON CONFLICT (lower(email)) DO NOTHING
  RETURNING id INTO v_user_id;
  -- An existing account may belong to someone who already came in, here or elsewhere: it is not taken over.
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'An account already exists for this address' USING ERRCODE = '23505';
  END IF;

  UPDATE project_invitation SET prepared_user_id = v_user_id WHERE id = invite.id;
  INSERT INTO audit_event (workspace_id, actor_user_id, action, entity_type, entity_id, details)
  VALUES (v_workspace_id, actor_user_id(), 'user_account_prepared', 'user_account', v_user_id,
    jsonb_build_object('userId', v_user_id, 'projectId', invite.project_id));
  RETURN v_user_id;
END $$;

-- A prepared account does not sign in by itself: until an invitation is accepted for it, its person is told to
-- open the link, as when there was no account, and that visit is recorded on the invitation.
CREATE OR REPLACE FUNCTION app_private.resolve_user_id_for_email(target_email text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
  SELECT u.id
  FROM user_account u
  WHERE u.active AND lower(u.email) = lower(trim(target_email))
    AND (NOT EXISTS (SELECT 1 FROM project_invitation i WHERE i.prepared_user_id = u.id)
      OR EXISTS (SELECT 1 FROM project_invitation i WHERE i.accepted_user_id = u.id))
$$;

REVOKE ALL ON FUNCTION app_private.prepared_in_owned_workspace(uuid), app_private.awaits_first_visit(uuid),
  app_private.prepares_user(uuid), app_private.prepare_invited_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.prepared_in_owned_workspace(uuid), app_private.awaits_first_visit(uuid),
  app_private.prepares_user(uuid), app_private.prepare_invited_account(uuid) TO app_runtime;

COMMIT;
