\set ON_ERROR_STOP on
BEGIN;

-- Run after rls_smoke.sql, which grants the app_runtime role. Fixtures roll back when the script ends.
INSERT INTO app.user_account (id, email, display_name) VALUES
  ('c1000000-0000-4000-8000-000000000001', 'owner@review.example.test', 'Owner'),
  ('c1000000-0000-4000-8000-000000000002', 'guest@review.example.test', 'Guest'),
  ('c1000000-0000-4000-8000-000000000003', 'other@review.example.test', 'Other owner'),
  ('c1000000-0000-4000-8000-000000000004', 'admin@review.example.test', 'Administrator');
INSERT INTO app.workspace (id, name) VALUES
  ('c2000000-0000-4000-8000-000000000001', 'Review'), ('c2000000-0000-4000-8000-000000000002', 'Other');
INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES
  ('c2000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'owner'),
  ('c2000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000004', 'administrator'),
  ('c2000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000003', 'owner');
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality) VALUES
  ('c3000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'B', '1 Test Street', '00000', 'Test');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 'P');
INSERT INTO app.project_membership (project_id, user_id) VALUES
  ('c4000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000002');
INSERT INTO app.financial_entry (id, workspace_id, building_id, tax_year, occurred_on, entry_type, description, amount_cents,
  administrative_amount_cents, created_by, external_reference) VALUES
  ('c5000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001',
   2024, DATE '2024-05-02', 'expense', 'Declared entry', 15980, 15980, 'c1000000-0000-4000-8000-000000000001', 'declared-2024');

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  changed integer;
  note uuid;
BEGIN
  -- The owner writes a note on the declared year, linked to the declared entry.
  PERFORM set_config('app.actor_user_id', 'c1000000-0000-4000-8000-000000000001', true);
  INSERT INTO app.accounting_review_note (workspace_id, tax_year, kind, body, amount_cents, entry_id, created_by, updated_by)
    VALUES ('c2000000-0000-4000-8000-000000000001', 2024, 'input_error', 'Typed 159,80 instead of 158,90', 90,
      'c5000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001')
    RETURNING id INTO note;
  -- Nobody writes in the name of someone else.
  BEGIN
    INSERT INTO app.accounting_review_note (workspace_id, tax_year, kind, body, created_by, updated_by)
      VALUES ('c2000000-0000-4000-8000-000000000001', 2024, 'gap', 'Forged', 'c1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000004');
    RAISE EXCEPTION 'a note was written in the name of someone else';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  -- An administrator of the workspace reads it and records what became of it.
  PERFORM set_config('app.actor_user_id', 'c1000000-0000-4000-8000-000000000004', true);
  UPDATE app.accounting_review_note SET status = 'carried_forward', updated_by = 'c1000000-0000-4000-8000-000000000004', updated_at = now()
    WHERE id = note; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 1 THEN RAISE EXCEPTION 'administrator updated % notes', changed; END IF;

  -- A project guest of the same workspace neither reads, writes nor changes it.
  PERFORM set_config('app.actor_user_id', 'c1000000-0000-4000-8000-000000000002', true);
  IF EXISTS (SELECT 1 FROM app.accounting_review_note) THEN RAISE EXCEPTION 'guest reads a review note'; END IF;
  UPDATE app.accounting_review_note SET status = 'closed' WHERE id = note; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 0 THEN RAISE EXCEPTION 'guest updated % notes', changed; END IF;
  BEGIN
    INSERT INTO app.accounting_review_note (workspace_id, tax_year, kind, body, created_by, updated_by)
      VALUES ('c2000000-0000-4000-8000-000000000001', 2024, 'gap', 'Guest', 'c1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'guest added a review note';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  -- The owner of another workspace sees nothing of it.
  PERFORM set_config('app.actor_user_id', 'c1000000-0000-4000-8000-000000000003', true);
  IF EXISTS (SELECT 1 FROM app.accounting_review_note) THEN RAISE EXCEPTION 'another workspace reads a review note'; END IF;

  -- A note is closed, not deleted: there is no delete policy.
  PERFORM set_config('app.actor_user_id', 'c1000000-0000-4000-8000-000000000001', true);
  DELETE FROM app.accounting_review_note WHERE id = note; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 0 THEN RAISE EXCEPTION 'owner deleted % notes', changed; END IF;
  IF (SELECT status FROM app.accounting_review_note WHERE id = note) IS DISTINCT FROM 'carried_forward' THEN RAISE EXCEPTION 'status not kept'; END IF;

  -- The entry it pointed to may go (a cancelled payment deletes its entry): the note stays, without the link.
  DELETE FROM app.financial_entry WHERE id = 'c5000000-0000-4000-8000-000000000001';
  IF (SELECT entry_id FROM app.accounting_review_note WHERE id = note) IS NOT NULL THEN RAISE EXCEPTION 'link kept to a deleted entry'; END IF;
END $$;
RESET ROLE;

-- The administrator who changed the note leaves the workspace. The owner no longer sees their account, and still sees
-- the note with its last author unnamed, as the journal reads it (listReviewNotes in web/src/server/ledger/review-notes.ts).
DELETE FROM app.workspace_membership WHERE user_id = 'c1000000-0000-4000-8000-000000000004';
SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  creator text;
  editor text;
BEGIN
  PERFORM set_config('app.actor_user_id', 'c1000000-0000-4000-8000-000000000001', true);
  IF EXISTS (SELECT 1 FROM app.user_account WHERE id = 'c1000000-0000-4000-8000-000000000004') THEN RAISE EXCEPTION 'a former administrator stays visible'; END IF;
  SELECT c.display_name, u.display_name INTO STRICT creator, editor
    FROM app.accounting_review_note n
    LEFT JOIN app.user_account c ON c.id = n.created_by
    LEFT JOIN app.user_account u ON u.id = n.updated_by
    WHERE n.workspace_id = 'c2000000-0000-4000-8000-000000000001' AND n.tax_year = 2024;
  IF creator IS DISTINCT FROM 'Owner' OR editor IS NOT NULL THEN RAISE EXCEPTION 'authors read as % and %', creator, editor; END IF;
END $$;
RESET ROLE;

ROLLBACK;
