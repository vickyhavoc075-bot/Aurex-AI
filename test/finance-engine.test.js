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
    receivables: [{ amount: -1 }]
  }), /cannot be negative/i);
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
