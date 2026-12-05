# DG Coaching

An online fitness coaching platform built with Next.js (App Router) and Supabase.

- **Coaches** manage clients, an exercise library, and programme templates; they review client workout logs, weekly check-ins, measurements, and keep private notes.
- **Clients** follow their assigned programme, log workouts set by set, submit weekly check-ins, track measurements, and upload private progress photos.

## Stack

- Next.js 16 (App Router, server components, `src/proxy.ts` for auth-aware routing)
- Supabase: Postgres + Auth + Storage, with row-level security throughout
- Tailwind CSS 4
- Playwright for end-to-end tests

## Setup

1. Copy `.env.local.example` to `.env.local` and fill in your Supabase project URL and anon key (Project Settings → API).
2. Apply the migrations in `supabase/migrations/` (via `supabase db push` or the SQL editor).
3. Optionally run `supabase/seed.sql` to create demo accounts and data.
4. `npm install && npm run dev`

### Demo accounts (from seed.sql)

All with password `password123`:

| Role | Email |
| --- | --- |
| Coach | alex@coach.com |
| Client | sarah@example.com (plus marcus@, emma@, james@, olivia@example.com) |

New sign-ups from the login page always create **client** accounts; coach accounts are created manually.

## Data model notes

- Programme **templates** have `client_id = null`. Assigning a programme to a client creates a **copy** (`client_id` + `original_programme_id` set) via the `copy_programme_for_client` RPC, so RLS lets the client read it and the coach can tweak it per client.
- Progress photos live in the private `progress-photos` storage bucket under `<client_uuid>/…`; the app renders them through short-lived signed URLs.

## Environments & deployment

The running services belong to the app's owner (Supabase org and Vercel team both named **DG Coaching**). The code stays in this repo.

| Env | Supabase project | Used by |
| --- | --- | --- |
| Prod | `8dimitar's Project` (`lvvhcdffnojfmritptca`, `eu-west-1`) | the live site, real accounts only (no demo seed) |
| Test | `dgcoaching-test` (`jtukkwtraklzovuxvngi`, `eu-west-1`) | local `npm run dev`, e2e tests, seeded demo data |

- The frontend is the Vercel project `dg-coaching` in team `dg-coaching` (Hobby). Live at **https://dg-coaching.vercel.app**.
- **Deploys run from GitHub Actions**, not Vercel's Git integration: `.github/workflows/deploy.yml` builds on every push to `main` (or a manual run) and uploads the prebuilt output with the Vercel CLI. Vercel cannot import a personal repo its account does not own, so the Git integration is not an option. The workflow needs the repo secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. If the owner revokes the token, deploys fail until a new one is stored.
- **This repo must stay public for deploys to work.** On the Hobby plan Vercel checks the commit author of every deployment from a private repo, CLI deploys included, and marks commits not authored by the team owner as `BLOCKED` (`TEAM_ACCESS_REQUIRED`). Public repos are exempt. Making the repo private again requires moving the Vercel team to Pro with the developer as a member.
- Production deploys come from `deploy.yml`. The issue bot also makes CLI preview deploys, whose Preview env vars point at the test project.
- Vercel holds `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` for the Production environment, and the workflow pulls them at build time. The key is the project's **publishable** key (`sb_publishable_…`). `.env.local` keeps local dev on the test project.
- Schema changes: apply new files in `supabase/migrations/` with `.github/issue-bot/migrate.sh "<connection string>"`, test first, prod when the change ships. It records each applied file in `app_migrations.applied` on that database (0001-0008 were recorded by hand on 2026-12-04), so apply migrations only through it, or the issue bot's view of the schema goes stale. Use the session pooler connection string (port 5432).

## Issue bot

`.github/workflows/issue-bot.yml` reacts to the owner (`8dimitar`) opening an issue or commenting on one, plus a nightly sweep at 03:00 UTC for anything missed.

1. Claude implements the issue with e2e tests on a PR branch `bot/issue-N`. A separate job checks the change, applies any new migration to **test**, and runs lint, build and the full e2e suite.
2. It deploys a **Vercel preview** (Preview env vars point at the test Supabase project, so he tries it with the demo accounts) and comments the link on the issue.
3. He replies with feedback (Claude updates the PR and posts a new preview) or **"approve"**: the bot merges main into the branch, reruns every check, applies the migration to **prod**, merges and deploys production.
4. If another approved change reached main first and this one no longer goes in cleanly (a conflict, a taken migration number, failing tests), Claude updates it on top of main without asking him again, and the bot retries the release once before handing it over.

- Runs are queued one at a time because they share the test database. Each run re-reads the issue once its turn comes, so duplicates are dropped, and after a run that handled something the bot sweeps for anything a dropped queued run missed. A comment he writes while Claude is working is answered by the next run: bot comments record (hidden) which of his comments Claude had read. The regular E2E workflow skips `bot/` branches for the same reason.
- Migration numbers only need to be unused, not higher than main's: Claude picks one above both main and the test database's tracker, so parallel changes never collide.

- `bot:question`: Claude asked the owner something; his reply continues it.
- `bot:preview`: a preview is waiting for his feedback or approval.
- `bot:stuck`: needs the developer. Remove the label to retry from his latest comment.
- `bot:retry`: set by the bot when `bot:stuck` is removed, so the retry survives even if its queued run is dropped.
- The bot may only add purely additive migrations (`.github/issue-bot/check-migration.mjs`). Anything that drops, renames, rewrites rows or changes access to existing tables is handed to the developer, because prod has no backups.
- Secrets: `CLAUDE_CODE_OAUTH_TOKEN`, `TEST_SUPABASE_URL`, `TEST_SUPABASE_ANON_KEY`, `TEST_DATABASE_URL`, `PROD_DATABASE_URL`. Run it on demand from the Actions tab, optionally for one issue number.
- Prod auth currently **auto-confirms** signups (Supabase's built-in mailer only delivers to team members). Set up custom SMTP and re-enable email confirmation before opening signups to strangers. If the site gets a custom domain, update the auth site URL and redirect allow-list to match.
- Signups always create client accounts. To make a coach, have them sign up in the app, then set `role = 'coach'` on their `profiles` row.
- Both Supabase projects are on the free tier: they pause after about a week without traffic and have no backups.

## Changing app text

All user-facing copy lives in `src/content/copy.json`; see [docs/how-to-change-text.md](docs/how-to-change-text.md) for the non-developer workflow.

## Tests

```bash
npm run test:e2e      # requires the seeded demo accounts
npm run test:e2e:ui
```

The suite signs in as the demo coach and demo client (see `e2e/credentials.ts`) and runs against the dev server on port 3000, which Playwright starts automatically.
