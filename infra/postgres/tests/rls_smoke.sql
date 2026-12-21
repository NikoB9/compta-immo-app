\set ON_ERROR_STOP on

-- These grants model a non-owner application role. Production grants should be
-- narrowed to the server operations as the API routes are added.
GRANT USAGE ON SCHEMA app, app_private TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_private TO app_runtime;

INSERT INTO app.user_account (id, email, display_name) VALUES
  ('10000000-0000-4000-8000-000000000001', 'owner@example.test', 'Owner'),
  ('10000000-0000-4000-8000-000000000002', 'guest@example.test', 'Guest'),
  ('10000000-0000-4000-8000-000000000003', 'other@example.test', 'Other');
INSERT INTO app.user_signature_asset (user_id, object_key, media_type, byte_size, sha256)
VALUES ('10000000-0000-4000-8000-000000000001',
        'profiles/10000000-0000-4000-8000-000000000001/90000000-0000-4000-8000-000000000001',
        'image/png', 100, repeat('a', 64));
INSERT INTO app.workspace (id, name) VALUES
  ('20000000-0000-4000-8000-000000000001', 'Workspace one'),
  ('20000000-0000-4000-8000-000000000002', 'Workspace two');
INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'owner'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 'owner');
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality) VALUES
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Building', '1 Example Street', '00000', 'Example'),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'Other building', '2 Example Street', '00000', 'Example');
INSERT INTO app.category (id, workspace_id, code, label, entry_type) VALUES
  ('35000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'WORKS', 'Works', 'expense');
INSERT INTO app.financial_entry (workspace_id, building_id, external_reference, category_id, tax_year, occurred_on, entry_type, description, amount_cents, administrative_amount_cents, internal_only_cents, created_by) VALUES
  ('20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'fixture-tax-record', '35000000-0000-4000-8000-000000000001', 2026, DATE '2026-01-01', 'expense', 'Tax record', 10000, 10000, 0, '10000000-0000-4000-8000-000000000001');
INSERT INTO app.stored_document (id, workspace_id, object_key, original_filename, media_type, byte_size, sha256, uploaded_by) VALUES
  ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'test/project-proof.pdf', 'proof.pdf', 'application/pdf', 10, repeat('a', 64), '10000000-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'test/other.pdf', 'other.pdf', 'application/pdf', 10, repeat('b', 64), '10000000-0000-4000-8000-000000000003'),
  ('40000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', 'test/project-invoice.pdf', 'invoice.pdf', 'application/pdf', 10, repeat('c', 64), '10000000-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000001', 'test/unpaid-invoice.pdf', 'unpaid-invoice.pdf', 'application/pdf', 10, repeat('d', 64), '10000000-0000-4000-8000-000000000001'),
  ('40000000-0000-4000-8000-000000000006', '20000000-0000-4000-8000-000000000001', 'test/mandate.pdf', 'mandate.pdf', 'application/pdf', 10, repeat('e', 64), '10000000-0000-4000-8000-000000000001');
INSERT INTO app.supplier_invoice (id, workspace_id, supplier_name, invoice_total_cents, invoice_document_id)
VALUES ('70000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Supplier', 5000, '40000000-0000-4000-8000-000000000003'),
       ('70000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', 'Unpaid supplier', 2500, '40000000-0000-4000-8000-000000000004');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('50000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'Assigned project');
INSERT INTO app.project_membership (project_id, user_id) VALUES
  ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002');
INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000001');

SET ROLE app_runtime;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM app.user_signature_asset) <> 1 THEN
    RAISE EXCEPTION 'user should read their own saved signature';
  END IF;
END $$;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.user_signature_asset) THEN
    RAISE EXCEPTION 'another user can read a saved signature';
  END IF;
  BEGIN
    INSERT INTO app.user_signature_asset (user_id, object_key, media_type, byte_size, sha256)
    VALUES ('10000000-0000-4000-8000-000000000001',
      'profiles/10000000-0000-4000-8000-000000000001/90000000-0000-4000-8000-000000000002',
      'image/png', 100, repeat('b', 64));
    RAISE EXCEPTION 'another user unexpectedly wrote a saved signature';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

-- Mandates must be either a generated record with a digest or an imported PDF reference.
INSERT INTO app.project_mandate (id, workspace_id, project_id, title, mandate_data, content_sha256, created_by, source_document_id)
VALUES ('80000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Imported mandate', NULL, NULL, '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000006');
INSERT INTO app.project_mandate (id, workspace_id, project_id, title, mandate_data, content_sha256, created_by, lifecycle_status)
VALUES ('80000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Generated mandate',
  '{"version":2,"parties":{"mandant":{"email":"owner@example.test"},"mandataire":{"email":"guest@example.test"}}}'::jsonb,
  repeat('a', 64), '10000000-0000-4000-8000-000000000001', 'ready_to_sign');
INSERT INTO app.project_mandate (id, workspace_id, project_id, title, mandate_data, content_sha256, created_by)
VALUES ('80000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Draft mandate',
  '{"version":2,"parties":{"mandant":{"email":"owner@example.test"},"mandataire":{"email":"guest@example.test"}}}'::jsonb,
  repeat('b', 64), '10000000-0000-4000-8000-000000000001');

-- Match the API's parameterized archive/restore update. Without the UUID cast,
-- PostgreSQL resolves the CASE expression for archived_by as text.
PREPARE update_mandate_archive AS
  UPDATE app.project_mandate SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END,
    archived_by = CASE WHEN $3 THEN $4::uuid ELSE NULL END
  WHERE id = $1 AND project_id = $2
    AND (($3 AND archived_at IS NULL) OR (NOT $3 AND archived_at IS NOT NULL))
  RETURNING id;
-- The insert trigger must serialize direct signature writes with mandate edits
-- and validate the locked row even when the caller bypasses row-level security.
DO $$ BEGIN
  BEGIN
    INSERT INTO app.project_mandate_signature
      (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000003', 'mandataire', '10000000-0000-4000-8000-000000000002',
      'guest@example.test', 'Guest', 'I confirm I read and accept this mandate.', repeat('b', 64));
    RAISE EXCEPTION 'a draft mandate signature unexpectedly bypassed the row-level policy';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO app.project_mandate_signature
      (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000002', 'mandataire', '10000000-0000-4000-8000-000000000002',
      'guest@example.test', 'Guest', 'I confirm I read and accept this mandate.', repeat('f', 64));
    RAISE EXCEPTION 'a stale mandate digest unexpectedly accepted a signature';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
DO $$ BEGIN
  BEGIN
    INSERT INTO app.project_mandate (workspace_id, project_id, title, mandate_data, content_sha256, created_by)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Invalid null mandate', NULL, NULL, '10000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'mandate with NULL source, data and digest was unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
-- An unlinked project payment of 2000 plus a ledger payment of 3000 settles the invoice exactly.
INSERT INTO app.project_movement (id, workspace_id, project_id, movement_type, occurred_on, amount_cents, invoice_id, evidence_document_id, created_by) VALUES
  ('60000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'supplier_payment', DATE '2026-01-01', 2000, '70000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001');
INSERT INTO app.invoice_payment (workspace_id, invoice_id, paid_on, amount_cents, paid_by)
VALUES ('20000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', DATE '2026-01-01', 3000, 'owner');

-- Soft deletion hides an unpaid invoice while preserving its private document;
-- the paid invoice remains protected by its payment and movement dependencies.
UPDATE app.supplier_invoice SET deleted_at = now(), deleted_by = '10000000-0000-4000-8000-000000000001'
WHERE id = '70000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM app.supplier_invoice WHERE id = '70000000-0000-4000-8000-000000000002' AND deleted_at IS NULL) <> 0 THEN
    RAISE EXCEPTION 'soft-deleted invoice is still active';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.stored_document WHERE id = '40000000-0000-4000-8000-000000000004') THEN
    RAISE EXCEPTION 'soft deletion removed the original document';
  END IF;
  IF (SELECT count(*) FROM app.invoice_payment WHERE invoice_id = '70000000-0000-4000-8000-000000000001') = 0
     OR (SELECT count(*) FROM app.project_movement WHERE invoice_id = '70000000-0000-4000-8000-000000000001') = 0 THEN
    RAISE EXCEPTION 'dependency fixture for blocked deletion is missing';
  END IF;
END $$;
UPDATE app.supplier_invoice SET deleted_at = NULL, deleted_by = NULL
WHERE id = '70000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM app.supplier_invoice WHERE id = '70000000-0000-4000-8000-000000000002' AND deleted_at IS NULL) <> 1 THEN
    RAISE EXCEPTION 'restored invoice is not active';
  END IF;
END $$;

DO $$ BEGIN
  INSERT INTO app.invoice_payment (workspace_id, invoice_id, paid_on, amount_cents, paid_by)
  VALUES ('20000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', DATE '2026-01-02', 1, 'owner');
  RAISE EXCEPTION 'overpayment allocation unexpectedly accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- The database must reject a document from another workspace even if the
-- caller supplies a valid project ID.
DO $$ BEGIN
  INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
  VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001');
  RAISE EXCEPTION 'cross-workspace project document unexpectedly accepted';
EXCEPTION WHEN foreign_key_violation THEN NULL;
END $$;

SET ROLE app_runtime;
DO $$
BEGIN
  IF app_private.resolve_user_id_for_email('guest@example.test') IS DISTINCT FROM '10000000-0000-4000-8000-000000000002'::uuid THEN
    RAISE EXCEPTION 'verified guest email should resolve to the active user';
  END IF;
  IF app_private.resolve_user_id_for_email('missing@example.test') IS NOT NULL THEN
    RAISE EXCEPTION 'unknown email should not resolve to an application user';
  END IF;
END $$;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  IF (SELECT count(*) FROM app.construction_project) <> 1 THEN
    RAISE EXCEPTION 'guest should only see assigned project';
  END IF;
  IF (SELECT count(*) FROM app.project_movement) <> 1 THEN
    RAISE EXCEPTION 'guest should see assigned project movements';
  END IF;
  IF (SELECT count(*) FROM app.stored_document) <> 3 THEN
    RAISE EXCEPTION 'guest should see only project evidence and linked invoice';
  END IF;
  IF (SELECT count(*) FROM app.financial_entry) <> 0 THEN
    RAISE EXCEPTION 'project guest must not see fiscal ledger';
  END IF;
  INSERT INTO app.project_mandate_signature
    (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
  VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
    '80000000-0000-4000-8000-000000000002', 'mandataire', '10000000-0000-4000-8000-000000000002',
    'guest@example.test', 'Guest', 'I confirm I read and accept this mandate.', repeat('a', 64));
  INSERT INTO app.audit_event (workspace_id, actor_user_id, action, entity_type, entity_id)
  VALUES ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002',
    'project_mandate_signed', 'project_mandate', '80000000-0000-4000-8000-000000000002');
  BEGIN
    INSERT INTO app.project_mandate_signature
      (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000001', 'mandataire', '10000000-0000-4000-8000-000000000002',
      'guest@example.test', 'Guest', 'I confirm I read and accept this mandate.', repeat('a', 64));
    RAISE EXCEPTION 'guest unexpectedly signed an imported PDF';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO app.project_mandate_signature
      (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000003', 'mandataire', '10000000-0000-4000-8000-000000000002',
      'guest@example.test', 'Guest', 'I confirm I read and accept this mandate.', repeat('b', 64));
    RAISE EXCEPTION 'guest unexpectedly signed a draft';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO app.project_movement (workspace_id, project_id, movement_type, occurred_on, amount_cents, created_by)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'advance', DATE '2026-01-02', 100, '10000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'project guest unexpectedly inserted movement';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET ROLE app_runtime;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000001';
