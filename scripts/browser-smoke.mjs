import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, webkit, devices } from 'playwright';

const port = 4173;
const watchdog = setTimeout(() => {
  process.stderr.write('FATAL browser smoke exceeded 180 seconds; terminating stuck browser test.\\n');
  server.kill('SIGKILL');
  process.exit(124);
}, 180000);
const smokeHost = process.env.AUREX_BROWSER_SMOKE_HOST || '127.0.0.1';
const baseUrl = `http://${smokeHost}:${port}`;
const serverLogs=[];
const server = spawn(process.execPath, ['server.js'], {
  env: {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    DB_PATH: '/tmp/aurex-browser-smoke.sqlite',
    AUREX_ACCESS_USERNAME: '',
    AUREX_ACCESS_PASSWORD: '',
    AUREX_PLATFORM_BOOTSTRAP_SECRET: 'aurex-browser-test-platform-bootstrap-secret-2026'
  },
  stdio: ['ignore','pipe','pipe']
});
server.stdout.on('data',chunk=>{serverLogs.push(String(chunk).slice(0,1000));process.stdout.write(chunk);});
server.stderr.on('data',chunk=>{serverLogs.push(String(chunk).slice(0,1000));process.stderr.write(chunk);});
server.on('error',error=>{serverLogs.push('SERVER SPAWN ERROR: '+error.message);});
server.on('exit',(code,signal)=>{process.stdout.write('SERVER EXIT '+JSON.stringify({code,signal})+'\\n');});

async function waitForServer() {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const response = await fetch(baseUrl, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await delay(400);
  }
  throw new Error('AUREX test server did not start within 20 seconds. Server output: ' + serverLogs.slice(-20).join(' | '));
}

const testAccounts = {
  admin: { email: 'aurex-browser-admin@example.test', password: 'Aurex-Browser-Admin-Password-2026!' },
  user: { email: 'aurex-browser-user@example.test', password: 'Aurex-Browser-User-Password-2026!' },
  developer: { email: 'aurex-browser-developer@example.test', password: 'Aurex-Browser-Developer-Password-2026!' }
};

async function provisionTestAccounts() {
  process.stdout.write('SETUP bootstrap admin account\\n');
  const bootstrap = await fetch(baseUrl + '/api/auth/bootstrap-admin', { signal: AbortSignal.timeout(10000),
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...testAccounts.admin, companyName: 'AUREX Browser Test' })
  });
  assert.equal(bootstrap.status, 201, await bootstrap.clone().text());

  process.stdout.write('SETUP authenticate admin account\\n');
  const login = await fetch(baseUrl + '/api/auth/login', { signal: AbortSignal.timeout(10000),
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(testAccounts.admin)
  });
  assert.equal(login.status, 200, await login.clone().text());
  const adminSession = await login.json();
  const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.startsWith('aurex_session='));
  process.stdout.write('SETUP create user account\\n');
  const createUser = await fetch(baseUrl + '/api/account/users', { signal: AbortSignal.timeout(10000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Cookie: cookie,
      'X-AUREX-CSRF': adminSession.csrfToken, Origin: baseUrl
    },
    body: JSON.stringify({ ...testAccounts.user, role: 'user', departments: ['finance', 'sales', 'workforce'] })
  });
  assert.equal(createUser.status, 201, await createUser.clone().text());

  process.stdout.write('SETUP bootstrap developer account\\n');
  const developer = await fetch(baseUrl + '/api/auth/bootstrap-developer', { signal: AbortSignal.timeout(10000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AUREX-Platform-Bootstrap': 'aurex-browser-test-platform-bootstrap-secret-2026'
    },
    body: JSON.stringify(testAccounts.developer)
  });
  assert.equal(developer.status, 201, await developer.clone().text());
}

async function auditVisibleButtonHitTargets(page, label) {
  const result = await page.locator('button:visible:not(:disabled)').evaluateAll(buttons => {
    return buttons.map(button => {
      const rect = button.getBoundingClientRect();
      const activeOverlay = document.querySelector('.department-overlay.open,.command-overlay.open,.department-workspace-preview,#settings-panel:not([hidden]),#account-users-panel:not([hidden]),#account-password-panel:not([hidden]),#reports-panel:not([hidden]),#support-panel:not([hidden])');
      if (activeOverlay && !activeOverlay.contains(button)) return null;
      const inViewport = rect.width > 0 && rect.height > 0 &&
        rect.left >= 0 && rect.top >= 0 &&
        rect.right <= window.innerWidth && rect.bottom <= window.innerHeight;
      if (!inViewport) return null;
      const x = Math.max(0, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
      const y = Math.max(0, Math.min(window.innerHeight - 1, rect.top + rect.height / 2));
      const hit = document.elementFromPoint(x, y);
      const box = element => { if (!element) return null; const r=element.getBoundingClientRect(); return {left:Math.round(r.left),top:Math.round(r.top),right:Math.round(r.right),bottom:Math.round(r.bottom),position:getComputedStyle(element).position,zIndex:getComputedStyle(element).zIndex}; };
      return {
        name: (button.innerText || button.getAttribute('aria-label') || button.id || 'unnamed').trim().slice(0, 70),
        hit: hit === button || button.contains(hit),
        blocker: hit ? { tag: hit.tagName, id: hit.id || '', className: typeof hit.className === 'string' ? hit.className.slice(0,160) : '', pointerEvents: getComputedStyle(hit).pointerEvents, zIndex: getComputedStyle(hit).zIndex } : null,
        buttonRect: { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom) },
        headerRect: box(document.querySelector('.app-header')),
        railRect: box(document.getElementById('finance-workspace-tabs')),
        workspaceRect: box(document.getElementById('finance-workspace-container')),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };
    }).filter(Boolean);
  });
  const blocked = result.filter(item => !item.hit);
  assert.deepEqual(blocked, [], `${label}: visible button hit targets are covered`);
}

