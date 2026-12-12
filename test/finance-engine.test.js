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
  assert.throws(() => cleanSnapshot({ ...baseSnapshot, currency: 'RUPEES' }), /ISO/i);
  assert.throws(() => cleanSnapshot({ ...baseSnapshot, currency: 'ZZZ' }), /ISO/i);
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


test('forecast applies recurring inflows and outflows on their calendar dates', () => {
  const result=calculateSnapshot(cleanSnapshot({
    ...baseSnapshot,forecastStartDate:'2026-12-01',cashToday:1000,forecastDays:10,
    assumptions:{recurringFlows:[
      {description:'Weekly sales',direction:'inflow',amount:100,startDate:'2026-12-03',intervalDays:7},
      {description:'Weekly rent',direction:'outflow',amount:40,startDate:'2026-12-05',intervalDays:7}
    ]}
  }));
  // Inflow on days 2 and 9; outflow on days 4.
  assert.equal(result.forecastEndCash,1160);
  assert.equal(result.verifiedCalculations.totalReceivables,0);
});

test('forecast uses the currency minor-unit precision without floating point drift', () => {
  const result=calculateSnapshot(cleanSnapshot({
    ...baseSnapshot,currency:'KWD',cashToday:1.001,forecastDays:2,
    assumptions:{dailyOperatingInflow:0.001}
  }));
  assert.equal(result.forecastEndCash,1.003);
  assert.equal(result.lowestForecastCash,1.001);
});

test('cleanSnapshot rejects unsupported forecast horizons and malformed recurring flows', () => {
  assert.throws(()=>cleanSnapshot({...baseSnapshot,forecastDays:366}),/1 to 365/i);
  assert.throws(()=>cleanSnapshot({...baseSnapshot,forecastDays:0}),/1 to 365/i);
  assert.throws(()=>cleanSnapshot({...baseSnapshot,assumptions:{recurringFlows:[{direction:'inflow',amount:100,startDate:'2026-12-01',intervalDays:10}]}}),/interval/i);
  assert.throws(()=>cleanSnapshot({...baseSnapshot,assumptions:{recurringFlows:[{direction:'unknown',amount:100,startDate:'2026-12-01',intervalDays:7}]}}),/direction/i);
});


test('forecast uses zero-decimal ISO currencies without inventing fractional units',()=>{
  const result=calculateSnapshot(cleanSnapshot({...baseSnapshot,currency:'XAF',cashToday:1000,forecastDays:2,assumptions:{dailyOperatingInflow:1}}));
  assert.equal(result.forecastEndCash,1002);
});
