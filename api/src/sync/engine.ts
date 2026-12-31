import { SYNC_PUSH_TABLES, type SyncPushTable } from '@overload/shared';
import type pg from 'pg';

import { recomputePersonalRecords } from '../db/queries/personal-records.js';
import {
  isPgError,
  PG_CHECK_VIOLATION,
  PG_EXCLUSION_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  PG_NOT_NULL_VIOLATION,
  PG_UNIQUE_VIOLATION,
} from '../db/pg-errors.js';
import { AppError, notFound } from '../errors.js';
import {
  type ActivityLevel,
  ageFromBirthYear,
  maintenanceCalories,
} from '../nutrition/maintenance.js';
import {
  type ColumnDef,
  type NormalizedValue,
  normalize,
  sameValue,
  tableDef,
  writableColumns,
} from './tables.js';

/**
 * The write path for every client-writable synced row, used by POST /sync/push and by the REST
 * endpoints alike, so both follow the same rules:
 *
 * - Per-field last-write-wins. Each written column stores {c: client ms, r: server receive ms}
 *   in field_timestamps. An incoming value wins when its c is newer, or c is equal and it was
 *   received at the same time or later (server receive time breaks ties). A tie on c with an
 *   identical value is a replay and changes nothing. Client times in the future are clamped to
 *   the receive time.
 * - Ownership: touching a row another user owns is a 404, as if it didn't exist. Referenced rows
 *   (exercise_id, workout_id, program_day_id, ...) must be the user's own too.
 * - Only rows that actually change are written, so a replay leaves every sync_version alone.
 * - Server-derived data (estimated 1RM, is_pr, personal records, a set's program day) is
 *   recomputed in the same transaction.
 *
 * Callers run it inside withUserTransaction.
 */

export interface FieldWrite {
  value: NormalizedValue;
  /** Client time of the change, epoch ms. */
  c: number;
}

export interface EngineChange {
  table: SyncPushTable;
  id: string;
  op: 'upsert' | 'delete';
  /** column name -> new value and its client time. Upserts only. */
  fields?: Map<string, FieldWrite>;
  /** Client time of a delete, epoch ms. */
  deletedAt?: number;
  /** REST semantics: 'new' rejects an existing id (409); 'existing' needs a live row (404). */
  expect?: 'new' | 'existing';
  /** Where the change came from, for error messages (e.g. 'body.changes.3'). */
  path: string;
}

export type ChangeStatus = 'applied' | 'unchanged' | 'ignored';

interface Stamp {
  c: number;
  r: number;
}

interface RowState {
  id: string;
  inDb: boolean;
  values: Map<string, NormalizedValue>;
  original: Map<string, NormalizedValue>;
  stamps: Map<string, Stamp>;
  deletedAt: string | null;
  originalDeletedAt: string | null;
  dirty: boolean;
}

/**
 * A unique index on a synced table. A push never fails on one: the server resolves the clash.
 * - rename: keep the row that already held the key; give the others a free "Name (n)".
 * - keepLatest: one row per key; keep the most recently edited, soft-delete the others.
 * (One active program per user is a separate rule: see resolveActiveProgram.)
 */
interface UniqueRule {
  constraint: string;
  columns: { name: string; pgType: string; lower?: boolean }[];
  resolve: 'rename' | 'keepLatest';
}

const UNIQUE_RULES = new Map<SyncPushTable, UniqueRule>([
  [
    'exercises',
    {
      constraint: 'exercises_user_name_key',
      columns: [{ name: 'name', pgType: 'text', lower: true }],
      resolve: 'rename',
    },
  ],
  [
    'user_equipment',
    {
      constraint: 'user_equipment_user_type_key',
      columns: [{ name: 'equipment_type', pgType: 'text' }],
      resolve: 'keepLatest',
    },
  ],
  [
    'body_weight_logs',
    {
      constraint: 'body_weight_logs_user_date_key',
      columns: [{ name: 'local_date', pgType: 'date' }],
      resolve: 'keepLatest',
    },
  ],
  [
    'sleep_logs',
    {
      constraint: 'sleep_logs_user_date_source_key',
      columns: [
        { name: 'local_date', pgType: 'date' },
        { name: 'source', pgType: 'text' },
      ],
      resolve: 'keepLatest',
    },
  ],
]);

