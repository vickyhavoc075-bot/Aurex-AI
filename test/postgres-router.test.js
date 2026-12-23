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
  assert.ok(paths.includes('/finance/payroll/runs'));
  assert.ok(paths.includes('/finance/payroll/runs/:id/approve'));
  assert.ok(paths.includes('/finance/payroll/runs/:id/post'));
      assert.ok(paths.includes('/finance/payroll/runs/:id/pay-net'));
  assert.ok(paths.includes('/finance/payroll/liabilities'));
  assert.ok(paths.includes('/finance/payroll/liabilities/:id/pay'));
  assert.ok(paths.includes('/finance/loans'));
  assert.ok(paths.includes('/finance/loans/:id/installments'));
  assert.ok(paths.includes('/finance/loans/:id/installments/:number/settle'));
  assert.ok(paths.includes('/finance/recurring'));
  assert.ok(paths.includes('/finance/periods'));
  assert.ok(paths.includes('/finance/periods/:id/close'));
  assert.ok(paths.includes('/finance/notes'));
  assert.ok(paths.includes('/finance/notes/:id/refund'));
  assert.ok(paths.includes('/finance/fx/revalue'));
  assert.ok(paths.includes('/finance/reports'));
  assert.ok(paths.includes('/company-documents'));
  assert.ok(paths.includes('/budgets'));
  assert.ok(paths.includes('/departments/:department/business-events'));
  assert.ok(paths.includes('/departments/:department/business-events/:deliveryId/acknowledge'));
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



test('PostgreSQL demo account does not block first-company workspace creation', async t => {
  const express=(await import('express')).default;
  const saved={mode:process.env.AUREX_DEMO_MODE,email:process.env.AUREX_DEMO_LOGIN_EMAIL};
  process.env.AUREX_DEMO_MODE='1';process.env.AUREX_DEMO_LOGIN_EMAIL='demo@aurex.ai';
  const statements=[];
  const client={async query(sql,values=[]){statements.push({sql,values});if(sql.includes('SELECT COUNT(*)::int AS count FROM app_users WHERE lower(email)<>lower($1)'))return {rows:[{count:0}],rowCount:1};return {rows:[],rowCount:1};}};
  const db={async query(sql){if(sql.includes('SELECT COUNT(*)::int AS count FROM app_users WHERE lower(email)<>lower($1)'))return {rows:[{count:0}],rowCount:1};return {rows:[],rowCount:0};},async transaction(work){return work(client);}};
  const app=express();app.use(express.json());app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));if(saved.mode===undefined)delete process.env.AUREX_DEMO_MODE;else process.env.AUREX_DEMO_MODE=saved.mode;if(saved.email===undefined)delete process.env.AUREX_DEMO_LOGIN_EMAIL;else process.env.AUREX_DEMO_LOGIN_EMAIL=saved.email;});
  const status=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/status');
  assert.deepEqual(await status.json(),{hasUsers:false});
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/bootstrap-admin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({companyName:'Test Company',email:'owner@example.com',password:'StrongPassword123!'})});
  assert.equal(response.status,201,await response.clone().text());
  assert.ok(statements.some(item=>item.sql.startsWith('INSERT INTO companies')));
  assert.ok(statements.some(item=>item.sql.startsWith('INSERT INTO app_users')));
  const userInsert=statements.find(item=>item.sql.startsWith('INSERT INTO app_users'));
  assert.match(userInsert.sql,/VALUES\(\$1,\$2,\$3,\$4,1,0,/);
});

