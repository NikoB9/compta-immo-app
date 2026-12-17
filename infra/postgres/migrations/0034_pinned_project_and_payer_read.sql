BEGIN;

-- The project a person wants to open first. One per account, on every device.
CREATE TABLE app.user_pinned_project (
  user_id uuid PRIMARY KEY REFERENCES app.user_account(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES app.construction_project(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.user_pinned_project ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_pinned_project_self_all ON app.user_pinned_project
  USING (user_id = app_private.actor_user_id())
  WITH CHECK (
    user_id = app_private.actor_user_id()
    AND EXISTS (SELECT 1 FROM app.construction_project p WHERE p.id = project_id)
  );
GRANT SELECT, INSERT, UPDATE, DELETE ON app.user_pinned_project TO app_runtime;

-- Project members could read a supplier payment but not who made it.
-- Every payment then looked like one made by the mandatary, and their balance was wrong.
CREATE POLICY payment_project_member_read ON app.invoice_payment FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM app.project_movement m
    WHERE m.workspace_id = invoice_payment.workspace_id AND m.invoice_payment_id = invoice_payment.id
      AND app_private.is_project_member(m.project_id)
  )
);

COMMIT;
