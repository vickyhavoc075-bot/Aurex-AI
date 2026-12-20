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

test('PostgreSQL SSL can be disabled explicitly for local test services', () => {
  class FakePool {
    constructor(options) { this.options = options; }
    on() {}
  }
  const db = createPostgresDatabase({
    connectionString: 'postgres://user:pass@localhost:5432/test',
    PoolClass: FakePool,
    ssl: false
  });
  assert.equal(db.pool.options.ssl, false);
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

test('PostgreSQL compatibility facade converts placeholders and returns row-shaped results', async () => {
  const calls=[];
  class FakePool {
    constructor() {}
    async query(sql,values) { calls.push([sql,values]); return { rows:[{id:'one'}],rowCount:1 }; }
    async connect() { throw new Error('not expected'); }
    async end() {}
    on() {}
  }
  const db=createPostgresDatabase({
    connectionString:'postgresql://user:pass@example.neon.tech/db',
    PoolClass:FakePool
  });
  assert.deepEqual(await db.prepare('SELECT * FROM example WHERE id=?').get('one'),{id:'one'});
  assert.deepEqual(await db.prepare('SELECT * FROM example WHERE id=?').all('one'),[{id:'one'}]);
  assert.deepEqual(await db.prepare('UPDATE example SET active=1 WHERE id=?').run('one'),{changes:1,rowCount:1});
  assert.equal(calls[0][0],'SELECT * FROM example WHERE id=$1');
  assert.deepEqual(calls[0][1],['one']);
});

test('PostgreSQL compatibility facade routes queries inside a transaction to its checked-out client', async () => {
  const calls=[];
  const client={
    async query(sql,values) { calls.push(['client',sql,values]); return {rows:[{id:'one'}],rowCount:1}; },
    release() { calls.push(['release']); }
  };
  class FakePool {
    constructor() {}
    async connect() { return client; }
    async query(sql,values) { calls.push(['pool',sql,values]); return {rows:[],rowCount:0}; }
    async end() {}
    on() {}
  }
  const db=createPostgresDatabase({
    connectionString:'postgresql://user:pass@example.neon.tech/db',
    PoolClass:FakePool
  });
  await db.transaction(async () => {
    await db.prepare('SELECT * FROM example WHERE id=?').get('one');
  });
  assert.equal(calls.filter(call=>call[0]==='client'&&call[1]==='SELECT * FROM example WHERE id=$1').length,1);
  assert.equal(calls.some(call=>call[0]==='pool'&&String(call[1]).startsWith('SELECT')),false);
});