test('PostgreSQL demo mode still permits ordinary employee credentials', async t => {
  const crypto=await import('node:crypto'),express=(await import('express')).default;
  const saved={mode:process.env.AUREX_DEMO_MODE,email:process.env.AUREX_DEMO_LOGIN_EMAIL,password:process.env.AUREX_DEMO_LOGIN_PASSWORD};
  process.env.AUREX_DEMO_MODE='1';process.env.AUREX_DEMO_LOGIN_EMAIL='demo@aurex.ai';process.env.AUREX_DEMO_LOGIN_PASSWORD='DemoPassword123!';
  const password='EmployeePassword123!',salt='test-salt',hash=crypto.scryptSync(password,salt,64).toString('hex');
  const employee={id:'employee-1',email:'owner@example.com',password_hash:hash,password_salt:salt,active:1,company_id:'company-1',role:'admin',departments_json:'["finance"]'};
  const db={async query(sql){if(sql.startsWith('SELECT id,email,password_hash,password_salt,active,company_id,role,departments_json FROM app_users'))return {rows:[employee],rowCount:1};return {rows:[],rowCount:0};},async transaction(work){return work({async query(){return {rows:[],rowCount:1};}});}};
  const app=express();app.use(express.json());app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));for(const [key,value] of Object.entries({AUREX_DEMO_MODE:saved.mode,AUREX_DEMO_LOGIN_EMAIL:saved.email,AUREX_DEMO_LOGIN_PASSWORD:saved.password})){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:employee.email,password})});
  assert.equal(response.status,200,await response.clone().text());
  assert.equal((await response.json()).user.email,employee.email);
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
  const routePattern=value=>'^'+value.split('/').map(segment=>segment.startsWith(':')?'[^/]+':segment).join('/')+'(?:/|$)';
  const unmatched = [...apiBases].filter(path => !routes.some(route =>
    new RegExp(routePattern(route)).test(path)||new RegExp(routePattern(path)).test(route)
  ));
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



test('Finance workspace state respects user intelligence and banking feature permissions',async t=>{
  const express=(await import('express')).default;
  let stored={cash:500,buffer:100,speed:3,swept:0,recurringFlows:[{id:'rent'}],advances:[{id:'advance'}],capital:[{id:'capital'}],log:['admin-only'],transactions:[{type:'paid',amount:10},{type:'sales',amount:20}]};
  const db={
    async query(sql,values=[]){
      if(sql.startsWith('SELECT state_json'))return {rows:[{state_json:stored,updated_at:'2026-12-20T00:00:00.000Z'}],rowCount:1};
      if(sql.startsWith('SELECT feature_key,allowed'))return {rows:[],rowCount:0};
      if(sql.startsWith('INSERT INTO finance_workspace_state')){stored=JSON.parse(values[1]);return {rows:[],rowCount:1};}
      return {rows:[],rowCount:0};
    }
  };
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'user-1',company_id:'company-1',role:'user',departments:['finance']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:false}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/finance/workspace-state';
  const save=await fetch(base,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:{
    cash:999,buffer:999,speed:0,swept:999,recurringFlows:[],advances:[],capital:[],log:[],
    transactions:[{type:'paid',amount:999},{type:'sales',amount:30}]
  }})});
  assert.equal(save.status,200,await save.clone().text());
  assert.equal(stored.cash,500);
  assert.equal(stored.buffer,100);
  assert.deepEqual(stored.recurringFlows,[{id:'rent'}]);
  assert.deepEqual(stored.advances,[{id:'advance'}]);
  assert.deepEqual(stored.capital,[{id:'capital'}]);
  assert.deepEqual(stored.log,['admin-only']);
  assert.deepEqual(stored.transactions,[{type:'paid',amount:10},{type:'sales',amount:30}]);
  const load=await fetch(base);assert.equal(load.status,200);
  const payload=await load.json();
  assert.equal('cash' in payload.state,false);
  assert.equal('log' in payload.state,false);
  assert.deepEqual(payload.state.transactions,[{type:'sales',amount:30}]);
});


test('company employee routes cannot duplicate, demote or disable the existing Admin', async t => {
  const express=(await import('express')).default;
  const calls=[];
  const db={
    async query(){return {rows:[],rowCount:0};},
    async transaction(work){
      return work({async query(sql,values=[]){calls.push({sql,values});return {rows:[],rowCount:0};}});
    }
  };
  const app=express();
  app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'company-1',role:'admin',departments:['finance']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api';
  const duplicate=await fetch(base+'/account/users',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'second-admin@example.com',password:'StrongPassword123!',role:'admin',departments:['finance']})});
  assert.equal(duplicate.status,400);
  const demote=await fetch(base+'/account/users/reserved-admin/permissions',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:'user',departments:['finance']})});
  assert.equal(demote.status,404);
  const disable=await fetch(base+'/account/users/reserved-admin/disable',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(disable.status,404);
  const updates=calls.filter(item=>item.sql.startsWith('UPDATE app_users'));
  assert.equal(updates.length,2);
  assert.ok(updates.every(item=>item.sql.includes('role=$')));
  assert.ok(updates.every(item=>item.values.includes('user')));
});


