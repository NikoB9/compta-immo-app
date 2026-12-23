BEGIN;

-- A project file that is an invoice, a payment proof or a mandate is shown with that record. The other files
-- are the project's own documents (quotes, plans, photos). The function bypasses row policies so that the owner
-- and the guests sort the same files the same way, even those whose record a guest cannot read.
CREATE FUNCTION app_private.project_document_in_use(target_workspace_id uuid, target_document_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM supplier_invoice WHERE workspace_id = target_workspace_id AND invoice_document_id = target_document_id)
    OR EXISTS (SELECT 1 FROM invoice_payment WHERE workspace_id = target_workspace_id AND proof_document_id = target_document_id)
    OR EXISTS (SELECT 1 FROM project_movement WHERE workspace_id = target_workspace_id AND evidence_document_id = target_document_id)
    OR EXISTS (SELECT 1 FROM project_mandate WHERE workspace_id = target_workspace_id AND source_document_id = target_document_id)
    OR EXISTS (SELECT 1 FROM project_mandate_signature WHERE workspace_id = target_workspace_id AND signature_image_document_id = target_document_id)
$$;

REVOKE ALL ON FUNCTION app_private.project_document_in_use(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.project_document_in_use(uuid, uuid) TO app_runtime;

COMMIT;
