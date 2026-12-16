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

test('PostgreSQL Finance migrations apply cleanly in an isolated schema', {
  skip: !process.env.MIGRATION_TEST_DATABASE_URL ? 'Set MIGRATION_TEST_DATABASE_URL to run live PostgreSQL migration integration test.' : false
}, async () => {
  const pool = new pg.Pool({
    connectionString: process.env.MIGRATION_TEST_DATABASE_URL,
    ssl: process.env.MIGRATION_TEST_DATABASE_SSL==='disable'?false:{rejectUnauthorized:true},
    max: 1
  });
  const client = await pool.connect();
  const schema = 'aurex_test_' + crypto.randomBytes(8).toString('hex');
  try {
    await client.query('CREATE SCHEMA ' + schema);
    await client.query('SET search_path TO ' + schema);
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
      'SELECT table_name FROM information_schema.tables WHERE table_schema=$1',
      [schema]
    );
    const actual = new Set(result.rows.map(row => row.table_name));
    for (const table of expected) assert.ok(actual.has(table), 'missing table: ' + table);
    const fk = await client.query(`
      SELECT count(*)::int AS count
      FROM information_schema.table_constraints
      WHERE constraint_schema=$1 AND constraint_type='FOREIGN KEY'
    `, [schema]);
    assert.ok(fk.rows[0].count >= 15, 'expected tenant and ledger foreign keys');
    const index = await client.query(`
      SELECT 1 FROM pg_indexes
      WHERE schemaname=$1 AND indexname='app_users_email_lower_uq'
    `, [schema]);
    assert.equal(index.rowCount, 1, 'case-insensitive unique email index must exist');
    const documentDedup=await client.query(`SELECT 1 FROM pg_indexes WHERE schemaname=$1 AND indexdef ILIKE '%(company_id, client_name, sha256)%'`,[schema]);
    assert.equal(documentDedup.rowCount,1,'company-scoped document duplicate protection must exist');
    const flags = await client.query(`
      SELECT table_name,column_name,data_type FROM information_schema.columns
      WHERE table_schema=$1 AND ((table_name='app_users' AND column_name IN ('active','email_verified'))
        OR (table_name='ledger_accounts' AND column_name='is_active'))
    `, [schema]);
    assert.equal(flags.rows.length, 3);
    assert.ok(flags.rows.every(row => row.data_type === 'smallint'), 'legacy 0/1 flags must remain compatible');
  } finally {
    try {
      await client.query('RESET search_path');
      await client.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      client.release();
      await pool.end();
    }
  }
});