test('department event inbox enforces employee department access and company scoping',async t=>{
  const express=(await import('express')).default;
  const queries=[];
  const db={
    async query(sql,values=[]){queries.push({sql,values});if(sql.includes('FROM business_event_deliveries'))return {rows:[{id:'delivery-1',event_id:'event-1',status:'pending',payload_json:{party:'Client A'}}],rowCount:1};return {rows:[],rowCount:0};},
    async transaction(work){return work({async query(sql,values=[]){queries.push({sql,values});if(sql.includes('SELECT id,event_id,status FROM business_event_deliveries'))return {rows:[{id:'delivery-1',event_id:'event-1',status:'pending'}],rowCount:1};return {rows:[],rowCount:1};}});}
  };
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'sales-user',company_id:'tenant-a',role:'user',departments:['sales']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/departments';
  const forbidden=await fetch(base+'/workforce/business-events');
  assert.equal(forbidden.status,403);
  assert.equal(queries.length,0);
  const inbox=await fetch(base+'/sales/business-events');
  assert.equal(inbox.status,200);
  assert.equal((await inbox.json()).events[0].id,'delivery-1');
  const read=queries.find(x=>x.sql.includes('FROM business_event_deliveries'));
  assert.ok(read.values.includes('tenant-a'));
  assert.ok(read.values.includes('sales'));
  const ack=await fetch(base+'/sales/business-events/delivery-1/acknowledge',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(ack.status,200,await ack.clone().text());
  const lock=queries.find(x=>x.sql.includes('SELECT id,event_id,status FROM business_event_deliveries'));
  assert.ok(lock.values.includes('tenant-a'));
  assert.ok(lock.values.includes('sales'));
});


test('document approval and rejection are admin-only, tenant-scoped and audited',async t=>{
  const express=(await import('express')).default;
  const writes=[];
  let decision='pending';
  const client={async query(sql,values=[]){
    writes.push({sql,values});
    if(sql.includes('SELECT id,extraction_status,review_status,posted_journal_id FROM company_documents'))return {rows:[{id:'doc-1',extraction_status:'ready_for_review',review_status:decision,posted_journal_id:null}],rowCount:1};
    if(sql.includes('SELECT id,review_status,posted_journal_id FROM company_documents'))return {rows:[{id:'doc-1',review_status:decision,posted_journal_id:null}],rowCount:1};
    if(sql.includes("SET review_status='approved'")){decision='approved';return {rows:[],rowCount:1};}
    if(sql.includes("SET review_status='rejected'")){decision='rejected';return {rows:[],rowCount:1};}
    return {rows:[],rowCount:1};
  }};
  const db={async query(){return {rows:[],rowCount:0};},async transaction(work){return work(client);}};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'tenant-a',role:'admin',departments:['finance']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true,documentStorage:{upload:async()=>({}),download:async()=>Buffer.alloc(0),remove:async()=>{}}}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/company-documents/doc-1';
  const approved=await fetch(base+'/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note:'Checked source document'})});
  assert.equal(approved.status,200,await approved.clone().text());
  assert.equal(decision,'approved');
  assert.ok(writes.some(x=>x.values?.includes('document_approved')&&x.values.includes('tenant-a')));
  decision='pending';
  const missingReason=await fetch(base+'/reject',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(missingReason.status,400);
  const rejected=await fetch(base+'/reject',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note:'Amounts do not match source'})});
  assert.equal(rejected.status,200,await rejected.clone().text());
  assert.equal(decision,'rejected');
  assert.ok(writes.some(x=>x.values?.includes('document_rejected')&&x.values.includes('tenant-a')));
});

