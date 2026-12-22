import test from 'node:test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

function runMigrationProcess(databaseUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'migrate-postgres.js')], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: databaseUrl, DATABASE_URL_UNPOOLED: '', DATABASE_SSL: 'disable' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error('Migration runner exited ' + code + '\\n' + stdout + '\\n' + stderr));
    });
  });
}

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
    const migrationRuns = await Promise.all([
      runMigrationProcess(targetUrl.toString()),
      runMigrationProcess(targetUrl.toString())
    ]);
    assert.ok(migrationRuns.every(run => /PostgreSQL migrations complete\. Checked [1-9]\d* migrations\./.test(run.stdout)), 'both migration runners must apply or verify a non-empty migration set');
    pool=new pg.Pool({connectionString:targetUrl.toString(),ssl,max:1});
    client=await pool.connect();
    const advisoryLocks=await client.query("SELECT count(*)::int AS count FROM pg_locks WHERE locktype='advisory' AND objid=724190339");
    assert.equal(advisoryLocks.rows[0].count,0,'transaction-scoped migration locks must be released after completion');
    const expected = [
      'companies','app_users','app_sessions','ai_conversations',
      'company_finance_preferences','company_clients','support_tickets',
      'ledger_accounts','journal_entries','journal_lines','ledger_references',
      'ledger_settlements','ledger_supplier_advance_applications',
      'ledger_customer_advance_applications','ledger_movements','ledger_audit_events',
      'fixed_assets','bank_reconciliations','bank_reconciliation_lines',
      'company_budgets','autonomy_insights','autonomy_runtime','company_documents',
      'bank_statement_imports','bank_statement_import_lines','exchange_rates',
      'business_event_outbox','business_event_deliveries','business_memory_entries','company_operating_policies',
      'payroll_runs','payroll_run_lines','payroll_statutory_liabilities','payroll_statutory_payments','payroll_net_payments','fixed_asset_depreciation_runs','finance_loans','finance_loan_installments','finance_fx_revaluations','finance_credit_debit_notes','recurring_finance_documents','recurring_finance_document_runs','accounting_periods','finance_idempotency_keys','finance_recovery_operations','finance_backup_restore_drills',
      'business_decision_simulations','department_agent_runs','hr_employee_documents','hr_shift_assignments',
      'hr_capacity_forecasts','hr_payroll_runs','hr_payroll_items','sales_delivery_commitments','business_workflow_step_attempts'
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
    const lifecycleColumns=await client.query(`SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND ((table_name='finance_fx_revaluations' AND column_name='evidence_reference') OR (table_name='payroll_statutory_payments' AND column_name IN ('employee_amount_minor','employer_amount_minor','request_hash')) OR (table_name='payroll_net_payments' AND column_name IN ('payroll_run_id','idempotency_key','request_hash')) OR (table_name='ledger_settlements' AND column_name IN ('realized_fx_minor','realized_fx_direction')))`);
    const lifecycleColumnSet=new Set(lifecycleColumns.rows.map(row=>row.table_name+'.'+row.column_name));
    for(const column of ['finance_fx_revaluations.evidence_reference','ledger_settlements.realized_fx_minor','ledger_settlements.realized_fx_direction','payroll_statutory_payments.employee_amount_minor','payroll_statutory_payments.employer_amount_minor','payroll_statutory_payments.request_hash','payroll_net_payments.payroll_run_id','payroll_net_payments.idempotency_key','payroll_net_payments.request_hash'])assert.ok(lifecycleColumnSet.has(column),'missing lifecycle column: '+column);
    const financeIntegrity = await client.query(`
      SELECT constraint_name FROM information_schema.table_constraints
      WHERE constraint_schema='public' AND constraint_name IN (
        'bank_reconciliations_id_company_uq',
        'bank_reconciliation_lines_header_company_fk',
        'bank_statement_lines_positive_amount_ck',
        'finance_preferences_updated_by_company_fk',
        'finance_preferences_cash_buffer_nonnegative_ck',
        'finance_preferences_collection_speed_ck',
        'finance_preferences_recurring_flows_array_ck'
      )
    `);
    assert.equal(financeIntegrity.rowCount, 7, 'Finance tenant, reconciliation and preference constraints must be installed');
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
    await client.query("INSERT INTO app_user_feature_permissions(user_id,company_id,feature_key,allowed) VALUES('user-a','tenant-a','finance.charts',0)");
    await client.query("INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor) VALUES('journal-a','tenant-a','2026-12-01','INR','test','source-a','Test journal A',100,100),('journal-b','tenant-b','2026-12-01','INR','test','source-b','Test journal B',100,100)");
    await client.query("INSERT INTO business_event_outbox(id,company_id,source_department,event_type,source_id,journal_id,payload_json) VALUES('event-a','tenant-a','finance','finance.test','source-a','journal-a','{}'::jsonb)");
    await client.query("INSERT INTO business_event_deliveries(id,company_id,event_id,target_department,acknowledged_by,acknowledged_at,status) VALUES('delivery-a','tenant-a','event-a','sales','user-a',now(),'acknowledged')");
    await assert.rejects(client.query("INSERT INTO business_event_outbox(id,company_id,source_department,event_type,source_id,journal_id,payload_json) VALUES('event-cross-journal','tenant-a','finance','finance.test','source-cross','journal-b','{}'::jsonb)"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO business_event_deliveries(id,company_id,event_id,target_department,acknowledged_by,status) VALUES('delivery-cross-user','tenant-a','event-a','risk','user-b','acknowledged')"),error=>error.code==='23503');
    await client.query("INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,storage_provider,storage_key,review_status,reviewed_by,reviewed_at) VALUES('doc-a','tenant-a','Client A','sales-invoices','invoice.pdf','application/pdf',10,repeat('a',64),'neon','tenant-a/doc-a','approved','user-a',now())");
    await assert.rejects(client.query("INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,storage_provider,storage_key,review_status,reviewed_by,reviewed_at) VALUES('doc-cross-user','tenant-a','Client A','sales-invoices','invoice2.pdf','application/pdf',10,repeat('b',64),'neon','tenant-a/doc-cross-user','approved','user-b',now())"),error=>error.code==='23503');
    await client.query("INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,storage_provider,storage_key) VALUES('doc-b','tenant-b','Client B','sales-invoices','invoice-b.pdf','application/pdf',10,repeat('c',64),'neon','tenant-b/doc-b')");
    await client.query("INSERT INTO bank_statement_imports(id,company_id,document_id,currency) VALUES('import-a','tenant-a','doc-a','INR'),('import-b','tenant-b','doc-b','INR')");
    await assert.rejects(client.query("INSERT INTO bank_statement_import_lines(id,import_id,company_id,description,amount_minor,direction) VALUES('line-cross-import','import-b','tenant-a','Cross tenant import',100,'debit')"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO bank_statement_import_lines(id,import_id,company_id,description,amount_minor,direction,matched_journal_id) VALUES('line-cross-journal','import-a','tenant-a','Cross tenant journal',100,'debit','journal-b')"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO bank_statement_import_lines(id,import_id,company_id,description,amount_minor,direction) VALUES('line-zero','import-a','tenant-a','Zero amount',0,'debit')"),error=>error.code==='23514');
    await client.query("INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES('tenant-a','1000','Cash control','asset','debit')");
    await client.query("INSERT INTO bank_reconciliations(id,company_id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status) VALUES('recon-a','tenant-a','1000','2026-12-01','2026-12-31',100,100,0,'reconciled')");
    await assert.rejects(client.query("INSERT INTO bank_reconciliation_lines(reconciliation_id,company_id,journal_entry_id,statement_amount_minor) VALUES('recon-a','tenant-b','journal-b',100)"),error=>error.code==='23503');
    await client.query("INSERT INTO hr_employees(id,company_id,full_name,work_email,job_title,department,created_by,updated_by) VALUES('employee-b','tenant-b','Employee B','employee-b@example.test','Analyst','Finance','user-b','user-b')");
    await assert.rejects(client.query("INSERT INTO hr_employees(id,company_id,full_name,work_email,job_title,department,created_by,updated_by) VALUES('employee-cross-user','tenant-a','Employee Cross','employee-cross@example.test','Analyst','Finance','user-b','user-b')"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO hr_leave_requests(id,company_id,employee_id,leave_type,start_date,end_date,created_by) VALUES('leave-cross-employee','tenant-a','employee-b','annual','2026-12-20','2026-12-21','user-a')"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO sales_opportunities(id,company_id,name,customer_name,stage,amount_minor,currency,probability,created_by,updated_by) VALUES('opp-cross-user','tenant-a','Cross tenant','Client A','lead',1000,'INR',10,'user-b','user-b')"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES('tenant-a','user-b','cross_tenant_test','x','{}'::jsonb)"),error=>error.code==='23503');
    await assert.rejects(client.query("INSERT INTO app_user_feature_permissions(user_id,company_id,feature_key,allowed) VALUES('user-b','tenant-a','finance.overview',1)"),error=>error.code==='23503');
    await client.query("INSERT INTO company_finance_preferences(company_id,cash_buffer_minor,collection_speed_days,recurring_flows_json,updated_by) VALUES('tenant-a',0,0,'[]'::jsonb,'user-a')");
    await assert.rejects(client.query("UPDATE company_finance_preferences SET updated_by='user-b' WHERE company_id='tenant-a'"),error=>error.code==='23503');
    await assert.rejects(client.query("UPDATE company_finance_preferences SET recurring_flows_json='{}'::jsonb WHERE company_id='tenant-a'"),error=>error.code==='23514');
    // Audit history is append-only: corrections must be represented by a new event.
    await client.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES('tenant-a','user-a','audit_immutable_test','audit-entity','{}'::jsonb)");
    await assert.rejects(
      client.query("UPDATE ledger_audit_events SET details_json='{\"changed\":true}'::jsonb WHERE company_id='tenant-a' AND event_type='audit_immutable_test'"),
      error=>error.code==='55000'
    );
    await assert.rejects(
      client.query("DELETE FROM ledger_audit_events WHERE company_id='tenant-a' AND event_type='audit_immutable_test'"),
      error=>error.code==='55000'
    );
    await assert.rejects(client.query("TRUNCATE ledger_audit_events"),error=>error.code==='55000');




  } finally {
    if(client)client.release();
    if(pool)await pool.end();
    if(created)await adminPool.query('DROP DATABASE IF EXISTS "'+databaseName+'"');
    await adminPool.end();
  }
});