/** What the engine does when a write would break a unique index. */
export type UniqueConflictMode = 'resolve' | 'reject';

interface TableSql {
  columns: ColumnDef[];
  byName: Map<string, ColumnDef>;
  selectForUpdate: string;
  /** Live rows outside the batch that share a unique key with batch rows. */
  selectConflicts?: string;
  insert: string;
  update: string;
  refCheck: string;
}

function buildSql(table: SyncPushTable): TableSql {
  const columns = writableColumns(table);
  const names = columns.map((c) => c.name);
  const derived = Object.entries(tableDef(table).derivedOnWrite ?? {});
  const insertCols = [
    'id',
    'user_id',
    ...names,
    'deleted_at',
    'field_timestamps',
    ...derived.map(([n]) => n),
  ];
  const insertVals = [
    'r.id',
    '$1',
    ...names.map((n) => `r.${n}`),
    'r.deleted_at',
    'r.field_timestamps',
    ...derived.map(([, expr]) => expr),
  ];
  const sets = [...names, 'deleted_at', 'field_timestamps'].map((n) => `${n} = r.${n}`);
  sets.push(...derived.map(([n, expr]) => `${n} = ${expr}`));
  return {
    columns,
    byName: new Map(columns.map((c) => [c.name, c])),
    selectForUpdate: `SELECT id, user_id, ${names.join(', ')}, deleted_at, field_timestamps
      FROM ${table} WHERE id = ANY($1::uuid[]) FOR UPDATE`,
    insert: `INSERT INTO ${table} (${insertCols.join(', ')})
      SELECT ${insertVals.join(', ')} FROM jsonb_populate_recordset(NULL::${table}, $2::jsonb) AS r`,
    update: `UPDATE ${table} AS t SET ${sets.join(', ')}
      FROM jsonb_populate_recordset(NULL::${table}, $2::jsonb) AS r
      WHERE t.id = r.id AND t.user_id = $1`,
    refCheck: `SELECT id FROM ${table} WHERE user_id = $1 AND id = ANY($2::uuid[])`,
    ...conflictSql(table, names),
  };
}

function conflictSql(table: SyncPushTable, names: string[]): { selectConflicts?: string } {
  const select = `SELECT id, user_id, ${names.join(', ')}, deleted_at, field_timestamps FROM ${table}
      WHERE user_id = $1 AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))`;
  if (table === 'programs') return { selectConflicts: `${select} AND is_active FOR UPDATE` };
  const rule = UNIQUE_RULES.get(table);
  if (!rule) return {};
  const key = rule.columns.map((c) => (c.lower ? `lower(${c.name})` : c.name)).join(', ');
  const probe = rule.columns.map((c, i) => (c.lower ? `lower(k${i})` : `k${i}`)).join(', ');
  const arrays = rule.columns.map((c, i) => `$${i + 3}::${c.pgType}[]`).join(', ');
  const aliases = rule.columns.map((_c, i) => `k${i}`).join(', ');
  return {
    selectConflicts: `${select}
      AND (${key}) IN (SELECT ${probe} FROM unnest(${arrays}) AS u (${aliases})) FOR UPDATE`,
  };
}

const SQL = new Map<SyncPushTable, TableSql>(SYNC_PUSH_TABLES.map((t) => [t, buildSql(t)]));

function sqlFor(table: SyncPushTable): TableSql {
  const sql = SQL.get(table);
  if (!sql) throw new Error(`no SQL for table ${table}`);
  return sql;
}

const UNIQUE_MESSAGES: Record<string, string> = {
  exercises_user_name_key: 'An exercise with this name already exists',
  programs_one_active_per_user: 'Another program is already active',
  user_equipment_user_type_key: 'Equipment of this type already exists',
  body_weight_logs_user_date_key: 'A weigh-in already exists for this date',
  sleep_logs_user_date_source_key: 'A sleep log from this source already exists for this date',
};

