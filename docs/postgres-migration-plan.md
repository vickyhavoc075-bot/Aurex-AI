# AUREX Finance PostgreSQL Migration

## Decision

Move the Finance application from embedded SQLite (better-sqlite3) to managed PostgreSQL while keeping the Render web service on its Free plan. The target provider for the first deployment is Neon PostgreSQL. The application must not depend on a Render persistent disk.

## Current-state audit (branch: aurex-finance-completion)

- The application opens SQLite synchronously in server.js using better-sqlite3.
- Schema creation, incremental schema changes, demo-company seeding, and account seeding run during server startup in server.js.
- Finance engines and background workers receive the SQLite database handle and use synchronous prepare().get/all/run, exec, pragma, and transaction calls.
- The document worker stores uploaded file bytes in a SQLite BLOB column.
- The backup engine and restore script use SQLite file snapshots and SQLite integrity checks.
- The FX, autonomy, ledger, finance reporting, fixed-asset and document-processing paths are coupled to the synchronous SQLite API.
- SQLite-specific SQL and behavior are present (for example, INSERT OR IGNORE, INSERT OR REPLACE, sqlite_master, PRAGMA, AUTOINCREMENT, datetime('now', ...), and ON CONFLICT).

## Migration approach

This is an application-wide persistence migration, not a connection-string-only change. PostgreSQL drivers are asynchronous; the existing synchronous SQLite interface cannot safely be pointed at PostgreSQL. Refactor database access to an asynchronous PostgreSQL repository/query layer and migrate all callers.

1. Add PostgreSQL schema migrations and a migration runner. Use PostgreSQL-native types, constraints, indexes, identity columns, and explicit transactional migrations.
2. Introduce a PostgreSQL pool using DATABASE_URL and TLS settings appropriate for the hosted provider. Fail closed in production when the URL is absent; never silently create a local SQLite file.
3. Move schema creation, upgrades, and demo seed behavior into versioned migrations. Preserve tenant scoping and backend authorization.
4. Refactor server routes, ledger/finance engines, reporting, FX, fixed assets, autonomy, and document workers to await repository operations. Preserve transaction boundaries and idempotency constraints.
5. Move uploaded document bytes out of database rows into durable object storage (or a provider-supported durable blob store); retain metadata, checksum, and tenant ownership in PostgreSQL. Do not put uploaded files on Render's ephemeral filesystem.
6. Replace SQLite file backup/restore with provider-supported PostgreSQL backup/PITR policy and a documented export/restore procedure. Remove the SQLite-only backup startup path from the production PostgreSQL configuration.
7. Add integration tests against a real PostgreSQL service for migrations, tenant isolation, auth/session flows, ledger posting and rollback, settlement/refund invariants, document metadata, concurrency, and restart persistence.
8. Update Render environment configuration to use only a secret DATABASE_URL; deploy only after CI passes. Do not change the live service or merge this branch until verified.

## Data safety and rollout

- Keep the existing SQLite branch and deployment untouched as a rollback reference.
- Do not automatically migrate demo/test data into a live database.
- If the existing Render instance contains any user-entered data, export and validate it before cutover. Never overwrite a populated PostgreSQL database during startup.
- Use additive, versioned migrations; do not drop or rewrite user data without a separately verified backup and explicit approval.
- Verify that a workspace, users, clients, ledger entries, uploaded document metadata, and sessions survive application restarts and redeploys.

## Acceptance criteria

- Render Free deployment works without a persistent disk.
- No production code path opens or writes a local SQLite database.
- PostgreSQL migrations run safely and idempotently.
- All finance integration tests pass against PostgreSQL, including multi-tenant isolation and transactional rollback.
- Browser smoke tests pass on desktop, iPhone Safari, and Android Chrome.
- Uploaded documents remain retrievable after restart/redeploy.
- Backup/restore and operational recovery are documented and tested.
- No production cutover occurs until all acceptance criteria are met.
## Implementation progress (2026-12-13)

Completed on `aurex-postgres-migration`:

