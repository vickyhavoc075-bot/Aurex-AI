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
  INSERT INTO ledger_accounts VALUES('demo-company','4050','Sales returns','contra_income','debit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','5000','Cost of goods sold','expense','debit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','1200','Inventory','asset','debit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','2300','Loans payable','liability','credit',1);
  INSERT INTO ledger_accounts VALUES('demo-company','2100','Tax payable','liability','credit',1);
 `);
 ensureAutonomySchema(db);return db;
}
test('company-defined budget targets validate and save in minor currency units',()=>{
 const db=fixture();
 const row=saveBudgetTarget(db,{metric:'cash_minimum',label:'Minimum cash reserve',targetAmount:25000,periodStart:'2026-01-01',periodEnd:'2026-12-31'});
 assert.equal(row.target_minor,2500000);assert.equal(listBudgetTargets(db).length,1);
 assert.throws(()=>saveBudgetTarget(db,{metric:'cash_minimum',label:'Bad',targetAmount:-1,periodStart:'2026-01-01',periodEnd:'2026-12-31'}));
 assert.throws(()=>saveBudgetTarget(db,{metric:'cash_minimum',label:'Bad date',targetAmount:100,periodStart:'2026-02-30',periodEnd:'2026-12-31'}));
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

test('Finance supports company-defined gross profit, inventory, debt and tax targets',()=>{
 const db=fixture();
 const metrics=['gross_profit_target','inventory_limit','debt_limit','tax_liability_limit'];
 metrics.forEach(metric=>saveBudgetTarget(db,{metric,label:metric,targetAmount:1000,periodStart:'2026-01-01',periodEnd:'2026-12-31'}));
 assert.equal(listBudgetTargets(db).length,4);
 db.close();
});
test('gross profit target uses revenue less returns and cost of goods sold',()=>{
 const db=fixture();
 saveBudgetTarget(db,{metric:'gross_profit_target',label:'Gross profit floor',targetAmount:600,periodStart:'2026-01-01',periodEnd:'2026-12-31'});
 db.prepare("INSERT INTO journal_entries VALUES('sales','demo-company','2026-02-01')").run();
 db.prepare("INSERT INTO journal_entries VALUES('returns','demo-company','2026-02-02')").run();
 db.prepare("INSERT INTO journal_entries VALUES('cogs','demo-company','2026-02-03')").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('sales','demo-company','4000',0,100000)").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('returns','demo-company','4050',5000,0)").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('cogs','demo-company','5000',40000,0)").run();
 runAutonomyCheck(db,{asOf:new Date('2026-06-01T00:00:00Z')});
 const insight=listAutonomyInsights(db).find(x=>x.title==='Gross profit floor needs attention');
 assert.ok(insight);assert.match(insight.detail,/550.00/);db.close();
});


test('receivables and payables limits measure outstanding balances at the period end',()=>{
 const db=fixture();
 saveBudgetTarget(db,{metric:'receivables_limit',label:'Receivables cap',targetAmount:500,periodStart:'2026-03-01',periodEnd:'2026-03-31'});
 saveBudgetTarget(db,{metric:'payables_limit',label:'Payables cap',targetAmount:500,periodStart:'2026-03-01',periodEnd:'2026-03-31'});
 db.prepare("INSERT INTO journal_entries VALUES('old-invoice','demo-company','2026-02-10')").run();
 db.prepare("INSERT INTO journal_entries VALUES('march-receipt','demo-company','2026-03-10')").run();
 db.prepare("INSERT INTO journal_entries VALUES('old-bill','demo-company','2026-02-12')").run();
 db.prepare("INSERT INTO journal_entries VALUES('march-payment','demo-company','2026-03-12')").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('old-invoice','demo-company','1100',100000,0)").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('march-receipt','demo-company','1100',0,25000)").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('old-bill','demo-company','2000',0,90000)").run();
 db.prepare("INSERT INTO journal_lines(journal_entry_id,company_id,account_code,debit_minor,credit_minor) VALUES('march-payment','demo-company','2000',30000,0)").run();
 runAutonomyCheck(db,{asOf:new Date('2026-03-31T23:59:59Z')});
 const insights=listAutonomyInsights(db).filter(x=>x.status==='open');
 assert.match(insights.find(x=>x.title==='Receivables cap needs attention')?.detail||'',/750\.00/);
 assert.match(insights.find(x=>x.title==='Payables cap needs attention')?.detail||'',/600\.00/);
 db.close();
});


test('company targets use the accounting currency minor-unit precision',()=>{
 const db=fixture();
 db.prepare("INSERT INTO companies VALUES('jpy-company','JPY Co','JPY')").run();
 const target=saveBudgetTarget(db,{metric:'cash_minimum',label:'JPY reserve',targetAmount:25000,periodStart:'2026-01-01',periodEnd:'2026-12-31'},'jpy-company');
 assert.equal(target.target_minor,25000);
 db.prepare("INSERT INTO companies VALUES('kwd-company','KWD Co','KWD')").run();
 const kwd=saveBudgetTarget(db,{metric:'cash_minimum',label:'KWD reserve',targetAmount:12.345,periodStart:'2026-01-01',periodEnd:'2026-12-31'},'kwd-company');
 assert.equal(kwd.target_minor,12345);db.close();
});
