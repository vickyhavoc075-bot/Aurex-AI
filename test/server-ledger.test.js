import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';


const dbPath = '/tmp/aurex-ledger-integration-' + process.pid + '.sqlite';
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.rmSync(dbPath + suffix, { force: true }); } catch {}
}
process.env.DB_PATH = dbPath;
const legacyDb = new Database(dbPath);
legacyDb.exec(`CREATE TABLE ledger_accounts (
  company_id TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK(account_type IN ('asset','contra_asset','liability','equity','income','expense')),
  normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  PRIMARY KEY(company_id,code)
);
INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES('demo-company','1000','Legacy cash account','asset','debit');`);
legacyDb.close();
process.env.PORT = '0';
process.env.NODE_ENV = 'test';
delete process.env.AUREX_ACCESS_USERNAME;
delete process.env.AUREX_ACCESS_PASSWORD;
process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET = 'aurex-integration-platform-bootstrap-secret-2026';

const { server, db } = await import('../server.js');
await new Promise(resolve => server.listening ? resolve() : server.once('listening', resolve));
const baseUrl = 'http://127.0.0.1:' + server.address().port;

// Exercise the real employee authentication flow in integration tests. Never bypass
// the production session or CSRF middleware just to reach financial endpoints.
const bootstrap = await fetch(baseUrl + '/api/auth/bootstrap-admin', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'aurex-integration@example.test',
    password: 'Aurex-Integration-Password-2026!',
    companyName: 'AUREX Integration Test'
  })
});
assert.equal(bootstrap.status, 201, await bootstrap.clone().text());
const login = await fetch(baseUrl + '/api/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'aurex-integration@example.test',
    password: 'Aurex-Integration-Password-2026!'
  })
});
assert.equal(login.status, 200, await login.clone().text());
const loginData = await login.json();
const sessionCookie = String(login.headers.get('set-cookie') || '').split(';')[0];
assert.ok(sessionCookie.startsWith('aurex_session='), 'login must issue an HttpOnly employee session');
assert.ok(loginData.csrfToken, 'login must issue a CSRF token');
// Keep the integration fixture on the legacy tenant whose opening account was
// deliberately created above, while still authenticating through the real login route.
db.prepare("UPDATE app_users SET company_id='demo-company' WHERE id=?").run(loginData.user.id);
async function apiFetch(path, options = {}) {
  const headers = {
    ...(options.headers || {}),
    Cookie: sessionCookie,
    'X-AUREX-CSRF': loginData.csrfToken,
    Origin: baseUrl
  };
  return fetch(baseUrl + path, { ...options, headers });
}

const developerBootstrap = await fetch(baseUrl + '/api/auth/bootstrap-developer', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-AUREX-Platform-Bootstrap': process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET },
  body: JSON.stringify({ email: 'aurex-platform@example.test', password: 'Aurex-Platform-Password-2026!' })
});
assert.equal(developerBootstrap.status, 201, await developerBootstrap.clone().text());
const developerLogin = await fetch(baseUrl + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'aurex-platform@example.test', password: 'Aurex-Platform-Password-2026!' })
});
assert.equal(developerLogin.status, 200, await developerLogin.clone().text());
const developerSession = await developerLogin.json();
const developerCookie = String(developerLogin.headers.get('set-cookie') || '').split(';')[0];
async function developerFetch(path, options = {}) {
  return fetch(baseUrl + path, {
    ...options,
    headers: { ...(options.headers || {}), Cookie: developerCookie, 'X-AUREX-CSRF': developerSession.csrfToken, Origin: baseUrl }
  });
}
const secondCompanyResponse = await developerFetch('/api/platform/companies', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    name: 'AUREX Second Tenant',
    adminEmail: 'aurex-second-tenant@example.test',
    adminPassword: 'Aurex-Second-Tenant-Password-2026!'
  })
});
assert.equal(secondCompanyResponse.status, 201, await secondCompanyResponse.clone().text());
const secondCompany = await secondCompanyResponse.json();
const secondTenantLogin = await fetch(baseUrl + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'aurex-second-tenant@example.test', password: 'Aurex-Second-Tenant-Password-2026!' })
});
assert.equal(secondTenantLogin.status, 200, await secondTenantLogin.clone().text());
const secondTenantSession = await secondTenantLogin.json();
const secondTenantCookie = String(secondTenantLogin.headers.get('set-cookie') || '').split(';')[0];
async function secondTenantFetch(path, options = {}) {
  return fetch(baseUrl + path, {
    ...options,
    headers: { ...(options.headers || {}), Cookie: secondTenantCookie, 'X-AUREX-CSRF': secondTenantSession.csrfToken, Origin: baseUrl }
  });
}
assert.deepEqual(db.prepare("SELECT name,account_type FROM ledger_accounts WHERE company_id='demo-company' AND code='1000'").get(),{name:'Legacy cash account',account_type:'asset'});
assert.equal(db.prepare("SELECT account_type FROM ledger_accounts WHERE company_id='demo-company' AND code='4050'").get()?.account_type,'contra_income');

