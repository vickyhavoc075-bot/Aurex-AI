import test from 'node:test';
import assert from 'node:assert/strict';
import { eventTargets } from '../business-event-engine.js';

test('Finance invoices route verified business events to Sales, Customer and Operations',()=>{
  assert.deepEqual(eventTargets('customer_invoice'),['sales','customer_success','operations']);
  assert.deepEqual(eventTargets('customer_receipt'),['sales','customer_success','operations']);
});
test('supplier bills route verified business events to Procurement, Inventory and Operations',()=>{
  assert.deepEqual(eventTargets('supplier_bill'),['procurement','operations']);
  assert.deepEqual(eventTargets('supplier_payment'),['procurement','operations']);
});
test('payroll and statutory events route to Workforce and Risk',()=>{
  assert.deepEqual(eventTargets('payroll_run'),['workforce','risk']);
  assert.deepEqual(eventTargets('gst_payment'),['risk']);
  assert.deepEqual(eventTargets('customer_advance'),['sales','customer_success','operations']);
  assert.deepEqual(eventTargets('supplier_advance'),['procurement','inventory','operations']);
});
test('finance events route fixed assets and financing outcomes to relevant departments',()=>{
  assert.deepEqual(eventTargets('loan_received'),['strategy','risk']);
  assert.deepEqual(eventTargets('investor_funding'),['strategy','risk']);
  assert.deepEqual(eventTargets('owner_contribution'),['strategy','risk']);
  assert.deepEqual(eventTargets('fixed_asset_purchase'),['operations','strategy']);
  assert.deepEqual(eventTargets('fixed_asset_disposal'),['operations','strategy']);
});
test('bank statement posting is routed to Risk and Strategy',()=>{
  assert.deepEqual(eventTargets('bank_statement_line'),['strategy','risk']);
});

test('inventory-coded supplier purchases always include Inventory',()=>{
  assert.ok(eventTargets('supplier_bill',{purchaseAccountCode:'1200'}).includes('inventory'));
  assert.ok(!eventTargets('supplier_bill',{purchaseAccountCode:'5100'}).includes('inventory'));
});
test('unknown event types do not broadcast to unrelated departments',()=>{
  assert.deepEqual(eventTargets('unmapped_transaction'),[]);
});
