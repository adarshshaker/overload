-- Up Migration

-- One live sleep log per user, date and source. The original constraint also counted
-- soft-deleted rows, so a log could never be replaced by a newer one through sync: sync
-- resolves a clash by soft-deleting the older log, which must free its slot.
ALTER TABLE sleep_logs DROP CONSTRAINT sleep_logs_user_date_source_key;
CREATE UNIQUE INDEX sleep_logs_user_date_source_key ON sleep_logs (user_id, local_date, source)
  WHERE deleted_at IS NULL;

-- Down Migration

-- Fails if a date and source has a soft-deleted log next to a live one; remove those first.
DROP INDEX sleep_logs_user_date_source_key;
ALTER TABLE sleep_logs ADD CONSTRAINT sleep_logs_user_date_source_key
  UNIQUE (user_id, local_date, source);
