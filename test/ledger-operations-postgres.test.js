import test from 'node:test';
import assert from 'node:assert/strict';
import {
  postOpeningBalancesPostgres,
  reconcileBankPostgres,
  applyAdvancePostgres,
  postBankStatementLinePostgres
} from '../ledger-operations-postgres.js';

test('PostgreSQL opening balances are posted once and atomically', async () => {
  const tx=[];
  const db={
    async query(sql,values=[]) {
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('FROM ledger_accounts'))return {rows:[{code:values[1],account_type:values[1]==='1000'?'asset':'equity'}]};
      throw new Error('Unexpected query: '+sql);
    },
    async transaction(work) {
      return work({async query(sql,values=[]) {
        tx.push({sql,values});
        if(sql.includes('SELECT 1 FROM journal_entries'))return {rows:[]};
        return {rows:[],rowCount:1};
      }});
    }
  };
  const result=await postOpeningBalancesPostgres(db,{
    companyId:'co-1',actorUserId:'user-1',date:'2026-12-01',
    input:[{accountCode:'1000',debit:100},{accountCode:'3000',credit:100}]
  });
  assert.equal(result.posted,true);
  assert.equal(result.totalDebitMinor,10000);
  assert.equal(result.totalCreditMinor,10000);
  assert.equal(tx.filter(call=>call.sql.includes('INSERT INTO journal_lines')).length,2);
  assert.ok(tx.some(call=>call.sql.includes('INSERT INTO ledger_audit_events')&&call.values[2]==='opening_balances_posted'));
});

test('PostgreSQL bank reconciliation persists only an exactly balanced statement', async () => {
  const tx=[],queries=[];
  const db={
    async query(sql,values=[]) {
      queries.push(sql);
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('FROM journal_entries e JOIN journal_lines'))return {rows:[{
        id:'j1',entry_date:'2026-12-02',currency:'INR',net_minor:'1000'
      }]};
      if(sql.includes('SELECT 1 FROM bank_reconciliation_lines'))return {rows:[]};
      if(sql.includes('AS balance_minor'))return {rows:[{balance_minor:'1000'}]};
      if(sql.includes('AS net_minor'))return {rows:[{net_minor:'1000'}]};
      throw new Error('Unexpected query: '+sql);
    },
    async transaction(work) {
      return work({async query(sql,values=[]) {
        queries.push(sql);tx.push({sql,values});
        if(sql.includes('SELECT 1 FROM bank_reconciliation_lines'))return {rows:[]};
        if(sql.includes('AS balance_minor'))return {rows:[{balance_minor:'1000'}]};
        if(sql.includes('AS net_minor'))return {rows:[{net_minor:'1000'}]};
        return {rows:[],rowCount:1};
      }});
    }
  };
  const result=await reconcileBankPostgres(db,{
    companyId:'co-1',actorUserId:'user-1',accountCode:'1010',
    statementStart:'2026-12-01',statementEnd:'2026-12-31',
    statementClosingBalance:10,matchedEntries:[{journalEntryId:'j1',statementAmount:10}]
  });
  assert.equal(result.reconciled,true);
  assert.equal(result.differenceMinor,0);
  assert.equal(result.matchedCount,1);
  assert.ok(tx.some(call=>call.sql.includes('INSERT INTO bank_reconciliations')));
  assert.ok(tx.some(call=>call.sql.includes('INSERT INTO bank_reconciliation_lines')));
  assert.ok(!tx.some(call=>/INSERT INTO journal_(entries|lines)/.test(call.sql)),'reconciliation must not post a second cash movement');
  const periodQueries=queries.filter(sql=>sql.includes('e.entry_date BETWEEN $3 AND $4'));
  assert.ok(periodQueries.length>=2&&periodQueries.every(sql=>sql.includes("e.source_type<>'opening_balance'")));
  assert.ok(queries.filter(sql=>sql.includes('e.id=$2')).every(sql=>sql.includes("e.source_type<>'opening_balance'")));
});

