import test from 'node:test';
import assert from 'node:assert/strict';
import { eventTargets, departmentEventTargets, departmentConnectionMatrix, publishDepartmentEvent } from '../business-event-engine.js';

test('Finance invoices route verified business events to Sales, Customer and Operations',()=>{
  assert.deepEqual(eventTargets('customer_invoice'),['sales','customer_success','operations','strategy']);
  assert.deepEqual(eventTargets('customer_receipt'),['sales','customer_success','operations','strategy']);
});
test('supplier bills route verified business events to Procurement, Inventory and Operations',()=>{
  assert.deepEqual(eventTargets('supplier_bill'),['procurement','operations','risk']);
  assert.deepEqual(eventTargets('supplier_payment'),['procurement','operations','risk']);
});
test('payroll and statutory events route to Workforce and Risk',()=>{
  assert.deepEqual(eventTargets('payroll_run'),['workforce','risk','operations','strategy']);
  assert.deepEqual(eventTargets('gst_payment'),['risk','strategy']);
  assert.deepEqual(eventTargets('customer_advance'),['sales','customer_success','operations','strategy']);
  assert.deepEqual(eventTargets('supplier_advance'),['procurement','operations','risk']);
});
test('finance events route fixed assets and financing outcomes to relevant departments',()=>{
  assert.deepEqual(eventTargets('loan_received'),['strategy','risk','operations']);
  assert.deepEqual(eventTargets('investor_funding'),['strategy','risk','operations']);
  assert.deepEqual(eventTargets('owner_contribution'),['strategy','risk','operations']);
  assert.deepEqual(eventTargets('fixed_asset_purchase'),['operations','strategy','inventory']);
  assert.deepEqual(eventTargets('fixed_asset_registered'),['operations','strategy','inventory']);
  assert.deepEqual(eventTargets('fixed_asset_disposal'),['operations','strategy','inventory']);
});
test('bank statement posting is routed to Risk and Strategy',()=>{
  assert.deepEqual(eventTargets('bank_statement_line'),['strategy','risk','operations']);
});

test('inventory-coded supplier purchases always include Inventory',()=>{
  assert.ok(eventTargets('supplier_bill',{purchaseAccountCode:'1200'}).includes('inventory'));
  assert.ok(!eventTargets('supplier_bill',{purchaseAccountCode:'5100'}).includes('inventory'));
  assert.ok(!eventTargets('supplier_bill',{purchaseAccountCode:'5100'}).includes('inventory'));
});
test('unknown event types do not broadcast to unrelated departments',()=>{
  assert.deepEqual(eventTargets('unmapped_transaction'),[]);
});

test('Sales and Workforce operational changes route back to Finance',()=>{
  assert.deepEqual(departmentEventTargets('sales','opportunity_created'),['finance','customer_success','operations','workforce','inventory','strategy','risk']);
  assert.deepEqual(departmentEventTargets('sales','opportunity_updated'),['finance','customer_success','operations','workforce','inventory','strategy','risk']);
  assert.deepEqual(departmentEventTargets('workforce','employee_created'),['finance','operations','risk','sales','strategy']);
  assert.deepEqual(departmentEventTargets('workforce','leave_approved'),['finance','operations','risk','sales','strategy']);
  assert.deepEqual(departmentEventTargets('workforce','unknown'),[]);
});
test('the nine-department connection matrix exposes every department and approved Finance actions',()=>{
  const matrix=departmentConnectionMatrix();
  const departments=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];
  assert.deepEqual(Object.keys(matrix).sort(),[...departments].sort());
  for(const department of departments)assert.ok(matrix[department].length>=5,'insufficient partner coverage for '+department);
  assert.deepEqual(departmentEventTargets('finance','budget_target_updated'),matrix.finance);
  assert.deepEqual(departmentEventTargets('finance','supplier_payment_instruction_approved'),['procurement','operations','risk']);
  assert.deepEqual(departmentEventTargets('finance','unknown'),[]);
});
test('department event publishing writes one tenant-scoped outbox event and all target deliveries',async()=>{
  const calls=[];
  const client={async query(sql,values=[]){calls.push({sql,values});if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-sales-1'}],rowCount:1};return {rows:[],rowCount:1};}};
  const result=await publishDepartmentEvent(client,{companyId:'tenant-a',actorUserId:'sales-user',sourceDepartment:'sales',eventType:'opportunity_created',sourceId:'opp-1',payload:{amountMinor:120000,currency:'INR'}});
  assert.equal(result.eventId,'event-sales-1');
  assert.deepEqual(result.targets,['finance','customer_success','operations','workforce','inventory','strategy','risk']);
  assert.ok(calls[0].values.includes('tenant-a'));
  assert.ok(calls[0].values.includes('sales.opportunity_created'));
  assert.equal(calls.filter(x=>x.sql.includes('INSERT INTO business_event_deliveries')).length,7);
});
test('department event publisher suppresses duplicate source mutations',async()=>{
  let deliveryWrites=0;
  const client={async query(sql){if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[],rowCount:0};if(sql.includes('INSERT INTO business_event_deliveries'))deliveryWrites++;return {rows:[],rowCount:1};}};
  const result=await publishDepartmentEvent(client,{companyId:'tenant-a',sourceDepartment:'sales',eventType:'opportunity_created',sourceId:'opp-1',payload:{}});
  assert.equal(result,null);
  assert.equal(deliveryWrites,0);
});
