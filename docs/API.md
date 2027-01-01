# Overload API

<!-- Generated from the route registry and the Zod schemas in packages/shared by
     `pnpm --filter @overload/api docs:api`. Do not edit by hand. -->

The machine-readable OpenAPI 3.1 document is [openapi.json](./openapi.json).

- **Auth:** every endpoint except `/health`, `/ready` and `/auth/*` needs `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes; refresh with `POST /auth/refresh`.
- **Validation:** every body, query and path param is validated; unknown fields are rejected with `400 VALIDATION_ERROR`.
- **Ownership:** anything that is missing or belongs to another user is `404 NOT_FOUND`.
- **Lists** are cursor-paginated: pass `nextCursor` back as `cursor` until it is `null`.
- **Units:** weights in lbs; `localDate` is `YYYY-MM-DD` in the user’s time zone; instants are ISO 8601 UTC.
- **AI and consent:** the AI food endpoints (`POST /food/label-scan`, `POST /food/estimate`) do not need `healthDataAiConsent`: they send only the photo or description the user submits for that request. `healthDataAiConsent` covers sleep and recovery data, which no AI feature may use without it. It changes only through `PUT /profile`, never through sync.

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
| GET | `/me/export` | yes | Download all of your data as JSON |
| DELETE | `/me` | yes | Delete your account and all of its data |
| GET | `/profile` | yes | Get the profile |
| PUT | `/profile` | yes | Create or update the profile |
| GET | `/equipment` | yes | List equipment items |
| POST | `/equipment` | yes | Create a equipment item |
| GET | `/equipment/:id` | yes | Get a equipment item |
| PATCH | `/equipment/:id` | yes | Update a equipment item |
| DELETE | `/equipment/:id` | yes | Delete a equipment item (soft delete) |
| GET | `/body-weight` | yes | List body-weight logs in a date range, newest first |
| POST | `/body-weight` | yes | Create a body-weight log |
| GET | `/body-weight/summary` | yes | Daily or weekly body-weight summary |
| GET | `/body-weight/:id` | yes | Get a body-weight log |
| PATCH | `/body-weight/:id` | yes | Update a body-weight log |
| DELETE | `/body-weight/:id` | yes | Delete a body-weight log (soft delete) |
| GET | `/water` | yes | List water logs in a date range, newest first |
| POST | `/water` | yes | Create a water log |
| GET | `/water/summary` | yes | Daily or weekly water summary |
| GET | `/water/:id` | yes | Get a water log |
| PATCH | `/water/:id` | yes | Update a water log |
| DELETE | `/water/:id` | yes | Delete a water log (soft delete) |
| GET | `/food-logs` | yes | List food logs in a date range, newest first |
| POST | `/food-logs` | yes | Create a food log |
| GET | `/food-logs/:id` | yes | Get a food log |
| PATCH | `/food-logs/:id` | yes | Update a food log |
| DELETE | `/food-logs/:id` | yes | Delete a food log (soft delete) |
| GET | `/nutrition/daily` | yes | Totals and entries for one local date |
| GET | `/nutrition/weekly-deficit` | yes | Rolling calorie deficit for a Monday-start week |
| GET | `/food/barcode/:code` | yes | Look up a barcode in Open Food Facts |
| POST | `/food/label-scan` | yes | Read a Nutrition Facts label from a photo |
| POST | `/food/estimate` | yes | Estimate calories and macros from a description |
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

## Account

### GET /me/export

Download all of your data as JSON.

A JSON file with every row you own in every table (password and token hashes left out), as one consistent snapshot, streamed. At most 3 exports per day (429 after that).

Auth: bearer token.

Response `200`: `application/json`. Sent as an attachment: { format: "overload-export", version: 1, exportedAt, user, tables: { <table>: [rows] } }. Rows use the stored column names.

Errors: `400`, `401`, `429`, `500`.

### DELETE /me

Delete your account and all of its data.

Requires the current password again (403 if wrong; 5 attempts per 15 minutes). Hard-deletes the account and every row it owns in one transaction and revokes every session: refresh tokens are deleted and access tokens stop working immediately. Cannot be undone.

Auth: bearer token.

Request body:

```ts
{
  password: string /* 1–1024 chars */;
}
```

Response: `204 No Content`, no body.

Errors: `400`, `401`, `403`, `429`, `500`.

## Profile

### GET /profile

Get the profile.

404 until the first PUT /profile.

Auth: bearer token.

Response `200`:

```ts
{
  birthYear: integer;
  sex: "male" | "female";
  heightInches: number;
  weightLbs: number;
  activityLevel: "sedentary" | "light" | "moderate" | "active" | "very_active";
  weightUnit: "lbs" | "kg";
  waterGoalOz: integer;
  weekStart: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
  healthDataAiConsent: boolean;
  timeZone: string;
  maintenanceCalories: integer;
  adaptiveMaintenanceCalories: integer | null;
  updatedAt: string /* date-time */;
}
```

Errors: `400`, `401`, `404`, `500`.

### PUT /profile

Create or update the profile.

Recomputes maintenanceCalories on every call: Mifflin-St Jeor (lbs and inches converted to kg and cm; male +5, female -161) times the activity multiplier (sedentary 1.2, light 1.375, moderate 1.55, active 1.725, very_active 1.9), rounded. Age is the local year minus birthYear and must be 13 to 120. Preferences left out keep their current value. The same fields also sync offline as the user_profile row (see Sync); healthDataAiConsent and timeZone change only here. healthDataAiConsent is consent to use sleep and recovery data with AI; the AI food endpoints do not need it. timeZone, when sent, changes the account time zone, which local dates and quotas follow.

Auth: bearer token.

Request body:

```ts
{
  birthYear: integer /* 1900–2100 */;
  sex: "male" | "female";
  heightInches: number /* 36–108, step 0.1 */;
  weightLbs: number /* 50–1000, step 0.1 */;
  activityLevel: "sedentary" | "light" | "moderate" | "active" | "very_active";
  weightUnit?: "lbs" | "kg";
  waterGoalOz?: integer /* 1–512 */;
  weekStart?: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
  healthDataAiConsent?: boolean;
  timeZone?: string /* ≤ 64 chars, /^(UTC|[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/ */;
}
```

Response `200`:

```ts
{
  birthYear: integer;
  sex: "male" | "female";
  heightInches: number;
  weightLbs: number;
  activityLevel: "sedentary" | "light" | "moderate" | "active" | "very_active";
  weightUnit: "lbs" | "kg";
  waterGoalOz: integer;
  weekStart: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
  healthDataAiConsent: boolean;
  timeZone: string;
  maintenanceCalories: integer;
  adaptiveMaintenanceCalories: integer | null;
  updatedAt: string /* date-time */;
}
```

Errors: `400`, `401`, `500`.

## Equipment

### GET /equipment

List equipment items.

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
    equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
    incrementsLbs: Array<number /* 0–2000 */> /* 1–100 items */;
  }>;
  nextCursor: string | null;
}
```

