\set ON_ERROR_STOP on
BEGIN;

-- Run after rls_smoke.sql, which grants the app_runtime role. Fixtures roll back when the script ends.
INSERT INTO app.user_account (id, email, display_name) VALUES
  ('d1000000-0000-4000-8000-000000000001', 'owner@split.example.test', 'Owner'),
  ('d1000000-0000-4000-8000-000000000002', 'guest@split.example.test', 'Guest'),
  ('d1000000-0000-4000-8000-000000000003', 'other@split.example.test', 'Other owner');
INSERT INTO app.workspace (id, name) VALUES
  ('d2000000-0000-4000-8000-000000000001', 'Split'), ('d2000000-0000-4000-8000-000000000002', 'Other');
INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES
  ('d2000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'owner'),
  ('d2000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003', 'owner');
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality) VALUES
  ('d3000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'B', '1 Test Street', '00000', 'Test');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('d4000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000001', 'P');
INSERT INTO app.project_membership (project_id, user_id) VALUES
  ('d4000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002');
INSERT INTO app.category (id, workspace_id, code, label, entry_type) VALUES
  ('d6000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', '2044-222', 'Non déductible', 'expense'),
  ('d6000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001', '2044-224', 'Travaux', 'expense'),
  ('d6000000-0000-4000-8000-000000000003', 'd2000000-0000-4000-8000-000000000001', 'LOY', 'Loyers', 'income');
INSERT INTO app.financial_entry (id, workspace_id, building_id, tax_year, occurred_on, entry_type, description, amount_cents,
  administrative_amount_cents, created_by, external_reference) VALUES
  ('d5000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000001',
   2026, DATE '2026-03-02', 'expense', 'Brico receipt', 6502, 6502, 'd1000000-0000-4000-8000-000000000001', 'brico');

-- Each case runs the end-of-transaction check at once and expects it to refuse.
CREATE FUNCTION pg_temp.refused(statement text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  SET CONSTRAINTS ALL IMMEDIATE;
  RETURN false;
EXCEPTION WHEN check_violation OR foreign_key_violation THEN RETURN true;
END $$;

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  changed integer;
BEGIN
  PERFORM set_config('app.actor_user_id', 'd1000000-0000-4000-8000-000000000001', true);
  -- 62,93 € of salt and 2,09 € of electrical part: exactly the paid amount.
  INSERT INTO app.financial_entry_allocation (workspace_id, entry_id, entry_type, category_id, category_code_snapshot, amount_cents, position, created_by) VALUES
    ('d2000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000001', 'expense', 'd6000000-0000-4000-8000-000000000001', '2044-222', 6293, 1, 'd1000000-0000-4000-8000-000000000001'),
    ('d2000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000001', 'expense', 'd6000000-0000-4000-8000-000000000002', '2044-224', 209, 2, 'd1000000-0000-4000-8000-000000000001');
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  IF NOT pg_temp.refused($q$UPDATE app.financial_entry SET amount_cents = 6600, administrative_amount_cents = 6600 WHERE id = 'd5000000-0000-4000-8000-000000000001'$q$) THEN
    RAISE EXCEPTION 'the amount of a split entry changed without its parts';
  END IF;
  IF NOT pg_temp.refused($q$UPDATE app.financial_entry SET administrative_amount_cents = 6000, internal_only_cents = 502 WHERE id = 'd5000000-0000-4000-8000-000000000001'$q$) THEN
    RAISE EXCEPTION 'a split entry took internal-only costs';
  END IF;
  IF NOT pg_temp.refused($q$DELETE FROM app.financial_entry_allocation WHERE position = 2$q$) THEN
    RAISE EXCEPTION 'a single part was kept';
  END IF;
  IF NOT pg_temp.refused($q$UPDATE app.financial_entry_allocation SET amount_cents = 200 WHERE position = 2$q$) THEN
    RAISE EXCEPTION 'parts below the paid amount were kept';
  END IF;
  IF NOT pg_temp.refused($q$INSERT INTO app.financial_entry_allocation (workspace_id, entry_id, entry_type, category_id, category_code_snapshot, amount_cents, position, created_by)
    VALUES ('d2000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000001', 'income', 'd6000000-0000-4000-8000-000000000003', 'LOY', 1, 3, 'd1000000-0000-4000-8000-000000000001')$q$) THEN
    RAISE EXCEPTION 'an income part was put on an expense';
  END IF;

  -- A project guest and the owner of another workspace read nothing and add nothing.
  FOREACH changed IN ARRAY ARRAY[2, 3] LOOP
    PERFORM set_config('app.actor_user_id', 'd1000000-0000-4000-8000-00000000000' || changed, true);
    IF EXISTS (SELECT 1 FROM app.financial_entry_allocation) THEN RAISE EXCEPTION 'user % reads the parts', changed; END IF;
    BEGIN
      INSERT INTO app.financial_entry_allocation (workspace_id, entry_id, entry_type, category_id, category_code_snapshot, amount_cents, position, created_by)
        VALUES ('d2000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000001', 'expense', 'd6000000-0000-4000-8000-000000000002', '2044-224', 1, 9, 'd1000000-0000-4000-8000-000000000001');
      RAISE EXCEPTION 'user % added a part', changed;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;

  -- Replacing the parts, then removing the split, is accepted.
  PERFORM set_config('app.actor_user_id', 'd1000000-0000-4000-8000-000000000001', true);
  DELETE FROM app.financial_entry_allocation WHERE entry_id = 'd5000000-0000-4000-8000-000000000001';
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO app.financial_entry_allocation (workspace_id, entry_id, entry_type, category_id, category_code_snapshot, amount_cents, position, created_by) VALUES
    ('d2000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000001', 'expense', 'd6000000-0000-4000-8000-000000000001', '2044-222', 6000, 1, 'd1000000-0000-4000-8000-000000000001'),
    ('d2000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000001', 'expense', 'd6000000-0000-4000-8000-000000000002', '2044-224', 502, 2, 'd1000000-0000-4000-8000-000000000001');
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  -- Deleting the entry (a cancelled payment) takes its parts with it.
  DELETE FROM app.financial_entry WHERE id = 'd5000000-0000-4000-8000-000000000001';
  SET CONSTRAINTS ALL IMMEDIATE;
  IF EXISTS (SELECT 1 FROM app.financial_entry_allocation) THEN RAISE EXCEPTION 'parts outlived their entry'; END IF;
END $$;
RESET ROLE;

ROLLBACK;