- Added the `pg` PostgreSQL driver dependency and `db:migrate:pg` command.
- Added `db/postgres.js`: TLS-verified Neon pool, connection validation, parameterized query entry point, transaction helper with rollback, and clean shutdown.
- Added `scripts/migrate-postgres.js`: ordered SQL migration discovery, SHA-256 immutability checks, a PostgreSQL migration ledger, and an advisory lock to prevent concurrent migration runners.
- Added unit tests for missing/invalid connection URLs, commit, rollback, and client release.
- Added the migration branch to the existing GitHub Actions push/PR workflow filters and syntax checks.

Not yet completed:

- The PostgreSQL business schema migrations are not authored yet.
- The Finance application still imports and uses `better-sqlite3`; no production runtime switch has been made.
- Route/engine/worker async repository refactors, durable object storage, PostgreSQL integration tests, and Render configuration remain pending.
- The Neon `production` branch remains untouched; it currently contains no AUREX business tables.

The foundation is intentionally not enabled in the application until the complete schema and repository refactor are ready. Do not set `DATABASE_URL` on the live Render service yet.

### PostgreSQL schema work

- Added `db/migrations/0001_finance_core.sql` covering company workspaces, users/sessions, clients, preferences, ledger, journals, settlements, advance applications, audit events, fixed assets, bank reconciliations, support tickets, and AI conversation history.
- Added `db/migrations/0002_autonomy_documents_fx.sql` covering budgets, autonomy monitoring/insights, document metadata, bank-statement imports/review rows, and exchange rates.
- Document payloads are represented by durable object-storage keys in the PostgreSQL schema; the worker still needs an object-storage adapter before this schema can serve live traffic.
- Added an optional live PostgreSQL integration test. It creates a random isolated schema, applies all migration SQL, checks expected tables/foreign keys/indexes, then drops only that test schema.
- These SQL migrations have been committed but have not yet been executed against the Neon production branch. The runtime still uses SQLite, so do not point Render at this schema yet.

### Isolated Neon schema validation

On 2026-12-13, both committed SQL migrations were applied successfully in a separate Neon validation branch cloned from the target branch:

- Validation branch: `aurex-schema-validation`
- Branch ID: `br-silent-wave-bifz4xey`
- Result: 51 SQL statements committed in one transaction; all 26 expected Finance tables were visible in `public`.
- The target Neon branch `br-green-salad-bifr6exa` was not modified.
- The validation branch is retained for further integration testing. It is separate from the target branch and contains no AUREX business records.

This validates SQL execution and object creation only. It does not validate the application runtime, tenant-level request paths, document storage integration, or production readiness.

### First engine-level PostgreSQL refactor

- `fx-engine.js` now supports the asynchronous PostgreSQL query interface as well as the existing SQLite test/runtime interface.
- PostgreSQL FX cache reads use parameterized `$1` placeholders and normalize PostgreSQL numeric/date/timestamp values to the existing API response types.
- PostgreSQL FX cache writes use an `INSERT ... ON CONFLICT DO UPDATE` query.
- Added unit tests for PostgreSQL FX cache reads, writes, and migration-owned schema behavior.

This is a limited first engine port. Other finance engines, workers, server routes, session/auth code, and server startup still depend on synchronous SQLite APIs and must be refactored before PostgreSQL can be selected by the app.

### Additional asynchronous engine and storage work

- `autonomy-engine.js` now has PostgreSQL query paths for budgets, budget actuals, autonomy insights, runtime status, and the monitoring loop. The monitor retains a single in-flight check to avoid overlapping ticks.
- `finance-reporting-engine.js` now has an asynchronous PostgreSQL report path using tenant-scoped parameterized queries and PostgreSQL-compatible date grouping.
- Added `storage/neon-object-storage.js`, an S3-compatible private-object adapter requiring branch-scoped Neon credentials from the standard `AWS_*` environment variables.
- Provisioned private bucket `aurex-documents` on validation branch `br-silent-wave-bifz4xey` (Singapore / `ap-southeast-1`). The production branch does not have this bucket provisioned yet.
- `document-worker.js` now has a PostgreSQL worker path that claims jobs with `FOR UPDATE SKIP LOCKED`, reads document bytes from object storage, and writes extracted metadata and bank-statement review rows transactionally.
- Added tests for PostgreSQL autonomy, reporting and the Neon object-storage adapter.