EXECUTE update_mandate_archive('80000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', true, '10000000-0000-4000-8000-000000000001');
EXECUTE update_mandate_archive('80000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', true, '10000000-0000-4000-8000-000000000001');
DO $$ BEGIN
  BEGIN
    UPDATE app.project_mandate SET title = 'Changed after signing' WHERE id = '80000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'signed mandate content unexpectedly changed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.project_mandate WHERE id = '80000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'guest can read archived mandate';
  END IF;
  IF EXISTS (SELECT 1 FROM app.project_mandate_signature WHERE mandate_id = '80000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'guest can read signatures for archived mandate';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stored_document WHERE id = '40000000-0000-4000-8000-000000000006') THEN
    RAISE EXCEPTION 'guest can read archived mandate PDF';
  END IF;
  BEGIN
    INSERT INTO app.project_mandate_signature
      (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
    VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000002', 'mandataire', '10000000-0000-4000-8000-000000000002',
      'guest@example.test', 'Guest', 'I confirm I read and accept this mandate.', repeat('a', 64));
    RAISE EXCEPTION 'guest unexpectedly signed an archived mandate';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000001';
EXECUTE update_mandate_archive('80000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', false, '10000000-0000-4000-8000-000000000001');
EXECUTE update_mandate_archive('80000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', false, '10000000-0000-4000-8000-000000000001');
INSERT INTO app.project_mandate_signature
  (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name, consent_text, content_sha256)
VALUES ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001',
  '80000000-0000-4000-8000-000000000002', 'mandant', '10000000-0000-4000-8000-000000000001',
  'owner@example.test', 'Owner', 'I confirm I read and accept this mandate.', repeat('a', 64));
