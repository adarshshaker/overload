# Overload API

<!-- Generated from the route registry and the Zod schemas in packages/shared by
     `pnpm --filter @overload/api docs:api`. Do not edit by hand. -->

The machine-readable OpenAPI 3.1 document is [openapi.json](./openapi.json).

- **Auth:** every endpoint except `/health`, `/ready` and `/auth/*` needs `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes; refresh with `POST /auth/refresh`.
- **Validation:** every body, query and path param is validated; unknown fields are rejected with `400 VALIDATION_ERROR`.
- **Ownership:** anything that is missing or belongs to another user is `404 NOT_FOUND`.
- **Lists** are cursor-paginated: pass `nextCursor` back as `cursor` until it is `null`.
- **Units:** weights in lbs; `localDate` is `YYYY-MM-DD` in the user’s time zone; instants are ISO 8601 UTC.

## Errors

Every error has this body:

```ts
{
  error: {
    code: string;
    message: string;
    issues?: Array<{
      path: string;
      message: string;
    }>;
  };
}
```

## Endpoints

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| GET | `/health` | no | Liveness |
| GET | `/ready` | no | Readiness: the database answers |
| POST | `/auth/register` | no | Create an account and sign in |
| POST | `/auth/login` | no | Sign in with email and password |
| POST | `/auth/refresh` | no | Rotate a refresh token |
| POST | `/auth/logout` | no | Sign out: revoke the refresh token family |
| GET | `/exercises` | yes | List exercises |
| POST | `/exercises` | yes | Create an exercise |
| GET | `/exercises/:id` | yes | Get an exercise |
| PATCH | `/exercises/:id` | yes | Update an exercise |
| DELETE | `/exercises/:id` | yes | Delete an exercise (soft delete) |
| GET | `/exercises/:id/trend` | yes | Strength trend: best estimated 1RM per training day |
| GET | `/exercises/:id/volume` | yes | Weekly volume of an exercise |
| GET | `/exercises/:id/last-session` | yes | What you did last time |
| GET | `/programs` | yes | List programs |
| POST | `/programs` | yes | Create a program |
| GET | `/programs/:id` | yes | Get a program with its days and their exercises |
| PATCH | `/programs/:id` | yes | Update a program |
| DELETE | `/programs/:id` | yes | Delete a program (soft delete, with its days and their exercises) |
| POST | `/programs/:id/activate` | yes | Make this the active program |
| POST | `/programs/:id/days` | yes | Add a day to a program (appended last) |
| PUT | `/programs/:id/days/order` | yes | Reorder the days of a program |
| GET | `/program-days/:id` | yes | Get a program day with its exercises |
| PATCH | `/program-days/:id` | yes | Rename a program day |
| DELETE | `/program-days/:id` | yes | Delete a program day (soft delete, with its exercises) |
| POST | `/program-days/:id/exercises` | yes | Add an exercise to a program day (appended last) |
| PUT | `/program-days/:id/exercises/order` | yes | Reorder the exercises of a program day |
| PATCH | `/program-day-exercises/:id` | yes | Update an exercise prescription on a program day |
| DELETE | `/program-day-exercises/:id` | yes | Remove an exercise from a program day (soft delete) |
| POST | `/workouts` | yes | Start a workout |
| POST | `/workouts/:id/finish` | yes | Finish a workout |
| GET | `/workouts` | yes | List workouts in a date range, newest first |
| GET | `/workouts/:id` | yes | Get a workout with its sets |
| POST | `/workouts/:id/sets` | yes | Log a set |
| PATCH | `/sets/:id` | yes | Edit a set |
| DELETE | `/sets/:id` | yes | Delete a set (soft delete) |
| GET | `/prs` | yes | Current personal records, overall and per program day |
| POST | `/sync/push` | yes | Push a batch of offline changes |
| GET | `/sync/pull` | yes | Pull every change since a sync version |

## Auth

### POST /auth/register

Create an account and sign in.

Password: 10 to 1024 characters, stored as an argon2id hash. Returns a token pair.

Auth: none.

Request body:

```ts
{
  email: string /* ≤ 254 chars, email */;
  password: string /* 10–1024 chars */;
  timeZone?: string /* ≤ 64 chars, /^(UTC|[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/ */;
}
```

Response `201`:

```ts
{
  userId: string /* uuid */;
  tokenType: "Bearer";
  accessToken: string;
  accessTokenExpiresAt: string /* date-time */;
  refreshToken: string /* /^[A-Za-z0-9_-]{43}$/ */;
  refreshTokenExpiresAt: string /* date-time */;
}
```

Errors: `400`, `409`, `429`, `500`.

### POST /auth/login

Sign in with email and password.

Unknown email and wrong password return the same 401. Repeated failures for an email lock it out temporarily (429), whether or not the account exists.

Auth: none.

Request body:

```ts
{
  email: string /* ≤ 254 chars, email */;
  password: string /* 1–1024 chars */;
}
```

Response `200`:

```ts
{
  userId: string /* uuid */;
  tokenType: "Bearer";
  accessToken: string;
  accessTokenExpiresAt: string /* date-time */;
  refreshToken: string /* /^[A-Za-z0-9_-]{43}$/ */;
  refreshTokenExpiresAt: string /* date-time */;
}
```

Errors: `400`, `401`, `429`, `500`.

### POST /auth/refresh

Rotate a refresh token.

Returns a new token pair and invalidates the refresh token sent. For 30 seconds after rotation the old token still returns a new pair (a retry after a lost response, or two simultaneous refreshes). Reusing a rotated token after that revokes its whole family (every session descended from the same login).

Auth: none.

Request body:

```ts
{
  refreshToken: string /* /^[A-Za-z0-9_-]{43}$/ */;
}
```

Response `200`:

```ts
{
  userId: string /* uuid */;
  tokenType: "Bearer";
  accessToken: string;
  accessTokenExpiresAt: string /* date-time */;
  refreshToken: string /* /^[A-Za-z0-9_-]{43}$/ */;
  refreshTokenExpiresAt: string /* date-time */;
}
```

Errors: `400`, `429`, `500`.

### POST /auth/logout

Sign out: revoke the refresh token family.

Always 204, whether or not the token was valid.

Auth: none.

Request body:

```ts
{
  refreshToken: string /* /^[A-Za-z0-9_-]{43}$/ */;
}
```

Response: `204 No Content`, no body.

Errors: `400`, `429`, `500`.

## Exercises

### GET /exercises

List exercises.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `cursor` | query | no | string /* ≤ 200 chars, /^[A-Za-z0-9_-]+$/ */ |
| `limit` | query | no | integer /* 1–200, default 50 */ |

Response `200`:

```ts
{
  items: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    name: string /* 1–100 chars */;
    equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
    movementPattern: "bilateral" | "unilateral";
    muscleGroup: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
    notes: string /* ≤ 2000 chars */ | null;
  }>;
  nextCursor: unknown;
}
```

Errors: `400`, `401`, `500`.

### POST /exercises

Create an exercise.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  name: string /* 1–100 chars */;
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  movementPattern: "bilateral" | "unilateral";
  muscleGroup: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
  notes?: string /* ≤ 2000 chars */ | null;
}
```

