BEGIN;

-- Cancelling a payment removes its movement, ledger entry and links together.
-- Row policies already limit these writes to workspace owners.
GRANT DELETE ON app.invoice_payment, app.entry_document, app.project_document TO app_runtime;

-- Renaming, closing and reopening a project.
GRANT UPDATE (name, status) ON app.construction_project TO app_runtime;

COMMIT;
