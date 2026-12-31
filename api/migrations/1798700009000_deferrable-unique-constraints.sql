-- Up Migration

-- The per-user unique rules on synced tables become exclusion constraints checked at commit
-- (DEFERRABLE INITIALLY DEFERRED). A unique index is checked row by row, so one sync batch
-- that swaps keys between two live rows (two weigh-ins trading dates, two exercises trading
-- names) failed halfway through the UPDATE even though the end state was valid. Each
-- constraint keeps its name, columns and soft-delete predicate; its btree index serves the
-- same lookups the unique index did. `EXCLUDE USING btree (... WITH =)` is uniqueness.
-- Deferrable constraints can't be ON CONFLICT arbiters; none of these is used as one.

DROP INDEX exercises_user_name_key;
ALTER TABLE exercises ADD CONSTRAINT exercises_user_name_key
  EXCLUDE USING btree (user_id WITH =, (lower(name)) WITH =)
  WHERE (deleted_at IS NULL) DEFERRABLE INITIALLY DEFERRED;

DROP INDEX programs_one_active_per_user;
ALTER TABLE programs ADD CONSTRAINT programs_one_active_per_user
  EXCLUDE USING btree (user_id WITH =)
  WHERE (is_active AND deleted_at IS NULL) DEFERRABLE INITIALLY DEFERRED;

DROP INDEX user_equipment_user_type_key;
ALTER TABLE user_equipment ADD CONSTRAINT user_equipment_user_type_key
  EXCLUDE USING btree (user_id WITH =, equipment_type WITH =)
  WHERE (deleted_at IS NULL) DEFERRABLE INITIALLY DEFERRED;

DROP INDEX body_weight_logs_user_date_key;
ALTER TABLE body_weight_logs ADD CONSTRAINT body_weight_logs_user_date_key
  EXCLUDE USING btree (user_id WITH =, local_date WITH =)
  WHERE (deleted_at IS NULL) DEFERRABLE INITIALLY DEFERRED;

DROP INDEX sleep_logs_user_date_source_key;
ALTER TABLE sleep_logs ADD CONSTRAINT sleep_logs_user_date_source_key
  EXCLUDE USING btree (user_id WITH =, local_date WITH =, source WITH =)
  WHERE (deleted_at IS NULL) DEFERRABLE INITIALLY DEFERRED;

-- Down Migration

ALTER TABLE sleep_logs DROP CONSTRAINT sleep_logs_user_date_source_key;
CREATE UNIQUE INDEX sleep_logs_user_date_source_key ON sleep_logs (user_id, local_date, source)
  WHERE deleted_at IS NULL;

ALTER TABLE body_weight_logs DROP CONSTRAINT body_weight_logs_user_date_key;
CREATE UNIQUE INDEX body_weight_logs_user_date_key ON body_weight_logs (user_id, local_date)
  WHERE deleted_at IS NULL;

ALTER TABLE user_equipment DROP CONSTRAINT user_equipment_user_type_key;
CREATE UNIQUE INDEX user_equipment_user_type_key ON user_equipment (user_id, equipment_type)
  WHERE deleted_at IS NULL;

ALTER TABLE programs DROP CONSTRAINT programs_one_active_per_user;
CREATE UNIQUE INDEX programs_one_active_per_user ON programs (user_id)
  WHERE is_active AND deleted_at IS NULL;

ALTER TABLE exercises DROP CONSTRAINT exercises_user_name_key;
CREATE UNIQUE INDEX exercises_user_name_key ON exercises (user_id, lower(name))
  WHERE deleted_at IS NULL;