Response `201`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  movementPattern: "bilateral" | "unilateral";
  muscleGroup: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
  notes: string /* ≤ 2000 chars */ | null;
}
```

Errors: `400`, `401`, `409`, `500`.

### GET /exercises/:id

Get an exercise.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  movementPattern: "bilateral" | "unilateral";
  muscleGroup: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
  notes: string /* ≤ 2000 chars */ | null;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /exercises/:id

Update an exercise.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  name?: string /* 1–100 chars */;
  equipmentType?: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  movementPattern?: "bilateral" | "unilateral";
  muscleGroup?: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
  notes?: string /* ≤ 2000 chars */ | null;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  movementPattern: "bilateral" | "unilateral";
  muscleGroup: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
  notes: string /* ≤ 2000 chars */ | null;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### DELETE /exercises/:id

Delete an exercise (soft delete).

History (sets, records) keeps referencing it.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

### GET /exercises/:id/trend

Strength trend: best estimated 1RM per training day.

Overall, or only on one program day when programDayId is given.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |
| `from` | query | yes | string /* date */ |
| `to` | query | yes | string /* date */ |
| `programDayId` | query | no | string /* uuid */ |

Response `200`:

```ts
{
  points: Array<{
    localDate: string /* date */;
    setId: string /* uuid */;
    estimated1rm: number;
    weightLbs: number;
    reps: integer;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

### GET /exercises/:id/volume

Weekly volume of an exercise.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |
| `from` | query | yes | string /* date */ |
| `to` | query | yes | string /* date */ |

Response `200`:

```ts
{
  weeks: Array<{
    weekStart: string /* date */;
    sets: integer;
    reps: integer;
    volumeLbs: number;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

### GET /exercises/:id/last-session

What you did last time.

The most recent workout with live sets of this exercise (on the program day, when given), with those sets. session is null when there is none.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |
| `programDayId` | query | no | string /* uuid */ |
| `excludeWorkoutId` | query | no | string /* uuid */ |

Response `200`:

```ts
{
  session: {
    workoutId: string /* uuid */;
    localDate: string /* date */;
    startedAt: string /* date-time */;
    programDayId: string /* uuid */ | null;
    sets: Array<{
      id: string /* uuid */;
      createdAt: string /* date-time */;
      updatedAt: string /* date-time */;
      deletedAt: string /* date-time */ | null;
      syncVersion: integer /* ≥ 0 */;
      workoutId: string /* uuid */;
      exerciseId: string /* uuid */;
      setNumber: integer /* 1–100 */;
      reps: integer /* 1–100 */;
      weightLbs: number /* 0–2000, step 0.01 */;
      rpe: number /* 1–10, step 0.5 */ | null;
      programDayId: string /* uuid */ | null;
      estimated1rm: number;
      isPr: boolean;
    }>;
  } | null;
}
```

Errors: `400`, `401`, `404`, `500`.

## Programs

### GET /programs

List programs.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `cursor` | query | no | string /* ≤ 200 chars, /^[A-Za-z0-9_-]+$/ */ |
| `limit` | query | no | integer /* 1–200, default 50 */ |

Response `200`:

```ts
{
  items: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    name: string /* 1–100 chars */;
    description: string /* ≤ 2000 chars */ | null;
    isActive: boolean;
  }>;
  nextCursor: unknown;
}
```

Errors: `400`, `401`, `500`.

### POST /programs

Create a program.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  name: string /* 1–100 chars */;
  description?: string /* ≤ 2000 chars */ | null;
}
```

Response `201`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  description: string /* ≤ 2000 chars */ | null;
  isActive: boolean;
}
```

Errors: `400`, `401`, `409`, `500`.

### GET /programs/:id

Get a program with its days and their exercises.

Days and exercises are bounded (31 days, 50 exercises per day), so not paginated.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  description: string /* ≤ 2000 chars */ | null;
  isActive: boolean;
  days: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    programId: string /* uuid */;
    name: string /* 1–100 chars */;
    dayOrder: integer /* 1–31 */;
    exercises: Array<{
      id: string /* uuid */;
      createdAt: string /* date-time */;
      updatedAt: string /* date-time */;
      deletedAt: string /* date-time */ | null;
      syncVersion: integer /* ≥ 0 */;
      programDayId: string /* uuid */;
      exerciseId: string /* uuid */;
      position: integer /* 1–50 */;
      targetSets: integer /* 1–20 */;
      repRangeMin: integer /* 1–100 */;
      repRangeMax: integer /* 1–100 */;
      targetRpe: number /* 5–10, step 0.5 */ | null;
    }>;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /programs/:id

Update a program.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  name?: string /* 1–100 chars */;
  description?: string /* ≤ 2000 chars */ | null;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  description: string /* ≤ 2000 chars */ | null;
  isActive: boolean;
}
```

