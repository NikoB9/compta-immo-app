BEGIN;

ALTER TABLE app.supplier_invoice
  ADD COLUMN created_by uuid REFERENCES app.user_account(id) ON DELETE RESTRICT,
  ADD COLUMN idempotency_key uuid,
  ADD COLUMN idempotency_request_hash char(64),
  ADD CONSTRAINT supplier_invoice_idempotency_pair_check
    CHECK ((idempotency_key IS NULL) = (idempotency_request_hash IS NULL)),
  ADD CONSTRAINT supplier_invoice_idempotency_hash_check
    CHECK (idempotency_request_hash IS NULL OR idempotency_request_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX supplier_invoice_idempotency_key_unique
  ON app.supplier_invoice(workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;
