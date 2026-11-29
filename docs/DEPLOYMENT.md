# Controlled migration and deployment guide

## Current state

The Express route groups and Vercel deployment are implemented. The Supabase target has the 37-table schema and demo data; database TLS, Express demo login and `/auth/me` were verified, and the `zeroq-documents` bucket is private. Vercel logs showed the Supabase Session pooler's 15-client limit; code has been updated to limit each Vercel instance to one PostgreSQL client and batch high-fan-out reads. Change Vercel Production `DATABASE_URL` to the Supabase Transaction pooler URI on port `6543`, then verify the affected routes live. No source-data cutover or traffic switch has occurred. Keep the existing Flask service and AlwaysData database intact during verification.

The current verification results and blockers are tracked in [MIGRATION_REPORT.md](./MIGRATION_REPORT.md) and [MIGRATION_INVENTORY.md](./MIGRATION_INVENTORY.md).

## Local development

Requirements: Node.js 20.9+, npm, Python 3.10+ for Flask regression tests, and PostgreSQL for Express integration checks. Sharp's supported runtime floor is Node 20.9.

```sh
npm install
npm --prefix frontend install
```

Copy `.env.example` to `.env` and set distinct development values for `SECRET_KEY` and `JWT_SECRET_KEY` (at least 32 characters). Set `DATABASE_URL` to a development PostgreSQL database. Run Express with `npm start` (port 5000) and React with `npm --prefix frontend start` (port 3000). For local React API calls set `REACT_APP_API_URL=http://localhost:5000/api/v1` in `frontend/.env`.

## Database preparation

The local `elimupro` database and new Supabase target both contain the generated 37-table schema and demo seed data. The local database's previous development contents were backed up before reset. The Supabase target is separate from the original AlwaysData database; no original data was copied. [001_initial_schema.sql](../database/migrations/001_initial_schema.sql) is a schema creation script, not an upgrade to an existing source database. The Flask Alembic history remains authoritative for the old service.

Set `DATABASE_URL` only in the Express/Vercel server environment. For Vercel, use Supabase **Connect → Transaction pooler** (shared pooler, port `6543`), not Session pooler (port `5432`) or the direct database connection. Vercel creates multiple serverless instances; Session pooler gives each instance a dedicated client and can hit the project's client cap. The serverless `pg` pool defaults to one client per warm Vercel instance and is reused across invocations. The code does not use named prepared statements, which the shared transaction pooler does not support. If needed, set `PG_POOL_MAX=1` explicitly in Vercel. The `pg` pool verifies TLS for Supabase hosts. If the runtime does not trust the Supabase database CA by default, set `DATABASE_SSL_CA` to the contents of the downloaded `prod-ca-2021.crt`; certificate verification remains enabled. Never disable verification or put database credentials in `frontend/.env` or a `REACT_APP_*` variable.

The existing [database verification script](../scripts/verify-database-migration.js) compares the 37 application table row counts and public column metadata between `SOURCE_DATABASE_URL` and `DATABASE_URL`; it does not compare every value, index, constraint or relationship. Before any controlled data migration:

1. Take and verify a source backup.
2. Apply the schema only to a new/empty destination.
3. Have the operator review and run a data-only PostgreSQL copy for the intended source and destination.
4. Reconcile row counts, values, foreign keys, constraints and application workflows.
5. Keep the source database available until a separately approved cutover and rollback window have passed.

The migration agent has not run a production data copy. No production source/destination credentials were provided.

## ZeroQ private document storage

Create a **private** Supabase Storage bucket named `zeroq-documents` (or set `ZEROQ_STORAGE_BUCKET`). Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only on the server. The service role key is never used by frontend code. The Express storage adapter checks that the configured bucket exists and is private before upload, read or cleanup. Document requests use short-lived signed application tokens and stream content through Express with `private, no-store` and `nosniff` headers.

Existing files live at the Flask `ZEROQ_UPLOAD_DIR` (defaults to `backend/instance/zeroq_uploads`). First configure the destination and run a read-only transfer inventory:

```sh
npm run storage:migrate:dry
```

Review missing source files, metadata mismatches and destination conflicts. Then an authorized operator can transfer and SHA-256 verify each object using:

```sh
npm run storage:migrate:apply
```

The script requires `DATABASE_URL`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. It does not update application document records and never deletes source files. Keep the original uploads until each destination object is verified and a separate retention decision is made. The bucket is verified, but no transfer inventory or upload has been run yet.

## Vercel configuration

Use the repository root as the Vercel project root, Node.js 20.9+, and the checked-in `vercel.json`. It builds the current CRA frontend into `frontend/build`, routes `/api/*` to `api/index.js`, and sends other paths to the SPA. Set `REACT_APP_API_URL=/api/v1` or leave it unset for same-origin API calls. For the database environment variable, copy the Transaction pooler URI from Supabase Connect and replace Vercel's Production `DATABASE_URL`; do not merely change the port on a different host or reuse the Session pooler URI.

Server-only environment variables include `DATABASE_URL`, `DATABASE_SSL_CA` (Supabase CA certificate PEM if required by the runtime), `SECRET_KEY`, `JWT_SECRET_KEY`, `FRONTEND_URL`, and `JWT_ACCESS_HOURS`. Optional features also use `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ZEROQ_STORAGE_BUCKET`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `CYZORA_SECRET_KEY`, `CYZORA_WEBHOOK_SECRET`, `CYZORA_BASE_URL`, and the `MPESA_*` variables. Never prefix any secret with `REACT_APP_`.

The operator authorized production deployment because the application has not been publicly released. The Vercel deployment is active; database routes require the Transaction pooler environment update and post-deployment checks above. Original source data and files remain on AlwaysData; this deployment does not copy or remove them or change the legacy service.

## Integrations and known limitations

- Gemini Apex, Cyzora hosted checkout/STK/webhook, and Daraja STK initiation read credentials from the server environment. They are implemented but have not been live-tested here.
- The original Flask Daraja service has no callback endpoint; the migration does not create or claim a working callback flow.
- Email, SMS, background jobs and password reset are not configured in the source application.
- The root Express production dependency audit reports zero findings. Remaining frontend advisories are in the Create React App build/test/development toolchain and are classified in [MIGRATION_REPORT.md](./MIGRATION_REPORT.md); they require a separate compatible toolchain upgrade.

## Rollback

Keep the Flask service, AlwaysData database, existing deployment configuration and original document files available through verification. If a future separately approved release has a critical issue, restore the frontend API URL to the existing Flask service. Do not delete or modify the source backend, database or documents as part of rollback preparation.
