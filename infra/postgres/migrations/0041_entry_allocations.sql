BEGIN;

-- One entry, one payment, one review: a receipt for 65,02 € stays one entry of 65,02 €. When it mixes rubrics, its
-- parts say how much goes to each category, and the category totals and exports read the parts instead of the entry.
-- The payment, its idempotency key, its overpayment guard, its project movement and its documents do not change.
CREATE TABLE app.financial_entry_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('income', 'expense')),
  category_id uuid NOT NULL,
  category_code_snapshot text NOT NULL CHECK (length(trim(category_code_snapshot)) > 0),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  created_by uuid NOT NULL REFERENCES app.user_account(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_id, position),
  UNIQUE (entry_id, category_id),
  -- Cancelling a payment deletes its generated entry, and its parts with it.
  FOREIGN KEY (workspace_id, entry_id) REFERENCES app.financial_entry(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, category_id, entry_type) REFERENCES app.category(workspace_id, id, entry_type) ON DELETE RESTRICT
);
CREATE INDEX financial_entry_allocation_entry ON app.financial_entry_allocation(workspace_id, entry_id, position);

-- Checked when the transaction ends, so the parts can be replaced in any order: none, or at least two parts of the
-- same type as the entry that add up to its whole amount. An entry with internal-only costs is not split.
CREATE FUNCTION app_private.check_entry_allocations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
DECLARE
  target uuid;
  entry record;
  parts bigint;
  total numeric;
  mismatched boolean;
BEGIN
  IF TG_TABLE_NAME = 'financial_entry' THEN target := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN target := OLD.entry_id;
  ELSE target := NEW.entry_id;
  END IF;
  SELECT e.amount_cents, e.internal_only_cents, e.entry_type INTO entry FROM financial_entry e WHERE e.id = target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*), COALESCE(sum(a.amount_cents), 0), COALESCE(bool_or(a.entry_type <> entry.entry_type), false)
    INTO parts, total, mismatched
  FROM financial_entry_allocation a WHERE a.entry_id = target;
  IF parts = 0 THEN RETURN NULL; END IF;
  IF parts < 2 OR total <> entry.amount_cents OR mismatched OR entry.internal_only_cents <> 0 THEN
    RAISE EXCEPTION 'Entry allocations must split the whole amount of the entry' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER financial_entry_allocation_total
AFTER INSERT OR UPDATE OR DELETE ON app.financial_entry_allocation
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION app_private.check_entry_allocations();

CREATE CONSTRAINT TRIGGER financial_entry_allocated_amount
AFTER UPDATE OF amount_cents, internal_only_cents, entry_type ON app.financial_entry
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION app_private.check_entry_allocations();

ALTER TABLE app.financial_entry_allocation ENABLE ROW LEVEL SECURITY;
CREATE POLICY financial_entry_allocation_owner_all ON app.financial_entry_allocation
  USING (app_private.owns_workspace(workspace_id)) WITH CHECK (app_private.owns_workspace(workspace_id));

-- Changing a split replaces its parts.
GRANT SELECT, INSERT, DELETE ON app.financial_entry_allocation TO app_runtime;
REVOKE ALL ON FUNCTION app_private.check_entry_allocations() FROM PUBLIC;

COMMIT;
