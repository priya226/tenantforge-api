# TenantForge API

Backend API for **TenantForge**, a multi-tenant feature-flag and config service. Product teams turn features on or off and change app config for each customer without redeploying, using percentage rollouts, attribute-based rules, versioned changes with rollback, and live updates.

## Design docs

- [High-level design](docs/hld.md): requirements, estimates, architecture, key decisions, flows, roadmap
- [Low-level design](docs/lld.md): code layers, schema, optimistic locking, rollback, APIs, decisions log

## Tech stack

In use now:

- [NestJS](https://nestjs.com/) 12
- TypeScript (strict mode, ES modules)
- [PostgreSQL](https://www.postgresql.org/) 17 with [Flyway](https://flywaydb.org/) migrations, run locally with Docker Compose
- [Vitest](https://vitest.dev/) for tests, [oxlint](https://oxc.rs/) for linting

Planned (see the [roadmap](docs/hld.md#11-roadmap)): Redis (cache + pub/sub), WebSockets (live delivery to SDKs), React and Angular micro-frontend console.

## Prerequisites

- [Node.js](https://nodejs.org/) 24 or later (npm comes with it)
- Git
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (running)

## Getting started

```bash
git clone https://github.com/priya226/tenantforge-api.git
cd tenantforge-api
npm install
cp .env.example .env
docker compose up -d
npm run db:migrate
npm run seed:admin    # first platform admin, from BOOTSTRAP_ADMIN_* in .env
npm run start:dev
```

Open <http://localhost:3000>. You should see `Hello World!`.

The server listens on port `3000` by default. To use another port, set the `PORT` environment variable.

## Configuration

The app reads its settings from a `.env` file in the project root, loaded by `@nestjs/config`. The file is git-ignored. Copy `.env.example` to create it.

| Variable | Description | Local value |
| --- | --- | --- |
| `DB_HOST` | Postgres host | `localhost` |
| `DB_PORT` | Postgres port | `5433` |
| `DB_USER` | Postgres user | `postgres` |
| `DB_PASSWORD` | Postgres password | must match `POSTGRES_PASSWORD` in `docker-compose.yml` |
| `DB_NAME` | Database name | `tenantforge` |
| `BOOTSTRAP_ADMIN_EMAIL` | Email of the first platform admin (used only by `seed:admin`) | `admin@tenantforge.local` |
| `BOOTSTRAP_ADMIN_PASSWORD` | That admin's password, 12–128 characters (used only by `seed:admin`) | any local value; a real secret elsewhere |
| `BOOTSTRAP_ADMIN_NAME` | Optional display name, default `Platform Admin` | `Platform Admin` |
| `JWT_SECRET` | Signs access tokens (HS256). Long and random; never commit it | generate: `node -e "console.log(require('crypto').randomBytes(64).toString('base64url'))"` |
| `JWT_ACCESS_TTL_SECONDS` | Access token lifetime | `900` (15 min) |
| `REFRESH_IDLE_DAYS` | A session ends after this many days without a refresh | `7` |
| `REFRESH_ABSOLUTE_DAYS` | A session ends this many days after login, however active | `30` |

The app fails at startup if any `DB_*` variable is missing. `seed:admin` fails if a required `BOOTSTRAP_ADMIN_*` variable is missing.

### The first platform admin

`npm run seed:admin` creates the first platform admin: a user with no company and the `PLATFORM_ADMIN` role. It does nothing if an active platform admin already exists, so it's safe to run again. It is a seed command, not a migration, for two reasons: the password must never be committed to git, and each environment sets its own admin.

## Database

`docker compose up -d` starts PostgreSQL 17 in a container named `tenantforge-postgres`.

| Setting | Value |
| --- | --- |
| Host | `localhost` |
| Port | `5433` (not the default 5432, so it doesn't clash with a Postgres installed on the machine) |
| User | `postgres` |
| Password | `postgres` |
| Database | `tenantforge` |

These are local development credentials only.

Data is stored in the `pgdata` Docker volume, so it survives `docker compose down`. To wipe the database and start fresh, run `docker compose down -v`.

## API

### Auth

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/auth/login` | `{ "email", "password" }` | `200` with `{ "accessToken", "expiresIn", "refreshToken" }`, or `401` "Invalid email or password" |
| `POST` | `/auth/refresh` | `{ "refreshToken" }` | `200` with a new `{ accessToken, expiresIn, refreshToken }`. The old refresh token stops working. `401` if it is unknown, expired, revoked or the user was deleted |
| `POST` | `/auth/logout` | `{ "refreshToken" }` | `204`. Ends that login session (other devices stay logged in). Unknown tokens also get `204` |

- `accessToken` is a JWT valid for `expiresIn` seconds (900). Send it as `Authorization: Bearer <accessToken>`. It holds the user id (`sub`), `companyId` and `roles`.
- `refreshToken` is a random string, not a JWT. The server stores only its SHA-256 hash.
- Each refresh returns a **new** refresh token. Using an old one again is treated as theft and ends the whole session.
- A session ends after 7 days without a refresh, or 30 days after login.
- Wrong email and wrong password get the same `401`, so the API doesn't reveal which emails exist.

### Companies

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/companies` | `{ "name": string, "description"?: string \| null }` | `201` with the created company |
| `GET` | `/companies` | | `200` with all companies that are not deleted, newest first |
| `GET` | `/companies/:id` | | `200` with the company, or `404` |
| `PATCH` | `/companies/:id` | any of `name`, `description` | `200` with the updated company. Only the fields you send change. Send `"description": null` to clear it |
| `DELETE` | `/companies/:id` | | `204`. Soft delete: sets `is_deleted = true` and keeps the row. **Cascades** in one transaction: all users of the company and their role mappings are soft-deleted too, so their emails become free to reuse |

- `name` is required, trimmed, and at most 200 characters.
- Unknown fields in the body are rejected with `400`, so a client can't set fields such as `isDeleted`.
- A malformed `:id` (not a UUID) returns `400` before any database query runs.
- Requires a `PLATFORM_ADMIN` token. Others get `403`; no token gets `401`.

### Users

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/users` | `{ "companyId": uuid, "name": string, "email": string, "password": string, "roles"?: string[] }` | `201` with the created user and its `roles` (never includes the password hash) |
| `GET` | `/users?q=&companyId=&limit=&offset=` | | `200` `{ "items": [user with `roles`], "total": n }`. Newest first. See the notes below |
| `GET` | `/users/me` | | `200` with the caller's own user and `roles`. **Any logged-in user**, including `VIEWER`. `404` if the account was deleted after login |
| `GET` | `/users/:id` | | `200` with the user and its `roles`, or `404` |
| `PATCH` | `/users/:id` | `{ "name": string }` | `200` with the updated user and `roles`. Only the name can change; any other field (e.g. `email`) gets `400`. `404` for a user outside your company |
| `DELETE` | `/users/:id` | | `204`. Soft-deletes the user and their role mappings and **ends all their sessions** (refresh tokens revoked), in one transaction. `409` if they are the last company admin (or the last platform admin). `400` for your own account. `404` outside your company. The email can be reused afterwards |
| `GET` | `/users/:id/roles` | | `200` `{ "roles": [...] }`, or `404` |
| `PUT` | `/users/:id/roles` | `{ "roles": string[] }` | `200` `{ "roles": [...] }`. **Replaces** the whole set: removed roles are soft-deleted, new ones added |

**Roles:** `PLATFORM_ADMIN`, `COMPANY_ADMIN`, `VIEWER`. They are inserted by the V3 migration, and a user can hold several.
- `roles` on create is optional and defaults to `["VIEWER"]`. The user and its roles are saved in one transaction, so there is never a user without a role.
- A user with a company can't be `PLATFORM_ADMIN`, and a user without a company can only be `PLATFORM_ADMIN`. Breaking either rule returns `400`.
- An empty list or an unknown role name returns `400`. If two requests change the same user's roles at once, the loser gets `409`.
- A company must keep at least one `COMPANY_ADMIN` (any number is allowed). Removing that role from the last admin returns `409` "Company must keep at least one admin".

- Each user belongs to one company (`company_id`). The company must exist and not be deleted, otherwise the response is `404`. A `NULL` company is reserved for platform admins, who can't be created through this endpoint.
- `email` is trimmed and lowercased before saving. It must be unique among users that are not deleted, so a duplicate returns `409`.
- `password` must be 12–128 characters, with no rules about symbols or digits, and it is not trimmed. It is stored only as an argon2id hash in `password_hash`. That column is `select: false`, so normal queries never load it.
- Requires a `COMPANY_ADMIN` or `PLATFORM_ADMIN` token (`403` otherwise), except `GET /users/me`.
- `GET /users` lists users page by page:
  - A company admin always sees only their own company. A platform admin sees everyone, or one company with `?companyId=`. A company admin passing another company's id gets `404`.
  - `q` matches anywhere in the email or the name, ignoring case. `%` and `_` are matched literally.
  - `limit` 1–100 (default 20), `offset` ≥ 0 (default 0). `total` is the number of matches across all pages.
  - Sorted newest first, ties broken by id, so pages never repeat or skip a user.
  - Each user's `roles` are loaded for the whole page in one query.
- A company admin works only inside their own company: another company's user (or company id in `POST /users`) returns `404`, as if it didn't exist. A platform admin works in every company.

### Flags

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/flags` | `{ "key": string, "description"?: string, "enabled"?: bool, "rolloutType"?: "PERCENT" \| "COUNT", "rolloutValue"?: n, "rules"?: [{ "attribute", "value", "rolloutType", "rolloutValue" }] }` | `201` with the flag at `version` 1. Defaults: off, `PERCENT` 100, no rules. `409` if the key exists in your company |
| `GET` | `/flags?companyId=` | | `200` with the company's flags, sorted by key |
| `GET` | `/flags/:key?companyId=` | | `200` with the flag, or `404` |
| `PUT` | `/flags/:key` | `{ "expectedVersion": n, "description"?: string \| null, "enabled": bool, "rolloutType": "PERCENT" \| "COUNT", "rolloutValue": n, "rules": [...] }` | `200` with the flag at `version` n+1. **Replaces** the whole state. `409` "changed by someone else" if the flag is no longer at `expectedVersion` |
| `DELETE` | `/flags/:key?expectedVersion=n` | | `204`. Soft delete; the key can be used again. `409` if the flag is no longer at `expectedVersion` |
| `GET` | `/flags/:key/history?limit=&offset=&companyId=` | | `200` `{ "items": [audit event], "total": n }`, newest version first. Each event has `version`, `action` (`CREATE`, `UPDATE`, `ROLLBACK`), `userId`, `createdAt`, and the full `before` / `after` state |
| `POST` | `/flags/:key/rollback` | `{ "toVersion": n, "expectedVersion": n }` | `200` with the flag at a **new** version whose state equals version `toVersion`. `409` if the flag is no longer at `expectedVersion`. `400` if `toVersion` isn't earlier than the current version. `404` for an unknown version |

- **Who:** `COMPANY_ADMIN` creates, edits and deletes flags of their own company. `VIEWER` reads them. `PLATFORM_ADMIN` reads any company's flags with `?companyId=` (required for them) but can't change them. Another company's flag or `companyId` returns `404`.
- **Key:** 2–64 characters, lowercase letters, digits and dashes, starting with a letter. It identifies the flag in URLs and SDKs, so it can't be changed (sending `key` in `PUT` returns `400`).
- **Rollout:** the flag and each of its rules pick one of two modes.
  - `PERCENT`: `rolloutValue` 0–100. That share of users gets the flag, decided by hashing the user id, so the same user always gets the same answer.
  - `COUNT`: `rolloutValue` 1–10,000. Only the first that many users get the flag (first come, first served). The server hands out these places; the SDK claim endpoint comes with the SDK work.
- **Rules:** a list of `{ attribute, value, rolloutType, rolloutValue }` (at most 50). A user whose `attribute` equals `value` gets **that rule's** rollout, which can be `PERCENT` or `COUNT` on its own (e.g. region `IN` → first 10 users, region `US` → 30%). The first matching rule wins; everyone who matches no rule gets the flag's own `rolloutType` / `rolloutValue`. COUNT places are counted per rule, identified by its attribute and value. Two rules for the same attribute and value return `400`, and so does an attribute containing `=` (a COUNT pool is named `attribute=value`).
- **Optimistic locking:** every change sets `version` to the next number. A client sends the version it last read. The update runs as `UPDATE … WHERE version = expected`, so when two admins save the same version, exactly one wins and the other gets `409`.
- **Audit:** every create, update and delete writes an `audit_event` row in the same transaction, with full before/after snapshots and who made the change. If the change fails, no audit row is written. `GET /flags/:key/history` reads these rows.
- **Rollback** never deletes history. It copies the `after` state of version `toVersion` into the flag as a new version, writes a `ROLLBACK` audit row, and goes through the same `expectedVersion` check as `PUT`. A rollback can itself be rolled back. Deleted flags can't be rolled back (history and rollback return `404`).
- `limit` 1–100 (default 20), `offset` ≥ 0. A viewer can read history; only a company admin can roll back.
- Deleting a company soft-deletes its flags too.

### API keys

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/api-keys` | `{ "name": string }` | `201` `{ id, name, prefix, createdBy, createdAt, revokedAt, revokedBy, key }`. **`key` is shown only here.** `409` past 20 active keys |
| `GET` | `/api-keys` | | `200` with the company's keys (revoked too), newest first, without `key` |
| `DELETE` | `/api-keys/:id` | | `204`. Revokes the key; revoking again is a no-op. `404` for another company's key |

- **Who:** `COMPANY_ADMIN`, for their own company only.
- **Format:** `tf_` + 43 characters (32 random bytes, base64url). Only its SHA-256 and the first 11 characters (`prefix`, to tell keys apart) are stored, so a lost key can't be shown again: create a new one and revoke the old.
- **Limit:** 20 active keys per company. The check runs with the company row locked, so two creates at once can't pass it together.
- A revoked key is kept with `revokedAt` / `revokedBy`. Deleting a company soft-deletes its keys, and they stop working.

### SDK

SDK routes take an API key in the `X-Api-Key` header instead of a login token. A login token can't call `/sdk/*`, and an API key can't call any other route (`401`).

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/sdk/flags` | `200` `{ "flags": [{ key, enabled, rolloutType, rolloutValue, rules, version }] }`: every active flag of the key's company, sorted by key, with an `ETag` header. Send it back as `If-None-Match`: `304` with no body while nothing changed |
| `POST` | `/sdk/evaluate` | Body `{ flagKey, user: { id, attributes? } }` (`id` 1–200 chars; `attributes` at most 50 string values). `200` `{ flagKey, enabled }`. `404` for an unknown or deleted flag, `400` for a bad body |

- Apps poll `GET /sdk/flags` (live push comes with WebSockets). Each response is the full list, so a deleted flag simply drops out.
- A missing, malformed, unknown or revoked key returns `401`.
- `POST /sdk/evaluate` runs the same `evaluate()` as the SDK. A COUNT rollout hands out places first come, first served: a user who holds a place stays ON, and once the pool is full new users get OFF. Places are kept when the limit or rules change.

### Roles

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/roles` | `200` with the roles that can be assigned: `[{ "name", "description" }]`, sorted by name |

## Database migrations

The schema is managed by [Flyway](https://documentation.red-gate.com/flyway), run from the `flyway/flyway` Docker image. Java is not needed on your machine. Migrations are plain SQL files in `db/migration/`:

```
db/migration/
├─ V1__create_company.sql
├─ V2__create_app_user.sql
├─ V3__create_role_and_user_role.sql   (also inserts the 3 roles)
├─ V4__create_refresh_token.sql        (login sessions; stores only token hashes)
└─ V5__create_feature_flag_and_audit_event.sql   (flags + change history)
```

- Name files `V<version>__<description>.sql`, with two underscores. Flyway runs them in version order and records each one in the `flyway_schema_history` table, so each file runs only once.
- Never edit a migration that has already been applied. Flyway stores a checksum and refuses to run if an applied file changes. To change the schema, add a new file, for example `V4__add_company_slug.sql`.
- TypeORM never changes the schema (`synchronize: false`). When you change an entity, write the matching migration by hand and keep the column names and types identical.
- The `flyway` service uses the `tools` profile, so `docker compose up` doesn't start it. Run it through the npm scripts.

To open a SQL shell inside the container:

```bash
docker compose exec postgres psql -U postgres -d tenantforge
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run start:dev` | Starts the API and restarts it whenever a file changes |
| `npm run build` | Compiles TypeScript into `dist/` |
| `npm run start:prod` | Runs the compiled app from `dist/` |
| `npm test` | Runs the unit tests once |
| `npm run test:watch` | Re-runs the unit tests whenever a file changes |
| `npm run test:e2e` | Runs the end-to-end tests against the `tenantforge_test` database (run `db:test:setup` first) |
| `npm run lint` | Checks the code with oxlint |
| `npm run format` | Formats the code with Prettier |
| `npm run db:migrate` | Applies pending database migrations with Flyway |
| `npm run db:info` | Lists every migration and whether it has been applied |
| `npm run db:test:setup` | Creates the `tenantforge_test` database if missing and migrates it with Flyway. Safe to re-run; run it after adding a migration |
| `npm run seed:admin` | Builds the app, then creates the first platform admin from `.env` if none exists |

## Testing

- **Unit tests** (`npm test`): `*.spec.ts` next to the code, with fakes instead of a database.
- **End-to-end tests** (`npm run test:e2e`): `test/*.e2e-spec.ts`. They start the real app (same setup as `main.ts`, via `configureApp`) and call it over HTTP with Supertest, against a real Postgres database.
  - They use a separate database, `tenantforge_test`, in the same Docker Postgres, so your dev data is never touched. Its schema comes from the same Flyway migrations.
  - Before each test the tables are emptied and a platform admin is seeded. The reset refuses to run on any database whose name doesn't end in `_test`.
  - Test files run one at a time, because they share the database.

```bash
docker compose up -d       # Postgres must be running
npm run db:test:setup      # once, and after every new migration
npm run test:e2e
```

## Project structure

```
src/
├─ main.ts          Entry point: creates the Nest app and starts the HTTP server
├─ app.setup.ts     configureApp(): global ValidationPipe; shared by main.ts and the e2e tests
├─ app.module.ts    Root module: config, database, ApiModule
├─ api/             HTTP layer: controllers + the one facade they all call
│  ├─ api.module.ts          Imports the feature modules the facade uses
│  ├─ feature-flag.facade.ts FeatureFlagFacade: the single entry point; calls the right service(s), no business rules
│  ├─ auth/
│  │  ├─ dto/                       Bodies of login, refresh and logout
│  │  ├─ auth.controller.ts         POST /auth/login, /auth/refresh, /auth/logout (public)
│  │  ├─ jwt-auth.guard.ts          Global guard: every route needs a valid access token unless @Public()
│  │  ├─ roles.guard.ts             Global guard: 403 unless the token holds one of the route's @Roles
│  │  ├─ api-key.guard.ts           Guard for SDK routes: 401 unless X-Api-Key is a live key; attaches its company
│  │  ├─ sdk-auth.decorator.ts      @SdkAuth() (no JWT, API key instead), @SdkClient(): { keyId, companyId }
│  │  ├─ public.decorator.ts        @Public()
│  │  ├─ roles.decorator.ts         @Roles(...)
│  │  └─ current-user.decorator.ts  @CurrentUser(): { userId, companyId, roles } from the token
│  ├─ companies/
│  │  ├─ dto/                     Request bodies with validation rules
│  │  └─ companies.controller.ts  HTTP routes
│  ├─ users/
│  │  ├─ dto/                 Bodies of POST /users and PUT /users/:id/roles; query of GET /users
│  │  └─ users.controller.ts  HTTP routes
│  ├─ flags/
│  │  ├─ dto/                 Bodies of POST/PUT /flags and rollback; key, companyId, expectedVersion and history params
│  │  └─ flags.controller.ts  HTTP routes
│  ├─ api-keys/
│  │  ├─ dto/                    Body of POST /api-keys
│  │  └─ api-keys.controller.ts  Create, list, revoke API keys
│  ├─ sdk/
│  │  ├─ sdk.controller.ts    GET /sdk/flags, POST /sdk/evaluate (API key, no login token)
│  │  └─ dto/evaluate-flag.dto.ts
│  └─ roles/
│     └─ roles.controller.ts  GET /roles
├─ common/
│  ├─ base.entity.ts      Shared columns: id, created_at, updated_at, is_deleted
│  ├─ sha256.ts           SHA-256 hex, for refresh tokens and API keys
│  ├─ base.repository.ts  Wraps a TypeORM repository; hides soft-deleted rows; turns Postgres unique violations into UniqueViolationError
│  └─ unique-violation.error.ts  The error services catch for duplicates (instead of a Postgres code)
├─ companies/              Feature module, no controller
│  ├─ companies.service.ts     Company rules only (no database calls, no other features)
│  ├─ company.repository.ts    All database calls for companies
│  ├─ companies.module.ts
│  └─ company.entity.ts   The company table
├─ users/                  Feature module, no controller
│  ├─ users.service.ts     Users only: create (duplicate email, argon2 hash), soft delete by company, verifyCredentials for login
│  ├─ user.repository.ts   All database calls for users; findForLogin is the only query that loads the hash; search (ILIKE, paging)
│  ├─ user-search.ts       UserSearch: the list filters (companyId, q, limit, offset)
│  ├─ users.module.ts
│  ├─ user.entity.ts       The app_user table ("user" is a reserved word in Postgres)
│  ├─ normalize-email.ts   Trim + lowercase, used wherever an email is stored or looked up
│  └─ password-policy.ts   Password length rules (12–128), shared by the DTO and seed:admin
├─ roles/                  Feature module, no controller (roles never imports users)
│  ├─ role-name.ts           The 3 role names (must match the rows inserted by V3)
│  ├─ role.entity.ts         The role table
│  ├─ user-role.entity.ts    The user_role mapping table (a user can hold several roles)
│  ├─ role.repository.ts     List roles, look up roles by name
│  ├─ user-role.repository.ts  A user's active role mappings; count users holding a role
│  ├─ roles.service.ts       Company rule, last-admin rule, replace a user's set of roles
│  └─ roles.module.ts
├─ auth/                   Feature module, no controller (tokens only; knows nothing about users or roles)
│  ├─ auth.service.ts              Sign access tokens; start, check, rotate and end refresh-token sessions
│  ├─ jwt.strategy.ts              Checks the Bearer token's HS256 signature and expiry; puts the claims on the request
│  ├─ refresh-token.entity.ts      The refresh_token table (stores only token hashes)
│  ├─ refresh-token.repository.ts  Find by hash, rotate one token, revoke a whole family
│  └─ auth.module.ts               JWT settings (HS256, JWT_SECRET)
├─ flags/                  Feature module, no controller
│  ├─ feature-flag.entity.ts     The feature_flag table (rules stored as JSONB)
│  ├─ flags.service.ts           Flag rules: key format, defaults, rule checks, version check (409), snapshots
│  ├─ feature-flag.repository.ts List a company's flags, find by key, update only if the version still matches
│  ├─ flag-rule.ts               FlagRule: attribute, value, percent
│  ├─ flag-key.ts                Key pattern and max rules, shared by the DTOs and the service
│  └─ flags.module.ts
├─ api-keys/               Feature module, no controller
│  ├─ api-key.entity.ts      The api_key table (stores only key hashes)
│  ├─ api-keys.service.ts    Create (raw key returned once, limit 20), list, revoke, authenticate a raw key
│  ├─ api-key.repository.ts  Keys of a company, find by hash, count active, revoke if not yet revoked
│  └─ api-keys.module.ts
├─ evaluation/             Feature module, no controller
│  ├─ evaluate.ts                    Pure evaluate(flag, user): ON, OFF or CLAIM a COUNT place; bucketOf for PERCENT
│  ├─ evaluation.service.ts          Runs evaluate(); quickAnswer without a lock, answerLocked claims a COUNT place under the flag lock
│  ├─ flag-assignment.entity.ts      The flag_assignment table (one row per place taken)
│  ├─ flag-assignment.repository.ts  Find a user's place, count a pool, add a place
│  └─ evaluation.module.ts
├─ audit/                  Feature module, no controller (shared by flags and, later, settings)
│  ├─ audit-event.entity.ts      The audit_event table (before/after snapshots)
│  ├─ audit.service.ts           Appends an audit row in the caller's transaction; history page; state at a version
│  ├─ audit-event.repository.ts  Insert, page of an entity's history, row for one version (always by company)
│  └─ audit.module.ts
├─ seed/
│  └─ seed-admin.ts       npm run seed:admin: starts Nest without HTTP, calls FeatureFlagFacade.ensurePlatformAdmin
└─ database/
   ├─ database.module.ts     TypeORM connection to Postgres, configured from .env
   └─ transaction-runner.ts  Runs a block of work in one DB transaction
db/
├─ migration/             Flyway SQL migrations
└─ test/create-test-db.sql  Creates tenantforge_test if it doesn't exist
test/
├─ e2e-app.ts             Starts the app for e2e tests, resets the test database, logs in
├─ auth.e2e-spec.ts       Login, 401/403, tenant scope (404), /users/me, refresh rotation, reuse, logout
├─ users.e2e-spec.ts      GET /users: scope, company filter, search, paging, 400s
├─ sdk.e2e-spec.ts        API keys (once-shown key, limit, revoke, scope), GET /sdk/flags (shape, ETag/304, 401s) and POST /sdk/evaluate (PERCENT, rules, COUNT pools, 50-way claim race, 404/400/401)
└─ app.e2e-spec.ts        GET / is public
```

**Layers:** controller (HTTP) → `FeatureFlagFacade`, one for the whole app (only calls services in order, owns cross-feature transactions, combines results; no business rules) → service (rules for one feature) → repository (database). Feature services never call each other; the facade does. Every controller calls the same facade. Each feature has its own repository that extends `BaseRepository`. Every read adds `is_deleted = false` automatically. Pass `{ includeDeleted: true }` to also get deleted rows. Services never call TypeORM directly.

**Who does what:**

| Layer | Does | Never |
|---|---|---|
| Controller | Routes, DTO validation, `ParseUUIDPipe`, response shape | Call services or repositories |
| `FeatureFlagFacade` | Calls services in order, owns cross-feature transactions, combines results | Business rules, repositories, TypeORM |
| Service | Business rules for one feature: defaults, validation, duplicates (409), 404s, hashing | Call another service, import TypeORM, build queries |
| Repository | All DB access: query operators/options, `is_deleted` filter, Postgres error → `UniqueViolationError` | HTTP errors, business rules (e.g. email normalizing) |

**Transactions:** when several writes must succeed or fail together, a facade (or a service, for writes inside one feature) wraps them in `transactionRunner.run(async (tx) => { ... })` and calls `repository.withTransaction(tx)` for each repository involved. If the block throws, everything is rolled back.

The schema is changed only through Flyway migrations in `db/migration/`. TypeORM's `synchronize` is turned off.

## Design rules

**Modules**
- Feature modules (`companies/`, `users/`, `roles/`) have no controllers and never import each other. They export only their service, never the repository.
- `ApiModule` imports the feature modules, so dependencies only point downwards.
- `roles/` uses a small `RoleHolder { id, companyId }` type instead of importing `User`, so it doesn't depend on `users/`.

**Repositories**
- `BaseRepository` wraps a TypeORM repository instead of extending it. TypeORM's own methods stay private, so nothing can skip the `is_deleted` filter by accident.
- `withTransaction(tx)` returns a copy of the repository that runs its queries inside `tx`.
- Services may use plain field filters (`findOneBy({ id })`), `create` and `save`. Anything with a TypeORM operator or option (`In`, `order`, `select`, relations) gets a named repository method.
- A write that breaks a unique index throws `UniqueViolationError`. The service turns it into 409. This covers two requests racing past the duplicate check.

**Validation**
- The global `ValidationPipe` uses `whitelist`, `forbidNonWhitelisted` and `transform`. Unknown fields are rejected with 400, and bodies become DTO instances.
- DTOs trim names and emails. Passwords are not trimmed.
- Services check the same rules again (email format, password 12–128), because not every caller goes through HTTP (e.g. `seed:admin`).

**Users and passwords**
- Emails are lowercased and trimmed by `UsersService` before they are stored or looked up.
- `password_hash` is `select: false`. `UserRepository.findForLogin` is the only query that loads it, and the hash is removed before a user leaves the service.
- Login runs an argon2 verify even for unknown emails, so response time doesn't reveal which emails have accounts.

**Roles**
- A company can have any number of admins, but never zero. `PUT /users/:id/roles` runs in one transaction: lock the company row (`SELECT … FOR UPDATE`), load the company's user ids, then `RolesService.replaceUserRoles` returns 409 if the change would remove `COMPANY_ADMIN` from the last admin.
- The lock makes role changes in the same company run one after another. Without it, two admins demoting each other at the same moment would both see "another admin exists" and both succeed. Other companies are not blocked.
- Platform users are not locked: they can only hold `PLATFORM_ADMIN`, and a user must keep at least one role.

**Authentication and access**
- Every route needs a valid access token by default (`JwtAuthGuard` is global). Only `@Public()` routes skip it: `/auth/*` and `GET /`.
- `RolesGuard` (also global) runs after it. A route or controller with `@Roles(...)` needs at least one of those roles; a method-level `@Roles` overrides the controller's. Without `@Roles`, any logged-in user may call it.
- Only HS256 tokens signed with `JWT_SECRET` are accepted; `alg: none` and other algorithms are rejected.
- Roles are read from the token, so a role change applies within one access-token lifetime (15 minutes).

| Routes | Roles |
| --- | --- |
| `/auth/*`, `GET /` | public |
| `/companies` | `PLATFORM_ADMIN` |
| `/users` | `COMPANY_ADMIN`, `PLATFORM_ADMIN` |
| `GET /users/me` | any logged-in user (method-level `@Roles` with every role) |
| `/roles` | any logged-in user |

**Tenant scope**
- The caller's company always comes from the token. `AuthService.tenantScope(caller)` turns it into a `TenantScope`: `{ kind: 'company', companyId }` for a company user, `{ kind: 'all' }` for a platform admin.
- The facade passes that scope to the services, and the services put it into the query (`WHERE id = ? AND company_id = ?`). A row in another company is simply not found, so the answer is `404`, not `403`: the API doesn't reveal that it exists.
- Every new company-owned feature (flags, settings, audit) takes a `TenantScope` the same way.

**Deleting a user**
- `FeatureFlagFacade.removeUser` runs in one transaction: lock the company row (`FOR UPDATE`, the same lock as role changes), load the company's active user ids, `RolesService.assertNotLastAdmin` (409), then soft-delete the user, their role mappings and revoke their refresh tokens.
- The lock makes simultaneous deletes in one company run one after another. Without it, deleting every admin at once could leave the company with none (an e2e test fires 6 deletes at once and expects exactly one 409).
- An access token issued before the delete keeps working for at most 15 minutes, but every lookup ignores deleted users (`/users/me` → 404) and refresh fails.
- Platform users aren't locked; a race could only remove both of two platform admins deleting each other at once, and `npm run seed:admin` recreates one.

**Deleting a company**
- `FeatureFlagFacade.removeCompany` soft-deletes the company, its users and their role mappings, its flags and its API keys in one transaction.
- When a new feature owns company data (flags, API keys, settings), its cleanup step is added there.

## Project status

Milestone 1 is in progress. The NestJS project is set up and connected to a local PostgreSQL database through TypeORM, with Flyway managing the schema. Working end to end: the companies API (CRUD with soft delete), the users API (one company per user, argon2-hashed passwords), roles (a user can hold several; managed through `/users/:id/roles`; `GET /roles`; a company always keeps at least one admin), and `seed:admin` for the first platform admin. Authentication: login, refresh (rotating refresh tokens with reuse detection) and logout, with a global JWT guard and role checks on every route. Tenant scoping: company admins only see and change users of their own company. The users API: list with search and paging, rename, delete (sessions revoked, last admin kept), and `GET /users/me`. Flags: create, read, replace and delete with optimistic locking (`expectedVersion`, 409) and an audit row per change in the same transaction. Flag history and one-click rollback (a new version, never deleting history). API keys (hashed, shown once, revocable) and `GET /sdk/flags` for apps, with ETag polling. Server-side flag evaluation (`POST /sdk/evaluate`) with COUNT places handed out exactly once under a row lock. Next: config. See the [roadmap](docs/hld.md#11-roadmap).
