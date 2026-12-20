import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPostgresDatabase } from '../db/postgres.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
// Use a new key so deployments are not blocked by any legacy session-level lock
// left on a pooled Neon connection by older migration runners.
const LOCK_KEY = '724190339';

const databaseUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to run PostgreSQL migrations.');

const db = createPostgresDatabase({ connectionString: databaseUrl, applicationName: 'businest-migrations' });
const client = await db.pool.connect();

try {
  // Serialize migration-ledger initialization too: concurrent CREATE TABLE IF NOT EXISTS
  // calls can still race while PostgreSQL creates the underlying catalog type.
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS aurex_schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error(`Migration ledger initialization failed: ${error.message}`);
  }

  const applied = await client.query('SELECT version, checksum FROM aurex_schema_migrations');
  const known = new Map(applied.rows.map(row => [row.version, row.checksum]));
  const files = (await readdir(MIGRATIONS_DIR)).filter(name => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();

  for (const file of files) {
    const sql = await readFile(resolve(MIGRATIONS_DIR, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (known.has(file)) {
      if (known.get(file) !== checksum) throw new Error(`Applied migration checksum changed: ${file}`);
      continue;
    }

    await client.query('BEGIN');
    try {
      // A transaction-scoped lock is automatically released on COMMIT/ROLLBACK,
      // even when DATABASE_URL points at a transaction-pooled Neon endpoint.
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [LOCK_KEY]);

      // Another deploy may have applied this migration while this process waited.
      const current = await client.query('SELECT checksum FROM aurex_schema_migrations WHERE version = $1', [file]);
      if (current.rows.length) {
        if (current.rows[0].checksum !== checksum) throw new Error(`Applied migration checksum changed: ${file}`);
        await client.query('COMMIT');
        known.set(file, checksum);
        continue;
      }

      await client.query(sql);
      await client.query(
        'INSERT INTO aurex_schema_migrations (version, checksum) VALUES ($1, $2)',
        [file, checksum]
      );
      await client.query('COMMIT');
      known.set(file, checksum);
      console.log(`Applied PostgreSQL migration: ${file}`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Migration ${file} failed: ${error.message}`);
    }
  }

  console.log(`PostgreSQL migrations complete. Checked ${files.length} migrations.`);
} finally {
  client.release();
  await db.close();
}
