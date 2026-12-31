import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { migrate } from '../../src/db/migrate.js';

/** Files in api/migrations. Update when adding a migration. */
const MIGRATION_COUNT = 11;

/** Every table that holds a user's data and syncs to devices. */
const SYNCED_TABLES = [
  'user_profile',
  'user_equipment',
  'exercises',
  'programs',
  'program_days',
  'program_day_exercises',
  'workouts',
  'workout_sets',
  'personal_records',
  'food_logs',
  'water_logs',
  'body_weight_logs',
  'sleep_logs',
  'recovery_scores',
  'progression_recommendations',
  'coach_conversations',
  'coach_messages',
  'coach_tool_calls',
  'coach_proposals',
];

/** Migrations run against a scratch database so they start from truly empty. */
describe('migrations', () => {
  const dbName = `migrations_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: inject('databaseUrl') });
  let url = '';
  let db: pg.Client;

  beforeAll(async () => {
    await admin.connect();
    // Identifiers can't be bind parameters; escapeIdentifier quotes the generated name.
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(dbName)}`);
    const parsed = new URL(inject('databaseUrl'));
    parsed.pathname = `/${dbName}`;
    url = parsed.toString();
    db = new pg.Client({ connectionString: url });
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(dbName)}`);
    await admin.end();
  });

  async function objectCounts() {
    const { rows } = await db.query<{ tables: string[]; functions: number; extensions: string[] }>(`
      SELECT
        ARRAY(SELECT table_name::text FROM information_schema.tables
              WHERE table_schema = 'public' ORDER BY 1) AS tables,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public') AS functions,
        ARRAY(SELECT extname::text FROM pg_extension ORDER BY 1) AS extensions`);
    const row = rows[0];
    if (!row) throw new Error('no row');
    return row;
  }

  it('runs up cleanly on an empty database', async () => {
    const ran = await migrate({ databaseUrl: url, direction: 'up' });
    expect(ran).toHaveLength(MIGRATION_COUNT);
    const { tables, extensions } = await objectCounts();
    expect(tables).toEqual(
      expect.arrayContaining([...SYNCED_TABLES, 'users', 'refresh_tokens', 'pubmed_chunks']),
    );
    expect(extensions).toEqual(expect.arrayContaining(['citext', 'vector']));
  });

  it('gives every synced table the standard columns, trigger and indexes', async () => {
    const { rows } = await db.query<{
      table_name: string;
      columns: string[];
      has_trigger: boolean;
      has_user_sync_index: boolean;
      user_fk_cascades: boolean;
    }>(
      `SELECT t.table_name,
              ARRAY(SELECT c.column_name || ':' || c.data_type || ':' || c.is_nullable
                    FROM information_schema.columns c
                    WHERE c.table_schema = 'public' AND c.table_name = t.table_name
                      AND c.column_name IN ('id', 'user_id', 'created_at', 'updated_at', 'deleted_at', 'sync_version', 'field_timestamps')
                    ORDER BY c.column_name) AS columns,
              EXISTS (SELECT 1 FROM pg_trigger tg
                      WHERE tg.tgrelid = t.table_name::regclass AND tg.tgname = t.table_name || '_stamp_sync') AS has_trigger,
              EXISTS (SELECT 1 FROM pg_indexes i
                      WHERE i.tablename = t.table_name AND i.indexdef LIKE '%(user_id, sync_version)') AS has_user_sync_index,
              EXISTS (SELECT 1 FROM pg_constraint fk
                      WHERE fk.conrelid = t.table_name::regclass AND fk.contype = 'f'
                        AND fk.confrelid = 'users'::regclass AND fk.confdeltype = 'c') AS user_fk_cascades
       FROM unnest($1::text[]) AS t (table_name)`,
      [SYNCED_TABLES],
    );
    expect(rows).toHaveLength(SYNCED_TABLES.length);
    for (const row of rows) {
      expect(row.columns, row.table_name).toEqual([
        'created_at:timestamp with time zone:NO',
        'deleted_at:timestamp with time zone:YES',
        'field_timestamps:jsonb:NO',
        'id:uuid:NO',
        'sync_version:bigint:NO',
        'updated_at:timestamp with time zone:NO',
        'user_id:uuid:NO',
      ]);
      expect(row.has_trigger, row.table_name).toBe(true);
      expect(row.has_user_sync_index, row.table_name).toBe(true);
      expect(row.user_fk_cascades, row.table_name).toBe(true);
    }
  });

  it('has an index covering every foreign key', async () => {
    // Covered = some index makes the parent-side lookup (cascade, set null, restrict) an index
    // scan on the selective column. Either its leading columns are exactly the key's columns
    // (in any order), or it leads with the selective column: the parent id for composite
    // (parent_id, user_id) keys, or user_id for keys that reference users. An index that only
    // leads with user_id doesn't count for a composite key: it would scan all the user's rows.
    const { rows } = await db.query<{ constraint_name: string; table_name: string }>(`
      WITH fks AS (
        SELECT fk.conname, fk.conrelid, fk.conkey,
               COALESCE(
                 NULLIF(ARRAY(SELECT k FROM unnest(fk.conkey) AS k
                              WHERE k <> (SELECT attnum FROM pg_attribute
                                          WHERE attrelid = fk.conrelid AND attname = 'user_id')), '{}'),
                 fk.conkey) AS selective
        FROM pg_constraint fk
        WHERE fk.contype = 'f' AND fk.connamespace = 'public'::regnamespace)
      SELECT fks.conname AS constraint_name, fks.conrelid::regclass::text AS table_name
      FROM fks
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_index ix
        WHERE ix.indrelid = fks.conrelid
          AND (ix.indkey[0] = ANY (fks.selective)
               OR (SELECT array_agg(k ORDER BY k)
                   FROM unnest((ix.indkey::int2[])[0:cardinality(fks.conkey) - 1]) AS k)
                  = (SELECT array_agg(k ORDER BY k) FROM unnest(fks.conkey) AS k)))`);
    expect(rows).toEqual([]);
  });

  it('rolls migration 9 back to unique indexes and forward again, keeping data', async () => {
    const RULES = [
      ['exercises', 'exercises_user_name_key'],
      ['programs', 'programs_one_active_per_user'],
      ['user_equipment', 'user_equipment_user_type_key'],
      ['body_weight_logs', 'body_weight_logs_user_date_key'],
      ['sleep_logs', 'sleep_logs_user_date_source_key'],
    ] as const;

    /** For each rule: 'deferred' (exclusion constraint), 'unique' (unique index) or 'missing'. */
    async function ruleKinds(): Promise<string[]> {
      const { rows } = await db.query<{ kind: string }>(
        `SELECT CASE
                  WHEN EXISTS (SELECT 1 FROM pg_constraint c
                               WHERE c.conname = r.name AND c.contype = 'x'
                                 AND c.condeferrable AND c.condeferred) THEN 'deferred'
                  WHEN EXISTS (SELECT 1 FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
                               WHERE ic.relname = r.name AND i.indisunique
                                 AND i.indpred IS NOT NULL) THEN 'unique'
                  ELSE 'missing'
                END AS kind
         FROM unnest($1::text[]) WITH ORDINALITY AS r (name, n)
         ORDER BY r.n`,
        [RULES.map(([, name]) => name)],
      );
      return rows.map((r) => r.kind);
    }

    // Data that both forms must accept: live rows, soft-deleted duplicates, swapped keys.
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (email, password_hash) VALUES ('m9@overload.test', '$argon2id$v=19$x')
       RETURNING id`,
    );
    const userId = rows[0]?.id ?? '';
    await db.query(
      `INSERT INTO exercises (user_id, name, equipment_type, movement_pattern, muscle_group, deleted_at)
       VALUES ($1, 'Bench', 'barbell', 'bilateral', 'chest', NULL),
              ($1, 'bench', 'barbell', 'bilateral', 'chest', now())`,
      [userId],
    );
    await db.query(
      `INSERT INTO body_weight_logs (user_id, local_date, weight_lbs, deleted_at)
       VALUES ($1, '2026-12-01', 180, NULL), ($1, '2026-12-02', 181, NULL),
              ($1, '2026-12-01', 182, now())`,
      [userId],
    );
    await db.query(
      `UPDATE body_weight_logs SET local_date = CASE local_date WHEN '2026-12-01' THEN '2026-12-02'::date ELSE '2026-12-01'::date END
       WHERE user_id = $1 AND deleted_at IS NULL`,
      [userId],
    );
    const snapshot = async () =>
      (
        await db.query<{ t: string }>(
          `SELECT string_agg(x, ',' ORDER BY x) AS t FROM (
             SELECT name || ':' || (deleted_at IS NULL) AS x FROM exercises WHERE user_id = $1
             UNION ALL
             SELECT local_date::text || ':' || weight_lbs || ':' || (deleted_at IS NULL)
             FROM body_weight_logs WHERE user_id = $1) s`,
          [userId],
        )
      ).rows[0]?.t;
    const before = await snapshot();

    expect(await ruleKinds()).toEqual(RULES.map(() => 'deferred'));

    // Later migrations come after 9, so roll them back too to reach 9's down step.
    const down = await migrate({ databaseUrl: url, direction: 'down', count: 3 });
    expect(down).toEqual([
      '1798700011000_profile-sync-and-token-cleanup',
      '1798700010000_nutrition-ai-and-jobs',
      '1798700009000_deferrable-unique-constraints',
    ]);
    expect(await ruleKinds()).toEqual(RULES.map(() => 'unique'));
    expect(await snapshot()).toBe(before);
    // The restored unique index enforces the rule row by row again.
    await expect(
      db.query(
        `INSERT INTO body_weight_logs (user_id, local_date, weight_lbs) VALUES ($1, '2026-12-01', 1000)`,
        [userId],
      ),
    ).rejects.toThrow(/body_weight_logs_user_date_key/);

    const up = await migrate({ databaseUrl: url, direction: 'up' });
    expect(up).toEqual([
      '1798700009000_deferrable-unique-constraints',
      '1798700010000_nutrition-ai-and-jobs',
      '1798700011000_profile-sync-and-token-cleanup',
    ]);
    expect(await ruleKinds()).toEqual(RULES.map(() => 'deferred'));
    expect(await snapshot()).toBe(before);

    await db.query('DELETE FROM users WHERE id = $1', [userId]);
  });

  it('migration 11 gives existing profiles the user id, and inserts without an id get it too', async () => {
    const down = await migrate({ databaseUrl: url, direction: 'down', count: 1 });
    expect(down).toEqual(['1798700011000_profile-sync-and-token-cleanup']);
    const user = async () =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO users (email, password_hash) VALUES ($1, '$argon2id$v=19$x') RETURNING id`,
          [`m11-${randomUUID()}@overload.test`],
        )
      ).rows[0]?.id ?? '';
    const insertProfile = (userId: string) =>
      db.query<{ id: string }>(
        `INSERT INTO user_profile (user_id, birth_year, sex, height_inches, weight_lbs,
           activity_level, maintenance_calories)
         VALUES ($1, 1990, 'male', 70, 180, 'moderate', 2700) RETURNING id`,
        [userId],
      );
    const before = await user();
    // Before 11 the profile gets its own random id.
    expect((await insertProfile(before)).rows[0]?.id).not.toBe(before);

    await migrate({ databaseUrl: url, direction: 'up' });
    const { rows } = await db.query<{ id: string }>(
      'SELECT id FROM user_profile WHERE user_id = $1',
      [before],
    );
    expect(rows[0]?.id).toBe(before);
    const after = await user();
    expect((await insertProfile(after)).rows[0]?.id).toBe(after);
    // Any other id is refused.
    await expect(
      db.query(`UPDATE user_profile SET id = $2 WHERE user_id = $1`, [after, randomUUID()]),
    ).rejects.toThrow(/user_profile_id_is_user_id/);

    await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[before, after]]);
  });

  it('runs down cleanly, leaving nothing behind', async () => {
    const ran = await migrate({ databaseUrl: url, direction: 'down', count: Infinity });
    expect(ran).toHaveLength(MIGRATION_COUNT);
    const { tables, functions, extensions } = await objectCounts();
    expect(tables).toEqual(['pgmigrations']);
    expect(functions).toBe(0);
    expect(extensions).toEqual(['plpgsql']);
  });

  it('runs up again after a full down', async () => {
    const ran = await migrate({ databaseUrl: url, direction: 'up' });
    expect(ran).toHaveLength(MIGRATION_COUNT);
  });
});
