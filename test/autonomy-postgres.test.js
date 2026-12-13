import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureAutonomySchema,
  saveBudgetTarget,
  listBudgetTargets,
  runAutonomyCheck,
  listAutonomyInsights,
  startAutonomyMonitor
} from '../autonomy-engine.js';

test('PostgreSQL autonomy schema is owned by migrations', () => {
  assert.doesNotThrow(() => ensureAutonomySchema({ query: async () => ({ rows: [] }) }));
});

test('PostgreSQL budget target uses parameterized async queries', async () => {
  const calls = [];
  const db = {
    async query(sql, values=[]) {
      calls.push({ sql, values });
      if (sql.includes('SELECT base_currency')) return { rows: [{ base_currency: 'INR' }] };
      if (sql.includes('SELECT * FROM company_budgets')) return { rows: [{ id: 'b1', metric: 'revenue_target', target_minor: '125000' }] };
      return { rows: [] };
    }
  };
  const result = await saveBudgetTarget(db, {
    metric: 'revenue_target', label: 'Monthly revenue', targetAmount: 1250,
    periodStart: '2026-12-01', periodEnd: '2026-12-31'
  }, 'co-1');
  assert.equal(result.target_minor, '125000');
  assert.equal(calls.length, 3);
  assert.match(calls[1].sql, /\$1/);
  assert.match(calls[1].sql, /ON CONFLICT/);
  assert.equal(calls[1].values[4], 125000);
});

test('PostgreSQL budget and insight list queries are asynchronous and tenant scoped', async () => {
  const calls = [];
  const db = { async query(sql, values) { calls.push({ sql, values }); return { rows: [] }; } };
  assert.deepEqual(await listBudgetTargets(db, 'co-2'), []);
  assert.deepEqual(await listAutonomyInsights(db, 'co-2'), []);
  assert.equal(calls[0].values[0], 'co-2');
  assert.equal(calls[1].values[0], 'co-2');
});

test('PostgreSQL autonomy check handles an empty tenant set', async () => {
  const calls = [];
  const db = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql === 'SELECT id FROM companies') return { rows: [] };
      if (sql.includes('SELECT * FROM autonomy_runtime')) return { rows: [] };
      throw new Error('Unexpected SQL: ' + sql);
    }
  };
  assert.deepEqual(await runAutonomyCheck(db, { asOf: new Date('2026-12-13T12:00:00.000Z') }), []);
  assert.equal(calls.length, 2);
});

test('PostgreSQL autonomy monitor does not overlap asynchronous checks', async () => {
  let active = 0, maximum = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const db = { query: async sql => {
    if (sql === 'SELECT id FROM companies') {
      active++; maximum = Math.max(maximum, active);
      await gate;
      active--;
      return { rows: [] };
    }
    return { rows: [] };
  } };
  const monitor = startAutonomyMonitor(db, { intervalMs: 100000 });
  const first = monitor.tick();
  const second = monitor.tick();
  assert.equal(maximum, 1);
  release();
  await first;
  await new Promise(resolve => setImmediate(resolve));
  monitor.stop();
  assert.equal(maximum, 1);
  void second;
});
