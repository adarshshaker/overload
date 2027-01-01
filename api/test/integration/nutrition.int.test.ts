import type {
  BodyWeightLog,
  BodyWeightSummary,
  FoodLog,
  NutritionDaily,
  Page,
  Profile,
  UserEquipment,
  WaterSummary,
  WeeklyDeficitResponse,
} from '@overload/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DUMBBELLS_LBS,
  DEFAULT_PLATES_LBS,
} from '../../src/nutrition/default-equipment.js';
import { call, registerUser, useApi } from './api.js';

const { app } = useApi();

const PROFILE = {
  birthYear: 1990,
  sex: 'male',
  heightInches: 70,
  weightLbs: 180,
  activityLevel: 'moderate',
} as const;

describe('profile', () => {
  it('is 404 until set, then stores the body and the computed maintenance', async () => {
    const user = await registerUser(app, 'America/New_York');
    await call(app, user, 'get', '/profile', { status: 404 });

    const profile = await call<Profile>(app, user, 'put', '/profile', {
      body: PROFILE,
      status: 200,
    });
    // Age is the local year (2026 or later) minus 1990. At 36: BMR 1782.716 + 5 x (30 - 36)
    // = 1752.716, x 1.55 = 2716.71 -> 2717. Computed from the user's local (New York) year, as
    // the server does, so the test holds in later years and in the hours around New Year when
    // the UTC year is already the next one.
    const nyYear = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' }).format(
        new Date(),
      ),
    );
    const age = nyYear - 1990;
    const kg = 180 * 0.45359237;
    const expected = Math.round((10 * kg + 6.25 * 177.8 - 5 * age + 5) * 1.55);
    expect(profile).toMatchObject({
      ...PROFILE,
      maintenanceCalories: expected,
      adaptiveMaintenanceCalories: null,
      weightUnit: 'lbs',
      waterGoalOz: 64,
      weekStart: 'monday',
      healthDataAiConsent: false,
      timeZone: 'America/New_York',
    });
    expect(await call<Profile>(app, user, 'get', '/profile')).toEqual(profile);
  });

  it('recomputes maintenance on every update and keeps unspecified preferences', async () => {
    const user = await registerUser(app);
    await call(app, user, 'put', '/profile', {
      body: { ...PROFILE, waterGoalOz: 100, weightUnit: 'kg' },
      status: 200,
    });
    const before = await call<Profile>(app, user, 'get', '/profile');
    const after = await call<Profile>(app, user, 'put', '/profile', {
      body: { ...PROFILE, sex: 'female', activityLevel: 'sedentary' },
      status: 200,
    });
    // Same body, female (-161 instead of +5) and sedentary (1.2 instead of 1.55).
    const age = new Date().getUTCFullYear() - 1990;
    const bmrFemale = 10 * 180 * 0.45359237 + 6.25 * 177.8 - 5 * age - 161;
    expect(after.maintenanceCalories).toBe(Math.round(bmrFemale * 1.2));
    expect(after.maintenanceCalories).not.toBe(before.maintenanceCalories);
    expect(after).toMatchObject({ waterGoalOz: 100, weightUnit: 'kg' });
  });

  it('changes the time zone, and rejects unknown zones and impossible ages', async () => {
    const user = await registerUser(app);
    const profile = await call<Profile>(app, user, 'put', '/profile', {
      body: { ...PROFILE, timeZone: 'Asia/Tokyo' },
      status: 200,
    });
    expect(profile.timeZone).toBe('Asia/Tokyo');
    await call(app, user, 'put', '/profile', {
      body: { ...PROFILE, timeZone: 'Mars/Olympus_Mons' },
      status: 400,
    });
    await call(app, user, 'put', '/profile', {
      body: { ...PROFILE, birthYear: 2020 },
      status: 400,
    });
    await call(app, user, 'put', '/profile', { body: { ...PROFILE, extra: 1 }, status: 400 });
    await call(app, user, 'put', '/profile', {
      body: { ...PROFILE, activityLevel: undefined },
      status: 400,
    });
  });
});