test('SQLite creates the tenant-scoped Finance lifecycle tables and integrity constraints',()=>{
  const expected=['payroll_runs','payroll_run_lines','payroll_statutory_liabilities','payroll_statutory_payments',
    'payroll_statutory_liabilities','payroll_statutory_payments','payroll_net_payments',
    'fixed_asset_depreciation_runs','finance_loans','finance_loan_installments','finance_fx_revaluations',
    'finance_credit_debit_notes','recurring_finance_documents','recurring_finance_document_runs',
    'accounting_periods','finance_idempotency_keys','finance_recovery_operations','finance_backup_restore_drills'];
  const present=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
  for(const table of expected)assert.ok(present.has(table),'missing SQLite lifecycle table '+table);
  assert.ok(db.prepare('PRAGMA foreign_key_list(payroll_run_lines)').all().some(row=>row.table==='payroll_runs'));
  assert.ok(db.prepare('PRAGMA foreign_key_list(fixed_asset_depreciation_runs)').all().some(row=>row.table==='fixed_assets'));
  assert.ok(db.prepare('PRAGMA foreign_key_list(finance_loan_installments)').all().some(row=>row.table==='finance_loans'));
  assert.ok(db.prepare('PRAGMA index_list(recurring_finance_document_runs)').all().length>0);
  const settlementColumns=new Set(db.prepare('PRAGMA table_info(ledger_settlements)').all().map(row=>row.name));
  assert.ok(settlementColumns.has('realized_fx_minor'));
  assert.ok(settlementColumns.has('realized_fx_direction'));
});


after(async () => {
  await new Promise(resolve => server.close(resolve));
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(dbPath + suffix, { force: true }); } catch {}
  }
});

async function post(transaction) {
  const response = await apiFetch('/api/ledger/post-transaction', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transaction: { date: '2026-12-12', currency: 'INR', ...transaction } })
  });
  return { status: response.status, data: await response.json() };
}

test('Finance ledger data is isolated between independently provisioned company tenants', async () => {
  const emptyLedger = await secondTenantFetch('/api/ledger/journals');
  assert.equal(emptyLedger.status, 200);
  assert.equal((await emptyLedger.json()).journals.length, 0, 'a new company must not inherit another tenant ledger');

  const invoice = await secondTenantFetch('/api/ledger/post-transaction', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transaction: {
      id: 'tenant-two-invoice', type: 'sales', party: 'Tenant Two Customer',
      amount: 100, reference: 'TENANT-TWO-001', status: 'pending',
      date: '2026-12-12', dueDate: '2026-12-20', expectedDate: '2026-12-20', currency: 'INR'
    } })
  });
  assert.equal(invoice.status, 201, await invoice.clone().text());
  const tenantTwoLedger = await secondTenantFetch('/api/ledger/journals');
  assert.equal(tenantTwoLedger.status, 200);
  assert.ok((await tenantTwoLedger.json()).journals.some(row => row.source_id === 'tenant-two-invoice'));

  const tenantOneLedger = await apiFetch('/api/ledger/journals');
  assert.equal(tenantOneLedger.status, 200);
  assert.equal((await tenantOneLedger.json()).journals.some(row => row.source_id === 'tenant-two-invoice'), false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE company_id='demo-company' AND source_id='tenant-two-invoice'").get().n, 0);
  assert.ok(secondCompany.companyId);
});

