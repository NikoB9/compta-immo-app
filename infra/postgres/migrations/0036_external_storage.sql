BEGIN;

-- Copy of the accounting to the owner's own cloud storage. One destination per workspace.
-- The run columns are the state of the current or last copy: a run holds a lease that it renews before each request.
CREATE TABLE app.external_storage_connection (
  workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'onedrive' CHECK (provider = 'onedrive'),
  client_id uuid,
  authority text CHECK (authority IN ('consumers', 'organizations')),
  account_label text CHECK (length(account_label) <= 320),
  folder_id text,
  refresh_token_encrypted text,
  sign_in_encrypted text,
  mode text NOT NULL DEFAULT 'manual' CHECK (mode IN ('manual', 'daily')),
  run_id uuid,
  run_lease_until timestamptz,
  run_started_at timestamptz,
  run_finished_at timestamptz,
  run_outcome text CHECK (run_outcome IN ('completed', 'partial', 'failed', 'reconnect')),
  run_message text CHECK (length(run_message) <= 2000),
  files_planned integer NOT NULL DEFAULT 0,
  files_sent integer NOT NULL DEFAULT 0,
  files_failed integer NOT NULL DEFAULT 0,
  CHECK (refresh_token_encrypted IS NULL OR (client_id IS NOT NULL AND authority IS NOT NULL AND folder_id IS NOT NULL)),
  CHECK (run_id IS NULL OR (refresh_token_encrypted IS NOT NULL AND run_lease_until IS NOT NULL AND run_started_at IS NOT NULL))
);

-- What is already there, so it is not sent again. The key is document:<id>, mandate:<id>, ledger:<year> or backup:<year>.
CREATE TABLE app.external_storage_item (
  workspace_id uuid NOT NULL REFERENCES app.external_storage_connection(workspace_id) ON DELETE RESTRICT,
  item_key text NOT NULL CHECK (item_key ~ '^(document|mandate|ledger|backup):[0-9a-f-]+$'),
  path text NOT NULL CHECK (length(path) BETWEEN 1 AND 400),
  remote_item_id text NOT NULL,
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  copied_at timestamptz NOT NULL DEFAULT now(),
  needs_check boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id, item_key)
);

ALTER TABLE app.external_storage_connection ENABLE ROW LEVEL SECURITY;
CREATE POLICY external_storage_connection_owner_all ON app.external_storage_connection
  USING (app_private.is_workspace_owner(workspace_id)) WITH CHECK (app_private.is_workspace_owner(workspace_id));
ALTER TABLE app.external_storage_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY external_storage_item_owner_all ON app.external_storage_item
  USING (app_private.is_workspace_owner(workspace_id)) WITH CHECK (app_private.is_workspace_owner(workspace_id));
GRANT SELECT, INSERT, UPDATE ON app.external_storage_connection TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.external_storage_item TO app_runtime;

-- The server timer has no signed-in person. It learns only which copies are due and acts as the owner.
-- A run whose server stopped is taken up again for one day, then waits for the owner or the next daily copy.
CREATE FUNCTION app_private.due_external_storage_runs() RETURNS TABLE (workspace_id uuid, owner_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  SELECT c.workspace_id, m.user_id
  FROM external_storage_connection c
  JOIN workspace_membership m ON m.workspace_id = c.workspace_id AND m.role = 'owner'
  JOIN user_account u ON u.id = m.user_id AND u.active
  WHERE c.refresh_token_encrypted IS NOT NULL
    AND (c.run_id IS NULL OR c.run_lease_until < now())
    AND ((c.run_id IS NOT NULL AND c.run_started_at > now() - interval '24 hours')
      OR (c.mode = 'daily' AND (c.run_started_at IS NULL OR c.run_started_at <= now() - interval '24 hours')))
$$;
REVOKE ALL ON FUNCTION app_private.due_external_storage_runs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.due_external_storage_runs() TO app_runtime;

COMMIT;
