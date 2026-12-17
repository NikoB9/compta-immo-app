\set ON_ERROR_STOP on
BEGIN;

-- Run against a database with all migrations and the app_runtime grants installed.
INSERT INTO app.user_account (id, email, display_name) VALUES
  ('e1000000-0000-4000-8000-000000000001', 'owner@storage.example.test', 'owner'),
  ('e1000000-0000-4000-8000-000000000002', 'guest@storage.example.test', 'guest'),
  ('e1000000-0000-4000-8000-000000000003', 'administrator@storage.example.test', 'administrator');
INSERT INTO app.workspace (id, name) VALUES ('e2000000-0000-4000-8000-000000000001', 'Storage');
INSERT INTO app.workspace_membership (workspace_id, user_id, role)
  VALUES ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'owner'),
    ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000003', 'administrator');

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  changed integer;
  reader text;
BEGIN
  PERFORM set_config('app.actor_user_id', 'e1000000-0000-4000-8000-000000000001', true);
  INSERT INTO app.external_storage_connection (workspace_id) VALUES ('e2000000-0000-4000-8000-000000000001');
  BEGIN
    UPDATE app.external_storage_connection SET run_id = gen_random_uuid(), run_lease_until = now(), run_started_at = now();
    RAISE EXCEPTION 'a copy started without a connection';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE app.external_storage_connection SET client_id = gen_random_uuid(), authority = 'consumers', folder_id = 'folder', refresh_token_encrypted = 'secret';
  INSERT INTO app.external_storage_item (workspace_id, item_key, path, remote_item_id, sha256)
    VALUES ('e2000000-0000-4000-8000-000000000001', 'ledger:2026', '2026/Registre 2026.csv', 'remote', repeat('a', 64));
  BEGIN
    DELETE FROM app.external_storage_connection;
    RAISE EXCEPTION 'the runtime role deleted a connection';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  IF EXISTS (SELECT 1 FROM app_private.due_external_storage_runs()) THEN RAISE EXCEPTION 'a manual copy is due'; END IF;
  UPDATE app.external_storage_connection SET mode = 'daily';
  IF (SELECT owner_id FROM app_private.due_external_storage_runs()) IS DISTINCT FROM 'e1000000-0000-4000-8000-000000000001' THEN RAISE EXCEPTION 'a first daily copy is not due'; END IF;
  UPDATE app.external_storage_connection SET run_started_at = now() - interval '23 hours';
  IF EXISTS (SELECT 1 FROM app_private.due_external_storage_runs()) THEN RAISE EXCEPTION 'a daily copy is due twice a day'; END IF;
  UPDATE app.external_storage_connection SET mode = 'manual', run_id = gen_random_uuid(), run_lease_until = now() + interval '1 minute';
  IF EXISTS (SELECT 1 FROM app_private.due_external_storage_runs()) THEN RAISE EXCEPTION 'a live copy was started twice'; END IF;
  UPDATE app.external_storage_connection SET run_lease_until = now() - interval '1 minute';
  IF NOT EXISTS (SELECT 1 FROM app_private.due_external_storage_runs()) THEN RAISE EXCEPTION 'an interrupted copy is not taken up again'; END IF;

  FOREACH reader IN ARRAY ARRAY['e1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000002'] LOOP
    PERFORM set_config('app.actor_user_id', reader, true);
    IF EXISTS (SELECT 1 FROM app.external_storage_connection) OR EXISTS (SELECT 1 FROM app.external_storage_item) THEN
      RAISE EXCEPTION '% read the connection', reader;
    END IF;
    UPDATE app.external_storage_connection SET mode = 'daily'; GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 0 THEN RAISE EXCEPTION '% changed the connection', reader; END IF;
    DELETE FROM app.external_storage_item; GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 0 THEN RAISE EXCEPTION '% forgot the copied files', reader; END IF;
    BEGIN
      INSERT INTO app.external_storage_item (workspace_id, item_key, path, remote_item_id, sha256)
        VALUES ('e2000000-0000-4000-8000-000000000001', 'ledger:2025', 'x', 'x', repeat('a', 64));
      RAISE EXCEPTION '% recorded a copied file', reader;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;

ROLLBACK;
