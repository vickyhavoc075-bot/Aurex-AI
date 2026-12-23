import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const workspace = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
const financeLayout = await readFile(new URL('../public/aurex-finance-layout.js', import.meta.url), 'utf8');

test('all inline browser scripts parse before deployment', () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 3, 'expected the app scripts to be present');
  scripts.forEach((match, index) => {
    assert.doesNotThrow(() => new Function(match[1]), 'inline script ' + (index + 1) + ' must parse');
  });
  assert.doesNotThrow(() => new Function(workspace), 'workspace script must parse');
  assert.doesNotThrow(() => new Function(financeLayout), 'Finance layout script must parse');
});

test('Finance payroll lifecycle UI exposes employee drafts, approvals and payment recording',()=>{
  assert.match(financeLayout,/data-payroll-employee-rows/);
  assert.match(financeLayout,/data-add-employee/);
  assert.match(financeLayout,/finance\/payroll\/runs/);
  assert.match(financeLayout,/finance\/payroll\/liabilities/);
  assert.match(financeLayout,/Idempotency-Key/);
  assert.match(financeLayout,/This does not initiate a bank transfer/);
  assert.match(financeLayout,/finance\/periods/);
  assert.match(financeLayout,/finance\/fx\/revalue/);
  assert.match(financeLayout,/evidenceReference/);
  assert.match(financeLayout,/finance\/recurring/);
  assert.match(financeLayout,/finance\/loans/);
  assert.match(financeLayout,/finance\/notes/);
  assert.match(financeLayout,/esiCoverageContinues/);
  assert.match(financeLayout,/dailyWageMinor/);
  assert.match(financeLayout,/ESI daily wages/);
  assert.match(financeLayout,/Record confirmed installment payment/);
});

test('employee login and first-company workspace setup are available', () => {
  assert.match(html, /<body class="demo-locked">/);
  assert.match(html, /<div id="demo-login">/);
  assert.match(html, /id="demo-login-form"/);
  assert.match(html, /id="demo-login-company-wrap"/);
  assert.match(html, /id="demo-login-toggle"/);
  assert.match(html, /\/api\/auth\/bootstrap-admin/);
  assert.match(html, /\/api\/auth\/login/);
  assert.match(html, /\/api\/account\/users/);
  assert.doesNotMatch(html, /\/api\/auth\/create-account/);
  assert.match(html, /Your company workspace has been created/);
  assert.doesNotMatch(html, /email:'demo@aurex\.ai',password:'AurexDemo@2026'/);
});

test('dashboard value and forecast containers exist', () => {
  assert.match(html, /id="kpis"/);
  assert.match(html, /id="chart"/);
  assert.match(html, /function render\(\)/);
  assert.match(html, /function chart\(f\)/);
});

test('company uploads use the current category-based inputs', () => {
  assert.match(html, /id="upload-'\+cat\.id\+'"/);
  assert.doesNotMatch(html, /company-file-input/);
});

test('document intelligence accepts supported office formats', () => {
  assert.ok(html.includes('.xlsx,.docx,.csv'));
  assert.ok(html.includes("xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'"));
  assert.ok(html.includes("docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'"));
  assert.ok(html.includes("csv:'text/csv'"));
  assert.ok(html.includes("file.type!=='application/octet-stream'"));
  assert.ok(html.includes('Please use PDF, JPG, PNG, WEBP, XLSX, DOCX or CSV'));
});

