BEGIN;

CREATE TABLE app.ai_reading_settings (
  workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT true,
  mode text NOT NULL DEFAULT 'manual' CHECK (mode IN ('manual', 'automatic')),
  base_url text CHECK (base_url IS NULL OR length(base_url) <= 500),
  api_key_encrypted text,
  model text CHECK (model IS NULL OR length(trim(model)) BETWEEN 1 AND 200),
  instructions text CHECK (instructions IS NULL OR length(instructions) <= 2000),
  updated_by uuid NOT NULL REFERENCES app.user_account(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- An address always comes with its own key, so the server key is never sent to it.
  CHECK ((base_url IS NULL) = (api_key_encrypted IS NULL)),
  CHECK (base_url IS NULL OR model IS NOT NULL)
);

ALTER TABLE app.ai_reading_settings ENABLE ROW LEVEL SECURITY;
-- The address makes the server send requests, so only the owner chooses it. Administrators only use the agent.
CREATE POLICY ai_reading_settings_read ON app.ai_reading_settings FOR SELECT USING (app_private.owns_workspace(workspace_id));
CREATE POLICY ai_reading_settings_owner_write ON app.ai_reading_settings
  USING (app_private.is_workspace_owner(workspace_id))
  WITH CHECK (app_private.is_workspace_owner(workspace_id) AND updated_by = app_private.actor_user_id());
GRANT SELECT, INSERT, UPDATE ON app.ai_reading_settings TO app_runtime;

COMMIT;
