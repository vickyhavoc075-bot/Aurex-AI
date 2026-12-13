import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresDatabase } from '../db/postgres.js';

test('PostgreSQL mode fails closed when DATABASE_URL is missing', () => {
  assert.throws(
    () => createPostgresDatabase({ connectionString: '' }),
    /DATABASE_URL is required/
  );
});

test('PostgreSQL mode rejects non-PostgreSQL connection URLs', () => {
  assert.throws(
    () => createPostgresDatabase({ connectionString: 'sqlite:///tmp/aurex.db' }),
    /PostgreSQL connection URL/
  );
});

test('transaction commits successful work and always releases its client', async () => {
  const calls = [];
  const client = {
    async query(sql) { calls.push(sql); return { rows: [] }; },
    release() { calls.push('RELEASE'); }
  };
  class FakePool {
    constructor(options) { this.options = options; }
    async connect() { return client; }
    async query(sql, values) { calls.push([sql, values]); return { rows: [] }; }
    async end() { calls.push('END'); }
    on() {}
  }
  const db = createPostgresDatabase({
    connectionString: 'postgresql://user:pass@example.neon.tech/db',
    PoolClass: FakePool
  });
  const value = await db.transaction(async tx => {
    await tx.query('INSERT INTO example(id) VALUES($1)', ['one']);
    return 'ok';
  });
  assert.equal(value, 'ok');
  assert.deepEqual(calls, ['BEGIN', 'INSERT INTO example(id) VALUES($1)', 'COMMIT', 'RELEASE']);
  assert.equal(db.pool.options.ssl.rejectUnauthorized, true);
});

test('transaction rolls back on failure and releases its client', async () => {
  const calls = [];
  const client = {
    async query(sql) { calls.push(sql); return { rows: [] }; },
    release() { calls.push('RELEASE'); }
  };
  class FakePool {
    constructor() {}
    async connect() { return client; }
    async end() {}
    on() {}
  }
  const db = createPostgresDatabase({
    connectionString: 'postgres://user:pass@example.neon.tech/db',
    PoolClass: FakePool
  });
  await assert.rejects(
    db.transaction(async () => { throw new Error('expected failure'); }),
    /expected failure/
  );
  assert.deepEqual(calls, ['BEGIN', 'ROLLBACK', 'RELEASE']);
});