test('Finance document APIs handle rate limits and non-JSON responses safely', () => {
  assert.match(html, /async function readFinanceApiResponse/);
  assert.match(html, /window\.readFinanceApiResponse=readFinanceApiResponse/);
  assert.ok(html.includes("window.readFinanceApiResponse(response,'Document extraction failed."));
  assert.match(html, /response\.status===429/);
  assert.match(html, /readFinanceApiResponse\(response,'Document extraction failed\.'/);
  assert.match(html, /readFinanceApiResponse\(response,'Document upload failed\.'/);
  assert.match(html, /readFinanceApiResponse\(ledgerResponse,'Ledger posting failed\.'/);
  assert.ok(html.includes('accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.docx,.csv"'));
});

test('company document categories expose only supported modern Office formats', () => {
  assert.ok(html.includes("accept:'.pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,.csv'"));
  assert.ok(!html.includes("accept:'.pdf,.jpg,.jpeg,.png,.xls,.xlsx'"));
  assert.ok(!html.includes("accept:'.pdf,.doc,.docx,.jpg,.png'"));
});

test('Sales opportunities support full editing and cancellation', () => {
  assert.ok(workspace.includes("edit.textContent='Edit opportunity'"));
  assert.ok(workspace.includes("method:updating?'PUT':'POST'"));
  assert.ok(workspace.includes('sales-opportunity-cancel'));
  assert.ok(workspace.includes('Opportunity updated.'));
});

test('Workforce employee records support editing and lifecycle status updates', () => {
  assert.ok(workspace.includes('name="status"'));
  assert.ok(workspace.includes("edit.textContent='Edit employee'"));
  assert.ok(workspace.includes('Cancel edit'));
  assert.ok(workspace.includes("method:updating?'PUT':'POST'"));
  assert.ok(workspace.includes('encodeURIComponent(editingEmployeeId)'));
});

test('static dashboard element references resolve and IDs are unique', () => {
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  const idSet = new Set(ids);
  idSet.add('finance-workspace-container'); // Created by public/aurex-finance-layout.js before company navigation is available.
  assert.equal(new Set(ids).size, ids.length, 'HTML IDs must be unique');
  const references = [...html.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map(match => match[1]);
  const missing = [...new Set(references.filter(id => !idSet.has(id)))];
  assert.deepEqual(missing, [], 'every static JavaScript element reference must exist');
});

test('sales invoices and supplier bills require an approved original document and show extracted values before confirmation',()=>{
 assert.match(html,/original invoice or supplier bill must first be uploaded in Documents, extracted and approved/);
 assert.match(html,/ORIGINAL DOCUMENT VERIFICATION/);
 assert.match(html,/Document total:/);
 assert.match(html,/documentId:\['sales','purchase'\]\.includes\(type\)\?\(docId\|\|null\):null/);
});
test('core transactions post to the server ledger before local balance updates', () => {
  assert.match(html, /fetch\('\/api\/ledger\/post-transaction'/);
  assert.match(html, /entry\.journalId=ledgerResult\.journalId/);
  assert.match(html, /Ledger posting failed:/);
});

test('unsupported transaction types are blocked until ledger mappings exist', () => {
  assert.match(html, /temporarily unavailable until its accounting treatment is mapped/);
});

test('invoice settlement matching is checked before a ledger posting request', () => {
  const validation = html.indexOf("var preReceivableMatches=");
  const posting = html.indexOf("fetch('/api/ledger/post-transaction'");
  assert.ok(validation >= 0 && posting > validation);
});

test('invoice form captures tax and supplier account treatment before posting', () => {
  assert.match(html, /id="tx-tax"/);
  assert.match(html, /id="tx-purchase-account"/);
  assert.match(html, /id="tx-tax-treatment"/);
  assert.match(html, /purchaseAccountCode:entry\.purchaseAccountCode/);
});

test('general ledger panel displays server trial balance and journal history', () => {
  assert.match(html, /id="ledger-panel"/);
  assert.match(html, /fetch\('\/api\/ledger\/trial-balance'/);
  assert.match(html, /fetch\('\/api\/ledger\/journals'/);
  assert.match(html, /aurex-ledger-updated/);
});


test('expanded transaction types require their accounting classifications', () => {
  for (const type of ['refund-in','refund-out','asset-sale','investment','transfer','adjustment']) assert.match(html,new RegExp('value="' + type + '"'));
  for (const field of ['tx-refund-account','tx-asset-cost','tx-transfer-from','tx-adjustment-reason','tx-loan-interest','tx-cash-account']) assert.match(html,new RegExp('id="' + field + '"'));
  assert.match(html,/cashAccountCode:entry\.cashAccountCode/);
  assert.match(html,/interestAmount:entry\.interestAmount/);
});

test('dashboard cash, receivables and payables reconcile against ledger control accounts', () => {
  assert.match(html,/id="ledger-reconciliation"/);
  assert.match(html,/Overall reconciliation/);
  assert.match(html,/ledgerReceivables/);
  assert.match(html,/ledgerPayables/);
});


test('customer refunds are limited to previously received invoice amounts', () => {
  assert.match(html,/value="refund-out"/);
  assert.match(html,/A customer refund must match a paid sales invoice/);
  assert.match(html,/refundsTransactionId/);
});

test('reconciliation reports supplier payables separately from tax liabilities', () => {
  assert.match(html,/Recorded tax liabilities/);
  assert.match(html,/sourceType==='tax'/);
  assert.match(html,/ledgerPayables/);
  assert.match(html,/ledgerTax/);
});

test('cash forecast uses integer currency units and does not invent a confidence band', () => {
  assert.match(html,/balanceMinor/);
  assert.match(html,/resolvedOptions\(\)\.maximumFractionDigits/);
  assert.match(html,/no unsupported confidence band is invented/);
});


test('GST and TDS workflows expose classifications, withholding and separate deposit controls', () => {
  assert.match(html,/id="tx-gst-type"/);
  assert.match(html,/id="tx-tds"/);
  assert.match(html,/value="tds-paid"/);
  assert.match(html,/value="gst-paid"/);
  assert.match(html,/id="tx-gst-credit"/);
  assert.match(html,/GST output tax payable/);
  assert.match(html,/TDS receivable/);
});

test('reports validate date ranges and include company/date filters in CSV exports', () => {
  assert.match(html,/report-from/);
  assert.match(html,/report-to/);
  assert.match(html,/The From date must be on or before the To date/);
  assert.match(html,/reportCsv\(data\.rows,data\.filters\)/);
  assert.match(html,/Report filters/);
  assert.match(html,/\^\[=\+@/);
});


test('settlements require exact source references in the transaction form', () => {
  assert.match(html, /\['sales','purchase','tax','received','paid','tax-paid'\]\.includes\(type\)&&!reference/);
  assert.match(html, /new customer invoice/);
  assert.match(html, /original customer invoice reference being paid/);
  assert.match(html, /unlinked settlement/);
  assert.match(html, /New invoice \/ supplier bill \/ tax reference \(required\)/);
  assert.match(html, /Exact original invoice \/ bill \/ tax-liability reference \(required\)/);
});

test('server records invoice-level settlement allocations and blocks over-settlement', () => {
  assert.match(server, /CREATE TABLE IF NOT EXISTS ledger_settlements/);
  assert.match(server, /customer_receipt: \{ sourceType:'customer_invoice'/);
  assert.match(server, /supplier_payment: \{ sourceType:'supplier_bill'/);
  assert.match(server, /tax_payment: \{ sourceType:'tax_liability'/);
  assert.match(server, /alreadySettled\+settlementAmountMinor>settlementSource\.original_minor/);
  assert.match(server, /INSERT INTO ledger_settlements/);
  assert.match(server, /'customer_invoice','supplier_bill','tax_liability'/);
});


test('journal history identifies the original invoice or liability settled by each payment', () => {
  assert.match(server, /LEFT JOIN ledger_settlements s ON s\.settlement_journal_entry_id=e\.id/);
  assert.match(server, /src\.description AS settled_description/);
  assert.match(html, /j\.settled_description\?' · Settles: '\+j\.settled_description/);
});


test('server enforces refund caps against original paid or received balances and tax', () => {
  assert.match(server, /CREATE TABLE IF NOT EXISTS ledger_movements/);
  assert.match(server, /refund exceeds the remaining original invoice or bill value/i);
  assert.match(server, /refund exceeds the cash actually received from the customer or the net cash actually paid to the supplier/i);
  assert.match(server, /tax reversal exceeds the original tax amount remaining to be refunded/i);
  assert.match(server, /supplier refund must reverse the same expense, inventory or asset account/i);
});

test('server prevents loan principal repayment beyond recorded lender funding', () => {
  assert.match(server, /journal\.sourceType === 'loan_repayment'/);
  assert.match(server, /loan principal repayment exceeds the amount of principal recorded as received/i);
});

test('AUREX redesigned workspace assets and nine-department selector are wired', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.ok(html.includes('aurex-workspace.css'));
  assert.ok(html.includes('aurex-workspace.js'));
  assert.match(html, /class="app-sidebar"/);
  assert.match(html, /id="department-overlay"/);
  assert.equal((html.match(/class="department-tile/g) || []).length, 9);
  assert.match(html, /data-view="intelligence"/);
  assert.match(html, /data-view="activity"/);
  assert.ok(workspaceCss.includes('--accent:#0f766e'));
  assert.ok(workspaceCss.includes('--bg:#ffffff'));
  assert.match(workspaceJs, /requestAnimationFrame/);
  assert.doesNotThrow(() => new Function(workspaceJs));
});

test('workspace navigation points to visible destinations and the globe is disabled', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(html, /id="autonomy-monitor-card"/);
  assert.match(html, /id="ins"/);
  assert.match(workspaceJs, /\['invoices','documents','banking','working-capital','intelligence','activity'\]\.includes\(target\)/);
  assert.match(workspaceJs, /aurexSelectFinanceTab\?\.\(target==='activity'\?'activity':target\)/);
  assert.match(workspaceJs, /window\.returnToBusinestHome\?\.\(\)/);
  const financeLayoutJs = await readFile(new URL('../public/aurex-finance-layout.js', import.meta.url), 'utf8');
  assert.match(financeLayoutJs, /window\.aurexSelectFinanceTab=selectTab/);
  assert.ok(workspaceJs.includes("history.scrollRestoration='manual'"));
  assert.ok(workspaceJs.includes("window.addEventListener('pageshow',resetInitialScroll)"));
  assert.ok(!workspaceJs.includes("'smooth'"));
  assert.ok(!html.includes("behavior:'smooth'"));
  assert.ok(!html.includes('behavior:"smooth"'));
  assert.ok(workspaceCss.includes('#globe{display:none!important}'));
  assert.ok(workspaceCss.includes('main{'));
  assert.ok(workspaceCss.includes('z-index:2'));
  assert.ok(workspaceCss.includes('safe-area-inset-bottom'));
  assert.doesNotThrow(() => new Function(workspaceJs));
});

test('document actions open the correct visible Finance tab before focusing the entry form', async () => {
  const financeLayoutJs = await readFile(new URL('../public/aurex-finance-layout.js', import.meta.url), 'utf8');
  assert.match(html, /aurexSelectFinanceTab\?\.\(type==='sales'\|\|type==='purchase'\?'invoices':'banking'\)/);
  assert.match(html, /aurexSelectFinanceTab\?\.\('invoices'\)/);
  assert.match(html, /getElementById\('transaction-form'\)\?\.scrollIntoView/);
  assert.doesNotMatch(html, /getElementById\('transaction-center'\)\.scrollIntoView/);
  assert.match(financeLayoutJs, /window\.aurexSelectFinanceTab=selectTab/);
});

test('all static and generated HTML buttons declare an explicit type', async () => {
  const buttonTags = [...html.matchAll(/<button\b([^>]*)>/gi)];
  assert.ok(buttonTags.length >= 70);
  assert.ok(buttonTags.every(([, attributes]) => /\btype\s*=/.test(attributes)));
});

test('transaction supporting-document downloads use the server document endpoint', async () => {
  assert.match(html, /api\/company-documents\/.*attachmentId.*\/download/);
  assert.doesNotMatch(html, /docRequest\('readonly'/);
});

test('client profile screen inserts beside the Finance workspace, not inside a moved KPI node', async () => {
  assert.match(html, /workspace=\$\('finance-workspace-container'\)/);
  assert.match(html, /anchor&&anchor.parentElement===main\)main.insertBefore\(p,anchor\);else main.append\(p\)/);
  assert.doesNotMatch(html, /insertBefore\(p,\$\('kpis'\)\)/);
});

test('company profile back action returns to the client directory exactly once', async () => {
  assert.match(html, /id="company-back" type="button">← Back to clients/);
  assert.match(html, /showClientDirectory\(\);/);
  assert.doesNotMatch(html, /closest\('#company-back'\)/);
});

test('every visible navigation label matches its destination', async () => {
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(html, /data-view="activity"[^>]*>[^<]*<span class="nav-icon">◷<\/span><span class="nav-text">Activity/);
  assert.match(workspaceJs, /name:'Activity & audit trail'.*target:'activity'/);
  assert.match(workspaceJs, /target==='activity'.*target/);
  assert.match(workspaceJs, /aurexSelectFinanceTab\?\.\(target==='activity'\?'activity':target\)/);
  assert.doesNotMatch(html, /data-view="approvals"/);
});

test('local demo reset explains its scope and asks before clearing browser data', async () => {
  assert.match(html, /id="reset"[^>]*>Reset local demo/);
  assert.match(html, /Reset the local demo forecast.*does not delete server-posted ledger entries or uploaded documents/);
});

test('reopening Reports does not overwrite the original return destination', async () => {
  const handler = html.slice(html.indexOf("reportNav.addEventListener('click'"), html.indexOf("$('reports-back').addEventListener"));
  assert.match(handler, /if\(!reportsPanel.hidden\)[\s\S]*?return/);
  assert.ok(handler.indexOf("if(!reportsPanel.hidden)") < handler.indexOf("reportWasHidden=el.hidden"));
});

test('PDF report popup opens before asynchronous currency conversion', async () => {
  const handler = html.slice(html.indexOf("$('report-download').addEventListener"), html.indexOf("$('report-full-pack').addEventListener"));
  assert.ok(handler.indexOf("window.open('','_blank')") >= 0);
  assert.ok(handler.indexOf("window.open('','_blank')") < handler.indexOf('await convertReportRowsForDisplay(data)'));
  assert.match(handler, /win.document.open\(\)/);
});

test('all frontend API paths have matching server route declarations', async () => {
  const [server,postgresRouter] = await Promise.all([
    readFile(new URL('../server.js', import.meta.url), 'utf8'),
    readFile(new URL('../routes/postgres-router.js', import.meta.url), 'utf8')
  ]);
  const routePaths = [
    ...[...server.matchAll(/app\.(?:get|post|put|delete|patch)\(\s*['"`]([^'"`]+)['"`]/g)].map(([, path]) => path),
    ...[...postgresRouter.matchAll(/router\.(?:get|post|put|delete|patch)\(\s*['"`]([^'"`]+)['"`]/g)].map(([, path]) => '/api' + path)
  ];
  const apiPaths = [...html.matchAll(/fetch\((['"`])([^'"`]+)\1/g)].map(([, , path]) => path.split('?')[0]);
  for (const path of [...new Set(apiPaths)]) {
    const prefix = path;
    assert.ok(routePaths.some(route => { const base = route.split('/:')[0]; return prefix === base || prefix.startsWith(base + '/') || base.startsWith(prefix); }), 'No server route for frontend path: ' + path);
  }
});

test('all form workflows have explicit submit handlers', async () => {
  const required = ['account-add-user-form','account-change-password-form','support-form','budget-target-form','transaction-form','ledger-opening-form','ledger-bank-form','fixed-asset-register-form','fixed-asset-depreciation-form','customer-advance-apply-form','supplier-advance-apply-form','ai-form'];
  for (const id of required) {
    assert.ok(html.includes('id="' + id + '"'), 'Missing form: ' + id);
    assert.ok(html.includes("getElementById('" + id + "')") || html.includes("$('" + id + "')"), 'Missing submit binding reference: ' + id);
  }
  assert.match(html, /company-profile-form/);
  assert.match(html, /company-notes-form/);
});

test('bank statement matching preserves the selected account and blocks empty matches', async () => {
  assert.match(html, /openBankStatementReview\(id,selectedAccount\)/);
  assert.match(html, /openBankStatementReview\(id,account.value\)/);
  assert.match(html, /b.disabled=line.status==='matched'\|\|!select.value/);
  assert.match(html, /select.disabled=line.status==='matched'/);
  assert.match(html, /select.addEventListener\('change',\(\)=>\{b.disabled=line.status==='matched'\|\|!select.value\}\)/);
  assert.match(html, /api\/bank-statement-lines\/.*\/match/);
});

test('document actions report deletion failures instead of silently swallowing them', async () => {
  assert.match(html, /Document was not deleted:/);
  assert.match(html, /activeCompany!==requestedCompany/);
  assert.match(html, /Upload failed: '\+error.message/);
});

test('unavailable logout is presented as a non-interactive status, not a dead button', async () => {
  assert.match(html, /<button class="account-menu-item logout-menu-item" id="account-logout" type="button"/);
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(workspaceJs, /byId\('account-logout'\).*addEventListener\('click'/);
});

test('command palette exposes every implemented workspace destination', async () => {
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  for (const target of ['departments','finance','invoices','documents','banking','working-capital','clients','intelligence','activity','reports','support','users','password','settings']) {
    assert.ok(workspaceJs.includes("target:'" + target + "'"), 'Command palette missing ' + target);
  }
  for (const target of ['invoices','documents','banking','working-capital','intelligence','activity']) {
    assert.ok(workspaceJs.includes("'" + target + "'"), 'Command navigation missing Finance tab ' + target);
  }
});

test('workspace dialogs expose visible close controls and avoid hidden focus targets', async () => {
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(html, /id="department-close"/);
  assert.match(html, /id="command-close"/);
  assert.match(workspaceJs, /department-close/);
  assert.match(workspaceJs, /command-close/);
  assert.match(workspaceJs, /!lastFocus\.closest\('\[hidden\]'\)/);
});

test('AI Insights and dashboard grids stay readable at medium viewport widths', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.ok(html.includes('<h2>AI insights</h2>'));
  assert.ok(workspaceCss.includes('.grid,.grid>*{min-width:0}'));
  assert.ok(workspaceCss.includes('#ins,.ins{min-width:0;overflow-wrap:anywhere}'));
  assert.ok(workspaceCss.includes('#ins .ins>div{display:flex;align-items:flex-start;flex-wrap:wrap;gap:6px}'));
  assert.ok(workspaceCss.includes('@media(min-width:561px) and (max-width:1100px)'));
});

test('AUREX uses a calm green-and-white theme with restrained motion', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.ok(html.includes('--accent:#0f766e'));
  assert.ok(html.includes('--chart:#15803d'));
  assert.ok(workspaceCss.includes('background:var(--bg)!important'));
  assert.ok(workspaceCss.includes('*,*::before,*::after{animation:none!important'));
  assert.ok(workspaceCss.includes('transition:background-color .14s ease'));
  assert.ok(!workspaceCss.includes('linear-gradient(135deg,#38bdf8'));
});

test('fresh page entry and finance selection both begin at the top of the workspace', async () => {
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.ok(workspaceJs.includes("history.scrollRestoration='manual'"));
  assert.ok(workspaceJs.includes("window.addEventListener('pageshow',resetInitialScroll)"));
  assert.ok(workspaceJs.includes("window.addEventListener('load',resetInitialScroll,{once:true})"));
  assert.ok(workspaceJs.includes("if(target==='finance'){"));
  assert.ok(workspaceJs.includes("window.scrollTo({top:0,left:0,behavior:'auto'})"));
  assert.ok(html.includes("||'light'}catch(e){return'light'}"));
});


test('page scrolling avoids expensive fixed backgrounds and backdrop filters', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(workspaceCss, /background-attachment:scroll!important/);
  assert.match(workspaceCss, /backdrop-filter:none!important/);
  assert.match(workspaceCss, /-webkit-overflow-scrolling:touch/);
  assert.match(workspaceCss, /main\{transform:none!important;will-change:auto!important\}/);
});

test('background monitoring UI does not poll and repaint every five seconds', () => {
  assert.match(html, /setInterval\(refreshAutonomy,30000\)/);
  assert.match(html, /setInterval\(function\(\)\{if\(activeCompany&&activeCompanyTab==='documents'&&!panel\.hidden\)loadCompanyDocuments\(\)\},30000\)/);
  assert.doesNotMatch(html, /setInterval\(refreshAutonomy,5000\)/);
});


test('AUREX workspace uses a vibrant accessible accent palette across KPIs, insights, tabs and charts', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(workspaceCss, /--aurex-cyan:#0891b2/);
  assert.match(workspaceCss, /--aurex-violet:#7956d8/);
  assert.match(workspaceCss, /\.kpi:nth-child\(4\)/);
  assert.match(workspaceCss, /\.company-tabs button\.active/);
  assert.match(html, /aurex-cash-gradient/);
  assert.match(html, /Cash inflow/);
  assert.match(html, /Cash outflow/);
});

test('AUREX navigation opens as a smooth top-left drawer and workspace uses a wider canvas', async () => {
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(workspaceJs, /aurex-menu-trigger/);
  assert.match(workspaceJs, /aurex-drawer-close/);
  assert.match(workspaceJs, /aurex-drawer-backdrop/);
  assert.match(workspaceJs, /translateX\(-105%\)/);
  assert.match(workspaceJs, /cubic-bezier\(\.22,\.78,\.24,1\)/);
  assert.match(workspaceJs, /max-width:1680px/);
  assert.match(workspaceJs, /aria-expanded/);
  assert.match(workspaceJs, /event\.key==='Escape'/);
  assert.doesNotThrow(() => new Function(workspaceJs));
});

test('dark mode uses deep navy surfaces and restrained diagonal star trails', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(workspaceCss, /--bg:#071426/);
  assert.match(workspaceCss, /--surface:#0d1d33/);
  assert.match(workspaceCss, /@keyframes aurex-starfall/);
  assert.match(workspaceCss, /linear-gradient\(90deg,transparent,rgba\(112,202,255/);
  assert.match(workspaceCss, /prefers-reduced-motion:reduce/);
  assert.match(workspaceJs, /aurex-starfield/);
  assert.match(workspaceJs, /duration:'82s'/);
  assert.doesNotThrow(() => new Function(workspaceJs));
});


test('closing the login department selector returns to login instead of opening Finance', async () => {
  const workspaceJs = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(workspaceJs, /let departmentOpenedFromLogin=false/);
  assert.match(workspaceJs, /departmentOpenedFromLogin=true/);
  assert.match(workspaceJs, /sessionStorage\.removeItem\('aurex-demo-employee-entry'\)/);
  assert.match(workspaceJs, /document\.body\.classList\.add\('demo-locked'\)/);
  assert.match(workspaceJs, /if\(login\)login\.hidden=false/);
  assert.match(workspaceJs, /departmentOpenedFromLogin=false;\s*lastFocus=null/);
  assert.doesNotThrow(() => new Function(workspaceJs));
});


test('AUREX cards, KPI tiles, tabs and graph panels have stronger colourful borders', async () => {
  const workspaceCss = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(workspaceCss, /--aurex-border-strong:#c7d9ce/);
  assert.match(workspaceCss, /\.card,\.chart-card,\.app-header,\.kpi,\.company-stat/);
  assert.match(workspaceCss, /border:1\.5px solid var\(--aurex-border-strong\)!important/);
  assert.match(workspaceCss, /\.company-tabs button:nth-child\(4n\+3\)/);
  assert.match(workspaceCss, /\.chart-card,#chart/);
  assert.match(workspaceCss, /:root\[data-theme="dark"\] \.company-tabs button\.active/);
});


test('AUREX signature visual system includes premium emerald hero, layered panels, motion and navy dark mode', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /AUREX Signature Experience/);
  assert.match(css, /\.app-header::before/);
  assert.match(css, /linear-gradient\(112deg,#062f23 0%,#07543a 48%,#087d59 100%\)/);
  assert.match(css, /\.kpi::before/);
  assert.match(css, /#ins \.ins:nth-child\(3n\+2\)/);
  assert.match(css, /@keyframes aurex-enter/);
  assert.match(css, /:root\[data-theme="dark"\] \.app-header/);
  assert.match(css, /@media\(max-width:560px\)/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)/);
});


test('AUREX colour pass styles all workspace tabs, table rows, chart plot surfaces and dark mode', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /Colour-rich workspace pass/);
  assert.match(css, /\.company-tabs button:nth-child\(6n\+3\)/);
  assert.match(css, /\[role="tablist"\] button\[aria-selected="true"\]/);
  assert.match(css, /table tbody tr:nth-child\(even\) td/);
  assert.match(css, /table tbody tr:hover td/);
  assert.match(css, /#chart svg text/);
  assert.match(css, /:root\[data-theme="dark"\] table tbody tr:nth-child\(even\) td/);
  assert.match(css, /:root\[data-theme="dark"\] #chart svg text/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});


test('AUREX light workspace background blends soft white with a subtle sage flowing pattern', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /Two-tone canvas: soft white blended with a single sage-green flowing pattern/);
  assert.match(css, /background-color:#f8faf7!important/);
  assert.match(css, /radial-gradient\(ellipse 72% 54% at 0% 0%/);
  assert.match(css, /radial-gradient\(ellipse 58% 48% at 100% 16%/);
  assert.match(css, /linear-gradient\(128deg,#fbfcfa 0%,#f5f8f4 48%,#f9fbf8 100%\)/);
  assert.match(css, /:root\[data-theme="dark"\] body::before\{display:none!important\}/);
});


test('AUREX background pairs soft white with a stronger emerald flowing pattern', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /Stronger two-tone background: soft white with confident emerald flowing ribbons/);
  assert.match(css, /rgba\(8,127,89,\.30\)/);
  assert.match(css, /rgba\(16,160,111,\.27\)/);
  assert.match(css, /linear-gradient\(128deg,#fbfcfa 0%,#f7faf6 48%,#fcfdfb 100%\)/);
});

test('AUREX navigation hamburger stays aligned in the header and drawer shows only one close X', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(js, /\.aurex-menu-trigger\{position:absolute;top:24px;left:20px/);
  assert.match(js, /header\.append\(menuTrigger\)/);
  assert.match(js, /padding-left:76px!important/);
  assert.match(js, /width:38px!important;height:38px!important;min-width:38px!important;min-height:38px!important/);
  assert.match(js, /padding:15px 12px 15px 60px!important/);
  assert.match(js, /\.account-dropdown\{right:0!important;top:calc\(100% \+ 10px\)!important;width:min\(320px,calc\(100vw - 24px\)\)!important/);
  assert.match(js, /max-height:min\(72vh,560px\)!important;overflow-y:auto!important/);
  assert.match(js, /\.account-menu-item>span:first-child\{display:grid!important/);
  assert.match(css, /body\.aurex-drawer-is-open \.aurex-menu-trigger\{visibility:hidden!important/);
  assert.match(js, /document\.body\.classList\.add\('aurex-drawer-is-open'\)/);
  assert.match(js, /document\.body\.classList\.remove\('aurex-drawer-is-open'\)/);
  assert.match(js, /closeButton\.textContent='×'/);
  assert.doesNotMatch(js, /menuTrigger\.innerHTML='<span aria-hidden="true">×<\/span>'/);
  assert.doesNotThrow(() => new Function(js));
});


test('AUREX light background has gentle flowing motion with dark-mode and reduced-motion safeguards', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /@keyframes aurex-background-flow/);
  assert.match(css, /animation:aurex-background-flow 34s ease-in-out infinite alternate/);
  assert.match(css, /:root\[data-theme="dark"\] body::before\{[\s\S]*?animation:none!important/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)[\s\S]*?body::before\{animation:none!important/);
});


test('AUREX adds subtle random multicolour sparkle blinks across the workspace without blocking interaction', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(css, /\.aurex-sparkle-layer\{[\s\S]*?pointer-events:none/);
  assert.match(css, /@keyframes aurex-sparkle-blink/);
  assert.match(css, /prefers-reduced-motion:reduce\)[\s\S]*?\.aurex-sparkle-layer\{display:none/);
  assert.match(js, /aurex-sparkle-layer/);
  assert.match(js, /Math\.random\(\)\*560/);
  assert.match(js, /sparkleColours/);
  assert.match(js, /sparkleCount<18/);
  assert.doesNotThrow(() => new Function(js));
});


test('AUREX header shows one brand motto instead of demo and currency status lines', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const header = html.slice(html.indexOf('<header class="app-header">'), html.indexOf('</header>', html.indexOf('<header class="app-header">')));
  assert.match(header, /Beyond Numbers\. Into Intelligence\./);
  assert.doesNotMatch(header, /Sample company data|60-day cash outlook|fx-header-status|Accounting currency:/);
});

test('settings panel omits the redundant configuration eyebrow and status dots beside action buttons', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const settings = html.slice(html.indexOf('id="settings-panel"'), html.indexOf('id="kpis"'));
  assert.doesNotMatch(settings, /AUREX CONFIGURATION/);
  assert.match(settings, /<h2>Settings<\/h2>/);
  assert.ok(css.includes('#settings-panel #cfg-status::before') && css.includes('content:none!important'));
  assert.ok(css.includes('#settings-panel #recurring-status::before'));
  assert.ok(css.includes('#settings-panel #budget-target-status::before'));
});

test('invoice and document intelligence action buttons use consistent natural-width sizing', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /#document-reader #ocr-read/);
  assert.match(css, /#transaction-center #transaction-form button\[type="submit"\]/);
  assert.match(css, /min-width:112px!important/);
  assert.match(css, /height:36px!important/);
  assert.match(css, /padding:0 14px!important/);
  assert.match(css, /align-self:center!important/);
  assert.match(css, /align-self:stretch!important/);
  assert.match(css, /padding-top:24px!important/);
  assert.match(css, /align-items:center!important/);
  assert.match(css, /height:35px!important/);
  assert.match(css, /font-size:12px!important/);
});


test('user-controlled activity log text is HTML-escaped before rendering',()=>{
  assert.ok(html.includes("S.log.map(function(l){return'<li>'+escHTML(l)+'</li>'}"));
});


test('transaction settlement checks run before posting and cannot reject after a successful ledger post',async()=>{
 const source=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const start=source.indexOf('function recordTransaction');
 const end=source.indexOf('\nfunction render(){',start);
 const handler=source.slice(start,end);
 const request=handler.indexOf("fetch('/api/ledger/post-transaction'");
 assert.ok(request>0);
 assert.ok(handler.indexOf('var preReceivableMatches')<request);
 assert.ok(handler.indexOf('var prePayableMatches')<request);
 assert.ok(handler.indexOf('var localCashRequired')<request);
 assert.doesNotMatch(handler.slice(request),/if\(S\.cash</);
 assert.doesNotMatch(handler.slice(request),/receivableMatches\.length|payableMatches\.length/);
 assert.match(handler,/type==='supplier-advance'/);
 assert.match(handler,/entry\.journalId=ledgerResult\.journalId/);
 assert.ok(handler.indexOf('entry.journalId=ledgerResult.journalId')<handler.indexOf('S.transactions.push(entry)'));
});


test('transaction form prevents duplicate submits while a ledger post is pending',async()=>{
 const source=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const start=source.indexOf('function recordTransaction');
 const end=source.indexOf('\nfunction render(){',start);
 const handler=source.slice(start,end);
 const request=handler.indexOf("fetch('/api/ledger/post-transaction'");
 assert.ok(handler.indexOf('if(window.aurexTransactionSubmissionInProgress)return;')<request);
 assert.ok(handler.indexOf('window.aurexTransactionSubmissionInProgress=true;')<request);
 assert.ok(handler.includes('submitButton.disabled=true'));
 assert.ok(handler.includes('window.aurexTransactionSubmissionInProgress=false'));
 assert.ok(handler.includes('submitButton.disabled=false'));
});

test('department entry exposes all nine selectable workspaces', () => {
  const start = html.indexOf('<section class="department-overlay"');
  const end = html.indexOf('</section>', start);
  const selector = html.slice(start, end);
  const ids = [...selector.matchAll(/data-department="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, 9);
  assert.equal(new Set(ids).size, 9);
  assert.equal((selector.match(/disabled/g) || []).length, 0);
  assert.match(selector, /One connected intelligence/i);
  assert.doesNotMatch(selector, /nine intelligence layers/i);
});
test('Sales and Workforce are live operational modules while the other department foundations stay clearly labeled', async () => {
  const workspace = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  const router = await readFile(new URL('../routes/postgres-router.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(workspace, /LIVE DEPARTMENT · SALES & REVENUE/);
  assert.match(workspace, /LIVE DEPARTMENT · WORKFORCE \/ HR/);
  assert.match(workspace, /api\/departments\/sales\/opportunities/);
  assert.match(workspace, /api\/departments\/workforce\/employees/);
  assert.match(workspace, /Foundation preview/);
  assert.match(router, /router\.get\('\/departments\/sales\/opportunities'/);
  assert.match(router, /router\.get\('\/departments\/workforce\/employees'/);
  assert.match(server, /not authorized for Sales/);
  assert.match(server, /not authorized for Workforce \/ HR/);
  assert.doesNotThrow(() => new Function(workspace));
});


test('department hub uses the Finance white-and-emerald theme and account menu has explicit mobile controls', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  assert.match(css, /AUREX connected business hub/);
  assert.match(css, /\.constellation-dialog\{[^}]*#fbfdfb/s);
  assert.match(css, /\.account-dropdown\[hidden\]\{display:none!important/);
  assert.match(css, /\.account-dropdown:not\(\[hidden\]\)\{display:block!important/);
  assert.match(js, /accountDropdown\.hidden=true/);
  assert.match(js, /accountDropdown\.hidden=false/);
  assert.match(js, /accountMenu\.classList\.add\('is-open'\)/);
  assert.match(js, /accountMenu\.classList\.remove\('is-open'\)/);
  assert.match(js, /aria-expanded/);
  assert.match(js, /item\[0\]\+' \/ CAPABILITY'/);
  assert.doesNotThrow(() => new Function(js));
});

test('iOS Safari prevents input focus zoom and sizes overlays to the dynamic viewport', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /@supports \(-webkit-touch-callout:none\)/);
  assert.match(css, /font-size:16px!important/);
  assert.match(css, /#demo-login\{min-height:100dvh\}/);
  assert.match(css, /max-height:min\(88dvh,850px\)/);
});

test('mobile browsers use dynamic viewport sizing and the Finance tabs remain touch-scrollable', async () => {
  const css = await readFile(new URL('../public/aurex-workspace.css', import.meta.url), 'utf8');
  assert.match(css, /@supports \(height:100dvh\)/);
  assert.match(css, /#finance-workspace-tabs\{[\s\S]*?overflow-x:scroll!important/);
  assert.match(css, /touch-action:pan-x pan-y!important/);
  assert.match(css, /-webkit-overflow-scrolling:touch!important/);
});

test('ledger controls initialise with a local element lookup helper', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /\(function\(\)\{\s*const \$=id=>document\.getElementById\(id\);\s*const status=document\.getElementById\('ledger-status'\)/);
});


test('Clients and Reports workspaces are placed above the Finance graph and respect role access', async () => {
  const layout = await readFile(new URL('../public/aurex-finance-layout.js', import.meta.url), 'utf8');
  const access = await readFile(new URL('../public/aurex-access-control.js', import.meta.url), 'utf8');
  assert.match(layout, /const clientDirectory=byId\('client-directory'\),reportsPanel=byId\('reports-panel'\)/);
  assert.match(layout, /if\(clientDirectory\)root\.before\(clientDirectory\)/);
  assert.match(layout, /if\(reportsPanel\)root\.before\(reportsPanel\)/);
  assert.match(access, /if\(report\)report\.hidden=true/);
  assert.match(access, /const isUser=role\(\)==='user'/);
  assert.match(access, /button\.hidden=!allowed\[key\]/);
  assert.match(html, /\$\('clients-open'\)\.addEventListener\('click',showClientDirectory\)/);
});


test('PDF / Print report selection opens the print window branch',()=>{
  assert.match(html, /<option value="print">PDF \/ Print<\/option>/);
  assert.match(html, /if\(format==='print'\)\{\s*win=window\.open\('','_blank'\)/);
});


test('Finance navigation waits for the workspace to initialise before selecting Overview',async()=>{
  const workspace=await readFile(new URL('../public/aurex-workspace.js',import.meta.url),'utf8');
  const layout=await readFile(new URL('../public/aurex-finance-layout.js',import.meta.url),'utf8');
  assert.match(workspace, /window\.addEventListener\('aurex:finance-ready',openFinance,\{once:true\}\)/);
  assert.match(layout, /window\.dispatchEvent\(new Event\('aurex:finance-ready'\)\)/);
});


test('company Finance workspace state restores from and syncs to the server', () => {
  assert.match(html, /fetch\('\/api\/finance\/workspace-state',\{cache:'no-store'\}\)/);
  assert.match(html, /X-AUREX-CSRF/);
  assert.match(html, /await window\.aurexLoadCompanyFinanceState\(\)/);
  assert.match(html, /function queueFinanceStateSync\(\)/);
});


test('returning to Finance home hides the platform administration panel', () => {
  assert.match(html, /var panels=\[[^;]*"platform-companies-panel"\]/);
});


test('each department workspace is mounted before Sales and Workforce early returns', async () => {
  const workspace = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  const start = workspace.indexOf('function openDepartmentWorkspace(key)');
  const end = workspace.indexOf("department.querySelectorAll('[data-department]')", start);
  assert.ok(start >= 0 && end > start, 'department workspace router must exist');
  const router = workspace.slice(start, end);
  const mount = router.indexOf('document.body.append(view)');
  assert.ok(mount >= 0, 'department page must be mounted');
  assert.ok(mount < router.indexOf("if(key==='sales')"), 'Sales page must be mounted before its early return');
  assert.ok(mount < router.indexOf("if(key==='workforce')"), 'Workforce page must be mounted before its early return');
  assert.match(router, /if\(key==='sales'\)[\s\S]*LIVE DEPARTMENT · SALES & REVENUE/);
  assert.match(router, /if\(key==='workforce'\)[\s\S]*LIVE DEPARTMENT · WORKFORCE \/ HR/);
  assert.match(router, /profile\.name/);
  assert.doesNotMatch(router, /document\.body\.append\(view\)[\s\S]*document\.body\.append\(view\)/);
});


test('foundation departments show an honest starter overview and empty work queue', async () => {
  const workspace = await readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8');
  for (const key of ['inventory','procurement','customer','operations','risk','strategy']) {
    assert.match(workspace, new RegExp(key + ':\\{name:'));
  }
  assert.match(workspace, /WORKSPACE OVERVIEW/);
  assert.match(workspace, /No records yet/);
  assert.match(workspace, /Ready to configure/);
  assert.match(workspace, /WORKFLOWS/);
  assert.match(workspace, /Nothing queued yet/);
  assert.match(workspace, /will appear here after this workspace is configured/);
});


test('document workflow exposes durable approval, rejection and source-linked posting controls',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const router=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
  const ledger=await readFile(new URL('../ledger-postgres.js',import.meta.url),'utf8');
  assert.match(html,/data-doc-approve/);
  assert.match(html,/data-doc-reject/);
  assert.match(html,/reviewStatus==='approved'/);
  assert.match(html,/documentId:\['sales','purchase'\]\.includes\(type\)\?\(docId\|\|null\):null/);
  assert.match(router,/company-documents\/:id\/approve/);
  assert.match(router,/company-documents\/:id\/reject/);
  assert.match(ledger,/must be reviewed and explicitly approved/);
  assert.match(ledger,/posted_journal_id/);
  assert.match(ledger,/expectedDocumentType/);
});

test('Finance outcomes are delivered through a tenant-scoped department event inbox',async()=>{
  const workspace=await readFile(new URL('../public/aurex-workspace.js',import.meta.url),'utf8');
  const router=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
  const engine=await readFile(new URL('../business-event-engine.js',import.meta.url),'utf8');
  const financeLayout=await readFile(new URL('../public/aurex-finance-layout.js',import.meta.url),'utf8');
  assert.match(financeLayout,/Business impact inbox/);
  assert.match(financeLayout,/departments\/finance\/business-events/);
  assert.match(workspace,/Business impact inbox/);
  assert.match(workspace,/business-events/);
  assert.match(router,/target_department=\$2/);
  assert.match(router,/business_event_acknowledged/);
  assert.match(engine,/business_event_outbox/);
  assert.match(engine,/business_event_deliveries/);
});

test('Finance working capital displays GST and TDS ledger positions with filing caveat',async()=>{
  const layout=await readFile(new URL('../public/aurex-finance-layout.js',import.meta.url),'utf8');
  assert.match(layout,/GST &amp; TDS ledger position/);
  assert.match(layout,/report\.taxSummary/);
  assert.match(layout,/not a statutory return or filing/);
});


test('User Access Management provisions Users and protects Developer bootstrap',async()=>{
  const access=await readFile(new URL('../public/aurex-access-control.js',import.meta.url),'utf8');
  const router=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
  assert.match(access,/User Access Management/);
  assert.match(access,/value="developer"/);
  assert.match(access,/value="admin" disabled/);
  assert.match(access,/AUREX_PLATFORM_BOOTSTRAP_SECRET/);
  assert.match(access,/auth\/bootstrap-developer/);
  assert.match(access,/account\/users/);
  assert.doesNotMatch(access,/auth\/create-account/);
  assert.match(router,/AUREX_PLATFORM_BOOTSTRAP_SECRET/);
  assert.match(router,/only be provisioned by an existing Developer/);
});


test('basic Finance Users cannot see cash KPIs, ledger summary or AI insight panels by default',async()=>{
  const access=await readFile(new URL('../public/aurex-access-control.js',import.meta.url),'utf8');
  assert.match(access,/cashKpis.hidden=!p\['finance.intelligence'\]/);
  assert.match(access,/ledgerSummary.hidden=!p\['finance.intelligence'\]/);
  assert.match(access,/aiInsights.closest\('\.card'\).hidden=!p\['finance.intelligence'\]/);
  assert.match(access,/card.hidden=!p\['finance.charts'\]/);
});


test('platform-wide database backup controls require Developer authorization',async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/function requirePlatformDeveloper\(req,res,next\)/);
  assert.match(server,/app\.get\('\/api\/backup\/status',requirePlatformDeveloper/);
  assert.match(server,/app\.post\('\/api\/backup\/run',requirePlatformDeveloper/);
});


test('new customer invoices require a persisted customer profile before recording',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const router=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
  assert.match(html,/id="tx-client-picker-wrap"/);
  assert.match(html,/id="tx-client-select"/);
  assert.match(html,/function showInvoiceCustomerCreate\(show\)/);
  assert.match(html,/\$\('tx-client-picker-wrap'\)\.hidden=show\|\|\$\('tx-type'\)\.value!=='sales'/);
  assert.match(html,/\$\('tx-new-client-wrap'\)\.hidden=!show/);
  assert.match(html,/if\(this\.value==='__create__'\)\{this\.value='';showInvoiceCustomerCreate\(true\);return;\}/);
  assert.match(html,/showInvoiceCustomerCreate\(false\);\$\('tx-client-select'\)\.value=name/);
  assert.match(html,/Create customer profile first/);
  assert.match(html,/id="tx-new-client-gstin"/);
  assert.match(html,/<div id="tx-new-client-form"/);
  assert.doesNotMatch(html,/<form id="tx-new-client-form"/);
  assert.match(html,/id="tx-new-client-address"/);
  assert.match(html,/await saveCompanyProfiles\(true\)/);
  assert.match(html,/\$\('tx-new-client-form'\)\.querySelectorAll\('input,textarea'\)\.forEach/);
  assert.doesNotMatch(html,/\$\('tx-new-client-form'\)\.reset\(\)/);
  assert.match(html,/var profilePersisted=false/);
  assert.match(html,/if\(!profilePersisted\)\{delete companyProfiles\[name\]/);
  assert.match(html,/Select an existing customer profile or create and save a new customer profile before recording this invoice/);
  assert.match(router,/router\.get\('\/clients'/);
  assert.match(router,/router\.post\('\/clients\/sync'/);
  assert.match(router,/client_profiles_synchronized/);
});


test('Migration Centre supports authenticated XLSX worksheet selection and stages through the validated CSV pipeline',async()=>{
  const ui=await readFile(new URL('../public/migration-centre.js',import.meta.url),'utf8');
  const router=await readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8');
  assert.match(ui,/accept="\.csv,\.xlsx/);
  assert.match(ui,/migration\/workbook\/sheets/);
  assert.match(ui,/migration\/workbook\/rows/);
  assert.match(ui,/Choose worksheet/);
  assert.match(ui,/formulaWarning/);
  assert.match(ui,/payload\.workbookBase64=workbookBase64/);
  assert.match(router,/workbookBase64=typeof req\.body\?\.workbookBase64/);
  assert.match(router,/router\.post\('\/migration\/workbook\/sheets',migrationAdmin/);
  assert.match(router,/router\.post\('\/migration\/workbook\/rows',migrationAdmin/);
  assert.match(router,/listOfficeSheets\(buffer/);
  assert.match(router,/extractOfficeRows\(buffer/);
  assert.match(router,/5\*1024\*1024/);
});
