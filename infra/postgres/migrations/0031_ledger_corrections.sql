BEGIN;

-- Cancelling a payment removes its movement, ledger entry and links together.
-- Row policies already limit these writes to workspace owners.
GRANT DELETE ON app.invoice_payment, app.entry_document, app.project_document TO app_runtime;

-- Renaming, closing and reopening a project.
GRANT UPDATE (name, status) ON app.construction_project TO app_runtime;

-- A linked invoice brings the proofs of its payments, not only their amounts.
CREATE OR REPLACE FUNCTION app_private.link_accounting_document(
  ws uuid, doc uuid, target uuid, invoice uuid, entry_ref text
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  actor uuid := app_private.actor_user_id();
  building uuid;
  copied integer := 0;
BEGIN
  IF actor IS NULL OR app_private.owns_workspace(ws) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workspace unavailable' USING ERRCODE = '42501';
  END IF;
  IF num_nonnulls(invoice, entry_ref) <> 1 THEN
    RAISE EXCEPTION 'Expected one source' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(doc::text, 0));
  SELECT building_id INTO building FROM app.construction_project
    WHERE workspace_id = ws AND id = target AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Project unavailable' USING ERRCODE = 'P0002'; END IF;

  IF invoice IS NOT NULL THEN
    -- Same lock as the payment endpoint, so a concurrent payment is included exactly once.
    PERFORM 1 FROM app.supplier_invoice WHERE workspace_id = ws AND id = invoice
      AND invoice_document_id = doc AND building_id = building FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invoice unavailable' USING ERRCODE = 'P0002'; END IF;
    IF EXISTS (SELECT FROM app.project_movement WHERE workspace_id = ws AND invoice_id = invoice AND project_id <> target) THEN
      RAISE EXCEPTION 'Conflicting movement' USING ERRCODE = '23505';
    END IF;
  ELSE
    PERFORM 1 FROM app.entry_document ed JOIN app.financial_entry e
      ON e.workspace_id = ed.workspace_id AND e.id = ed.entry_id
      WHERE ed.workspace_id = ws AND ed.document_id = doc AND e.external_reference = entry_ref
        AND e.archived_at IS NULL AND e.building_id = building FOR UPDATE OF e;
    IF NOT FOUND THEN RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE = 'P0002'; END IF;
  END IF;
  IF EXISTS (SELECT FROM app.supplier_invoice WHERE workspace_id = ws AND invoice_document_id = doc AND id IS DISTINCT FROM invoice)
     OR EXISTS (SELECT FROM app.project_document WHERE workspace_id = ws AND document_id = doc AND project_id <> target) THEN
    RAISE EXCEPTION 'Conflicting link' USING ERRCODE = '23505';
  END IF;
  INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by, accounting_attachment)
    VALUES (ws, target, doc, actor, invoice IS NULL) ON CONFLICT (project_id, document_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 0; END IF;

  IF invoice IS NOT NULL THEN
    INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
    SELECT DISTINCT ws, target, p.proof_document_id, actor
    FROM app.invoice_payment p WHERE p.workspace_id = ws AND p.invoice_id = invoice AND p.proof_document_id IS NOT NULL
    ON CONFLICT (project_id, document_id) DO NOTHING;
    INSERT INTO app.project_movement (workspace_id, project_id, movement_type, occurred_on,
      amount_cents, invoice_id, invoice_payment_id, evidence_document_id, created_by, note)
    SELECT ws, target, 'supplier_payment', p.paid_on, p.amount_cents, invoice, p.id, p.proof_document_id, actor,
      'Paiement repris depuis la comptabilité'
    FROM app.invoice_payment p WHERE p.workspace_id = ws AND p.invoice_id = invoice
    ON CONFLICT (invoice_payment_id) DO NOTHING;
    GET DIAGNOSTICS copied = ROW_COUNT;
  END IF;
  INSERT INTO app.audit_event (workspace_id, actor_user_id, action, entity_type, entity_id, details)
    VALUES (ws, actor, 'accounting_document_linked', 'stored_document', doc,
      jsonb_build_object('projectId', target, 'invoiceId', invoice, 'payments', copied));
  RETURN copied;
END $$;

COMMIT;
