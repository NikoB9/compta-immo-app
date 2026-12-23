BEGIN;

-- A journal per tax year: omissions found after the declaration, input errors noticed, gaps between the documents and
-- what was declared. A declared year is not rewritten; the note says what was found and what became of it.
-- Like the ledger, it belongs to the owner and the administrators of the workspace. Project guests never see it.
CREATE TABLE app.accounting_review_note (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE RESTRICT,
  tax_year smallint NOT NULL CHECK (tax_year BETWEEN 1900 AND 2200),
  kind text NOT NULL CHECK (kind IN ('omission', 'input_error', 'gap')),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 4000),
  amount_cents bigint CHECK (amount_cents IS NULL OR amount_cents > 0),
  entry_id uuid,
  document_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'carried_forward', 'closed')),
  created_by uuid NOT NULL REFERENCES app.user_account(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES app.user_account(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  -- Cancelling a payment deletes its generated entry: the note stays and loses only its link.
  FOREIGN KEY (workspace_id, entry_id) REFERENCES app.financial_entry(workspace_id, id) ON DELETE SET NULL (entry_id),
  FOREIGN KEY (workspace_id, document_id) REFERENCES app.stored_document(workspace_id, id) ON DELETE SET NULL (document_id)
);
CREATE INDEX accounting_review_note_year ON app.accounting_review_note(workspace_id, tax_year, created_at);

ALTER TABLE app.accounting_review_note ENABLE ROW LEVEL SECURITY;
CREATE POLICY accounting_review_note_owner_read ON app.accounting_review_note FOR SELECT
  USING (app_private.owns_workspace(workspace_id));
CREATE POLICY accounting_review_note_owner_insert ON app.accounting_review_note FOR INSERT
  WITH CHECK (app_private.owns_workspace(workspace_id) AND created_by = app_private.actor_user_id() AND updated_by = created_by);
CREATE POLICY accounting_review_note_owner_update ON app.accounting_review_note FOR UPDATE
  USING (app_private.owns_workspace(workspace_id))
  WITH CHECK (app_private.owns_workspace(workspace_id) AND updated_by = app_private.actor_user_id());

-- A note is closed, never deleted: what was found on a declared year stays on record.
GRANT SELECT, INSERT ON app.accounting_review_note TO app_runtime;
GRANT UPDATE (kind, body, amount_cents, entry_id, document_id, status, updated_by, updated_at) ON app.accounting_review_note TO app_runtime;

COMMIT;