Errors: `400`, `401`, `404`, `500`.

### DELETE /programs/:id

Delete a program (soft delete, with its days and their exercises).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

### POST /programs/:id/activate

Make this the active program.

Deactivates every other program of the user in the same transaction.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  description: string /* ≤ 2000 chars */ | null;
  isActive: boolean;
}
```

Errors: `400`, `401`, `404`, `500`.

### POST /programs/:id/days

Add a day to a program (appended last).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  id?: string /* uuid */;
  name: string /* 1–100 chars */;
}
```

Response `201`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */;
  name: string /* 1–100 chars */;
  dayOrder: integer /* 1–31 */;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### PUT /programs/:id/days/order

Reorder the days of a program.

ids lists every live day of the program, in the new order.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  ids: Array<string /* uuid */> /* 1–31 items */;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  name: string /* 1–100 chars */;
  description: string /* ≤ 2000 chars */ | null;
  isActive: boolean;
  days: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    programId: string /* uuid */;
    name: string /* 1–100 chars */;
    dayOrder: integer /* 1–31 */;
    exercises: Array<{
      id: string /* uuid */;
      createdAt: string /* date-time */;
      updatedAt: string /* date-time */;
      deletedAt: string /* date-time */ | null;
      syncVersion: integer /* ≥ 0 */;
      programDayId: string /* uuid */;
      exerciseId: string /* uuid */;
      position: integer /* 1–50 */;
      targetSets: integer /* 1–20 */;
      repRangeMin: integer /* 1–100 */;
      repRangeMax: integer /* 1–100 */;
      targetRpe: number /* 5–10, step 0.5 */ | null;
    }>;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

