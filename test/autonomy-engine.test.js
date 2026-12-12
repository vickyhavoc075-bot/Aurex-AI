import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {ensureAutonomySchema,saveBudgetTarget,listBudgetTargets,runAutonomyCheck,listAutonomyInsights} from '../autonomy-engine.js';

function fixture(){
 const db=new Database(':memory:');
 db.exec(`
  CREATE TABLE companies(id TEXT PRIMARY KEY,name TEXT,base_currency TEXT);
  CREATE TABLE ledger_accounts(company_id TEXT,code TEXT,name TEXT,account_type TEXT,normal_balance TEXT,is_active INTEGER,PRIMARY KEY(company_id,code));
  CREATE TABLE journal_entries(id TEXT PRIMARY KEY,company_id TEXT,entry_date TEXT);
  CREATE TABLE journal_lines(id INTEGER PRIMARY KEY,journal_entry_id TEXT,company_id TEXT,account_code TEXT,debit_minor INTEGER,credit_minor INTEGER);
  CREATE TABLE bank_reconciliations(id TEXT PRIMARY KEY,company_id TEXT,account_code TEXT,difference_minor INTEGER,status TEXT);
  INSERT INTO companies VALUES('demo-company','Demo','INR');
  INSERT INTO ledger_accounts VALUES('demo-company','1000','Cash and bank control','asset','debit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','4000','Sales revenue','income','credit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','5100','Operating expenses','expense','debit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','1100','Accounts receivable','asset','debit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','2000','Accounts payable','liability','credit',1);
 `);
 ensureAutonomySchema(db);return db;
}
test('company-defined budget targets validate and save in minor currency units',()=>{
 const db=fixture();
 const row=saveBudgetTarget(db,{metric:'cash_minimum',label:'Minimum cash reserve',targetAmount:25000,periodStart:'2026-01-01',periodEnd:'2026-12-31'});
 assert.equal(row.target_minor,2500000);assert.equal(listBudgetTargets(db).length,1);
 assert.throws(()=>saveBudgetTarget(db,{metric:'cash_minimum',label:'Bad',targetAmount:-1,periodStart:'2026-01-01',periodEnd:'2026-12-31'}));
 db.close();
});
test('monitor creates a cash alert and resolves it when the ledger balance recovers',()=>{
 const db=fixture();saveBudgetTarget(db,{metric:'cash_minimum',label:'Minimum cash reserve',targetAmount:25000,periodStart:'2026-01-01',periodEnd:'2026-12-31'});
 runAutonomyCheck(db,{asOf:new Date('2026-06-01T00:00:00Z')});
 assert.equal(listAutonomyInsights(db).filter(x=>x.status==='open').length,1);
 db.prepare("INSERT INTO journal_entries VALUES('opening','demo-company','2026-01-01')").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('opening','demo-company','1000',3000000,0)").run();
 runAutonomyCheck(db,{asOf:new Date('2026-06-02T00:00:00Z')});
 assert.equal(listAutonomyInsights(db)[0].status,'resolved');db.close();
});
test('unresolved bank reconciliation differences are surfaced once in Insights',()=>{
 const db=fixture();db.prepare("INSERT INTO bank_reconciliations VALUES('rec-1','demo-company','1010',12500,'in_progress')").run();
 runAutonomyCheck(db,{asOf:new Date('2026-06-01T00:00:00Z')});runAutonomyCheck(db,{asOf:new Date('2026-06-01T00:00:01Z')});
 assert.equal(listAutonomyInsights(db).length,1);assert.match(listAutonomyInsights(db)[0].title,/Bank reconciliation/);db.close();
});
