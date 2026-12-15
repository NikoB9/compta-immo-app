\set ON_ERROR_STOP on
BEGIN;

-- Run against a database with all migrations applied and the app_runtime role
-- grants installed. Fixtures and assertions roll back when the script ends.
INSERT INTO app.user_account (id, email, display_name) VALUES
  ('91000000-0000-4000-8000-000000000001', 'invitation-owner@example.test', 'Invitation owner');
INSERT INTO app.workspace (id, name) VALUES
  ('92000000-0000-4000-8000-000000000001', 'Invitation acceptance test');
INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES
  ('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000001', 'owner');
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality) VALUES
  ('93000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000001', 'Test building', '1 Test Street', '00000', 'Test');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('94000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000001', '93000000-0000-4000-8000-000000000001', 'Invitation test project');
INSERT INTO app.project_invitation (id, project_id, email, token_hash, invited_by, expires_at) VALUES
  ('95000000-0000-4000-8000-000000000001', '94000000-0000-4000-8000-000000000001', 'invitee@example.test', repeat('a', 64), '91000000-0000-4000-8000-000000000001', now() + interval '1 day');

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  accepted record;
BEGIN
  BEGIN
    PERFORM * FROM app_private.accept_project_invitation(repeat('a', 64), 'wrong@example.test');
    RAISE EXCEPTION 'invitation accepted for an unrelated email';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;

  SELECT * INTO accepted
  FROM app_private.accept_project_invitation(repeat('a', 64), ' INVITEE@example.test ');
  IF accepted.project_id IS DISTINCT FROM '94000000-0000-4000-8000-000000000001'::uuid THEN
    RAISE EXCEPTION 'valid invitation did not resolve to the normalized invitee';
  END IF;

  BEGIN
    PERFORM * FROM app_private.accept_project_invitation(repeat('a', 64), 'invitee@example.test');
    RAISE EXCEPTION 'accepted invitation was replayed';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
END
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT email FROM app.user_account WHERE lower(email) = 'invitee@example.test') IS DISTINCT FROM 'invitee@example.test' THEN
    RAISE EXCEPTION 'valid invitation did not create the normalized invitee account';
  END IF;
  IF (SELECT count(*) FROM app.project_membership WHERE project_id = '94000000-0000-4000-8000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'acceptance did not create exactly one project membership';
  END IF;
  IF (SELECT count(*) FROM app.audit_event WHERE workspace_id = '92000000-0000-4000-8000-000000000001' AND action = 'project_invitation_accepted') <> 1 THEN
    RAISE EXCEPTION 'acceptance did not create exactly one audit event';
  END IF;
  IF (SELECT count(*) FROM app.project_invitation WHERE id = '95000000-0000-4000-8000-000000000001' AND accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL) <> 1 THEN
    RAISE EXCEPTION 'invitation acceptance state was not recorded exactly once';
  END IF;
END
$$;

ROLLBACK;
