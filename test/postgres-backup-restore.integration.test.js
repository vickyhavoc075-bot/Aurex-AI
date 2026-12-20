import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import pg from 'pg';

const {Pool}=pg;
function run(command,args,env={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(command,args,{env:{...process.env,...env},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
 });
}
function databaseUrl(base,name){const url=new URL(base);url.pathname='/'+name;return url.toString();}

test('PostgreSQL backup restores into an isolated database and rejects a corrupt archive',{
 skip:!process.env.MIGRATION_TEST_DATABASE_URL?'Requires the disposable PostgreSQL CI service.':false
},async()=>{
 const base=process.env.MIGRATION_TEST_DATABASE_URL,ssl=process.env.MIGRATION_TEST_DATABASE_SSL==='disable'?false:{rejectUnauthorized:true};
 const admin=new Pool({connectionString:base,ssl,max:1});
 const sourceName='businest_backup_'+crypto.randomBytes(6).toString('hex');
 const restoreName='businest_restore_'+crypto.randomBytes(6).toString('hex');
 const sourceUrl=databaseUrl(base,sourceName),restoreUrl=databaseUrl(base,restoreName);
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'businest-pg-backup-'));
 const archive=path.join(directory,'finance.dump'),corrupt=path.join(directory,'corrupt.dump');
 const companyId='backup-drill-'+crypto.randomBytes(6).toString('hex'),journalId='backup-journal-'+crypto.randomBytes(6).toString('hex');
 let sourcePool=null,sourceCreated=false,restoreCreated=false;
 const startedAt=new Date().toISOString();
 try{
  await admin.query('CREATE DATABASE "'+sourceName+'"');sourceCreated=true;
  const migrate=await run(process.execPath,['scripts/migrate-postgres.js'],{DATABASE_URL:sourceUrl,DATABASE_SSL:'disable',DATABASE_URL_UNPOOLED:''});
  // Use the repository migration runner with the disposable database only.
  if(migrate.code!==0)throw new Error('Disposable source migrations failed: '+migrate.stderr);
  sourcePool=new Pool({connectionString:sourceUrl,ssl,max:1});
  await sourcePool.query('INSERT INTO companies(id,name,base_currency) VALUES($1,$2,$3)',[companyId,'Backup restore drill','INR']);
  await sourcePool.query("INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance,is_active) VALUES($1,'1000','Cash control','asset','debit',true),($1,'3000','Owner capital','equity','credit',true)",[companyId]);
  await sourcePool.query("INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor) VALUES($1,$2,'2026-12-20','INR','backup_drill',$1,'Backup restore sentinel',10000,10000)",[journalId,companyId]);
  await sourcePool.query("INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,1,'1000',10000,0,'Sentinel debit'),($1,$2,2,'3000',0,10000,'Sentinel credit')",[journalId,companyId]);
  const dump=await run('pg_dump',['--format=custom','--no-owner','--no-acl','--file',archive,'--dbname',sourceUrl]);
  assert.equal(dump.code,0,dump.stderr);
  const archiveBytes=await fs.readFile(archive),archiveHash=crypto.createHash('sha256').update(archiveBytes).digest('hex');
  await admin.query('CREATE DATABASE "'+restoreName+'"');restoreCreated=true;
  const restore=await run('pg_restore',['--exit-on-error','--single-transaction','--no-owner','--no-acl','--dbname',restoreUrl,archive]);
  assert.equal(restore.code,0,restore.stderr);
  const restored=new Pool({connectionString:restoreUrl,ssl,max:1});
  try{
   const company=await restored.query('SELECT id,name FROM companies WHERE id=$1',[companyId]);
   assert.equal(company.rowCount,1);
   const totals=await restored.query('SELECT e.total_debit_minor,e.total_credit_minor,COALESCE(SUM(l.debit_minor),0) AS line_debits,COALESCE(SUM(l.credit_minor),0) AS line_credits FROM journal_entries e JOIN journal_lines l ON l.company_id=e.company_id AND l.journal_entry_id=e.id WHERE e.id=$1 GROUP BY e.id',[journalId]);
   assert.equal(totals.rowCount,1);
   assert.equal(String(totals.rows[0].total_debit_minor),String(totals.rows[0].line_debits));
   assert.equal(String(totals.rows[0].total_credit_minor),String(totals.rows[0].line_credits));
   assert.equal(String(totals.rows[0].line_debits),String(totals.rows[0].line_credits));
   const migrations=await restored.query('SELECT COUNT(*)::int AS count FROM aurex_schema_migrations');
   assert.ok(migrations.rows[0].count>=19);
  }finally{await restored.end();}
  await fs.writeFile(corrupt,Buffer.from('not a PostgreSQL archive'));
  const failed=await run('pg_restore',['--list',corrupt]);
  assert.notEqual(failed.code,0,'corrupt backup archive must be rejected');
  await sourcePool.query(`INSERT INTO finance_backup_restore_drills(id,provider,backup_reference,restore_reference,status,started_at,finished_at,verification_json)
    VALUES($1,'pg_dump/pg_restore',$2,$3,'passed',$4,now(),$5::jsonb)`,
    [crypto.randomUUID(),archiveHash,restoreName,startedAt,JSON.stringify({companyId,journalId,restored:true,balanced:true,migrationCount:Number(19)})]);
  await sourcePool.query(`INSERT INTO finance_backup_restore_drills(id,provider,backup_reference,status,started_at,finished_at,verification_json,error_summary)
    VALUES($1,'pg_dump/pg_restore',$2,'failed',$3,now(),$4::jsonb,'Corrupt archive rejected before restore; no target data changed.')`,
    [crypto.randomUUID(),crypto.createHash('sha256').update(await fs.readFile(corrupt)).digest('hex'),startedAt,JSON.stringify({corruptArchiveRejected:true,targetDatabaseUnmodified:true})]);
 }finally{
  if(sourcePool)await sourcePool.end();
  if(restoreCreated)await admin.query('DROP DATABASE IF EXISTS "'+restoreName+'" WITH (FORCE)');
  if(sourceCreated)await admin.query('DROP DATABASE IF EXISTS "'+sourceName+'" WITH (FORCE)');
  await admin.end();
  await fs.rm(directory,{recursive:true,force:true});
 }
});
