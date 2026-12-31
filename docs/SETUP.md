# Local setup

## Prerequisites

| Tool                                             | Version                                        | Install                                                |
| ------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------ |
| Node.js                                          | 24 (see `.nvmrc`)                              | `nvm install` or `fnm use`                             |
| pnpm                                             | 12.31 (see `packageManager` in `package.json`) | `corepack enable` or `npm i -g pnpm@12.31.0`           |
| [uv](https://docs.astral.sh/uv/)                 | 0.14+                                          | `brew install uv`                                      |
| Docker                                           | Docker Desktop 4.x+                            | Must be running for the database and integration tests |
| [gitleaks](https://github.com/gitleaks/gitleaks) | 8.x                                            | `brew install gitleaks` (the pre-commit hook needs it) |

uv installs the Python version pinned in `ml/.python-version` (3.12) by itself. You don't need a system Python.

## First-time setup

```sh
git clone https://github.com/adarshshaker/overload.git
cd overload
pnpm install          # also installs the git hooks (lefthook)
cp .env.example .env  # then edit values if you like; every variable is documented there
cd ml && uv sync && cd ..
```

`pnpm install` blocks dependency install scripts by default. The few packages that ship them are
listed under `allowBuilds` in `pnpm-workspace.yaml` with the reason each is safe to skip.

## Database

```sh
docker compose up -d --wait   # starts postgres (dev, named volume) and postgres-test (tmpfs)
docker compose ps             # both should show (healthy)
docker compose down           # stop; dev data stays in the overload-pgdata volume
docker compose down -v        # stop and delete the dev data
```

Both use the `pgvector/pgvector` Postgres 16 image and bind to `127.0.0.1` only.

| Service         | Host port (default)         | Database           | Data                           |
| --------------- | --------------------------- | ------------------ | ------------------------------ |
| `postgres`      | `POSTGRES_PORT` (5432)      | `POSTGRES_DB`      | named volume `overload-pgdata` |
| `postgres-test` | `POSTGRES_TEST_PORT` (5433) | `POSTGRES_TEST_DB` | tmpfs, wiped on stop           |

**Port already in use?** If you already run Postgres locally (Homebrew, Postgres.app), port 5432
is taken. Set `POSTGRES_PORT=5434` in `.env` and change the port in `DATABASE_URL` to match.

### Migrations

Versioned migrations live in `api/migrations` and run with node-pg-migrate. Most are plain SQL;
the pgvector one is TypeScript because it reads `EMBEDDING_DIMENSIONS`.

```sh
pnpm db:migrate               # apply all pending migrations to DATABASE_URL
pnpm db:migrate down          # roll back the latest migration
pnpm db:migrate down all      # roll back everything
pnpm --filter @overload/api db:migrate:create add-something   # new SQL migration file
```

Rules: every schema change is a **new** migration with both `-- Up Migration` and
`-- Down Migration` sections. Never edit a migration that has been applied anywhere shared.

Schema conventions, enforced by `api/test/integration/migrations.int.test.ts`:

- Every user-owned table has `id`, `user_id` (cascading to `users`), `created_at`, `updated_at`,
  `deleted_at` and `sync_version`, plus the `<table>_stamp_sync` trigger and a
  `(user_id, sync_version)` index. Add them with `SELECT attach_sync_columns('<table>')`.
- Child tables reference parents with a composite foreign key `(parent_id, user_id)`, so a row
  can never point at another user's data.
- Every foreign key has an index that leads with its selective column.

### Demo data

```sh
pnpm db:seed                          # demo@overload.test, password from SEED_DEMO_PASSWORD
pnpm db:seed --background-users 200   # plus 200 bulk users, for realistic query plans
```

The seed creates 12 weeks of training (an upper/lower split with progression and PRs), food, water,
body weight, sleep and recovery data, ending on the last completed Sunday. Re-running it replaces
the demo user. It refuses to run with `NODE_ENV=production`.

## API

```sh
pnpm --filter @overload/api dev   # tsx watch, reads ../.env
curl localhost:3000/health        # {"status":"ok"}: liveness, no dependencies
curl localhost:3000/ready         # {"status":"ready"} once the database answers, else 503
```

`pnpm dev` at the root runs every package's `dev` script in parallel.

If a required variable is missing or invalid, the API refuses to start and lists which ones
(names only, never values). Configuration lives in `api/src/config.ts`.

### Adding an environment variable

1. Add it to the Zod schema in `api/src/config.ts` and map it into `Config`.
2. Document it in `.env.example`: what it does, its default, and production notes.
3. Add a test in `api/src/config.test.ts`.
4. Never commit a real value. Production values live in the hosting platform's secret store.

### Rate limiting

A global per-IP limit applies to every route except `/health` (`RATE_LIMIT_MAX` requests per
`RATE_LIMIT_WINDOW_MS`). It uses express-rate-limit's **in-memory store**. That's fine for a single
API instance, but each instance counts separately. **If we ever run more than one API instance,
switch to a shared store** (e.g. Redis or Postgres via a `rate-limit-*` store package) so the limit
holds across instances.

Per-IP limiting only works if `TRUST_PROXY` matches the real number of reverse proxies. Locally
it is `false`. **Production on Railway must set `TRUST_PROXY=1`**, otherwise every request appears
to come from the proxy's IP and all users share one limit.

The AI endpoints, barcode lookups and `DELETE /me` also have **per-user** burst limits (same
in-memory store, same caveat). The per-user daily caps (`AI_DAILY_REQUEST_CAP`,
`EXPORT_DAILY_LIMIT`) are counted in Postgres (`usage_counters`), so they hold across restarts
and instances and reset at the user's local midnight.

### AI food features

`POST /food/label-scan` and `POST /food/estimate` call OpenAI from the server. Put
`OPENAI_API_KEY` in `.env` (never in the app). Without it those two endpoints answer
`503 AI_UNAVAILABLE` and everything else works. Logs record only the model, outcome, token
counts and latency of each call, never the image, the description or the model's answer.
Uploaded images are held in memory for the request only: never written to disk or stored.
Neither endpoint saves a log entry: the app shows the result and, once the user confirms, saves
it with `POST /food-logs`. They don't need the profile's `healthDataAiConsent`, which covers
sleep and recovery data only.

Try a label scan locally (with the API running and a fresh access token):

```sh
curl -s -X POST localhost:3000/food/label-scan \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -F "image=@/path/to/label.jpg"
```

## Background worker

Jobs run in a separate process from the API, using [pg-boss](https://github.com/timgit/pg-boss)
on the same database (it creates and upgrades its own `pgboss` schema on start):

```sh
pnpm --filter @overload/api dev:worker   # tsx watch, reads ../.env
pnpm --filter @overload/api worker       # production: node dist/worker.js (after build)
```

Deploy it as its own service with the same environment as the API. Running more than one worker
is safe: each job goes to one worker, and the 15-minute cron fires once across all of them.

- **`nightly-dispatch`** (every 15 minutes, UTC): enqueues `nightly-user` for every user whose
  local time is 04:00–04:59 (04:00 avoids the hours DST skips or repeats) and who hasn't had
  tonight's run yet.
- **`nightly-user`**: one user's nightly work, currently a no-op placeholder in
  `api/src/jobs/nightly.ts`. It is idempotent: the job id is derived from (user, local date), so
  repeated dispatches enqueue it once, and the handler records the run in `nightly_job_runs` in
  the same transaction as its work, so a retry never repeats it. Retries: 6, with exponential
  backoff from 30 seconds up to 30 minutes.

- **`refresh-token-cleanup`** (daily at 03:30 UTC): deletes refresh tokens that expired more
  than 7 days ago, in batches of 5,000. Idempotent; retries: 5, with exponential backoff from 1
  minute up to 1 hour.

Add nightly work inside `runNightly`'s transaction, scoped to `data.userId`.

## Tests

```sh
pnpm typecheck          # tsc in every package (strict)
pnpm lint               # ESLint (--max-warnings 0) + Prettier check
pnpm format             # Prettier write
pnpm test               # Vitest unit tests in every package
pnpm test:integration   # Testcontainers: starts a real pgvector Postgres in Docker
```

- Unit tests live next to the code (`*.test.ts`) or in `api/test/`.
- Integration tests are `*.int.test.ts` under `api/test/integration/` and only run with
  `pnpm test:integration`. They need Docker running but not `docker compose`, because
  Testcontainers starts its own container. The image is pinned in
  `api/test/integration/postgres.ts`; keep it in sync with `docker-compose.yml`.

## ML (Python)

```sh
cd ml
uv sync                     # install locked deps into ml/.venv
uv run ruff check           # lint
uv run ruff format --check  # formatting (uv run ruff format to fix)
uv run pytest               # tests
uv add --dev <pkg>==<ver>   # add a pinned dependency (ask first, per CLAUDE.md)
```

## Git hooks and secret scanning

lefthook installs a pre-commit hook that runs `gitleaks` on staged changes and blocks the commit
if it finds a secret. If gitleaks isn't installed, the hook fails rather than skipping. If it flags
a real secret, remove it and rotate it; it may already be in your shell history or editor backups.
CI runs the same scan over the full history.

## GitHub settings to turn on by hand

These can't be set from the repo. In **Settings** on GitHub:

1. **Branch protection on `main`** (Settings → Rules → Rulesets → New branch ruleset, target
   `main`):
   - Require a pull request before merging
   - Require status checks to pass, and add: `Typecheck, lint, unit tests`,
     `Integration tests (Testcontainers)`, `Python lint and tests (ml)`, `Secret scan (gitleaks)`,
     `Analyze (javascript-typescript)`, `Analyze (python)`. These appear in the list after CI has
     run once.
   - Require branches to be up to date before merging
   - Block force pushes, and restrict deletions
2. **Secret scanning** (Settings → Code security → Secret Protection): enable **secret scanning**
   and **push protection**, so GitHub rejects pushes that contain known secret formats.
3. **Dependabot** (Settings → Code security): enable **Dependabot alerts** and **Dependabot
   security updates**. Version updates are already configured in `.github/dependabot.yml`.
4. **Code scanning**: CodeQL is configured in `.github/workflows/codeql.yml`. Make sure GitHub's
   "default setup" for CodeQL stays **off**, or it will conflict with the workflow.
5. **Actions** (Settings → Actions → General):
   - Workflow permissions: **Read repository contents and packages permissions** (read-only default)
   - Turn on **Require actions to be pinned to a full-length commit SHA** if your plan offers it
   - Leave "Allow GitHub Actions to create and approve pull requests" off