INSERT INTO app.audit_event (workspace_id, actor_user_id, action, entity_type, entity_id)
VALUES ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
  'project_mandate_signed', 'project_mandate', '80000000-0000-4000-8000-000000000002');
DO $$ BEGIN
  IF (SELECT count(*) FROM app.project_mandate_signature WHERE mandate_id = '80000000-0000-4000-8000-000000000002') <> 2 THEN
    RAISE EXCEPTION 'both mandate parties should be able to sign';
  END IF;
END $$;
EXECUTE update_mandate_archive('80000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', true, '10000000-0000-4000-8000-000000000001');
EXECUTE update_mandate_archive('80000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000001', false, '10000000-0000-4000-8000-000000000001');
RESET ROLE;

SET ROLE app_runtime;
SET app.actor_user_id = '10000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  IF (SELECT count(*) FROM app.construction_project) <> 1 THEN
    RAISE EXCEPTION 'workspace owner should see its project';
  END IF;
  IF (SELECT count(*) FROM app.project_movement) <> 1 THEN
    RAISE EXCEPTION 'workspace owner should see its project movements';
  END IF;
  IF (SELECT count(*) FROM app.financial_entry) <> 1 THEN
    RAISE EXCEPTION 'workspace owner should see its fiscal ledger';
  END IF;
  -- An invoice is not receipted until a person says so, and only the owner can say it.
  IF EXISTS (SELECT 1 FROM app.supplier_invoice WHERE receipted) THEN
    RAISE EXCEPTION 'an invoice is receipted by default';
  END IF;
  UPDATE app.supplier_invoice SET receipted = true WHERE id = '70000000-0000-4000-8000-000000000001';
  IF NOT (SELECT receipted FROM app.supplier_invoice WHERE id = '70000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'the owner could not mark an invoice as receipted';
  END IF;
  PERFORM set_config('app.actor_user_id', '10000000-0000-4000-8000-000000000002', true);
  UPDATE app.supplier_invoice SET receipted = false;
  PERFORM set_config('app.actor_user_id', '10000000-0000-4000-8000-000000000001', true);
  IF NOT (SELECT receipted FROM app.supplier_invoice WHERE id = '70000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'a guest changed whether an invoice is receipted';
  END IF;
  UPDATE app.supplier_invoice SET receipted = false WHERE id = '70000000-0000-4000-8000-000000000001';
END $$;
RESET ROLE;

-- Reuse an invoice and a standalone proof without duplicating any ledger row.
BEGIN;
UPDATE app.supplier_invoice SET building_id = '30000000-0000-4000-8000-000000000001';
INSERT INTO app.entry_document (workspace_id, entry_id, document_id)
SELECT workspace_id, id, '40000000-0000-4000-8000-000000000001' FROM app.financial_entry;
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality)
VALUES ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', 'Unrelated', 'Test', '00000', 'Test');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('50000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000003', 'Other building'),
  ('50000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'Other project');
SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  ws uuid := '20000000-0000-4000-8000-000000000001';
  project uuid := '50000000-0000-4000-8000-000000000001';
  doc uuid := '40000000-0000-4000-8000-000000000003';
  invoice uuid := '70000000-0000-4000-8000-000000000001';
BEGIN
  PERFORM set_config('app.actor_user_id','10000000-0000-4000-8000-000000000002',true);
  BEGIN
    PERFORM app_private.link_accounting_document(ws,doc,project,invoice,NULL);
    RAISE EXCEPTION 'guest shared an invoice';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('app.actor_user_id','10000000-0000-4000-8000-000000000001',true);
  BEGIN
    PERFORM app_private.link_accounting_document(ws,doc,'50000000-0000-4000-8000-000000000002',invoice,NULL);
    RAISE EXCEPTION 'wrong building accepted';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  IF app_private.link_accounting_document(ws,doc,project,invoice,NULL) <> 1 THEN
    RAISE EXCEPTION 'payment missing';
  END IF;
  IF app_private.link_accounting_document(ws,doc,project,invoice,NULL) <> 0 THEN
    RAISE EXCEPTION 'payment duplicated';
  END IF;
  BEGIN
    PERFORM app_private.link_accounting_document(ws,doc,'50000000-0000-4000-8000-000000000003',invoice,NULL);
    RAISE EXCEPTION 'second project accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  PERFORM app_private.link_accounting_document(ws,'40000000-0000-4000-8000-000000000001',project,NULL,'fixture-tax-record');
  IF (SELECT count(*) FROM app.project_document) <> 3
     OR (SELECT count(*) FROM app.project_document WHERE accounting_attachment) <> 1
     OR (SELECT count(*) FROM app.financial_entry) <> 1 OR (SELECT count(*) FROM app.invoice_payment) <> 1
     OR (SELECT count(*) FROM app.project_movement) <> 2
     OR (SELECT sum(amount_cents) FROM app.project_movement) <> 5000 THEN
    RAISE EXCEPTION 'unexpected accounting or project totals';
  END IF;
END $$;
ROLLBACK;

-- A second project in the same workspace is not shared with the guest.
BEGIN;
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('50000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'Private project');
INSERT INTO app.stored_document (id, workspace_id, object_key, original_filename, media_type, byte_size, sha256, uploaded_by) VALUES
  ('40000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000001', 'test/private.pdf', 'private.pdf', 'application/pdf', 10, repeat('d', 64), '10000000-0000-4000-8000-000000000001');
INSERT INTO app.supplier_invoice (id, workspace_id, supplier_name, invoice_total_cents, invoice_document_id) VALUES
  ('70000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000001', 'Private supplier', 2000, '40000000-0000-4000-8000-000000000005'),
  ('70000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', 'Other supplier', 3000, '40000000-0000-4000-8000-000000000002');
INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by) VALUES
  ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001');
INSERT INTO app.invoice_extraction_run (workspace_id, invoice_id, engine, engine_version, source_document_sha256, status, recognized_text, finished_at, created_by)
SELECT i.workspace_id, i.id, 'fixture', '1', d.sha256, 'completed', 'Peinture ' || d.original_filename, now(), d.uploaded_by
FROM app.supplier_invoice i JOIN app.stored_document d ON d.id = i.invoice_document_id;
INSERT INTO app.invoice_line_item (workspace_id, invoice_id, extraction_run_id, line_number, description)
SELECT workspace_id, invoice_id, id, 1, recognized_text FROM app.invoice_extraction_run;

SET LOCAL ROLE app_runtime;
SET LOCAL app.actor_user_id = '10000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF (SELECT array_agg(recognized_text) FROM app.invoice_extraction_run) IS DISTINCT FROM ARRAY['Peinture invoice.pdf']
     OR (SELECT array_agg(description) FROM app.invoice_line_item) IS DISTINCT FROM ARRAY['Peinture invoice.pdf'] THEN
    RAISE EXCEPTION 'guest should see OCR and lines only for the assigned project';
  END IF;
  UPDATE app.invoice_line_item SET description = 'Guest edit';
  IF FOUND THEN RAISE EXCEPTION 'guest unexpectedly edited invoice lines'; END IF;
  UPDATE app.invoice_extraction_run SET recognized_text = 'Guest edit';
  IF FOUND THEN RAISE EXCEPTION 'guest unexpectedly edited OCR'; END IF;
END $$;

SET LOCAL app.actor_user_id = '10000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF (SELECT array_agg(recognized_text ORDER BY recognized_text) FROM app.invoice_extraction_run)
       IS DISTINCT FROM ARRAY['Peinture invoice.pdf', 'Peinture private.pdf', 'Peinture unpaid-invoice.pdf']
     OR (SELECT array_agg(description ORDER BY description) FROM app.invoice_line_item)
       IS DISTINCT FROM ARRAY['Peinture invoice.pdf', 'Peinture private.pdf', 'Peinture unpaid-invoice.pdf'] THEN
    RAISE EXCEPTION 'owner should see both projects but no OCR from the other workspace';
  END IF;
  DELETE FROM app.project_membership WHERE user_id = '10000000-0000-4000-8000-000000000002';
  IF NOT FOUND THEN RAISE EXCEPTION 'guest membership was not revoked'; END IF;
END $$;

SET LOCAL app.actor_user_id = '10000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT FROM app.invoice_extraction_run) OR EXISTS (SELECT FROM app.invoice_line_item)
     OR EXISTS (SELECT FROM app.stored_document) OR EXISTS (SELECT FROM app.supplier_invoice) THEN
    RAISE EXCEPTION 'removed guest retained access to invoices, evidence or OCR';
  END IF;
END $$;
ROLLBACK;
