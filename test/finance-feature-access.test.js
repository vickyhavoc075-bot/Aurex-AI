import test from 'node:test';
import assert from 'node:assert/strict';
import {financeFeatureForRequest} from '../finance-feature-access.js';

test('bank statement review and fixed-asset routes require Banking access',()=>{
  for(const path of [
    '/bank-statement-lines/line-1/match',\n    '/bank-statement-lines/line-1/post',\n    '/ledger/accounts',
    '/bank-statement-imports/import-1/reconcile',
    '/ledger/reconcile-bank',
    '/ledger/opening-balances',
    '/ledger/fixed-assets',
    '/ledger/fixed-assets/asset-1/depreciate'
  ])assert.equal(financeFeatureForRequest(path),'finance.banking',path);
});
test('transaction posting uses the permission for the actual transaction class',()=>{
  for(const type of ['sales','purchase'])assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type}}),'finance.invoices');
  assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type:'tax'}}),'finance.working_capital');
  for(const type of ['received','paid','tax-paid','tds-paid','gst-paid','payroll','payroll-settlement','loan-in','loan-out','transfer','adjustment','supplier-advance','advance','investor','capital','income','asset-buy','refund-out','refund-in','investment','asset-sale']) {
    assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type}}),'finance.banking',type);
  }
  assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type:'unknown'}}),'finance.overview');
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