test('Sales opportunities and Workforce changes publish Finance events atomically',async t=>{
  const express=(await import('express')).default;
  const calls=[];
  const client={async query(sql,values=[]){
    calls.push({sql,values});
    if(sql.includes('INSERT INTO business_event_outbox'))return {rows:[{id:'event-'+calls.length}],rowCount:1};
    return {rows:[],rowCount:1};
  }};
  const db={async query(){return {rows:[],rowCount:0};},async transaction(work){return work(client);}};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'tenant-a',role:'admin',departments:['finance','sales','workforce']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api';
  const sales=await fetch(base+'/departments/sales/opportunities',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Expansion deal',customerName:'Client A',stage:'qualified',amountMinor:250000,currency:'INR',probability:40,expectedCloseDate:'2027-01-15'})});
  const salesBody=await sales.text();assert.equal(sales.status,201,salesBody);
  const workforce=await fetch(base+'/departments/workforce/employees',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fullName:'Employee A',workEmail:'employee-a@example.test',jobTitle:'Analyst',department:'Finance',employmentType:'full_time',status:'active',startDate:'2027-01-01'})});
  const workforceBody=await workforce.text();assert.equal(workforce.status,201,workforceBody);
  const events=calls.filter(x=>x.sql.includes('INSERT INTO business_event_outbox'));
  assert.equal(events.length,2);
  assert.ok(events.some(x=>x.values.includes('sales')&&x.values.includes('sales.opportunity_created')&&x.values.includes('tenant-a')));
  assert.ok(events.some(x=>x.values.includes('workforce')&&x.values.includes('workforce.employee_created')&&x.values.includes('tenant-a')));
  assert.equal(calls.filter(x=>x.sql.includes('INSERT INTO business_event_deliveries')).length,4);
  assert.ok(calls.some(x=>x.sql.includes('INSERT INTO sales_opportunities')));
  assert.ok(calls.some(x=>x.sql.includes('INSERT INTO hr_employees')));
});


test('normal Admin cannot provision a platform Developer account',async t=>{
  const express=(await import('express')).default;
  const db={async query(){throw new Error('database should not be reached')},async transaction(){throw new Error('database should not be reached')}};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'tenant-a',role:'admin',departments:['finance']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/create-account',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'developer@example.test',password:'StrongPassword123!',role:'developer'})
  });
  assert.equal(response.status,403,await response.clone().text());
});


test('Admin account creation provisions a Finance User with safe default feature permissions',async t=>{
  const express=(await import('express')).default;
  const calls=[];
  const db={
    async query(sql,values=[]){calls.push({sql,values});return {rows:[],rowCount:0};},
    async transaction(work){return work({async query(sql,values=[]){
      calls.push({sql,values});
      if(sql.includes("SELECT company_id FROM app_users WHERE role='admin'"))return {rows:[{company_id:'tenant-a'}],rowCount:1};
      return {rows:[],rowCount:0};
    }});}
  };
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'tenant-a',role:'admin',departments:['finance']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/create-account',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'finance-user@example.test',password:'StrongPassword123!',role:'user'})
  });
  assert.equal(response.status,201,await response.clone().text());
  const permissionWrites=calls.filter(x=>x.sql.includes('INSERT INTO app_user_feature_permissions'));
  assert.ok(permissionWrites.some(x=>x.values[2]==='finance.documents'&&x.values[3]===1));
  assert.ok(permissionWrites.some(x=>x.values[2]==='finance.charts'&&x.values[3]===0));
  assert.ok(permissionWrites.some(x=>x.values[2]==='finance.banking'&&x.values[3]===0));
});

test('platform Developer bootstrap requires its secret and binds the account to the existing Admin workspace',async t=>{
  const express=(await import('express')).default;
  const original=process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET;
  process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET='test-platform-bootstrap-secret-value-32-chars';
  t.after(()=>{if(original===undefined)delete process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET;else process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET=original;});
  const calls=[];
  const db={
    async query(sql,values=[]){calls.push({sql,values});return {rows:[],rowCount:0};},
    async transaction(work){return work({async query(sql,values=[]){
      calls.push({sql,values});
      if(sql.includes("SELECT company_id FROM app_users WHERE role='admin'"))return {rows:[{company_id:'tenant-a'}],rowCount:1};
      return {rows:[],rowCount:0};
    }});}
  };
  const app=express();app.use(express.json());app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/auth/bootstrap-developer';
  const denied=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'developer@example.test',password:'StrongPassword123!'})});
  assert.equal(denied.status,403);
  const created=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json','X-AUREX-Platform-Bootstrap':process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET},body:JSON.stringify({email:'developer@example.test',password:'StrongPassword123!'})});
  assert.equal(created.status,201,await created.clone().text());
  const insert=calls.find(x=>x.sql.includes("INSERT INTO app_users")&&x.sql.includes("'developer'"));
  assert.ok(insert);
  assert.ok(insert.values.includes('tenant-a'));
});


