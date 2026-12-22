import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../db/migrations/0022_hr_sales_operational_suite.sql', import.meta.url), 'utf8');
const scopeMigration = await readFile(new URL('../db/migrations/0027_nine_department_intelligence_scope.sql', import.meta.url), 'utf8');
const router = await readFile(new URL('../routes/postgres-router.js', import.meta.url), 'utf8');
const workspace = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const intelligence = await readFile(new URL('../ai-intelligence-engine.js', import.meta.url), 'utf8');
const eventEngine = await readFile(new URL('../business-event-engine.js', import.meta.url), 'utf8');

test('HR and Sales migration creates tenant-scoped operational records', () => {
  for (const table of [
    'sales_leads','sales_accounts','sales_contacts','sales_activities','sales_quotes','sales_targets',
    'hr_attendance','hr_leave_balances','hr_requisitions','hr_candidates','hr_onboarding_tasks','hr_performance_reviews'
  ]) assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS '+table+' ('), 'missing table '+table);
  assert.ok(migration.includes('company_id text NOT NULL REFERENCES companies(id)'));
  assert.ok(migration.includes('FOREIGN KEY(employee_id,company_id) REFERENCES hr_employees(id,company_id)'));
  assert.ok(migration.includes('UNIQUE(company_id,employee_id,attendance_date)'));
});

test('Sales API supports lead conversion, CRM records, quotes and targets', () => {
  for (const route of [
    '/departments/sales/leads', '/departments/sales/leads/:id/convert',
  ]) assert.ok(router.includes(route), 'missing route '+route);
  for (const resource of ['accounts','activities','quotes','targets']) assert.ok(router.includes(resource+":{table:'sales_"), 'missing Sales resource '+resource);
  assert.ok(router.includes("router.get('/departments/:department/:resource'"));
  assert.ok(router.includes('converted_opportunity_id IS NULL FOR UPDATE'));
  assert.ok(router.includes('sales_lead_converted'));
  assert.ok(router.includes('Quote total must equal subtotal plus tax'));
});

test('HR API supports attendance, leave balances, hiring, onboarding and reviews', () => {
  for (const resource of ['attendance','leaveBalances','requisitions','candidates','onboarding','reviews']) {
    assert.ok(router.includes(resource+":{table:'hr_"), 'missing HR resource '+resource);
  }
  assert.ok(migration.includes('UNIQUE(company_id,employee_id,leave_year,leave_type)'));
  assert.ok(router.includes('hr_leave_balances'));
});

test('generic department resources remain allowlisted and tenant-scoped', () => {
  assert.ok(router.includes('resourceConfigs[department]?.[resource]'));
  assert.ok(router.includes('WHERE company_id=$1'));
  assert.ok(router.includes('company_id=$3'));
  assert.ok(router.includes('String.fromCharCode(36)+values.length'));
});

test('Sales and HR workspaces expose the operational modules', () => {
  for (const selector of [
    'data-sales-lead','data-sales-account','data-sales-activity','data-sales-quote','data-sales-target',
    'data-hr-attendance','data-hr-requisition','data-hr-candidate','data-hr-onboarding','data-hr-review','data-hr-leave-balance'
  ]) assert.ok(workspace.includes(selector), 'missing UI module '+selector);
  assert.ok(workspace.includes('Convert to opportunity'));
});


test('Finance, Sales and HR are joined in permission-aware company intelligence', () => {
  for (const metric of [
    'qualified_unconverted_leads','quotes_pending_approval','overdue_activities',
    'open_requisition_headcount','active_candidates','overdue_onboarding_tasks',
    'attendance_exceptions_today','financeSales','financeWorkforce','salesWorkforce'
  ]) assert.ok(intelligence.includes(metric), 'missing integrated intelligence metric '+metric);
  assert.ok(intelligence.includes("id:'sales_operations'"));
  assert.ok(intelligence.includes("id:'workforce_operations'"));
  assert.ok(intelligence.includes('canSeeFinance&&canSeeSales'));
  assert.ok(intelligence.includes('canSeeFinance&&canSeeWorkforce'));
  assert.ok(intelligence.includes('Sales pipeline and live quote values are not posted cash or booked revenue'));
});

test('Sales and HR writes publish cross-department events', () => {
  assert.ok(router.includes('await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,'));
  assert.ok(router.includes("eventType:config.event+'_status_changed'"));
  assert.ok(eventEngine.includes('workforce_(attendance_recorded|leave_balance_created'));
  assert.ok(eventEngine.includes('sales_(lead|account|contact|activity|quote|target)_created'));
  assert.ok(eventEngine.includes('workforce_(attendance_recorded|leave_balance_created|requisition_created'));
  assert.ok(eventEngine.includes('const DEPARTMENT_EVENT_ROUTES'));
  for (const department of ['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']) {
    assert.ok(eventEngine.includes(department+':'), 'missing department route '+department);
  }
  assert.ok(eventEngine.includes("finance:['sales','workforce','procurement','risk','strategy']"));
  assert.ok(eventEngine.includes("inventory:['finance','procurement','sales','operations','risk']"));
});


test('shared intelligence scopes and operational event routing cover all nine departments', () => {
  const departments=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];
  for(const department of departments)assert.ok(scopeMigration.includes("'"+department+"'"),'missing widened scope '+department);
  assert.ok(scopeMigration.includes('business_memory_entries'));
  assert.ok(scopeMigration.includes('company_operating_policies'));
  assert.ok(scopeMigration.includes('business_decision_simulations'));
  assert.ok(intelligence.includes("departmentCoverage:['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']"));
  assert.ok(intelligence.includes("const visible=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']"));
  assert.ok(router.includes("const allowed=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']"));
  assert.ok(router.includes('recordType:verified.record_type'));
});


