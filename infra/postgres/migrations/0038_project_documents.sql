BEGIN;

-- Invoices, payment proofs, mandates and drafts are project files too. Only the files added through the
-- Documents section (quotes, plans, photos) are shared as documents of the project. Removing one keeps it for
-- the owner, who can put it back; guests no longer see it.
ALTER TABLE app.project_document
  ADD COLUMN shared_as_document boolean NOT NULL DEFAULT false,
  ADD COLUMN removed_at timestamptz,
  ADD CONSTRAINT project_document_removed_shared CHECK (removed_at IS NULL OR shared_as_document);

CREATE POLICY project_document_removed_owner_read ON app.project_document AS RESTRICTIVE FOR SELECT
  USING (removed_at IS NULL OR app_private.owns_workspace(workspace_id));
CREATE POLICY project_document_owner_update ON app.project_document FOR UPDATE
  USING (app_private.owns_workspace(workspace_id)) WITH CHECK (app_private.owns_workspace(workspace_id));
GRANT UPDATE (removed_at) ON app.project_document TO app_runtime;

-- 0028, with removed documents no longer readable by guests.
CREATE OR REPLACE FUNCTION app_private.can_read_document(target_document_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = app, app_private, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM project_document d
    WHERE d.document_id = target_document_id AND d.removed_at IS NULL
      AND app_private.is_project_member(d.project_id)
      AND NOT EXISTS (SELECT 1 FROM project_mandate m WHERE m.source_document_id = target_document_id AND m.archived_at IS NOT NULL)
  )
  OR EXISTS (
    SELECT 1 FROM project_movement m
    WHERE m.evidence_document_id = target_document_id AND app_private.is_project_member(m.project_id)
  )
  OR EXISTS (
    SELECT 1 FROM project_movement m
    JOIN supplier_invoice i ON i.workspace_id = m.workspace_id AND i.id = m.invoice_id
    WHERE i.invoice_document_id = target_document_id AND app_private.is_project_member(m.project_id)
  )
  OR EXISTS (
    SELECT 1 FROM project_mandate_signature s
    JOIN project_mandate m ON m.workspace_id = s.workspace_id AND m.id = s.mandate_id
    WHERE s.signature_image_document_id = target_document_id AND m.archived_at IS NULL
      AND app_private.is_project_member(m.project_id)
  )
$$;

COMMIT;