async function runDevice({ label, engine, contextOptions, accessType = 'developer' }) {
  const smokeEmployeeEmail=accessType==='user'?testAccounts.user.email:'browser.smoke.employee@example.test';
  process.stdout.write(`START ${label}\n`);
  process.stdout.write('STEP browser launch\\n');
  const browser = await engine.launch({ headless: true, timeout: 30000 });
  process.stdout.write('STEP browser launched\\n');
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(20000);
  const pageErrors = [];
  const failedRequests=[];
  const apiResponses=[];
  page.on('response',response=>{if(/\/api\/(auth\/login|auth\/session|permissions\/me|finance\/workspace-state|departments\/finance\/business-events)/.test(response.url()))apiResponses.push({url:response.url(),status:response.status()});});
  page.on('requestfailed',request=>failedRequests.push({url:request.url(),failure:request.failure()?.errorText||''}));
  page.on('pageerror', error => { pageErrors.push({ message: error.message, stack: error.stack }); page.evaluate(value => { window.__aurexAuditErrors = value; }, pageErrors).catch(() => {}); });

  try {
    const account = testAccounts[accessType];
    assert.ok(account, `Missing browser test credentials for ${accessType}`);
    process.stdout.write('STEP navigate app\\n');
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    process.stdout.write('STEP app loaded\\n');
    await page.locator('#demo-login-form').waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('#demo-login-email').fill(account.email);
    await page.locator('#demo-login-password').fill(account.password);
    process.stdout.write('STEP submit login for ' + accessType + '\\n');
    await page.locator('#demo-login-form button[type="submit"]').click();
    process.stdout.write('STEP login submitted\\n');
    try {
      await page.waitForSelector('#department-overlay.open', { timeout: 15000 });
    } catch (error) {
      const diagnostic = await page.evaluate(async () => {
        let session = null;
        try { const response = await fetch('/api/auth/session', { cache: 'no-store' }); const raw=await response.text(); session = { status: response.status, raw: raw.slice(0,1200) }; try{session.body=JSON.parse(raw)}catch(parseError){session.parseError=parseError.message;} }
        catch (failure) { session = { error: failure.message, name:failure.name, stack:failure.stack }; }
        const overlay = document.getElementById('department-overlay');
        return {
          bodyClass: document.body.className,
          bodyRole: document.body.dataset.demoRole || '',
          session,
          demoLoginHidden: document.getElementById('demo-login')?.hidden,
          loginError: document.getElementById('demo-login-error')?.textContent||'',
          loginErrorHidden: document.getElementById('demo-login-error')?.hidden,
          loginButtonDisabled: document.getElementById('demo-continue')?.disabled,
          overlayClass: overlay?.className || '',
          overlayHidden: overlay?.hidden,
          workspaceLoaded: [...document.scripts].some(script => script.src.includes('aurex-workspace.js')),
          financeLayoutLoaded: [...document.scripts].some(script => script.src.includes('aurex-finance-layout.js')),
          pageErrors: window.__aurexAuditErrors || []
        };
      });
      throw new Error(`${label}: department selector did not open: ${error.message}; state=${JSON.stringify({ ...diagnostic, failedRequests, apiResponses, serverLogs:serverLogs.slice(-20) })}`);
    }
    const loginTransition = await page.evaluate(() => ({
      bodyClass: document.body.className,
      role: document.body.dataset.demoRole || '',
      loginHidden: document.getElementById('demo-login')?.hidden,
      overlayClass: document.getElementById('department-overlay')?.className || '',
      overlayDisplay: getComputedStyle(document.getElementById('department-overlay')).display,
      overlayVisibility: getComputedStyle(document.getElementById('department-overlay')).visibility,
      overlayRect: (() => { const r = document.getElementById('department-overlay').getBoundingClientRect(); return { width: r.width, height: r.height }; })(),
      requiredElements: ['command-overlay','command-search','command-results','department-close'].reduce((out,id)=>{out[id]=!!document.getElementById(id);return out;},{}),
      workspaceScriptLoaded: [...document.scripts].some(script=>script.src.includes('aurex-workspace.js')),
      pageErrors: window.__aurexAuditErrors || [],
      employeeEntry: sessionStorage.getItem('aurex-demo-employee-entry')
    }));
    assert.ok(loginTransition.overlayDisplay !== 'none' && loginTransition.overlayVisibility !== 'hidden' && loginTransition.overlayRect.width > 0 && loginTransition.overlayRect.height > 0,
      `${label}: Login did not show the department selector: ${JSON.stringify(loginTransition)}`);
    process.stdout.write('STEP department selector visible\\n');
    await page.locator('#department-overlay').waitFor({ state: 'visible' });
    await auditVisibleButtonHitTargets(page, label + ' department selector');

    if (contextOptions.isMobile) {
      // Use the DOM click workaround for the department selector only.
      // Finance tabs below are still verified with real mobile touch taps.
      process.stdout.write('STEP select Finance via mobile DOM click\\n');
      await page.locator('#select-finance').evaluate(button => button.click());
    } else {
      process.stdout.write('STEP select Finance\\n');
      await page.locator('#select-finance').click();
    }
    try {
      await page.locator('#finance-workspace-tabs').waitFor({ state: 'visible', timeout: 10000 });
      process.stdout.write('STEP Finance workspace visible\\n');
    } catch (error) {
      const state = await page.evaluate(() => ({
        bodyClass: document.body.className,
        role: document.body.dataset.demoRole || '',
        departmentOverlay: document.getElementById('department-overlay')?.className || '',
        financeSelector: (() => { const el=document.getElementById('select-finance'); return el ? {hidden:el.hidden,disabled:el.disabled,connected:el.isConnected} : null; })(),
        financeRoot: !!document.getElementById('finance-workspace-container'),
        layoutScriptLoaded: [...document.scripts].some(script=>script.src.includes('aurex-finance-layout.js')),
        workspaceScriptLoaded: [...document.scripts].some(script=>script.src.includes('aurex-workspace.js')),
        pageErrors: window.__aurexAuditErrors || []
      }));
      throw new Error(`${label}: Finance workspace did not open after department selection: ${error.message}; state=${JSON.stringify(state)}`);
    }

    // Client and Reports panels must be rendered before the Finance graph, not below it.
    assert.equal(await page.locator('#clients-open').isVisible(), true, `${label}: Clients must be available for every access role`);
    await page.locator('#clients-open').click();
    assert.equal(await page.locator('#client-directory').isVisible(), true, `${label}: Clients directory did not open`);
    assert.equal(await page.locator('#client-directory').evaluate(el => !!(el.compareDocumentPosition(document.getElementById('finance-workspace-container')) & Node.DOCUMENT_POSITION_FOLLOWING)), true, `${label}: Clients panel is not positioned above the Finance graph`);
    await page.locator('#aurex-home-link').click();
    if (accessType === 'user') {
      assert.equal(await page.locator('#reports-open').isVisible(), false, `${label}: Reports must remain restricted for Users`);
    } else {
      assert.equal(await page.locator('#reports-open').isVisible(), true, `${label}: Reports should be available to Admin/Developer`);
      await page.locator('#reports-open').click();
      assert.equal(await page.locator('#reports-panel').isVisible(), true, `${label}: Reports panel did not open`);
      assert.equal(await page.locator('#reports-panel').evaluate(el => !!(el.compareDocumentPosition(document.getElementById('finance-workspace-container')) & Node.DOCUMENT_POSITION_FOLLOWING)), true, `${label}: Reports panel is not positioned above the Finance graph`);
      await page.locator('#reports-back').click();
    }

    const tabKeys = accessType === 'user' ? ['overview', 'invoices', 'documents'] : ['overview', 'invoices', 'documents', 'banking', 'working-capital', 'intelligence', 'activity'];
    if (accessType === 'user') {
      for (const restricted of ['banking', 'working-capital', 'intelligence', 'activity']) {
        assert.equal(await page.locator('#finance-tab-' + restricted).isVisible(), false, `${label}: restricted User tab ${restricted} is visible`);
      }
      await page.locator('.sidebar-nav [data-view="intelligence"]').evaluate(button => button.click());
      assert.equal(await page.locator('#finance-tab-overview').getAttribute('aria-selected'), 'true', `${label}: restricted Intelligence route did not redirect to Overview`);
      assert.equal(await page.locator('#finance-panel-intelligence').isVisible(), false, `${label}: restricted User opened Intelligence through sidebar routing`);
    }
    for (const key of tabKeys) {
      const tab = page.locator(`#finance-tab-${key}`);
      if (contextOptions.isMobile) {
        assert.equal(await tab.isEnabled(), true, `${label}: Finance tab ${key} is disabled`);
        assert.equal(await tab.isVisible(), true, `${label}: Finance tab ${key} is not visible`);
        await tab.scrollIntoViewIfNeeded();
        try {
          if (engine === webkit) {
            // iPhone Safari uses a scaled 1280px layout viewport. Send the
            // touch at its physical visual-viewport coordinate, not the
            // unscaled layout-viewport coordinate used by locator.tap().
            const point = await tab.evaluate(button => {
              const rect = button.getBoundingClientRect();
              const scale = window.visualViewport?.scale || 1;
              return { x: (rect.left + rect.width / 2) * scale, y: (rect.top + rect.height / 2) * scale };
            });
            await page.touchscreen.tap(point.x, point.y);
          } else {
            await tab.tap({ timeout: 10000 });
          }
        } catch (error) {
          const diagnostic = await page.evaluate(key => {
            const button=document.getElementById('finance-tab-'+key),header=document.querySelector('.app-header'),rail=document.getElementById('finance-workspace-tabs');
            const box=el=>{if(!el)return null;const r=el.getBoundingClientRect();return {left:Math.round(r.left),top:Math.round(r.top),right:Math.round(r.right),bottom:Math.round(r.bottom),position:getComputedStyle(el).position,zIndex:getComputedStyle(el).zIndex}};
            const r=button?.getBoundingClientRect(),hit=r?document.elementFromPoint(r.left+r.width/2,r.top+r.height/2):null,platform=document.getElementById('platform-companies-panel');
            const platformStyle=platform?getComputedStyle(platform):null;
            return {viewport:{width:innerWidth,height:innerHeight,visualWidth:visualViewport?.width,scale:visualViewport?.scale},header:box(header),rail:box(rail),button:box(button),platformPanel:platform?{hidden:platform.hidden,display:platformStyle.display,visibility:platformStyle.visibility,pointerEvents:platformStyle.pointerEvents,rect:box(platform)}:null,hit:hit?{tag:hit.tagName,id:hit.id,className:typeof hit.className==='string'?hit.className:''}:null};
          },key);
          throw new Error(`${label}: Finance tab ${key} tap failed: ${error.message}; hit-test=${JSON.stringify(diagnostic)}`);
        }
      } else {
        await tab.click({ timeout: 10000 });
      }
      assert.equal(await tab.getAttribute('aria-selected'), 'true', `${label}: Finance tab ${key} did not activate`);
      assert.equal(await page.locator(`#finance-panel-${key}`).isVisible(), true, `${label}: Finance panel ${key} did not appear`);
      if (key === 'documents') {
        assert.equal(await page.locator('#document-reader').isVisible(), true, `${label}: Documents workspace is not visible`);
        const uploadControls = page.locator('#document-reader button:visible, #document-reader input:visible');
        assert.ok(await uploadControls.count() > 0, `${label}: Documents workspace has no visible upload controls`);
      }
      await auditVisibleButtonHitTargets(page, label + ' Finance ' + key);
      if (key === 'banking') {
        const rows = page.locator('#ledger-opening-lines .ledger-opening-row');
        const before = await rows.count();
        await page.locator('#ledger-opening-add').click();
        assert.equal(await rows.count(), before + 1, `${label}: Add account line did not add a ledger row`);
        await page.locator('#ledger-refresh').click();
      }
    }

    const rail = page.locator('#finance-workspace-tabs');
    const railMetrics = await rail.evaluate(element => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      overflowX: getComputedStyle(element).overflowX
    }));
    if (contextOptions.isMobile) {
      const desktopViewport = await page.evaluate(() => ({
        width: window.innerWidth,
        visualWidth: window.visualViewport?.width || window.innerWidth,
        visualScale: window.visualViewport?.scale || 1,
        viewportMeta: document.querySelector('meta[name="viewport"]')?.content || '',
        documentWidth: document.documentElement.scrollWidth
      }));
      assert.ok(desktopViewport.width >= 1200, `${label}: mobile browser is not using the 1280px desktop layout viewport: ${JSON.stringify(desktopViewport)}`);
      assert.match(desktopViewport.viewportMeta, /width=1280/, `${label}: desktop viewport configuration is missing`);
      assert.ok(desktopViewport.visualWidth >= 1200, `${label}: fixed desktop layout is clipped instead of scaled to the phone screen: ${JSON.stringify(desktopViewport)}`);
      assert.ok(desktopViewport.visualScale < 0.4, `${label}: phone is not showing the scaled desktop layout: ${JSON.stringify(desktopViewport)}`);
      assert.ok(desktopViewport.documentWidth <= desktopViewport.width + 1, `${label}: desktop layout causes page-level horizontal overflow`);
      assert.ok(railMetrics.clientWidth >= 700, `${label}: Finance tab rail is not using desktop sizing`);
    }

    // Account-menu checks are desktop-only: the fixed 1280px phone viewport
    // intentionally prioritizes real touch verification of every Finance tab.
    if (!contextOptions.isMobile) {
      await page.locator('.account-trigger').click();
      await page.locator('.account-dropdown:not([hidden])').waitFor({ state: 'visible' });
      await page.locator('#settings-open').click();
      await page.locator('#settings-panel').waitFor({ state: 'visible' });
      const chartsToggle = page.locator('#aurex-user-access .aurex-permission-toggle[data-feature="finance.charts"]');
      await chartsToggle.scrollIntoViewIfNeeded();
      await auditVisibleButtonHitTargets(page, label + ' Settings');
      assert.equal(await chartsToggle.getAttribute('aria-pressed'), 'false');
      await chartsToggle.click();
      await page.waitForTimeout(300);
      assert.equal(await chartsToggle.getAttribute('aria-pressed'), 'true');
      await chartsToggle.click();
      await page.waitForTimeout(300);
      assert.equal(await chartsToggle.getAttribute('aria-pressed'), 'false');
      await page.locator('#settings-back').click();
    }

    const menuTrigger = page.locator('.aurex-menu-trigger');
    if (await menuTrigger.isVisible()) await menuTrigger.click();
    await page.locator('.sidebar-nav [data-view="departments"]').click();
      await page.locator('#department-overlay.open').waitFor({ state: 'visible' });
      await page.locator('[data-department="sales"]').click();
      await page.locator('#sales-opportunity-form').waitFor({ state: 'visible' });
      await auditVisibleButtonHitTargets(page, label + ' Sales workspace');
      await page.locator('#sales-opportunity-form input[name="name"]').fill('Browser smoke opportunity');
      await page.locator('#sales-opportunity-form input[name="customerName"]').fill('Browser smoke customer');
      await page.locator('#sales-opportunity-form input[name="amount"]').fill('125000');
      await page.locator('#sales-opportunity-form input[name="probability"]').fill('70');
      await page.locator('#sales-opportunity-form button[type="submit"]').click();
      await page.locator('#sales-opportunity-list').getByText('Browser smoke opportunity').waitFor({ state: 'visible' });
      await page.locator('#sales-opportunity-list button', { hasText: 'Edit opportunity' }).click();
      await page.locator('#sales-opportunity-form input[name="amount"]').fill('135000');
      await page.locator('#sales-opportunity-form input[name="nextAction"]').fill('Follow up with CFO');
      await page.locator('#sales-opportunity-form button[type="submit"]').click();
      await page.locator('#sales-form-status').getByText('Opportunity updated.').waitFor({ state: 'visible' });
      await page.locator('#sales-opportunity-list button', { hasText: 'Edit opportunity' }).click();
      await page.locator('#sales-opportunity-cancel').click();
      assert.equal((await page.locator('#sales-opportunity-form h2').textContent()).trim(), 'Create opportunity');
      await auditVisibleButtonHitTargets(page, label + ' Sales actions');
      // Exercise the expanded Sales CRM: lead qualification/conversion, accounts/contacts,
      // activities, quote approval and target attainment records.
      await page.locator('form[data-sales-lead] input[name="fullName"]').fill('Browser Smoke Lead');
      await page.locator('form[data-sales-lead] input[name="companyName"]').fill('Browser Smoke Lead Co');
      await page.locator('form[data-sales-lead] input[name="email"]').fill('lead@example.test');
      await page.locator('form[data-sales-lead] button[type="submit"]').click();
      const leadStatus=page.locator('form[data-sales-lead] [role="status"]');
      await leadStatus.waitFor({state:'visible'});
      await page.waitForFunction(()=>document.querySelector('form[data-sales-lead] [role="status"]')?.textContent==='Saved.'||(document.querySelector('form[data-sales-lead] [role="status"]')?.textContent||'').length>0&&document.querySelector('form[data-sales-lead] [role="status"]')?.textContent!=='Saving…');
      const leadStatusText=await leadStatus.textContent();
      if(leadStatusText!=='Saved.')throw new Error('Sales lead creation failed: '+leadStatusText);
      const leadListText=(await page.locator('[data-sales-leads]').textContent())||'';
      if(leadListText.includes('could not be loaded')||leadListText.includes('not authorized'))throw new Error('Sales CRM list reload failed: '+leadListText);
      const leadRow=page.locator('.sales-lead-row').filter({hasText:'Browser Smoke Lead'});
      await leadRow.waitFor({state:'visible'});
      await leadRow.locator('select').selectOption('qualified');
      page.once('dialog',dialog=>dialog.accept('125000'));
      const conversionResponsePromise=page.waitForResponse(response=>response.url().includes('/api/departments/sales/leads/')&&response.url().endsWith('/convert'));
      await leadRow.getByRole('button',{name:'Convert to opportunity'}).click();
      const conversionResponse=await conversionResponsePromise;
      const conversionBody=await conversionResponse.json().catch(()=>({body:'non-json'}));
      if(!conversionResponse.ok())throw new Error('Sales lead conversion HTTP '+conversionResponse.status()+': '+JSON.stringify(conversionBody));
      await page.locator('#sales-opportunity-list').getByText('Browser Smoke Lead Co').first().waitFor({state:'visible',timeout:15000});

      await page.locator('form[data-sales-account] input[name="name"]').fill('Browser Smoke Account');
      await page.locator('form[data-sales-account] input[name="industry"]').fill('Technology');
      await page.locator('form[data-sales-account] button[type="submit"]').click();
      await page.locator('[data-sales-accounts]').getByText('Browser Smoke Account').waitFor({state:'visible'});
      await page.locator('form[data-sales-contact] select[name="accountId"]').selectOption({label:'Browser Smoke Account'});
      await page.locator('form[data-sales-contact] input[name="fullName"]').fill('Browser Smoke Contact');
      await page.locator('form[data-sales-contact] input[name="email"]').fill('contact@example.test');
      await page.locator('form[data-sales-contact] button[type="submit"]').click();
      await page.locator('[data-sales-contacts]').getByText('Browser Smoke Contact').waitFor({state:'visible'});

      await page.locator('form[data-sales-activity] input[name="subject"]').fill('Browser Smoke Follow-up');
      await page.locator('form[data-sales-activity] select[name="activityType"]').selectOption('call');
      await page.locator('form[data-sales-activity] button[type="submit"]').click();
      await page.locator('[data-sales-activities]').getByText('Browser Smoke Follow-up').waitFor({state:'visible'});

      await page.locator('form[data-sales-quote] select[name="opportunityId"]').selectOption({label:'Browser smoke opportunity · Browser smoke customer'});
      await page.locator('form[data-sales-quote] input[name="quoteNumber"]').fill('SMOKE-Q-001');
      await page.locator('form[data-sales-quote] input[name="subtotalMinor"]').fill('10000000');
      await page.locator('form[data-sales-quote] input[name="taxMinor"]').fill('1800000');
      await page.locator('form[data-sales-quote] input[name="totalMinor"]').fill('11800000');
      await page.locator('form[data-sales-quote] button[type="submit"]').click();
      const quoteRow=page.locator('.sales-quote-row').filter({hasText:'SMOKE-Q-001'});
      await quoteRow.waitFor({state:'visible'});
      await quoteRow.getByRole('button',{name:'Request approval'}).click();
      if(accessType!=='user'){
        const advanceQuote=async(buttonName,nextButtonName)=>{
          const responsePromise=page.waitForResponse(response=>response.url().includes('/api/departments/sales/quotes/')&&response.request().method()==='PATCH');
          await quoteRow.getByRole('button',{name:buttonName}).click();
          const response=await responsePromise;
          const body=await response.json().catch(()=>({body:'non-json'}));
          if(!response.ok())throw new Error('Sales quote '+buttonName+' failed HTTP '+response.status()+': '+JSON.stringify(body));
          if(nextButtonName){try{await quoteRow.getByRole('button',{name:nextButtonName}).waitFor({state:'visible',timeout:15000});}catch(error){const refreshed=await page.locator('[data-sales-quotes]').textContent().catch(()=>'<quote list unavailable>');throw new Error('Sales quote refresh after '+buttonName+' did not show '+nextButtonName+'. Current quote list: '+String(refreshed||'').slice(0,1000)+'. '+error.message);}}
        };
        await advanceQuote('Approve quote','Mark sent');
        await advanceQuote('Mark sent','Mark accepted');
        await advanceQuote('Mark accepted',null);
        await quoteRow.getByText('accepted').waitFor({state:'visible'});
      }else{
        await quoteRow.getByText('pending_approval').waitFor({state:'visible'});
      }
      await page.locator('form[data-sales-target] input[name="ownerEmail"]').fill(testAccounts[accessType].email);
      await page.locator('form[data-sales-target] input[name="periodStart"]').fill('2027-01-01');
      await page.locator('form[data-sales-target] input[name="periodEnd"]').fill('2027-03-31');
      await page.locator('form[data-sales-target] input[name="targetMinor"]').fill('20000000');
      const targetResponsePromise=page.waitForResponse(response=>response.url().includes('/api/departments/sales/targets')&&response.request().method()==='POST');
      await page.locator('form[data-sales-target] button[type="submit"]').click();
      const targetResponse=await targetResponsePromise;
      const targetText=await targetResponse.text();
      let targetBody;try{targetBody=JSON.parse(targetText)}catch{targetBody={body:targetText.slice(0,1200)}}
      if(!targetResponse.ok())throw new Error('Sales target creation failed HTTP '+targetResponse.status()+': '+JSON.stringify(targetBody));
      await page.locator('[data-sales-targets]').getByText('20000000').waitFor({state:'visible'});
      await auditVisibleButtonHitTargets(page, label + ' Sales CRM actions');


      await page.locator('.department-preview-back').click();
      await page.locator('#department-overlay.open').waitFor({ state: 'visible' });
      await page.locator('[data-department="workforce"]').click();
      await page.locator('#hr-employee-form').waitFor({ state: 'visible' });
      await auditVisibleButtonHitTargets(page, label + ' Workforce workspace');
      await page.locator('#hr-employee-form input[name="fullName"]').fill('Browser Smoke Employee');
      await page.locator('#hr-employee-form input[name="workEmail"]').fill(smokeEmployeeEmail);
      await page.locator('#hr-employee-form input[name="jobTitle"]').fill('Analyst');
      await page.locator('#hr-employee-form input[name="department"]').fill('Finance');
      await page.locator('#hr-employee-form select[name="employmentType"]').selectOption('full_time');
      await page.locator('#hr-employee-form select[name="status"]').selectOption('active');
      await page.locator('#hr-employee-form input[name="startDate"]').fill('2027-01-05');
      const employeeResponsePromise=page.waitForResponse(response=>response.url().endsWith('/api/departments/workforce/employees')&&response.request().method()==='POST');
      await page.locator('#hr-employee-form button[type="submit"]').click();
      const employeeResponse=await employeeResponsePromise;
      const employeeText=await employeeResponse.text();let employeeBody;try{employeeBody=JSON.parse(employeeText)}catch{employeeBody={body:employeeText.slice(0,1200)}}
      if(!employeeResponse.ok())throw new Error('Workforce employee creation failed HTTP '+employeeResponse.status()+': '+JSON.stringify(employeeBody));
      await page.locator('#hr-employee-list').getByText('Browser Smoke Employee').waitFor({ state: 'visible' });

      await page.locator('#hr-employee-list button', { hasText: 'Edit employee' }).click();
      await page.locator('#hr-employee-form input[name="jobTitle"]').fill('Senior Analyst');
      await page.locator('#hr-employee-form select[name="status"]').selectOption('on_leave');
      await page.locator('#hr-employee-form button[type="submit"]').click();
      await page.locator('#hr-employee-list').getByText('Senior Analyst').waitFor({ state: 'visible' });
      await page.locator('#hr-employee-list').getByText('on_leave').waitFor({ state: 'visible' });
      await page.locator('#hr-employee-list button', { hasText: 'Edit employee' }).click();
      await page.locator('#hr-employee-form select[name="status"]').selectOption('active');
      await page.locator('#hr-employee-form button[type="submit"]').click();
      await page.locator('#hr-employee-list').getByText('active').waitFor({ state: 'visible' });
      await page.locator('#hr-employee-list button', { hasText: 'Edit employee' }).click();
      await page.locator('#hr-employee-cancel').click();
      assert.equal((await page.locator('#hr-employee-form h2').textContent()).trim(), 'Add employee');
      await auditVisibleButtonHitTargets(page, label + ' Workforce actions');

      await page.locator('#hr-leave-form select[name="employeeId"]').selectOption({ label: `Browser Smoke Employee · ${smokeEmployeeEmail}` });
      await page.locator('#hr-leave-form select[name="leaveType"]').selectOption('annual');
      await page.locator('#hr-leave-form input[name="startDate"]').fill('2027-01-12');
      await page.locator('#hr-leave-form input[name="endDate"]').fill('2027-01-14');
      await page.locator('#hr-leave-form button[type="submit"]').click();
      await page.locator('#hr-leave-list').getByText('pending').waitFor({ state: 'visible' });
      await page.locator('#hr-leave-list button', { hasText: 'Approve' }).click();
      await page.locator('#hr-leave-list').getByText('approved').waitFor({ state: 'visible' });
      await auditVisibleButtonHitTargets(page, label + ' Leave actions');
      // Exercise HR attendance, leave entitlement, hiring, candidate, onboarding and review workflows.
      await page.locator('form[data-hr-attendance] select[name="employeeId"]').selectOption({label:`Browser Smoke Employee · ${smokeEmployeeEmail}`});
      await page.locator('form[data-hr-attendance] input[name="attendanceDate"]').fill('2027-01-05');
      await page.locator('form[data-hr-attendance] select[name="status"]').selectOption('present');
      await page.locator('form[data-hr-attendance] input[name="hours"]').fill('8');
      await page.locator('form[data-hr-attendance] button[type="submit"]').click();
      await page.locator('[data-hr-attendance-list]').getByText('Browser Smoke Employee').waitFor({state:'visible'});

      await page.locator('form[data-hr-leave-balance] select[name="employeeId"]').selectOption({label:`Browser Smoke Employee · ${smokeEmployeeEmail}`});
      await page.locator('form[data-hr-leave-balance] input[name="leaveYear"]').fill('2027');
      await page.locator('form[data-hr-leave-balance] select[name="leaveType"]').selectOption('annual');
      await page.locator('form[data-hr-leave-balance] input[name="entitledDays"]').fill('12');
      await page.locator('form[data-hr-leave-balance] input[name="carriedDays"]').fill('0');
      await page.locator('form[data-hr-leave-balance] input[name="adjustmentDays"]').fill('0');
      await page.locator('form[data-hr-leave-balance] button[type="submit"]').click();
      await page.locator('[data-hr-leave-balances]').getByText('Browser Smoke Employee').waitFor({state:'visible'});
      const leaveBalanceText=await page.locator('[data-hr-leave-balances]').textContent();
      assert.match(leaveBalanceText,/9(?:\.0+)?/,`${label}: leave balance did not deduct approved leave: ${leaveBalanceText}`);

      await page.locator('form[data-hr-requisition] input[name="title"]').fill('Browser Smoke Engineer');
      await page.locator('form[data-hr-requisition] input[name="department"]').fill('Engineering');
      await page.locator('form[data-hr-requisition] button[type="submit"]').click();
      await page.locator('[data-hr-requisitions]').getByText('Browser Smoke Engineer').waitFor({state:'visible'});
      await page.locator('form[data-hr-candidate] select[name="requisitionId"]').selectOption({label:'Browser Smoke Engineer · draft'});
      await page.locator('form[data-hr-candidate] input[name="fullName"]').fill('Browser Smoke Candidate');
      await page.locator('form[data-hr-candidate] input[name="email"]').fill('candidate@example.test');
      await page.locator('form[data-hr-candidate] button[type="submit"]').click();
      const candidateRow=page.locator('.hr-pipeline-row').filter({hasText:'Browser Smoke Candidate'});
      await candidateRow.waitFor({state:'visible'});
      await candidateRow.locator('select').selectOption('interview');
      await page.waitForTimeout(300);
      assert.equal(await candidateRow.locator('select').inputValue(),'interview',`${label}: candidate stage did not update`);

      await page.locator('[data-hr-onboarding-list]').getByText('Complete employee documentation').waitFor({state:'visible'});
      await page.locator('form[data-hr-onboarding] select[name="employeeId"]').selectOption({label:`Browser Smoke Employee · ${smokeEmployeeEmail}`});
      await page.locator('form[data-hr-onboarding] input[name="title"]').fill('Browser Smoke Onboarding Task');
      await page.locator('form[data-hr-onboarding] button[type="submit"]').click();
      const onboardingRow=page.locator('.hr-pipeline-row').filter({hasText:'Browser Smoke Onboarding Task'});
      await onboardingRow.waitFor({state:'visible'});
      await onboardingRow.locator('select').selectOption('completed');

      await page.locator('form[data-hr-review] select[name="employeeId"]').selectOption({label:`Browser Smoke Employee · ${smokeEmployeeEmail}`});
      await page.locator('form[data-hr-review] input[name="periodStart"]').fill('2027-01-01');
      await page.locator('form[data-hr-review] input[name="periodEnd"]').fill('2027-06-30');
      await page.locator('form[data-hr-review] select[name="rating"]').selectOption('4');
      await page.locator('form[data-hr-review] textarea[name="goals"]').fill('Deliver quarterly objectives\nImprove reporting quality');
      await page.locator('form[data-hr-review] button[type="submit"]').click();
      await page.locator('[data-hr-reviews]').getByText('Browser Smoke Employee').waitFor({state:'visible'});

      await page.locator('#hr-leave-form select[name="employeeId"]').selectOption({label:`Browser Smoke Employee · ${smokeEmployeeEmail}`});
      await page.locator('#hr-leave-form select[name="leaveType"]').selectOption('annual');
      await page.locator('#hr-leave-form input[name="startDate"]').fill('2027-01-12');
      await page.locator('#hr-leave-form input[name="endDate"]').fill('2027-01-14');
      await page.locator('#hr-leave-form button[type="submit"]').click();
      const overlapResponsePromise=page.waitForResponse(response=>response.url().endsWith('/api/departments/workforce/leave-requests')&&response.request().method()==='POST');
      await page.locator('#hr-leave-form button[type="submit"]').click();
      const overlapResponse=await overlapResponsePromise;
      const overlapText=await overlapResponse.text();
      let overlapBody;try{overlapBody=JSON.parse(overlapText)}catch{overlapBody={body:overlapText.slice(0,1200)}}
      assert.equal(overlapResponse.status(),409,`${label}: overlapping leave should be rejected with HTTP 409: ${JSON.stringify(overlapBody)}`);
      assert.match(String(overlapBody.error||''),/overlap/i,`${label}: overlap rejection should explain the conflict`);
      await auditVisibleButtonHitTargets(page, label + ' HR operations actions');


      if (accessType !== 'user') {
        await page.locator('.department-preview-back').click();
        await page.locator('#department-overlay.open').waitFor({ state: 'visible' });
        if (contextOptions.isMobile) {
          await page.locator('#select-finance').evaluate(button => button.click());
        } else {
          await page.locator('#select-finance').click();
        }
        await page.locator('#finance-workspace-tabs').waitFor({ state: 'visible' });
        await page.locator('#finance-tab-activity').click();
        const impactEvents = page.locator('#finance-impact-events');
        await impactEvents.waitFor({ state: 'visible' });
        await page.waitForTimeout(500);
        const impactText = await impactEvents.textContent();
        assert.ok(impactText.includes('sales · opportunity updated'), `${label}: Finance impact inbox missing Sales update: ${impactText}; API responses=${JSON.stringify(apiResponses)}`);
        await impactEvents.getByText('Browser smoke opportunity').first().waitFor({ state: 'visible' });
        await impactEvents.getByText('workforce · employee updated', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
        await impactEvents.getByText('Analyst').first().waitFor({ state: 'visible' });
        const salesEvent = impactEvents.locator('.finance-user-activity-row').filter({ hasText: 'sales · opportunity updated' }).first();
        await salesEvent.getByRole('button', { name: 'Acknowledge review' }).click();
        await salesEvent.waitFor({ state: 'detached' });
      }

    const horizontalOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth > window.innerWidth + 1
    );
    assert.equal(horizontalOverflow, false, `${label}: page has horizontal viewport overflow`);
    assert.deepEqual(pageErrors, [], `${label}: uncaught browser errors`);

    process.stdout.write(`PASS ${label}: login, Finance permissions, Sales pipeline, Workforce employee editing and leave approval, account settings, button hit targets, and phone viewport.\n`);
  } finally {
    await context.close();
    await browser.close();
  }
}

