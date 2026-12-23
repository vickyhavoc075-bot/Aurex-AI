import test from 'node:test';
import assert from 'node:assert/strict';
import { postTransactionPostgres, LedgerPostingError } from '../ledger-postgres.js';

test('PostgreSQL ledger posting atomically writes a balanced invoice, lines, reference and audit event', async () => {
  const poolCalls=[],transactionCalls=[];
  const db={
    async query(sql,values=[]) {
      poolCalls.push({sql,values});
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('FROM ledger_references'))return {rows:[]};
      if(sql.includes('FROM journal_entries'))return {rows:[]};
      throw new Error('Unexpected pool query: '+sql);
    },
    async transaction(work) {
      return work({async query(sql,values=[]) {
        transactionCalls.push({sql,values});
        if(sql.includes('SELECT id FROM journal_entries'))return {rows:[]};
        if(sql.includes('FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE'))return {rows:[{id:'doc-1',review_status:'approved',posted_journal_id:null,extraction_status:'ready_for_review',extraction_json:JSON.stringify({document_type:'sales_invoice',party_name:'Client A',document_number:'INV-100',document_date:'2026-12-10',currency:'INR',total_amount:100,tax_amount:0,confidence:'high',needs_review:[]})}],rowCount:1};
        if(sql.includes('UPDATE company_documents SET posted_journal_id'))return {rows:[],rowCount:1};
        if(sql.includes('SELECT journal_entry_id FROM ledger_references'))return {rows:[]};
        if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-1'}],rowCount:1};
        return {rows:[],rowCount:1};
      }});
    }
  };
  const result=await postTransactionPostgres(db,{
    companyId:'company-1',actorUserId:'user-1',
    documentId:'doc-1',
    transaction:{
      id:'invoice-100',type:'sales',status:'pending',date:'2026-12-10',
      dueDate:'2026-12-20',expectedDate:'2026-12-20',
      party:'Client A',reference:'INV-100',amount:100,currency:'INR'
    }
  });
  assert.equal(result.posted,true);
  assert.equal(result.sourceType,'customer_invoice');
  assert.equal(result.totalDebitMinor,10000);
  assert.equal(result.totalCreditMinor,10000);
  assert.ok(transactionCalls.some(call=>call.sql.includes('INSERT INTO journal_entries')));
  assert.equal(transactionCalls.filter(call=>call.sql.includes('INSERT INTO journal_lines')).length,2);
  assert.ok(transactionCalls.some(call=>call.sql.includes('INSERT INTO ledger_references')));
  assert.ok(transactionCalls.some(call=>call.sql.includes('INSERT INTO ledger_audit_events')));
  assert.ok(transactionCalls.some(call=>call.sql.includes('INSERT INTO business_event_outbox')));
  assert.ok(transactionCalls.some(call=>call.sql.includes('INSERT INTO business_event_deliveries')));
  assert.ok(transactionCalls.some(call=>call.sql.includes('UPDATE company_documents SET posted_journal_id')));
  assert.ok(transactionCalls.some(call=>call.values?.includes('document_posted_to_ledger')));
  assert.ok(transactionCalls.every(call=>!call.sql.includes('?')));
  assert.ok(poolCalls.length>=3);
});

test('PostgreSQL ledger posting rejects an existing source id before writing', async () => {
  const db={
    async query(sql) {
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('FROM ledger_references'))return {rows:[]};
      if(sql.includes('FROM journal_entries'))return {rows:[{id:'already-posted'}]};
      return {rows:[]};
    },
    async transaction(){throw new Error('transaction must not start for duplicate posting');}
  };
  await assert.rejects(
    postTransactionPostgres(db,{companyId:'company-1',actorUserId:'user-1',transaction:{
      id:'invoice-100',type:'sales',status:'pending',date:'2026-12-10',
      party:'Client A',reference:'INV-100',amount:100,currency:'INR'
    }}),
    error=>error instanceof LedgerPostingError&&error.status===409&&/already been posted/.test(error.message)
  );
});


