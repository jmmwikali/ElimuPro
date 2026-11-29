# ElimuNova backend migration inventory

Source audit baseline: 2026-11-20. Migration status updated: 2026-11-29. The source Flask inventory remains the baseline; this table records Express implementation and verification separately.

## Current migration status

- **Code implemented:** all route groups listed below now have Express route handlers, including school scoped auth/role checks, request validation and PostgreSQL query paths. This is based on source-to-source review; not every query has been exercised against PostgreSQL.
- **Tested:** the seven-case Express API smoke suite passes 7/7 checks; the CI-mode React production build compiles with third-party ZXing source-map warnings; and the Flask regression suite previously passed 243 tests with one Windows-specific mode assertion skipped. Recent SQL integration checks against the configured development Supabase database verified the batched fee statements against direct totals and exercised the student, guardian, and invoice-list queries.
- **Pending:** PostgreSQL-backed route/authorization/transaction coverage beyond the tested database queries, ZeroQ file transfer, Vercel post-fix browser verification, provider sandbox tests, source-data reconciliation, and any later data cutover.
- **Blocked by configuration:** Vercel logs report Supabase `EMAXCONNSESSION` with a session-mode pooler client limit of 15. Replace Production `DATABASE_URL` with the Supabase shared Transaction pooler URI (port `6543`) and redeploy. No `SOURCE_DATABASE_URL` or source backup was supplied; Daraja/Cyzora/Gemini credentials are not configured.
- **Production state:** the Vercel deployment is receiving traffic but some database-backed pages return errors due to the connection-pool configuration. The code now limits each Vercel instance to one pooled client and batches high-fan-out dashboard queries. Flask and the original AlwaysData database remain intact. The new Supabase project has schema/demo data only; no original production data or documents were copied.

## Current architecture and application flow

- React 18 / Create React App is under `frontend/`; API calls go through `frontend/src/services/api.js` and use a bearer JWT kept in local storage. `AuthContext` refreshes the user through `/auth/me`.
- Flask 3, SQLAlchemy, Flask-Migrate and Flask-JWT-Extended are under `backend/`. `backend/app/__init__.py` builds the app, registers extensions, both `/api/v1` and `/api` blueprint aliases, JSON error handlers and liveness/readiness checks.
- PostgreSQL is the intended production database; tests use SQLite. `backend/migrations/versions/` is the authoritative upgrade history for the Flask database. `database/schema.sql` and `database/migrations/001_initial_schema.sql` are generated from all 37 ORM tables. The checked-in initial schema was brought back in sync during this deployment walkthrough.
- School isolation is applied in route/model queries. `roles_required` loads current role and school from the database on every request; it does not trust role or school claims from the token. A cross-school record lookup is normally returned as 404.
- Student signup creates a user and draft admission application. Staff approval creates an enrolled student. Teacher assignments constrain teacher class/subject access. Parent access is through guardian links.
- The Flask ZeroQ source stores documents on its local filesystem (`ZEROQ_UPLOAD_DIR`). Express uses a verified private Supabase Storage bucket, streams authorized retrievals, and provides a dry-run-first checksum-verifying transfer script. No source documents have been copied or deleted; transfer awaits verified source-file access.
- Integrations include Gemini Apex AI, Cyzora invoice checkout/webhooks and Daraja M-Pesa STK Push. Email/SMS and background jobs are not configured. Existing documentation says Daraja is untested and its callback is absent; Cyzora is implemented in billing and requires credentials.
- The root Vercel configuration routes `/api/*` to the Express function and other paths to the React SPA. Production has been deployed; the operator-provided logs show database connection failures until the Supabase Transaction pooler URI is configured.

## Existing endpoint inventory

The canonical route base is `/api/v1`; `/api` is also registered as an alias. Detailed payload/response rules remain in [API.md](./API.md). This list was compiled from the route decorators and API reference.

