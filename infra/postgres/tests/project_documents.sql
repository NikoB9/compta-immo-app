\set ON_ERROR_STOP on
BEGIN;

-- Run after rls_smoke.sql, which grants the app_runtime role. Fixtures roll back when the script ends.
INSERT INTO app.user_account (id, email, display_name) VALUES
  ('b1000000-0000-4000-8000-000000000001', 'owner@documents.example.test', 'Owner'),
  ('b1000000-0000-4000-8000-000000000002', 'guest@documents.example.test', 'Guest');
INSERT INTO app.workspace (id, name) VALUES ('b2000000-0000-4000-8000-000000000001', 'Documents');
INSERT INTO app.workspace_membership (workspace_id, user_id, role) VALUES
  ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'owner');
INSERT INTO app.building_address (id, workspace_id, label, address_line1, postal_code, locality) VALUES
  ('b3000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001', 'B', '1 Test Street', '00000', 'Test');
INSERT INTO app.construction_project (id, workspace_id, building_id, name) VALUES
  ('b4000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001', 'b3000000-0000-4000-8000-000000000001', 'P');
INSERT INTO app.project_membership (project_id, user_id) VALUES
  ('b4000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002');
INSERT INTO app.stored_document (id, workspace_id, object_key, original_filename, media_type, byte_size, sha256, uploaded_by)
SELECT ('b5000000-0000-4000-8000-00000000000' || n)::uuid, 'b2000000-0000-4000-8000-000000000001', 'test/doc-' || n, name, 'application/pdf', 10, repeat('a', 64),
  'b1000000-0000-4000-8000-000000000001'
FROM (VALUES (1, 'quote.pdf'), (2, 'invoice.pdf'), (3, 'proof.pdf'), (4, 'plan.pdf'), (5, 'extra.pdf')) AS t(n, name);
INSERT INTO app.supplier_invoice (id, workspace_id, supplier_name, invoice_total_cents, invoice_document_id) VALUES
  ('b6000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001', 'Supplier', 5000, 'b5000000-0000-4000-8000-000000000002');
INSERT INTO app.project_movement (workspace_id, project_id, movement_type, occurred_on, amount_cents, evidence_document_id, created_by) VALUES
  ('b2000000-0000-4000-8000-000000000001', 'b4000000-0000-4000-8000-000000000001', 'advance', DATE '2026-01-01', 100,
   'b5000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000001');
INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
SELECT 'b2000000-0000-4000-8000-000000000001', 'b4000000-0000-4000-8000-000000000001', ('b5000000-0000-4000-8000-00000000000' || n)::uuid,
  'b1000000-0000-4000-8000-000000000001'
FROM generate_series(1, 4) AS n;

-- The query of the project page: the documents that are no invoice, proof or mandate.
CREATE FUNCTION pg_temp.listed_documents() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(d.original_filename, ',' ORDER BY d.original_filename)
  FROM app.project_document pd JOIN app.stored_document d ON d.workspace_id = pd.workspace_id AND d.id = pd.document_id
  WHERE pd.project_id = 'b4000000-0000-4000-8000-000000000001'
    AND NOT pd.accounting_attachment AND NOT app_private.project_document_in_use(pd.workspace_id, pd.document_id)
$$;

SET LOCAL ROLE app_runtime;
DO $$
DECLARE
  changed integer;
BEGIN
  -- The guest sees the same documents as the owner, but cannot add or remove one.
  PERFORM set_config('app.actor_user_id', 'b1000000-0000-4000-8000-000000000002', true);
  IF pg_temp.listed_documents() IS DISTINCT FROM 'plan.pdf,quote.pdf' THEN RAISE EXCEPTION 'guest lists %', pg_temp.listed_documents(); END IF;
  DELETE FROM app.project_document; GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 0 THEN RAISE EXCEPTION 'guest removed % documents', changed; END IF;
  BEGIN
    INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by) VALUES
      ('b2000000-0000-4000-8000-000000000001', 'b4000000-0000-4000-8000-000000000001', 'b5000000-0000-4000-8000-000000000005', 'b1000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'guest added a document';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  PERFORM set_config('app.actor_user_id', 'b1000000-0000-4000-8000-000000000001', true);
  IF pg_temp.listed_documents() IS DISTINCT FROM 'plan.pdf,quote.pdf' THEN RAISE EXCEPTION 'owner lists %', pg_temp.listed_documents(); END IF;
  -- Once off the project, the guest no longer reads the file.
  DELETE FROM app.project_document WHERE document_id = 'b5000000-0000-4000-8000-000000000004';
  PERFORM set_config('app.actor_user_id', 'b1000000-0000-4000-8000-000000000002', true);
  IF EXISTS (SELECT 1 FROM app.stored_document WHERE id = 'b5000000-0000-4000-8000-000000000004') THEN
    RAISE EXCEPTION 'guest still reads a document taken off the project';
  END IF;
END $$;

ROLLBACK;
