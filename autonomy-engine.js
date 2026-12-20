import crypto from 'node:crypto';
import { toMinorUnits } from './ledger-engine.js';

function isValidIsoDate(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(value+'T00:00:00Z');
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}

const METRICS = new Set(['revenue_target','expense_limit','cash_minimum','receivables_limit','payables_limit','gross_profit_target','inventory_limit','debt_limit','tax_liability_limit']);

export function ensureAutonomySchema(db) {
  if (isPostgres(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_budgets (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL,
      metric TEXT NOT NULL CHECK(metric IN ('revenue_target','expense_limit','cash_minimum','receivables_limit','payables_limit')),
      label TEXT NOT NULL, target_minor INTEGER NOT NULL CHECK(target_minor>0),
      period_start TEXT NOT NULL, period_end TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(company_id,metric,period_start,period_end), FOREIGN KEY(company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS autonomy_insights (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE,
      severity TEXT NOT NULL CHECK(severity IN ('critical','warning','info')), category TEXT NOT NULL,
      title TEXT NOT NULL, detail TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, resolved_at TEXT,
      FOREIGN KEY(company_id) REFERENCES companies(id)
    );
    CREATE INDEX IF NOT EXISTS idx_autonomy_insights_company_status ON autonomy_insights(company_id,status,last_seen);
    CREATE TABLE IF NOT EXISTS autonomy_runtime (
      company_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'starting', last_check_at TEXT,
      last_error TEXT, checks_completed INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS company_documents (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, client_name TEXT NOT NULL, category TEXT NOT NULL,
      file_name TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL, file_data BLOB NOT NULL, extraction_status TEXT NOT NULL DEFAULT 'queued',
      extraction_json TEXT, extraction_error TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(company_id,client_name,sha256), FOREIGN KEY(company_id) REFERENCES companies(id)
    );
    CREATE INDEX IF NOT EXISTS idx_company_documents_queue ON company_documents(extraction_status,created_at);
    CREATE INDEX IF NOT EXISTS idx_company_documents_client ON company_documents(company_id,client_name,created_at);
    CREATE TABLE IF NOT EXISTS bank_statement_imports(
      id TEXT PRIMARY KEY,company_id TEXT NOT NULL,document_id TEXT NOT NULL UNIQUE,
      statement_start TEXT,statement_end TEXT,opening_balance REAL,closing_balance REAL,currency TEXT,
      bank_name TEXT,account_last4 TEXT,status TEXT NOT NULL DEFAULT 'needs_review',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(company_id) REFERENCES companies(id),FOREIGN KEY(document_id) REFERENCES company_documents(id)
    );
    CREATE TABLE IF NOT EXISTS bank_statement_import_lines(
      id TEXT PRIMARY KEY,import_id TEXT NOT NULL,company_id TEXT NOT NULL,line_date TEXT,
      description TEXT NOT NULL,amount_minor INTEGER NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('credit','debit')),balance_minor INTEGER,reference TEXT,
      status TEXT NOT NULL DEFAULT 'pending_review',matched_journal_id TEXT,review_note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(import_id) REFERENCES bank_statement_imports(id) ON DELETE RESTRICT,
      FOREIGN KEY(company_id) REFERENCES companies(id)
    );
    CREATE INDEX IF NOT EXISTS idx_bank_statement_lines_review ON bank_statement_import_lines(company_id,status,line_date);
  `);
  const budgetSql=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='company_budgets'").get()?.sql||'';
  if(!budgetSql.includes('gross_profit_target'))db.exec(`
    CREATE TABLE company_budgets_new(
      id TEXT PRIMARY KEY,company_id TEXT NOT NULL,
      metric TEXT NOT NULL CHECK(metric IN ('revenue_target','expense_limit','cash_minimum','receivables_limit','payables_limit','gross_profit_target','inventory_limit','debt_limit','tax_liability_limit')),
      label TEXT NOT NULL,target_minor INTEGER NOT NULL CHECK(target_minor>0),
      period_start TEXT NOT NULL,period_end TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(company_id,metric,period_start,period_end),FOREIGN KEY(company_id) REFERENCES companies(id)
    );
    INSERT INTO company_budgets_new SELECT * FROM company_budgets;
    DROP TABLE company_budgets;
    ALTER TABLE company_budgets_new RENAME TO company_budgets;
  `);
}

export function saveBudgetTarget(db,input,companyId='demo-company') {
  if (isPostgres(db)) return saveBudgetTargetPostgres(db,input,companyId);
  const metric=String(input?.metric||''),label=String(input?.label||'').trim().slice(0,100);
  const periodStart=String(input?.periodStart||''),periodEnd=String(input?.periodEnd||''),amount=Number(input?.targetAmount);
  if(!METRICS.has(metric)) throw new Error('Choose a supported budget metric.');
  if(!label) throw new Error('A target name is required.');
  if(!isValidIsoDate(periodStart)||!isValidIsoDate(periodEnd)||periodEnd<periodStart) throw new Error('Enter a valid budget period.');
  if(!Number.isFinite(amount)||amount<=0||amount>1e12) throw new Error('Target amount must be a positive number.');
  const currency=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId)?.base_currency||'INR';
  const targetMinor=toMinorUnits(amount,currency);
  const id=crypto.randomUUID();
  db.prepare(`INSERT INTO company_budgets(id,company_id,metric,label,target_minor,period_start,period_end)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(company_id,metric,period_start,period_end) DO UPDATE SET
    label=excluded.label,target_minor=excluded.target_minor,updated_at=CURRENT_TIMESTAMP`)
    .run(id,companyId,metric,label,targetMinor,periodStart,periodEnd);
  return db.prepare('SELECT * FROM company_budgets WHERE company_id=? AND metric=? AND period_start=? AND period_end=?')
    .get(companyId,metric,periodStart,periodEnd);
}
export function listBudgetTargets(db,companyId='demo-company') {
  if (isPostgres(db)) return listBudgetTargetsPostgres(db,companyId);
  return db.prepare('SELECT * FROM company_budgets WHERE company_id=? ORDER BY period_start,metric').all(companyId);
}
function actualFor(db,companyId,metric,start,end) {
  const map={
    revenue_target:["a.account_type='income'",'l.credit_minor-l.debit_minor','period'],
    expense_limit:["a.account_type='expense'",'l.debit_minor-l.credit_minor','period'],
    cash_minimum:["a.code IN (\'1000\',\'1010\',\'1020\')",'l.debit_minor-l.credit_minor','all'],
    receivables_limit:["a.code='1100'",'l.debit_minor-l.credit_minor','asOf'],
    payables_limit:["a.code='2000'",'l.credit_minor-l.debit_minor','asOf'],
    gross_profit_target:["a.code IN ('4000','4050','5000')",'l.credit_minor-l.debit_minor','period'],
    inventory_limit:["a.code='1200'",'l.debit_minor-l.credit_minor','all'],
    debt_limit:["a.code='2300'",'l.credit_minor-l.debit_minor','all'],
    tax_liability_limit:["a.code IN ('2100','2110','2120','2130','2140','2150')",'l.credit_minor-l.debit_minor','all']
  }[metric];
  const dateFilter=map[2]==='period'?' AND j.entry_date BETWEEN ? AND ?':map[2]==='asOf'?' AND j.entry_date<=?':'';
  const sql=`SELECT COALESCE(SUM(${map[1]}),0) AS total FROM journal_lines l
    JOIN journal_entries j ON j.id=l.journal_entry_id AND j.company_id=l.company_id
    JOIN ledger_accounts a ON a.company_id=l.company_id AND a.code=l.account_code
    WHERE l.company_id=? AND ${map[0]}${dateFilter}`;
  const statement=db.prepare(sql);
  const row=map[2]==='period'?statement.get(companyId,start,end):map[2]==='asOf'?statement.get(companyId,end):statement.get(companyId);
  return Number(row?.total||0);
}
function putInsight(db,companyId,item,now) {
  db.prepare(`INSERT INTO autonomy_insights(id,company_id,dedupe_key,severity,category,title,detail,status,first_seen,last_seen)
    VALUES(?,?,?,?,?,?,?,'open',?,?) ON CONFLICT(dedupe_key) DO UPDATE SET
    severity=excluded.severity,category=excluded.category,title=excluded.title,detail=excluded.detail,
    status='open',last_seen=excluded.last_seen,resolved_at=NULL`)
    .run(crypto.randomUUID(),companyId,item.key,item.severity,item.category,item.title,item.detail,now,now);
}
export function runAutonomyCheck(db,{asOf=new Date()}={}) {
  if (isPostgres(db)) return runAutonomyCheckPostgres(db,{asOf});
  const now=asOf.toISOString(),today=now.slice(0,10);
  for(const {id:companyId} of db.prepare('SELECT id FROM companies').all()) {
    try {
      const active=new Set();
      for(const b of listBudgetTargets(db,companyId)) {
        if(today<b.period_start||today>b.period_end) continue;
        const actual=actualFor(db,companyId,b.metric,b.period_start,b.period_end),target=Number(b.target_minor);
        let breached=false,severity='warning',detail='';
        if(b.metric==='revenue_target') {
          const start=Date.parse(b.period_start+'T00:00:00Z'),end=Date.parse(b.period_end+'T23:59:59Z'),at=Date.parse(today+'T12:00:00Z');
          const expected=target*Math.max(0,Math.min(1,(at-start)/Math.max(1,end-start)));
          breached=actual<expected*.8;
          detail='Revenue recorded: '+(actual/100).toFixed(2)+'. Time-adjusted expected: '+(expected/100).toFixed(2)+'. Annual target: '+(target/100).toFixed(2)+'.';
        } else if(['expense_limit','receivables_limit','payables_limit','inventory_limit','debt_limit','tax_liability_limit'].includes(b.metric)) {
          breached=actual>target; detail='Current amount: '+(actual/100).toFixed(2)+'. Company limit: '+(target/100).toFixed(2)+'.';
        } else {
          breached=actual<target; severity=actual<target*.75?'critical':'warning';
          detail='Current measured amount: '+(actual/100).toFixed(2)+'. Company target: '+(target/100).toFixed(2)+'.';
        }
        if(breached) {
          const key=companyId+':'+b.metric+':'+b.period_start+':'+b.period_end;active.add(key);
          putInsight(db,companyId,{key,severity,category:'Budget monitoring',title:b.label+' needs attention',detail},now);
        }
      }
      for(const rec of db.prepare("SELECT id,account_code,difference_minor FROM bank_reconciliations WHERE company_id=? AND status='in_progress' AND difference_minor<>0").all(companyId)) {
        const key=companyId+':bank-reconciliation:'+rec.id;active.add(key);
        putInsight(db,companyId,{key,severity:'warning',category:'Data verification',title:'Bank reconciliation has an unresolved difference',
          detail:'Account '+rec.account_code+' has an unreconciled difference of '+(Number(rec.difference_minor)/100).toFixed(2)+'. Check unmatched statement and ledger entries.'},now);
      }
      const documentIssues=db.prepare(`SELECT id,client_name,file_name,extraction_status,extraction_error FROM company_documents
        WHERE company_id=? AND extraction_status IN ('needs_review','failed','unsupported')`).all(companyId);
      for(const doc of documentIssues){
        const key=companyId+':document:'+doc.id;active.add(key);
        const title=doc.extraction_status==='needs_review'?'Document needs verification':doc.extraction_status==='unsupported'?'Document format is not supported':'Document reading failed';
        putInsight(db,companyId,{key,severity:doc.extraction_status==='failed'?'warning':'info',category:'Document intelligence',title,
          detail:doc.client_name+' · '+doc.file_name+(doc.extraction_error?' · '+doc.extraction_error:'')+'. Check the source document before using extracted information.'},now);
      }
      const stale=db.prepare(`SELECT id,client_name,file_name FROM company_documents
        WHERE company_id=? AND extraction_status IN ('queued','processing') AND updated_at < datetime('now','-10 minutes')`).all(companyId);
      for(const doc of stale){
        const key=companyId+':document-stalled:'+doc.id;active.add(key);
        putInsight(db,companyId,{key,severity:'warning',category:'Automation health',title:'Document processing is taking too long',
          detail:doc.client_name+' · '+doc.file_name+' has been waiting for more than 10 minutes. Check the background worker.'},now);
      }
      const open=db.prepare("SELECT dedupe_key FROM autonomy_insights WHERE company_id=? AND status='open'").all(companyId);
      const resolve=db.prepare("UPDATE autonomy_insights SET status='resolved',resolved_at=? WHERE company_id=? AND dedupe_key=? AND status='open'");
      for(const row of open) if(!active.has(row.dedupe_key)&&!row.dedupe_key.startsWith(companyId+':predictive:')) resolve.run(now,companyId,row.dedupe_key);
      db.prepare(`INSERT INTO autonomy_runtime(company_id,status,last_check_at,last_error,checks_completed)
        VALUES(?,'healthy',?,NULL,1) ON CONFLICT(company_id) DO UPDATE SET status='healthy',
        last_check_at=excluded.last_check_at,last_error=NULL,checks_completed=autonomy_runtime.checks_completed+1`).run(companyId,now);
    } catch(error) {
      db.prepare(`INSERT INTO autonomy_runtime(company_id,status,last_check_at,last_error,checks_completed)
        VALUES(?,'degraded',?,?,0) ON CONFLICT(company_id) DO UPDATE SET status='degraded',
        last_check_at=excluded.last_check_at,last_error=excluded.last_error`)
        .run(companyId,now,String(error?.message||error).slice(0,500));
    }
  }
  return db.prepare('SELECT * FROM autonomy_runtime ORDER BY company_id').all();
}
export function listAutonomyInsights(db,companyId='demo-company') {
  if (isPostgres(db)) return listAutonomyInsightsPostgres(db,companyId);
  return db.prepare(`SELECT * FROM autonomy_insights WHERE company_id=? ORDER BY
    CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,last_seen DESC LIMIT 100`).all(companyId);
}
export function startAutonomyMonitor(db,{intervalMs=1000,onError=()=>{}}={}) {
  let running=false,stopped=false,currentRun=null;
  const tick=()=>{if(stopped)return;if(running)return currentRun;running=true;try{const result=runAutonomyCheck(db);if(result&&typeof result.then==='function'){currentRun=result.catch(onError).finally(()=>{running=false;currentRun=null});return currentRun;}running=false;return result;}catch(error){running=false;onError(error)}};
  tick();const timer=setInterval(tick,Math.max(250,intervalMs));timer.unref?.();
  return {stop(){stopped=true;clearInterval(timer)},tick};
}


const isPostgres = db => typeof db?.query === 'function';
const pgDate = value => value instanceof Date ? value.toISOString().slice(0,10) : String(value || '').slice(0,10);
async function pgRows(db, sql, values=[]) { return (await db.query(sql, values)).rows; }
async function pgOne(db, sql, values=[]) { return (await db.query(sql, values)).rows[0] || null; }

const normalizePostgresBudget = row => row ? {...row,target_minor:Number(row.target_minor||0)} : row;

async function saveBudgetTargetPostgres(db,input,companyId) {
  const metric=String(input?.metric||''),label=String(input?.label||'').trim().slice(0,100);
  const periodStart=String(input?.periodStart||''),periodEnd=String(input?.periodEnd||''),amount=Number(input?.targetAmount);
  if(!METRICS.has(metric)) throw new Error('Choose a supported budget metric.');
  if(!label) throw new Error('A target name is required.');
  if(!isValidIsoDate(periodStart)||!isValidIsoDate(periodEnd)||periodEnd<periodStart) throw new Error('Enter a valid budget period.');
  if(!Number.isFinite(amount)||amount<=0||amount>1e12) throw new Error('Target amount must be a positive number.');
  const company=await pgOne(db,'SELECT base_currency FROM companies WHERE id=$1',[companyId]);
  if(!company) throw new Error('Company was not found.');
  const targetMinor=toMinorUnits(amount,company.base_currency||'INR');
  const id=crypto.randomUUID();
  await db.query(`INSERT INTO company_budgets(id,company_id,metric,label,target_minor,period_start,period_end)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(company_id,metric,period_start,period_end) DO UPDATE SET
    label=excluded.label,target_minor=excluded.target_minor,updated_at=now()`,
    [id,companyId,metric,label,targetMinor,periodStart,periodEnd]);
  return normalizePostgresBudget(await pgOne(db,'SELECT * FROM company_budgets WHERE company_id=$1 AND metric=$2 AND period_start=$3 AND period_end=$4',
    [companyId,metric,periodStart,periodEnd]));
}

async function listBudgetTargetsPostgres(db,companyId) {
  return (await pgRows(db,'SELECT * FROM company_budgets WHERE company_id=$1 ORDER BY period_start,metric',[companyId])).map(normalizePostgresBudget);
}

async function actualForPostgres(db,companyId,metric,start,end) {
  const map={
    revenue_target:["a.account_type='income'",'l.credit_minor-l.debit_minor','period'],
    expense_limit:["a.account_type='expense'",'l.debit_minor-l.credit_minor','period'],
    cash_minimum:["a.code IN (\'1000\',\'1010\',\'1020\')",'l.debit_minor-l.credit_minor','all'],
    receivables_limit:["a.code='1100'",'l.debit_minor-l.credit_minor','asOf'],
    payables_limit:["a.code='2000'",'l.credit_minor-l.debit_minor','asOf'],
    gross_profit_target:["a.code IN (\'4000\',\'4050\',\'5000\')",'l.credit_minor-l.debit_minor','period'],
    inventory_limit:["a.code='1200'",'l.debit_minor-l.credit_minor','all'],
    debt_limit:["a.code='2300'",'l.credit_minor-l.debit_minor','all'],
    tax_liability_limit:["a.code IN (\'2100\',\'2110\',\'2120\',\'2130\',\'2140\',\'2150\')",'l.credit_minor-l.debit_minor','all']
  }[metric];
  const dateFilter=map[2]==='period'?' AND j.entry_date BETWEEN $2 AND $3':map[2]==='asOf'?' AND j.entry_date<=$2':'';
  const values=map[2]==='period'?[companyId,start,end]:map[2]==='asOf'?[companyId,end]:[companyId];
  const row=await pgOne(db,`SELECT COALESCE(SUM(${map[1]}),0) AS total FROM journal_lines l
    JOIN journal_entries j ON j.id=l.journal_entry_id AND j.company_id=l.company_id
    JOIN ledger_accounts a ON a.company_id=l.company_id AND a.code=l.account_code
    WHERE l.company_id=$1 AND ${map[0]}${dateFilter}`,values);
  return Number(row?.total||0);
}

async function putInsightPostgres(db,companyId,item,now) {
  await db.query(`INSERT INTO autonomy_insights(id,company_id,dedupe_key,severity,category,title,detail,status,first_seen,last_seen)
    VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9) ON CONFLICT(dedupe_key) DO UPDATE SET
    severity=excluded.severity,category=excluded.category,title=excluded.title,detail=excluded.detail,
    status='open',last_seen=excluded.last_seen,resolved_at=NULL`,
    [crypto.randomUUID(),companyId,item.key,item.severity,item.category,item.title,item.detail,now,now]);
}

async function runAutonomyCheckPostgres(db,{asOf=new Date()}={}) {
  const now=asOf.toISOString(),today=now.slice(0,10);
  const companies=await pgRows(db,'SELECT id FROM companies');
  for(const {id:companyId} of companies) {
    try {
      const active=new Set();
      for(const b of await listBudgetTargetsPostgres(db,companyId)) {
        const periodStart=pgDate(b.period_start),periodEnd=pgDate(b.period_end);
        if(today<periodStart||today>periodEnd) continue;
        const actual=await actualForPostgres(db,companyId,b.metric,periodStart,periodEnd),target=Number(b.target_minor);
        let breached=false,severity='warning',detail='';
        if(b.metric==='revenue_target') {
          const start=Date.parse(periodStart+'T00:00:00Z'),end=Date.parse(periodEnd+'T23:59:59Z'),at=Date.parse(today+'T12:00:00Z');
          const expected=target*Math.max(0,Math.min(1,(at-start)/Math.max(1,end-start)));
          breached=actual<expected*.8;
          detail='Revenue recorded: '+(actual/100).toFixed(2)+'. Time-adjusted expected: '+(expected/100).toFixed(2)+'. Annual target: '+(target/100).toFixed(2)+'.';
        } else if(['expense_limit','receivables_limit','payables_limit','inventory_limit','debt_limit','tax_liability_limit'].includes(b.metric)) {
          breached=actual>target; detail='Current amount: '+(actual/100).toFixed(2)+'. Company limit: '+(target/100).toFixed(2)+'.';
        } else {
          breached=actual<target; severity=actual<target*.75?'critical':'warning';
          detail='Current measured amount: '+(actual/100).toFixed(2)+'. Company target: '+(target/100).toFixed(2)+'.';
        }
        if(breached) {
          const key=companyId+':'+b.metric+':'+periodStart+':'+periodEnd;active.add(key);
          await putInsightPostgres(db,companyId,{key,severity,category:'Budget monitoring',title:b.label+' needs attention',detail},now);
        }
      }
      for(const rec of await pgRows(db,"SELECT id,account_code,difference_minor FROM bank_reconciliations WHERE company_id=$1 AND status='in_progress' AND difference_minor<>0",[companyId])) {
        const key=companyId+':bank-reconciliation:'+rec.id;active.add(key);
        await putInsightPostgres(db,companyId,{key,severity:'warning',category:'Data verification',title:'Bank reconciliation has an unresolved difference',
          detail:'Account '+rec.account_code+' has an unreconciled difference of '+(Number(rec.difference_minor)/100).toFixed(2)+'. Check unmatched statement and ledger entries.'},now);
      }
      const documentIssues=await pgRows(db,`SELECT id,client_name,file_name,extraction_status,extraction_error FROM company_documents
        WHERE company_id=$1 AND extraction_status IN ('needs_review','failed','unsupported')`,[companyId]);
      for(const doc of documentIssues){
        const key=companyId+':document:'+doc.id;active.add(key);
        const title=doc.extraction_status==='needs_review'?'Document needs verification':doc.extraction_status==='unsupported'?'Document format is not supported':'Document reading failed';
        await putInsightPostgres(db,companyId,{key,severity:doc.extraction_status==='failed'?'warning':'info',category:'Document intelligence',title,
          detail:doc.client_name+' · '+doc.file_name+(doc.extraction_error?' · '+doc.extraction_error:'')+'. Check the source document before using extracted information.'},now);
      }
      const stale=await pgRows(db,`SELECT id,client_name,file_name FROM company_documents
        WHERE company_id=$1 AND extraction_status IN ('queued','processing') AND updated_at < now()-interval '10 minutes'`,[companyId]);
      for(const doc of stale){
        const key=companyId+':document-stalled:'+doc.id;active.add(key);
        await putInsightPostgres(db,companyId,{key,severity:'warning',category:'Automation health',title:'Document processing is taking too long',
          detail:doc.client_name+' · '+doc.file_name+' has been waiting for more than 10 minutes. Check the background worker.'},now);
      }
      const open=await pgRows(db,"SELECT dedupe_key FROM autonomy_insights WHERE company_id=$1 AND status='open'",[companyId]);
      for(const row of open) if(!active.has(row.dedupe_key)&&!row.dedupe_key.startsWith(companyId+':predictive:')) {
        await db.query("UPDATE autonomy_insights SET status='resolved',resolved_at=$1 WHERE company_id=$2 AND dedupe_key=$3 AND status='open'",[now,companyId,row.dedupe_key]);
      }
      await db.query(`INSERT INTO autonomy_runtime(company_id,status,last_check_at,last_error,checks_completed)
        VALUES($1,'healthy',$2,NULL,1) ON CONFLICT(company_id) DO UPDATE SET status='healthy',
        last_check_at=excluded.last_check_at,last_error=NULL,checks_completed=autonomy_runtime.checks_completed+1`,[companyId,now]);
    } catch(error) {
      await db.query(`INSERT INTO autonomy_runtime(company_id,status,last_check_at,last_error,checks_completed)
        VALUES($1,'degraded',$2,$3,0) ON CONFLICT(company_id) DO UPDATE SET status='degraded',
        last_check_at=excluded.last_check_at,last_error=excluded.last_error`,
        [companyId,now,String(error?.message||error).slice(0,500)]);
    }
  }
  return pgRows(db,'SELECT * FROM autonomy_runtime ORDER BY company_id');
}

async function listAutonomyInsightsPostgres(db,companyId) {
  return pgRows(db,`SELECT * FROM autonomy_insights WHERE company_id=$1 ORDER BY
    CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,last_seen DESC LIMIT 100`,[companyId]);
}

