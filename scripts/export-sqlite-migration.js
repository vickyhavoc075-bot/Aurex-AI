import 'dotenv/config';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const companyIds=[...new Set(String(process.env.AUREX_MIGRATION_COMPANY_IDS||'').split(',').map(value=>value.trim()).filter(Boolean))];
if(!companyIds.length)throw new Error('Set AUREX_MIGRATION_COMPANY_IDS to the exact company IDs approved for export.');
if(companyIds.includes('demo-company')&&process.env.AUREX_MIGRATION_INCLUDE_DEMO!=='1')throw new Error('demo-company is excluded by default. Set AUREX_MIGRATION_INCLUDE_DEMO=1 only after explicitly reviewing and approving its contents.');
const sourcePath=path.resolve(process.env.SQLITE_SOURCE_PATH||process.env.DB_PATH||'aurex.sqlite');
const outputDir=path.resolve(process.env.AUREX_MIGRATION_EXPORT_DIR||path.join(process.cwd(),'..','aurex-migration-export-'+new Date().toISOString().replace(/[:.]/g,'-')));
const db=new Database(sourcePath,{readonly:true,fileMustExist:true});
const sha256=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
const tables=[
  'companies','app_users','ai_conversations','company_finance_preferences','company_clients','support_tickets',
  'ledger_accounts','journal_entries','journal_lines','ledger_references','ledger_settlements',
  'ledger_supplier_advance_applications','ledger_customer_advance_applications','ledger_movements','ledger_audit_events',
  'fixed_assets','payroll_runs','payroll_run_lines','payroll_statutory_liabilities','payroll_statutory_payments',
  'payroll_net_payments',
  'fixed_asset_depreciation_runs','finance_loans','finance_loan_installments','finance_fx_revaluations','finance_credit_debit_notes',
  'recurring_finance_documents','recurring_finance_document_runs','accounting_periods','finance_idempotency_keys','finance_recovery_operations','finance_backup_restore_drills',
  'bank_reconciliations','bank_reconciliation_lines','company_budgets','autonomy_insights','autonomy_runtime',
  'company_documents','bank_statement_imports','bank_statement_import_lines','exchange_rates'
];
const manifest={format:'AUREX_SQLITE_POSTGRES_MIGRATION_V1',exportedAt:new Date().toISOString(),companyIds,sessionPolicy:'app_sessions intentionally excluded; all users must sign in again after cutover.',tables:{},objects:{}};
try {
  const integrity=db.pragma('integrity_check',{simple:true});
  if(integrity!=='ok')throw new Error('SQLite integrity_check failed: '+integrity);
  await fs.mkdir(path.join(outputDir,'tables'),{recursive:true,mode:0o700});
  await fs.mkdir(path.join(outputDir,'objects'),{recursive:true,mode:0o700});
  await fs.chmod(outputDir,0o700);
  await fs.chmod(path.join(outputDir,'tables'),0o700);
  await fs.chmod(path.join(outputDir,'objects'),0o700);
  db.exec('BEGIN');
  try {
    const existing=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
    const selected=db.prepare('SELECT id FROM companies WHERE id IN ('+companyIds.map(()=>'?').join(',')+')').all(...companyIds).map(row=>row.id);
    if(selected.length!==companyIds.length)throw new Error('One or more requested company IDs do not exist in the source SQLite database.');
    for(const table of tables) {
      if(!existing.has(table))continue;
      const columns=db.prepare('PRAGMA table_info('+table+')').all().map(column=>column.name);
      let rows;
      if(table==='exchange_rates')rows=db.prepare('SELECT * FROM exchange_rates ORDER BY rate_date,base_currency,quote_currency').all();
      else if(table==='finance_backup_restore_drills')rows=db.prepare('SELECT * FROM finance_backup_restore_drills ORDER BY started_at,id').all();
      else if(table==='companies')rows=db.prepare('SELECT * FROM companies WHERE id IN ('+companyIds.map(()=>'?').join(',')+') ORDER BY id').all(...companyIds);
      else if(columns.includes('company_id'))rows=db.prepare('SELECT * FROM '+table+' WHERE company_id IN ('+companyIds.map(()=>'?').join(',')+') ORDER BY rowid').all(...companyIds);
      else continue;
      if(table==='company_documents') {
        rows=await Promise.all(rows.map(async row=>{
          const copy={...row};
          const bytes=copy.file_data?Buffer.from(copy.file_data):Buffer.alloc(0);
          delete copy.file_data;
          if(!bytes.length)throw new Error('Document '+copy.id+' has no file bytes. Refusing to create an incomplete migration bundle.');
          if(Number(copy.size_bytes)!==bytes.length)throw new Error('Document '+copy.id+' size does not match its stored BLOB.');
          if(copy.sha256&&copy.sha256!==sha256(bytes))throw new Error('Document '+copy.id+' SHA-256 does not match its stored BLOB.');
          const objectPath='objects/'+copy.id+'.bin';
          if(objectPath) {
            await fs.writeFile(path.join(outputDir,objectPath),bytes,{flag:'wx',mode:0o600});
            manifest.objects[copy.id]={path:objectPath,sizeBytes:bytes.length,sha256:sha256(bytes),companyId:copy.company_id};
          }
          copy.file_data_path=objectPath;
          return copy;
        }));
      }
      if(table==='support_tickets') {
        rows=rows.map(row=>{
          const copy={...row};
          copy.screenshot_data_base64=copy.screenshot_data?Buffer.from(copy.screenshot_data).toString('base64'):null;
          delete copy.screenshot_data;
          return copy;
        });
      }
      const body=Buffer.from(JSON.stringify(rows,null,2));
      const filename=table+'.json';
      await fs.writeFile(path.join(outputDir,'tables',filename),body,{flag:'wx',mode:0o600});
      manifest.tables[table]={file:'tables/'+filename,rowCount:rows.length,sha256:sha256(body)};
    }
    db.exec('COMMIT');
  } catch(error) {
    try{db.exec('ROLLBACK')}catch{}
    throw error;
  }
  const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2));
  await fs.writeFile(path.join(outputDir,'manifest.json'),manifestBytes,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({exported:true,outputDir,companyIds,tableCounts:Object.fromEntries(Object.entries(manifest.tables).map(([name,value])=>[name,value.rowCount])),objectCount:Object.keys(manifest.objects).length,manifestSha256:sha256(manifestBytes)},null,2));
} finally {
  db.close();
}
