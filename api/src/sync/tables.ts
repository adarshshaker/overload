import type { SyncPullTable, SyncPushTable } from '@overload/shared';

/**
 * Static description of every synced table the API reads or writes. All SQL for these tables is
 * built once, at module load, from this registry: identifiers come only from the constants
 * below (never from a request) and every value is a bind parameter.
 */

export type ColumnType =
  'uuid' | 'text' | 'int' | 'numeric' | 'bool' | 'date' | 'timestamptz' | 'jsonb';

export interface ColumnDef {
  /** Database column name. */
  name: string;
  /** camelCase API field name. */
  field: string;
  type: ColumnType;
  /** Decimal places for numeric columns, so values compare equal to what the database stores. */
  scale?: number;
  /** Clients may write it (REST or sync). False for server-derived columns. */
  writable: boolean;
  /** Must be present when a row is created. */
  required: boolean;
  /** Value used on create when absent (mirrors the column default). */
  defaultValue: NormalizedValue;
  /** The column references a row of this table owned by the same user. */
  ref?: SyncPushTable;
}

/** Values as the engine holds them: JSON-safe, one canonical form per type. */
export type NormalizedValue = string | number | boolean | null | NormalizedValue[];

export interface TableDef {
  name: SyncPullTable;
  columns: ColumnDef[];
  /** Columns the server computes on write, with the SQL expression (r = the incoming row). */
  derivedOnWrite?: Record<string, string>;
}

