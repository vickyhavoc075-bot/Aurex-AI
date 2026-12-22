import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createPostgresRouter } from '../routes/postgres-router.js';

const routerSource=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const foundation=await readFile(new URL('../db/migrations/0024_business_intelligence_foundation.sql',import.meta.url),'utf8');
const payroll=await readFile(new URL('../db/migrations/0025_payroll_delivery_and_workflow_reliability.sql',import.meta.url),'utf8');
const workflowTypes=await readFile(new URL('../db/migrations/0028_nine_department_workflow_types.sql',import.meta.url),'utf8');

test('PostgreSQL router exposes policies, business memory, simulations and specialist agents',()=>{
  const router=createPostgresRouter({db:{query:async()=>({rows:[],rowCount:0}),transaction:async fn=>fn({query:async()=>({rows:[],rowCount:0})})},accessGateEnabled:true,documentStorage:{upload:async()=>({key:'k'}),download:async()=>Buffer.alloc(0),remove:async()=>{}}});
  const paths=router.stack.filter(layer=>layer.route).map(layer=>layer.route.path);
  for(const path of ['/ai/company-policies','/ai/company-policies/:id/activate','/ai/business-memory','/ai/decision-simulations','/ai/department-agents/:department/run','/departments/sales/delivery-capacity-check','/departments/sales/delivery-commitments','/departments/sales/delivery-commitments/:id/approve','/departments/workforce/shifts','/departments/workforce/leave-requests','/departments/workforce/leave-requests/:id/review','/departments/workforce/capacity-forecasts','/departments/workforce/employees/:employeeId/documents','/departments/workforce/employee-documents/:id/download','/departments/workforce/payroll-runs','/departments/workforce/payroll-runs/:id/approve','/departments/workforce/payroll-runs/:id/post','/departments/workforce/payroll-runs/:id/reconcile','/ai/workflows/:id/steps/:stepId/retry'])assert.ok(paths.includes(path),'missing route '+path);
});
test('shared intelligence persistence is tenant scoped and carries evidence and permissions',()=>{
  for(const table of ['business_memory_entries','company_operating_policies','business_decision_simulations','department_agent_runs','hr_employee_documents','hr_shift_assignments','hr_capacity_forecasts'])assert.match(foundation,new RegExp('CREATE TABLE IF NOT EXISTS '+table));
  assert.match(foundation,/visibility_departments text\[\]/);
  assert.match(foundation,/FOREIGN KEY\(created_by,company_id\) REFERENCES app_users\(id,company_id\)/);
});
test('payroll, delivery capacity and retry evidence have database constraints',()=>{
  for(const table of ['hr_payroll_runs','hr_payroll_items','sales_delivery_commitments','business_workflow_step_attempts'])assert.match(payroll,new RegExp('CREATE TABLE IF NOT EXISTS '+table));
  assert.match(payroll,/FOREIGN KEY\(employee_id,company_id\) REFERENCES hr_employees\(id,company_id\)/);
  assert.match(payroll,/FOREIGN KEY\(finance_journal_entry_id,company_id\) REFERENCES journal_entries\(id,company_id\)/);
  assert.match(payroll,/UNIQUE\(step_id,attempt_no\)/);
});
test('sensitive actions call the company policy evaluator and HR documents require explicit permission',()=>{
  assert.match(routerSource,/async function enforceCompanyPolicy/);
  assert.match(routerSource,/enforceCompanyPolicy\(db,req,\{department:'finance',action:'finance\.ledger\.post'/);
  assert.match(routerSource,/sensitiveHrRecordsAccess=requireFeaturePermission\('hr\.personnel_records'\)/);
  assert.match(routerSource,/workflow\.step\.retry/);
  assert.match(routerSource,/business_memory\.create/);
  assert.match(routerSource,/decision_simulation\.run/);
  assert.match(routerSource,/department_agent\.run/);
  assert.match(routerSource,/finance\.payroll\.reconcile/);
  assert.match(routerSource,/transaction:\{id:row\.id,type:'payroll'/);
  assert.match(routerSource,/workforce\.employee_document\.upload/);
  assert.match(routerSource,/workforce\.employee_document\.download/);
  assert.match(routerSource,/verification_json=NULL,completed_by=NULL,completed_at=NULL,verified_at=NULL/);
});


test('approval-gated coordinated workflow templates cover all nine departments',()=>{
  const templates=[
    'inventory_procurement_replenishment_review',
    'customer_success_sales_followup_review',
    'operations_workforce_capacity_review',
    'risk_finance_control_review',
    'strategy_execution_alignment_review'
  ];
  for(const type of templates){
    assert.ok(routerSource.includes(type),'missing workflow template '+type);
    assert.ok(html.includes('value="'+type+'"'),'missing workflow UI option '+type);
    assert.ok(workflowTypes.includes("'"+type+"'"),'missing database workflow type '+type);
  }
  assert.ok(routerSource.includes("context.crossDepartment?.departmentSignals"));
  assert.ok(routerSource.includes("signal.departments||[]"));
  for(const sourceSignal of templates)assert.ok(routerSource.includes("workflow.source_signal==='"+sourceSignal+"'"),'missing approval-time signal revalidation '+sourceSignal);
  assert.ok(html.includes('const workflowDefinitions=['));
});