Errors: `400`, `401`, `500`.

### POST /equipment

Create a equipment item.

One item per equipment type (409 if the type exists). New accounts start with barbell plates 45, 35, 25, 10, 5 and 2.5 lb and dumbbells from 5 to 120 lb in 5 lb steps.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  incrementsLbs: Array<number /* 0–2000 */> /* 1–100 items */;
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
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  incrementsLbs: Array<number /* 0–2000 */> /* 1–100 items */;
}
```

Errors: `400`, `401`, `409`, `500`.

### GET /equipment/:id

Get a equipment item.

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
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  incrementsLbs: Array<number /* 0–2000 */> /* 1–100 items */;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /equipment/:id

Update a equipment item.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  equipmentType?: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  incrementsLbs?: Array<number /* 0–2000 */> /* 1–100 items */;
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
  equipmentType: "barbell" | "dumbbell" | "machine" | "cable" | "bodyweight" | "other";
  incrementsLbs: Array<number /* 0–2000 */> /* 1–100 items */;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### DELETE /equipment/:id

Delete a equipment item (soft delete).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

## Body weight

### GET /body-weight

List body-weight logs in a date range, newest first.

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
    localDate: string /* date */;
    weightLbs: number /* 50–1000, step 0.1 */;
    notes: string /* ≤ 500 chars */ | null;
  }>;
  nextCursor: string | null;
}
```

Errors: `400`, `401`, `500`.

### POST /body-weight

Create a body-weight log.