function camel(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

interface ColOptions {
  scale?: number;
  required?: boolean;
  default?: NormalizedValue;
  ref?: SyncPushTable;
  readOnly?: boolean;
}

function col(name: string, type: ColumnType, options: ColOptions = {}): ColumnDef {
  const def: ColumnDef = {
    name,
    field: camel(name),
    type,
    writable: options.readOnly !== true,
    required: options.required ?? false,
    defaultValue: options.default ?? null,
  };
  if (options.scale !== undefined) def.scale = options.scale;
  if (options.ref !== undefined) def.ref = options.ref;
  return def;
}

const req = { required: true } as const;

const TABLES: Record<SyncPullTable, TableDef> = {
  user_profile: {
    name: 'user_profile',
    columns: [
      col('birth_year', 'int', req),
      col('sex', 'text', req),
      col('height_inches', 'numeric', { ...req, scale: 1 }),
      col('weight_lbs', 'numeric', { ...req, scale: 1 }),
      col('activity_level', 'text', req),
      col('weight_unit', 'text', { default: 'lbs' }),
      col('water_goal_oz', 'int', { default: 64 }),
      col('week_start', 'text', { default: 'monday' }),
      col('maintenance_calories', 'int', { readOnly: true }),
      col('adaptive_maintenance_calories', 'int', { readOnly: true }),
      // Changes only through PUT /profile: never written by sync.
      col('health_data_ai_consent', 'bool', { readOnly: true }),
    ],
    // Computed by the engine from the merged row (see deriveProfile in engine.ts) and passed in
    // the row JSON: never taken from the client.
    derivedOnWrite: { maintenance_calories: 'r.maintenance_calories' },
  },
  exercises: {
    name: 'exercises',
    columns: [
      col('name', 'text', req),
      col('equipment_type', 'text', req),
      col('movement_pattern', 'text', req),
      col('muscle_group', 'text', req),
      col('notes', 'text'),
    ],
  },
  programs: {
    name: 'programs',
    columns: [
      col('name', 'text', req),
      col('description', 'text'),
      col('is_active', 'bool', { default: false }),
    ],
  },
  program_days: {
    name: 'program_days',
    columns: [
      col('program_id', 'uuid', { ...req, ref: 'programs' }),
      col('name', 'text', req),
      col('day_order', 'int', req),
    ],
  },
  program_day_exercises: {
    name: 'program_day_exercises',
    columns: [
      col('program_day_id', 'uuid', { ...req, ref: 'program_days' }),
      col('exercise_id', 'uuid', { ...req, ref: 'exercises' }),
      col('position', 'int', req),
      col('target_sets', 'int', req),
      col('rep_range_min', 'int', req),
      col('rep_range_max', 'int', req),
      col('target_rpe', 'numeric', { scale: 1 }),
    ],
  },
  workouts: {
    name: 'workouts',
    columns: [
      col('program_id', 'uuid', { ref: 'programs' }),
      col('program_day_id', 'uuid', { ref: 'program_days' }),
      col('program_name', 'text'),
      col('program_day_name', 'text'),
      col('local_date', 'date', req),
      col('started_at', 'timestamptz', req),
      col('ended_at', 'timestamptz'),
      col('duration_minutes', 'int'),
    ],
  },
  workout_sets: {
    name: 'workout_sets',
    columns: [
      col('workout_id', 'uuid', { ...req, ref: 'workouts' }),
      col('exercise_id', 'uuid', { ...req, ref: 'exercises' }),
      col('set_number', 'int', req),
      col('reps', 'int', req),
      col('weight_lbs', 'numeric', { ...req, scale: 2 }),
      col('rpe', 'numeric', { scale: 1 }),
      col('program_day_id', 'uuid', { readOnly: true }),
      col('estimated_1rm', 'numeric', { readOnly: true }),
      col('is_pr', 'bool', { readOnly: true }),
    ],
    // Never taken from the client: always the workout's program day.
    derivedOnWrite: {
      program_day_id:
        '(SELECT w.program_day_id FROM workouts w WHERE w.id = r.workout_id AND w.user_id = $1)',
    },
  },
  user_equipment: {
    name: 'user_equipment',
    columns: [col('equipment_type', 'text', req), col('increments_lbs', 'jsonb', req)],
  },
  body_weight_logs: {
    name: 'body_weight_logs',
    columns: [
      col('local_date', 'date', req),
      col('weight_lbs', 'numeric', { ...req, scale: 1 }),
      col('notes', 'text'),
    ],
  },
  food_logs: {
    name: 'food_logs',
    columns: [
      col('local_date', 'date', req),
      col('meal_name', 'text', req),
      col('calories', 'int', req),
      col('protein_g', 'numeric', { scale: 1, default: 0 }),
      col('carbs_g', 'numeric', { scale: 1, default: 0 }),
      col('fat_g', 'numeric', { scale: 1, default: 0 }),
      col('source', 'text', req),
      col('barcode', 'text'),
      col('serving_description', 'text'),
      col('ai_notes', 'text'),
    ],
  },
  water_logs: {
    name: 'water_logs',
    columns: [col('local_date', 'date', req), col('amount_oz', 'numeric', { ...req, scale: 1 })],
  },
  sleep_logs: {
    name: 'sleep_logs',
    columns: [
      col('local_date', 'date', req),
      col('sleep_start', 'timestamptz', req),
      col('sleep_end', 'timestamptz', req),
      col('duration_minutes', 'int', req),
      col('deep_minutes', 'int'),
      col('rem_minutes', 'int'),
      col('light_minutes', 'int'),
      col('awake_minutes', 'int'),
      col('resting_hr', 'int'),
      col('hrv_ms', 'numeric', { scale: 1 }),
      col('source', 'text', req),
    ],
  },
  personal_records: {
    name: 'personal_records',
    columns: [
      col('exercise_id', 'uuid', { readOnly: true }),
      col('scope', 'text', { readOnly: true }),
      col('program_day_id', 'uuid', { readOnly: true }),
      col('weight_lbs', 'numeric', { readOnly: true }),
      col('reps', 'int', { readOnly: true }),
      col('estimated_1rm', 'numeric', { readOnly: true }),
      col('workout_set_id', 'uuid', { readOnly: true }),
      col('achieved_at', 'timestamptz', { readOnly: true }),
    ],
  },
  progression_recommendations: {
    name: 'progression_recommendations',
    columns: [
      col('exercise_id', 'uuid', { readOnly: true }),
      col('program_day_id', 'uuid', { readOnly: true }),
      col('for_date', 'date', { readOnly: true }),
      col('recommended_weight_lbs', 'numeric', { readOnly: true }),
      col('recommended_reps_min', 'int', { readOnly: true }),
      col('recommended_reps_max', 'int', { readOnly: true }),
      col('source', 'text', { readOnly: true }),
      col('model_version', 'text', { readOnly: true }),
      col('reason', 'text', { readOnly: true }),
      col('actual_weight_lbs', 'numeric', { readOnly: true }),
      col('actual_reps', 'int', { readOnly: true }),
      col('followed', 'bool', { readOnly: true }),
    ],
  },
};

export function tableDef(name: SyncPullTable): TableDef {
  // eslint-disable-next-line security/detect-object-injection -- name is a SyncPullTable literal, validated by the type system and by Zod at the API boundary.
  return TABLES[name];
}

export function writableColumns(table: SyncPullTable): ColumnDef[] {
  return tableDef(table).columns.filter((c) => c.writable);
}

/** field name -> column, for writable columns only. */
export function fieldToColumn(table: SyncPullTable): Map<string, ColumnDef> {
  return new Map(writableColumns(table).map((c) => [c.field, c]));
}

// ---------------------------------------------------------------------------
// Value normalization
// ---------------------------------------------------------------------------

function round(value: number, scale: number): number {
  const factor = 10 ** scale;
  return Math.round(value * factor) / factor;
}

/** Converts a value from pg (Date, number, string, parsed JSON) or from a request to canonical form. */
export function normalize(column: ColumnDef, value: unknown): NormalizedValue {
  if (value === null || value === undefined) return null;
  switch (column.type) {
    case 'timestamptz':
      return new Date(value as string | number | Date).toISOString();
    case 'numeric': {
      const n = typeof value === 'number' ? value : Number(value);
      return column.scale === undefined ? n : round(n, column.scale);
    }
    case 'int':
      return Number(value);
    case 'bool':
      return Boolean(value);
    case 'jsonb':
      return value as NormalizedValue;
    case 'uuid':
    case 'text':
    case 'date':
      return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

export function sameValue(a: NormalizedValue, b: NormalizedValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

// ---------------------------------------------------------------------------
// Row mapping (database row -> API row)
// ---------------------------------------------------------------------------

export interface DbRow {
  id: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  sync_version: number;
  [column: string]: unknown;
}

/** Maps a row selected with selectList() to its camelCase API shape. */
export function mapRow(table: SyncPullTable, row: DbRow): Record<string, unknown> {
  const out: Record<string, unknown> = { id: row.id };
  for (const column of tableDef(table).columns) {
    out[column.field] = normalize(column, row[column.name]);
  }
  out.createdAt = row.created_at.toISOString();
  out.updatedAt = row.updated_at.toISOString();
  out.deletedAt = row.deleted_at === null ? null : row.deleted_at.toISOString();
  out.syncVersion = row.sync_version;
  return out;
}

/** Column list for selects whose result goes through mapRow. */
export function selectList(table: SyncPullTable, alias?: string): string {
  const p = alias === undefined ? '' : `${alias}.`;
  const cols = ['id', ...tableDef(table).columns.map((c) => c.name)];
  cols.push('created_at', 'updated_at', 'deleted_at', 'sync_version');
  return cols.map((c) => `${p}${c}`).join(', ');
}