test('new Finance Users inherit the current department feature policy',async t=>{
  const express=(await import('express')).default;
  const calls=[];
  const db={
    async query(sql,values=[]){calls.push({sql,values});return {rows:[],rowCount:0};},
    async transaction(work){return work({async query(sql,values=[]){
      calls.push({sql,values});
      if(sql.includes("SELECT company_id FROM app_users WHERE role='admin'"))return {rows:[{company_id:'tenant-a'}],rowCount:1};
      if(sql.includes('SELECT DISTINCT ON (p.feature_key)'))return {rows:[
        {feature_key:'finance.documents',allowed:0},
        {feature_key:'finance.banking',allowed:1},
        {feature_key:'finance.charts',allowed:1},
        {feature_key:'finance.reports',allowed:1}
      ],rowCount:4};
      return {rows:[],rowCount:0};
    }});}
  };
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'tenant-a',role:'admin',departments:['finance']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/create-account',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'next-finance-user@example.test',password:'StrongPassword123!',role:'user'})
  });
  assert.equal(response.status,201,await response.clone().text());
  const writes=calls.filter(x=>x.sql.includes('INSERT INTO app_user_feature_permissions'));
  const allowed=Object.fromEntries(writes.map(x=>[x.values[2],x.values[3]]));
  assert.equal(allowed['finance.documents'],0);
  assert.equal(allowed['finance.banking'],1);
  assert.equal(allowed['finance.charts'],1);
  assert.equal(allowed['finance.reports'],1);
  assert.equal(allowed['finance.invoices'],1);
});


test('bank statement matching cannot select an opening-balance journal',async t=>{
  const express=(await import('express')).default;
  const queries=[];
  const db={async query(sql,values=[]){
    queries.push(sql);
    if(sql.includes('FROM bank_statement_import_lines WHERE id=$1'))return {rows:[{id:'line-1',company_id:'tenant-a',amount_minor:'1000',direction:'credit',line_date:'2026-12-02',status:'pending_review'}],rowCount:1};
    if(sql.includes('FROM journal_entries e JOIN journal_lines l')){
      if(sql.includes("e.source_type<>'opening_balance'"))return {rows:[],rowCount:0};
      return {rows:[{id:'opening-journal',entry_date:'2026-12-02',currency:'INR',net_minor:'1000'}],rowCount:1};
    }
    if(sql.includes('FROM companies'))return {rows:[{base_currency:'INR'}],rowCount:1};
    return {rows:[],rowCount:0};
  }};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'user-1',company_id:'tenant-a',role:'admin',departments:['finance']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true,documentStorage:{}}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/bank-statement-lines/line-1/match',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({accountCode:'1010',journalEntryId:'opening-journal'})
  });
  assert.equal(response.status,404,await response.clone().text());
  assert.ok(queries.some(sql=>sql.includes("e.source_type<>'opening_balance'")));
});


test('document deletion is limited to rejected, unposted documents and is audited',async t=>{
  const express=(await import('express')).default;
  let reviewStatus='approved',deleteCalls=0,auditCalls=0,storageRemoves=0;
  const db={async query(){return {rows:[],rowCount:0};},async transaction(work){
    return work({async query(sql){
      if(sql.includes('SELECT storage_key,review_status,posted_journal_id'))return {rows:[{storage_key:'companies/tenant-a/doc-1',review_status:reviewStatus,posted_journal_id:null}],rowCount:1};
      if(sql.startsWith('DELETE FROM company_documents')){deleteCalls++;return {rows:[{storage_key:'companies/tenant-a/doc-1'}],rowCount:1};}
      if(sql.includes('INSERT INTO ledger_audit_events')){auditCalls++;return {rows:[],rowCount:1};}
      return {rows:[],rowCount:1};
    }});
  }};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'user-1',company_id:'tenant-a',role:'user',departments:['finance']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true,documentStorage:{remove:async()=>{storageRemoves++;}}}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/company-documents/doc-1';
  const blocked=await fetch(url,{method:'DELETE'});
  assert.equal(blocked.status,409);
  assert.equal(deleteCalls,0);
  assert.equal(storageRemoves,0);
  reviewStatus='rejected';
  const allowed=await fetch(url,{method:'DELETE'});
  assert.equal(allowed.status,200,await allowed.clone().text());
  assert.equal(deleteCalls,1);
  assert.equal(auditCalls,1);
  assert.equal(storageRemoves,1);
});

