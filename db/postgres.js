import { Pool } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';

const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;

function normalizeSql(sql) {
  let text = String(sql);
  const ignoreConflicts = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(text);
  text = text.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
  text = text.replace(/datetime\('now','-10 minutes'\)/gi, "now()-interval '10 minutes'");
  text = text.replace(/\bCURRENT_TIMESTAMP\b/gi, 'now()');
  text = text.replace(/\bsubstr\(/gi, 'substring(');
  text = text.replace(/\s+COLLATE\s+NOCASE\b/gi, '');
  let index = 0;
  text = text.replace(/\?/g, () => '$' + (++index));
  if (ignoreConflicts && !/\bON\s+CONFLICT\b/i.test(text)) {
    text = text.replace(/;?\s*$/, ' ON CONFLICT DO NOTHING');
  }
  return text;
}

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

  const transactionContext = new AsyncLocalStorage();
  const pool = new PoolClass({
    connectionString,
    max: Number.isInteger(max) && max > 0 ? max : DEFAULT_POOL_MAX,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    application_name: applicationName,
    ssl: { rejectUnauthorized: true }
  });

  pool.on?.('error', error => {
    console.error('AUREX PostgreSQL pool error:', error?.message || error);
  });

  const database = {
    pool,
    query(text, values) {
      const client = transactionContext.getStore();
      return (client || pool).query(normalizeSql(text), values);
    },
    prepare(text) {
      const sql = normalizeSql(text);
      return {
        async get(...values) {
          return (await database.query(sql, values)).rows[0];
        },
        async all(...values) {
          return (await database.query(sql, values)).rows;
        },
        async run(...values) {
          const result = await database.query(sql, values);
          return { changes: result.rowCount || 0, rowCount: result.rowCount || 0 };
        }
      };
    },
    async exec(text) {
      return database.query(text);
    },
    pragma() {
      return undefined;
    },
    transaction(work) {
      if (typeof work !== 'function') throw new TypeError('A transaction callback is required.');
      if (work.length > 0) return database.runTransaction(work);
      return (...args) => database.runTransaction(() => work(...args));
    },
    async runTransaction(work) {
      const client = await pool.connect();
      let began = false;
      try {
        await client.query('BEGIN');
        began = true;
        const result = await transactionContext.run(client, () => work(client));
        await client.query('COMMIT');
        began = false;
        return result;
      } catch (error) {
        if (began) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) { error.rollbackError = rollbackError; }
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
  return database;
}
