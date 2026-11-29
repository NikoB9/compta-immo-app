BEGIN;

CREATE TABLE app.user_profile (
  user_id uuid PRIMARY KEY REFERENCES app.user_account(id) ON DELETE RESTRICT,
  display_name text NOT NULL,
  address_line1 text,
  address_line2 text,
  postal_code text,
  locality text,
  country_code char(2) NOT NULL DEFAULT 'FR',
  party_status text NOT NULL DEFAULT 'individual' CHECK (party_status IN ('individual', 'professional')),
  company_name text,
  siret text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(trim(display_name)) BETWEEN 1 AND 160),
  CHECK (address_line1 IS NULL OR length(trim(address_line1)) BETWEEN 1 AND 200),
  CHECK (address_line2 IS NULL OR length(trim(address_line2)) BETWEEN 1 AND 200),
  CHECK (postal_code IS NULL OR length(trim(postal_code)) BETWEEN 1 AND 20),
  CHECK (locality IS NULL OR length(trim(locality)) BETWEEN 1 AND 120),
  CHECK (company_name IS NULL OR length(trim(company_name)) BETWEEN 1 AND 200),
  CHECK (siret IS NULL OR siret ~ '^[0-9]{14}$'),
  CHECK (party_status <> 'professional' OR (company_name IS NOT NULL AND siret IS NOT NULL))
);

ALTER TABLE app.user_profile ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_profile_self_all ON app.user_profile
  USING (user_id = app_private.actor_user_id())
  WITH CHECK (user_id = app_private.actor_user_id());

GRANT SELECT, INSERT, UPDATE ON app.user_profile TO app_runtime;

COMMIT;