function mapWriteError(err: unknown): never {
  if (isPgError(err, PG_UNIQUE_VIOLATION) || isPgError(err, PG_EXCLUSION_VIOLATION)) {
    const constraint = err.constraint ?? '';
    // A primary key clash means another user's row has this id: don't reveal it.
    if (constraint.endsWith('_pkey')) throw notFound();
    const message = Object.entries(UNIQUE_MESSAGES).find(([name]) => name === constraint)?.[1];
    throw new AppError(409, 'CONFLICT', message ?? 'The change conflicts with an existing row');
  }
  if (isPgError(err, PG_CHECK_VIOLATION) || isPgError(err, PG_NOT_NULL_VIOLATION)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'A change violates a data constraint');
  }
  if (isPgError(err, PG_FOREIGN_KEY_VIOLATION)) throw notFound('Referenced row');
  throw err;
}

function readStamps(raw: unknown): Map<string, Stamp> {
  const out = new Map<string, Stamp>();
  if (typeof raw !== 'object' || raw === null) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const v = value as Partial<Stamp> | null;
    if (typeof v?.c === 'number' && typeof v.r === 'number') out.set(key, { c: v.c, r: v.r });
  }
  return out;
}

/** Columns never stamped (rows written before sync existed) lose to any client write. */
function getStamp(stamps: Map<string, Stamp>, column: string): Stamp {
  return stamps.get(column) ?? { c: 0, r: 0 };
}

const TIMESTAMPTZ: ColumnDef = {
  name: 'deleted_at',
  field: 'deletedAt',
  type: 'timestamptz',
  writable: false,
  required: false,
  defaultValue: null,
};

type DbRowValues = Record<string, unknown> & { id: string; user_id: string };

function rowFromDb(sql: TableSql, row: DbRowValues): RowState {
  const values = new Map<string, NormalizedValue>();
  for (const column of sql.columns) values.set(column.name, normalize(column, row[column.name]));
  const deletedAt = normalize(TIMESTAMPTZ, row.deleted_at) as string | null;
  return {
    id: row.id,
    inDb: true,
    values,
    original: new Map(values),
    stamps: readStamps(row.field_timestamps),
    deletedAt,
    originalDeletedAt: deletedAt,
    dirty: false,
  };
}

const after = (a: Stamp, b: Stamp) => a.c > b.c || (a.c === b.c && a.r > b.r);

/** When the row was last edited: its newest field stamp (a delete doesn't count). */
function lastEdit(row: RowState): Stamp {
  let latest: Stamp = { c: 0, r: 0 };
  for (const [column, stamp] of row.stamps) {
    if (column !== 'deleted_at' && after(stamp, latest)) latest = stamp;
  }
  return latest;
}

