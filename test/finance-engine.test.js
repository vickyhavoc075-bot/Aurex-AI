import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSnapshot, calculateSnapshot } from '../finance-engine.js';

const baseSnapshot = {
  currency: 'INR',
  cashToday: 1000,
  minimumCashBuffer: 500,
  forecastDays: 3,
  forecastEndCash: 1000,
  lowestForecastCash: 1000,
  lowestForecastDay: 0,
  receivables: [],
  payables: [],
  assumptions: {}
};

test('cleanSnapshot rejects missing snapshots', () => {
  assert.throws(() => cleanSnapshot(null), /snapshot is required/i);
});

test('cleanSnapshot rejects negative receivable amounts', () => {
  assert.throws(() => cleanSnapshot({
    ...baseSnapshot,
    receivables: [{ amount: -1, dueInDays: 1 }]
  }), /greater than zero/i);
});

test('cleanSnapshot normalizes optional forecast assumptions', () => {
  const cleaned = cleanSnapshot(baseSnapshot);
  assert.equal(cleaned.currency, 'INR');
  assert.equal(cleaned.assumptions.dailyOperatingInflow, 0);
  assert.deepEqual(cleaned.assumptions.rentDays, []);
  assert.deepEqual(cleaned.assumptions.payrollDays, []);
});

test('calculateSnapshot applies dated receipts and payments deterministically', () => {
  const cleaned = cleanSnapshot({
    ...baseSnapshot,
    receivables: [{ customer: 'Customer A', amount: 500, dueInDays: 2 }],
    payables: [{ supplier: 'Supplier B', amount: 200, dueInDays: 3 }]
  });
  const result = calculateSnapshot(cleaned);
  assert.equal(result.forecastEndCash, 1300);
  assert.equal(result.lowestForecastCash, 1000);
  assert.equal(result.verifiedCalculations.totalReceivables, 500);
  assert.equal(result.verifiedCalculations.totalPayables, 200);
});

test('calculateSnapshot does not invent operating inflows or expenses', () => {
  const result = calculateSnapshot(cleanSnapshot(baseSnapshot));
  assert.equal(result.forecastEndCash, 1000);
  assert.equal(result.verifiedCalculations.bufferShortfall, 0);
});

test('cleanSnapshot rejects fractional or out-of-range cash-flow dates', () => {
  assert.throws(() => cleanSnapshot({
    ...baseSnapshot,
    receivables: [{ amount: 100, dueInDays: 1.5, expectedInDays: 2 }]
  }), /whole days/i);
  assert.throws(() => cleanSnapshot({
    ...baseSnapshot,
    payables: [{ amount: 100, dueInDays: -1, expectedInDays: 2 }]
  }), /whole days/i);
});

test('cleanSnapshot rejects zero-value open balances', () => {
  assert.throws(() => cleanSnapshot({
    ...baseSnapshot,
    receivables: [{ amount: 0, dueInDays: 1 }]
  }), /greater than zero/i);
});

test('cleanSnapshot rejects invalid currency and negative buffer', () => {
  assert.throws(() => cleanSnapshot({ ...baseSnapshot, currency: 'RUPEES' }), /three-letter ISO/i);
  assert.throws(() => cleanSnapshot({ ...baseSnapshot, minimumCashBuffer: -1 }), /cannot be negative/i);
});

test('cleanSnapshot rejects duplicate or invalid scheduled expense days', () => {
  assert.throws(() => cleanSnapshot({
    ...baseSnapshot,
    assumptions: { rentDays: [2, 2], rentAmount: 100 }
  }), /unique whole forecast days/i);
  assert.throws(() => cleanSnapshot({
    ...baseSnapshot,
    assumptions: { payrollDays: [0], payrollAmount: 100 }
  }), /unique whole forecast days/i);
});

test('calculateSnapshot applies recurring daily inflow and scheduled operating costs', () => {
  const result = calculateSnapshot(cleanSnapshot({
    ...baseSnapshot,
    cashToday: 1000,
    assumptions: {
      dailyOperatingInflow: 100,
      rentDays: [2],
      rentAmount: 250,
      payrollDays: [3],
      payrollAmount: 300
    }
  }));
  assert.equal(result.forecastEndCash, 750);
  assert.equal(result.lowestForecastCash, 750);
  assert.equal(result.lowestForecastDay, 3);
});

test('calculateSnapshot does not treat due date as expected cash date when a separate expected date exists', () => {
  const result = calculateSnapshot(cleanSnapshot({
    ...baseSnapshot,
    receivables: [{ amount: 500, dueInDays: 1, expectedInDays: 3 }]
  }));
  assert.equal(result.forecastEndCash, 1500);
  assert.equal(result.lowestForecastCash, 1000);
  assert.equal(result.lowestForecastDay, 0);
});
