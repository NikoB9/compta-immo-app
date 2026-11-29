BEGIN;

ALTER TABLE app.building_address
  ADD COLUMN active boolean NOT NULL DEFAULT true;

GRANT SELECT, UPDATE ON app.building_address, app.unit TO app_runtime;

COMMIT;