export async function applyChanges(
  client: pg.PoolClient,
  userId: string,
  changes: EngineChange[],
  receivedAt: number,
  options: { uniqueConflicts?: UniqueConflictMode } = {},
): Promise<ChangeStatus[]> {
  const uniqueConflicts = options.uniqueConflicts ?? 'resolve';
  const statuses = new Map<number, ChangeStatus>();
  const byTable = new Map<SyncPushTable, number[]>();
  for (const [index, change] of changes.entries()) {
    const list = byTable.get(change.table) ?? [];
    list.push(index);
    byTable.set(change.table, list);
  }

  // The profile is one row per user whose id is the user's id, so every device edits the same
  // row and edits merge per field. It is never deleted except with the account.
  for (const index of byTable.get('user_profile') ?? []) {
    const change = changes.at(index);
    if (!change) continue;
    if (change.id !== userId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: `${change.path}.id`, message: 'The user_profile id must be the user’s id' },
      ]);
    }
    if (change.op === 'delete') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: change.path, message: 'The profile cannot be deleted' },
      ]);
    }
  }

  // 1. Lock and load every existing row the batch touches; refuse other users' rows.
  const state = new Map<SyncPushTable, Map<string, RowState>>();
  for (const table of SYNC_PUSH_TABLES) {
    const indexes = byTable.get(table);
    if (!indexes) continue;
    const sql = sqlFor(table);
    const ids = [...new Set(indexes.map((i) => changes.at(i)?.id ?? ''))];
    const { rows } = await client.query<Record<string, unknown> & { id: string; user_id: string }>(
      sql.selectForUpdate,
      [ids],
    );
    const rowsById = new Map<string, RowState>();
    for (const row of rows) {
      if (row.user_id !== userId) throw notFound();
      rowsById.set(row.id, rowFromDb(sql, row));
    }
    state.set(table, rowsById);
  }

  // 2. Every referenced row must be the user's: already in the database or created in this batch.
  const refs = new Map<SyncPushTable, Set<string>>();
  for (const change of changes) {
    if (change.op !== 'upsert' || !change.fields) continue;
    const { byName } = sqlFor(change.table);
    for (const [name, write] of change.fields) {
      const ref = byName.get(name)?.ref;
      if (ref === undefined || typeof write.value !== 'string') continue;
      if (
        byTable.get(ref)?.some((i) => {
          const other = changes.at(i);
          return other?.id === write.value && other.op === 'upsert';
        })
      ) {
        continue;
      }
      const set = refs.get(ref) ?? new Set<string>();
      set.add(write.value);
      refs.set(ref, set);
    }
  }
  for (const [table, ids] of refs) {
    const { rows } = await client.query<{ id: string }>(sqlFor(table).refCheck, [userId, [...ids]]);
    if (rows.length !== ids.size) throw notFound('Referenced row');
  }

  // 3. Merge and write, parents before children.
  for (const table of SYNC_PUSH_TABLES) {
    const indexes = byTable.get(table);
    const rowsById = state.get(table);
    if (!indexes || !rowsById) continue;
    const sql = sqlFor(table);

    for (const index of indexes) {
      const change = changes.at(index);
      if (!change) continue;
      let row = rowsById.get(change.id);

      if (change.expect === 'new' && row) {
        throw new AppError(409, 'ALREADY_EXISTS', 'A row with this id already exists');
      }
      if (change.expect === 'existing' && row?.deletedAt !== null) throw notFound();

      if (change.op === 'delete') {
        if (!row) {
          statuses.set(index, 'ignored');
          continue;
        }
        if (row.deletedAt !== null) continue;
        const c = Math.min(change.deletedAt ?? receivedAt, receivedAt);
        row.deletedAt = new Date(receivedAt).toISOString();
        row.stamps.set('deleted_at', { c, r: receivedAt });
        row.dirty = true;
        statuses.set(index, 'applied');
        continue;
      }

      if (!row) {
        row = {
          id: change.id,
          inDb: false,
          values: new Map(sql.columns.map((column) => [column.name, column.defaultValue])),
          original: new Map(),
          stamps: new Map(),
          deletedAt: null,
          originalDeletedAt: null,
          dirty: true,
        };
        rowsById.set(change.id, row);
        statuses.set(index, 'applied');
      }

      for (const [name, write] of change.fields ?? []) {
        const clamped = write.c > receivedAt;
        const c = Math.min(write.c, receivedAt);
        const stored = getStamp(row.stamps, name);
        const wins = c > stored.c || (c === stored.c && receivedAt >= stored.r);
        if (!wins) continue;
        const current = row.values.get(name) ?? null;
        // Same value: a replay (equal stamp), or a clamped future stamp that would otherwise
        // advance on every replay. Either way there is nothing to write.
        if (sameValue(current, write.value) && (c === stored.c || clamped)) continue;
        row.values.set(name, write.value);
        row.stamps.set(name, { c, r: receivedAt });
        row.dirty = true;
        statuses.set(index, 'applied');
      }
    }

    // Unique indexes never fail a push: clashes are resolved before anything is written.
    if (table === 'programs') {
      await resolveActiveProgram(client, userId, rowsById, receivedAt);
    } else {
      await resolveUniqueConflicts(client, userId, table, rowsById, receivedAt, uniqueConflicts);
    }

    // The unique rules are deferred constraints (checked at the end of the batch, below), so
    // rows can trade keys within a batch in any write order.
    const inserts: RowState[] = [];
    const updates: RowState[] = [];
    for (const row of rowsById.values()) {
      if (!row.dirty) continue;
      (row.inDb ? updates : inserts).push(row);
    }
    for (const row of inserts) {
      for (const column of sql.columns) {
        if (column.required && (row.values.get(column.name) ?? null) === null) {
          const source = changes.find((c) => c.table === table && c.id === row.id);
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
            {
              path: `${source?.path ?? 'body'}.fields.${column.field}`,
              message: `Required to create a new ${table} row`,
            },
          ]);
        }
      }
    }
    const derived = new Map<string, Record<string, NormalizedValue>>();
    if (table === 'user_profile') {
      for (const row of [...inserts, ...updates]) {
        const source = changes.find((c) => c.table === table && c.id === row.id);
        derived.set(row.id, await deriveProfile(client, userId, row, source?.path ?? 'body'));
      }
    }
    const toJson = (row: RowState) => ({
      ...Object.fromEntries(row.values),
      ...derived.get(row.id),
      id: row.id,
      deleted_at: row.deletedAt,
      field_timestamps: Object.fromEntries(row.stamps),
    });
    try {
      if (inserts.length > 0) {
        await client.query(sql.insert, [userId, JSON.stringify(inserts.map(toJson))]);
      }
      if (updates.length > 0) {
        await client.query(sql.update, [userId, JSON.stringify(updates.map(toJson))]);
      }
    } catch (err) {
      mapWriteError(err);
    }
  }

  await afterWrite(client, userId, state, receivedAt);

  // Run the deferred uniqueness checks now, on the final state of the batch, so a violation
  // maps to a 409 here instead of surfacing as an error from COMMIT.
  try {
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  } catch (err) {
    mapWriteError(err);
  }
  return changes.map((_change, index) => statuses.get(index) ?? 'unchanged');
}

