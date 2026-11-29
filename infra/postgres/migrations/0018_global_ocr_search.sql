BEGIN;

CREATE INDEX invoice_extraction_text_search
  ON app.invoice_extraction_run USING gin (
    to_tsvector('french', coalesce(recognized_text, ''))
  )
  WHERE status IN ('completed', 'needs_review');

CREATE INDEX financial_entry_description_search
  ON app.financial_entry USING gin (to_tsvector('french', description));

COMMIT;
