import test from 'node:test';
import assert from 'node:assert/strict';
import { toMinorUnits, validateJournalEntry, buildTransactionJournal, DEFAULT_CHART_OF_ACCOUNTS } from '../ledger-engine.js';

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

test('maps a pending customer invoice to receivables and revenue', () => {
  const journal = buildTransactionJournal({id:'tx-1',type:'sales',party:'Customer A',amount:1000,date:'2026-12-12',status:'pending',reference:'INV-1'},'INR');
  assert.equal(journal.sourceType,'customer_invoice');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['1100',100000,0],['4000',0,100000]
  ]);
});

test('maps a pending supplier bill to expense and payables', () => {
  const journal = buildTransactionJournal({id:'tx-2',type:'purchase',party:'Supplier A',amount:500,date:'2026-12-12',status:'pending',purchaseAccountCode:'5100'},'INR');
  assert.equal(journal.sourceType,'supplier_bill');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['5100',50000,0],['2000',0,50000]
  ]);
});

test('maps customer receipts and supplier payments to cash and control accounts', () => {
  const receipt = buildTransactionJournal({id:'tx-3',type:'received',party:'Customer A',amount:250,date:'2026-12-12',status:'completed'},'INR');
  const payment = buildTransactionJournal({id:'tx-4',type:'paid',party:'Supplier A',amount:125,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(receipt.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',25000,0],['1100',0,25000]]);
  assert.deepEqual(payment.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['2000',12500,0],['1000',0,12500]]);
});

test('maps loan principal repayment to reduce loan liability and cash', () => {
  const journal = buildTransactionJournal({id:'tx-loan-out',type:'loan-out',party:'Bank',amount:250,date:'2026-12-12',status:'completed'},'INR');
  assert.equal(journal.sourceType,'loan_repayment');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['2300',25000,0],['1000',0,25000]
  ]);
});

test('refuses unsupported or incorrectly staged transaction types', () => {
  const tax = buildTransactionJournal({id:'tx-5',type:'tax',party:'Tax Office',amount:100,date:'2026-12-12',status:'pending'});
  assert.equal(tax.sourceType,'tax_liability');
  assert.deepEqual(tax.lines.map(x=>x.accountCode),['5200','2100']);
  assert.throws(() => buildTransactionJournal({id:'tx-6',type:'sales',party:'Customer A',amount:100,date:'2026-12-12',status:'completed'}),/must remain pending/i);
});

test('splits sales invoice total into net revenue and output tax', () => {
  const journal = buildTransactionJournal({id:'tx-tax-sale',type:'sales',party:'Customer B',amount:1180,taxAmount:180,date:'2026-12-12',status:'pending'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['1100',118000,0],['4000',0,100000],['2100',0,18000]
  ]);
});

test('splits supplier bill into expense, recoverable input tax and payable', () => {
  const journal = buildTransactionJournal({id:'tx-tax-buy',type:'purchase',party:'Supplier B',amount:1180,taxAmount:180,date:'2026-12-12',status:'pending',purchaseAccountCode:'5100',taxTreatment:'recoverable'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['5100',100000,0],['2000',0,118000],['1400',18000,0]
  ]);
});

test('rejects invalid tax amounts and tax on settlement entries', () => {
  assert.throws(() => buildTransactionJournal({id:'tx-tax-invalid',type:'sales',party:'Customer C',amount:100,taxAmount:100,date:'2026-12-12',status:'pending'}),/smaller than the total/i);
  assert.throws(() => buildTransactionJournal({id:'tx-tax-receipt',type:'received',party:'Customer C',amount:100,taxAmount:10,date:'2026-12-12',status:'completed'}),/belongs on the original invoice/i);
});

test('rejects transactions in a different currency from the company base currency', () => {
  assert.throws(() => buildTransactionJournal({id:'tx-usd',type:'sales',party:'Customer D',amount:100,date:'2026-12-12',status:'pending',currency:'USD'},'INR'),/must match the company base currency/i);
});

test('posts supplier tax to expense when tax is not recoverable', () => {
  const journal = buildTransactionJournal({id:'tx-tax-expense',type:'purchase',party:'Supplier C',amount:1180,taxAmount:180,date:'2026-12-12',status:'pending',purchaseAccountCode:'5100',taxTreatment:'nonrecoverable'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['5100',118000,0],['2000',0,118000]
  ]);
});

test('requires supplier bill account classification', () => {
  assert.throws(() => buildTransactionJournal({id:'tx-no-class',type:'purchase',party:'Supplier D',amount:100,date:'2026-12-12',status:'pending'},'INR'),/choose whether this supplier bill/i);
});

test('preserves invoice reference and counterparty for duplicate protection', () => {
  const journal = buildTransactionJournal({id:'tx-ref',type:'sales',party:'Customer Ref',amount:100,date:'2026-12-12',status:'pending',reference:'INV-REF-1'},'INR');
  assert.equal(journal.counterparty,'Customer Ref');
  assert.equal(journal.externalReference,'INV-REF-1');
});

test('supports inventory classification for supplier bills', () => {
  const journal = buildTransactionJournal({id:'tx-stock',type:'purchase',party:'Supplier Stock',amount:100,date:'2026-12-12',status:'pending',purchaseAccountCode:'1200'},'INR');
  assert.equal(journal.lines[0].accountCode,'1200');
  assert.equal(journal.totalDebitMinor,journal.totalCreditMinor);
});