test('PostgreSQL supplier advance application rechecks both balances under lock', async () => {
  const tx=[];
  const balanceQuery=(sql)=>{
    if(sql.includes("SUM(debit_minor)"))return {amount:'10000'};
    if(sql.includes("SUM(credit_minor)"))return {amount:'15000'};
    if(sql.includes('ledger_supplier_advance_applications')&&sql.includes('advance_journal_entry_id'))return {amount:'0'};
    if(sql.includes('ledger_supplier_advance_applications')&&sql.includes('bill_journal_entry_id'))return {amount:'0'};
    if(sql.includes('ledger_settlements'))return {amount:'0'};
    return null;
  };
  const db={
    async query(sql,values=[]) {
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('source_type=$2'))return {rows:[{journal_entry_id:sql.includes('supplier_advance')?'advance-j':'bill-j'}]};
      const b=balanceQuery(sql);if(b)return {rows:[b]};
      throw new Error('Unexpected query: '+sql);
    },
    async transaction(work) {
      return work({async query(sql,values=[]) {
        tx.push({sql,values});
        if(sql.includes('source_type=$2'))return {rows:[{journal_entry_id:sql.includes('supplier_advance')?'advance-j':'bill-j'}]};
        const b=balanceQuery(sql);if(b)return {rows:[b]};
        return {rows:[],rowCount:1};
      }});
    }
  };
  const result=await applyAdvancePostgres(db,{
    companyId:'co-1',actorUserId:'user-1',kind:'supplier',party:'Supplier A',
    advanceReference:'ADV-1',invoiceReference:'BILL-1',date:'2026-12-10',amount:50
  });
  assert.equal(result.applied,true);
  assert.equal(result.amountMinor,5000);
  assert.equal(result.remainingAdvanceMinor,5000);
  assert.equal(result.remainingBillMinor,10000);
  assert.ok(tx.some(call=>call.sql.includes('FOR UPDATE')));
  assert.ok(tx.some(call=>call.sql.includes('INSERT INTO ledger_supplier_advance_applications')));
});


test('PostgreSQL bank reconciliation accepts a zero closing balance and signed overdraft balances',async()=>{
  const tx=[];
  const db={
    async query(sql){
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('FROM journal_entries e JOIN journal_lines'))return {rows:[{id:'j-overdraft',entry_date:'2026-12-02',currency:'INR',net_minor:'-1000'}]};
      if(sql.includes('SELECT 1 FROM bank_reconciliation_lines'))return {rows:[]};
      if(sql.includes('AS balance_minor'))return {rows:[{balance_minor:'-1000'}]};
      if(sql.includes('AS net_minor'))return {rows:[{net_minor:'-1000'}]};
      throw new Error('Unexpected query: '+sql);
    },
    async transaction(work){
      return work({async query(sql,values=[]){
        tx.push({sql,values});
        if(sql.includes('SELECT 1 FROM bank_reconciliation_lines'))return {rows:[]};
        if(sql.includes('AS balance_minor'))return {rows:[{balance_minor:'-1000'}]};
        if(sql.includes('AS net_minor'))return {rows:[{net_minor:'-1000'}]};
        return {rows:[],rowCount:1};
      }});
    }
  };
  const result=await reconcileBankPostgres(db,{
    companyId:'co-1',actorUserId:'user-1',accountCode:'1010',
    statementStart:'2026-12-01',statementEnd:'2026-12-31',
    statementClosingBalance:-10,matchedEntries:[{journalEntryId:'j-overdraft',statementAmount:-10}]
  });
  assert.equal(result.reconciled,true);
  assert.equal(result.statementClosingMinor,-1000);
  assert.equal(result.differenceMinor,0);
  assert.ok(tx.some(call=>call.sql.includes('INSERT INTO bank_reconciliations')&&call.values[5]===-1000));
});

