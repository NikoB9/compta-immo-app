BEGIN;

ALTER TABLE app.invoice_payment
  ADD COLUMN idempotency_key uuid,
  ADD COLUMN idempotency_request_hash char(64),
  ADD CONSTRAINT invoice_payment_idempotency_pair_check
    CHECK ((idempotency_key IS NULL) = (idempotency_request_hash IS NULL)),
  ADD CONSTRAINT invoice_payment_idempotency_hash_check
    CHECK (idempotency_request_hash IS NULL OR idempotency_request_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX invoice_payment_idempotency_key_unique
  ON app.invoice_payment(workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE app.project_movement
  ADD COLUMN idempotency_key uuid,
  ADD COLUMN idempotency_request_hash char(64),
  ADD CONSTRAINT project_movement_idempotency_pair_check
    CHECK ((idempotency_key IS NULL) = (idempotency_request_hash IS NULL)),
  ADD CONSTRAINT project_movement_idempotency_hash_check
    CHECK (idempotency_request_hash IS NULL OR idempotency_request_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX project_movement_idempotency_key_unique
  ON app.project_movement(workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;