const MIN_AGE = 13;
const MAX_AGE = 120;

/**
 * maintenance_calories for a profile row about to be written, from its merged values: Mifflin-St
 * Jeor times the activity multiplier, with the age as of the user's local date (13 to 120).
 */
async function deriveProfile(
  client: pg.PoolClient,
  userId: string,
  row: RowState,
  path: string,
): Promise<Record<string, NormalizedValue>> {
  const { rows } = await client.query<{ today: string }>(
    `SELECT to_char(now() AT TIME ZONE time_zone, 'YYYY-MM-DD') AS today FROM users WHERE id = $1`,
    [userId],
  );
  const today = rows[0]?.today;
  if (today === undefined) throw notFound();
  const value = (name: string) => row.values.get(name) ?? null;
  const ageYears = ageFromBirthYear(Number(value('birth_year')), today);
  if (ageYears < MIN_AGE || ageYears > MAX_AGE) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
      { path: `${path}.fields.birthYear`, message: `Age must be ${MIN_AGE} to ${MAX_AGE}` },
    ]);
  }
  return {
    maintenance_calories: maintenanceCalories(
      {
        sex: value('sex') === 'female' ? 'female' : 'male',
        weightLbs: Number(value('weight_lbs')),
        heightInches: Number(value('height_inches')),
        ageYears,
      },
      String(value('activity_level')) as ActivityLevel,
    ),
  };
}

/** Loads live rows outside the batch that clash with batch rows into rowsById, locked. */
async function loadConflicts(
  client: pg.PoolClient,
  userId: string,
  table: SyncPushTable,
  rowsById: Map<string, RowState>,
  keyParams: NormalizedValue[][],
): Promise<void> {
  const sql = sqlFor(table);
  if (sql.selectConflicts === undefined) return;
  const { rows } = await client.query<DbRowValues>(sql.selectConflicts, [
    userId,
    [...rowsById.keys()],
    ...keyParams,
  ]);
  for (const row of rows) rowsById.set(row.id, rowFromDb(sql, row));
}

/** Server-made changes are stamped with the receive time, so a replay of the change they
 *  overrode (always stamped earlier, or clamped to an earlier receive time) loses. */
function serverStamp(receivedAt: number): Stamp {
  return { c: receivedAt, r: receivedAt };
}

/**
 * At most one active program. The most recent activation wins (by the is_active stamp), whether
 * it came in this batch or earlier; every other active program is deactivated.
 */