test('PostgreSQL bank reconciliation accepts a zero statement closing balance',async()=>{
  const db={
    async query(sql){
      if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};
      if(sql.includes('AS balance_minor'))return {rows:[{balance_minor:'0'}]};
      if(sql.includes('AS net_minor'))return {rows:[{net_minor:'0'}]};
      throw new Error('Unexpected query: '+sql);
    },
    async transaction(work){return work({async query(sql){if(sql.includes('AS balance_minor'))return {rows:[{balance_minor:'0'}]};if(sql.includes('AS net_minor'))return {rows:[{net_minor:'0'}]};return {rows:[],rowCount:1};}});}
  };
  const result=await reconcileBankPostgres(db,{companyId:'co-1',actorUserId:'user-1',accountCode:'1020',statementStart:'2026-12-01',statementEnd:'2026-12-31',statementClosingBalance:0,matchedEntries:[]});
  assert.equal(result.reconciled,true);
  assert.equal(result.statementClosingMinor,0);
  assert.equal(result.differenceMinor,0);
});

test('unmatched bank statement line posts one balanced cash journal only after explicit account classification',async()=>{
  const calls=[];
  const db={async transaction(work){return work({async query(sql,values=[]){
    calls.push({sql,values});
    if(sql.includes('FROM bank_statement_import_lines l JOIN bank_statement_imports'))return {rows:[{id:'line-1',amount_minor:'12500',direction:'debit',line_date:'2026-12-12',description:'Office rent',reference:'UTR-1',currency:'INR',import_status:'needs_review',status:'pending_review'}],rowCount:1};
    if(sql.includes('FROM ledger_accounts')&&values[1]==='5100')return {rows:[{code:'5100',name:'Operating expenses',account_type:'expense'}],rowCount:1};
    if(sql.includes('FROM ledger_accounts')&&values[1]==='1010')return {rows:[{code:'1010'}],rowCount:1};
    if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}],rowCount:1};
    if(sql.includes('UPDATE bank_statement_import_lines'))return {rows:[],rowCount:1};
    if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-1'}],rowCount:1};
    return {rows:[],rowCount:1};
  }});}};
  const result=await postBankStatementLinePostgres(db,{companyId:'tenant-1',actorUserId:'admin-1',lineId:'line-1',cashAccountCode:'1010',counterAccountCode:'5100',memo:'Office rent'});
  assert.equal(result.posted,true);
  assert.equal(result.amountMinor,'12500');
  assert.equal(result.cashAccountCode,'1010');
  const header=calls.find(x=>x.sql.includes('INSERT INTO journal_entries'));
  assert.ok(header);
  assert.equal(header.values[4],'line-1');
  const lines=calls.filter(x=>x.sql.includes('INSERT INTO journal_lines'));
  assert.equal(lines.length,2);
  assert.equal(lines[0].values[2],'5100');
  assert.equal(lines[0].values[3],'12500');
  assert.equal(lines[1].values[2],'1010');
  assert.equal(lines[1].values[4],'12500');
  assert.ok(calls.some(x=>x.values?.includes('bank_statement_line_posted')));
  assert.ok(calls.some(x=>x.sql.includes('UPDATE bank_statement_import_lines')));
  assert.equal(calls.some(x=>x.sql.includes('INSERT INTO business_event_outbox')),false,'bank reconciliation remains a Finance-only workflow in the initial three-department release');
});

test('bank statement posting rejects a line belonging to another tenant or already processed',async()=>{
  const db={async transaction(work){return work({async query(sql){
    if(sql.includes('FROM bank_statement_import_lines l JOIN bank_statement_imports'))return {rows:[],rowCount:0};
    return {rows:[],rowCount:0};
  }});}};
  await assert.rejects(postBankStatementLinePostgres(db,{companyId:'tenant-a',actorUserId:'admin-a',lineId:'tenant-b-line',cashAccountCode:'1010',counterAccountCode:'5100'}),/not found in this company/);
});


test('PostgreSQL bank reconciliation rejects a missing closing balance but accepts a real zero',async()=>{
 const db={async query(sql){if(sql.includes('SELECT base_currency'))return {rows:[{base_currency:'INR'}]};throw new Error('Unexpected query: '+sql);}};
 await assert.rejects(()=>reconcileBankPostgres(db,{
  companyId:'co-1',actorUserId:'user-1',accountCode:'1010',
  statementStart:'2026-12-01',statementEnd:'2026-12-31',
  statementClosingBalance:null,matchedEntries:[]
 }),/verified bank statement closing balance/i);
});
