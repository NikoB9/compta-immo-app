BEGIN;

GRANT SELECT, INSERT ON app.category TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON app.tax_profile TO app_runtime;

COMMIT;