test('direct document extraction API accepts CSV Office input',async t=>{
  const express=(await import('express')).default;
  let receivedText='';
  const openai={responses:{create:async request=>{
    receivedText=request.input.flatMap(item=>item.content||[]).filter(item=>item.type==='input_text').map(item=>item.text).join(' ');
    return {output_text:JSON.stringify({document_type:'sales_invoice',party_name:'Example Buyer',needs_review:[],confidence:'high'})};
  }}};
  const db={async query(){return {rows:[],rowCount:0}},async transaction(work){return work({query:async()=>({rows:[],rowCount:0})})}};
  const app=express();app.use(express.json());app.use('/api',createPostgresRouter({db,openai,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dataBase64=Buffer.from('Date,Amount\\n2026-12-01,125.50','utf8').toString('base64');
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/documents/extract',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({fileName:'invoice.csv',mimeType:'text/csv',dataBase64})
  });
  assert.equal(response.status,200,await response.clone().text());
  const body=await response.json();
  assert.equal(body.extracted.document_type,'sales_invoice');
  assert.match(receivedText,/Date,Amount/);
});

test('API rate limits return JSON errors instead of plain-text responses',async t=>{
  const express=(await import('express')).default;
  const db={async query(){throw new Error('invalid account requests should not reach the database')},async transaction(){throw new Error('invalid account requests should not reach the database')}};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'tenant-a',role:'admin',departments:['finance']};next()});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:true}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/account/users';
  for(let i=0;i<12;i++){
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'invalid-email',password:'short',role:'user'})});
    assert.equal(response.status,400);
  }
  const limited=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'invalid-email',password:'short',role:'user'})});
  assert.equal(limited.status,429);
  assert.ok((limited.headers.get('content-type')||'').includes('application/json'));
  const body=await limited.json();
  assert.equal(body.error,'Too many requests. Please wait a minute and try again.');
});

test('AI action and operational-record endpoints enforce department permissions before database access',async t=>{
  const express=(await import('express')).default;
  let queryCount=0;
  const db={async query(){queryCount++;return {rows:[],rowCount:0};},async transaction(work){return work({query:db.query});}};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'sales-user',company_id:'tenant-a',role:'user',departments:['sales']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:false}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api';
  const action=await fetch(base+'/ai/actions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({actionType:'finance.set_budget_target',payload:{metric:'expense_limit',label:'Costs',targetAmount:1000,periodStart:'2026-12-01',periodEnd:'2026-12-31'},rationale:'Test'})});
  assert.equal(action.status,403);
  const records=await fetch(base+'/departments/risk/operational-records');
  assert.equal(records.status,403);
  const payables=await fetch(base+'/finance/open-payables');
  assert.equal(payables.status,403);
  assert.equal(queryCount,0,'unauthorised department requests must be rejected before querying tenant records');
});