test('server enforces refund, loan, GST, TDS and tax settlement controls end to end', async () => {
  let unbalancedOpening=await apiFetch('/api/ledger/opening-balances',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({date:'2026-12-01',lines:[{accountCode:'1000',debit:100},{accountCode:'3000',credit:90}]})
  });
  assert.equal(unbalancedOpening.status,400,'unbalanced opening balances must be rejected');
  let invalidOpeningDate=await apiFetch('/api/ledger/opening-balances',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({date:'2026-02-30',lines:[{accountCode:'1000',debit:100},{accountCode:'3000',credit:100}]})
  });
  assert.equal(invalidOpeningDate.status,400,'invalid calendar dates must be rejected');
  let opening = await apiFetch('/api/ledger/opening-balances', {
    method:'POST', headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({date:'2026-12-01',lines:[
      {accountCode:'1000',debit:5000},
      {accountCode:'1010',debit:1000},
      {accountCode:'3000',credit:6000}
    ]})
  });
  assert.equal(opening.status,201,await opening.clone().text());
  const openingData=await opening.json();
  assert.equal(openingData.totalDebitMinor,600000);
  assert.equal(openingData.totalCreditMinor,600000);
  let invalidOpening=await apiFetch('/api/ledger/opening-balances',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({date:'2026-12-01',lines:[{accountCode:'1000',debit:100},{accountCode:'3000',credit:90}]})
  });
  assert.equal(invalidOpening.status,409,'opening balances cannot be posted twice');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='opening_balances_posted'").get().n,1);

  let mismatch=await apiFetch('/api/ledger/reconcile-bank',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({accountCode:'1010',statementStart:'2026-12-02',statementEnd:'2026-12-10',statementClosingBalance:1001,matchedEntries:[]})
  });
  assert.equal(mismatch.status,409,'bank statement closing balance must reconcile to book balance');
  let openingRecon=await apiFetch('/api/ledger/reconcile-bank',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({accountCode:'1010',statementStart:'2026-12-02',statementEnd:'2026-12-10',statementClosingBalance:1000,matchedEntries:[]})
  });
  assert.equal(openingRecon.status,201,await openingRecon.clone().text());
  let result = await post({ id:'int-capital', type:'investor', party:'Integration Owner', amount:5000, cashAccountCode:'1010', status:'completed' });
  assert.equal(result.status, 201);
  const journalsResponse=await apiFetch('/api/ledger/journals');
  const journalRows=(await journalsResponse.json()).journals;
  const capitalJournalId=journalRows.find(row=>row.source_id==='int-capital')?.id;
  assert.ok(capitalJournalId,'capital funding journal should be available for bank matching');
  let capitalRecon=await apiFetch('/api/ledger/reconcile-bank',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({accountCode:'1010',statementStart:'2026-12-11',statementEnd:'2026-12-12',statementClosingBalance:6000,matchedEntries:[{journalEntryId:capitalJournalId,statementAmount:5000}]})
  });
  assert.equal(capitalRecon.status,201,await capitalRecon.clone().text());
  const duplicateRecon=await apiFetch('/api/ledger/reconcile-bank',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({accountCode:'1010',statementStart:'2026-12-11',statementEnd:'2026-12-12',statementClosingBalance:6000,matchedEntries:[{journalEntryId:capitalJournalId,statementAmount:5000}]})
  });
  assert.equal(duplicateRecon.status,400,'a journal entry cannot be reconciled twice');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM bank_reconciliations WHERE status='reconciled'").get().n,2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='bank_reconciliation_completed'").get().n,2);

  result = await post({ id:'int-customer-invoice', type:'sales', party:'Customer Integration', amount:1180, taxAmount:180, gstType:'intra', reference:'INT-C-001', status:'pending' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-customer-receipt', type:'received', party:'Customer Integration', amount:1180, reference:'INT-C-001', status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-customer-refund', type:'refund-out', party:'Customer Integration', amount:1180, taxAmount:180, gstType:'intra', reference:'INT-C-001', status:'completed' });
  assert.equal(result.status, 201, JSON.stringify(result));
  result = await post({ id:'int-customer-overrefund', type:'refund-out', party:'Customer Integration', amount:1, reference:'INT-C-001', status:'completed' });
  assert.equal(result.status, 409);

  result = await post({ id:'int-tds-customer-invoice', type:'sales', party:'Customer TDS', amount:1180, taxAmount:180, gstType:'intra', reference:'INT-C-TDS', status:'pending' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-tds-customer-receipt', type:'received', party:'Customer TDS', amount:1180, tdsAmount:180, tdsSection:'194C', reference:'INT-C-TDS', status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-tds-customer-overrefund', type:'refund-out', party:'Customer TDS', amount:1001, taxAmount:180, gstType:'intra', reference:'INT-C-TDS', status:'completed' });
  assert.equal(result.status, 409, 'customer refund cannot exceed net cash received after TDS');
  assert.match(result.data.error,/cash actually received/i);

  result = await post({ id:'int-supplier-bill', type:'purchase', party:'Supplier Integration', amount:1180, taxAmount:180, gstType:'inter', taxTreatment:'recoverable', purchaseAccountCode:'5100', reference:'INT-S-001', status:'pending' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-supplier-payment', type:'paid', party:'Supplier Integration', amount:1180, tdsAmount:180, tdsSection:'194C', reference:'INT-S-001', status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-supplier-overrefund', type:'refund-in', party:'Supplier Integration', amount:1180, taxAmount:180, gstType:'inter', taxTreatment:'recoverable', refundAccountCode:'5100', reference:'INT-S-001', status:'completed' });
  assert.equal(result.status, 409, 'supplier refund cannot exceed net cash actually paid after TDS');
  result = await post({ id:'int-supplier-refund', type:'refund-in', party:'Supplier Integration', amount:1000, taxAmount:180, gstType:'inter', taxTreatment:'recoverable', refundAccountCode:'5100', reference:'INT-S-001', status:'completed' });
  assert.equal(result.status, 201);

  result = await post({ id:'int-tds-deposit', type:'tds-paid', party:'Income Tax Department', amount:180, status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-tds-overdeposit', type:'tds-paid', party:'Income Tax Department', amount:1, status:'completed' });
  assert.equal(result.status, 409);

  result = await post({ id:'int-gst-sale', type:'sales', party:'GST Customer', amount:1180, taxAmount:180, gstType:'inter', reference:'INT-GST-SALE', status:'pending' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-gst-purchase', type:'purchase', party:'GST Supplier', amount:1180, taxAmount:180, gstType:'inter', taxTreatment:'recoverable', purchaseAccountCode:'5100', reference:'INT-GST-BILL', status:'pending' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-gst-settlement', type:'gst-paid', party:'GST Authority', amount:180, gstOutputAccountCode:'2130', gstInputAccountCode:'1430', gstCreditUsed:80, status:'completed' });
  assert.equal(result.status, 201);

  result = await post({ id:'int-tax-liability', type:'tax', party:'Tax Authority', amount:100, reference:'INT-TAX-2026-12', status:'pending' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-tax-payment', type:'tax-paid', party:'Tax Authority', amount:100, reference:'INT-TAX-2026-12', status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-tax-overpayment', type:'tax-paid', party:'Tax Authority', amount:1, reference:'INT-TAX-2026-12', status:'completed' });
  assert.equal(result.status, 409);

  result = await post({ id:'int-loan-received', type:'loan-in', party:'Integration Bank', amount:1000, status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-loan-repayment', type:'loan-out', party:'Integration Bank', amount:500, interestAmount:50, status:'completed' });
  assert.equal(result.status, 201);
  result = await post({ id:'int-loan-overpayment', type:'loan-out', party:'Integration Bank', amount:651, interestAmount:50, status:'completed' });
  assert.equal(result.status, 409);

  const trial = await apiFetch('/api/ledger/trial-balance');
  const trialData = await trial.json();
  assert.equal(trial.status, 200);
  assert.equal(trialData.balanced, true);
  assert.equal(trialData.totalDebits, trialData.totalCredits);
  const postedCount=db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type<>'opening_balance'").get().n;
  const auditedCount=db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='journal_posted'").get().n;
  assert.equal(auditedCount,postedCount,'every posted journal must have an audit event');
});


test('fixed asset register posts depreciation with residual-value and audit controls', async () => {
  const purchase=await post({id:'int-fixed-asset-purchase',type:'asset-buy',party:'Asset Vendor',amount:1000,cashAccountCode:'1010',status:'completed',reference:'FA-INV-001'});
  assert.equal(purchase.status,201,JSON.stringify(purchase));
  const journalRows=(await (await apiFetch('/api/ledger/journals')).json()).journals;
  const acquisition=journalRows.find(row=>row.source_id==='int-fixed-asset-purchase');
  assert.ok(acquisition);
  const registration=await apiFetch('/api/ledger/fixed-assets',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({acquisitionJournalId:acquisition.id,asset:{
      name:'Office laptop',reference:'FA-LAPTOP-001',cost:1000,residualValue:100,
      usefulLifeMonths:36,method:'straight_line',acquisitionDate:'2026-12-12',inServiceDate:'2026-12-15'
    }})
  });
  assert.equal(registration.status,201,await registration.clone().text());
  const assetId=(await registration.json()).assetId;
  const beforeService=await apiFetch('/api/ledger/fixed-assets/'+assetId+'/depreciate',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({throughDate:'2026-12-14'})
  });
  assert.equal(beforeService.status,400);
  const depreciation=await apiFetch('/api/ledger/fixed-assets/'+assetId+'/depreciate',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({throughDate:'2027-02-28'})
  });
  assert.equal(depreciation.status,201,await depreciation.clone().text());
  const depData=await depreciation.json();
  assert.equal(depData.depreciationMinor,7500);
  assert.equal(depData.accumulatedDepreciationMinor,7500);
  const duplicate=await apiFetch('/api/ledger/fixed-assets/'+assetId+'/depreciate',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({throughDate:'2027-02-28'})
  });
  assert.equal(duplicate.status,409);
  const assets=await (await apiFetch('/api/ledger/fixed-assets')).json();
  assert.equal(assets.assets.length,1);
  assert.equal(assets.assets[0].accumulated_depreciation_minor,7500);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='fixed_asset_registered'").get().n,1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='fixed_asset_depreciation_posted'").get().n,1);
});


