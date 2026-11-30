BEGIN;

ALTER TABLE app.financial_entry
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES app.user_account(id) ON DELETE RESTRICT,
  ADD CONSTRAINT financial_entry_archive_actor_pair_check
    CHECK ((archived_at IS NULL) = (archived_by IS NULL));

CREATE INDEX financial_entry_active_year_date
  ON app.financial_entry(workspace_id, tax_year, occurred_on)
  WHERE archived_at IS NULL;

COMMIT;
