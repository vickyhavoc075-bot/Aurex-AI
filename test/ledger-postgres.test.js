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
        if(sql.includes('SELECT journal_entry_id FROM ledger_references'))return {rows:[]};
        if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-1'}],rowCount:1};
        return {rows:[],rowCount:1};
      }});
    }
  };
  const result=await postTransactionPostgres(db,{
    companyId:'company-1',actorUserId:'user-1',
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
