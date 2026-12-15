ALTER TABLE app.supplier_invoice
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by uuid REFERENCES app.user_account(id) ON DELETE RESTRICT;

ALTER TABLE app.supplier_invoice
  ADD CONSTRAINT supplier_invoice_deleted_pair_check
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));

CREATE INDEX supplier_invoice_active_workspace_building
  ON app.supplier_invoice(workspace_id, building_id, invoice_date)
  WHERE deleted_at IS NULL;
