import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresRouter } from '../routes/postgres-router.js';

test('PostgreSQL router registers its async Finance and account routes', () => {
  const router=createPostgresRouter({
    db:{query:async()=>({rows:[],rowCount:0}),transaction:async work=>work({query:async()=>({rows:[],rowCount:0})})},
    accessGateEnabled:true,
    documentStorage:{upload:async()=>({}),download:async()=>Buffer.alloc(0),remove:async()=>{}}
  });
  assert.equal(typeof router,'function');
  assert.ok(Array.isArray(router.stack));
  const paths=router.stack.filter(layer=>layer.route).map(layer=>layer.route.path);
  assert.ok(paths.includes('/auth/login'));
  assert.ok(paths.includes('/ledger/post-transaction'));
  assert.ok(paths.includes('/finance/reports'));
  assert.ok(paths.includes('/company-documents'));
  assert.ok(paths.includes('/budgets'));
});


test('PostgreSQL demo mode provisions the reserved Finance workspace and authenticates automatically', async t => {
  const express = (await import('express')).default;
  const saved = {
    mode: process.env.AUREX_DEMO_MODE,
    email: process.env.AUREX_DEMO_LOGIN_EMAIL,
    password: process.env.AUREX_DEMO_LOGIN_PASSWORD
  };
  process.env.AUREX_DEMO_MODE = '1';
  process.env.AUREX_DEMO_LOGIN_EMAIL = 'demo@aurex.ai';
  process.env.AUREX_DEMO_LOGIN_PASSWORD = 'AurexDemo@2026';
  let user = null;
  const client = {
    async query(sql, values = []) {
      if (sql.startsWith('SELECT id FROM app_users')) {
        return { rows: user ? [{ id: user.id }] : [], rowCount: user ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO app_users')) {
        user = {
          id: values[0], email: values[1], password_hash: values[2], password_salt: values[3],
          active: 1, company_id: 'aurex-demo-company', role: 'admin', departments_json: '["finance"]'
        };
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE app_users')) {
        user = { ...user, password_hash: values[0], password_salt: values[1], active: 1,
          email_verified: 1, company_id: 'aurex-demo-company', role: 'admin', departments_json: '["finance"]' };
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const db = {
    async transaction(work) { return work(client); },
    async query(sql) {
      if (sql.startsWith('SELECT id,email,password_hash,password_salt,active,company_id,role,departments_json FROM app_users')) {
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createPostgresRouter({ db, accessGateEnabled: false }));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    for (const [key, value] of Object.entries({
      AUREX_DEMO_MODE: saved.mode,
      AUREX_DEMO_LOGIN_EMAIL: saved.email,
      AUREX_DEMO_LOGIN_PASSWORD: saved.password
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@aurex.ai', password: 'AurexDemo@2026' })
  });
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.user.email, 'demo@aurex.ai');
  assert.equal(result.user.role, 'admin');
  assert.deepEqual(result.user.departments, ['finance']);
  assert.ok(String(response.headers.get('set-cookie')).includes('aurex_session='));
  assert.equal(user.company_id, 'aurex-demo-company');
});


test('PostgreSQL router covers every API endpoint used by the Finance frontend', async () => {
  const { readFile } = await import('node:fs/promises');
  const uiFiles = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/aurex-workspace.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/aurex-finance-layout.js', import.meta.url), 'utf8')
  ]);
  const ui = uiFiles.join('\n');
  const router = await readFile(new URL('../routes/postgres-router.js', import.meta.url), 'utf8');
  const apiBases = new Set([...ui.matchAll(/(?:fetch|apiFetch|requestJson)\s*\(\s*[\x60'"](\/api\/[^\x60'"\s?]+)/g)]
    .map(match => match[1].replace(/\/+$/, '')));
  const routes = [...router.matchAll(/router\.(?:get|post|put|patch|delete)\s*\(\s*['"](\/[^'"]+)/g)]
    .map(match => '/api' + match[1]);
  const unmatched = [...apiBases].filter(path => !routes.some(route => path === route || route.startsWith(path + '/') ||
    path.startsWith(route.replace(/:[^/]+/g, ''))));
  assert.deepEqual(unmatched, [], 'Finance UI API calls missing PostgreSQL routes');
});


test('Finance workspace state is stored per company and ignores unknown top-level keys', async t => {
  const express = (await import('express')).default;
  let stored = null;
  let scopedCompany = null;
  const db = {
    async query(sql, values = []) {
      scopedCompany = values[0] || scopedCompany;
      if (sql.startsWith('SELECT state_json')) {
        return { rows: stored ? [{ state_json: stored, updated_at: '2026-12-14T00:00:00.000Z' }] : [], rowCount: stored ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO finance_workspace_state')) {
        stored = JSON.parse(values[1]);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    async transaction(work) { return work({ query: db.query }); }
  };
  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    req.user = { id: 'user-1', company_id: 'company-1', role: 'admin', departments: ['finance'] };
    next();
  });
  app.use('/api', createPostgresRouter({ db, accessGateEnabled: false }));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/finance/workspace-state';
  const save = await fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: { cash: 12345, transactions: [{ id: 't-1', amount: 250 }], unknownSecret: 'discard-me' } }) });
  assert.equal(save.status, 200, await save.clone().text());
  assert.equal(scopedCompany, 'company-1');
  const load = await fetch(base);
  assert.equal(load.status, 200);
  const payload = await load.json();
  assert.equal(payload.state.cash, 12345);
  assert.deepEqual(payload.state.transactions, [{ id: 't-1', amount: 250 }]);
  assert.equal('unknownSecret' in payload.state, false);
});