test('PostgreSQL invoice posting requires approved source evidence and exact extracted-value matches',async()=>{
 const makeDb=doc=>({
  async query(sql){if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};if(sql.includes('FROM ledger_references'))return {rows:[]};if(sql.includes('FROM journal_entries'))return {rows:[]};return {rows:[]};},
  async transaction(work){return work({async query(sql){if(sql.includes('FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE'))return {rows:doc?[doc]:[],rowCount:doc?1:0};return {rows:[],rowCount:1};}});}
 });
 const tx={id:'invoice-evidence-1',type:'sales',status:'pending',date:'2026-12-10',dueDate:'2026-12-20',expectedDate:'2026-12-20',party:'Client A',reference:'INV-100',amount:100,taxAmount:0,currency:'INR'};
 await assert.rejects(postTransactionPostgres(makeDb(null),{companyId:'company-1',actorUserId:'user-1',transaction:tx}),
  error=>error instanceof LedgerPostingError&&error.status===400&&/exact original invoice/.test(error.message));
 const mismatch={id:'doc-mismatch',review_status:'approved',posted_journal_id:null,extraction_status:'ready_for_review',
  extraction_json:JSON.stringify({document_type:'sales_invoice',party_name:'Client A',document_number:'INV-100',document_date:'2026-12-10',currency:'INR',total_amount:125,tax_amount:0,confidence:'high',needs_review:[]})};
 await assert.rejects(postTransactionPostgres(makeDb(mismatch),{companyId:'company-1',actorUserId:'user-1',documentId:'doc-mismatch',transaction:tx}),
  error=>error instanceof LedgerPostingError&&error.status===409&&/document: 125/.test(error.message));
});
test('PostgreSQL ledger posting refuses a rejected source document before creating a journal',async()=>{
  const calls=[];
  const db={
    async query(sql){if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};if(sql.includes('FROM ledger_references'))return {rows:[]};if(sql.includes('FROM journal_entries'))return {rows:[]};return {rows:[]};},
    async transaction(work){return work({async query(sql){calls.push(sql);if(sql.includes('FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE'))return {rows:[{id:'doc-rejected',review_status:'rejected',posted_journal_id:null}],rowCount:1};return {rows:[],rowCount:1};}});}
  };
  await assert.rejects(postTransactionPostgres(db,{companyId:'company-1',actorUserId:'user-1',documentId:'doc-rejected',transaction:{
    id:'invoice-rejected',type:'sales',status:'pending',date:'2026-12-10',dueDate:'2026-12-20',expectedDate:'2026-12-20',
    party:'Client A',reference:'INV-REJECTED',amount:100,currency:'INR'
  }}),error=>error instanceof LedgerPostingError&&error.status===403&&/explicitly approved/.test(error.message));
  assert.ok(!calls.some(sql=>sql.includes('INSERT INTO journal_entries')));
});


test('PostgreSQL ledger posting refuses journals dated inside closing or closed periods',async()=>{
 const writes=[];
 const db={
  async query(sql){
   if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
   if(sql.includes('FROM ledger_references'))return {rows:[]};
   if(sql.includes('FROM journal_entries'))return {rows:[]};
   throw new Error('Unexpected pool query: '+sql);
  },
  async transaction(work){return work({async query(sql){
   writes.push(sql);
   if(sql.includes('FROM accounting_periods'))return {rows:[{id:'fy-2026',status:'closed'}],rowCount:1};
   return {rows:[],rowCount:1};
  }});}
 };
 await assert.rejects(postTransactionPostgres(db,{companyId:'company-1',actorUserId:'user-1',transaction:{
  id:'invoice-closed-period',type:'sales',status:'pending',date:'2026-12-10',dueDate:'2026-12-20',
  expectedDate:'2026-12-20',party:'Client A',reference:'INV-CLOSED',amount:100,currency:'INR'
 }}),error=>error instanceof LedgerPostingError&&error.status===409&&/closing or closed/.test(error.message));
 assert.ok(!writes.some(sql=>sql.includes('INSERT INTO journal_entries')));
});

test('Scheduled loan installment repayment updates the schedule and loan balance in the journal transaction',async()=>{
 const calls=[];
 const db={
  async query(sql){
   if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
   if(sql.includes('FROM journal_entries'))return {rows:[]};
   if(sql.includes('FROM ledger_references'))return {rows:[]};
   if(sql.includes('SELECT COALESCE(SUM(debit_minor-credit_minor)'))return {rows:[{balance_minor:'100000'}]};
   if(sql.includes('FROM ledger_movements'))return {rows:[{principal_minor:'10000'}]};
   return {rows:[],rowCount:0};
  },
  async transaction(work){return work({async query(sql,values=[]){
   calls.push({sql,values});
   if(sql.includes('FROM accounting_periods'))return {rows:[],rowCount:0};
   if(sql.includes('SELECT COALESCE(SUM(debit_minor-credit_minor)'))return {rows:[{balance_minor:'100000'}],rowCount:1};
   if(sql.includes('FROM finance_loans WHERE id=$1'))return {rows:[{id:'loan-1',lender_name:'Lender A',reference:'LOAN-1',currency:'INR',outstanding_principal_minor:'100000',status:'active'}],rowCount:1};
   if(sql.includes('FROM finance_loan_installments WHERE company_id=$1'))return {rows:[{id:'installment-1',principal_due_minor:'10000',interest_due_minor:'1000',principal_paid_minor:'0',interest_paid_minor:'0',status:'scheduled'}],rowCount:1};
   if(sql.includes('FROM ledger_movements'))return {rows:[{principal_minor:'10000'}],rowCount:1};
   if(sql.includes('UPDATE finance_loan_installments'))return {rows:[],rowCount:1};
   if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-1'}],rowCount:1};
   return {rows:[],rowCount:1};
  }});}
 };
 const result=await postTransactionPostgres(db,{companyId:'company-1',actorUserId:'user-1',transaction:{
  id:'loan-installment-loan-1-1',type:'loan-out',status:'completed',date:'2026-12-20',
  party:'Lender A',reference:'LOAN-1',amount:110,interestAmount:10,currency:'INR',
  loanInstallment:{loanId:'loan-1',installmentNumber:1}
 }});
 assert.equal(result.posted,true);
 assert.ok(calls.some(call=>call.sql.includes('UPDATE finance_loan_installments')));
 assert.ok(calls.some(call=>call.sql.includes('UPDATE finance_loans SET outstanding_principal_minor')));
 assert.ok(calls.some(call=>call.values.includes('loan_installment_settled')));
});

