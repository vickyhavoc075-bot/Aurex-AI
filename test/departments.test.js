import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../db/migrations/0022_hr_sales_operational_suite.sql', import.meta.url), 'utf8');
const router = await readFile(new URL('../routes/postgres-router.js', import.meta.url), 'utf8');
const workspace = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');

test('HR and Sales migration creates tenant-scoped operational records', () => {
  for (const table of [
    'sales_leads','sales_accounts','sales_contacts','sales_activities','sales_quotes','sales_targets',
    'hr_attendance','hr_leave_balances','hr_requisitions','hr_candidates','hr_onboarding_tasks','hr_performance_reviews'
  ]) {
    assert.match(migration, new RegExp('CREATE TABLE IF NOT EXISTS '+table+'\\\\s*\\\\('));
  }
  assert.match(migration, /company_id text NOT NULL REFERENCES companies\\(id\\)/);
  assert.match(migration, /FOREIGN KEY\\(employee_id,company_id\\) REFERENCES hr_employees\\(id,company_id\\)/);
  assert.match(migration, /UNIQUE\\(company_id,employee_id,attendance_date\\)/);
});

test('Sales API supports lead conversion, CRM records, quotes and targets', () => {
  for (const route of [
    '/departments/sales/leads', '/departments/sales/leads/:id/convert',
    '/departments/sales/accounts', '/departments/sales/activities',
    '/departments/sales/quotes', '/departments/sales/targets'
  ]) assert.ok(router.includes(route), 'missing route '+route);
  assert.match(router, /converted_opportunity_id IS NULL FOR UPDATE/);
  assert.match(router, /sales_lead_converted/);
  assert.match(router, /Quote total must equal subtotal plus tax/);
});

test('HR API supports attendance, leave balances, hiring, onboarding and reviews', () => {
  for (const resource of ['attendance','leaveBalances','requisitions','candidates','onboarding','reviews']) {
    assert.ok(router.includes("resource:'"+resource+"'"), 'missing HR resource '+resource);
  }
  assert.match(router, /UNIQUE\\(company_id,employee_id,leave_year,leave_type\\)/);
  assert.match(router, /hr_leave_balances/);
});

test('generic department resources remain allowlisted and tenant-scoped', () => {
  assert.match(router, /resourceConfigs\\[department\\]\\?\\.\\[resource\\]/);
  assert.match(router, /WHERE company_id=\\$1/);
  assert.match(router, /company_id=\\$3/);
  assert.match(router, /String\\.fromCharCode\\(36\\)\\+values\\.length/);
});

test('Sales and HR workspaces expose the operational modules', () => {
  for (const selector of [
    'data-sales-lead','data-sales-account','data-sales-activity','data-sales-quote','data-sales-target',
    'data-hr-attendance','data-hr-requisition','data-hr-candidate','data-hr-onboarding','data-hr-review','data-hr-leave-balance'
  ]) assert.ok(workspace.includes(selector), 'missing UI module '+selector);
  assert.match(workspace, /Convert to opportunity/);
});