### GET /program-days/:id

Get a program day with its exercises.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */;
  name: string /* 1–100 chars */;
  dayOrder: integer /* 1–31 */;
  exercises: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    programDayId: string /* uuid */;
    exerciseId: string /* uuid */;
    position: integer /* 1–50 */;
    targetSets: integer /* 1–20 */;
    repRangeMin: integer /* 1–100 */;
    repRangeMax: integer /* 1–100 */;
    targetRpe: number /* 5–10, step 0.5 */ | null;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /program-days/:id

Rename a program day.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  name: string /* 1–100 chars */;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */;
  name: string /* 1–100 chars */;
  dayOrder: integer /* 1–31 */;
}
```

Errors: `400`, `401`, `404`, `500`.

### DELETE /program-days/:id

Delete a program day (soft delete, with its exercises).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

### POST /program-days/:id/exercises

Add an exercise to a program day (appended last).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  id?: string /* uuid */;
  exerciseId: string /* uuid */;
  targetSets: integer /* 1–20 */;
  repRangeMin: integer /* 1–100 */;
  repRangeMax: integer /* 1–100 */;
  targetRpe?: number /* 5–10, step 0.5 */ | null;
}
```

Response `201`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programDayId: string /* uuid */;
  exerciseId: string /* uuid */;
  position: integer /* 1–50 */;
  targetSets: integer /* 1–20 */;
  repRangeMin: integer /* 1–100 */;
  repRangeMax: integer /* 1–100 */;
  targetRpe: number /* 5–10, step 0.5 */ | null;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### PUT /program-days/:id/exercises/order

Reorder the exercises of a program day.

ids lists every live exercise entry of the day, in the new order.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  ids: Array<string /* uuid */> /* 1–50 items */;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */;
  name: string /* 1–100 chars */;
  dayOrder: integer /* 1–31 */;
  exercises: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    programDayId: string /* uuid */;
    exerciseId: string /* uuid */;
    position: integer /* 1–50 */;
    targetSets: integer /* 1–20 */;
    repRangeMin: integer /* 1–100 */;
    repRangeMax: integer /* 1–100 */;
    targetRpe: number /* 5–10, step 0.5 */ | null;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /program-day-exercises/:id

