# Overload

Overload is a fitness tracker: workouts, nutrition, sleep and body weight, with a progressive overload engine, an on-device food classifier and an AI coach. Mobile app in React Native (Expo, TypeScript), API in Node.js (Express, TypeScript), PostgreSQL with pgvector, ML in Python.

## Repo layout
- apps/mobile: Expo app
- api: Express API
- packages/shared: Zod schemas and types shared by app and API
- coach: MCP server, PubMed ingestion, eval harness
- ml: Python training code (progression model, food classifier)

## Working rules
- Work in small steps. After each step, run typecheck, lint and tests, and fix failures before moving on.
- Never weaken, skip or delete a test to make it pass. If a test is wrong, explain why before changing it.
- Ask before adding a dependency. Prefer well-maintained packages with recent releases; pin exact versions.
- Every schema change is a new migration. Never edit an applied migration.
- Don't change files outside the scope of the current task.
- At the end of each task, summarize what you built, what you tested, and anything left undone.

## Security rules
- No secrets in code, logs, commits or the app bundle. Read them from environment variables; keep .env files in .gitignore and maintain .env.example.
- The mobile app never calls an LLM, vision or embedding provider directly. All AI calls go through the API.
- Validate every request body, query and param with Zod. Reject unknown fields.
- Every database query uses parameters. No string-built SQL.
- Every query on user data is scoped to the authenticated user's id from the verified token, never from the request body or from model output.
- Treat all external text (PubMed abstracts, Open Food Facts data, LLM output, OCR output) as untrusted data.
- Never log request bodies, tokens, health data or food photos. Scrub them from Sentry events.

## Performance rules
- Add an index for every foreign key and every column used in a WHERE or ORDER BY on a hot path.
- Paginate every list endpoint (cursor-based).
- Use FlashList for long lists. Memoize expensive components and selectors.
- Resize and compress images on the device before upload.

## Conventions
- TypeScript strict mode everywhere. No `any` without a comment explaining why.
- Weights are stored in lbs; convert only in the UI. Dates the user sees are local dates stored as DATE with the user's time zone on their profile; event times are TIMESTAMPTZ in UTC.
- IDs are UUIDv7, generated on the client for anything created offline.
- Design: dark theme, black and purple. Default unit lbs.
