import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationDir = path.join(here, '..', 'db', 'migrations');
const migrations = (await fs.readdir(migrationDir))
  .filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/.test(name))
  .sort();

test('PostgreSQL Finance migrations apply cleanly in a disposable database', {
  skip: !process.env.MIGRATION_TEST_DATABASE_URL ? 'Set MIGRATION_TEST_DATABASE_URL to run live PostgreSQL migration integration test.' : false
}, async () => {
  const ssl=process.env.MIGRATION_TEST_DATABASE_SSL==='disable'?false:{rejectUnauthorized:true};
  const adminPool=new pg.Pool({connectionString:process.env.MIGRATION_TEST_DATABASE_URL,ssl,max:1});
  const databaseName='aurex_migration_'+crypto.randomBytes(8).toString('hex');
  let pool=null,client=null,created=false;
  try {
    await adminPool.query('CREATE DATABASE "'+databaseName+'"');
    created=true;
    const targetUrl=new URL(process.env.MIGRATION_TEST_DATABASE_URL);
    targetUrl.pathname='/'+databaseName;
    pool=new pg.Pool({connectionString:targetUrl.toString(),ssl,max:1});
    client=await pool.connect();
    for (const migration of migrations) {
      const sql = await fs.readFile(path.join(migrationDir, migration), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(migration + ': ' + error.message, { cause: error });
      }
    }
    const expected = [
      'companies','app_users','app_sessions','ai_conversations',
      'company_finance_preferences','company_clients','support_tickets',
      'ledger_accounts','journal_entries','journal_lines','ledger_references',
      'ledger_settlements','ledger_supplier_advance_applications',
      'ledger_customer_advance_applications','ledger_movements','ledger_audit_events',
      'fixed_assets','bank_reconciliations','bank_reconciliation_lines',
      'company_budgets','autonomy_insights','autonomy_runtime','company_documents',
      'bank_statement_imports','bank_statement_import_lines','exchange_rates',
      'business_event_outbox','business_event_deliveries'
    ];
    const result = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public'"
    );
    const actual = new Set(result.rows.map(row => row.table_name));
    for (const table of expected) assert.ok(actual.has(table), 'missing table: ' + table);
    const fk = await client.query(`
      SELECT count(*)::int AS count
      FROM information_schema.table_constraints
      WHERE constraint_schema='public' AND constraint_type='FOREIGN KEY'
    `);
    assert.ok(fk.rows[0].count >= 15, 'expected tenant and ledger foreign keys');
    const index = await client.query(`
      SELECT 1 FROM pg_indexes
      WHERE schemaname='public' AND indexname='app_users_email_lower_uq'
    `);
    assert.equal(index.rowCount, 1, 'case-insensitive unique email index must exist');
    const documentDedup=await client.query(`SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexdef ILIKE '%(company_id, client_name, sha256)%'`);
    assert.equal(documentDedup.rowCount,1,'company-scoped document duplicate protection must exist');
    const flags = await client.query(`
      SELECT table_name,column_name,data_type FROM information_schema.columns
      WHERE table_schema='public' AND ((table_name='app_users' AND column_name IN ('active','email_verified'))
        OR (table_name='ledger_accounts' AND column_name='is_active'))
    `);
    assert.equal(flags.rows.length, 3);
    assert.ok(flags.rows.every(row => row.data_type === 'smallint'), 'legacy 0/1 flags must remain compatible');
    await client.query("INSERT INTO companies(id,name) VALUES('tenant-a','Tenant A'),('tenant-b','Tenant B')");
    await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,company_id) VALUES('user-a','a@example.test','hash','salt','tenant-a'),('user-b','b@example.test','hash','salt','tenant-b')");
    await client.query("INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor) VALUES('journal-a','tenant-a','2026-12-01','INR','test','source-a','Test journal A',100,100),('journal-b','tenant-b','2026-12-01','INR','test','source-b','Test journal B',100,100)");
    await client.query("INSERT INTO business_event_outbox(id,company_id,source_department,event_type,source_id,journal_id,payload_json) VALUES('event-a','tenant-a','finance','finance.test','source-a','journal-a','{}'::jsonb)");
    await client.query("INSERT INTO business_event_deliveries(id,company_id,event_id,target_department,acknowledged_by,acknowledged_at,status) VALUES('delivery-a','tenant-a','event-a','sales','user-a',now(),'acknowledged')");
    await assert.rejects(client.query("INSERT INTO business_event_outbox(id,company_id,source_department,event_type,source_id,journal_id,payload_json) VALUES('event-cross-journal','tenant-a','finance','finance.test','source-cross','journal-b','{}'::jsonb)"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO business_event_deliveries(id,company_id,event_id,target_department,acknowledged_by,status) VALUES('delivery-cross-user','tenant-a','event-a','risk','user-b','acknowledged')"),error=>error.code==='23503');
    await client.query("INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,storage_provider,storage_key,review_status,reviewed_by,reviewed_at) VALUES('doc-a','tenant-a','Client A','sales-invoices','invoice.pdf','application/pdf',10,repeat('a',64),'neon','tenant-a/doc-a','approved','user-a',now())");
    await assert.rejects(client.query("INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,storage_provider,storage_key,review_status,reviewed_by,reviewed_at) VALUES('doc-cross-user','tenant-a','Client A','sales-invoices','invoice2.pdf','application/pdf',10,repeat('b',64),'neon','tenant-a/doc-cross-user','approved','user-b',now())"),error=>error.code==='23503');


  } finally {
    if(client)client.release();
    if(pool)await pool.end();
    if(created)await adminPool.query('DROP DATABASE IF EXISTS "'+databaseName+'"');
    await adminPool.end();
  }
});