async function resolveActiveProgram(
  client: pg.PoolClient,
  userId: string,
  rowsById: Map<string, RowState>,
  receivedAt: number,
): Promise<void> {
  const activeLive = () =>
    [...rowsById.values()].filter(
      (row) => row.deletedAt === null && row.values.get('is_active') === true,
    );
  if (!activeLive().some((row) => row.dirty)) return;
  await loadConflicts(client, userId, 'programs', rowsById, []);
  const active = activeLive();
  if (active.length < 2) return;
  const stampOf = (row: RowState) => getStamp(row.stamps, 'is_active');
  const winner = active.reduce((best, row) =>
    after(stampOf(row), stampOf(best)) || (sameStamp(row, best) && row.id > best.id) ? row : best,
  );
  for (const row of active) {
    if (row === winner) continue;
    row.values.set('is_active', false);
    row.stamps.set('is_active', serverStamp(receivedAt));
    row.dirty = true;
  }

  function sameStamp(a: RowState, b: RowState): boolean {
    const x = stampOf(a);
    const y = stampOf(b);
    return x.c === y.c && x.r === y.r;
  }
}

function keyOf(rule: UniqueRule, row: RowState): string | null {
  const parts: NormalizedValue[] = [];
  for (const column of rule.columns) {
    const value = row.values.get(column.name) ?? null;
    if (value === null) return null;
    parts.push(column.lower && typeof value === 'string' ? value.toLowerCase() : value);
  }
  return JSON.stringify(parts);
}

const NAME_SUFFIX_RE = / \((\d+)\)$/;
const MAX_NAME_LENGTH = 100;

function numberedName(base: string, n: number): string {
  const suffix = ` (${n})`;
  return `${base.slice(0, MAX_NAME_LENGTH - suffix.length).trimEnd()}${suffix}`;
}

/** First "Base (n)" from 2 up that no live exercise of the user uses (in the batch or not). */
async function freeName(
  client: pg.PoolClient,
  userId: string,
  name: string,
  taken: Set<string>,
): Promise<string> {
  const base = name.replace(NAME_SUFFIX_RE, '');
  for (let start = 2; ; start += 50) {
    const candidates = Array.from({ length: 50 }, (_v, i) => numberedName(base, start + i));
    const { rows } = await client.query<{ name: string }>(
      `SELECT lower(name) AS name FROM exercises
       WHERE user_id = $1 AND deleted_at IS NULL
         AND lower(name) IN (SELECT lower(c) FROM unnest($2::text[]) AS c)`,
      [userId, candidates],
    );
    const used = new Set([...taken, ...rows.map((r) => r.name)]);
    const free = candidates.find((c) => !used.has(c.toLowerCase()));
    if (free !== undefined) return free;
  }
}

