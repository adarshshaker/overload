import { randomUUID } from 'node:crypto';

import type pg from 'pg';
import { afterAll, inject } from 'vitest';

import { createPool } from '../../src/db.js';
import { createLogger } from '../../src/logger.js';

/** A pool on the shared migrated database, closed after the file's tests. */
export function usePool(): pg.Pool {
  const pool = createPool(
    { databaseUrl: inject('databaseUrl') },
    createLogger({ logLevel: 'silent', nodeEnv: 'test' }),
  );
  afterAll(async () => {
    await pool.end();
  });
  return pool;
}

// A syntactically valid argon2id PHC string. Fixture users never log in.
const FIXTURE_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g';

async function one<T extends pg.QueryResultRow>(
  db: pg.Pool,
  sql: string,
  values: unknown[],
): Promise<T> {
  const { rows } = await db.query<T>(sql, values);
  const row = rows[0];
  if (!row) throw new Error('fixture insert returned no row');
  return row;
}

export async function createUser(
  db: pg.Pool,
  options: { timeZone?: string; maintenance?: number; adaptiveMaintenance?: number | null } = {},
): Promise<string> {
  const { id } = await one<{ id: string }>(
    db,
    'INSERT INTO users (email, password_hash, time_zone) VALUES ($1, $2, $3) RETURNING id',
    [`user-${randomUUID()}@overload.test`, FIXTURE_HASH, options.timeZone ?? 'UTC'],
  );
  if (options.maintenance !== undefined) {
    await db.query(
      `INSERT INTO user_profile (user_id, birth_year, sex, height_inches, weight_lbs, activity_level,
         maintenance_calories, adaptive_maintenance_calories)
       VALUES ($1, 1990, 'female', 65, 150, 'moderate', $2, $3)`,
      [id, options.maintenance, options.adaptiveMaintenance ?? null],
    );
  }
  return id;
}

export async function createExercise(db: pg.Pool, userId: string, name = 'Bench Press') {
  const { id } = await one<{ id: string }>(
    db,
    `INSERT INTO exercises (user_id, name, equipment_type, movement_pattern, muscle_group)
     VALUES ($1, $2, 'barbell', 'bilateral', 'chest') RETURNING id`,
    [userId, name],
  );
  return id;
}

export async function createProgramWithDays(db: pg.Pool, userId: string, dayNames: string[]) {
  const { id: programId } = await one<{ id: string }>(
    db,
    `INSERT INTO programs (user_id, name, is_active) VALUES ($1, 'Test Program', false) RETURNING id`,
    [userId],
  );
  const dayIds: string[] = [];
  for (const [index, name] of dayNames.entries()) {
    const { id } = await one<{ id: string }>(
      db,
      `INSERT INTO program_days (user_id, program_id, name, day_order) VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, programId, name, index + 1],
    );
    dayIds.push(id);
  }
  return { programId, dayIds };
}

export async function createWorkout(
  db: pg.Pool,
  userId: string,
  options: { localDate?: string; programId?: string; programDayId?: string } = {},
) {
  const localDate = options.localDate ?? '2026-12-14';
  const { id } = await one<{ id: string }>(
    db,
    `INSERT INTO workouts (user_id, program_id, program_day_id, local_date, started_at)
     VALUES ($1, $2, $3, $4::date, $4::date + time '18:00') RETURNING id`,
    [userId, options.programId ?? null, options.programDayId ?? null, localDate],
  );
  return id;
}

export async function addFood(db: pg.Pool, userId: string, localDate: string, calories: number) {
  await db.query(
    `INSERT INTO food_logs (user_id, local_date, meal_name, calories, source)
     VALUES ($1, $2, 'Meal', $3, 'manual')`,
    [userId, localDate, calories],
  );
}