describe('equipment', () => {
  it('starts with standard plates and 5 lb dumbbell steps', async () => {
    const user = await registerUser(app);
    const page = await call<Page<UserEquipment>>(app, user, 'get', '/equipment');
    const byType = new Map(page.items.map((e) => [e.equipmentType, e.incrementsLbs]));
    expect(byType.get('barbell')).toEqual([45, 35, 25, 10, 5, 2.5]);
    expect(byType.get('barbell')).toEqual(DEFAULT_PLATES_LBS);
    expect(byType.get('dumbbell')).toEqual(DEFAULT_DUMBBELLS_LBS);
    expect(DEFAULT_DUMBBELLS_LBS.slice(0, 3)).toEqual([5, 10, 15]);
    expect(DEFAULT_DUMBBELLS_LBS.every((w, i, all) => i === 0 || w - (all[i - 1] ?? 0) === 5)).toBe(
      true,
    );
  });

  it('supports create, update, delete; one item per type', async () => {
    const user = await registerUser(app);
    const machine = await call<UserEquipment>(app, user, 'post', '/equipment', {
      body: { equipmentType: 'machine', incrementsLbs: [10] },
    });
    await call(app, user, 'post', '/equipment', {
      body: { equipmentType: 'machine', incrementsLbs: [5] },
      status: 409,
    });
    const updated = await call<UserEquipment>(app, user, 'patch', `/equipment/${machine.id}`, {
      body: { incrementsLbs: [5, 10] },
    });
    expect(updated.incrementsLbs).toEqual([5, 10]);
    await call(app, user, 'delete', `/equipment/${machine.id}`);
    await call(app, user, 'get', `/equipment/${machine.id}`, { status: 404 });

    const other = await registerUser(app);
    await call(app, other, 'get', `/equipment/${updated.id}`, { status: 404 });
  });
});

describe('body weight', () => {
  it('CRUD, one weigh-in per day, date-range pages', async () => {
    const user = await registerUser(app);
    const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
    const logs: BodyWeightLog[] = [];
    for (const [i, localDate] of days.entries()) {
      logs.push(
        await call<BodyWeightLog>(app, user, 'post', '/body-weight', {
          body: { localDate, weightLbs: 180 - i },
        }),
      );
    }
    await call(app, user, 'post', '/body-weight', {
      body: { localDate: '2026-12-01', weightLbs: 170 },
      status: 409,
    });

    const first = await call<Page<BodyWeightLog>>(app, user, 'get', '/body-weight', {
      query: { from: '2026-12-01', to: '2026-12-31', limit: '2' },
    });
    expect(first.items.map((l) => l.localDate)).toEqual(['2026-12-03', '2026-12-02']);
    const second = await call<Page<BodyWeightLog>>(app, user, 'get', '/body-weight', {
      query: { from: '2026-12-01', to: '2026-12-31', limit: '2', cursor: first.nextCursor ?? '' },
    });
    expect(second.items.map((l) => l.localDate)).toEqual(['2026-12-01']);
    expect(second.nextCursor).toBeNull();

    const id = logs[0]?.id ?? '';
    const patched = await call<BodyWeightLog>(app, user, 'patch', `/body-weight/${id}`, {
      body: { weightLbs: 181.5, notes: 'after travel' },
    });
    expect(patched).toMatchObject({ weightLbs: 181.5, notes: 'after travel' });
    await call(app, user, 'delete', `/body-weight/${id}`);
    await call(app, user, 'get', `/body-weight/${id}`, { status: 404 });
  });

  it('summarizes by day (7-day trend) and by Monday-start week', async () => {
    const user = await registerUser(app);
    // Mon 2026-12-07 .. Sun 2026-12-13, then Mon 2026-12-14 and Tue 2026-12-15.
    const weights: [string, number][] = [
      ['2026-12-07', 180],
      ['2026-12-09', 179],
      ['2026-12-13', 178],
      ['2026-12-14', 177],
      ['2026-12-15', 176],
    ];
    for (const [localDate, weightLbs] of weights) {
      await call(app, user, 'post', '/body-weight', { body: { localDate, weightLbs } });
    }
    const daily = await call<BodyWeightSummary>(app, user, 'get', '/body-weight/summary', {
      query: { from: '2026-12-13', to: '2026-12-15', period: 'day' },
    });
    expect(daily.buckets).toEqual([
      // 7 days ending 12-13 include 12-07, 12-09, 12-13: (180 + 179 + 178) / 3 = 179.
      {
        start: '2026-12-13',
        end: '2026-12-13',
        count: 1,
        averageLbs: 178,
        minLbs: 178,
        maxLbs: 178,
        trendLbs: 179,
      },
      // 12-08..12-14: 179, 178, 177 -> 178.
      {
        start: '2026-12-14',
        end: '2026-12-14',
        count: 1,
        averageLbs: 177,
        minLbs: 177,
        maxLbs: 177,
        trendLbs: 178,
      },
      // 12-09..12-15: 179, 178, 177, 176 -> 177.5.
      {
        start: '2026-12-15',
        end: '2026-12-15',
        count: 1,
        averageLbs: 176,
        minLbs: 176,
        maxLbs: 176,
        trendLbs: 177.5,
      },
    ]);

    const weekly = await call<BodyWeightSummary>(app, user, 'get', '/body-weight/summary', {
      query: { from: '2026-12-07', to: '2026-12-20', period: 'week' },
    });
    expect(weekly.buckets).toEqual([
      {
        start: '2026-12-07',
        end: '2026-12-13',
        count: 3,
        averageLbs: 179,
        minLbs: 178,
        maxLbs: 180,
        trendLbs: null,
      },
      {
        start: '2026-12-14',
        end: '2026-12-20',
        count: 2,
        averageLbs: 176.5,
        minLbs: 176,
        maxLbs: 177,
        trendLbs: -2.5,
      },
    ]);

    await call(app, user, 'get', '/body-weight/summary', {
      query: { from: '2026-01-01', to: '2027-06-01' },
      status: 400,
    });
  });
});

