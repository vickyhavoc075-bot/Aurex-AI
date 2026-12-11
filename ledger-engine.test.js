import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTransactionJournal } from './ledger-engine.js';

const base = { id:'test-1', party:'Example Co', amount:118, date:'2026-12-12', currency:'INR', status:'completed' };
const journal = (type, extra={}) => buildTransactionJournal({...base,type,...extra},'INR');

test('customer invoice posts receivable and revenue plus output tax without cash', () => {
  const j=journal('sales',{status:'pending',taxAmount:18});
  assert.equal(j.sourceType,'customer_invoice');
  assert.deepEqual(j.lines.map(x=>x.accountCode),['1100','4000','2100']);
  assert.equal(j.totalDebitMinor,j.totalCreditMinor);
});

test('supplier bill posts payable and recoverable input tax without cash', () => {
  const j=journal('purchase',{status:'pending',taxAmount:18,purchaseAccountCode:'5100',taxTreatment:'recoverable'});
  assert.equal(j.sourceType,'supplier_bill');
  assert.deepEqual(j.lines.map(x=>x.accountCode),['5100','2000','1400']);
  assert.equal(j.totalDebitMinor,j.totalCreditMinor);
});

test('customer receipt reduces receivables and increases cash', () => {
  const j=journal('received');
  assert.deepEqual(j.lines.map(x=>x.accountCode),['1000','1100']);
});

test('supplier payment reduces payables and cash', () => {
  const j=journal('paid');
  assert.deepEqual(j.lines.map(x=>x.accountCode),['2000','1000']);
});

test('tax liability is accrued without reducing cash', () => {
  const j=journal('tax',{status:'pending'});
  assert.deepEqual(j.lines.map(x=>x.accountCode),['5200','2100']);
});

test('tax payment reduces tax payable and cash', () => {
  const j=journal('tax-paid');
  assert.deepEqual(j.lines.map(x=>x.accountCode),['2100','1000']);
});

test('customer advance increases cash and customer-advance liability', () => {
  const j=journal('advance');
  assert.deepEqual(j.lines.map(x=>x.accountCode),['1000','2200']);
});

test('investor funding and owner capital increase cash and equity', () => {
  assert.deepEqual(journal('investor').lines.map(x=>x.accountCode),['1000','3000']);
  assert.deepEqual(journal('capital').lines.map(x=>x.accountCode),['1000','3000']);
});

test('loan receipt increases cash and loan liability', () => {
  assert.deepEqual(journal('loan-in').lines.map(x=>x.accountCode),['1000','2300']);
});

test('other income increases cash and income', () => {
  assert.deepEqual(journal('income').lines.map(x=>x.accountCode),['1000','4100']);
});

test('fixed asset purchase increases fixed assets and reduces cash', () => {
  assert.deepEqual(journal('asset-buy').lines.map(x=>x.accountCode),['1500','1000']);
});

test('unsupported or ambiguous transaction types are rejected', () => {
  for (const type of ['transfer','adjustment','investment','asset-sale','loan-out','refund-in']) {
    assert.throws(()=>journal(type),/does not have an approved ledger mapping/);
  }
});

test('invoice and bill status cannot be marked completed at initial posting', () => {
  assert.throws(()=>journal('sales'),/must remain pending/);
  assert.throws(()=>journal('purchase',{purchaseAccountCode:'5100'}),/must remain pending/);
});

test('multi-currency postings are rejected until supported', () => {
  assert.throws(()=>buildTransactionJournal({...base,type:'income',currency:'USD'},'INR'),/Multi-currency/);
});
