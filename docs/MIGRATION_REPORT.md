# ElimuNova migration report

**Status: Express migration implemented; production deployment is being prepared.** The operator has authorized a production deployment because the service has not been publicly released. This does not authorize copying live AlwaysData data or deleting original documents. No source-data cutover has occurred.

## Implemented

- Added an Express 5 serverless API, local Node entry point, bounded PostgreSQL pool, transaction helper, database-derived JWT auth/role checks, CORS, error handling and health/readiness handlers.
- Ported all route groups listed in [MIGRATION_INVENTORY.md](./MIGRATION_INVENTORY.md): auth, schools, admissions, students, academics, finance, announcements, teachers, parents, ZeroQ passes and onboarding/review, Apex, pricing, billing, and modules/CareerGPS. Implementations use parameterized PostgreSQL statements and preserve scoped reads, role gates, validation, response wrappers and audit writes based on the Flask source.
- Implemented Daraja STK initiation using server-side credentials and East Africa timestamps. The source has no callback endpoint, so none was fabricated.
- Implemented Apex Gemini calls, Cyzora charge/checkout/status/webhook flows, and server-only provider credentials. They have not been verified against provider sandboxes.
- Replaced ZeroQ's ephemeral-disk storage path in Express with a private Supabase Storage adapter. It rejects a missing/public bucket, validates PDF/JPEG/PNG/WebP bytes, records metadata/checksums/version/events/notifications, and streams time-limited authorized retrievals with private cache headers.
- Added [migrate-zeroq-storage.js](../scripts/migrate-zeroq-storage.js), dry-run by default. It checks source file size/SHA-256 and verifies remote content after upload. It never deletes original files or changes document rows.
- Added the schema snapshot [001_initial_schema.sql](../database/migrations/001_initial_schema.sql) and [verify-database-migration.js](../scripts/verify-database-migration.js) for table counts and public column metadata. Corrected both schema SQL snapshots to include all 37 ORM tables; five module/CareerGPS tables had been missing from the initial generated snapshot.
- Updated Vercel routing, the React API base URL and root environment template. A frontend consumer audit found API calls routed through the central client; no active AlwaysData URL remains under `frontend/src`.
- Updated the two failing legacy test assumptions without changing Flask runtime code: CORS now sends one valid origin from the comma-separated allowlist, and a POSIX file-mode assertion skips on Windows where `st_mode` does not expose NTFS ACLs.
- Updated Sharp to 0.35.5 to resolve its production dependency advisories, set the minimum Node runtime to 20.9, and made private-bucket availability checks retry after transient Storage API failures.
- Added optional `DATABASE_SSL_CA` support that appends the Supabase CA to Node's default trusted roots while retaining TLS certificate verification.

## Verification actually run

- `node --check` passed for all JavaScript files under `api/`, `server/`, and `scripts/`.
- `npm run test:api`: **7 passed, 0 failed**. This suite verifies health/readiness, both API aliases, authenticated route registration/anonymous rejection across the route groups, public Apex catalog, and standard 404 behavior. It does not exercise PostgreSQL route bodies.
- `npm run build`: **exit 0**; optimized production build completed. Warnings remain for missing ZXing package source maps and two unnecessary escape characters in `frontend/src/landing/Sections.js`.
- Connected to the local `elimupro` development PostgreSQL server (loopback, port 5432), backed up the previous database to the Windows temp directory, and applied the regenerated schema in one transaction. Verification found **37 tables, zero rows** before seeding, and Express `/api/v1/health/ready` returned **200**. Then the existing Flask demo seed script was run with a process-level loopback/`elimupro` guard and the root development environment; Express admin login, `/auth/me`, and `/schools/overview` each returned **200**. The previous local database had 33 public tables and existing records; those local contents are preserved in the backup. The original AlwaysData database was not used or changed.
- Full Flask suite run from the project virtual environment: **243 passed, 1 skipped, 0 failed in 278.54s**. The skip is the POSIX file-mode assertion, which cannot establish Windows NTFS permissions through Python `st_mode`.
- New Supabase target: applied the 37-table schema, confirmed an empty `schools`/`users` pre-seed state, verified TLS database queries, and loaded only the existing demo dataset (2 schools, 14 users, 4 students). The private `zeroq-documents` bucket was confirmed private. Express demo login and `/auth/me` returned **200** against the seeded target. No original database rows or documents were copied, changed, or deleted.
- Original frontend dependency audit: **39 findings** (21 high, 9 moderate, 9 low, 0 critical). Safe, non-force updates and the `react-router-dom` 7.18.6 update reduced it to **29 findings** (16 high, 4 moderate, 9 low, 0 critical). The current findings are transitive CRA build/test/development packages except direct `react-scripts` (high). They include build-time packages such as `svgo`, `postcss`, `css-minimizer-webpack-plugin`, `workbox-build`, `serialize-javascript`, and `rollup-plugin-terser`; dev-server packages `webpack-dev-server`, `webpack-dev-middleware`, `sockjs`, and `http-proxy-agent`; and Jest/jsdom test packages. These packages are not shipped as frontend browser runtime modules, but vulnerabilities may affect builds, development servers, or test processes. No vulnerable frontend runtime package was reported by the audit. npm's suggested blanket fix would replace `react-scripts` with `0.0.0`, so no forced upgrade was applied; a planned migration away from legacy CRA remains necessary. The root Express production dependency audit reports **0 vulnerabilities**, including after updating Sharp to 0.35.5.
- Reproduction of both original Flask test failures confirmed their causes: comma-separated `FRONTEND_URL` was incorrectly used as one Origin by the test; Windows `st_mode` returned `0666` despite the POSIX-only mode request. Testing each configured origin separately returned the expected CORS header.

## Pending or blocked

- No `SOURCE_DATABASE_URL` or source database backup was available. No source-to-target row migration or value-level reconciliation has been performed.
- No ZeroQ source-file transfer was run. The destination bucket is verified private; original files remain untouched.
- Vercel production deployment is authorized but has not yet been performed. Deployment environment variables and post-deployment browser checks remain pending.
- Gemini, Cyzora and Daraja provider sandbox calls were not run. The application must be configured before those integrations can be tested.
- The database verifier compares counts and column metadata; a controlled migration still needs value-level and relationship checks, backups, operational review and a separate cutover decision.
- The remaining 29 frontend advisories need a deliberate CRA/toolchain remediation plan. Remaining findings include high-severity build/dev dependencies; they should not be treated as harmless solely because they are absent from the shipped browser bundle.
- PostgreSQL-backed Express route and transaction behavior remains untested; API smoke tests verify route registration and anonymous-access gates, not successful database operations.

## Preserved source systems

The Flask implementation and original AlwaysData database remain intact. A separate Supabase target contains the schema and demo seed only; no original database rows or ZeroQ files were copied. No production traffic has been switched. See [DEPLOYMENT.md](./DEPLOYMENT.md) for the remaining deployment steps.
