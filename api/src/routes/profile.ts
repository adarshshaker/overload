import {
  CreateEquipmentRequestSchema,
  EquipmentPageSchema,
  type Profile,
  ProfileSchema,
  UpdateEquipmentRequestSchema,
  UpdateProfileRequestSchema,
  UserEquipmentSchema,
} from '@overload/shared';
import type pg from 'pg';

import { type Queryable, withUserTransaction } from '../db.js';
import { isPgError, PG_CHECK_VIOLATION } from '../db/pg-errors.js';
import { AppError, notFound } from '../errors.js';
import { type AnyRoute, defineRoute } from '../http/route.js';
import { applyChanges } from '../sync/engine.js';
import { fieldWrites } from '../sync/store.js';
import { crudRoutes } from './crud.js';

interface ProfileRow {
  birth_year: number;
  sex: Profile['sex'];
  height_inches: number;
  weight_lbs: number;
  activity_level: Profile['activityLevel'];
  weight_unit: Profile['weightUnit'];
  water_goal_oz: number;
  week_start: Profile['weekStart'];
  health_data_ai_consent: boolean;
  time_zone: string;
  maintenance_calories: number;
  adaptive_maintenance_calories: number | null;
  updated_at: Date;
}

const SELECT_PROFILE_SQL = `
SELECT p.birth_year, p.sex, p.height_inches, p.weight_lbs, p.activity_level, p.weight_unit,
       p.water_goal_oz, p.week_start, p.health_data_ai_consent, u.time_zone,
       p.maintenance_calories, p.adaptive_maintenance_calories, p.updated_at
FROM user_profile p JOIN users u ON u.id = p.user_id
WHERE p.user_id = $1 AND p.deleted_at IS NULL`;

function toProfile(row: ProfileRow): Profile {
  return {
    birthYear: row.birth_year,
    sex: row.sex,
    heightInches: row.height_inches,
    weightLbs: row.weight_lbs,
    activityLevel: row.activity_level,
    weightUnit: row.weight_unit,
    waterGoalOz: row.water_goal_oz,
    weekStart: row.week_start,
    healthDataAiConsent: row.health_data_ai_consent,
    timeZone: row.time_zone,
    maintenanceCalories: row.maintenance_calories,
    adaptiveMaintenanceCalories: row.adaptive_maintenance_calories,
    updatedAt: row.updated_at.toISOString(),
  };
}

async function loadProfile(db: Queryable, userId: string): Promise<Profile> {
  const { rows } = await db.query<ProfileRow>(SELECT_PROFILE_SQL, [userId]);
  const row = rows[0];
  if (!row) throw notFound('Profile');
  return toProfile(row);
}

export function createProfileRoutes(pool: pg.Pool): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: '/profile',
      tag: 'Profile',
      summary: 'Get the profile',
      description: '404 until the first PUT /profile.',
      auth: true,
      response: ProfileSchema,
      errors: [404],
      handler: ({ userId }) => loadProfile(pool, userId),
    }),
    defineRoute({
      method: 'put',
      path: '/profile',
      tag: 'Profile',
      summary: 'Create or update the profile',
      description:
        'Recomputes maintenanceCalories on every call: Mifflin-St Jeor (lbs and inches converted to kg and cm; male +5, female -161) times the activity multiplier (sedentary 1.2, light 1.375, moderate 1.55, active 1.725, very_active 1.9), rounded. Age is the local year minus birthYear and must be 13 to 120. Preferences left out keep their current value. The same fields also sync offline as the user_profile row (see Sync); healthDataAiConsent and timeZone change only here. healthDataAiConsent is consent to use sleep and recovery data with AI; the AI food endpoints do not need it. timeZone, when sent, changes the account time zone, which local dates and quotas follow.',
      auth: true,
      body: UpdateProfileRequestSchema,
      response: ProfileSchema,
      handler: ({ userId, body }) => {
        const now = Date.now();
        return withUserTransaction(pool, userId, async (client) => {
          if (body.timeZone !== undefined) {
            try {
              await client.query('UPDATE users SET time_zone = $2 WHERE id = $1', [
                userId,
                body.timeZone,
              ]);
            } catch (err) {
              if (isPgError(err, PG_CHECK_VIOLATION)) {
                throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request', [
                  { path: 'body.timeZone', message: 'Unknown time zone' },
                ]);
              }
              throw err;
            }
          }
          // Through the sync engine, so these edits carry field timestamps and merge with
          // offline edits; it also checks the age and recomputes maintenanceCalories.
          const { healthDataAiConsent, timeZone: _timeZone, ...fields } = body;
          await applyChanges(
            client,
            userId,
            [
              {
                table: 'user_profile',
                id: userId,
                op: 'upsert',
                fields: fieldWrites('user_profile', fields, now),
                path: 'body',
              },
            ],
            now,
          );
          // Not a synced field: only this endpoint changes it.
          if (healthDataAiConsent !== undefined) {
            await client.query(
              'UPDATE user_profile SET health_data_ai_consent = $2 WHERE user_id = $1',
              [userId, healthDataAiConsent],
            );
          }
          return loadProfile(client, userId);
        });
      },
    }),
    ...crudRoutes(pool, {
      table: 'user_equipment',
      path: '/equipment',
      tag: 'Equipment',
      what: 'Equipment item',
      create: CreateEquipmentRequestSchema,
      update: UpdateEquipmentRequestSchema,
      row: UserEquipmentSchema,
      page: EquipmentPageSchema,
      list: 'id',
      createDescription:
        'One item per equipment type (409 if the type exists). New accounts start with barbell plates 45, 35, 25, 10, 5 and 2.5 lb and dumbbells from 5 to 120 lb in 5 lb steps.',
    }),
  ];
}
