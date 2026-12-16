\set ON_ERROR_STOP on
BEGIN;

-- Run against a database with all migrations and the app_runtime grants installed.
-- Fixtures and assertions roll back when the script ends.
INSERT INTO app.user_account (id, email, display_name)
SELECT ('a1000000-0000-4000-8000-00000000000' || n)::uuid, name || '@admin.example.test', name
FROM (VALUES (1, 'owner'), (2, 'administrator'), (3, 'guest'), (4, 'shared'), (5, 'stranger'), (6, 'other-owner'), (7, 'second-administrator')) AS t(n, name);
INSERT INTO app.workspace (id, name) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'One'), ('a2000000-0000-4000-8000-000000000002', 'Two');
INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'owner'),
  ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002', 'administrator'),
  ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000007', 'administrator'),
  ('a2000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000006', 'owner');
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality) VALUES
  ('a3000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001', 'B1', '1 Test Street', '00000', 'Test'),
  ('a3000000-0000-4000-8000-000000000002', 'a2000000-0000-4000-8000-000000000002', 'B2', '2 Test Street', '00000', 'Test');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('a4000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000001', 'P1'),
  ('a4000000-0000-4000-8000-000000000002', 'a2000000-0000-4000-8000-000000000002', 'a3000000-0000-4000-8000-000000000002', 'P2');
INSERT INTO app.project_membership (project_id, user_id) VALUES
  ('a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000003'),
  ('a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000004'),
  ('a4000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000004');

CREATE FUNCTION pg_temp.administered(actor int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('app.actor_user_id', 'a1000000-0000-4000-8000-00000000000' || actor, true);
  SELECT string_agg(display_name, ',' ORDER BY id) FROM app.user_account
    WHERE id::text LIKE 'a1000000-%' AND app_private.administers_user(id)
$$;

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  changed integer;
BEGIN
  IF pg_temp.administered(1) IS DISTINCT FROM 'administrator,guest,second-administrator' THEN RAISE EXCEPTION 'owner administers: %', pg_temp.administered(1); END IF;
  IF pg_temp.administered(2) IS DISTINCT FROM 'guest' THEN RAISE EXCEPTION 'administrator administers: %', pg_temp.administered(2); END IF;
  IF pg_temp.administered(3) IS NOT NULL OR pg_temp.administered(6) IS NOT NULL THEN RAISE EXCEPTION 'guest or unrelated owner administers someone'; END IF;

  -- A guest can neither suspend anyone nor promote themselves.
  PERFORM set_config('app.actor_user_id', 'a1000000-0000-4000-8000-000000000003', true);
  UPDATE app.user_account SET active = false; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 0 THEN RAISE EXCEPTION 'guest suspended % accounts', changed; END IF;
  BEGIN
    INSERT INTO app.workspace_membership VALUES ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000003', 'administrator');
    RAISE EXCEPTION 'guest promoted themselves';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  -- An administrator cannot appoint another one, nor create an owner.
  PERFORM set_config('app.actor_user_id', 'a1000000-0000-4000-8000-000000000002', true);
  BEGIN
    INSERT INTO app.workspace_membership VALUES ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000003', 'administrator');
    RAISE EXCEPTION 'administrator appointed another one';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  DELETE FROM app.workspace_membership; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 0 THEN RAISE EXCEPTION 'administrator removed % memberships', changed; END IF;

  -- The owner can appoint an administrator but not an owner, and cannot remove an owner.
  PERFORM set_config('app.actor_user_id', 'a1000000-0000-4000-8000-000000000001', true);
  BEGIN
    INSERT INTO app.workspace_membership VALUES ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000003', 'owner');
    RAISE EXCEPTION 'owner role was granted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  INSERT INTO app.workspace_membership VALUES ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000003', 'administrator');
  DELETE FROM app.workspace_membership; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 3 THEN RAISE EXCEPTION 'owner removed % memberships instead of 3', changed; END IF;

  -- A person the workspace does not know needs an invitation.
  BEGIN
    INSERT INTO app.project_membership (project_id, user_id) VALUES ('a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000005');
    RAISE EXCEPTION 'a stranger received direct access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

ROLLBACK;