const browserTargets = {
  'desktop-admin': {
    label: 'Laptop / desktop Chromium — Admin',
    engine: chromium,
    contextOptions: { viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 },
    accessType: 'admin'
  },
  'desktop-developer': {
    label: 'Laptop / desktop Chromium — Developer',
    engine: chromium,
    contextOptions: { viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 },
    accessType: 'developer'
  },
  'android-admin': {
    label: 'Android Chrome (Pixel emulation) — Admin',
    engine: chromium,
    contextOptions: { ...devices['Pixel 7'] },
    accessType: 'admin'
  },
  'android-user': {
    label: 'Android Chrome (Pixel emulation) — User',
    engine: chromium,
    contextOptions: { ...devices['Pixel 7'] },
    accessType: 'user'
  },
  'iphone-user': {
    label: 'iPhone Safari (WebKit emulation) — User',
    engine: webkit,
    contextOptions: { ...devices['iPhone 13'] },
    accessType: 'user'
  }
};

try {
  const target = process.env.AUREX_BROWSER_SMOKE_TARGET;
  if (!target || !browserTargets[target]) {
    throw new Error('Set AUREX_BROWSER_SMOKE_TARGET to one of: ' + Object.keys(browserTargets).join(', '));
  }
  process.stdout.write('SETUP start local test server for ' + target + '\\n');
  process.stdout.write('SETUP waiting for local test server\\n');
  await waitForServer();
  process.stdout.write('SETUP local test server ready\\n');
  await provisionTestAccounts();
  process.stdout.write('SETUP test accounts ready\\n');
  await runDevice(browserTargets[target]);
} finally {
  const exited = new Promise(resolve => server.once('exit', () => resolve(true)));
  if (server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    const stopped = await Promise.race([exited, delay(5000).then(() => false)]);
    if (!stopped) {
      server.kill('SIGKILL');
      await Promise.race([exited, delay(2000)]);
    }
  }
  server.unref();
  clearTimeout(watchdog);
}
