import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { createDocumentStorage } from '../storage/neon-object-storage.js';

const {Pool}=pg;
if(process.env.AUREX_MIGRATION_ALLOW_IMPORT!=='1')throw new Error('Import is disabled. Set AUREX_MIGRATION_ALLOW_IMPORT=1 only after reviewing the export and confirming the target Neon branch.');
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL must point to the explicitly approved Neon target branch.');
const bundleDir=path.resolve(process.env.AUREX_MIGRATION_EXPORT_DIR||'');
if(!process.env.AUREX_MIGRATION_EXPORT_DIR)throw new Error('Set AUREX_MIGRATION_EXPORT_DIR to the reviewed SQLite export bundle.');
const requestedIds=[...new Set(String(process.env.AUREX_MIGRATION_EXPECT_COMPANY_IDS||'').split(',').map(value=>value.trim()).filter(Boolean))].sort();
if(!requestedIds.length)throw new Error('Set AUREX_MIGRATION_EXPECT_COMPANY_IDS to the exact company IDs approved for import.');
if(requestedIds.includes('demo-company')&&process.env.AUREX_MIGRATION_INCLUDE_DEMO!=='1')throw new Error('demo-company is excluded by default. Explicitly review and opt in before importing it.');
const sha256=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
const jsonbColumns=new Set(['departments_json','profile_json','recurring_flows_json','details_json','extraction_json','metadata_json','template_json','verification_json','response_json']);
const tableOrder=[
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
const manifest=JSON.parse(await fs.readFile(path.join(bundleDir,'manifest.json'),'utf8'));
if(manifest.format!=='AUREX_SQLITE_POSTGRES_MIGRATION_V1')throw new Error('Unsupported migration bundle format.');
if([...manifest.companyIds].sort().join(',')!==requestedIds.join(','))throw new Error('Approved company IDs do not exactly match the export manifest.');
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true},max:2,application_name:'aurex-sqlite-migration'});
let storage=null;
const uploadedObjects=[];
let committed=false;
try {
  storage=createDocumentStorage();
  const migration=(await pool.query("SELECT 1 FROM public.aurex_schema_migrations WHERE version='0003_legacy_flag_compatibility.sql' LIMIT 1")).rowCount;
  if(!migration)throw new Error('Target Neon schema migrations are incomplete.');
  for(const table of tableOrder) {
    const count=await pool.query('SELECT COUNT(*)::int AS count FROM '+table);
    if(Number(count.rows[0].count))throw new Error('Target Neon table '+table+' already contains data. Import refuses to overwrite or merge into a populated database.');
  }
  const tables={};
  for(const table of tableOrder) {
    const descriptor=manifest.tables?.[table];
    if(!descriptor)continue;
    const filePath=path.resolve(bundleDir,descriptor.file);
    if(!filePath.startsWith(bundleDir+path.sep))throw new Error('Invalid path in export manifest.');
    const bytes=await fs.readFile(filePath);
    if(sha256(bytes)!==descriptor.sha256)throw new Error('Checksum mismatch for '+table+'.');
    const rows=JSON.parse(bytes.toString('utf8'));
    if(!Array.isArray(rows)||rows.length!==descriptor.rowCount)throw new Error('Row count mismatch for '+table+'.');
    tables[table]=rows;
  }
  for(const required of ['companies','app_users','ledger_accounts','journal_entries','journal_lines'])if(!tables[required])throw new Error('Required export table is missing: '+required);
  for(const row of tables.company_documents||[]) {
    const relative=row.file_data_path;
    if(!relative)throw new Error('Document '+row.id+' has no exported file bytes. Refusing to import a broken document.');
    const objectPath=path.resolve(bundleDir,relative);
    if(!objectPath.startsWith(bundleDir+path.sep))throw new Error('Invalid document object path in export manifest.');
    const objectInfo=manifest.objects?.[row.id];
    if(!objectInfo||objectInfo.companyId!==row.company_id)throw new Error('Document object manifest is missing or has a tenant mismatch for '+row.id+'.');
    const bytes=await fs.readFile(objectPath);
    if(bytes.length!==objectInfo.sizeBytes||Number(row.size_bytes)!==bytes.length||sha256(bytes)!==objectInfo.sha256||(row.sha256&&row.sha256!==objectInfo.sha256))throw new Error('Document object checksum or size mismatch for '+row.id+'.');
    const stored=await storage.upload({companyId:row.company_id,documentId:row.id,fileName:row.file_name,mimeType:row.mime_type,bytes});
    uploadedObjects.push(stored);
    row.storage_provider=stored.provider;row.storage_bucket=stored.bucket;row.storage_key=stored.key;
    delete row.file_data_path;
  }
  if(tables.support_tickets)for(const row of tables.support_tickets) {
    row.screenshot_data=row.screenshot_data_base64?Buffer.from(row.screenshot_data_base64,'base64'):null;
    delete row.screenshot_data_base64;
  }

  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    for(const table of tableOrder) {
      const rows=tables[table]||[];
      if(!rows.length)continue;
      const available=(await client.query('SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2',['public',table])).rows.map(row=>row.column_name);
      const allowed=new Set(available);
      for(const row of rows) {
        if(table==='app_users') {
          let departments=[];
          try { const raw=row.departments_json;departments=Array.isArray(raw)?raw:typeof raw==='string'?JSON.parse(raw):[]; } catch { departments=[]; }
          row.departments_json=JSON.stringify(row.role==='developer'?[]:(row.role==='admin'||departments.includes('finance')?['finance']:[]));
        }
        const values=Object.entries(row).filter(([column,value])=>allowed.has(column)&&column!=='file_data'&&value!==undefined).map(([column,value])=>{
          if(jsonbColumns.has(column)&&value!=null) {
            const parsed=typeof value==='string'?JSON.parse(value):value;
            return [column,JSON.stringify(parsed)];
          }
          return [column,value];
        });
        const columns=values.map(([column])=>column);
        for(const column of columns)if(!/^[a-z_][a-z0-9_]*$/.test(column))throw new Error('Invalid column name in export: '+column);
        const placeholders=values.map(([column],index)=>'$'+(index+1)+(jsonbColumns.has(column)?'::jsonb':''));
        const parameters=values.map(([column,value])=>jsonbColumns.has(column)&&value!=null?(typeof value==='string'?value:JSON.stringify(value)):value);
        const sql='INSERT INTO '+table+' ('+columns.join(',')+') VALUES ('+placeholders.join(',')+')';
        await client.query(sql,parameters);
      }
    }
    for(const sequence of ['ai_conversations','journal_lines','ledger_audit_events','bank_reconciliation_lines']) {
      await client.query(`SELECT setval(pg_get_serial_sequence('${sequence}','id'),COALESCE((SELECT MAX(id) FROM ${sequence}),1),(SELECT MAX(id) IS NOT NULL FROM ${sequence}))`);
    }
    for(const table of tableOrder) {
      const expected=(tables[table]||[]).length;
      const actual=Number((await client.query('SELECT COUNT(*)::int AS count FROM '+table)).rows[0].count);
      if(actual!==expected)throw new Error('Imported row count mismatch for '+table+': expected '+expected+', found '+actual+'.');
    }
    for(const companyId of requestedIds) {
      const totals=await client.query('SELECT COALESCE(SUM(total_debit_minor),0) AS debits,COALESCE(SUM(total_credit_minor),0) AS credits FROM journal_entries WHERE company_id=$1',[companyId]);
      if(String(totals.rows[0].debits)!==String(totals.rows[0].credits))throw new Error('Imported journal header totals are unbalanced for company '+companyId+'.');
      const orphanLines=await client.query('SELECT COUNT(*)::int AS count FROM journal_lines l LEFT JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND e.id IS NULL',[companyId]);
      if(Number(orphanLines.rows[0].count))throw new Error('Imported journal lines have missing parent entries for company '+companyId+'.');
    }
    await client.query('COMMIT');
    committed=true;
  } catch(error) {
    try{await client.query('ROLLBACK')}catch{}
    throw error;
  } finally { client.release(); }
  console.log(JSON.stringify({
    imported:true,companyIds:requestedIds,counts:Object.fromEntries(tableOrder.map(table=>[table,(tables[table]||[]).length])),
    documentsMovedToObjectStorage:uploadedObjects.length,sessionsImported:0,
    note:'Existing app_sessions were intentionally excluded; users must sign in again.'
  },null,2));
} catch(error) {
  if(!committed&&storage)for(const object of uploadedObjects)try{await storage.remove(object.key)}catch(cleanupError){console.error('Failed to clean up migration object:',object.key,cleanupError?.message||cleanupError)}
  throw error;
} finally {
  storage?.close();
  await pool.end();
}