test('memory, policy and simulation controls expose all permitted department scopes without expanding specialist-agent scope',()=>{
  assert.ok(html.includes("const allDepartmentScopes=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']"));
  assert.ok(html.includes('scopeDepartments:allDepartmentScopes'));
  assert.ok(html.includes('departments:intelligenceDepartments'),'cash-only simulations stay within native data scopes');
  assert.ok(html.includes("const intelligenceDepartments=['finance','sales','workforce']"));
  assert.ok(html.includes('intelligenceDepartments.forEach(d=>{agentButtons.appendChild'));
  assert.ok(html.includes('allDepartmentScopes.forEach(d=>memoryDepartment.add'));
});


test('six additional departments have a visible operational record list and approval-gated status updates',()=>{
  assert.ok(router.includes("router.get('/departments/:department/operational-records'"));
  assert.ok(router.includes("actionType==='department.update_record'"));
  assert.ok(html.includes('id="ai-domain-record-list"'));
  assert.ok(html.includes('async function loadDomainRecords()'));
  assert.ok(html.includes("'/api/departments/'+encodeURIComponent(department)+'/operational-records'"));
  assert.ok(html.includes("actionType:'department.update_record'"));
  assert.ok(html.includes('No record was changed yet.'));
  assert.ok(html.includes('Propose status change'));
  for(const department of ['inventory','procurement','customer_success','operations','risk','strategy'])assert.ok(html.includes(department));
});


test('verified company intelligence includes permission-filtered nine-department operational review signals',()=>{
  assert.ok(intelligence.includes('export function detectNineDepartmentDependencies'));
  assert.ok(intelligence.includes('departmentSignals'));
  assert.ok(intelligence.includes('Nine-department operational review signals'));
  assert.ok(intelligence.includes('relationship:\'review_only\''));
  assert.ok(intelligence.includes('these signals are not proof of causation'));
});


test('HR payroll workspace uses the Finance statutory payroll, net-pay and liability lifecycle',()=>{
  assert.ok(html.includes('/api/finance/payroll/runs'));
  assert.ok(html.includes('/api/finance/payroll/liabilities'));
  assert.ok(html.includes('/pay-net'));
  assert.ok(html.includes('statutoryDueDates'));
  assert.ok(html.includes('Idempotency-Key'));
  assert.ok(html.includes('Remit statutory liability'));
  assert.ok(!html.includes('/api/departments/workforce/payroll-runs'));
  assert.ok(html.includes('manually assessed income-tax TDS'));
});
