-- Up Migration

-- What the engine recommended, why, and what the user actually did (filled in afterwards).
CREATE TABLE progression_recommendations (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  exercise_id uuid NOT NULL,
  program_day_id uuid,
  for_date date NOT NULL,
  recommended_weight_lbs numeric(6, 2) NOT NULL CHECK (recommended_weight_lbs BETWEEN 0 AND 2000),
  recommended_reps_min smallint NOT NULL CHECK (recommended_reps_min BETWEEN 1 AND 100),
  recommended_reps_max smallint NOT NULL CHECK (recommended_reps_max BETWEEN 1 AND 100),
  source text NOT NULL CHECK (source IN ('rules', 'model')),
  model_version text CHECK (length(model_version) <= 50),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 280),
  actual_weight_lbs numeric(6, 2) CHECK (actual_weight_lbs BETWEEN 0 AND 2000),
  actual_reps smallint CHECK (actual_reps BETWEEN 1 AND 100),
  followed boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CHECK (recommended_reps_min <= recommended_reps_max),
  CHECK (source = 'rules' OR model_version IS NOT NULL),
  FOREIGN KEY (exercise_id, user_id) REFERENCES exercises (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (program_day_id, user_id) REFERENCES program_days (id, user_id)
    ON DELETE SET NULL (program_day_id)
);
-- Also covers the (exercise_id, user_id) foreign key.
CREATE INDEX progression_recommendations_lookup_idx
  ON progression_recommendations (user_id, exercise_id, for_date);
CREATE INDEX progression_recommendations_program_day_idx
  ON progression_recommendations (program_day_id, user_id);
SELECT attach_sync_columns('progression_recommendations');

CREATE TABLE coach_conversations (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title text CHECK (length(title) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id)
);
SELECT attach_sync_columns('coach_conversations');

-- content from the assistant is model output: untrusted, rendered as plain text only.
CREATE TABLE coach_messages (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content text NOT NULL CHECK (length(content) <= 100000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  UNIQUE (id, user_id),
  FOREIGN KEY (conversation_id, user_id) REFERENCES coach_conversations (id, user_id)
    ON DELETE CASCADE
);
CREATE INDEX coach_messages_conversation_idx ON coach_messages (conversation_id, created_at);
SELECT attach_sync_columns('coach_messages');

CREATE TABLE coach_tool_calls (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  message_id uuid,
  tool_name text NOT NULL CHECK (tool_name ~ '^[a-z][a-z0-9_]{0,63}$'),
  arguments jsonb NOT NULL
    CHECK (jsonb_typeof(arguments) = 'object' AND octet_length(arguments::text) <= 65536),
  result_summary text CHECK (length(result_summary) <= 4000),
  latency_ms integer CHECK (latency_ms BETWEEN 0 AND 600000),
  error text CHECK (length(error) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  FOREIGN KEY (conversation_id, user_id) REFERENCES coach_conversations (id, user_id)
    ON DELETE CASCADE,
  FOREIGN KEY (message_id, user_id) REFERENCES coach_messages (id, user_id)
    ON DELETE SET NULL (message_id)
);
CREATE INDEX coach_tool_calls_conversation_idx ON coach_tool_calls (conversation_id, user_id);
CREATE INDEX coach_tool_calls_message_idx ON coach_tool_calls (message_id, user_id);
SELECT attach_sync_columns('coach_tool_calls');

-- A program change the coach proposed. Nothing changes until the user accepts it.
CREATE TABLE coach_proposals (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  program_id uuid,
  proposal jsonb NOT NULL
    CHECK (jsonb_typeof(proposal) = 'object' AND octet_length(proposal::text) <= 65536),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  sync_version bigint NOT NULL,
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (conversation_id, user_id) REFERENCES coach_conversations (id, user_id)
    ON DELETE CASCADE,
  FOREIGN KEY (program_id, user_id) REFERENCES programs (id, user_id)
    ON DELETE SET NULL (program_id)
);
CREATE INDEX coach_proposals_conversation_idx ON coach_proposals (conversation_id, user_id);
CREATE INDEX coach_proposals_program_idx ON coach_proposals (program_id, user_id);
SELECT attach_sync_columns('coach_proposals');

-- Down Migration

DROP TABLE coach_proposals;
DROP TABLE coach_tool_calls;
DROP TABLE coach_messages;
DROP TABLE coach_conversations;
DROP TABLE progression_recommendations;