One weigh-in per local date: a second one for the same date is a 409.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  localDate: string /* date */;
  weightLbs: number /* 50–1000, step 0.1 */;
  notes?: string /* ≤ 500 chars */ | null;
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
  localDate: string /* date */;
  weightLbs: number /* 50–1000, step 0.1 */;
  notes: string /* ≤ 500 chars */ | null;
}
```

Errors: `400`, `401`, `409`, `500`.

### GET /body-weight/summary

Daily or weekly body-weight summary.

period=day: one bucket per weigh-in, with trendLbs the mean of the weigh-ins in the 7 days ending that day (it looks back before from). period=week: one bucket per Monday-start week with a weigh-in, with trendLbs the change in average from the previous such week. Range at most 366 days.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `from` | query | yes | string /* date */ |
| `to` | query | yes | string /* date */ |
| `period` | query | no | "day" \| "week" |

Response `200`:

```ts
{
  period: "day" | "week";
  from: string /* date */;
  to: string /* date */;
  buckets: Array<{
    start: string /* date */;
    end: string /* date */;
    count: integer;
    averageLbs: number;
    minLbs: number;
    maxLbs: number;
    trendLbs: number | null;
  }>;
}
```

Errors: `400`, `401`, `500`.

### GET /body-weight/:id

Get a body-weight log.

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
  localDate: string /* date */;
  weightLbs: number /* 50–1000, step 0.1 */;
  notes: string /* ≤ 500 chars */ | null;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /body-weight/:id

Update a body-weight log.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  localDate?: string /* date */;
  weightLbs?: number /* 50–1000, step 0.1 */;
  notes?: string /* ≤ 500 chars */ | null;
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
  localDate: string /* date */;
  weightLbs: number /* 50–1000, step 0.1 */;
  notes: string /* ≤ 500 chars */ | null;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### DELETE /body-weight/:id

Delete a body-weight log (soft delete).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

## Water

### GET /water

List water logs in a date range, newest first.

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
    localDate: string /* date */;
    amountOz: number /* 0.1–300, step 0.1 */;
  }>;
  nextCursor: string | null;
}
```

Errors: `400`, `401`, `500`.

### POST /water

Create a water log.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  localDate: string /* date */;
  amountOz: number /* 0.1–300, step 0.1 */;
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
  localDate: string /* date */;
  amountOz: number /* 0.1–300, step 0.1 */;
}
```

Errors: `400`, `401`, `409`, `500`.

### GET /water/summary

Daily or weekly water summary.

Every day of the range is counted, including days with no water. period=week groups days into Monday-start weeks (days says how many of the week fall in the range). goalOz is the profile water goal (64 without a profile). Range at most 366 days.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `from` | query | yes | string /* date */ |
| `to` | query | yes | string /* date */ |
| `period` | query | no | "day" \| "week" |

Response `200`:

```ts
{
  period: "day" | "week";
  from: string /* date */;
  to: string /* date */;
  goalOz: integer;
  buckets: Array<{
    start: string /* date */;
    end: string /* date */;
    days: integer;
    totalOz: number;
    averagePerDayOz: number;
    daysGoalMet: integer;
  }>;
}
```

Errors: `400`, `401`, `500`.

### GET /water/:id

Get a water log.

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
  localDate: string /* date */;
  amountOz: number /* 0.1–300, step 0.1 */;
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /water/:id

Update a water log.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  localDate?: string /* date */;
  amountOz?: number /* 0.1–300, step 0.1 */;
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
  localDate: string /* date */;
  amountOz: number /* 0.1–300, step 0.1 */;
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### DELETE /water/:id

Delete a water log (soft delete).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

## Food logs

### GET /food-logs

List food logs in a date range, newest first.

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
  }>;
  nextCursor: string | null;
}
```

Errors: `400`, `401`, `500`.

### POST /food-logs

Create a food log.

For manual entries and for saving a barcode or label-scan result (source barcode needs barcode). AI estimates are created by POST /food/estimate.

Auth: bearer token.

Request body:

```ts
{
  id?: string /* uuid */;
  localDate: string /* date */;
  mealName: string /* 1–50 chars */;
  calories: integer /* 0–10000 */;
  proteinG?: number /* 0–1000, step 0.1 */;
  carbsG?: number /* 0–1000, step 0.1 */;
  fatG?: number /* 0–1000, step 0.1 */;
  source?: "manual" | "label_photo" | "barcode" | "ai_estimate";
  barcode?: string /* /^[0-9]{8,14}$/ */ | null;
  servingDescription?: string /* ≤ 200 chars */ | null;
  aiNotes?: string /* ≤ 2000 chars */ | null;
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
}
```

Errors: `400`, `401`, `409`, `500`.

### GET /food-logs/:id