test('supplier advances are recorded as assets and applied against matching bills without a second cash payment', async () => {
  let result=await post({id:'int-advance-bill',type:'purchase',party:'Advance Supplier',amount:500,reference:'ADV-BILL-001',purchaseAccountCode:'5100',status:'pending'});
  assert.equal(result.status,201,JSON.stringify(result));
  result=await post({id:'int-supplier-advance',type:'supplier-advance',party:'Advance Supplier',amount:100,reference:'ADV-PREPAY-001',cashAccountCode:'1010',status:'completed'});
  assert.equal(result.status,201,JSON.stringify(result));
  const apply=await apiFetch('/api/ledger/apply-supplier-advance',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({party:'Advance Supplier',advanceReference:'ADV-PREPAY-001',billReference:'ADV-BILL-001',amount:100,date:'2026-12-12'})
  });
  assert.equal(apply.status,201,await apply.clone().text());
  const applied=await apply.json();
  assert.equal(applied.remainingAdvanceMinor,0);
  assert.equal(applied.remainingBillMinor,40000);
  const overApply=await apiFetch('/api/ledger/apply-supplier-advance',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({party:'Advance Supplier',advanceReference:'ADV-PREPAY-001',billReference:'ADV-BILL-001',amount:1,date:'2026-12-12'})
  });
  assert.equal(overApply.status,409);
  const advanceBalance=db.prepare("SELECT SUM(debit_minor-credit_minor) AS amount FROM journal_lines WHERE company_id='demo-company' AND account_code='1300'").get().amount;
  assert.equal(advanceBalance,0);
  const payableBalance=db.prepare(`SELECT SUM(l.credit_minor-l.debit_minor) AS amount FROM journal_lines l
    WHERE l.company_id='demo-company' AND l.account_code='2000'
      AND l.journal_entry_id IN (SELECT id FROM journal_entries WHERE source_id='int-advance-bill' OR source_type='supplier_advance_application')`).get().amount;
  assert.equal(payableBalance,40000);
  const applicationJournal=db.prepare("SELECT id FROM journal_entries WHERE source_type='supplier_advance_application'").get().id;
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_lines WHERE journal_entry_id=? AND account_code IN ('1000','1010','1020')").get(applicationJournal).n,0,'applying an advance must not create a second cash movement');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='supplier_advance_applied'").get().n,1);
});


