BEGIN;

ALTER TABLE app.project_mandate ALTER COLUMN mandate_data DROP NOT NULL;
ALTER TABLE app.project_mandate ALTER COLUMN content_sha256 DROP NOT NULL;
ALTER TABLE app.project_mandate ADD COLUMN source_document_id uuid;
ALTER TABLE app.project_mandate ADD CONSTRAINT project_mandate_source_document_fk
  FOREIGN KEY (workspace_id, source_document_id) REFERENCES app.stored_document(workspace_id, id) ON DELETE RESTRICT;
ALTER TABLE app.project_mandate ADD CONSTRAINT project_mandate_source_shape CHECK (
  ((source_document_id IS NOT NULL AND mandate_data IS NULL AND content_sha256 IS NULL)
  OR (source_document_id IS NULL AND mandate_data IS NOT NULL AND content_sha256 ~ '^[0-9a-f]{64}$')) IS TRUE
);
CREATE UNIQUE INDEX project_mandate_source_document_unique ON app.project_mandate(source_document_id) WHERE source_document_id IS NOT NULL;

COMMIT;