describe('water', () => {
  it('CRUD and daily and weekly totals against the goal', async () => {
    const user = await registerUser(app);
    await call(app, user, 'put', '/profile', {
      body: { ...PROFILE, waterGoalOz: 80 },
      status: 200,
    });
    const entries: [string, number][] = [
      ['2026-12-14', 40],
      ['2026-12-14', 50],
      ['2026-12-15', 30],
      ['2026-12-21', 100],
    ];
    for (const [localDate, amountOz] of entries) {
      await call(app, user, 'post', '/water', { body: { localDate, amountOz } });
    }

    const daily = await call<WaterSummary>(app, user, 'get', '/water/summary', {
      query: { from: '2026-12-14', to: '2026-12-16' },
    });
    expect(daily.goalOz).toBe(80);
    expect(daily.buckets).toEqual([
      {
        start: '2026-12-14',
        end: '2026-12-14',
        days: 1,
        totalOz: 90,
        averagePerDayOz: 90,
        daysGoalMet: 1,
      },
      {
        start: '2026-12-15',
        end: '2026-12-15',
        days: 1,
        totalOz: 30,
        averagePerDayOz: 30,
        daysGoalMet: 0,
      },
      {
        start: '2026-12-16',
        end: '2026-12-16',
        days: 1,
        totalOz: 0,
        averagePerDayOz: 0,
        daysGoalMet: 0,
      },
    ]);

    const weekly = await call<WaterSummary>(app, user, 'get', '/water/summary', {
      query: { from: '2026-12-14', to: '2026-12-22', period: 'week' },
    });
    expect(weekly.buckets).toEqual([
      // 7 days, 120 oz -> 17.1 / day.
      {
        start: '2026-12-14',
        end: '2026-12-20',
        days: 7,
        totalOz: 120,
        averagePerDayOz: 17.1,
        daysGoalMet: 1,
      },
      // Only Mon and Tue are in the range.
      {
        start: '2026-12-21',
        end: '2026-12-27',
        days: 2,
        totalOz: 100,
        averagePerDayOz: 50,
        daysGoalMet: 1,
      },
    ]);

    const page = await call<Page<{ id: string }>>(app, user, 'get', '/water', {
      query: { from: '2026-12-14', to: '2026-12-14' },
    });
    expect(page.items).toHaveLength(2);
    const id = page.items[0]?.id ?? '';
    await call(app, user, 'patch', `/water/${id}`, { body: { amountOz: 12 } });
    await call(app, user, 'delete', `/water/${id}`);
    await call(app, user, 'get', `/water/${id}`, { status: 404 });
  });
});

