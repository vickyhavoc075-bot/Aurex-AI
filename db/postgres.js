import { Pool } from 'pg';

const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * Create the PostgreSQL pool used by AUREX.
 * Production deliberately fails closed: it must never fall back to a local SQLite file.
 */
export function createPostgresDatabase({
  connectionString = process.env.DATABASE_URL,
  PoolClass = Pool,
  max = Number(process.env.PG_POOL_MAX || DEFAULT_POOL_MAX),
  idleTimeoutMillis = DEFAULT_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis = DEFAULT_CONNECTION_TIMEOUT_MS,
  applicationName = 'aurex-finance'
} = {}) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required for PostgreSQL mode. No local database fallback is permitted.');
  }
  if (!/^postgres(?:ql)?:\/\//i.test(connectionString)) {
    throw new Error('DATABASE_URL must be a PostgreSQL connection URL.');
  }

  const pool = new PoolClass({
    connectionString,
    max: Number.isInteger(max) && max > 0 ? max : DEFAULT_POOL_MAX,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    application_name: applicationName,
    // Neon requires TLS. Certificate verification remains enabled.
    ssl: { rejectUnauthorized: true }
  });

  pool.on?.('error', error => {
    // Keep background pool errors observable without leaking credentials.
    console.error('AUREX PostgreSQL pool error:', error?.message || error);
  });

  return {
    pool,
    query(text, values) {
      return pool.query(text, values);
    },
    async transaction(work) {
      if (typeof work !== 'function') throw new TypeError('A transaction callback is required.');
      const client = await pool.connect();
      let began = false;
      try {
        await client.query('BEGIN');
        began = true;
        const result = await work(client);
        await client.query('COMMIT');
        began = false;
        return result;
      } catch (error) {
        if (began) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) {
            error.rollbackError = rollbackError;
          }
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    }
  };
}
