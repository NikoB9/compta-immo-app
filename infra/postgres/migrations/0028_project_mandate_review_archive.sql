BEGIN;

ALTER TABLE app.project_mandate
  ADD COLUMN amount_limit_cents bigint,
  ADD COLUMN amount_limit_source text,
  ADD COLUMN amount_limit_review_status text,
  ADD COLUMN amount_limit_evidence text,
  ADD COLUMN amount_limit_reviewed_at timestamptz,
  ADD COLUMN amount_limit_reviewed_by uuid REFERENCES app.user_account(id) ON DELETE RESTRICT,
  ADD COLUMN lifecycle_status text NOT NULL DEFAULT 'draft',
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES app.user_account(id) ON DELETE RESTRICT,
  ADD CONSTRAINT project_mandate_amount_review_check CHECK (
    (amount_limit_cents IS NULL OR amount_limit_cents > 0)
    AND (amount_limit_source IS NULL OR amount_limit_source IN ('manual', 'local_ocr'))
    AND (amount_limit_review_status IS NULL OR amount_limit_review_status IN ('needs_review', 'confirmed'))
    AND (amount_limit_evidence IS NULL OR length(amount_limit_evidence) <= 1000)
    AND ((amount_limit_reviewed_at IS NULL) = (amount_limit_reviewed_by IS NULL))
  ),
  ADD CONSTRAINT project_mandate_lifecycle_status_check CHECK (lifecycle_status IN ('draft', 'ready_to_sign')),
  ADD CONSTRAINT project_mandate_archive_actor_pair_check
    CHECK ((archived_at IS NULL) = (archived_by IS NULL));

CREATE INDEX project_mandate_active_project_date
  ON app.project_mandate(workspace_id, project_id, created_at DESC)
  WHERE archived_at IS NULL;

DROP POLICY project_mandate_member_read ON app.project_mandate;
CREATE POLICY project_mandate_member_read ON app.project_mandate FOR SELECT USING (
  app_private.owns_workspace(workspace_id) OR (archived_at IS NULL AND app_private.is_project_member(project_id))
);
DROP POLICY project_mandate_signature_member_read ON app.project_mandate_signature;
CREATE POLICY project_mandate_signature_member_read ON app.project_mandate_signature FOR SELECT USING (
  app_private.owns_workspace(workspace_id) OR EXISTS (
    SELECT 1 FROM app.project_mandate m
    WHERE m.workspace_id = project_mandate_signature.workspace_id
      AND m.id = project_mandate_signature.mandate_id
      AND m.archived_at IS NULL AND app_private.is_project_member(m.project_id)
  )
);

CREATE OR REPLACE FUNCTION app_private.can_read_document(target_document_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = app, app_private, pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM project_document d
    WHERE d.document_id = target_document_id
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

CREATE OR REPLACE FUNCTION app_private.guard_project_mandate_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, app_private, pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM project_mandate_signature s WHERE s.mandate_id = OLD.id)
     AND (NEW.workspace_id, NEW.project_id, NEW.title, NEW.mandate_data, NEW.content_sha256,
          NEW.created_by, NEW.source_document_id, NEW.amount_limit_cents, NEW.amount_limit_source,
          NEW.amount_limit_review_status, NEW.amount_limit_evidence, NEW.amount_limit_reviewed_at,
          NEW.amount_limit_reviewed_by)
       IS DISTINCT FROM
         (OLD.workspace_id, OLD.project_id, OLD.title, OLD.mandate_data, OLD.content_sha256,
          OLD.created_by, OLD.source_document_id, OLD.amount_limit_cents, OLD.amount_limit_source,
          OLD.amount_limit_review_status, OLD.amount_limit_evidence, OLD.amount_limit_reviewed_at,
          OLD.amount_limit_reviewed_by) THEN
    RAISE EXCEPTION 'A signed mandate content cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM project_mandate_signature s WHERE s.mandate_id = OLD.id)
     AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status
     AND NOT (OLD.lifecycle_status = 'draft' AND NEW.lifecycle_status = 'ready_to_sign') THEN
    RAISE EXCEPTION 'A signed mandate lifecycle cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.workspace_id <> OLD.workspace_id OR NEW.project_id <> OLD.project_id
     OR (NEW.content_sha256 = OLD.content_sha256 AND NEW.mandate_data IS DISTINCT FROM OLD.mandate_data) THEN
    RAISE EXCEPTION 'Mandate content digest must be updated with its content' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

UPDATE app.project_mandate SET lifecycle_status = 'ready_to_sign' WHERE mandate_data IS NOT NULL;

DROP POLICY project_mandate_signature_party_insert ON app.project_mandate_signature;
CREATE POLICY project_mandate_signature_party_insert ON app.project_mandate_signature FOR INSERT WITH CHECK (
  signer_user_id = app_private.actor_user_id()
  AND (app_private.owns_workspace(workspace_id) OR app_private.is_project_member(project_id))
  AND EXISTS (
    SELECT 1 FROM app.project_mandate m
    WHERE m.id = mandate_id AND m.project_id = project_mandate_signature.project_id
      AND m.workspace_id = project_mandate_signature.workspace_id
      AND m.content_sha256 = project_mandate_signature.content_sha256
      AND m.lifecycle_status = 'ready_to_sign' AND m.archived_at IS NULL
      AND lower(m.mandate_data #>> ARRAY['parties', party_role, 'email']) = lower(trim(signer_email))
  )
);

CREATE POLICY audit_event_project_mandate_sign_insert ON app.audit_event FOR INSERT WITH CHECK (
  action = 'project_mandate_signed'
  AND entity_type = 'project_mandate'
  AND actor_user_id = app_private.actor_user_id()
  AND EXISTS (
    SELECT 1 FROM app.project_mandate_signature s
    WHERE s.workspace_id = audit_event.workspace_id
      AND s.mandate_id = audit_event.entity_id
      AND s.signer_user_id = audit_event.actor_user_id
  )
);

COMMIT;
