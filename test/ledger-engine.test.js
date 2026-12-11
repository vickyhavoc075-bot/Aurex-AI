import test from 'node:test';
import assert from 'node:assert/strict';
import { toMinorUnits, validateJournalEntry, DEFAULT_CHART_OF_ACCOUNTS } from '../ledger-engine.js';

const entry = {
  date: '2026-12-12',
  currency: 'INR',
  sourceType: 'customer_invoice',
  sourceId: 'INV-001',
  description: 'Record customer invoice',
  lines: [
    { accountCode: '1100', debit: 1180 },
    { accountCode: '4000', credit: 1000 },
    { accountCode: '2100', credit: 180 }
  ]
};

test('converts monetary amounts to integer minor units', () => {
  assert.equal(toMinorUnits(10.25, 'INR'), 1025);
  assert.equal(toMinorUnits(10, 'JPY'), 10);
  assert.equal(toMinorUnits(1.234, 'KWD'), 1234);
});

test('validates a balanced customer invoice journal', () => {
  const result = validateJournalEntry(entry);
  assert.equal(result.totalDebitMinor, 118000);
  assert.equal(result.totalCreditMinor, 118000);
  assert.equal(result.lines.length, 3);
});

test('rejects an unbalanced journal', () => {
  assert.throws(() => validateJournalEntry({
    ...entry,
    lines: [{ accountCode: '1100', debit: 100 }, { accountCode: '4000', credit: 99 }]
  }), /not balanced/i);
});

test('rejects a journal line with both debit and credit', () => {
  assert.throws(() => validateJournalEntry({
    ...entry,
    lines: [{ accountCode: '1100', debit: 100, credit: 100 }, { accountCode: '4000', credit: 200 }]
  }), /either a debit or a credit/i);
});

test('rejects zero, negative and invalid monetary amounts', () => {
  assert.throws(() => toMinorUnits(0), /positive monetary/i);
  assert.throws(() => toMinorUnits(-1), /positive monetary/i);
  assert.throws(() => toMinorUnits(1, 'RUPEES'), /positive monetary/i);
});

test('rejects invalid dates and missing source identity', () => {
  assert.throws(() => validateJournalEntry({ ...entry, date: '2026-02-30' }), /valid YYYY-MM-DD/i);
  assert.throws(() => validateJournalEntry({ ...entry, sourceId: '' }), /source type, source ID/i);
});

test('default chart of accounts has unique codes and valid account types', () => {
  const codes = DEFAULT_CHART_OF_ACCOUNTS.map(account => account.code);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(DEFAULT_CHART_OF_ACCOUNTS.every(account => ['asset','contra_asset','liability','equity','income','expense'].includes(account.type)));
});
