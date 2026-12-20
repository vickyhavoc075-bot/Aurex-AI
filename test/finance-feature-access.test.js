import test from 'node:test';
import assert from 'node:assert/strict';
import {financeFeatureForRequest,hasFinanceFeatureAccess} from '../finance-feature-access.js';
import { readFile } from 'node:fs/promises';

test('bank statement review and fixed-asset routes require Banking access',()=>{
  for(const path of [
    '/banking/status',
    '/banking/consents',
    '/banking/status',
    '/banking/consents',
    '/bank-statement-lines/line-1/match',
    '/bank-statement-lines/line-1/post',
    '/ledger/accounts',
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
  assert.equal(financeFeatureForRequest('/ledger/post-transaction',{transaction:{type:'unknown'}}),'finance.settings');
});
test('finance features map to their intended access keys',()=>{
  assert.equal(financeFeatureForRequest('/company-documents'),'finance.documents');
  assert.equal(financeFeatureForRequest('/clients'),'finance.clients');
  assert.equal(financeFeatureForRequest('/finance/reports'),'finance.reports');
  assert.equal(financeFeatureForRequest('/finance/cash-forecast'),'finance.charts');
  assert.equal(financeFeatureForRequest('/finance/dashboard-summary'),'finance.intelligence');
  assert.equal(financeFeatureForRequest('/finance/forecast-settings'),'finance.settings');
  assert.equal(financeFeatureForRequest('/finance/open-items'),'finance.working_capital');
  assert.equal(financeFeatureForRequest('/tax/india/returns/prepare'),'finance.working_capital');
  assert.equal(financeFeatureForRequest('/tax/india/returns/prepare'),'finance.working_capital');
  assert.equal(financeFeatureForRequest('/ai/ask'),'finance.intelligence');
  assert.equal(financeFeatureForRequest('/ledger/audit-events'),'finance.activity');
  assert.equal(financeFeatureForRequest('/departments/finance/business-events'),'finance.activity');
});
test('unmapped routes do not inherit a Finance feature permission',()=>{
  assert.equal(financeFeatureForRequest('/health'),null);
  assert.equal(financeFeatureForRequest('/auth/session'),null);
});

test('every Finance API route is covered by a server-side feature permission mapping',async()=>{
  const router=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
  const paths=[...router.matchAll(/router\.(?:get|post|put|patch|delete)\s*\(\s*['"](\/[^'"]+)/g)].map(x=>x[1]);
  const financePaths=paths.filter(path=>/^\/(?:ledger|finance|bank-statement|company-documents|budgets|fx|autonomy|ai|documents|clients|settings)(?:\/|$)/.test(path));
  assert.ok(financePaths.length>=35,'Finance route inventory should be comprehensive');
  const missing=financePaths.filter(path=>financeFeatureForRequest(path)===null);
  assert.deepEqual(missing,[]);
});

test('explicit NO overrides default basic Finance access while missing settings retain basic access',()=>{
  const departments=['finance'];
  assert.equal(hasFinanceFeatureAccess({departments,featureKey:'finance.documents',permission:undefined}),true);
  assert.equal(hasFinanceFeatureAccess({departments,featureKey:'finance.documents',permission:{allowed:1}}),true);
  assert.equal(hasFinanceFeatureAccess({departments,featureKey:'finance.documents',permission:{allowed:0}}),false);
  assert.equal(hasFinanceFeatureAccess({departments,featureKey:'finance.banking',permission:undefined}),false);
  assert.equal(hasFinanceFeatureAccess({departments:['sales'],featureKey:'finance.invoices',permission:undefined}),false);
});
