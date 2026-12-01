BEGIN;

ALTER TABLE app.project_movement
  ADD COLUMN received_by text,
  ADD COLUMN financial_entry_id uuid;

UPDATE app.project_movement
SET received_by = 'mandatary'
WHERE movement_type = 'supplier_refund';

ALTER TABLE app.project_movement
  ADD CONSTRAINT project_movement_refund_recipient_check
    CHECK (
      (movement_type = 'supplier_refund' AND received_by IN ('owner', 'mandatary', 'other'))
      OR (movement_type <> 'supplier_refund' AND received_by IS NULL)
    ),
  ADD CONSTRAINT project_movement_financial_entry_unique UNIQUE (financial_entry_id),
  ADD CONSTRAINT project_movement_financial_entry_fk
    FOREIGN KEY (workspace_id, financial_entry_id)
    REFERENCES app.financial_entry(workspace_id, id) ON DELETE RESTRICT;

GRANT SELECT, INSERT, UPDATE ON app.project_movement TO app_runtime;

COMMIT;