test('customer advances remain liabilities until applied against earned sales invoices', async () => {
  let result=await post({id:'int-customer-advance-invoice',type:'sales',party:'Advance Customer',amount:300,reference:'ADV-CUST-INV-001',status:'pending'});
  assert.equal(result.status,201,JSON.stringify(result));
  result=await post({id:'int-customer-advance-receipt',type:'advance',party:'Advance Customer',amount:100,reference:'ADV-CUST-PREPAY-001',cashAccountCode:'1010',status:'completed'});
  assert.equal(result.status,201,JSON.stringify(result));
  const apply=await apiFetch('/api/ledger/apply-customer-advance',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({party:'Advance Customer',advanceReference:'ADV-CUST-PREPAY-001',invoiceReference:'ADV-CUST-INV-001',amount:100,date:'2026-12-12'})
  });
  assert.equal(apply.status,201,await apply.clone().text());
  const applied=await apply.json();
  assert.equal(applied.remainingAdvanceMinor,0);
  assert.equal(applied.remainingInvoiceMinor,20000);
  const overApply=await apiFetch('/api/ledger/apply-customer-advance',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':baseUrl},
    body:JSON.stringify({party:'Advance Customer',advanceReference:'ADV-CUST-PREPAY-001',invoiceReference:'ADV-CUST-INV-001',amount:1,date:'2026-12-12'})
  });
  assert.equal(overApply.status,409);
  const invoiceJournal=db.prepare("SELECT id FROM journal_entries WHERE source_id='int-customer-advance-invoice'").get().id;
  const applicationJournal=db.prepare("SELECT id FROM journal_entries WHERE source_type='customer_advance_application'").get().id;
  const invoiceRemaining=db.prepare("SELECT SUM(debit_minor-credit_minor) AS amount FROM journal_lines WHERE journal_entry_id IN (?,?) AND account_code='1100'").get(invoiceJournal,applicationJournal).amount;
  assert.equal(invoiceRemaining,20000);
  const advanceLiability=db.prepare("SELECT SUM(credit_minor-debit_minor) AS amount FROM journal_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type IN ('customer_advance','customer_advance_application')) AND account_code='2200'").get().amount;
  assert.equal(advanceLiability,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_audit_events WHERE event_type='customer_advance_applied'").get().n,1);
});