Get a food log.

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
}
```

Errors: `400`, `401`, `404`, `500`.

### PATCH /food-logs/:id

Update a food log.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Request body:

```ts
{
  localDate?: string /* date */;
  mealName?: string /* 1–50 chars */;
  calories?: integer /* 0–10000 */;
  proteinG?: number /* 0–1000, step 0.1 */;
  carbsG?: number /* 0–1000, step 0.1 */;
  fatG?: number /* 0–1000, step 0.1 */;
  servingDescription?: string /* ≤ 200 chars */ | null;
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
}
```

Errors: `400`, `401`, `404`, `409`, `500`.

### DELETE /food-logs/:id

Delete a food log (soft delete).

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `id` | path | yes | string /* uuid */ |

Response: `204 No Content`, no body.

Errors: `400`, `401`, `404`, `500`.

## Nutrition

### GET /nutrition/daily

Totals and entries for one local date.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `date` | query | yes | string /* date */ |

Response `200`:

```ts
{
  date: string /* date */;
  totals: {
    calories: integer;
    proteinG: number;
    carbsG: number;
    fatG: number;
  };
  maintenanceCalories: integer | null;
  entryCount: integer;
  entries: Array<{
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
  }>;
}
```

Errors: `400`, `401`, `500`.

### GET /nutrition/weekly-deficit

Rolling calorie deficit for a Monday-start week.

From Monday through Sunday, or through today for the current week: intake against maintenance (adaptive when known, else the formula) times the days elapsed. weekOf is any date in the week and defaults to today. 404 without a profile; 400 for a week that has not started.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `weekOf` | query | no | string /* date */ |

Response `200`:

```ts
{
  weekStart: string /* date */;
  asOf: string /* date */;
  daysElapsed: integer;
  maintenancePerDay: integer;
  maintenanceSource: "adaptive" | "formula";
  intake: integer;
  deficit: integer;
  days: Array<{
    localDate: string /* date */;
    dayNumber: integer;
    intake: integer;
    cumulativeIntake: integer;
    cumulativeMaintenance: integer;
    cumulativeDeficit: integer;
  }>;
}
```

Errors: `400`, `401`, `404`, `500`.

## Food

### GET /food/barcode/:code

Look up a barcode in Open Food Facts.

EAN-8, UPC-A or EAN-13 with a valid check digit (400 otherwise). Calories and macros per 100 g and, when the product lists a serving, per serving. Results are cached for 30 days (not-found for 1 day); a stale entry is served if Open Food Facts is down. Names, brands and serving text come from a crowd-sourced database: render them as plain text only. Nothing is saved to the log: POST /food-logs with source barcode to do that.

Auth: bearer token.

| Parameter | In | Required | Type |
| --- | --- | --- | --- |
| `code` | path | yes | string /* /^[0-9]{8,13}$/ */ |

Response `200`:

```ts
{
  barcode: string;
  name: string | null;
  brand: string | null;
  servingDescription: string | null;
  servingGrams: number | null;
  per100g: {
    calories: integer;
    proteinG: number | null;
    carbsG: number | null;
    fatG: number | null;
  };
  perServing: {
    calories: integer;
    proteinG: number | null;
    carbsG: number | null;
    fatG: number | null;
  } | null;
  source: "open_food_facts";
  fetchedAt: string /* date-time */;
}
```

Errors: `400`, `401`, `404`, `500`, `502`.

### POST /food/label-scan

Read a Nutrition Facts label from a photo.

The file type is checked from its bytes (JPEG or PNG; HEIC is refused with 415), then the image is re-encoded with all metadata (EXIF, GPS) removed and read by the vision model. Impossible values (negative numbers, macros heavier than the serving) are 422. Calories that miss 4/4/9 times the macros by more than 25% are returned with the calories_macros_mismatch warning, since fiber, sugar alcohols and rounding make valid labels miss it. Does not need healthDataAiConsent (that covers sleep and recovery data). The image is never stored. Nothing is saved to the log: POST /food-logs with source label_photo to do that. Counts toward the per-user AI rate limit and daily cap.

Auth: bearer token.

Request body: `multipart/form-data` with one file in the `image` field and no other fields. One JPEG or PNG photo, at most 3 MB and 25 megapixels.

Response `200`:

```ts
{
  servingDescription: string | null;
  servingGrams: number | null;
  calories: integer;
  proteinG: number;
  carbsG: number;
  fatG: number;
  warnings: Array<"calories_macros_mismatch">;
}
```

Errors: `400`, `401`, `413`, `415`, `422`, `429`, `500`, `503`, `504`.

### POST /food/estimate

Estimate calories and macros from a description.

The model splits the meal into items and gives each a low (modest portion) and high (generous portion) value; each food appears once (a dish’s ingredients are not listed again). The logged calories and macros are the midpoint of the summed low-high range plus a 10% margin (AI_ESTIMATE_MARGIN); range returns the full low and high totals so the app can show them. Impossible values are 422; calories that miss 4/4/9 times the macros are returned with the calories_macros_mismatch warning. Does not need healthDataAiConsent (that covers sleep and recovery data). Nothing is saved: after the user confirms, POST /food-logs with source ai_estimate and the returned aiNotes. Counts toward the per-user AI rate limit and daily cap.

Auth: bearer token.

Request body:

```ts
{
  description: string /* 1–500 chars */;
}
```

Response `200`:

```ts
{
  calories: integer;
  proteinG: number;
  carbsG: number;
  fatG: number;
  range: {
    low: {
      calories: integer;
      proteinG: number;
      carbsG: number;
      fatG: number;
    };
    high: {
      calories: integer;
      proteinG: number;
      carbsG: number;
      fatG: number;
    };
  };
  items: Array<{
    name: string;
    caloriesLow: integer;
    caloriesHigh: integer;
  }>;
  assumptions: Array<string>;
  aiNotes: string | null;
  warnings: Array<"calories_macros_mismatch">;
}
```

Errors: `400`, `401`, `422`, `429`, `500`, `503`, `504`.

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
  nextCursor: string | null;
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
  nextCursor: string | null;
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
  nextCursor: string | null;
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
  nextCursor: string | null;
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

user_profile is one row per user and its id must be the user’s id (400 otherwise), so edits from several devices merge per field. Its maintenanceCalories is recomputed on every write; maintenanceCalories, adaptiveMaintenanceCalories and healthDataAiConsent are rejected as unknown fields (healthDataAiConsent changes only through PUT /profile). It cannot be deleted (400).

Auth: bearer token.

Request body:

```ts
{
  changes: Array<
    | {
      op: "upsert";
      table: "user_profile";
      id: string /* uuid */;
      fields: {
        birthYear?: integer /* 1900–2100 */;
        sex?: "male" | "female";
        heightInches?: number /* 36–108, step 0.1 */;
        weightLbs?: number /* 50–1000, step 0.1 */;
        activityLevel?: "sedentary" | "light" | "moderate" | "active" | "very_active";
        weightUnit?: "lbs" | "kg";
        waterGoalOz?: integer /* 1–512 */;
        weekStart?: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
      };
      fieldTimestamps: Record<string, string /* date-time */>;
    }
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
      table: "user_profile" | "exercises" | "programs" | "program_days" | "program_day_exercises" | "workouts" | "workout_sets" | "user_equipment" | "body_weight_logs" | "food_logs" | "water_logs" | "sleep_logs";
      id: string /* uuid */;
      timestamp: string /* date-time */;
    }> /* 1–500 items */;
}
```

Response `200`:

```ts
{
  results: Array<{
    table: "user_profile" | "exercises" | "programs" | "program_days" | "program_day_exercises" | "workouts" | "workout_sets" | "user_equipment" | "body_weight_logs" | "food_logs" | "water_logs" | "sleep_logs";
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
      table: "user_profile";
      row: {
        id: string /* uuid */;
        createdAt: string /* date-time */;
        updatedAt: string /* date-time */;
        deletedAt: string /* date-time */ | null;
        syncVersion: integer /* ≥ 0 */;
        birthYear: integer /* 1900–2100 */;
        sex: "male" | "female";
        heightInches: number /* 36–108, step 0.1 */;
        weightLbs: number /* 50–1000, step 0.1 */;
        activityLevel: "sedentary" | "light" | "moderate" | "active" | "very_active";
        weightUnit: "lbs" | "kg";
        waterGoalOz: integer /* 1–512 */;
        weekStart: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
        maintenanceCalories: integer;
        adaptiveMaintenanceCalories: integer | null;
        healthDataAiConsent: boolean;
      };
    }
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
        modelVersion: string | null;
        reason: string;
        actualWeightLbs: number | null;
        actualReps: integer | null;
        followed: boolean | null;
      };
    }>;
  nextSince: integer /* ≥ 0 */;
  hasMore: boolean;
}
```

Errors: `400`, `401`, `500`.