test('Finance payroll API creates, approves and transactionally posts an India statutory payroll run',async t=>{
 const express=(await import('express')).default;
 let run=null,runLines=[],journal=null;
 const client={async query(sql,values=[]){
  if(sql.includes('SELECT id FROM payroll_runs WHERE company_id=$1 AND period_start=$2'))return {rows:[],rowCount:0};
  if(sql.includes('SELECT id,status FROM payroll_runs WHERE id=$1'))return {rows:run?[{id:run.id,status:run.status}]:[],rowCount:run?1:0};
  if(sql.includes('SELECT * FROM payroll_runs WHERE id=$1'))return {rows:run?[run]:[],rowCount:run?1:0};
  if(sql.includes('SELECT id FROM accounting_periods'))return {rows:[],rowCount:0};
  if(sql.includes('SELECT employee_reference,component_code,component_type,amount_minor FROM payroll_run_lines'))return {rows:runLines,rowCount:runLines.length};
  if(sql.includes('SELECT code FROM ledger_accounts'))return {rows:(values[1]||[]).map(code=>({code})),rowCount:(values[1]||[]).length};
  if(sql.includes('INSERT INTO payroll_runs')){run={id:values[0],company_id:values[1],period_start:values[2],period_end:values[3],payment_date:values[4],currency:'INR',status:'draft',gross_pay_minor:values[5],employee_deductions_minor:values[6],employer_contributions_minor:values[7],net_pay_minor:values[8]};return {rows:[],rowCount:1};}
  if(sql.includes('INSERT INTO payroll_run_lines')){runLines.push({employee_reference:values[3],component_code:values[4],component_type:values[5],amount_minor:values[6]});return {rows:[],rowCount:1};}
  if(sql.includes("UPDATE payroll_runs SET status='approved'")){run.status='approved';return {rows:[],rowCount:1};}
  if(sql.includes('INSERT INTO journal_entries')){journal={id:values[0],debits:Number(values[6]),credits:Number(values[7])};return {rows:[],rowCount:1};}
  if(sql.includes("UPDATE payroll_runs SET status='posted'")){run.status='posted';run.journal_entry_id=values[0];return {rows:[],rowCount:1};}
  return {rows:[],rowCount:1};
 }};
 const db={
  async query(sql,values=[]){
   if(sql.includes('SELECT base_currency FROM companies'))return {rows:[{base_currency:'INR'}],rowCount:1};
   if(sql.includes('SELECT id FROM hr_employees'))return {rows:(values[1]||[]).map(id=>({id})),rowCount:(values[1]||[]).length};
   return {rows:[],rowCount:0};
  },
  async transaction(work){return work(client);}
 };
 const app=express();app.use(express.json());
 app.use('/api',(req,_res,next)=>{req.user={id:'admin-1',company_id:'company-1',role:'admin',departments:['finance']};next();});
 app.use('/api',createPostgresRouter({db,accessGateEnabled:false}));
 const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port+'/api/finance/payroll/runs';
 const created=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
  periodStart:'2026-12-01',periodEnd:'2026-12-31',paymentDate:'2027-01-05',
  statutoryDueDates:{EPFO:'2027-01-15',ESIC:'2027-01-15',KARNATAKA_COMMERCIAL_TAXES:'2027-01-20',INCOME_TAX:'2027-01-07'},
  employees:[{employeeId:'employee-1',earnings:[{code:'basic',amountMinor:3000000}],pfWagesMinor:2000000,esiWagesMinor:2000000,pfCovered:true,esiCovered:true,stateCode:'KA',incomeTaxTdsMinor:10000}]
 })});
 assert.equal(created.status,201,await created.clone().text());
 const draft=await created.json();assert.equal(draft.status,'draft');assert.equal(draft.grossPayMinor,3000000);
 assert.equal(draft.netPayMinor,2715000);assert.equal(draft.employerContributionsMinor,305000);
 const approved=await fetch(base+'/'+draft.id+'/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 assert.equal(approved.status,200,await approved.clone().text());
 const posted=await fetch(base+'/'+draft.id+'/post',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 assert.equal(posted.status,200,await posted.clone().text());
 const result=await posted.json();assert.equal(result.posted,true);assert.equal(result.totalDebitMinor,result.totalCreditMinor);
 assert.equal(run.status,'posted');assert.ok(journal);assert.ok(runLines.length>=5);
});


test('PostgreSQL router registers coordinated workflow proposal, approval, rejection and verification endpoints',()=>{
  const router=createPostgresRouter({db:{query:async()=>({rows:[],rowCount:0}),transaction:async work=>work({query:async()=>({rows:[],rowCount:0})})},accessGateEnabled:false});
  const paths=router.stack.filter(layer=>layer.route).map(layer=>layer.route.path);
  assert.ok(paths.includes('/ai/workflows'));
  assert.ok(paths.includes('/ai/workflows/:id/approve'));
  assert.ok(paths.includes('/ai/workflows/:id/reject'));
  assert.ok(paths.includes('/ai/workflows/:id/verify'));
  assert.ok(paths.includes('/ai/workflows/:id/steps/:stepId/complete'));
});