test('cash balance is rechecked after the company posting lock to prevent concurrent overspend',async()=>{
 const writes=[];
 const db={
  async query(sql){
   if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}],rowCount:1};
   if(sql.includes('FROM journal_entries'))return {rows:[],rowCount:0};
   if(sql.includes('FROM ledger_references'))return {rows:[],rowCount:0};
   if(sql.includes('SELECT COALESCE(SUM(debit_minor-credit_minor)'))return {rows:[{balance_minor:'10000'}],rowCount:1};
   return {rows:[],rowCount:0};
  },
  async transaction(work){return work({async query(sql,values=[]){
   writes.push(sql);
   if(sql.includes('SELECT id FROM companies'))return {rows:[{id:'company-1'}],rowCount:1};
   if(sql.includes('SELECT COALESCE(SUM(debit_minor-credit_minor)'))return {rows:[{balance_minor:'0'}],rowCount:1};
   return {rows:[],rowCount:1};
  }});}
 };
 await assert.rejects(postTransactionPostgres(db,{companyId:'company-1',actorUserId:'user-1',transaction:{
  id:'concurrent-payment-1',type:'transfer',status:'completed',date:'2026-12-20',
  party:'Internal transfer',reference:'BANK-MOVE-1',amount:50,currency:'INR',fromAccountCode:'1010',toAccountCode:'1000'
 }}),error=>error instanceof LedgerPostingError&&error.status===409&&/no longer has sufficient/.test(error.message));
 assert.ok(writes.some(sql=>sql.includes('FOR UPDATE')),'company row must be locked before the balance is rechecked');
 assert.ok(!writes.some(sql=>sql.includes('INSERT INTO journal_entries')),'insufficient current balance must not post a journal');
});


test('PostgreSQL foreign-currency customer receipt posts realized FX gain and carrying-value settlement evidence',async()=>{
  const writes=[];
  const db={
    async query(sql){
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('FROM ledger_references r JOIN journal_lines'))return {rows:[{
        journal_entry_id:'invoice-usd-1',transaction_currency:'USD',foreign_amount_minor:'100000',original_minor:'8000000'
      }]};
      if(sql.includes('FROM ledger_settlements'))return {rows:[{
        base_settled_minor:'0',foreign_settled_minor:'0',carrying_settled_minor:'0',legacy_settlement_count:'0'
      }]};
      if(sql.includes('FROM ledger_references'))return {rows:[]};
      if(sql.includes('FROM journal_entries'))return {rows:[]};
      return {rows:[],rowCount:0};
    },
    async transaction(work){return work({async query(sql,values=[]){
      writes.push({sql,values});
      if(sql.includes('FROM accounting_periods'))return {rows:[],rowCount:0};
      if(sql.includes('INSERT INTO journal_entries'))return {rows:[{id:'receipt-usd-1'}],rowCount:1};
      if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-1'}],rowCount:1};
      return {rows:[],rowCount:1};
    }});}
  };
  const result=await postTransactionPostgres(db,{
    companyId:'company-1',actorUserId:'user-1',
    transaction:{
      id:'receipt-usd-1',type:'received',status:'completed',date:'2026-12-20',
      party:'Client USD',reference:'INV-USD-1',amount:500,currency:'USD',cashAccountCode:'1010',
      fxRate:{rate:90,base:'USD',quote:'INR',source:'ECB reference rates',rateDate:'2026-12-20',fetchedAt:'2026-12-20T12:00:00.000Z'}
    }
  });
  assert.equal(result.posted,true);
  assert.equal(result.totalDebitMinor,4500000);
  assert.equal(result.totalCreditMinor,4500000);
  const lines=writes.filter(call=>call.sql.includes('INSERT INTO journal_lines'));
  assert.equal(lines.length,3);
  assert.ok(lines.some(call=>call.values[3]==='1100'&&call.values[5]===4000000),'receivable is relieved at historical carrying value');
  assert.ok(lines.some(call=>call.values[3]==='4300'&&call.values[5]===500000),'realized FX gain is credited');
  const settlement=writes.find(call=>call.sql.includes('INSERT INTO ledger_settlements'));
  assert.ok(settlement);
  assert.equal(settlement.values[3],4500000);
  assert.equal(settlement.values[5],'USD');
  assert.equal(settlement.values[6],50000);
  assert.equal(settlement.values[7],4000000);
  assert.equal(settlement.values[8],90);
  assert.equal(settlement.values[11],500000);
  assert.equal(settlement.values[12],'gain');
});
