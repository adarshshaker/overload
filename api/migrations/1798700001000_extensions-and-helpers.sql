-- Up Migration

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

-- UUIDv7 (RFC 9562) for ids the API generates. Postgres 18 ships uuidv7(); 16 does not.
-- 48-bit Unix ms timestamp, version 7, then random bits from gen_random_uuid() (whose
-- variant bits are already RFC 4122 "10").
CREATE FUNCTION uuid_generate_v7() RETURNS uuid
LANGUAGE plpgsql VOLATILE PARALLEL SAFE AS $$
DECLARE
  ts_ms bytea := substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3);
  bytes bytea := uuid_send(gen_random_uuid());
BEGIN
  bytes := overlay(bytes PLACING ts_ms FROM 1 FOR 6);
  bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 112);
  RETURN encode(bytes, 'hex')::uuid;
END
$$;

-- One global, monotonically increasing version for every synced row. Clients pull
-- "everything with sync_version > N" per user.
CREATE SEQUENCE sync_version_seq AS bigint;

-- Trigger for every user-owned (synced) table: stamps sync_version on insert and update,
-- and on update sets updated_at and keeps created_at unchanged.
CREATE FUNCTION stamp_sync_columns() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.sync_version := nextval('sync_version_seq');
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
    NEW.created_at := OLD.created_at;
  END IF;
  RETURN NEW;
END
$$;

-- Trigger for non-synced tables that still track updated_at (users).
CREATE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.created_at := OLD.created_at;
  RETURN NEW;
END
$$;

-- Attaches the sync trigger and the (user_id, sync_version) index to a user-owned table.
-- The index also serves as the user_id index. Identifiers are quoted with format(%I).
CREATE FUNCTION attach_sync_columns(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  tbl_name text := (SELECT relname FROM pg_class WHERE oid = tbl);
BEGIN
  EXECUTE format(
    'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION stamp_sync_columns()',
    tbl_name || '_stamp_sync', tbl);
  EXECUTE format('CREATE INDEX %I ON %s (user_id, sync_version)', tbl_name || '_user_sync_idx', tbl);
END
$$;

-- IANA zone names only ("America/New_York", "UTC"): no abbreviations ("EST"), offsets or
-- posix/right variants. Declared STABLE: the tz database changes only with a server upgrade.
CREATE FUNCTION is_valid_iana_time_zone(tz text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT (tz = 'UTC' OR tz ~ '^[A-Z][A-Za-z_]+(/[A-Za-z0-9_+-]+)+$')
     AND tz !~ '^(posix|right)/'
     AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = tz)
$$;

-- A non-empty JSON array of positive numbers (lbs), at most 100 entries, each <= 2000.
CREATE FUNCTION is_positive_lbs_array(j jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(j) <> 'array' THEN false
    WHEN jsonb_array_length(j) NOT BETWEEN 1 AND 100 THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(j) AS e
      WHERE jsonb_typeof(e) <> 'number' OR e::text::numeric <= 0 OR e::text::numeric > 2000
    )
  END
$$;

-- Down Migration

DROP FUNCTION is_positive_lbs_array(jsonb);
DROP FUNCTION is_valid_iana_time_zone(text);
DROP FUNCTION attach_sync_columns(regclass);
DROP FUNCTION touch_updated_at();
DROP FUNCTION stamp_sync_columns();
DROP SEQUENCE sync_version_seq;
DROP FUNCTION uuid_generate_v7();
DROP EXTENSION IF EXISTS vector;
DROP EXTENSION IF EXISTS citext;
