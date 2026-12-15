BEGIN;

CREATE FUNCTION app_private.guard_project_mandate_signature_insert() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, app_private, pg_catalog
AS $$
DECLARE
  mandate app.project_mandate%ROWTYPE;
BEGIN
  SELECT * INTO mandate
  FROM app.project_mandate
  WHERE id = NEW.mandate_id
  FOR UPDATE;

  IF NOT FOUND
     OR mandate.workspace_id <> NEW.workspace_id
     OR mandate.project_id <> NEW.project_id
     OR mandate.lifecycle_status <> 'ready_to_sign'
     OR mandate.archived_at IS NOT NULL
     OR mandate.content_sha256 IS DISTINCT FROM NEW.content_sha256
     OR lower(mandate.mandate_data #>> ARRAY['parties', NEW.party_role, 'email'])
          IS DISTINCT FROM lower(trim(NEW.signer_email)) THEN
    RAISE EXCEPTION 'Mandate changed or is not ready to sign' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_project_mandate_signature_insert() FROM PUBLIC;

CREATE TRIGGER project_mandate_signature_insert_guard
BEFORE INSERT ON app.project_mandate_signature
FOR EACH ROW EXECUTE FUNCTION app_private.guard_project_mandate_signature_insert();

COMMIT;
