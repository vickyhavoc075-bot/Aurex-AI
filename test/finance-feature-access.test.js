import test from 'node:test';
import assert from 'node:assert/strict';
import {financeFeatureForRequest} from '../finance-feature-access.js';

test('bank statement review routes require the Banking feature',()=>{
  assert.equal(financeFeatureForRequest('/bank-statement-lines/line-1/match'),'finance.banking');
  assert.equal(financeFeatureForRequest('/bank-statement-imports/import-1/reconcile'),'finance.banking');
  assert.equal(financeFeatureForRequest('/ledger/reconcile-bank'),'finance.banking');
});
test('transaction posting uses the permission for the actual transaction class',()=>{
  for(const type of ['sales','purchase','tax'])assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type}}),'finance.invoices');
  for(const type of ['received','paid','tax-paid','loan-in','loan-out','transfer','adjustment'])assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type}}),'finance.banking');
});
test('finance features map to their intended access keys',()=>{
  assert.equal(financeFeatureForRequest('/company-documents'),'finance.documents');
  assert.equal(financeFeatureForRequest('/clients'),'finance.clients');
  assert.equal(financeFeatureForRequest('/finance/reports'),'finance.reports');
  assert.equal(financeFeatureForRequest('/finance/forecast-settings'),'finance.settings');
  assert.equal(financeFeatureForRequest('/finance/open-items'),'finance.working_capital');
  assert.equal(financeFeatureForRequest('/ai/ask'),'finance.intelligence');
  assert.equal(financeFeatureForRequest('/ledger/audit-events'),'finance.activity');
});
test('unmapped routes do not inherit a Finance feature permission',()=>{
  assert.equal(financeFeatureForRequest('/health'),null);
  assert.equal(financeFeatureForRequest('/auth/session'),null);
});