The server's upload/download/delete routes still use SQLite's `file_data` BLOB and the overall server startup/auth/session/finance routes still use synchronous SQLite calls. The worker/storage paths are not live until those routes and startup are ported. No Render environment variables or production Neon schema/storage settings have been changed.

### PostgreSQL runtime route foundation

- Added a dedicated `routes/postgres-router.js` so PostgreSQL endpoints do not fall through to the synchronous SQLite handlers.
- Added async session lookup, CSRF enforcement and last-seen updates using the PostgreSQL compatibility facade.
- Ported bootstrap/login/session/logout, administrator user management, password change, Finance-only department permissions, company settings, display currency, FX rates, budget targets and autonomy insights.
- Ported posted-ledger financial reports, dashboard summary and trial balance.
- Ported ledger transaction posting into `ledger-postgres.js`, with parameterized SQL, tenant locking, idempotency/duplicate checks, balanced journal creation, settlement linking and audit events in one transaction. Cash and tax-liability balances are rechecked under the company lock.
- Foreign-currency invoice and bill settlements now release the original base-currency carrying value proportionally, post realized FX gains/losses to dedicated accounts, and preserve the foreign amount, settlement rate, carrying value and realized difference in an auditable subledger record. Historical foreign settlements without verified carrying-value evidence are marked `legacy_unverified` and block further settlement until reconciled.
- Ported fixed-asset register and depreciation posting with row locking and journal/audit writes in one transaction.
- Ported client profile synchronization and document upload/download/delete/retry/review routes. Document bytes are uploaded to the private Neon bucket; PostgreSQL stores only object keys and metadata.
- Added a PostgreSQL router smoke test and extended syntax checks.

The PostgreSQL router intentionally returns HTTP 501 for routes not yet migrated rather than allowing those requests to reach synchronous SQLite handlers. Remaining route work includes advance applications, opening balances, bank reconciliation and statement review, remaining finance settings/open-items, AI conversation endpoints, support, and any remaining UI API paths. Do not set `DATABASE_URL` on Render yet.

### Remaining ledger operations

- Added `ledger-operations-postgres.js` for opening balances, bank reconciliation, and supplier/customer advance applications.
- Opening balances require an untouched company ledger, valid balance-sheet accounts, unique account lines and exact debit/credit equality; the final transaction rechecks the no-existing-journal condition under a company lock.
- Bank reconciliation validates each selected journal against account, date, currency and signed statement amount, calculates adjusted closing balances, and writes the reconciliation, matched lines and audit event atomically.
- Supplier/customer advance applications recheck both the unapplied advance and open invoice/bill balances under row locks before writing the application journal, application record and audit event.
- Added unit tests for these PostgreSQL operations.

### PostgreSQL API route parity audit

A path-and-method audit comparing every `app.get/post/put/patch/delete('/api…')` declaration in `server.js` with the dedicated PostgreSQL router now finds **61 of 61 existing API route/method combinations represented**. This is route registration parity, not proof that every workflow is behaviorally equivalent. The PostgreSQL router's fallback still fails closed for unknown API paths.

### Fresh isolated schema validation

Created a clean Neon validation branch from the untouched target branch and applied all three migration files from an empty public schema:

- Branch: `aurex-schema-clean-validation`
- Branch ID: `br-noisy-frost-bi8t6qyi`
- Result: 26 tables, 34 foreign keys, 64 indexes.
- Verified `app_users.active`, `app_users.email_verified`, and `ledger_accounts.is_active` are all `smallint`, preserving the existing 0/1 application contract.
- This was a manual SQL application through the Neon validation connection. The production migration runner has not yet been run against the target branch.