| Blueprint | Existing routes (method + path relative to `/api/v1`) | Migration status |
|---|---|---|
| Health | GET `/health`, GET `/health/ready` | Implemented; health/readiness smoke tested |
| Auth | POST `/auth/register`, POST `/auth/login`, GET `/auth/me`, POST `/auth/change-password` | Implemented; database behavior pending PostgreSQL integration |
| Schools | GET `/schools/public`, GET/PUT `/schools/me`, GET `/schools/overview`, GET/POST `/schools`, PATCH `/schools/{school_id}/status` | Implemented; database behavior pending PostgreSQL integration |
| Admissions | GET/PUT `/admissions/my`, POST `/admissions/my/submit`, GET `/admissions`, GET `/admissions/{app_id}`, POST `/admissions/{app_id}/review`, POST `/admissions/{app_id}/approve` | Implemented; database behavior pending PostgreSQL integration |
| Students | All listed self-service, dashboard, list/detail/update routes | Implemented; database behavior pending PostgreSQL integration |
| Academics | All listed class, stream, subject, term, grading, exam, results and timetable routes | Implemented; database behavior pending PostgreSQL integration |
| Finance | All listed fees/payments and Daraja STK initiation routes | Implemented; database/provider behavior pending configuration |
| Announcements | GET/POST `/announcements` | Implemented; database behavior pending PostgreSQL integration |
| Teachers | All listed management, assignment, dashboard, class and announcement routes | Implemented; database behavior pending PostgreSQL integration |
| Parents | All listed management, child account, dashboard, child and announcement routes | Implemented; database behavior pending PostgreSQL integration |
| ZeroQ passes | All listed pass, queue, scan, complete and revoke routes | Implemented; database behavior pending PostgreSQL integration |
| Apex AI | GET `/apex/components`, POST `/apex/chat` | Implemented; Gemini call pending provider credentials |
| Pricing | GET `/pricing`, PUT `/pricing/{key}` | Implemented; database behavior pending PostgreSQL integration |
| Billing | All listed invoice, payment, checkout, refresh and signed webhook routes | Implemented; database/Cyzora behavior pending configuration |
| ZeroQ onboarding/review | All listed results, requirements, document, file, progress, notification and review routes | Implemented; file path uses private Supabase Storage; PostgreSQL/provider transfer pending |
| Modules / CareerGPS | All listed modules, leadership and CareerGPS routes | Implemented; database behavior pending PostgreSQL integration |

Authentication/authorization and exact request/response contracts vary by endpoint. The source decorators and query conditions were used for the ports. The API smoke suite verifies route registration and unauthenticated rejection only; it does not establish PostgreSQL-backed behavior or full response parity.

## Database inventory

The ORM declares 37 tables: `schools`, `users`, `academic_years`, `terms`, `audit_logs`, `classes`, `streams`, `subjects`, `grade_bands`, `exams`, `exam_results`, `timetable_entries`, `teacher_assignments`, `students`, `guardians`, `student_applications`, `application_documents`, `fee_structures`, `student_fees`, `payments`, `announcements`, `zeroq_passes`, `zeroq_scans`, `price_components`, `price_tiers`, `invoices`, `payment_attempts`, `assessment_results`, `assessment_result_events`, `document_events`, `document_requirements`, `notifications`, `platform_modules`, `school_modules`, `leadership_profiles`, `career_paths`, and `student_career_interests`.

The baseline table/column types, nullability, defaults, unique constraints, indexes and foreign keys are represented by SQLAlchemy models and the Alembic revision chain. Preserve the existing PostgreSQL schema rather than rebuilding from a partial hand-written schema. No source of production data or database credentials was supplied; actual row migration and verification cannot be claimed until a source backup/export and destination connection are available. Existing triggers, functions and views were not found in the checked-in Alembic history/schema snapshot; confirm against the live source database before cutover.

## Feature and dependency checklist

- [x] Implement JWT signup/login, password hashing, token expiry and active-account checks.
- [x] Implement role checks, database-derived identity, school deactivation checks and scoped reads.
- [x] Implement admissions, student, teacher, guardian/parent, academic, finance and announcement routes.
- [x] Implement ZeroQ passes, scan audit, results, requirements/review, notifications and rules.
- [x] Add private Supabase Storage upload/retrieval adapter with byte sniffing, checksums, verification records, review history and signed links.
- [x] Add a dry-run-first existing-file transfer script that verifies source and destination size/SHA-256 and never deletes originals.
- [x] Implement modules, leadership, CareerGPS, pricing/tier audit, invoices/Cyzora and Apex/Gemini integrations.
- [x] Implement Daraja STK initiation and preserve its configured/unconfigured behavior; the existing Flask app has no STK callback route and the migration has not invented one.
- [x] Add bounded PostgreSQL pooling (one client per Vercel instance by default), Supabase TLS settings, schema snapshot and row-count/column reconciliation tooling.
- [x] Batch student guardians, paginated fee statements and invoice/payment-attempt reads to avoid per-row query bursts.
- [x] Route Vercel `/api/*` to Express while keeping SPA paths on `index.html`.
- [x] Keep the Flask implementation and AlwaysData/source database intact; no cutover or production data changes were made.
- [x] Run the 7-case Express smoke suite, syntax checks for 31 JavaScript files, the CI-mode React production build, read-only database checks for five school-admin routes and batched fee totals, and the full Flask regression suite (243 passed, 1 skipped).
- [x] Update the root production dependency tree to zero npm audit findings; classify remaining frontend CRA toolchain advisories in [MIGRATION_REPORT.md](./MIGRATION_REPORT.md).
- [ ] Switch Vercel Production `DATABASE_URL` from Supabase Session pooler to the Transaction pooler (`6543`); verify production route responses and dashboard workflows after redeployment.
- [ ] Expand PostgreSQL-backed route/transaction tests; inventory and transfer original ZeroQ files; execute source-data reconciliation; verify provider integrations.

## Audit limitations

This is a source-code audit plus selected read-only tests against the Supabase development target. No original AlwaysData database connection/backup or provider credentials were available. The Vercel deployment is live, but browser verification after the Transaction pooler change remains pending. Therefore this inventory does not claim source-data migration, full route parity testing, or complete deployment verification.
