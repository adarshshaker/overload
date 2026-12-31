-- Up Migration

-- The profile syncs like other rows, but it is one row per user: its id is the user's id, so
-- every device that creates or edits it offline writes the same row and edits merge per field.
UPDATE user_profile SET id = user_id WHERE id <> user_id;

ALTER TABLE user_profile ALTER COLUMN id DROP DEFAULT;

-- Inserts that leave id out (seed, fixtures) get the user's id.
CREATE FUNCTION user_profile_default_id() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS NULL THEN
    NEW.id := NEW.user_id;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER user_profile_default_id BEFORE INSERT ON user_profile
  FOR EACH ROW EXECUTE FUNCTION user_profile_default_id();

ALTER TABLE user_profile ADD CONSTRAINT user_profile_id_is_user_id CHECK (id = user_id);

-- The daily cleanup job deletes refresh tokens by expiry.
CREATE INDEX refresh_tokens_expires_at_idx ON refresh_tokens (expires_at);

-- Down Migration

DROP INDEX refresh_tokens_expires_at_idx;

ALTER TABLE user_profile DROP CONSTRAINT user_profile_id_is_user_id;
DROP TRIGGER user_profile_default_id ON user_profile;
DROP FUNCTION user_profile_default_id();
ALTER TABLE user_profile ALTER COLUMN id SET DEFAULT uuid_generate_v7();