test('coordinated workflows are tenant scoped, approval gated, multi-step and closed-loop verified',async()=>{
  const {readFile}=await import('node:fs/promises');
  const [router,migration,engine]=await Promise.all([
    readFile(new URL('../routes/postgres-router.js',import.meta.url),'utf8'),
    readFile(new URL('../db/migrations/0023_coordinated_workflows.sql',import.meta.url),'utf8'),
    readFile(new URL('../ai-intelligence-engine.js',import.meta.url),'utf8')
  ]);
  assert.match(migration,/CREATE TABLE IF NOT EXISTS business_workflows/);
  assert.match(migration,/CREATE TABLE IF NOT EXISTS business_workflow_steps/);
  assert.match(migration,/FOREIGN KEY\(workflow_id,company_id\) REFERENCES business_workflows/);
  assert.match(migration,/FOREIGN KEY\(work_item_id,company_id\) REFERENCES department_work_items/);
  assert.match(migration,/UNIQUE\(work_item_id,company_id\)/);
  assert.match(migration,/workflow_id text/);
  assert.match(router,/workflowAccess\(req,template\)/);
  assert.match(router,/Only a proposed workflow can be approved/);
  assert.match(router,/The source dependency is no longer active/);
  assert.match(router,/finance_sales_quote_approvals/);
  assert.match(router,/INSERT INTO department_work_items/);
  assert.match(router,/approved_coordinated_workflow/);
  assert.match(router,/completion note of at least 10 characters/);
  assert.match(router,/persisted_work_item_plus_owner_attestation/);
  assert.match(router,/all_work_items_persisted_as_completed_with_owner_attestations/);
  assert.ok(router.includes("router.post('/ai/workflows/:id/steps/:stepId/complete'"));
  assert.match(router,/workflowAccess\(req,template\)/);
  assert.match(router,/completionNote/);
  assert.match(router,/business_workflow_completed/);
  assert.match(engine,/completion note/);
});


test('PostgreSQL client profiles can be created, listed and updated for the active company', async t => {
  const express=(await import('express')).default;
  const records=new Map();const statements=[];
  const client={async query(sql,values=[]){
    statements.push({sql,values});
    if(sql.startsWith('INSERT INTO company_clients')){
      const profile=JSON.parse(values[3]),key=values[1]+':'+values[2],existing=records.get(key);
      records.set(key,{id:existing?.id||values[0],company_id:values[1],name:values[2],profile_json:profile,created_at:'2026-12-23T00:00:00Z',updated_at:'2026-12-23T00:00:00Z'});
      return {rows:[],rowCount:1};
    }
    if(sql.startsWith('INSERT INTO ledger_audit_events'))return {rows:[],rowCount:1};
    return {rows:[],rowCount:0};
  }};
  const db={async query(sql,values=[]){
    statements.push({sql,values});
    if(sql.startsWith('SELECT id,name,profile_json,created_at,updated_at FROM company_clients'))return {rows:[...records.values()].filter(row=>row.company_id===values[0]),rowCount:records.size};
    return {rows:[],rowCount:0};
  },async transaction(work){return work(client);}};
  const app=express();app.use(express.json());
  app.use('/api',(req,_res,next)=>{req.user={id:'user-1',company_id:'company-1',role:'admin',departments:['finance']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:false}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/clients';
  const profile={name:'Pilot Customer',type:'Customer',email:'accounts@example.com',phone:'9876543210',activity:[{text:'Created'}]};
  const save=await fetch(base+'/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profiles:[profile]})});
  assert.equal(save.status,200,await save.clone().text());assert.deepEqual(await save.json(),{saved:1});
  const list=await fetch(base);assert.equal(list.status,200);
  const listed=await list.json();assert.equal(listed.clients.length,1);assert.equal(listed.clients[0].name,'Pilot Customer');assert.equal(listed.clients[0].email,'accounts@example.com');
  const update=await fetch(base+'/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({profiles:[{...profile,email:'updated@example.com'}]})});
  assert.equal(update.status,200,await update.clone().text());
  const refreshed=await (await fetch(base)).json();assert.equal(refreshed.clients.length,1);assert.equal(refreshed.clients[0].email,'updated@example.com');
  assert.ok(statements.some(item=>item.sql.startsWith('INSERT INTO ledger_audit_events')));
});

test('PostgreSQL banking status uses the authenticated request company scope', async t => {
  const express=(await import('express')).default;let scopedCompany=null;
  const db={async query(_sql,values=[]){scopedCompany=values[0];return {rows:[{status:'ACTIVE',count:1}],rowCount:1};},async transaction(work){return work({query:db.query});}};
  const app=express();app.use('/api',(req,_res,next)=>{req.user={id:'user-1',company_id:'company-1',role:'admin',departments:['finance']};next();});
  app.use('/api',createPostgresRouter({db,accessGateEnabled:false}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/banking/status');
  assert.equal(response.status,200,await response.clone().text());assert.equal(scopedCompany,'company-1');
  const body=await response.json();assert.deepEqual(body.consents,[{status:'ACTIVE',count:1}]);
});