test('audit history endpoint returns traceable company ledger events', async () => {
  const response=await apiFetch('/api/ledger/audit-events');
  assert.equal(response.status,200);
  const data=await response.json();
  assert.ok(Array.isArray(data.events));
  assert.ok(data.events.length>0);
  assert.ok(data.events.some(event=>event.event_type==='supplier_advance_applied'));
  assert.ok(data.events.some(event=>event.event_type==='customer_advance_applied'));

  const auditId=db.prepare("SELECT id FROM ledger_audit_events ORDER BY id DESC LIMIT 1").get().id;
  assert.throws(
    ()=>db.prepare("UPDATE ledger_audit_events SET details_json='{}' WHERE id=?").run(auditId),
    /append-only/
  );
  assert.throws(
    ()=>db.prepare("DELETE FROM ledger_audit_events WHERE id=?").run(auditId),
    /append-only/
  );
});


test('server fixed-asset depreciation converts minor units using ISO currency precision',()=>{
  const source=fs.readFileSync(new URL('../server.js',import.meta.url),'utf8');
  assert.ok(source.includes("new Intl.NumberFormat('en',{style:'currency',currency:company.base_currency}).resolvedOptions().maximumFractionDigits"));
  assert.ok(!source.includes("new Map([['BHD',3],['IQD',3],['JOD',3],['KWD',3]"));
});