async function resolveUniqueConflicts(
  client: pg.PoolClient,
  userId: string,
  table: SyncPushTable,
  rowsById: Map<string, RowState>,
  receivedAt: number,
  mode: UniqueConflictMode,
): Promise<void> {
  const rule = UNIQUE_RULES.get(table);
  if (!rule) return;
  const candidates = [...rowsById.values()].filter(
    (row) => row.dirty && row.deletedAt === null && keyOf(rule, row) !== null,
  );
  if (candidates.length === 0) return;
  await loadConflicts(
    client,
    userId,
    table,
    rowsById,
    rule.columns.map((column) => candidates.map((row) => row.values.get(column.name) ?? null)),
  );

  const groups = new Map<string, RowState[]>();
  for (const row of rowsById.values()) {
    const key = row.deletedAt === null ? keyOf(rule, row) : null;
    if (key === null) continue;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  for (const group of groups.values()) {
    if (group.length < 2 || !group.some((row) => row.dirty)) continue;
    if (mode === 'reject') {
      const message = Object.entries(UNIQUE_MESSAGES).find(([n]) => n === rule.constraint)?.[1];
      throw new AppError(409, 'CONFLICT', message ?? 'The change conflicts with an existing row');
    }

    if (rule.resolve === 'keepLatest') {
      const winner = group.reduce((best, row) =>
        after(lastEdit(row), lastEdit(best)) ||
        (!after(lastEdit(best), lastEdit(row)) && row.id > best.id)
          ? row
          : best,
      );
      for (const row of group) {
        if (row === winner) continue;
        row.deletedAt = new Date(receivedAt).toISOString();
        row.stamps.set('deleted_at', serverStamp(receivedAt));
        row.dirty = true;
      }
      continue;
    }

    // rename: the row that already held the name keeps it; otherwise the earliest created
    // (UUIDv7 ids sort by creation time). Later ones get the next free "Name (n)".
    const holds = (row: RowState) =>
      row.inDb &&
      row.originalDeletedAt === null &&
      sameValue(row.original.get('name') ?? null, row.values.get('name') ?? null);
    const sorted = [...group].sort((a, b) => a.id.localeCompare(b.id));
    const keeper = sorted.find(holds) ?? sorted[0];
    const taken = new Set(
      [...rowsById.values()]
        .filter((row) => row.deletedAt === null)
        .map((row) => String(row.values.get('name') ?? '').toLowerCase()),
    );
    for (const row of sorted) {
      if (row === keeper) continue;
      const name = await freeName(client, userId, String(row.values.get('name') ?? ''), taken);
      taken.add(name.toLowerCase());
      row.values.set('name', name);
      row.stamps.set('name', serverStamp(receivedAt));
      row.dirty = true;
    }
  }
}

/** Cascading soft deletes, set program days that follow their workout, and PR recomputation. */
async function afterWrite(
  client: pg.PoolClient,
  userId: string,
  state: Map<SyncPushTable, Map<string, RowState>>,
  receivedAt: number,
): Promise<void> {
  const newlyDeleted = (table: SyncPushTable) =>
    [...(state.get(table)?.values() ?? [])]
      .filter((row) => row.deletedAt !== null && row.originalDeletedAt === null)
      .map((row) => row.id);
  const deleteStamp = JSON.stringify({ c: receivedAt, r: receivedAt });

  // A deleted program takes its days with it; a deleted day takes its exercises.
  const deletedPrograms = newlyDeleted('programs');
  const deletedDays = newlyDeleted('program_days');
  if (deletedPrograms.length > 0) {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE program_days SET deleted_at = now(),
         field_timestamps = field_timestamps || jsonb_build_object('deleted_at', $3::jsonb)
       WHERE user_id = $1 AND program_id = ANY($2::uuid[]) AND deleted_at IS NULL
       RETURNING id`,
      [userId, deletedPrograms, deleteStamp],
    );
    deletedDays.push(...rows.map((r) => r.id));
  }
  if (deletedDays.length > 0) {
    await client.query(
      `UPDATE program_day_exercises SET deleted_at = now(),
         field_timestamps = field_timestamps || jsonb_build_object('deleted_at', $3::jsonb)
       WHERE user_id = $1 AND program_day_id = ANY($2::uuid[]) AND deleted_at IS NULL`,
      [userId, deletedDays, deleteStamp],
    );
  }

  const exerciseIds = new Set<string>();

  // Sets that changed: both the old and the new exercise may have a different PR now.
  for (const row of state.get('workout_sets')?.values() ?? []) {
    if (!row.dirty) continue;
    for (const value of [row.original.get('exercise_id'), row.values.get('exercise_id')]) {
      if (typeof value === 'string') exerciseIds.add(value);
    }
  }

  // Workouts whose deletion, start time or program day changed affect their sets' PRs.
  const changedWorkouts = [...(state.get('workouts')?.values() ?? [])].filter(
    (row) =>
      row.inDb &&
      row.dirty &&
      (row.deletedAt !== row.originalDeletedAt ||
        row.values.get('started_at') !== row.original.get('started_at') ||
        row.values.get('program_day_id') !== row.original.get('program_day_id')),
  );
  if (changedWorkouts.length > 0) {
    const ids = changedWorkouts.map((row) => row.id);
    await client.query(
      `UPDATE workout_sets s SET program_day_id = w.program_day_id
       FROM workouts w
       WHERE w.id = s.workout_id AND w.user_id = s.user_id AND s.user_id = $1
         AND w.id = ANY($2::uuid[]) AND s.program_day_id IS DISTINCT FROM w.program_day_id`,
      [userId, ids],
    );
    const { rows } = await client.query<{ exercise_id: string }>(
      'SELECT DISTINCT exercise_id FROM workout_sets WHERE user_id = $1 AND workout_id = ANY($2::uuid[])',
      [userId, ids],
    );
    for (const row of rows) exerciseIds.add(row.exercise_id);
  }

  await recomputePersonalRecords(client, userId, exerciseIds);
}
