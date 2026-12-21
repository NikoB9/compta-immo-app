BEGIN;

-- A receipted invoice ("acquittée") carries the supplier's statement that it was paid, so it is a proof of payment.
-- app_runtime already holds UPDATE on the whole table since 0017.
ALTER TABLE app.supplier_invoice
  ADD COLUMN receipted boolean NOT NULL DEFAULT false;

COMMIT;
