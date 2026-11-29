BEGIN;

ALTER TABLE app.supplier_invoice
  ADD COLUMN building_id uuid,
  ADD COLUMN unit_id uuid;

UPDATE app.supplier_invoice i
SET building_id = legacy_project.building_id
FROM (
  SELECT DISTINCT ON (d.workspace_id, d.document_id) d.workspace_id, d.document_id, p.building_id
  FROM app.project_document d
  JOIN app.construction_project p ON p.workspace_id = d.workspace_id AND p.id = d.project_id
  ORDER BY d.workspace_id, d.document_id, d.created_at, d.project_id
) legacy_project
WHERE legacy_project.workspace_id = i.workspace_id
  AND legacy_project.document_id = i.invoice_document_id
  AND i.building_id IS NULL;

UPDATE app.supplier_invoice i
SET building_id = COALESCE(i.building_id, e.building_id), unit_id = e.unit_id
FROM app.financial_entry e
WHERE e.workspace_id = i.workspace_id AND e.id = i.entry_id
  AND (i.building_id IS NULL OR i.building_id = e.building_id);

ALTER TABLE app.supplier_invoice
  ADD CONSTRAINT supplier_invoice_building_fk
    FOREIGN KEY (workspace_id, building_id) REFERENCES app.building_address(workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT supplier_invoice_unit_fk
    FOREIGN KEY (workspace_id, building_id, unit_id) REFERENCES app.unit(workspace_id, building_id, id) ON DELETE RESTRICT;

ALTER TABLE app.invoice_payment
  ADD COLUMN financial_entry_id uuid,
  ADD COLUMN created_by uuid REFERENCES app.user_account(id) ON DELETE RESTRICT,
  ADD CONSTRAINT invoice_payment_workspace_id_unique UNIQUE (workspace_id, id),
  ADD CONSTRAINT invoice_payment_financial_entry_unique UNIQUE (financial_entry_id),
  ADD CONSTRAINT invoice_payment_financial_entry_fk
    FOREIGN KEY (workspace_id, financial_entry_id) REFERENCES app.financial_entry(workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE app.project_movement
  ADD COLUMN invoice_payment_id uuid,
  ADD CONSTRAINT project_movement_invoice_payment_unique UNIQUE (invoice_payment_id),
  ADD CONSTRAINT project_movement_invoice_payment_fk
    FOREIGN KEY (workspace_id, invoice_payment_id) REFERENCES app.invoice_payment(workspace_id, id) ON DELETE RESTRICT;

CREATE INDEX supplier_invoice_location_year ON app.supplier_invoice(workspace_id, building_id, invoice_date);
CREATE INDEX supplier_invoice_document_lookup ON app.supplier_invoice(workspace_id, invoice_document_id);

CREATE OR REPLACE FUNCTION app_private.check_invoice_payment_total() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
DECLARE
  invoice_total bigint;
  other_payments numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT i.invoice_total_cents INTO invoice_total
  FROM supplier_invoice i
  WHERE i.workspace_id = NEW.workspace_id AND i.id = NEW.invoice_id
  FOR UPDATE;
  SELECT COALESCE(sum(p.amount_cents), 0) INTO other_payments
  FROM invoice_payment p
  WHERE p.workspace_id = NEW.workspace_id AND p.invoice_id = NEW.invoice_id
    AND p.id IS DISTINCT FROM NEW.id;
  SELECT other_payments + COALESCE(sum(m.amount_cents), 0) INTO other_payments
  FROM project_movement m
  WHERE m.workspace_id = NEW.workspace_id AND m.invoice_id = NEW.invoice_id
    AND m.movement_type = 'supplier_payment' AND m.invoice_payment_id IS NULL;
  IF other_payments + NEW.amount_cents > invoice_total THEN
    RAISE EXCEPTION 'Invoice payment allocations exceed invoice total' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

GRANT SELECT, INSERT, UPDATE ON app.supplier_invoice TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON app.invoice_payment TO app_runtime;
GRANT SELECT, INSERT ON app.project_movement TO app_runtime;

COMMIT;
