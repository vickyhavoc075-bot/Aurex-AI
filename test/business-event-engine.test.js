import test from 'node:test';
import assert from 'node:assert/strict';
import { eventTargets, departmentEventTargets, departmentConnectionMatrix, publishDepartmentEvent } from '../business-event-engine.js';

test('Finance invoices route verified business events to Sales, Customer and Operations',()=>{
  assert.deepEqual(eventTargets('customer_invoice'),['sales','customer_success']);
  assert.deepEqual(eventTargets('customer_receipt'),['sales','customer_success']);
});
test('supplier bills route verified business events to Procurement, Inventory and Operations',()=>{
  assert.deepEqual(eventTargets('supplier_bill'),['procurement','operations']);
  assert.deepEqual(eventTargets('supplier_payment'),['procurement','risk']);
});
test('payroll and statutory events route to Workforce and Risk',()=>{
  assert.deepEqual(eventTargets('payroll_run'),['workforce','risk']);
  assert.deepEqual(eventTargets('payroll_statutory_payment'),['workforce','risk']);
  assert.deepEqual(eventTargets('gst_payment'),['risk']);
  assert.deepEqual(eventTargets('customer_advance'),['sales','customer_success']);
  assert.deepEqual(eventTargets('supplier_advance'),['procurement']);
});
test('finance events route fixed assets and financing outcomes to relevant departments',()=>{
  assert.deepEqual(eventTargets('loan_received'),['risk','strategy']);
  assert.deepEqual(eventTargets('investor_funding'),['strategy']);
  assert.deepEqual(eventTargets('owner_contribution'),['strategy']);
  assert.deepEqual(eventTargets('fixed_asset_purchase'),['operations','risk']);
  assert.deepEqual(eventTargets('fixed_asset_registered'),['operations','risk']);
  assert.deepEqual(eventTargets('fixed_asset_disposal'),['operations','risk']);
});
test('bank statement posting is routed to Risk and Strategy',()=>{
  assert.deepEqual(eventTargets('bank_statement_line'),['risk','operations']);
});

test('inventory-coded supplier purchases always include Inventory',()=>{
  assert.deepEqual(eventTargets('supplier_bill',{purchaseAccountCode:'1200'}),['procurement','operations','inventory']);
  assert.deepEqual(eventTargets('supplier_bill',{purchaseAccountCode:'5100'}),['procurement','operations']);
});
test('unknown event types do not broadcast to unrelated departments',()=>{
  assert.deepEqual(eventTargets('unmapped_transaction'),[]);
});

test('Sales and Workforce domain events remain targeted while all other departments support explicit routing',()=>{
  assert.deepEqual(departmentEventTargets('sales','opportunity_created'),['finance','workforce']);
  assert.deepEqual(departmentEventTargets('sales','opportunity_updated'),['finance','workforce']);
  assert.deepEqual(departmentEventTargets('sales','work_item_created'),['finance','workforce']);
  assert.deepEqual(departmentEventTargets('workforce','work_item_status_changed'),['finance','sales']);
  assert.deepEqual(departmentEventTargets('workforce','employee_created'),['finance','sales']);
  assert.deepEqual(departmentEventTargets('workforce','leave_approved'),['finance','sales']);
  assert.deepEqual(departmentEventTargets('workforce','unknown'),[]);
});
test('the nine-department connection matrix exposes explicit partner routes',()=>{
  const matrix=departmentConnectionMatrix();
  const departments=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];
  assert.deepEqual(Object.keys(matrix).sort(),[...departments].sort());
  for(const department of departments){
    assert.ok(matrix[department].length>0,'missing partner coverage for '+department);
    assert.ok(matrix[department].every(target=>departments.includes(target)&&target!==department));
  }
  assert.deepEqual(departmentEventTargets('finance','budget_target_updated'),['sales','workforce','procurement','strategy']);
  assert.deepEqual(departmentEventTargets('inventory','operational_record_created',{recordType:'stock_movement'}),['finance','sales','procurement','operations','risk']);
  assert.deepEqual(departmentEventTargets('procurement','operational_record_status_changed',{recordType:'purchase_request'}),['finance','inventory','operations']);
  assert.deepEqual(departmentEventTargets('risk','operational_record_created',{recordType:'exception'}),['finance','operations']);
  assert.deepEqual(departmentEventTargets('strategy','operational_record_created',{recordType:'initiative'}),['finance','operations','sales']);
  assert.deepEqual(departmentEventTargets('inventory','operational_record_created',{recordType:'unknown'}),[]);
  assert.deepEqual(departmentEventTargets('finance','supplier_payment_instruction_approved'),['procurement','risk']);
  assert.deepEqual(departmentEventTargets('finance','unknown'),[]);
});
test('department event publishing writes one tenant-scoped outbox event and all target deliveries',async()=>{
  const calls=[];
  const client={async query(sql,values=[]){calls.push({sql,values});if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-sales-1'}],rowCount:1};return {rows:[],rowCount:1};}};
  const result=await publishDepartmentEvent(client,{companyId:'tenant-a',actorUserId:'sales-user',sourceDepartment:'sales',eventType:'opportunity_created',sourceId:'opp-1',payload:{amountMinor:120000,currency:'INR'}});
  assert.equal(result.eventId,'event-sales-1');
  assert.deepEqual(result.targets,['finance','workforce']);
  assert.ok(calls[0].values.includes('tenant-a'));
  assert.ok(calls[0].values.includes('sales.opportunity_created'));
  assert.equal(calls.filter(x=>x.sql.includes('INSERT INTO business_event_deliveries')).length,2);
});
test('department event publisher suppresses duplicate source mutations',async()=>{
  let deliveryWrites=0;
  const client={async query(sql){if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[],rowCount:0};if(sql.includes('INSERT INTO business_event_deliveries'))deliveryWrites++;return {rows:[],rowCount:1};}};
  const result=await publishDepartmentEvent(client,{companyId:'tenant-a',sourceDepartment:'sales',eventType:'opportunity_created',sourceId:'opp-1',payload:{}});
  assert.equal(result,null);
  assert.equal(deliveryWrites,0);
});


test('generic department record events publish only the mapped tenant-scoped deliveries',async()=>{
  const calls=[];
  const client={async query(sql,values=[]){
    calls.push({sql,values});
    if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-inventory-1'}],rowCount:1};
    return {rows:[],rowCount:1};
  }};
  const result=await publishDepartmentEvent(client,{
    companyId:'tenant-a',sourceDepartment:'inventory',eventType:'operational_record_created',
    sourceId:'stock-move-1',payload:{recordType:'stock_movement',title:'Stock movement'}
  });
  assert.deepEqual(result.targets,['finance','sales','procurement','operations','risk']);
  assert.equal(calls.filter(item=>item.sql.includes('INSERT INTO business_event_deliveries')).length,5);
  assert.ok(calls.every(item=>!item.values.includes('tenant-b')));
  const outbox=calls.find(item=>item.sql.includes('INSERT INTO business_event_outbox'));
  assert.ok(outbox.values.includes('tenant-a'));
  assert.ok(outbox.values.includes('inventory.operational_record_created'));
});