Update an exercise prescription on a program day.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  exerciseId?: string /* uuid */;
  targetSets?: integer /* 1–20 */;
  repRangeMin?: integer /* 1–100 */;
  repRangeMax?: integer /* 1–100 */;
  targetRpe?: number /* 5–10, step 0.5 */ | null;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programDayId: string /* uuid */;
  exerciseId: string /* uuid */;
  position: integer /* 1–50 */;
  targetSets: integer /* 1–20 */;
  repRangeMin: integer /* 1–100 */;
  repRangeMax: integer /* 1–100 */;
  targetRpe: number /* 5–10, step 0.5 */ | null;
}
```

Errors: `400`, `401`, `404`, `500`.

### DELETE /program-day-exercises/:id

Remove an exercise from a program day (soft delete).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

## Workouts

### POST /workouts

Start a workout.

With programDayId, the program and day names are snapshotted onto the workout so history survives renames.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  programDayId?: string /* uuid */;
  localDate?: string /* date */;
  startedAt?: string /* date-time */;
}
```

Response `201`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */ | null;
  programDayId: string /* uuid */ | null;
  programName: string /* ≤ 100 chars */ | null;
  programDayName: string /* ≤ 100 chars */ | null;
  localDate: string /* date */;
  startedAt: string /* date-time */;
  endedAt: string /* date-time */ | null;
  durationMinutes: integer /* 0–1440 */ | null;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### POST /workouts/:id/finish

Finish a workout.

Sets endedAt (default now) and durationMinutes.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  endedAt?: string /* date-time */;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */ | null;
  programDayId: string /* uuid */ | null;
  programName: string /* ≤ 100 chars */ | null;
  programDayName: string /* ≤ 100 chars */ | null;
  localDate: string /* date */;
  startedAt: string /* date-time */;
  endedAt: string /* date-time */ | null;
  durationMinutes: integer /* 0–1440 */ | null;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### GET /workouts

List workouts in a date range, newest first.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `from` | query | yes | string /* date */ |
| `to` | query | yes | string /* date */ |
| `cursor` | query | no | string /* ≤ 200 chars, /^[A-Za-z0-9_-]+$/ */ |
| `limit` | query | no | integer /* 1–200, default 50 */ |

Response `200`:

```ts
{
  items: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    programId: string /* uuid */ | null;
    programDayId: string /* uuid */ | null;
    programName: string /* ≤ 100 chars */ | null;
    programDayName: string /* ≤ 100 chars */ | null;
    localDate: string /* date */;
    startedAt: string /* date-time */;
    endedAt: string /* date-time */ | null;
    durationMinutes: integer /* 0–1440 */ | null;
  }>;
  nextCursor: unknown;
}
```

Errors: `400`, `401`, `500`.

### GET /workouts/:id

Get a workout with its sets.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  programId: string /* uuid */ | null;
  programDayId: string /* uuid */ | null;
  programName: string /* ≤ 100 chars */ | null;
  programDayName: string /* ≤ 100 chars */ | null;
  localDate: string /* date */;
  startedAt: string /* date-time */;
  endedAt: string /* date-time */ | null;
  durationMinutes: integer /* 0–1440 */ | null;
  sets: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    workoutId: string /* uuid */;
    exerciseId: string /* uuid */;
    setNumber: integer /* 1–100 */;
    reps: integer /* 1–100 */;
    weightLbs: number /* 0–2000, step 0.01 */;
    rpe: number /* 1–10, step 0.5 */ | null;
    programDayId: string /* uuid */ | null;
    estimated1rm: number;
    isPr: boolean;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

## Sets

### POST /workouts/:id/sets

Log a set.

The estimated 1RM is computed by the database and PR detection runs in the same transaction; the response carries isPr.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  id?: string /* uuid */;
  exerciseId: string /* uuid */;
  setNumber: integer /* 1–100 */;
  reps: integer /* 1–100 */;
  weightLbs: number /* 0–2000, step 0.01 */;
  rpe?: number /* 1–10, step 0.5 */ | null;
}
```

Response `201`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  workoutId: string /* uuid */;
  exerciseId: string /* uuid */;
  setNumber: integer /* 1–100 */;
  reps: integer /* 1–100 */;
  weightLbs: number /* 0–2000, step 0.01 */;
  rpe: number /* 1–10, step 0.5 */ | null;
  programDayId: string /* uuid */ | null;
  estimated1rm: number;
  isPr: boolean;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### PATCH /sets/:id

Edit a set.

Recomputes the estimated 1RM and recalculates the PRs of the affected exercises from the remaining sets.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  exerciseId?: string /* uuid */;
  setNumber?: integer /* 1–100 */;
  reps?: integer /* 1–100 */;
  weightLbs?: number /* 0–2000, step 0.01 */;
  rpe?: number /* 1–10, step 0.5 */ | null;
}
```