Remaining work is end-to-end workflow testing against an isolated Neon database, a complete review of API response parity and concurrency behavior, fresh CI and browser-smoke results, deployment environment setup, production data export/import planning, and rollback verification. The target branch and Render deployment remain untouched.

### Controlled SQLite data export/import tooling

Added two operator-run scripts:

- `npm run db:export:sqlite` creates a checksum-verified export bundle for explicitly selected tenant IDs. It exports the finance tables and AI history, excludes `app_sessions`, and writes document BLOBs as separate objects.
- `npm run db:import:pg` refuses to run without `AUREX_MIGRATION_ALLOW_IMPORT=1`, an exact approved company-ID allowlist, a fully migrated PostgreSQL target, and a completely empty set of target business tables. It uploads document bytes to private Neon Object Storage, imports JSONB/bytea data in FK order, restores identity sequences, checks journal header balance and rolls back/cleans uploaded objects if the database transaction fails.
- `demo-company` is excluded unless an operator explicitly sets `AUREX_MIGRATION_INCLUDE_DEMO=1`.
- Existing sessions are deliberately not imported; users must sign in again after cutover.

These scripts have been added but have **not** been run against the live SQLite database or the target Neon branch. The actual source database path, company IDs and data classification must be reviewed before export; do not import until a separate verified backup and cutover plan are approved.

### Production-branch object storage provisioning

The private `aurex-documents` bucket is now also provisioned on the requested production Neon branch `br-green-salad-bifr6exa`. Its S3 endpoint is `https://br-green-salad-bifr6exa.storage.c-5.ap-southeast-1.aws.neon.tech` in `ap-southeast-1`, with path-style access. The branch still has zero public database tables and no business data. Render's `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, and `AUREX_DOCUMENTS_BUCKET` have not been configured.

### Target Neon schema applied

On 2026-12-13, the three versioned migrations were applied to the requested target Neon branch `br-green-salad-bifr6exa` in one atomic transaction. The matching SHA-256 checksums were recorded in `public.aurex_schema_migrations`, so the repository migration runner will recognize these versions as applied:

- `0001_finance_core.sql`: `fba391b452d6e5503a39e98eb247db120344c50eec5e1eb85f9982e7bfea10c4`
- `0002_autonomy_documents_fx.sql`: `66ada69aa6e8e69c91ef7cc817f406e293ff4d2232bedab22e2213c94351acde`
- `0003_legacy_flag_compatibility.sql`: `e957d724bf2472e2e9d5feeeea641ef1283d53fe6a27cf8c00e79ff744b743f3`

Target branch verification: 27 public tables total (26 Finance tables plus migration metadata), 34 foreign keys, 65 indexes, 3 recorded migrations, 0 companies, and 0 users. The three legacy flag columns remain `smallint`. No customer/business data was imported and no Render configuration was changed. The target branch now has its schema and private document bucket, but AUREX is not yet switched to it.

Export bundle security and operator workflow:

1. Review the source SQLite database and identify the exact tenant IDs to move. Do not assume the demo tenant is production data.
2. Run `AUREX_MIGRATION_COMPANY_IDS='company-id-1,company-id-2' SQLITE_SOURCE_PATH='/secure/path/aurex.sqlite' npm run db:export:sqlite`. The bundle is written outside the repository by default, with directory mode `0700` and file mode `0600`.
3. Inspect the manifest, table counts, company IDs and document object checksums. Store the bundle securely; it contains personal information, password hashes and financial records.
4. Back up the target Neon branch and verify the exact target branch connection string. Then set `AUREX_MIGRATION_ALLOW_IMPORT=1`, `AUREX_MIGRATION_EXPECT_COMPANY_IDS`, `AUREX_MIGRATION_EXPORT_DIR`, `DATABASE_URL`, and the private Object Storage credentials before running `npm run db:import:pg`.
5. The importer maps user departments to Finance only (developers retain no department assignment), excludes sessions, and requires all target business tables to be empty. Do not run it on a populated target.

Neither command has been run on production data. No SQLite file was available in this repository context, so source tenant selection and actual import remain outstanding.
