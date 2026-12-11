# Enrollment System — Local Runbook

This runbook is for every agent and for Kath. It assumes Windows PowerShell in
the repository root. Never print `.env` values or paste real credentials into a
task, PR or screenshot.

## 1. Prerequisites

- Node.js >= 22.5 (the repo uses `node:sqlite` elsewhere).
- Docker Desktop (installed; start it before the database).
- Access to the Supabase project used for auth. The `.env` file already has the
  keys; it is gitignored.
- `gh` authenticated as a collaborator (`gh auth status`).

## 2. Local database

The local database is a Docker Postgres on port **5433** so it cannot collide
with the existing local Postgres on 5432.

Start/stop:

```powershell
docker start usc-enrollment-pg
docker stop usc-enrollment-pg
docker ps --filter name=usc-enrollment-pg
```

Connection (local only, not a secret):

```text
postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public
```

Create it the first time (recommended, reproducible):

```powershell
docker compose -f compose.enrollment.yml up -d
```

Or without Compose:

```powershell
docker run -d --name usc-enrollment-pg `
  -e POSTGRES_USER=usc `
  -e POSTGRES_PASSWORD=usc_dev_local `
  -e POSTGRES_DB=usc_attendance `
  -p 5433:5432 `
  -v usc-enrollment-pgdata:/var/lib/postgresql/data `
  postgres:16-alpine
```

Wait until `docker exec usc-enrollment-pg pg_isready -U usc -d usc_attendance`
succeeds.

### Native fallback (Docker engine hang)

On 2026-12-11 Docker Desktop's Linux engine hung during a Postgres checkpoint;
`docker kill` and `docker compose` stopped responding. A native Postgres 17
cluster from the installed binaries was used as a fallback on port **5434**:

```powershell
$bin = 'C:\Users\Lenovo\.zenlabs\pgsql\pgsql\bin'
$data = 'C:\Users\Lenovo\.local\opencode\pg-enrollment'
$env:PATH = "$bin;$env:PATH"
Start-Process -FilePath "$bin\postgres.exe" `
  -ArgumentList @('-D', $data, '-p', '5434') `
  -WindowStyle Hidden
& "$bin\createdb.exe" -h 127.0.0.1 -p 5434 -U usc usc_attendance
```

Connection: `postgresql://usc@127.0.0.1:5434/usc_attendance?schema=public`
(trust auth, local only). This is a fallback, not the default; the Docker
volume is preserved. Never use the fallback for anything but local tests.

## 3. Environment

The repository `.env` points at the shared Supabase database. **Override the
database for local work; do not edit `.env`.**

```powershell
$env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
```

Prisma reads `DIRECT_URL` as well as `DATABASE_URL`; set both. The Supabase URL
and keys remain from `.env`, so auth still works.

QR features also need `QR_SECRET` and (optionally) `STUDENT_QR_SECRET` in `.env`.
If they are missing, the QR sheet and attendance QR endpoints return a clear
"not configured" error. Generate local-only values without printing them:

```powershell
$qr = node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
$student = node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
Add-Content .env "`nQR_SECRET=$qr`nSTUDENT_QR_SECRET=$student"
```

## 4. Migrations

Apply the committed migrations to the local database:

```powershell
npx prisma migrate deploy
```

Rules:

- **Never** run `prisma migrate dev` or `prisma migrate reset` against a shared
  database.
- Migrations are additive. New columns are nullable or have defaults. New tables
  are additive.
- A migration must replay on a fresh database. Run the fresh-replay gate in
  `TEST-PLAN.md` before integrating schema work.
- If a migration fails, read the SQL and the database error. Do not mark it
  resolved without understanding it.

The baseline repair migration
`prisma/migrations/20261016015000_baseline_repairs` exists because production had
two manual schema objects. It is idempotent and safe on existing databases.

## 5. Seeds

Academic reference data:

```powershell
npx tsx prisma/seed_academic.ts
```

Demo enrollment catalog (once added):

```powershell
npx tsx prisma/seed_enrollment.ts
```

Seeds are idempotent and clearly labeled as demo where applicable. Never seed
real student data into a shared database.

## 6. Dev server

```powershell
$env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
npm run dev
```

The app opens on `http://localhost:3000` by default. The e2e runner uses
`http://127.0.0.1:3300` and starts its own dev server.

Login: use a Supabase auth account that has a matching `users` row in the local
database. Imported/provisioned students have no auth account until they claim
one. For UI testing, create a dedicated throwaway manager account through the
Supabase admin API and insert the matching Prisma row (see the e2e helpers).

## 7. E2E

The runner starts the dev server, a local email capture server and the suites:

```powershell
$env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
npm run test:e2e
```

The enrollment runner must support `E2E_ONLY=enrollment` so a single stream can
run without the full 27-suite batch. Test data is cleaned up by the suites and
by `cleanupLeftovers()` in `scripts/e2e/run.mts`.

## 8. Browser smoke and a11y

- Use Playwright (or the harness browser) against the local dev server.
- Manager account: a throwaway `@example.invalid` account with
  `role = super_admin` or `settings.manage`.
- Check console errors, failed requests, 360 px and 1280 px layouts, keyboard
  order and axe violations.
- Save screenshots under `.data/enrollment-smoke/` (gitignored) and link them in
  the task evidence.

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| `failed to connect to the docker API` | Start Docker Desktop and wait for the engine. |
| `port 5433 is already allocated` | `docker ps`; stop the conflicting container. |
| `relation "settings" does not exist` | You are on a database migrated before the baseline repair; recreate the local DB and replay. |
| Prisma client is stale | `npx prisma generate` (never `migrate dev`). |
| Supabase sign-in returns no session | Auth propagation delay; retry, or use the e2e helper. |
| E2E talks to the wrong database | Check `$env:DATABASE_URL`; `dotenv` does not override an existing env var. |
| A test leaves rows behind | Use the `@example.invalid` / `E2E-` prefixes and run the cleanup in `run.mts`; never delete real rows. |

## 10. Rollback

- Local database: stop the container, remove the volume only if you intend to
  lose the local state, then recreate and replay. Never remove a shared volume.
- Code: revert the task PR on `ssot/enrollment`; do not force-push.
- Schema: migrations are additive; roll back application code first. Do not drop
  columns or tables from shared databases.
- Production: out of scope until the owner approves the final migration.

## 11. Branch and merge

```powershell
git fetch origin
git switch ssot/enrollment
git merge origin/develop        # before each workstream
git switch -c feat/enr-T00xx-slug
# work, test, commit
git push -u origin feat/enr-T00xx-slug
gh pr create --base ssot/enrollment --fill
```

No rebase of shared branches, no force-push. The final integration is
`ssot/enrollment` → `develop`, merged by Kath or the owner after the M5 gate.

## 12. Secrets

- `.env` is gitignored. Never commit it.
- Never print `SUPABASE_SERVICE_ROLE_KEY`, `QR_SECRET`,
  `STUDENT_QR_SECRET`, `R2_SECRET_ACCESS_KEY` or any connection string with a
  password.
- If a secret leaks into a log or screenshot, stop, rotate it, and report the
  incident without repeating the value.