describe('food logs and nutrition', () => {
  it('CRUD for manual entries; barcode entries need the barcode; aiNotes only for ai_estimate', async () => {
    const user = await registerUser(app);
    const log = await call<FoodLog>(app, user, 'post', '/food-logs', {
      body: {
        localDate: '2026-12-14',
        mealName: 'Lunch',
        calories: 650,
        proteinG: 40.5,
        carbsG: 70,
        fatG: 20,
      },
    });
    expect(log).toMatchObject({ source: 'manual', aiNotes: null, barcode: null });
    await call(app, user, 'post', '/food-logs', {
      body: { localDate: '2026-12-14', mealName: 'Bar', calories: 200, source: 'barcode' },
      status: 400,
    });
    // A confirmed POST /food/estimate result is saved here with its notes.
    const estimated = await call<FoodLog>(app, user, 'post', '/food-logs', {
      body: {
        localDate: '2026-12-14',
        mealName: 'Dinner',
        calories: 780,
        source: 'ai_estimate',
        aiNotes: '- Assumed a large bowl',
      },
    });
    expect(estimated).toMatchObject({ source: 'ai_estimate', aiNotes: '- Assumed a large bowl' });
    // Notes on any other source, and the on-device classifier's source, are refused.
    await call(app, user, 'post', '/food-logs', {
      body: { localDate: '2026-12-14', mealName: 'X', calories: 1, aiNotes: 'injected' },
      status: 400,
    });
    await call(app, user, 'post', '/food-logs', {
      body: { localDate: '2026-12-14', mealName: 'X', calories: 1, source: 'food_photo' },
      status: 400,
    });
    const edited = await call<FoodLog>(app, user, 'patch', `/food-logs/${log.id}`, {
      body: { calories: 700 },
    });
    expect(edited.calories).toBe(700);
    await call(app, user, 'delete', `/food-logs/${log.id}`);
    await call(app, user, 'get', `/food-logs/${log.id}`, { status: 404 });
  });

  it('GET /nutrition/daily totals the day and lists its entries', async () => {
    const user = await registerUser(app);
    await call(app, user, 'put', '/profile', { body: PROFILE, status: 200 });
    for (const [mealName, calories, proteinG] of [
      ['Breakfast', 400, 30.2],
      ['Lunch', 650, 45.1],
    ] as const) {
      await call(app, user, 'post', '/food-logs', {
        body: { localDate: '2026-12-14', mealName, calories, proteinG, carbsG: 50, fatG: 10 },
      });
    }
    await call(app, user, 'post', '/food-logs', {
      body: { localDate: '2026-12-15', mealName: 'Other day', calories: 999 },
    });
    const daily = await call<NutritionDaily>(app, user, 'get', '/nutrition/daily', {
      query: { date: '2026-12-14' },
    });
    expect(daily.totals).toEqual({ calories: 1050, proteinG: 75.3, carbsG: 100, fatG: 20 });
    expect(daily.entryCount).toBe(2);
    expect(daily.entries.map((e) => e.mealName)).toEqual(['Breakfast', 'Lunch']);
    expect(daily.maintenanceCalories).toBeGreaterThan(2000);

    const empty = await call<NutritionDaily>(app, user, 'get', '/nutrition/daily', {
      query: { date: '2026-01-01' },
    });
    expect(empty).toMatchObject({ entryCount: 0, entries: [], totals: { calories: 0 } });
  });

  it('GET /nutrition/weekly-deficit counts Monday through Sunday for a past week', async () => {
    const user = await registerUser(app);
    await call(app, user, 'get', '/nutrition/weekly-deficit', {
      query: { weekOf: '2026-12-09' },
      status: 404,
    });
    const profile = await call<Profile>(app, user, 'put', '/profile', {
      body: PROFILE,
      status: 200,
    });
    // Mon 12-07: 2000, Wed 12-09: 1500, Sun 12-13: 3000. Mon 12-14 is the next week.
    for (const [localDate, calories] of [
      ['2026-12-07', 2000],
      ['2026-12-09', 1500],
      ['2026-12-13', 3000],
      ['2026-12-14', 5000],
    ] as const) {
      await call(app, user, 'post', '/food-logs', {
        body: { localDate, mealName: 'Day', calories },
      });
    }
    const week = await call<WeeklyDeficitResponse>(app, user, 'get', '/nutrition/weekly-deficit', {
      query: { weekOf: '2026-12-10' },
    });
    expect(week).toMatchObject({
      weekStart: '2026-12-07',
      asOf: '2026-12-13',
      daysElapsed: 7,
      maintenancePerDay: profile.maintenanceCalories,
      maintenanceSource: 'formula',
      intake: 6500,
      deficit: profile.maintenanceCalories * 7 - 6500,
    });
    expect(week.days).toHaveLength(7);

    const future = await request(app)
      .get('/nutrition/weekly-deficit')
      .query({ weekOf: '2099-01-05' })
      .set(user.auth);
    expect(future.status).toBe(400);
  });
});
