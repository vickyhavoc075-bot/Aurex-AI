import test from 'node:test';
import assert from 'node:assert/strict';
import { toSignedMinorUnits, toMinorUnits, validateJournalEntry, buildTransactionJournal, calculateSettlementFx, DEFAULT_CHART_OF_ACCOUNTS } from '../ledger-engine.js';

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
  assert.ok(DEFAULT_CHART_OF_ACCOUNTS.every(account => ['asset','contra_asset','liability','equity','income','contra_income','expense'].includes(account.type)));
});

test('maps a pending customer invoice to receivables and revenue', () => {
  const journal = buildTransactionJournal({id:'tx-1',type:'sales',party:'Customer A',amount:1000,date:'2026-12-12',status:'pending',reference:'INV-1'},'INR');
  assert.equal(journal.externalReference,'INV-1');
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
    ['1100',118000,0],['4000',0,100000],['2140',0,18000]
  ]);
});

test('splits supplier bill into expense, recoverable input tax and payable', () => {
  const journal = buildTransactionJournal({id:'tx-tax-buy',type:'purchase',party:'Supplier B',amount:1180,taxAmount:180,date:'2026-12-12',status:'pending',purchaseAccountCode:'5100',taxTreatment:'recoverable'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[
    ['5100',100000,0],['2000',0,118000],['1440',18000,0]
  ]);
});

test('rejects invalid tax amounts and tax on settlement entries', () => {
  assert.throws(() => buildTransactionJournal({id:'tx-tax-invalid',type:'sales',party:'Customer C',amount:100,taxAmount:100,date:'2026-12-12',status:'pending'}),/smaller than the total/i);
  assert.throws(() => buildTransactionJournal({id:'tx-tax-receipt',type:'received',party:'Customer C',amount:100,taxAmount:10,date:'2026-12-12',status:'completed'}),/belongs on the original invoice/i);
});

test('rejects foreign-currency transactions without dated provider rate evidence', () => {
  assert.throws(() => buildTransactionJournal({id:'tx-usd',type:'sales',party:'Customer D',amount:100,date:'2026-12-12',status:'pending',currency:'USD'},'INR'),/fresh, dated exchange rate/i);
});

test('converts a foreign-currency invoice into functional currency and retains source evidence', () => {
  const journal=buildTransactionJournal({id:'tx-usd-fx',type:'sales',party:'Customer D',amount:100,date:'2026-12-12',status:'pending',currency:'USD',
    fxRate:{base:'USD',quote:'INR',rate:83.25,rateDate:'2026-12-11',source:'Frankfurter / ECB reference rates',fetchedAt:'2026-12-12T00:00:00.000Z',stale:false}},'INR');
  assert.equal(journal.currency,'INR');
  assert.equal(journal.transactionCurrency,'USD');
  assert.equal(journal.foreignTotalMinor,10000);
  assert.equal(journal.exchangeRate,83.25);
  assert.equal(journal.fxRateSource,'Frankfurter / ECB reference rates');
  assert.equal(journal.totalDebitMinor,832500);
  assert.equal(journal.totalCreditMinor,832500);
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


test('maps supplier refunds back to the selected original expense or asset account', () => {
  const journal=buildTransactionJournal({id:'tx-refund',type:'refund-in',party:'Supplier R',amount:250,date:'2026-12-12',status:'completed',refundAccountCode:'5100'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',25000,0],['5100',0,25000]]);
  assert.throws(()=>buildTransactionJournal({id:'tx-refund-bad',type:'refund-in',party:'Supplier R',amount:250,date:'2026-12-12',status:'completed'},'INR'),/choose the original expense/i);
});

test('maps investments as an asset purchase rather than an operating expense', () => {
  const journal=buildTransactionJournal({id:'tx-investment',type:'investment',party:'Bank FD',amount:5000,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1600',500000,0],['1000',0,500000]]);
});

test('maps asset disposal using original cost, accumulated depreciation and gain or loss', () => {
  const gain=buildTransactionJournal({id:'tx-asset-gain',type:'asset-sale',party:'Buyer',amount:1000,date:'2026-12-12',status:'completed',assetCost:800,accumulatedDepreciation:200},'INR');
  assert.deepEqual(gain.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',100000,0],['1590',20000,0],['1500',0,80000],['4200',0,40000]]);
  const loss=buildTransactionJournal({id:'tx-asset-loss',type:'asset-sale',party:'Buyer',amount:500,date:'2026-12-12',status:'completed',assetCost:800,accumulatedDepreciation:200},'INR');
  assert.deepEqual(loss.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',50000,0],['1590',20000,0],['1500',0,80000],['5400',10000,0]]);
  assert.throws(()=>buildTransactionJournal({id:'tx-asset-invalid',type:'asset-sale',party:'Buyer',amount:500,date:'2026-12-12',status:'completed',assetCost:800,accumulatedDepreciation:900},'INR'),/cannot exceed/i);
});

test('maps transfers between distinct cash and bank accounts without profit or loss', () => {
  const journal=buildTransactionJournal({id:'tx-transfer',type:'transfer',party:'Own accounts',amount:300,date:'2026-12-12',status:'completed',fromAccountCode:'1000',toAccountCode:'1010'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1010',30000,0],['1000',0,30000]]);
  assert.throws(()=>buildTransactionJournal({id:'tx-transfer-invalid',type:'transfer',party:'Own accounts',amount:300,date:'2026-12-12',status:'completed',fromAccountCode:'1000',toAccountCode:'1000'},'INR'),/two different/i);
});

test('requires a reason and offset account for verified cash adjustments', () => {
  const journal=buildTransactionJournal({id:'tx-adjust',type:'adjustment',party:'Bank reconciliation',amount:125,date:'2026-12-12',status:'completed',adjustmentAccountCode:'5100',adjustmentDirection:'decrease',adjustmentReason:'Verified bank charge'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['5100',12500,0],['1000',0,12500]]);
  assert.throws(()=>buildTransactionJournal({id:'tx-adjust-invalid',type:'adjustment',party:'Bank reconciliation',amount:125,date:'2026-12-12',status:'completed'},'INR'),/offset account/i);
});

test('posts investor funding to a separate investor capital account', () => {
  const journal=buildTransactionJournal({id:'tx-investor',type:'investor',party:'Investor A',amount:1000,date:'2026-12-12',status:'completed'},'INR');
  assert.equal(journal.lines[1].accountCode,'3200');
});


test('reverses recoverable input tax when a supplier refund is received', () => {
  const journal=buildTransactionJournal({id:'tx-refund-tax',type:'refund-in',party:'Supplier Tax',amount:1180,taxAmount:180,date:'2026-12-12',status:'completed',refundAccountCode:'5100',taxTreatment:'recoverable'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',118000,0],['5100',0,100000],['1440',0,18000]]);
});

test('recognises output tax separately when disposing of a fixed asset', () => {
  const journal=buildTransactionJournal({id:'tx-asset-sale-tax',type:'asset-sale',party:'Buyer Tax',amount:1100,taxAmount:100,date:'2026-12-12',status:'completed',assetCost:800,accumulatedDepreciation:200},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',110000,0],['1590',20000,0],['1500',0,80000],['2140',0,10000],['4200',0,40000]]);
});


test('splits loan repayment between principal liability and interest expense', () => {
  const journal=buildTransactionJournal({id:'tx-loan-interest',type:'loan-out',party:'Bank',amount:250,interestAmount:50,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['2300',20000,0],['5500',5000,0],['1000',0,25000]]);
  assert.throws(()=>buildTransactionJournal({id:'tx-loan-interest-invalid',type:'loan-out',party:'Bank',amount:250,interestAmount:250,date:'2026-12-12',status:'completed'},'INR'),/interest must be less than/i);
});


test('posts receipts and payments to the selected cash or bank account', () => {
  const receipt=buildTransactionJournal({id:'tx-bank-receipt',type:'received',party:'Customer Bank',amount:100,date:'2026-12-12',status:'completed',cashAccountCode:'1010'},'INR');
  const payment=buildTransactionJournal({id:'tx-cash-payment',type:'paid',party:'Supplier Cash',amount:50,date:'2026-12-12',status:'completed',cashAccountCode:'1020'},'INR');
  assert.equal(receipt.lines[0].accountCode,'1010');
  assert.equal(payment.lines[1].accountCode,'1020');
  assert.throws(()=>buildTransactionJournal({id:'tx-invalid-cash',type:'income',party:'Other',amount:50,date:'2026-12-12',status:'completed',cashAccountCode:'9999'},'INR'),/valid cash or bank account/i);
});


test('maps customer refunds to sales returns, output-tax reversal and the selected cash account', () => {
  const journal=buildTransactionJournal({id:'tx-customer-refund',type:'refund-out',party:'Customer R',amount:1180,taxAmount:180,date:'2026-12-12',status:'completed',cashAccountCode:'1010'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['4050',100000,0],['2140',18000,0],['1010',0,118000]]);
});


test('splits intra-state GST into equal CGST and SGST control accounts', () => {
  const sale=buildTransactionJournal({id:'tx-gst-intra',type:'sales',party:'Customer GST',amount:1180,taxAmount:180,gstType:'intra',date:'2026-12-12',status:'pending'},'INR');
  assert.deepEqual(sale.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1100',118000,0],['4000',0,100000],['2110',0,9000],['2120',0,9000]]);
  const purchase=buildTransactionJournal({id:'tx-gst-input',type:'purchase',party:'Supplier GST',amount:1180,taxAmount:180,gstType:'intra',taxTreatment:'recoverable',purchaseAccountCode:'5100',date:'2026-12-12',status:'pending'},'INR');
  assert.deepEqual(purchase.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['5100',100000,0],['2000',0,118000],['1410',9000,0],['1420',9000,0]]);
});

test('posts inter-state GST to IGST control accounts and rejects invalid GST classifications', () => {
  const sale=buildTransactionJournal({id:'tx-gst-inter',type:'sales',party:'Customer IGST',amount:1180,taxAmount:180,gstType:'inter',date:'2026-12-12',status:'pending'},'INR');
  assert.deepEqual(sale.lines.map(x=>x.accountCode),['1100','4000','2130']);
  assert.throws(()=>buildTransactionJournal({id:'tx-gst-bad',type:'sales',party:'Customer',amount:1180,taxAmount:180,gstType:'unknown',date:'2026-12-12',status:'pending'},'INR'),/valid GST treatment/i);
});

test('records TDS deducted from customer receipts as a tax receivable', () => {
  const receipt=buildTransactionJournal({id:'tx-tds-receipt',type:'received',party:'Customer TDS',amount:1000,tdsAmount:100,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(receipt.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['1000',90000,0],['1450',10000,0],['1100',0,100000]]);
});

test('records TDS withheld from supplier payment as a payable and deposits it separately', () => {
  const payment=buildTransactionJournal({id:'tx-tds-vendor',type:'paid',party:'Supplier TDS',amount:1000,tdsAmount:100,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(payment.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['2000',100000,0],['1000',0,90000],['2150',0,10000]]);
  const deposit=buildTransactionJournal({id:'tx-tds-deposit',type:'tds-paid',party:'Income Tax Department',amount:100,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(deposit.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['2150',10000,0],['1000',0,10000]]);
});

test('rejects TDS on unrelated transaction types and TDS equal to gross settlement', () => {
  assert.throws(()=>buildTransactionJournal({id:'tx-tds-invalid',type:'sales',party:'Customer',amount:1000,tdsAmount:100,date:'2026-12-12',status:'pending'},'INR'),/only supported on customer receipts and supplier payments/i);
  assert.throws(()=>buildTransactionJournal({id:'tx-tds-full',type:'paid',party:'Supplier',amount:1000,tdsAmount:1000,date:'2026-12-12',status:'completed'},'INR'),/less than the gross settlement/i);
});


test('settles a GST liability using available input tax credit and net cash', () => {
  const journal=buildTransactionJournal({id:'tx-gst-settlement',type:'gst-paid',party:'GST Authority',amount:180,gstOutputAccountCode:'2110',gstInputAccountCode:'1410',gstCreditUsed:80,date:'2026-12-12',status:'completed'},'INR');
  assert.deepEqual(journal.lines.map(x=>[x.accountCode,x.debitMinor,x.creditMinor]),[['2110',18000,0],['1410',0,8000],['1000',0,10000]]);
  assert.throws(()=>buildTransactionJournal({id:'tx-gst-settlement-bad',type:'gst-paid',party:'GST Authority',amount:180,gstOutputAccountCode:'9999',date:'2026-12-12',status:'completed'},'INR'),/valid GST output liability/i);
  assert.throws(()=>buildTransactionJournal({id:'tx-gst-credit-bad',type:'gst-paid',party:'GST Authority',amount:180,gstCreditUsed:200,date:'2026-12-12',status:'completed'},'INR'),/cannot exceed/i);
});


test('end-to-end journal sequence reconciles customer, supplier, cash and TDS control balances', () => {
  const entries=[
    buildTransactionJournal({id:'seq-sales',type:'sales',party:'Customer Seq',amount:1180,taxAmount:180,date:'2026-12-12',status:'pending'},'INR'),
    buildTransactionJournal({id:'seq-receipt',type:'received',party:'Customer Seq',amount:1180,tdsAmount:180,tdsSection:'194C',date:'2026-12-12',status:'completed'},'INR'),
    buildTransactionJournal({id:'seq-purchase',type:'purchase',party:'Supplier Seq',amount:1180,taxAmount:180,taxTreatment:'recoverable',purchaseAccountCode:'5100',date:'2026-12-12',status:'pending'},'INR'),
    buildTransactionJournal({id:'seq-payment',type:'paid',party:'Supplier Seq',amount:1180,tdsAmount:180,tdsSection:'194J',date:'2026-12-12',status:'completed'},'INR'),
    buildTransactionJournal({id:'seq-tds-deposit',type:'tds-paid',party:'Income Tax Department',amount:180,date:'2026-12-12',status:'completed'},'INR')
  ];
  const balances={};
  for(const entry of entries)for(const line of entry.lines)balances[line.accountCode]=(balances[line.accountCode]||0)+line.debitMinor-line.creditMinor;
  assert.equal(balances['1100']||0,0,'customer receivable clears');
  assert.equal(balances['2000']||0,0,'supplier payable clears');
  assert.equal(balances['1000']||0,-18000,'cash reflects the separately deposited supplier TDS while customer TDS remains receivable');
  assert.equal(balances['1450']||0,18000,'customer TDS is retained as receivable');
  assert.equal(balances['2150']||0,0,'supplier TDS payable clears on deposit');
  assert.equal(entries.reduce((n,x)=>n+x.totalDebitMinor,0),entries.reduce((n,x)=>n+x.totalCreditMinor,0),'all journals remain balanced');
});

test('end-to-end GST set-off clears output liability and reduces input credit and cash', () => {
  const entries=[
    buildTransactionJournal({id:'seq-gst-sales',type:'sales',party:'Customer GST Seq',amount:1180,taxAmount:180,gstType:'intra',date:'2026-12-12',status:'pending'},'INR'),
    buildTransactionJournal({id:'seq-gst-purchase',type:'purchase',party:'Supplier GST Seq',amount:1180,taxAmount:180,gstType:'intra',taxTreatment:'recoverable',purchaseAccountCode:'5100',date:'2026-12-12',status:'pending'},'INR'),
    buildTransactionJournal({id:'seq-gst-cgst-settle',type:'gst-paid',party:'GST Authority',amount:90,gstOutputAccountCode:'2110',gstInputAccountCode:'1410',gstCreditUsed:40,date:'2026-12-12',status:'completed'},'INR'),
    buildTransactionJournal({id:'seq-gst-sgst-settle',type:'gst-paid',party:'GST Authority',amount:90,gstOutputAccountCode:'2120',gstInputAccountCode:'1420',gstCreditUsed:20,date:'2026-12-12',status:'completed'},'INR')
  ];
  const balances={};
  for(const entry of entries)for(const line of entry.lines)balances[line.accountCode]=(balances[line.accountCode]||0)+line.debitMinor-line.creditMinor;
  assert.equal(balances['2110']||0,0,'output CGST liability clears');
  assert.equal(balances['2120']||0,0,'output SGST liability clears');
  assert.equal(balances['1410']||0,5000,'CGST input credit retains remaining balance');
  assert.equal(balances['1420']||0,7000,'SGST input credit retains remaining balance');
  assert.equal(balances['1000']||0,-12000,'cash pays only the net liability after input credit set-off');
  assert.equal(entries.reduce((n,x)=>n+x.totalDebitMinor,0),entries.reduce((n,x)=>n+x.totalCreditMinor,0),'all GST journals remain balanced');
});


test('monetary minor units follow ISO currency decimal precision',()=>{
 assert.equal(toMinorUnits(123,'JPY'),123);
 assert.equal(toMinorUnits(12.345,'KWD'),12345);
 assert.equal(toMinorUnits(12.34,'USD'),1234);
 assert.throws(()=>toMinorUnits(10,'ZZZ'),/valid ISO 4217/);
});

test('posts payroll as salary expense, net cash paid and statutory liabilities',()=>{
 const journal=buildTransactionJournal({id:'payroll-2026-12',type:'payroll',party:'Payroll',amount:100000,employeeDeductions:10000,employerContributions:12000,date:'2026-12-16',dueDate:'2027-01-15',status:'completed',reference:'PAY-2026-12',cashAccountCode:'1010'},'INR');
 assert.equal(journal.sourceType,'payroll_run');
 assert.equal(journal.totalDebitMinor,11200000);
 assert.equal(journal.totalCreditMinor,11200000);
 assert.equal(journal.lines.find(x=>x.accountCode==='1010').creditMinor,9000000);
 assert.equal(journal.lines.find(x=>x.accountCode==='2160').creditMinor,1000000);
 assert.equal(journal.lines.find(x=>x.accountCode==='2170').creditMinor,1200000);
 assert.equal(journal.lines.find(x=>x.accountCode==='5600').debitMinor,10000000);
 assert.equal(journal.lines.find(x=>x.accountCode==='5610').debitMinor,1200000);
});
test('payroll statutory remittance is split and balanced',()=>{
 const journal=buildTransactionJournal({id:'payroll-remit-1',type:'payroll-settlement',party:'Payroll',amount:22000,employeeDeductionPayment:10000,employerContributionPayment:12000,date:'2027-01-15',status:'completed',reference:'PAY-2026-12',cashAccountCode:'1010'},'INR');
 assert.equal(journal.sourceType,'payroll_statutory_payment');
 assert.equal(journal.totalDebitMinor,2200000);
 assert.equal(journal.totalCreditMinor,2200000);
 assert.equal(journal.lines.find(x=>x.accountCode==='1010').creditMinor,2200000);
});
test('payroll rejects deductions that consume or exceed gross pay',()=>{
 assert.throws(()=>buildTransactionJournal({id:'payroll-bad',type:'payroll',party:'Payroll',amount:1000,employeeDeductions:1000,date:'2026-12-16',status:'completed',reference:'PAY-BAD'},'INR'),/less than gross payroll/i);
});
test('payroll statutory remittance requires exact allocation to employee and employer balances',()=>{
 assert.throws(()=>buildTransactionJournal({id:'payroll-remit-bad',type:'payroll-settlement',party:'Payroll',amount:100,employeeDeductionPayment:80,employerContributionPayment:10,date:'2027-01-15',status:'completed',reference:'PAY-2026-12'},'INR'),/must equal employee deductions/i);
});

test('signed bank balances support zero and overdrafts',()=>{
  assert.equal(toSignedMinorUnits(0,'INR'),0);
  assert.equal(toSignedMinorUnits(125.50,'INR'),12550);
  assert.equal(toSignedMinorUnits(-125.50,'INR'),-12550);
  assert.throws(()=>toSignedMinorUnits(Number.NaN,'INR'));
});


test('realized FX settlement releases historical carrying value and records customer receipt gain',()=>{
  const result=calculateSettlementFx({
    settlementType:'customer_receipt',baseCurrency:'INR',sourceCurrency:'USD',settlementCurrency:'USD',
    sourceForeignAmountMinor:100000,sourceCarryingAmountMinor:8000000,
    settlementForeignAmountMinor:50000,settlementBaseAmountMinor:4500000
  });
  assert.equal(result.foreignAmountMinor,50000);
  assert.equal(result.carryingAmountMinor,4000000);
  assert.equal(result.realizedFxMinor,500000);
  assert.equal(result.realizedFxDirection,'gain');
  assert.equal(result.fxAccountCode,'4300');
  assert.equal(result.fxCreditMinor,500000);
  assert.equal(result.fxDebitMinor,0);
});

test('realized FX settlement records supplier payment losses and later partial settlement uses remaining carrying value',()=>{
  const first=calculateSettlementFx({
    settlementType:'supplier_payment',baseCurrency:'INR',sourceCurrency:'USD',settlementCurrency:'USD',
    sourceForeignAmountMinor:100000,sourceCarryingAmountMinor:8000000,
    settlementForeignAmountMinor:50000,settlementBaseAmountMinor:4500000
  });
  assert.equal(first.carryingAmountMinor,4000000);
  assert.equal(first.realizedFxDirection,'loss');
  assert.equal(first.fxAccountCode,'5450');
  const second=calculateSettlementFx({
    settlementType:'customer_receipt',baseCurrency:'INR',sourceCurrency:'USD',settlementCurrency:'USD',
    sourceForeignAmountMinor:100000,sourceCarryingAmountMinor:8000000,
    priorForeignSettledMinor:50000,priorCarryingSettledMinor:4000000,
    settlementForeignAmountMinor:50000,settlementBaseAmountMinor:3500000
  });
  assert.equal(second.carryingAmountMinor,4000000);
  assert.equal(second.realizedFxMinor,500000);
  assert.equal(second.realizedFxDirection,'loss');
  assert.equal(second.fxDebitMinor,500000);
});

test('base-currency settlement has no FX difference and foreign settlement rejects mismatched or legacy evidence',()=>{
  const base=calculateSettlementFx({
    settlementType:'supplier_payment',baseCurrency:'INR',sourceCurrency:'INR',settlementCurrency:'INR',
    sourceCarryingAmountMinor:10000,priorBaseSettledMinor:2500,priorCarryingSettledMinor:2500,
    settlementBaseAmountMinor:3000
  });
  assert.equal(base.carryingAmountMinor,3000);
  assert.equal(base.realizedFxMinor,0);
  assert.equal(base.realizedFxDirection,'none');
  assert.throws(()=>calculateSettlementFx({
    settlementType:'customer_receipt',baseCurrency:'INR',sourceCurrency:'USD',settlementCurrency:'INR',
    sourceForeignAmountMinor:100000,sourceCarryingAmountMinor:8000000,
    settlementForeignAmountMinor:50000,settlementBaseAmountMinor:4500000
  }),/currency must match/);
  assert.throws(()=>calculateSettlementFx({
    settlementType:'customer_receipt',baseCurrency:'INR',sourceCurrency:'USD',settlementCurrency:'USD',
    sourceForeignAmountMinor:100000,sourceCarryingAmountMinor:8000000,
    priorLegacySettlementCount:1,settlementForeignAmountMinor:50000,settlementBaseAmountMinor:4500000
  }),/Earlier foreign-currency settlements lack verified carrying-value evidence/);
});
