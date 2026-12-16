\set ON_ERROR_STOP on
BEGIN;

-- Run against a database with all migrations and the app_runtime grants installed.
INSERT INTO app.user_account (id, email, display_name) VALUES
  ('b1000000-0000-4000-8000-000000000001', 'owner@ai.example.test', 'owner'),
  ('b1000000-0000-4000-8000-000000000002', 'guest@ai.example.test', 'guest'),
  ('b1000000-0000-4000-8000-000000000003', 'administrator@ai.example.test', 'administrator');
INSERT INTO app.workspace (id, name) VALUES ('b2000000-0000-4000-8000-000000000001', 'AI');
INSERT INTO app.workspace_membership (workspace_id, user_id, role)
  VALUES ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'owner'),
    ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000003', 'administrator');

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  changed integer;
BEGIN
  PERFORM set_config('app.actor_user_id', 'b1000000-0000-4000-8000-000000000001', true);
  INSERT INTO app.ai_reading_settings (workspace_id, updated_by)
    VALUES ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001');
  BEGIN
    UPDATE app.ai_reading_settings SET base_url = 'https://agent.example.test', model = 'm';
    RAISE EXCEPTION 'an address was stored without its own key';
  EXCEPTION WHEN check_violation THEN NULL; END;

  PERFORM set_config('app.actor_user_id', 'b1000000-0000-4000-8000-000000000003', true);
  IF NOT EXISTS (SELECT 1 FROM app.ai_reading_settings) THEN RAISE EXCEPTION 'an administrator cannot use the agent'; END IF;
  UPDATE app.ai_reading_settings SET enabled = false; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 0 THEN RAISE EXCEPTION 'an administrator changed the settings'; END IF;

  PERFORM set_config('app.actor_user_id', 'b1000000-0000-4000-8000-000000000002', true);
  IF EXISTS (SELECT 1 FROM app.ai_reading_settings) THEN RAISE EXCEPTION 'a stranger read the settings'; END IF;
END $$;

ROLLBACK;
