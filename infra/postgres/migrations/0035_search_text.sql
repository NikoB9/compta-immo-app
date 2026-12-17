BEGIN;

-- `foldText` of the domain package, in PostgreSQL: no accents, no case, words separated by one space.
-- A space comes first, so « % mot% » finds the start of any word.
CREATE FUNCTION app_private.fold_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN ' ' || regexp_replace(lower(replace(replace(replace(replace(
  regexp_replace(normalize(value, NFKD), '[\u0300-\u036f]', '', 'g'),
  'Œ', 'oe'), 'œ', 'oe'), 'Æ', 'ae'), 'æ', 'ae')), '[^a-z0-9]+', ' ', 'g');
REVOKE ALL ON FUNCTION app_private.fold_text(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.fold_text(text) TO app_runtime;

-- Folding the text of every invoice at each search takes seconds. PostgreSQL keeps this column up to date,
-- including for the texts read before this migration.
ALTER TABLE app.invoice_extraction_run
  ADD COLUMN folded_text text GENERATED ALWAYS AS (app_private.fold_text(recognized_text)) STORED;

COMMIT;