Response `200`:

```ts
{
  id: string /* uuid */;
  createdAt: string /* date-time */;
  updatedAt: string /* date-time */;
  deletedAt: string /* date-time */ | null;
  syncVersion: integer /* ≥ 0 */;
  workoutId: string /* uuid */;
  exerciseId: string /* uuid */;
  setNumber: integer /* 1–100 */;
  reps: integer /* 1–100 */;
  weightLbs: number /* 0–2000, step 0.01 */;
  rpe: number /* 1–10, step 0.5 */ | null;
  programDayId: string /* uuid */ | null;
  estimated1rm: number;
  isPr: boolean;
}
```

Errors: `400`, `401`, `404`, `500`.

### DELETE /sets/:id

Delete a set (soft delete).

A PR the set held is recalculated from the remaining sets.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

## Personal records

### GET /prs

Current personal records, overall and per program day.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `cursor` | query | no | string /* ≤ 200 chars, /^[A-Za-z0-9_-]+$/ */ |
| `limit` | query | no | integer /* 1–200, default 50 */ |

Response `200`:

```ts
{
  items: Array<{
    id: string /* uuid */;
    createdAt: string /* date-time */;
    updatedAt: string /* date-time */;
    deletedAt: string /* date-time */ | null;
    syncVersion: integer /* ≥ 0 */;
    exerciseId: string /* uuid */;
    scope: "overall" | "program_day";
    programDayId: string /* uuid */ | null;
    weightLbs: number;
    reps: integer;
    estimated1rm: number;
    workoutSetId: string /* uuid */ | null;
    achievedAt: string /* date-time */;
  }>;
  nextCursor: unknown;
}
```

Errors: `400`, `401`, `500`.

## Sync

### POST /sync/push

Push a batch of offline changes.

Up to 500 changes, applied in one transaction: all or nothing.

Conflicts resolve per field, last write wins by the client timestamp of each field, with server receive time as the tiebreaker. Client timestamps in the future count as the receive time.

Idempotent: replaying a batch changes nothing (every result is unchanged).

Server-derived fields (estimated1rm, isPr, a set’s programDayId, personal records, recommendations) are rejected as unknown fields.

A change touching a row another user owns, or referencing one, fails the whole batch with 404.

Auth: bearer token.

Request body:

```ts
{
  changes: Array<
    | {
      op: "upsert";
      table: "exercises";
      id: string /* uuid */;
      fields: {
        name?: string /* 1–100 chars */;
        equipmentType?: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
        movementPattern?: "bilateral" | "unilateral";
        muscleGroup?: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
        notes?: string /* ≤ 2000 chars */ | null;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "programs";
      id: string /* uuid */;
      fields: {
        name?: string /* 1–100 chars */;
        description?: string /* ≤ 2000 chars */ | null;
        isActive?: boolean;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "program_days";
      id: string /* uuid */;
      fields: {
        programId?: string /* uuid */;
        name?: string /* 1–100 chars */;
        dayOrder?: integer /* 1–31 */;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "program_day_exercises";
      id: string /* uuid */;
      fields: {
        programDayId?: string /* uuid */;
        exerciseId?: string /* uuid */;
        position?: integer /* 1–50 */;
        targetSets?: integer /* 1–20 */;
        repRangeMin?: integer /* 1–100 */;
        repRangeMax?: integer /* 1–100 */;
        targetRpe?: number /* 5–10, step 0.5 */ | null;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "workouts";
      id: string /* uuid */;
      fields: {
        programId?: string /* uuid */ | null;
        programDayId?: string /* uuid */ | null;
        programName?: string /* ≤ 100 chars */ | null;
        programDayName?: string /* ≤ 100 chars */ | null;
        localDate?: string /* date */;
        startedAt?: string /* date-time */;
        endedAt?: string /* date-time */ | null;
        durationMinutes?: integer /* 0–1440 */ | null;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "workout_sets";
      id: string /* uuid */;
      fields: {
        workoutId?: string /* uuid */;
        exerciseId?: string /* uuid */;
        setNumber?: integer /* 1–100 */;
        reps?: integer /* 1–100 */;
        weightLbs?: number /* 0–2000, step 0.01 */;
        rpe?: number /* 1–10, step 0.5 */ | null;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "user_equipment";
      id: string /* uuid */;
      fields: {
        equipmentType?: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
        incrementsLbs?: Array<number /* 0–2000 */> /* 1–100 items */;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "body_weight_logs";
      id: string /* uuid */;
      fields: {
        localDate?: string /* date */;
        weightLbs?: number /* 50–1000, step 0.1 */;
        notes?: string /* ≤ 500 chars */ | null;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "food_logs";
      id: string /* uuid */;
      fields: {
        localDate?: string /* date */;
        mealName?: string /* 1–50 chars */;
        calories?: integer /* 0–10000 */;
        proteinG?: number /* 0–1000, step 0.1 */;
        carbsG?: number /* 0–1000, step 0.1 */;
        fatG?: number /* 0–1000, step 0.1 */;
        source?: "manual" | "label_photo" | "ai_estimate" | "barcode" | "food_photo";
        barcode?: string /* /^[0-9]{8,14}$/ */ | null;
        servingDescription?: string /* ≤ 200 chars */ | null;
        aiNotes?: string /* ≤ 2000 chars */ | null;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "water_logs";
      id: string /* uuid */;
      fields: {
        localDate?: string /* date */;
        amountOz?: number /* 0.1–300, step 0.1 */;
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "upsert";
      table: "sleep_logs";
      id: string /* uuid */;
      fields: {
        localDate?: string /* date */;
        sleepStart?: string /* date-time */;
        sleepEnd?: string /* date-time */;
        durationMinutes?: integer /* 0–1440 */;
        deepMinutes?: integer /* 0–1440 */ | null;
        remMinutes?: integer /* 0–1440 */ | null;
        lightMinutes?: integer /* 0–1440 */ | null;
        awakeMinutes?: integer /* 0–1440 */ | null;
        restingHr?: integer /* 20–250 */ | null;
        hrvMs?: number /* 0.1–500, step 0.1 */ | null;
        source?: "healthkit" | "health_connect" | "manual";
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
    | {
      op: "delete";
      table: "exercises" | "programs" | "program_days" | "program_day_exercises" | "workouts" | "workout_sets" | "user_equipment" | "body_weight_logs" | "food_logs" | "water_logs" | "sleep_logs";
      id: string /* uuid */;
      timestamp: string /* date-time */;
    }> /* 1–500 items */;
}
```

Response `200`:

```ts
{
  results: Array<{
    table: "exercises" | "programs" | "program_days" | "program_day_exercises" | "workouts" | "workout_sets" | "user_equipment" | "body_weight_logs" | "food_logs" | "water_logs" | "sleep_logs";
    id: string /* uuid */;
    status: "applied" | "unchanged" | "ignored";
  }>;
}
```

Errors: `400`, `401`, `404`, `409`, `413`, `500`.

### GET /sync/pull

Pull every change since a sync version.

Rows of the user changed after since, soft deletes included (deletedAt set), ordered by syncVersion. Repeat with nextSince while hasMore.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `since` | query | no | integer /* ≥ 0, default 0 */ |
| `limit` | query | no | integer /* 1–1000, default 500 */ |

Response `200`:

```ts
{
  changes: Array<
    | {
      table: "exercises";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        name: string /* 1–100 chars */;
        equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
        movementPattern: "bilateral" | "unilateral";
        muscleGroup: "chest" | "back" | "shoulders" | "biceps" | "triceps" | "forearms" | "quads" | "hamstrings" | "glutes" | "calves" | "core" | "full_body" | "other";
        notes: string /* ≤ 2000 chars */ | null;
      };
    }
    | {
      table: "programs";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        name: string /* 1–100 chars */;
        description: string /* ≤ 2000 chars */ | null;
        isActive: boolean;
      };
    }
    | {
      table: "program_days";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        programId: string /* uuid */;
        name: string /* 1–100 chars */;
        dayOrder: integer /* 1–31 */;
      };
    }
    | {
      table: "program_day_exercises";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        programDayId: string /* uuid */;
        exerciseId: string /* uuid */;
        position: integer /* 1–50 */;
        targetSets: integer /* 1–20 */;
        repRangeMin: integer /* 1–100 */;
        repRangeMax: integer /* 1–100 */;
        targetRpe: number /* 5–10, step 0.5 */ | null;
      };
    }
    | {
      table: "workouts";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        programId: string /* uuid */ | null;
        programDayId: string /* uuid */ | null;
        programName: string /* ≤ 100 chars */ | null;
        programDayName: string /* ≤ 100 chars */ | null;
        localDate: string /* date */;
        startedAt: string /* date-time */;
        endedAt: string /* date-time */ | null;
        durationMinutes: integer /* 0–1440 */ | null;
      };
    }
    | {
      table: "workout_sets";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        workoutId: string /* uuid */;
        exerciseId: string /* uuid */;
        setNumber: integer /* 1–100 */;
        reps: integer /* 1–100 */;
        weightLbs: number /* 0–2000, step 0.01 */;
        rpe: number /* 1–10, step 0.5 */ | null;
        programDayId: string /* uuid */ | null;
        estimated1rm: number;
        isPr: boolean;
      };
    }
    | {
      table: "user_equipment";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
        incrementsLbs: Array<number /* 0–2000 */> /* 1–100 items */;
      };
    }
    | {
      table: "body_weight_logs";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        localDate: string /* date */;
        weightLbs: number /* 50–1000, step 0.1 */;
        notes: string /* ≤ 500 chars */ | null;
      };
    }
    | {
      table: "food_logs";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        localDate: string /* date */;
        mealName: string /* 1–50 chars */;
        calories: integer /* 0–10000 */;
        proteinG: number /* 0–1000, step 0.1 */;
        carbsG: number /* 0–1000, step 0.1 */;
        fatG: number /* 0–1000, step 0.1 */;
        source: "manual" | "label_photo" | "ai_estimate" | "barcode" | "food_photo";
        barcode: string /* /^[0-9]{8,14}$/ */ | null;
        servingDescription: string /* ≤ 200 chars */ | null;
        aiNotes: string /* ≤ 2000 chars */ | null;
      };
    }
    | {
      table: "water_logs";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        localDate: string /* date */;
        amountOz: number /* 0.1–300, step 0.1 */;
      };
    }
    | {
      table: "sleep_logs";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        localDate: string /* date */;
        sleepStart: string /* date-time */;
        sleepEnd: string /* date-time */;
        durationMinutes: integer /* 0–1440 */;
        deepMinutes: integer /* 0–1440 */ | null;
        remMinutes: integer /* 0–1440 */ | null;
        lightMinutes: integer /* 0–1440 */ | null;
        awakeMinutes: integer /* 0–1440 */ | null;
        restingHr: integer /* 20–250 */ | null;
        hrvMs: number /* 0.1–500, step 0.1 */ | null;
        source: "healthkit" | "health_connect" | "manual";
      };
    }
    | {
      table: "personal_records";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        exerciseId: string /* uuid */;
        scope: "overall" | "program_day";
        programDayId: string /* uuid */ | null;
        weightLbs: number;
        reps: integer;
        estimated1rm: number;
        workoutSetId: string /* uuid */ | null;
        achievedAt: string /* date-time */;
      };
    }
    | {
      table: "progression_recommendations";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        exerciseId: string /* uuid */;
        programDayId: string /* uuid */ | null;
        forDate: string /* date */;
        recommendedWeightLbs: number;
        recommendedRepsMin: integer;
        recommendedRepsMax: integer;
        source: "rules" | "model";
        modelVersion: unknown;
        reason: string;
        actualWeightLbs: unknown;
        actualReps: integer | null;
        followed: unknown;
      };
    }>;
  nextSince: integer /* ≥ 0 */;
  hasMore: boolean;
}
```

Errors: `400`, `401`, `500`.
