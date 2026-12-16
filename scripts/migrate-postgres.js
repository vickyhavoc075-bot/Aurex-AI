import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPostgresDatabase } from '../db/postgres.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDirectory = path.join(here, '..', 'db', 'migrations');
const LOCK_KEY = '724190338'; // Stable AUREX migration advisory-lock key.

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function main() {
  const database = createPostgresDatabase({connectionString:process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL,applicationName:'businest-migrations'});
  const client = await database.pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.aurex_schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = (await fs.readdir(migrationsDirectory))
      .filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/.test(name))
      .sort();

    if (files.length === 0) {
      throw new Error('No versioned PostgreSQL migrations found. Refusing to report a successful migration.');
    }

    const applied = await client.query(
      'SELECT version, checksum FROM public.aurex_schema_migrations ORDER BY version'
    );
    const known = new Map(applied.rows.map(row => [row.version, row.checksum]));

    for (const file of files) {
      const sql = await fs.readFile(path.join(migrationsDirectory, file), 'utf8');
      const checksum = sha256(sql);
      if (known.has(file)) {
        if (known.get(file) !== checksum) {
          throw new Error(`Applied migration ${file} has changed. Create a new migration instead of editing history.`);
        }
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO public.aurex_schema_migrations(version, checksum) VALUES($1, $2)',
          [file, checksum]
        );
        await client.query('COMMIT');
        console.log('Applied PostgreSQL migration:', file);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
      }
    }

    console.log(`PostgreSQL migrations complete. Checked ${files.length} migration(s).`);
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1::bigint)', [LOCK_KEY]); }
    finally {
      client.release();
      await database.close();
    }
  }
}

main().catch(error => {
  console.error('AUREX PostgreSQL migration failed:', error.message);
  process.exitCode = 1;
});
