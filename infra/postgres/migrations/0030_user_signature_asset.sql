BEGIN;

CREATE TABLE app.user_signature_asset (
  user_id uuid PRIMARY KEY REFERENCES app.user_account(id) ON DELETE RESTRICT,
  object_key text NOT NULL UNIQUE,
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (object_key ~ ('^profiles/' || user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
);

ALTER TABLE app.user_signature_asset ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_signature_asset_self_all ON app.user_signature_asset
  USING (user_id = app_private.actor_user_id())
  WITH CHECK (user_id = app_private.actor_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.user_signature_asset TO app_runtime;

COMMIT;
