import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureFxSchema, fetchFxRate } from '../fx-engine.js';

test('PostgreSQL FX path skips runtime DDL because migrations own the schema', () => {
  assert.doesNotThrow(() => ensureFxSchema({ query: async () => ({ rows: [] }) }));
});

test('PostgreSQL FX cache returns normalized numeric and ISO date values', async () => {
  const now = Date.parse('2026-12-13T12:00:00.000Z');
  const calls = [];
  const db = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [{
        base_currency: 'USD',
        quote_currency: 'INR',
        rate_date: new Date('2026-12-12T00:00:00.000Z'),
        rate: '90.125',
        source: 'Frankfurter / ECB reference rates',
        fetched_at: new Date('2026-12-13T10:00:00.000Z')
      }] };
    }
  };
  const result = await fetchFxRate(db, 'USD', 'INR', { now });
  assert.equal(result.rate, 90.125);
  assert.equal(result.rateDate, '2026-12-12');
  assert.equal(result.fetchedAt, '2026-12-13T10:00:00.000Z');
  assert.equal(result.stale, false);
  assert.match(calls[0].sql, /\$1/);
});

test('PostgreSQL FX path persists a newly fetched rate with parameterized SQL', async () => {
  const now = Date.parse('2026-12-13T12:00:00.000Z');
  const calls = [];
  const db = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    }
  };
  const result = await fetchFxRate(db, 'USD', 'INR', {
    now,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ date: '2026-12-11', rates: { INR: 90.25 } })
    })
  });
  assert.equal(result.rate, 90.25);
  assert.equal(result.rateDate, '2026-12-11');
  assert.equal(calls.length, 2);
  assert.match(calls[1].sql, /INSERT INTO exchange_rates/);
  assert.deepEqual(calls[1].values.slice(0, 4), ['USD','INR','2026-12-11',90.25]);
});
