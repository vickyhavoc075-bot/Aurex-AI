import express from 'express';
import rateLimit from 'express-rate-limit';
import { cleanSnapshot, calculateSnapshot } from '../finance-engine.js';
import crypto from 'node:crypto';
import { DEFAULT_CHART_OF_ACCOUNTS, toMinorUnits, toSignedMinorUnits } from '../ledger-engine.js';
import { buildLedgerFinancialReport } from '../finance-reporting-engine.js';
import { buildLedgerCashForecast } from '../finance-cash-forecast.js';
import { saveBudgetTarget, listBudgetTargets, listAutonomyInsights } from '../autonomy-engine.js';
import { fetchFxRate, validateCurrencyCode } from '../fx-engine.js';
import { postTransactionPostgres } from '../ledger-postgres.js';
import { extractDocument } from '../document-worker.js';
import { normalizeFixedAsset, calculateStraightLineDepreciation } from '../fixed-asset-engine.js';
import { postOpeningBalancesPostgres, reconcileBankPostgres, applyAdvancePostgres, postBankStatementLinePostgres } from '../ledger-operations-postgres.js';
import { sanitizeFinanceWorkspaceState } from '../finance-workspace-state.js';
import { setuAaConfig, setuAaRequest, buildBankConsent } from '../banking-setu-aa.js';
import { calculateGst, calculateTds, prepareGstr1, prepareGstr3b, prepareTdsReturn, validateIndianGstin } from '../india-tax-engine.js';
import { calculatePayroll, calculateIndiaPayrollStatutory, buildLoanAmortization, calculateFxRevaluation, validatePeriodClose, hashIdempotencyPayload } from '../finance-lifecycle.js';
import { publishDepartmentEvent, publishBusinessEvent } from '../business-event-engine.js';
import { buildVerifiedCompanyContext, normalizeActionPayload, actionDepartment, hasDepartmentAccess, remainingSupplierBillMinor, validateSupplierPaymentAmount, runReliableAiAnalysis } from '../ai-intelligence-engine.js';
import { evaluateCompanyPolicies, calculateWorkforceCapacity, simulateDecisionScenarios, assertDepartmentScope } from '../business-intelligence-service.js';
import { parseCsv, suggestMapping, validateMigrationRow, migrationSchema } from '../migration-centre.js';
import { listOfficeSheets, extractOfficeRows } from '../office-reader.js';

const SESSION_TTL_MS=12*60*60*1000;
const DEPARTMENTS=new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
const FEATURE_KEYS=new Set(['finance.overview','finance.invoices','finance.documents','finance.banking','finance.working_capital','finance.intelligence','finance.charts','finance.activity','finance.reports','finance.clients','finance.settings','hr.personnel_records']);

function parseJsonArray(value) {
  if(Array.isArray(value))return value;
  try { const parsed=JSON.parse(String(value||'[]')); return Array.isArray(parsed)?parsed:[]; }
  catch { return []; }
}
function constantTimeTextEqual(actual,expected) {
  const a=Buffer.from(String(actual)),b=Buffer.from(String(expected));
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
function readCookie(req,name) {
  const raw=String(req.headers.cookie||'');
  for(const part of raw.split(';')) {
    const i=part.indexOf('=');
    if(i>0&&part.slice(0,i).trim()===name)return decodeURIComponent(part.slice(i+1).trim());
  }
  return '';
}
function writeSessionCookie(res,token,maxAge) {
  const secure=(process.env.NODE_ENV==='production'||process.env.RENDER_SERVICE_ID)?' Secure;':'';
  res.setHeader('Set-Cookie',`aurex_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge};${secure}`);
}
function clearSessionCookie(res) {
  const secure=(process.env.NODE_ENV==='production'||process.env.RENDER_SERVICE_ID)?' Secure;':'';
  res.setHeader('Set-Cookie',`aurex_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0;${secure}`);
}
const scryptAsync=(password,salt)=>new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,(error,key)=>error?reject(error):resolve(key)));
async function hashAccountPassword(password,salt=crypto.randomBytes(16).toString('hex')) {
  const hash=await scryptAsync(password,salt);
  return {salt,hash:hash.toString('hex')};
}
function validEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&email.length<=180; }
function validDate(value) { const date=String(value??''); return /^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date; }

function validFinanceDate(value) { const date=String(value??''); return /^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date; }
function payrollComponents(items,componentType,employeeId) {
  if(items==null)return [];
  if(!Array.isArray(items)||items.length>100)throw new Error('Payroll components must be a list of no more than 100 entries.');
  return items.map((item,index)=>{
    const componentCode=String(item?.code||item?.componentCode||'').trim().slice(0,80);
    const amountMinor=Number(item?.amountMinor);
    if(!componentCode||!Number.isSafeInteger(amountMinor)||amountMinor<0)throw new Error('Payroll component '+(index+1)+' requires a code and a non-negative integer amount in minor units.');
    return {id:crypto.randomUUID(),employeeId,componentCode,componentType,amountMinor,metadata:item?.metadata&&typeof item.metadata==='object'?item.metadata:{}};
  });
}

function requireAdmin(req,res,next) {
  if(!req.user||!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator access is required.'});
  next();
}
function requireDepartment(department) {
  return (req,res,next)=>{
    if(!req.user)return res.status(401).json({error:'Sign in to continue.'});
    if(['admin','developer'].includes(req.user.role)||(req.user.departments||[]).includes(department))return next();
    return res.status(403).json({error:'Your account is not authorized for the '+department+' department.'});
  };
}
function pgError(error) {
  if(error?.code==='23505')return 409;
  if(error?.code==='23503')return 400;
  return 500;
}

async function auditDepartment(client,user,eventType,entityId,details={}) {
  await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[
    user.company_id,user.id,eventType,entityId,JSON.stringify(details)
  ]);
}

export function createPostgresRouter({db,accessGateEnabled=false,documentStorage=null,openai=null,supportTransport=null,supportEmail='support@example.invalid'}) {
  const router=express.Router();
  const rateLimitHandler=(_req,res)=>res.status(429).json({error:'Too many requests. Please wait a minute and try again.'});
  const sessionLimiter=rateLimit({windowMs:15*60_000,limit:10,standardHeaders:true,legacyHeaders:false,handler:rateLimitHandler});
  const configuredUserLimit=Number(process.env.API_USER_RATE_LIMIT||12);
  const userLimiter=rateLimit({windowMs:60_000,limit:Number.isSafeInteger(configuredUserLimit)&&configuredUserLimit>0?configuredUserLimit:12,standardHeaders:true,legacyHeaders:false,handler:rateLimitHandler});
  const supportLimiter=rateLimit({windowMs:60_000,limit:5,standardHeaders:true,legacyHeaders:false,handler:rateLimitHandler});
  async function workspaceFeatureAccess(user) {
    if(!user||user.role!=='user')return {intelligence:true,banking:true};
    const result=await db.query("SELECT feature_key,allowed FROM app_user_feature_permissions WHERE user_id=$1 AND company_id=$2 AND feature_key IN ('finance.intelligence','finance.banking')",[user.id,user.company_id]);
    const permissions=new Map(result.rows.map(row=>[row.feature_key,Number(row.allowed)===1]));
    const allowed=key=>permissions.has(key)?permissions.get(key):Boolean((user.departments||[]).includes('finance')&&['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(key));
    return {intelligence:allowed('finance.intelligence'),banking:allowed('finance.banking')};
  }
  function restrictWorkspaceStateForUser(user,state,access) {
    if(!state||typeof state!=='object'||user?.role!=='user')return state;
    const safe={...state};
    if(!access.intelligence)for(const key of ['cash','buffer','speed','swept','recurringFlows'])delete safe[key];
    if(!access.banking){
      for(const key of ['advances','capital','log'])delete safe[key];
      if(Array.isArray(safe.transactions))safe.transactions=safe.transactions.filter(item=>['sales','purchase'].includes(String(item?.type||'')));
    }
    return safe;
  }
  const documentLimiter=rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false,handler:rateLimitHandler});
  const aiLimiter=rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false,handler:rateLimitHandler});


  router.get('/health',async(_req,res)=>{
    try { await db.query('SELECT 1');res.json({status:'ok',aiConfigured:Boolean(openai),accessControlConfigured:accessGateEnabled,
      persistentDatabasePathConfigured:true,backupConfigured:false,backupLastSuccessAt:null,database:'connected',product:'AUREX Finance Intelligence'}); }
    catch { res.status(503).json({status:'unavailable',database:'disconnected',product:'AUREX Finance Intelligence'}); }
  });
  router.get('/autonomy/status',(_req,res)=>res.json({worker:'server-side'}));
  router.get('/backup/status',(_req,res)=>res.json({enabled:false,lastSuccessAt:null,lastError:'PostgreSQL backup and point-in-time recovery must be managed through Neon. SQLite file backups are disabled in PostgreSQL mode.'}));
  router.post('/backup/run',(_req,res)=>res.status(503).json({error:'Manual SQLite backup is disabled in PostgreSQL mode. Use Neon backup and point-in-time recovery controls.'}));
  router.post('/auth/register',(_req,res)=>res.status(403).json({error:'Self-registration is disabled. Ask your company administrator to create your account.'}));

  router.get('/auth/status',async(_req,res)=>{
    const demoMode=process.env.AUREX_DEMO_MODE==='1';
    const demoEmail=String(process.env.AUREX_DEMO_LOGIN_EMAIL||'demo@aurex.local').trim().toLowerCase();
    const result=await db.query(demoMode
      ? 'SELECT COUNT(*)::int AS count FROM app_users WHERE lower(email)<>lower($1)'
      : 'SELECT COUNT(*)::int AS count FROM app_users',
      demoMode?[demoEmail]:[]);
    res.json({hasUsers:Number(result.rows[0]?.count||0)>0});
  });

  router.post('/auth/bootstrap-developer',sessionLimiter,async(req,res)=>{
    try {
      const configured=String(process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET||'');
      const provided=String(req.headers['x-aurex-platform-bootstrap']||'');
      if(configured.length<32||!constantTimeTextEqual(provided,configured))return res.status(403).json({error:'Platform bootstrap is not authorized. Configure the platform bootstrap secret and try again.'});
      const existing=await db.query("SELECT 1 FROM app_users WHERE role='developer' LIMIT 1");
      if(existing.rowCount)return res.status(409).json({error:'A platform developer account already exists.'});
      const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
      if(!validEmail(email))return res.status(400).json({error:'Enter a valid platform email.'});
      if(password.length<12||password.length>128)return res.status(400).json({error:'Use a password between 12 and 128 characters.'});
      const duplicate=await db.query('SELECT 1 FROM app_users WHERE lower(email)=lower($1) LIMIT 1',[email]);
      if(duplicate.rowCount)return res.status(409).json({error:'That email address already has an AUREX account.'});
      const {salt,hash}=await hashAccountPassword(password);
      await db.transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(724190339)");
        const already=await client.query("SELECT 1 FROM app_users WHERE role='developer' LIMIT 1");
        if(already.rowCount)throw new Error('DEVELOPER_EXISTS');
        const owner=await client.query("SELECT company_id FROM app_users WHERE role='admin' ORDER BY created_at,id LIMIT 1");
        if(!owner.rows[0]?.company_id)throw new Error('ADMIN_COMPANY_MISSING');
        await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,$5,'developer','[]'::jsonb)",
          [crypto.randomUUID(),email,hash,salt,owner.rows[0].company_id]);
      });
      res.status(201).json({created:true});
    } catch(error) { if(error.message==='DEVELOPER_EXISTS')return res.status(409).json({error:'A platform developer account already exists.'});if(error.message==='ADMIN_COMPANY_MISSING')return res.status(409).json({error:'The existing Admin workspace could not be found.'});res.status(pgError(error)).json({error:'Platform developer account could not be created.'}); }
  });

  router.post('/auth/bootstrap-admin',sessionLimiter,async(req,res)=>{
    try {
      if(process.env.NODE_ENV==='production'&&!accessGateEnabled)return res.status(503).json({error:'Protected preview access must be configured before the first administrator can be created.'});
      const demoMode=process.env.AUREX_DEMO_MODE==='1';
      const demoEmail=String(process.env.AUREX_DEMO_LOGIN_EMAIL||'demo@aurex.local').trim().toLowerCase();
      const count=await db.query(demoMode
        ? 'SELECT COUNT(*)::int AS count FROM app_users WHERE lower(email)<>lower($1)'
        : 'SELECT COUNT(*)::int AS count FROM app_users',
        demoMode?[demoEmail]:[]);
      if(Number(count.rows[0]?.count||0)>0)return res.status(409).json({error:'Initial workspace setup is already complete. Sign in or ask a platform administrator to provision another company.'});
      const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
      const companyName=String(req.body?.companyName||'').trim().slice(0,140);
      if(!validEmail(email))return res.status(400).json({error:'Enter a valid administrator email.'});
      if(password.length<12||password.length>128)return res.status(400).json({error:'Use a password between 12 and 128 characters.'});
      if(!companyName)return res.status(400).json({error:'Enter your company name to create its workspace.'});
      const {salt,hash}=await hashAccountPassword(password),userId=crypto.randomUUID(),companyId=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(724190340)');
        const again=await client.query(demoMode
          ? 'SELECT COUNT(*)::int AS count FROM app_users WHERE lower(email)<>lower($1)'
          : 'SELECT COUNT(*)::int AS count FROM app_users',
          demoMode?[demoEmail]:[]);
        if(Number(again.rows[0]?.count||0)>0)throw new Error('An administrator account was already created. Sign in instead.');
        await client.query('INSERT INTO companies(id,name,base_currency) VALUES($1,$2,$3)',[companyId,companyName,'INR']);
        for(const account of DEFAULT_CHART_OF_ACCOUNTS) {
          await client.query('INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES($1,$2,$3,$4,$5)',
            [companyId,account.code,account.name,account.type,account.normalBalance]);
        }
        await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,$5,'admin',$6::jsonb)",
          [userId,email,hash,salt,companyId,JSON.stringify(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'])]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [companyId,userId,'company_workspace_created',companyId,JSON.stringify({name:companyName,adminEmail:email,initialSetup:true})]);
      });
      res.status(201).json({created:true,companyName});
    } catch(error) { res.status(pgError(error)).json({error:error.message==='An administrator account was already created. Sign in instead.'?error.message:'Administrator account could not be created.'}); }
  });

  router.post('/auth/create-account',sessionLimiter,requireAdmin,async(req,res)=>{
    try {
      const email=String(req.body?.email||'').trim().toLowerCase();
      const password=String(req.body?.password||'');
      const role=String(req.body?.role||'').trim().toLowerCase();
      if(!validEmail(email))return res.status(400).json({error:'Enter a valid account email.'});
      if(password.length<12||password.length>128)return res.status(400).json({error:'Use a password between 12 and 128 characters.'});
      if(!['developer','admin','user'].includes(role))return res.status(400).json({error:'Choose Developer, Admin or User.'});
      if(role==='admin')return res.status(409).json({error:'The existing Admin account is already configured and will remain unchanged.'});
      if(role==='developer'&&req.user.role!=='developer')return res.status(403).json({error:'Developer accounts can only be provisioned by an existing Developer account or a separately authorised platform bootstrap.'});
      const {salt,hash}=await hashAccountPassword(password),id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(724190342)');
        const duplicate=await client.query('SELECT 1 FROM app_users WHERE lower(email)=lower($1) LIMIT 1',[email]);
        if(duplicate.rowCount)throw new Error('EMAIL_EXISTS');
        if(role==='developer'){
          const existingDeveloper=await client.query("SELECT 1 FROM app_users WHERE role='developer' AND active=1 LIMIT 1");
          if(existingDeveloper.rowCount)throw new Error('DEVELOPER_EXISTS');
        }
        const owner=await client.query("SELECT company_id FROM app_users WHERE role='admin' AND active=1 ORDER BY created_at,id LIMIT 1");
        if(!owner.rows[0]?.company_id)throw new Error('ADMIN_COMPANY_MISSING');
        const companyId=owner.rows[0].company_id;
        if(role==='user'){
          const activeUsers=await client.query("SELECT COUNT(*)::int AS count FROM app_users WHERE company_id=$1 AND role='user' AND active=1",[companyId]);
          if(Number(activeUsers.rows[0]?.count||0)>=3)throw new Error('USER_LIMIT');
        }
        await client.query('INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,$5,$6,$7::jsonb)',
          [id,email,hash,salt,companyId,role,JSON.stringify(role==='user'?['finance']:[])]);
        if(role==='user'){
          const inheritedRows=await client.query(`SELECT DISTINCT ON (p.feature_key) p.feature_key,p.allowed
            FROM app_user_feature_permissions p
            JOIN app_users u ON u.id=p.user_id AND u.company_id=p.company_id
            WHERE p.company_id=$1 AND u.role='user' AND u.active=1 AND u.departments_json @> '["finance"]'::jsonb
            ORDER BY p.feature_key,u.created_at DESC`,[companyId]);
          const inherited=new Map(inheritedRows.rows.map(row=>[row.feature_key,Number(row.allowed)]));
          for(const key of FEATURE_KEYS){
            const allowed=inherited.has(key)?inherited.get(key):(['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(key)?1:0);
            await client.query('INSERT INTO app_user_feature_permissions(user_id,company_id,feature_key,allowed,updated_by) VALUES($1,$2,$3,$4,$5)',[id,companyId,key,allowed,req.user.id]);
          }
        }
        if(role==='user')await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [companyId,req.user.id,'employee_created',id,JSON.stringify({email,role,departments:['finance']})]);
      });
      res.status(201).json({created:true,id,email,role,message:'Account created and saved in PostgreSQL.'});
    } catch(error) {
      if(error.message==='EMAIL_EXISTS'||error?.code==='23505')return res.status(409).json({error:'That email address already has an AUREX account.'});
      if(error.message==='ADMIN_EXISTS')return res.status(409).json({error:'The existing Admin account is already configured.'});
      if(error.message==='DEVELOPER_EXISTS')return res.status(409).json({error:'A Developer account already exists.'});
      if(error.message==='USER_LIMIT')return res.status(409).json({error:'This company has reached the limit of 3 active employee accounts. Disable an existing employee account before adding another.'});
      if(error.message==='ADMIN_COMPANY_MISSING')return res.status(409).json({error:'The existing Admin workspace could not be found.'});
      res.status(pgError(error)).json({error:'The account could not be created.'});
    }
  });

  router.post('/auth/login',sessionLimiter,async(req,res)=>{
    try {
      const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
      if(!validEmail(email)||password.length<12||password.length>128)return res.status(400).json({error:'Enter your registered work email and password.'});
      const demoMode=process.env.AUREX_DEMO_MODE==='1';
      const demoEmail=String(process.env.AUREX_DEMO_LOGIN_EMAIL||'demo@aurex.local').trim().toLowerCase();
      if(demoMode&&email===demoEmail){
        const demoPassword=String(process.env.AUREX_DEMO_LOGIN_PASSWORD||'');
        if(!demoPassword||!constantTimeTextEqual(password,demoPassword))return res.status(401).json({error:'The demo login details are incorrect.'});
        const {salt,hash}=await hashAccountPassword(demoPassword);
        await db.transaction(async client=>{
          await client.query("INSERT INTO companies(id,name,base_currency) VALUES('aurex-demo-company','AUREX Demo','INR') ON CONFLICT(id) DO NOTHING");
          for(const account of DEFAULT_CHART_OF_ACCOUNTS){
            await client.query('INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES($1,$2,$3,$4,$5) ON CONFLICT(company_id,code) DO NOTHING',
              ['aurex-demo-company',account.code,account.name,account.type,account.normalBalance]);
          }
          const existing=await client.query('SELECT id FROM app_users WHERE lower(email)=lower($1) LIMIT 1',[demoEmail]);
          if(existing.rowCount){
            await client.query("UPDATE app_users SET password_hash=$1,password_salt=$2,active=1,email_verified=1,company_id='aurex-demo-company',role='admin',departments_json='[\"finance\",\"sales\",\"inventory\",\"workforce\",\"procurement\",\"customer_success\",\"operations\",\"risk\",\"strategy\"]'::jsonb WHERE id=$3",
              [hash,salt,existing.rows[0].id]);
          }else{
            await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,1,'aurex-demo-company','admin','[\"finance\",\"sales\",\"inventory\",\"workforce\",\"procurement\",\"customer_success\",\"operations\",\"risk\",\"strategy\"]'::jsonb)",
              [crypto.randomUUID(),demoEmail,hash,salt]);
          }
        });
      }
      const result=await db.query('SELECT id,email,password_hash,password_salt,active,company_id,role,departments_json FROM app_users WHERE lower(email)=lower($1)',[email]);
      const user=result.rows[0];
      if(!user||Number(user.active)!==1)return res.status(401).json({error:'The email or password is incorrect.'});
      const actual=await scryptAsync(password,user.password_salt),expected=Buffer.from(user.password_hash,'hex');
      if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return res.status(401).json({error:'The email or password is incorrect.'});
      const token=crypto.randomBytes(32).toString('base64url'),csrfToken=crypto.randomBytes(24).toString('base64url');
      const expires=new Date(Date.now()+SESSION_TTL_MS).toISOString();
      await db.transaction(async client=>{
        await client.query('DELETE FROM app_sessions WHERE user_id=$1 OR expires_at<=$2',[user.id,new Date().toISOString()]);
        await client.query('INSERT INTO app_sessions(id,user_id,token_hash,csrf_token,expires_at) VALUES($1,$2,$3,$4,$5)',
          [crypto.randomUUID(),user.id,crypto.createHash('sha256').update(token).digest('hex'),csrfToken,expires]);
      });
      writeSessionCookie(res,token,SESSION_TTL_MS/1000);
      res.json({authenticated:true,user:{id:user.id,email:user.email,companyId:user.company_id,role:user.role,departments:parseJsonArray(user.departments_json)},csrfToken,expiresAt:expires});
    } catch { res.status(500).json({error:'Sign-in could not be completed.'}); }
  });

  router.get('/auth/session',async(req,res)=>{
    const token=readCookie(req,'aurex_session');
    if(!token)return res.status(401).json({authenticated:false});
    const result=await db.query(`SELECT s.expires_at,s.csrf_token,u.id,u.email,u.company_id,u.role,u.departments_json
      FROM app_sessions s JOIN app_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND u.active=1`,
      [crypto.createHash('sha256').update(token).digest('hex')]);
    const row=result.rows[0];
    if(!row||Date.parse(row.expires_at)<=Date.now())return res.status(401).json({authenticated:false});
    res.json({authenticated:true,user:{id:row.id,email:row.email,companyId:row.company_id,role:row.role,departments:parseJsonArray(row.departments_json)},csrfToken:row.csrf_token,expiresAt:row.expires_at});
  });

  router.post('/auth/logout',async(req,res)=>{
    const token=readCookie(req,'aurex_session');
    if(token)await db.query('DELETE FROM app_sessions WHERE token_hash=$1',[crypto.createHash('sha256').update(token).digest('hex')]);
    clearSessionCookie(res);res.json({loggedOut:true});
  });


  router.get('/permissions/me',async(req,res)=>{
    try {
      const rows=await db.query('SELECT feature_key,allowed FROM app_user_feature_permissions WHERE user_id=$1 AND company_id=$2',[req.user.id,req.user.company_id]);
      const financeMember=(req.user.departments||[]).includes('finance');
      const permissions=Object.fromEntries([...FEATURE_KEYS].map(key=>[key,['developer','admin'].includes(req.user.role)||(financeMember&&['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(key))]));
      for(const row of rows.rows)permissions[row.feature_key]=Number(row.allowed)===1;
      res.json({permissions});
    } catch { res.status(500).json({error:'Feature permissions could not be loaded.'}); }
  });

  router.get('/account/users/:id/feature-permissions',requireAdmin,userLimiter,async(req,res)=>{
    try {
      const id=String(req.params.id||'');
      const target=await db.query("SELECT id,role,departments_json FROM app_users WHERE id=$1 AND company_id=$2",[id,req.user.company_id]);
      if(!target.rowCount||target.rows[0].role!=='user')return res.status(404).json({error:'Department User account not found.'});
      const rows=await db.query('SELECT feature_key,allowed FROM app_user_feature_permissions WHERE user_id=$1 AND company_id=$2',[id,req.user.company_id]);
      const inherited=(parseJsonArray(target.rows[0].departments_json)||[]).includes('finance');
      const permissions=Object.fromEntries([...FEATURE_KEYS].map(key=>[key,inherited&&['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(key)]));
      for(const row of rows.rows)permissions[row.feature_key]=Number(row.allowed)===1;
      res.json({permissions});
    } catch { res.status(500).json({error:'Feature permissions could not be loaded.'}); }
  });

  router.put('/account/users/:id/feature-permissions',requireAdmin,userLimiter,async(req,res)=>{
    try {
      const id=String(req.params.id||''),raw=req.body?.permissions;
      if(!raw||typeof raw!=='object'||Array.isArray(raw))return res.status(400).json({error:'Provide feature permission values.'});
      const entries=Object.entries(raw);
      if(!entries.length||entries.some(([key,value])=>!FEATURE_KEYS.has(key)||typeof value!=='boolean'))return res.status(400).json({error:'One or more feature permission values are invalid.'});
      await db.transaction(async client=>{
        const target=await client.query("SELECT id FROM app_users WHERE id=$1 AND company_id=$2 AND role='user' FOR UPDATE",[id,req.user.company_id]);
        if(!target.rowCount)throw new Error('USER_NOT_FOUND');
        await client.query('DELETE FROM app_user_feature_permissions WHERE user_id=$1 AND company_id=$2',[id,req.user.company_id]);
        for(const [key,allowed] of entries)await client.query('INSERT INTO app_user_feature_permissions(user_id,company_id,feature_key,allowed,updated_by) VALUES($1,$2,$3,$4,$5)',[id,req.user.company_id,key,allowed?1:0,req.user.id]);
        await client.query('DELETE FROM app_sessions WHERE user_id=$1',[id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'employee_feature_permissions_changed',id,JSON.stringify({permissions:raw,sessionsRevoked:true})]);
      });
      res.json({updated:true,permissions:raw,sessionsRevoked:true});
    } catch(error) {
      if(error.message==='USER_NOT_FOUND')return res.status(404).json({error:'Department User account not found.'});
      res.status(500).json({error:'Feature permissions could not be saved.'});
    }
  });

  const salesAccess=requireDepartment('sales'),workforceAccess=requireDepartment('workforce'),financeAccess=requireDepartment('finance');
  const requireFeaturePermission=featureKey=>async(req,res,next)=>{
    if(!req.user)return res.status(401).json({error:'Sign in to continue.'});
    if(['admin','developer'].includes(req.user.role))return next();
    try{
      const permission=await db.query('SELECT allowed FROM app_user_feature_permissions WHERE user_id=$1 AND company_id=$2 AND feature_key=$3',[req.user.id,req.user.company_id,featureKey]);
      if(Number(permission.rows[0]?.allowed)!==1)return res.status(403).json({error:'This account does not have permission to access '+featureKey+'.'});
      next();
    }catch{return res.status(500).json({error:'Feature permission could not be checked.'});}
  };
  const sensitiveHrRecordsAccess=requireFeaturePermission('hr.personnel_records');
  const salesStages=new Set(['lead','qualified','proposal','negotiation','won','lost']);
  const employmentTypes=new Set(['full_time','part_time','contract']);
  const employeeStatuses=new Set(['active','on_leave','inactive']);
  const leaveTypes=new Set(['annual','sick','personal','unpaid','other']);

  router.get('/departments/:department/business-events',userLimiter,async(req,res)=>{
    const department=String(req.params.department||'');
    if(!DEPARTMENTS.has(department))return res.status(404).json({error:'Department not found.'});
    return requireDepartment(department)(req,res,async()=>{
      try {
        const limit=Math.min(200,Math.max(1,Number(req.query.limit)||50));
        const status=req.query.status==='all'?'all':'pending';
        const values=[req.user.company_id,department];
        const filter=status==='all'?'':' AND d.status=\'pending\'';
        const rows=await db.query(`SELECT d.id,d.event_id,d.status,d.created_at,o.source_department,o.event_type,o.source_id,o.journal_id,o.payload_json,o.created_at AS event_created_at
          FROM business_event_deliveries d JOIN business_event_outbox o ON o.id=d.event_id AND o.company_id=d.company_id
          WHERE d.company_id=$1 AND d.target_department=$2${filter}
          ORDER BY d.created_at DESC LIMIT $3`,[...values,limit]);
        res.json({department,events:rows.rows});
      } catch(error) { console.error('[business-events] Failed to load department events:',error); res.status(500).json({error:'Department business events could not be loaded.'}); }
    });
  });
  router.post('/departments/:department/business-events/:deliveryId/acknowledge',userLimiter,async(req,res)=>{
    const department=String(req.params.department||'');
    if(!DEPARTMENTS.has(department))return res.status(404).json({error:'Department not found.'});
    return requireDepartment(department)(req,res,async()=>{
      try {
        const result=await db.transaction(async client=>{
          const delivery=(await client.query('SELECT id,event_id,status FROM business_event_deliveries WHERE id=$1 AND company_id=$2 AND target_department=$3 FOR UPDATE',[req.params.deliveryId,req.user.company_id,department])).rows[0];
          if(!delivery)return {status:404,error:'Department event not found.'};
          if(delivery.status==='acknowledged')return {status:200,alreadyAcknowledged:true};
          await client.query("UPDATE business_event_deliveries SET status='acknowledged',acknowledged_by=$1,acknowledged_at=now() WHERE id=$2 AND company_id=$3 AND target_department=$4 AND status='pending'",[req.user.id,delivery.id,req.user.company_id,department]);
          await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'business_event_acknowledged',delivery.event_id,JSON.stringify({deliveryId:delivery.id,department})]);
          return {status:200,acknowledged:true};
        });
        if(result.error)return res.status(result.status).json({error:result.error});
        res.json(result);
      } catch { res.status(500).json({error:'Department event could not be acknowledged.'}); }
    });
  });

  router.get('/departments/sales/opportunities',salesAccess,userLimiter,async(req,res)=>{
    try {
      const rows=await db.query('SELECT id,name,customer_name,stage,amount_minor,currency,probability,expected_close_date,owner_email,next_action,notes,created_at,updated_at FROM sales_opportunities WHERE company_id=$1 ORDER BY updated_at DESC LIMIT 500',[req.user.company_id]);
      res.json({opportunities:rows.rows.map(row=>({...row,amount_minor:Number(row.amount_minor),probability:Number(row.probability)}))});
    } catch { res.status(500).json({error:'Sales opportunities could not be loaded.'}); }
  });
  router.post('/departments/sales/opportunities',salesAccess,userLimiter,async(req,res)=>{
    try {
      const name=String(req.body?.name||'').trim(),customer=String(req.body?.customerName||'').trim(),stage=String(req.body?.stage||'lead'),currency=String(req.body?.currency||'INR').toUpperCase();
      const amount=Number(req.body?.amountMinor||0),probability=Number(req.body?.probability??10),expected=req.body?.expectedCloseDate?String(req.body.expectedCloseDate):null;
      if(!name||name.length>180||!customer||customer.length>180)return res.status(400).json({error:'Enter an opportunity name and customer.'});
      if(!salesStages.has(stage)||!Number.isSafeInteger(amount)||amount<0||!Number.isInteger(probability)||probability<0||probability>100||!/^[A-Z]{3}$/.test(currency))return res.status(400).json({error:'Check the sales stage, amount, currency and probability.'});
      if(expected&&!/^\d{4}-\d{2}-\d{2}$/.test(expected))return res.status(400).json({error:'Expected close date must use YYYY-MM-DD.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await enforceCompanyPolicy(client,req,{department:'sales',action:'sales.opportunity.create',payload:{amountMinor:amount,status:stage},evidence:['sales_operations']});
        await enforceCompanyPolicy(client,req,{department:'sales',action:'sales.lead.convert',payload:{amountMinor:amount,status:'qualified'},evidence:['sales_operations']});
        await client.query('INSERT INTO sales_opportunities(id,company_id,name,customer_name,stage,amount_minor,currency,probability,expected_close_date,owner_email,next_action,notes,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)',
          [id,req.user.company_id,name,customer,stage,amount,currency,probability,expected,String(req.body?.ownerEmail||'').trim()||null,String(req.body?.nextAction||'').trim()||null,String(req.body?.notes||'').trim()||null,req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'sales_opportunity_created',id,JSON.stringify({name,customer,stage,amountMinor:amount,currency})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'sales',eventType:'opportunity_created',sourceId:id,payload:{opportunityId:id,name,customer,stage,amountMinor:amount,currency,probability,expectedCloseDate:expected}});
      });
      res.status(201).json({id,created:true});
    } catch(error) { res.status(error.code==='23505'?409:500).json({error:'Sales opportunity could not be saved.'}); }
  });
  router.put('/departments/sales/opportunities/:id',salesAccess,userLimiter,async(req,res)=>{
    try {
      const id=String(req.params.id||''),name=String(req.body?.name||'').trim(),customer=String(req.body?.customerName||'').trim(),stage=String(req.body?.stage||'lead'),currency=String(req.body?.currency||'INR').toUpperCase(),amount=Number(req.body?.amountMinor||0),probability=Number(req.body?.probability??10);
      if(!name||!customer||!salesStages.has(stage)||!Number.isSafeInteger(amount)||amount<0||!Number.isInteger(probability)||probability<0||probability>100||!/^[A-Z]{3}$/.test(currency))return res.status(400).json({error:'Check the opportunity details.'});
      const result=await db.transaction(async client=>{
        await enforceCompanyPolicy(client,req,{department:'sales',action:'sales.opportunity.update',payload:{amountMinor:amount,status:stage},evidence:['sales_operations']});
        const updated=await client.query('UPDATE sales_opportunities SET name=$1,customer_name=$2,stage=$3,amount_minor=$4,currency=$5,probability=$6,expected_close_date=$7,owner_email=$8,next_action=$9,notes=$10,updated_by=$11,updated_at=now() WHERE id=$12 AND company_id=$13 RETURNING updated_at',
          [name,customer,stage,amount,currency,probability,req.body?.expectedCloseDate||null,String(req.body?.ownerEmail||'').trim()||null,String(req.body?.nextAction||'').trim()||null,String(req.body?.notes||'').trim()||null,req.user.id,id,req.user.company_id]);
        if(!updated.rowCount)return {notFound:true};
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'sales_opportunity_updated',id,JSON.stringify({name,customer,stage,amountMinor:amount,currency,probability})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'sales',eventType:'opportunity_updated',sourceId:id+':'+String(updated.rows[0].updated_at),payload:{opportunityId:id,name,customer,stage,amountMinor:amount,currency,probability,expectedCloseDate:req.body?.expectedCloseDate||null}});
        return {updated:true};
      });
      if(result.notFound)return res.status(404).json({error:'Opportunity not found.'});
      res.json({updated:true});
    } catch { res.status(500).json({error:'Sales opportunity could not be updated.'}); }
  });
  router.delete('/departments/sales/opportunities/:id',salesAccess,userLimiter,async(req,res)=>{
    const id=String(req.params.id||'');
    const result=await db.transaction(async client=>{
      const row=(await client.query('SELECT id,name,customer_name,stage,amount_minor,currency FROM sales_opportunities WHERE id=$1 AND company_id=$2 FOR UPDATE',[id,req.user.company_id])).rows[0];
      if(!row)return {notFound:true};
      await enforceCompanyPolicy(client,req,{department:'sales',action:'sales.opportunity.delete',payload:{status:row.stage},evidence:['sales_operations']});
      await client.query('DELETE FROM sales_opportunities WHERE id=$1 AND company_id=$2',[id,req.user.company_id]);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'sales_opportunity_deleted',id,JSON.stringify(row)]);
      await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'sales',eventType:'opportunity_deleted',sourceId:id,payload:{opportunityId:id,name:row.name,customer:row.customer_name,stage:row.stage,amountMinor:Number(row.amount_minor),currency:row.currency}});
      return {deleted:true};
    });
    if(result.notFound)return res.status(404).json({error:'Opportunity not found.'});
    res.json({deleted:true});
  });

  router.get('/departments/workforce/leave-requests',workforceAccess,userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT l.id,l.employee_id,e.full_name,l.leave_type,l.start_date,l.end_date,l.reason,l.status,l.reviewed_by,l.reviewed_at,l.created_at FROM hr_leave_requests l JOIN hr_employees e ON e.id=l.employee_id AND e.company_id=l.company_id WHERE l.company_id=$1 ORDER BY l.created_at DESC LIMIT 1000',[req.user.company_id]);
      res.json({leaveRequests:rows.rows});
    }catch{res.status(500).json({error:'Leave requests could not be loaded.'});}
  });
  router.post('/departments/workforce/leave-requests',workforceAccess,userLimiter,async(req,res)=>{
    try{
      const employeeId=String(req.body?.employeeId||''),leaveType=String(req.body?.leaveType||''),start=String(req.body?.startDate||''),end=String(req.body?.endDate||''),reason=String(req.body?.reason||'').trim();
      if(!employeeId||!leaveTypes.has(leaveType)||!validDate(start)||!validDate(end)||end<start||reason.length>1200)return res.status(400).json({error:'Provide an employee, leave type, valid dates and an optional short reason.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        const employee=(await client.query("SELECT id,work_email FROM hr_employees WHERE id=$1 AND company_id=$2 AND status IN ('active','on_leave') FOR UPDATE",[employeeId,req.user.company_id])).rows[0];
        if(!employee)throw Object.assign(new Error('Employee not found in this company.'),{status:404});
        if(req.user.role==='user'&&String(employee.work_email||'').toLowerCase()!==String(req.user.email||'').toLowerCase())throw Object.assign(new Error('Employees may submit leave only for their own personnel record.'),{status:403});
        const overlap=await client.query("SELECT id FROM hr_leave_requests WHERE company_id=$1 AND employee_id=$2 AND status IN ('pending','approved') AND start_date<=$4::date AND end_date>=$3::date LIMIT 1",[req.user.company_id,employeeId,start,end]);
        if(overlap.rowCount)throw Object.assign(new Error('This employee already has an overlapping pending or approved leave request.'),{status:409});
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.leave.request',payload:{leaveType,startDate:start,endDate:end},evidence:['workforce_employee_records']});
        await client.query("INSERT INTO hr_leave_requests(id,company_id,employee_id,leave_type,start_date,end_date,reason,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8)",[id,req.user.company_id,employeeId,leaveType,start,end,reason||null,req.user.id]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'leave_requested',sourceId:id,payload:{employeeId,leaveType,startDate:start,endDate:end,status:'pending'}});
        await auditDepartment(client,req.user,'workforce_leave_requested',id,{employeeId,leaveType,startDate:start,endDate:end});
      });
      res.status(201).json({id,status:'pending'});
    }catch(error){res.status(error.status||400).json({error:error.message||'Leave request could not be submitted.'});}
  });
  router.post('/departments/workforce/leave-requests/:id/review',workforceAccess,userLimiter,async(req,res)=>{
    if(!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator approval is required to decide leave requests.'});
    try{
      const status=String(req.body?.status||''),rationale=String(req.body?.rationale||'').trim();
      if(!['approved','rejected'].includes(status)||rationale.length<10)return res.status(400).json({error:'Choose approval or rejection and provide a reason of at least 10 characters.'});
      const result=await db.transaction(async client=>{
        const row=(await client.query("SELECT * FROM hr_leave_requests WHERE id=$1 AND company_id=$2 FOR UPDATE",[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Leave request not found.'};
        if(row.status!=='pending')return {status:409,error:'Only pending leave requests can be reviewed.'};
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.leave.review',payload:{status},evidence:['workforce_leave_request']});
        await client.query('UPDATE hr_leave_requests SET status=$1,reviewed_by=$2,reviewed_at=now() WHERE id=$3 AND company_id=$4',[status,req.user.id,row.id,req.user.company_id]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:status==='approved'?'leave_approved':'leave_rejected',sourceId:row.id,payload:{employeeId:row.employee_id,status,startDate:row.start_date,endDate:row.end_date}});
        await auditDepartment(client,req.user,'workforce_leave_'+status,row.id,{employeeId:row.employee_id,rationale});
        return {status:200,updated:true,leaveStatus:status};
      });
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Leave request could not be reviewed.'});}
  });

  router.get('/departments/workforce/employees',workforceAccess,userLimiter,async(req,res)=>{
    try {
      const rows=await db.query('SELECT id,full_name,work_email,job_title,department,manager_email,employment_type,status,start_date,created_at,updated_at FROM hr_employees WHERE company_id=$1 ORDER BY status,full_name LIMIT 1000',[req.user.company_id]);
      res.json({employees:rows.rows});
    } catch { res.status(500).json({error:'Employee directory could not be loaded.'}); }
  });
  router.post('/departments/workforce/employees',workforceAccess,userLimiter,async(req,res)=>{
    try {
      const fullName=String(req.body?.fullName||'').trim(),email=String(req.body?.workEmail||'').trim().toLowerCase(),title=String(req.body?.jobTitle||'').trim(),department=String(req.body?.department||'').trim(),employmentType=String(req.body?.employmentType||'full_time'),status=String(req.body?.status||'active');
      if(!fullName||fullName.length>160||!validEmail(email)||!title||title.length>160||!department||department.length>120||!employmentTypes.has(employmentType)||!employeeStatuses.has(status))return res.status(400).json({error:'Complete the employee name, work email, job title and department.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.employee.create',payload:{status,employmentType},evidence:['workforce_operations']});
        await client.query('INSERT INTO hr_employees(id,company_id,full_name,work_email,job_title,department,manager_email,employment_type,status,start_date,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',
          [id,req.user.company_id,fullName,email,title,department,String(req.body?.managerEmail||'').trim()||null,employmentType,status,req.body?.startDate||null,req.user.id]);
        if(status==='active'){
          for(const taskTitle of ['Complete employee documentation','Provision approved system access','Assign equipment and workspace','Complete policy and security orientation']){
            await client.query('INSERT INTO hr_onboarding_tasks(id,company_id,employee_id,title,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$5)',[crypto.randomUUID(),req.user.company_id,id,taskTitle,req.user.id]);
          }
        }
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'workforce_employee_created',id,JSON.stringify({fullName,email,title,department,employmentType,status,startDate:req.body?.startDate||null,defaultOnboardingTasks:status==='active'?4:0})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'employee_created',sourceId:id,payload:{employeeId:id,jobTitle:title,department,employmentType,status,startDate:req.body?.startDate||null}});
      });
      res.status(201).json({id,created:true});
    } catch(error) { console.error('[workforce-employee-create]',error?.code||'UNKNOWN',error?.message||'Unknown error'); res.status(error.code==='23505'?409:500).json({error:error.code==='23505'?'An employee with that work email already exists.':'Employee record could not be saved.',...(process.env.NODE_ENV==='test'?{detail:String(error?.message||'Unknown error').slice(0,500)}:{})}); }
  });
  router.put('/departments/workforce/employees/:id',workforceAccess,userLimiter,async(req,res)=>{
    try {
      const id=String(req.params.id||''),fullName=String(req.body?.fullName||'').trim(),email=String(req.body?.workEmail||'').trim().toLowerCase(),title=String(req.body?.jobTitle||'').trim(),department=String(req.body?.department||'').trim(),employmentType=String(req.body?.employmentType||'full_time'),status=String(req.body?.status||'active');
      if(!fullName||!validEmail(email)||!title||!department||!employmentTypes.has(employmentType)||!employeeStatuses.has(status))return res.status(400).json({error:'Check the employee details and status.'});
      const result=await db.transaction(async client=>{
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.employee.update',payload:{status,employmentType},evidence:['workforce_employee_records']});
        const updated=await client.query('UPDATE hr_employees SET full_name=$1,work_email=$2,job_title=$3,department=$4,manager_email=$5,employment_type=$6,status=$7,start_date=$8,updated_by=$9,updated_at=now() WHERE id=$10 AND company_id=$11 RETURNING updated_at',
          [fullName,email,title,department,String(req.body?.managerEmail||'').trim()||null,employmentType,status,req.body?.startDate||null,req.user.id,id,req.user.company_id]);
        if(!updated.rowCount)return {notFound:true};
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'workforce_employee_updated',id,JSON.stringify({fullName,email,title,department,employmentType,status,startDate:req.body?.startDate||null})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'employee_updated',sourceId:id+':'+String(updated.rows[0].updated_at),payload:{employeeId:id,jobTitle:title,department,employmentType,status,startDate:req.body?.startDate||null}});
        return {updated:true};
      });
      if(result.notFound)return res.status(404).json({error:'Employee record not found.'});
      res.json({updated:true});
    } catch(error) { res.status(error.code==='23505'?409:500).json({error:error.code==='23505'?'An employee with that work email already exists.':'Employee record could not be updated.'}); }
  });
  router.get('/departments/workforce/leave-requests',workforceAccess,userLimiter,async(req,res)=>{
    try {
      const rows=await db.query('SELECT l.id,l.employee_id,l.leave_type,l.start_date,l.end_date,l.reason,l.status,l.reviewed_at,e.full_name,e.work_email FROM hr_leave_requests l JOIN hr_employees e ON e.id=l.employee_id AND e.company_id=l.company_id WHERE l.company_id=$1 ORDER BY l.created_at DESC LIMIT 500',[req.user.company_id]);
      res.json({leaveRequests:rows.rows});
    } catch { res.status(500).json({error:'Leave requests could not be loaded.'}); }
  });
  router.post('/departments/workforce/leave-requests',workforceAccess,userLimiter,async(req,res)=>{
    try {
      const employeeId=String(req.body?.employeeId||''),leaveType=String(req.body?.leaveType||'annual'),start=String(req.body?.startDate||''),end=String(req.body?.endDate||'');
      if(!employeeId||!leaveTypes.has(leaveType)||!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||end<start)return res.status(400).json({error:'Select an employee, leave type and valid date range.'});
      const employee=await db.query('SELECT id FROM hr_employees WHERE id=$1 AND company_id=$2',[employeeId,req.user.company_id]);
      if(!employee.rowCount)return res.status(404).json({error:'Employee record not found.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        const overlap=await client.query("SELECT id FROM hr_leave_requests WHERE company_id=$1 AND employee_id=$2 AND status IN ('pending','approved') AND start_date<=$4 AND end_date>=$3 LIMIT 1",[req.user.company_id,employeeId,start,end]);
        if(overlap.rowCount)throw Object.assign(new Error('This leave request overlaps an existing pending or approved request.'),{status:409});
        await client.query('INSERT INTO hr_leave_requests(id,company_id,employee_id,leave_type,start_date,end_date,reason,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,req.user.company_id,employeeId,leaveType,start,end,String(req.body?.reason||'').trim()||null,req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'workforce_leave_requested',id,JSON.stringify({employeeId,leaveType,start,end})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'leave_requested',sourceId:id,payload:{leaveRequestId:id,employeeId,leaveType,startDate:start,endDate:end,status:'pending'}});
      });
      res.status(201).json({id,created:true});
    } catch(error) { res.status(error.status||500).json({error:error.status?error.message:'Leave request could not be saved.'}); }
  });
  router.patch('/departments/workforce/leave-requests/:id',workforceAccess,userLimiter,async(req,res)=>{
    const status=String(req.body?.status||'');
    if(!['approved','rejected'].includes(status))return res.status(400).json({error:'Choose Approved or Rejected.'});
    const result=await db.transaction(async client=>{
      const updated=await client.query('UPDATE hr_leave_requests SET status=$1,reviewed_by=$2,reviewed_at=now() WHERE id=$3 AND company_id=$4 AND status=$5 RETURNING employee_id,leave_type,start_date,end_date',[status,req.user.id,String(req.params.id||''),req.user.company_id,'pending']);
      if(!updated.rowCount)return {notFound:true};
      const row=updated.rows[0];
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'workforce_leave_'+status,String(req.params.id||''),JSON.stringify({employeeId:row.employee_id,leaveType:row.leave_type,startDate:row.start_date,endDate:row.end_date})]);
      await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'leave_'+status,sourceId:String(req.params.id||'')+':'+status,payload:{leaveRequestId:String(req.params.id||''),employeeId:row.employee_id,leaveType:row.leave_type,startDate:row.start_date,endDate:row.end_date,status}});
      return {updated:true};
    });
    if(result.notFound)return res.status(404).json({error:'Pending leave request not found.'});
    res.json({updated:true,status});
  });

  router.get('/platform/companies',userLimiter,async(_req,res)=>{
    const rows=(await db.query(`SELECT c.id,c.name,c.base_currency,c.display_currency,c.created_at,
      (SELECT COUNT(*) FROM app_users u WHERE u.company_id=c.id AND u.active=1) AS active_users
      FROM companies c WHERE c.id NOT IN ('aurex-platform','demo-company') ORDER BY c.created_at DESC`)).rows;
    res.json({companies:rows.map(row=>({...row,active_users:Number(row.active_users||0)}))});
  });
  router.post('/platform/companies',userLimiter,async(req,res)=>{
    try {
      const name=String(req.body?.name||'').trim().slice(0,140),email=String(req.body?.adminEmail||'').trim().toLowerCase(),password=String(req.body?.adminPassword||'');
      if(!name)return res.status(400).json({error:'Enter the company name.'});
      if(!validEmail(email))return res.status(400).json({error:'Enter a valid company administrator email.'});
      if(password.length<12||password.length>128)return res.status(400).json({error:'The administrator password must be between 12 and 128 characters.'});
      const duplicate=await db.query('SELECT 1 FROM app_users WHERE lower(email)=lower($1) LIMIT 1',[email]);
      if(duplicate.rowCount)return res.status(409).json({error:'That email address already has an AUREX account.'});
      const companyId=crypto.randomUUID(),userId=crypto.randomUUID(),{salt,hash}=await hashAccountPassword(password);
      await db.transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(724190341)");
        const exists=await client.query('SELECT 1 FROM app_users WHERE lower(email)=lower($1) LIMIT 1',[email]);
        if(exists.rowCount)throw new Error('EMAIL_EXISTS');
        await client.query('INSERT INTO companies(id,name,base_currency) VALUES($1,$2,$3)',[companyId,name,'INR']);
        for(const account of DEFAULT_CHART_OF_ACCOUNTS)await client.query('INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES($1,$2,$3,$4,$5)',
          [companyId,account.code,account.name,account.type,account.normalBalance]);
        await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,$5,'admin',$6::jsonb)",
          [userId,email,hash,salt,companyId,JSON.stringify(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'])]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [companyId,req.user.id,'company_workspace_created',companyId,JSON.stringify({name,adminEmail:email})]);
      });
      res.status(201).json({companyId,name,adminEmail:email});
    } catch(error) {
      if(error.message==='EMAIL_EXISTS'||error?.code==='23505')return res.status(409).json({error:'That email address already has an AUREX account.'});
      res.status(500).json({error:'Company workspace could not be created.'});
    }
  });

  router.get('/account/config',requireAdmin,userLimiter,(_req,res)=>{
    res.json({maxActiveUsers:3,selfRegistrationEnabled:false,emailVerificationEnabled:false,signInEnabled:true});
  });

  router.get('/account/users',requireAdmin,userLimiter,async(req,res)=>{
    const result=await db.query('SELECT id,email,active,email_verified,role,departments_json,created_at FROM app_users WHERE company_id=$1 ORDER BY created_at,id',[req.user.company_id]);
    const users=result.rows;
    res.json({activeCount:users.filter(user=>Number(user.active)===1).length,users:users.map(user=>({
      id:user.id,email:user.email,active:Number(user.active)===1,emailVerified:Number(user.email_verified)===1,
      role:user.role,departments:parseJsonArray(user.departments_json),createdAt:user.created_at
    }))});
  });

  router.post('/account/users',requireAdmin,userLimiter,async(req,res)=>{
    try {
      const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||''),role=String(req.body?.role||'user');
      const departments=Array.isArray(req.body?.departments)?[...new Set(req.body.departments.map(value=>String(value).toLowerCase()))]:['finance'];
      if(role!=='user')return res.status(400).json({error:'The existing Admin account is reserved and cannot be duplicated or reassigned here. Only Department User accounts can be created or changed.'});
      if(!departments.length||departments.some(value=>!DEPARTMENTS.has(value)))return res.status(400).json({error:'Select valid department permissions.'});
      if(!validEmail(email))return res.status(400).json({error:'Enter a valid company email address.'});
      if(password.length<12||password.length>128)return res.status(400).json({error:'The account password must be between 12 and 128 characters.'});
      const {salt,hash}=await hashAccountPassword(password),id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const count=await client.query('SELECT COUNT(*)::int AS count FROM app_users WHERE active=1 AND company_id=$1',[req.user.company_id]);
        if(Number(count.rows[0]?.count||0)>=3)throw new Error('COMPANY_USER_LIMIT');
        await client.query('INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,$5,$6,$7::jsonb)',
          [id,email,hash,salt,req.user.company_id,role,JSON.stringify(departments)]);
        if(role==='user')for(const key of FEATURE_KEYS)await client.query(
          'INSERT INTO app_user_feature_permissions(user_id,company_id,feature_key,allowed,updated_by) VALUES($1,$2,$3,$4,$5)',
          [id,req.user.company_id,key,departments.includes('finance')&&['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(key)?1:0,req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'employee_created',id,JSON.stringify({email,role,departments})]);
      });
      res.status(201).json({id,email,active:true,emailVerified:false,role,departments,message:'Employee account created and ready to sign in. Email verification is not enabled.'});
    } catch(error) {
      if(error.message==='COMPANY_USER_LIMIT')return res.status(409).json({error:'This company already has 3 active employees. Disable an existing employee before adding another.'});
      res.status(pgError(error)).json({error:error.code==='23505'?'An account with that email already exists.':'The user account could not be created.'});
    }
  });

  router.put('/account/users/:id/permissions',requireAdmin,userLimiter,async(req,res)=>{
    try {
      const id=String(req.params.id||'');
      if(id===req.user.id)return res.status(400).json({error:'You cannot change your own administrator permissions.'});
      const role=String(req.body?.role||'user'),departments=Array.isArray(req.body?.departments)?[...new Set(req.body.departments.map(value=>String(value).toLowerCase()))]:[];
      if(role!=='user')return res.status(400).json({error:'The existing Admin account is reserved and cannot be duplicated or reassigned here. Only Department User accounts can be created or changed.'});
      if(!departments.length||departments.some(value=>!DEPARTMENTS.has(value)))return res.status(400).json({error:'Select valid department permissions.'});
      const result=await db.transaction(async client=>{
        const updated=await client.query('UPDATE app_users SET role=$1,departments_json=$2::jsonb,updated_at=now() WHERE id=$3 AND company_id=$4 AND role=$5',[role,JSON.stringify(departments),id,req.user.company_id,'user']);
        if(updated.rowCount){
          await client.query('DELETE FROM app_sessions WHERE user_id=$1',[id]);
          await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
            [req.user.company_id,req.user.id,'employee_permissions_changed',id,JSON.stringify({role,departments,sessionsRevoked:true})]);
        }
        return updated.rowCount;
      });
      if(!result)return res.status(404).json({error:'Employee account not found.'});
      res.json({updated:true,role,departments,sessionsRevoked:true});
    } catch(error) { res.status(500).json({error:'Employee permissions could not be updated.'}); }
  });

  router.post('/account/users/:id/disable',requireAdmin,userLimiter,async(req,res)=>{
    if(String(req.params.id||'')===req.user.id)return res.status(400).json({error:'You cannot disable your own account.'});
    const id=String(req.params.id||'');
    const changed=await db.transaction(async client=>{
      const result=await client.query('UPDATE app_users SET active=0,updated_at=now() WHERE id=$1 AND company_id=$2 AND active=1 AND role=$3',[id,req.user.company_id,'user']);
      if(result.rowCount){
        await client.query('DELETE FROM app_sessions WHERE user_id=$1',[id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'employee_disabled',id,JSON.stringify({sessionsRevoked:true})]);
      }
      return result.rowCount;
    });
    if(!changed)return res.status(404).json({error:'Active user account not found.'});
    res.json({disabled:true,message:'Employee access disabled. One company user seat is now available.'});
  });

  router.post('/account/users/:id/enable',requireAdmin,userLimiter,async(req,res)=>{
    const id=String(req.params.id||'');
    const result=await db.transaction(async client=>{
      await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
      const count=await client.query('SELECT COUNT(*)::int AS count FROM app_users WHERE company_id=$1 AND active=1',[req.user.company_id]);
      if(Number(count.rows[0]?.count||0)>=3)return {changes:0,limit:true};
      const updated=await client.query('UPDATE app_users SET active=1,updated_at=now() WHERE id=$1 AND company_id=$2 AND active=0 AND role=$3',[id,req.user.company_id,'user']);
      if(updated.rowCount)await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [req.user.company_id,req.user.id,'employee_enabled',id,JSON.stringify({seatLimit:3})]);
      return {changes:updated.rowCount,limit:false};
    });
    if(result.limit)return res.status(409).json({error:'This company already has 3 active employees. Disable another employee before reactivating this account.'});
    if(!result.changes)return res.status(404).json({error:'Disabled employee account not found.'});
    res.json({enabled:true});
  });

  router.post('/account/change-password',userLimiter,async(req,res)=>{
    try {
      const email=String(req.body?.email||'').trim().toLowerCase(),currentPassword=String(req.body?.currentPassword||''),newPassword=String(req.body?.newPassword||'');
      if(!validEmail(email)||!currentPassword)return res.status(400).json({error:'Enter the company email and current password.'});
      if(newPassword.length<12||newPassword.length>128)return res.status(400).json({error:'The new password must be between 12 and 128 characters.'});
      const result=await db.query('SELECT id,password_hash,password_salt,active,email FROM app_users WHERE id=$1 AND company_id=$2',[req.user.id,req.user.company_id]);
      const user=result.rows[0];
      if(!user||Number(user.active)!==1||user.email.toLowerCase()!==email)return res.status(401).json({error:'The account email or current password is incorrect.'});
      const currentHash=await scryptAsync(currentPassword,user.password_salt),expected=Buffer.from(user.password_hash,'hex');
      if(expected.length!==currentHash.length||!crypto.timingSafeEqual(expected,currentHash))return res.status(401).json({error:'The account email or current password is incorrect.'});
      const {salt,hash}=await hashAccountPassword(newPassword);
      await db.transaction(async client=>{
        await client.query('UPDATE app_users SET password_hash=$1,password_salt=$2,updated_at=now() WHERE id=$3',[hash,salt,user.id]);
        await client.query('DELETE FROM app_sessions WHERE user_id=$1',[user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'employee_password_changed',user.id,JSON.stringify({sessionsRevoked:true})]);
      });
      clearSessionCookie(res);res.json({updated:true,message:'Password updated. Sign in again with the new password.'});
    } catch { res.status(500).json({error:'The password could not be updated.'}); }
  });



  router.post('/ledger/post-transaction',async(req,res)=>{
    try {
      const tx={...(req.body?.transaction||{})};
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company)throw Object.assign(new Error('Company ledger was not found.'),{status:404});
      const requestedCurrency=String(tx.currency||company.base_currency).toUpperCase();
      if(requestedCurrency!==String(company.base_currency).toUpperCase()){
        const fx=await fetchFxRate(db,requestedCurrency,company.base_currency,{date:String(tx.date||'')});
        if(fx.stale)throw Object.assign(new Error('The exchange-rate provider returned only a stale cached rate. Foreign-currency posting is paused until a fresh rate is available.'),{status:503});
        tx.fxRate=fx;
      }
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.ledger.post',payload:{amountMinor:Math.round(Number(tx.amount||0)*100),type:String(tx.type||''),status:String(tx.status||'')},evidence:req.body?.documentId?['company_documents']:['ledger']});
      const result=await postTransactionPostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,transaction:tx,documentId:req.body?.documentId||null,idempotencyKey:req.get('Idempotency-Key')||null});
      res.status(201).json(result);
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'This journal conflicts with an existing record or account. No duplicate posting was created.'});
      res.status(error.status||400).json({error:error?.message||'The transaction could not be posted to the ledger.'});
    }
  });


  router.get('/finance/workspace-state',async(req,res)=>{
    try {
      const result=await db.query('SELECT state_json,updated_at FROM finance_workspace_state WHERE company_id=$1',[req.user.company_id]);
      const row=result.rows[0],access=await workspaceFeatureAccess(req.user);
      const raw=row?.state_json||null,state=raw?sanitizeFinanceWorkspaceState(raw):null;
      res.json({state:restrictWorkspaceStateForUser(req.user,state,access),updatedAt:row?.updated_at||null});
    } catch { res.status(500).json({error:'Finance workspace state could not be loaded.'}); }
  });

  router.put('/finance/workspace-state',async(req,res)=>{
    try {
      let state=sanitizeFinanceWorkspaceState(req.body?.state);
      if(req.user.role==='user'){
        const existingResult=await db.query('SELECT state_json FROM finance_workspace_state WHERE company_id=$1',[req.user.company_id]);
        const raw=existingResult.rows[0]?.state_json;
        const existing=raw?sanitizeFinanceWorkspaceState(raw):{};
        const access=await workspaceFeatureAccess(req.user);
        if(!access.intelligence)for(const key of ['cash','buffer','speed','swept','recurringFlows']){
          if(existing[key]!==undefined)state[key]=existing[key];else delete state[key];
        }
        if(!access.banking){
          for(const key of ['advances','capital','log']){if(existing[key]!==undefined)state[key]=existing[key];else delete state[key];}
          const restricted=(existing.transactions||[]).filter(item=>!['sales','purchase'].includes(String(item?.type||'')));
          const permitted=(state.transactions||[]).filter(item=>['sales','purchase'].includes(String(item?.type||'')));
          state.transactions=[...restricted,...permitted].slice(-5000);
        }
      }
      const serialized=JSON.stringify(state);
      if(Buffer.byteLength(serialized,'utf8')>2*1024*1024)return res.status(413).json({error:'Finance workspace state exceeds the 2 MB limit.'});
      await db.query(`INSERT INTO finance_workspace_state(company_id,state_json,updated_at)
        VALUES($1,$2::jsonb,now())
        ON CONFLICT(company_id) DO UPDATE SET state_json=EXCLUDED.state_json,updated_at=now()`,
        [req.user.company_id,serialized]);
      res.json({saved:true,updatedAt:new Date().toISOString()});
    } catch(error) { res.status(400).json({error:error.message||'Finance workspace state could not be saved.'}); }
  });


  // Company client profiles are stored in PostgreSQL for production accounts.
  // Keep this API compatible with the Finance client directory and invoice workflow.
  router.get('/clients',financeAccess,userLimiter,async(req,res)=>{
    try {
      const rows=(await db.query('SELECT id,name,profile_json,created_at,updated_at FROM company_clients WHERE company_id=$1 ORDER BY lower(name)',[req.user.company_id])).rows;
      res.json({clients:rows.map(row=>{
        let profile={};
        try { profile=typeof row.profile_json==='string'?JSON.parse(row.profile_json):(row.profile_json||{}); } catch {}
        return {...profile,id:row.id,name:row.name,createdAt:row.created_at,updatedAt:row.updated_at};
      })});
    } catch(error) { res.status(500).json({error:'Company client records could not be loaded.'}); }
  });
  router.post('/clients/sync',financeAccess,userLimiter,async(req,res)=>{
    try {
      const profiles=Array.isArray(req.body?.profiles)?req.body.profiles:null;
      if(!profiles)return res.status(400).json({error:'Client profiles must be provided as a list.'});
      if(profiles.length>1000)return res.status(413).json({error:'A maximum of 1,000 client profiles can be synchronized at once.'});
      let saved=0;
      await db.transaction(async client=>{
        for(const raw of profiles) {
          const profile=raw&&typeof raw==='object'?raw:{};
          const name=String(profile.name||'').trim().slice(0,120);
          if(!name)continue;
          const safe={name,type:String(profile.type||'Client / Supplier').slice(0,80),contact:String(profile.contact||'').slice(0,120),
            email:String(profile.email||'').slice(0,180),phone:String(profile.phone||'').slice(0,50),website:String(profile.website||'').slice(0,180),
            industry:String(profile.industry||'').slice(0,120),taxId:String(profile.taxId||'').slice(0,100),address:String(profile.address||'').slice(0,1000),
            notes:String(profile.notes||'').slice(0,10000),tasks:String(profile.tasks||'').slice(0,5000),activity:Array.isArray(profile.activity)?profile.activity.slice(-200):[]};
          const json=JSON.stringify(safe);
          if(Buffer.byteLength(json,'utf8')>25000)throw new Error('A client profile is too large to save.');
          await client.query('INSERT INTO company_clients(id,company_id,name,profile_json) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(company_id,name) DO UPDATE SET profile_json=EXCLUDED.profile_json,updated_at=now()',
            [crypto.randomUUID(),req.user.company_id,name,json]);
          saved++;
        }
        await auditDepartment(client,req.user,'client_profiles_synchronized',req.user.company_id,{submittedCount:profiles.length,savedCount:saved});
      });
      res.json({saved});
    } catch(error) { res.status(400).json({error:error.message||'Client records could not be saved.'}); }
  });
  // India bank connectivity: consent-first Account Aggregator flow. Imported transactions
  // remain unmatched until a human maps them to the accounting ledger.
  router.get('/banking/status',async(req,res)=>{
    const config=setuAaConfig();
    const rows=(await db.query("SELECT status,COUNT(*)::int AS count FROM bank_aa_consents WHERE company_id=$1 GROUP BY status",[req.user.company_id])).rows;
    res.json({provider:'Setu Account Aggregator',configured:config.configured,environment:config.environment,consents:rows,
      productionReady:config.configured&&config.environment==='production',note:'Requires BUSINEST FIU onboarding, licensed AA partner, customer consent and production credentials.'});
  });
  router.post('/banking/consents',requireAdmin,async(req,res)=>{
    try {
      const body=buildBankConsent({mobile:req.body?.mobile,from:req.body?.from,to:req.body?.to});
      const created=await setuAaRequest('/v2/consents',{method:'POST',body});
      if(!created?.id||!created?.url)throw new Error('Setu did not return a consent identifier and approval URL.');
      const id=crypto.randomUUID();
      await db.query(`INSERT INTO bank_aa_consents(id,company_id,provider,provider_consent_id,consent_url,status,data_from,data_to,created_by,last_status_json)
        VALUES($1,$2,'setu',$3,$4,$5,$6,$7,$8,$9::jsonb)`,
        [id,req.user.company_id,created.id,created.url,created.status||'PENDING',body.dataRange.from,body.dataRange.to,req.user.id,JSON.stringify(created)]);
      await db.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [req.user.company_id,req.user.id,'bank_aa_consent_created',id,JSON.stringify({provider:'setu',status:created.status||'PENDING',dataRange:body.dataRange})]);
      res.status(201).json({id,providerConsentId:created.id,approvalUrl:created.url,status:created.status||'PENDING',message:'The account holder must review and approve this consent with their Account Aggregator.'});
    } catch(error) { res.status(error.status||400).json({error:error.message||'Bank consent could not be created.'}); }
  });
  router.get('/banking/consents/:id',async(req,res)=>{
    try {
      const row=(await db.query('SELECT * FROM bank_aa_consents WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return res.status(404).json({error:'Bank consent not found.'});
      const status=await setuAaRequest('/v2/consents/'+encodeURIComponent(row.provider_consent_id)+'?expanded=true');
      const nextStatus=String(status.status||row.status).toUpperCase();
      await db.query('UPDATE bank_aa_consents SET status=$1,last_status_json=$2::jsonb,updated_at=now() WHERE id=$3 AND company_id=$4',
        [nextStatus,JSON.stringify({status:nextStatus,consentExpiry:status.detail?.consentExpiry||null,fiTypes:status.detail?.fiTypes||[],dataRange:status.detail?.dataRange||null}),row.id,req.user.company_id]);
      res.json({id:row.id,status:nextStatus,approvalUrl:row.consent_url,detail:{consentExpiry:status.detail?.consentExpiry||null,fiTypes:status.detail?.fiTypes||[],dataRange:status.detail?.dataRange||null}});
    } catch(error) { res.status(error.status||400).json({error:error.message||'Bank consent status could not be refreshed.'}); }
  });
  router.post('/banking/consents/:id/sessions',requireAdmin,async(req,res)=>{
    try {
      const row=(await db.query('SELECT * FROM bank_aa_consents WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return res.status(404).json({error:'Bank consent not found.'});
      if(!['ACTIVE','APPROVED'].includes(String(row.status).toUpperCase()))return res.status(409).json({error:'Only an approved, active consent can be used to request bank data.'});
      const from=req.body?.from?new Date(req.body.from):new Date(row.data_from),to=req.body?.to?new Date(req.body.to):new Date(row.data_to);
      if(!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||from<new Date(row.data_from)||to>new Date(row.data_to)||from>=to)return res.status(400).json({error:'Requested data range must be inside the customer-approved consent range.'});
      const created=await setuAaRequest('/v2/sessions',{method:'POST',body:{consentId:row.provider_consent_id,dataRange:{from:from.toISOString(),to:to.toISOString()},format:'json'}});
      if(!created?.id)throw new Error('Setu did not return a data-session identifier.');
      const id=crypto.randomUUID();
      await db.query("INSERT INTO bank_aa_data_sessions(id,company_id,consent_id,provider_session_id,status) VALUES($1,$2,$3,$4,$5)",
        [id,req.user.company_id,row.id,created.id,created.status||'PENDING']);
      res.status(201).json({id,providerSessionId:created.id,status:created.status||'PENDING',message:'Bank data is being prepared by the Account Aggregator.'});
    } catch(error) { res.status(error.status||400).json({error:error.message||'Bank data session could not be created.'}); }
  });
  router.get('/banking/sessions/:id/fetch',async(req,res)=>{
    try {
      const row=(await db.query('SELECT s.*,c.provider_consent_id FROM bank_aa_data_sessions s JOIN bank_aa_consents c ON c.id=s.consent_id AND c.company_id=s.company_id WHERE s.id=$1 AND s.company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return res.status(404).json({error:'Bank data session not found.'});
      const data=await setuAaRequest('/v2/sessions/'+encodeURIComponent(row.provider_session_id));
      const status=String(data.status||'PENDING').toUpperCase();
      await db.query('UPDATE bank_aa_data_sessions SET status=$1 WHERE id=$2 AND company_id=$3',[status,row.id,req.user.company_id]);
      let inserted=0;
      if(['PARTIAL','COMPLETED'].includes(status)){
        for(const fip of data.fips||[])for(const account of fip.accounts||[]){
          const acc=account.data?.account||account.data?.decryptedFI?.account||{};
          const masked=String(account.maskedAccNumber||acc.maskedAccNumber||'').slice(0,32);
          const txns=acc.transactions?.transaction||[];
          for(const tx of txns){
            const txnDate=String(tx.valueDate||tx.transactionTimestamp||'').slice(0,10);
            const amount=Number(tx.amount),direction=String(tx.type||'').toUpperCase()==='CREDIT'?'credit':'debit';
            if(!/^\d{4}-\d{2}-\d{2}$/.test(txnDate)||!Number.isFinite(amount)||amount<=0)continue;
            const amountMinor=Math.round(amount*100),reference=String(tx.reference||'').slice(0,120);
            const providerId=String(tx.txnId||crypto.createHash('sha256').update([masked,txnDate,amount,direction,reference,tx.narration].join('|')).digest('hex'));
            const hash=crypto.createHash('sha256').update(JSON.stringify(tx)).digest('hex');
            const result=await db.query(`INSERT INTO bank_feed_transactions(id,company_id,provider,provider_transaction_id,account_mask,transaction_date,description,amount_minor,direction,currency,reference,raw_hash)
              VALUES($1,$2,'setu',$3,$4,$5,$6,$7,$8,'INR',$9,$10) ON CONFLICT(company_id,provider,provider_transaction_id) DO NOTHING`,
              [crypto.randomUUID(),req.user.company_id,providerId,masked,txnDate,String(tx.narration||'Bank transaction').slice(0,240),amountMinor,direction,reference,hash]);
            inserted+=result.rowCount||0;
          }
        }
      }
      const rows=(await db.query("SELECT id,account_mask,transaction_date,description,amount_minor,direction,currency,reference,status FROM bank_feed_transactions WHERE company_id=$1 AND provider='setu' ORDER BY transaction_date DESC LIMIT 200",[req.user.company_id])).rows;
      res.json({status,inserted,transactions:rows.map(x=>({...x,amount_minor:Number(x.amount_minor)})),postingPolicy:'Imported transactions are not posted to the ledger automatically. Match and approve them first.'});
    } catch(error) { res.status(error.status||400).json({error:error.message||'Bank transactions could not be fetched.'}); }
  });
  router.get('/banking/transactions',async(req,res)=>{
    const rows=(await db.query('SELECT id,account_mask,transaction_date,description,amount_minor,direction,currency,reference,status FROM bank_feed_transactions WHERE company_id=$1 ORDER BY transaction_date DESC LIMIT 500',[req.user.company_id])).rows;
    res.json({transactions:rows.map(x=>({...x,amount_minor:Number(x.amount_minor)}))});
  });

  // India GST/TDS preparation. Return drafts are not filed automatically; GSP onboarding,
  // taxpayer API consent, final tax review and EVC/DSC authorization remain mandatory.
  router.get('/tax/india/profile',async(req,res)=>{
    const row=(await db.query('SELECT * FROM india_tax_profiles WHERE company_id=$1',[req.user.company_id])).rows[0]||{};
    res.json({profile:row});
  });
  router.put('/tax/india/profile',requireAdmin,async(req,res)=>{
    const gstin=String(req.body?.gstin||'').trim().toUpperCase(),validation=validateIndianGstin(gstin);
    if(gstin&&!validation.valid)return res.status(400).json({error:validation.reason});
    const filingFrequency=String(req.body?.filingFrequency||'monthly');
    if(!['monthly','quarterly'].includes(filingFrequency))return res.status(400).json({error:'Filing frequency must be monthly or quarterly.'});
    const row=(await db.query(`INSERT INTO india_tax_profiles(company_id,gstin,legal_name,state_code,gst_registration_type,filing_frequency,tds_tan,gsp_provider,gsp_configured,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,false,now())
      ON CONFLICT(company_id) DO UPDATE SET gstin=EXCLUDED.gstin,legal_name=EXCLUDED.legal_name,state_code=EXCLUDED.state_code,gst_registration_type=EXCLUDED.gst_registration_type,
      filing_frequency=EXCLUDED.filing_frequency,tds_tan=EXCLUDED.tds_tan,gsp_provider=EXCLUDED.gsp_provider,updated_at=now() RETURNING *`,
      [req.user.company_id,gstin||null,String(req.body?.legalName||'').slice(0,180)||null,validation.stateCode||String(req.body?.stateCode||'').slice(0,2)||null,
       String(req.body?.registrationType||'regular'),filingFrequency,String(req.body?.tan||'').trim().toUpperCase()||null,String(req.body?.gspProvider||'').slice(0,80)||null])).rows[0];
    res.json({saved:true,profile:row});
  });
  router.post('/tax/india/gst/calculate',(req,res)=>{
    try { res.json(calculateGst(req.body||{})); } catch(error) { res.status(400).json({error:error.message}); }
  });
  router.post('/tax/india/tds/calculate',(req,res)=>{
    try { res.json(calculateTds(req.body||{})); } catch(error) { res.status(400).json({error:error.message}); }
  });
  router.get('/tax/india/documents',async(req,res)=>{
    const rows=(await db.query('SELECT id,document_type,document_date,counterparty_name,counterparty_gstin,document_number,taxable_minor,cgst_minor,sgst_minor,igst_minor,cess_minor,tds_section,tds_rate,tds_base_minor,tds_minor,tax_period,review_status FROM india_tax_documents WHERE company_id=$1 ORDER BY document_date DESC,created_at DESC LIMIT 300',[req.user.company_id])).rows;
    res.json({documents:rows.map(row=>({...row,taxable_minor:Number(row.taxable_minor),cgst_minor:Number(row.cgst_minor),sgst_minor:Number(row.sgst_minor),igst_minor:Number(row.igst_minor),cess_minor:Number(row.cess_minor),tds_base_minor:row.tds_base_minor==null?null:Number(row.tds_base_minor),tds_minor:row.tds_minor==null?null:Number(row.tds_minor)}))});
  });
  router.post('/tax/india/documents',async(req,res)=>{
    try {
      const types=['sales_invoice','sales_credit_note','purchase_invoice','purchase_debit_note','tds_deduction','tds_deposit'];
      const type=String(req.body?.documentType||'');
      if(!types.includes(type))return res.status(400).json({error:'Unsupported India tax document type.'});
      const date=String(req.body?.date||'');
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date)))return res.status(400).json({error:'Enter a valid document date.'});
      const number=String(req.body?.documentNumber||'').trim().slice(0,80),party=String(req.body?.counterpartyName||'').trim().slice(0,180);
      if(!number||!party)return res.status(400).json({error:'Document number and counterparty name are required.'});
      const taxPeriod=String(req.body?.taxPeriod||date.slice(0,7));
      if(!/^(?:\d{4}-(?:0[1-9]|1[0-2])|\d{4}-Q[1-4])$/.test(taxPeriod))return res.status(400).json({error:'Tax period must use YYYY-MM or YYYY-Q1 to YYYY-Q4 format.'});
      const id=crypto.randomUUID();
      const row=(await db.query(`INSERT INTO india_tax_documents(id,company_id,document_type,document_date,counterparty_name,counterparty_gstin,document_number,place_of_supply_state,supply_type,taxable_minor,cgst_minor,sgst_minor,igst_minor,cess_minor,tds_section,tds_rate,tds_base_minor,tds_minor,tax_period,metadata_json,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21) RETURNING *`,
        [id,req.user.company_id,type,date,party,String(req.body?.counterpartyGstin||'').trim().toUpperCase()||null,number,String(req.body?.placeOfSupplyState||'').slice(0,2)||null,
         String(req.body?.supplyType||'intra_state'),Math.round(Number(req.body?.taxableAmount||0)*100),Math.round(Number(req.body?.cgstAmount||0)*100),
         Math.round(Number(req.body?.sgstAmount||0)*100),Math.round(Number(req.body?.igstAmount||0)*100),Math.round(Number(req.body?.cessAmount||0)*100),
         String(req.body?.tdsSection||'').trim()||null,req.body?.tdsRate==null?null:Number(req.body.tdsRate),req.body?.tdsBaseAmount==null?null:Math.round(Number(req.body.tdsBaseAmount)*100),
         req.body?.tdsAmount==null?null:Math.round(Number(req.body.tdsAmount)*100),taxPeriod,JSON.stringify(req.body?.metadata||{}),req.user.id])).rows[0];
      res.status(201).json({saved:true,document:{...row, taxable_minor:Number(row.taxable_minor),cgst_minor:Number(row.cgst_minor),sgst_minor:Number(row.sgst_minor),igst_minor:Number(row.igst_minor),cess_minor:Number(row.cess_minor)}});
    } catch(error) { res.status(error.code==='23505'?409:400).json({error:error.code==='23505'?'A document with this type and number already exists.':error.message||'Tax document could not be saved.'}); }
  });

  router.post('/tax/india/documents/:id/review',requireAdmin,async(req,res)=>{
    const status=String(req.body?.status||'');
    if(!['reviewed','draft'].includes(status))return res.status(400).json({error:'Tax document review status must be reviewed or draft.'});
    const result=await db.query('UPDATE india_tax_documents SET review_status=$1 WHERE id=$2 AND company_id=$3 AND review_status IN (\'draft\',\'reviewed\') RETURNING id,document_type,document_number,review_status',
      [status,req.params.id,req.user.company_id]);
    if(!result.rowCount)return res.status(404).json({error:'Editable tax document not found.'});
    await db.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
      [req.user.company_id,req.user.id,'india_tax_document_reviewed',req.params.id,JSON.stringify({status})]);
    res.json({reviewed:true,document:result.rows[0]});
  });

  router.post('/tax/india/returns/prepare',async(req,res)=>{
    try {
      const type=String(req.body?.returnType||'').toUpperCase(),period=String(req.body?.taxPeriod||'');
      if(!['GSTR1','GSTR3B','TDS'].includes(type)||!(type==='TDS'?/^\d{4}-Q[1-4]$/.test(period):/^\d{4}-(0[1-9]|1[0-2])$/.test(period)))return res.status(400).json({error:'Choose GSTR1/GSTR3B with YYYY-MM or TDS with YYYY-Q1 to YYYY-Q4.'});
      const docs=(await db.query('SELECT * FROM india_tax_documents WHERE company_id=$1 AND tax_period=$2 AND review_status IN (\'reviewed\',\'included_in_return\')',[req.user.company_id,period])).rows;
      const prepared=type==='GSTR1'?prepareGstr1(docs,period):type==='GSTR3B'?prepareGstr3b(docs,period):prepareTdsReturn(docs,period,req.body?.tdsForm||'26Q');
      const id=crypto.randomUUID();
      const row=(await db.query(`INSERT INTO india_tax_return_drafts(id,company_id,return_type,tax_period,payload_json,validation_json,status,created_by)
        VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)
        ON CONFLICT(company_id,return_type,tax_period) DO UPDATE SET payload_json=EXCLUDED.payload_json,validation_json=EXCLUDED.validation_json,status='draft',updated_at=now()
        RETURNING *`,
        [id,req.user.company_id,type,period,JSON.stringify(prepared),JSON.stringify(prepared.validation),prepared.validation.valid?'validated':'draft',req.user.id])).rows[0];
      res.status(201).json({saved:true,returnId:row.id,returnType:type,taxPeriod:period,status:row.status,payload:prepared});
    } catch(error) { res.status(400).json({error:error.message||'Tax return draft could not be prepared.'}); }
  });
  router.get('/tax/india/returns',async(req,res)=>{
    const rows=(await db.query('SELECT id,return_type,tax_period,validation_json,status,provider_reference,created_at,updated_at FROM india_tax_return_drafts WHERE company_id=$1 ORDER BY tax_period DESC,return_type LIMIT 100',[req.user.company_id])).rows;
    res.json({returns:rows});
  });
  router.post('/tax/india/returns/:id/submit',requireAdmin,(_req,res)=>{
    res.status(501).json({error:'Electronic GST/TDS filing is not enabled. BUSINEST must first be onboarded with a GSTN-authorised GSP and taxpayer API consent; no return has been submitted.'});
  });

  router.get('/finance/reports',async(req,res)=>{
    try {
      const report=await buildLedgerFinancialReport(db,req.user.company_id,{
        from:req.query.from?String(req.query.from):undefined,
        to:req.query.to?String(req.query.to):undefined,
        asOf:req.query.asOf?String(req.query.asOf):undefined
      });
      res.json({source:'server-posted-ledger',report});
    } catch(error) { res.status(400).json({error:error.message||'Finance reports could not be generated.'}); }
  });

  router.get('/finance/cash-forecast',async(req,res)=>{
    try {
      const daysRaw=Number(req.query.days||60),days=Number.isInteger(daysRaw)?Math.max(7,Math.min(180,daysRaw)):60;
      const asOf=String(req.query.asOf||new Date().toISOString().slice(0,10));
      const forecast=await buildLedgerCashForecast(db,req.user.company_id,{days,asOf});
      res.json(forecast);
    } catch(error) { res.status(400).json({error:error.message||'Ledger cash forecast could not be generated.'}); }
  });

  router.get('/finance/dashboard-summary',async(req,res)=>{
    try {
      const asOf=req.query.asOf?String(req.query.asOf):new Date().toISOString().slice(0,10);
      const report=await buildLedgerFinancialReport(db,req.user.company_id,{from:asOf,to:asOf,asOf});
      res.json({source:'server-posted-ledger',currency:report.currency,asOf:report.period.asOf,
        cashBalanceMinor:report.cashPosition.cashMinor,receivablesMinor:report.workingCapital.receivablesMinor,
        payablesMinor:report.workingCapital.payablesMinor,netProfitMinor:report.profitAndLoss.netProfitMinor,
        balanceSheetDifferenceMinor:report.balanceSheet.balancingDifferenceMinor});
    } catch(error) { res.status(400).json({error:error.message||'Finance dashboard summary could not be generated.'}); }
  });



  router.post('/ledger/opening-balances',async(req,res)=>{
    try {
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.opening_balances.post',payload:{status:'posted'},evidence:['ledger_opening_balances']});
      const result=await postOpeningBalancesPostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,date:String(req.body?.date||''),input:req.body?.lines});
      res.status(201).json(result);
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'Opening balances conflict with an existing ledger record.'});
      res.status(error.status||400).json({error:error.message||'Opening balances could not be posted.'});
    }
  });
  router.post('/ledger/reconcile-bank',async(req,res)=>{
    try {
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.bank.reconcile',payload:{status:'reconciled'},evidence:['bank_statement','ledger']});
      const result=await reconcileBankPostgres(db,{
        companyId:req.user.company_id,actorUserId:req.user.id,
        accountCode:String(req.body?.accountCode||'').trim(),
        statementStart:String(req.body?.statementStart||''),statementEnd:String(req.body?.statementEnd||''),
        statementClosingBalance:req.body?.statementClosingBalance,matchedEntries:req.body?.matchedEntries
      });
      res.status(201).json(result);
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'This bank transaction has already been reconciled or the reconciliation conflicts with an existing record.'});
      res.status(error.status||400).json({error:error.message||'Bank reconciliation could not be completed.'});
    }
  });
  router.post('/ledger/apply-supplier-advance',async(req,res)=>{
    try {
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.supplier_advance.apply',payload:{amountMinor:Math.round(Number(req.body?.amount||0)*100)},evidence:['supplier_advance','ledger']});
      const result=await applyAdvancePostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,kind:'supplier',
        party:req.body?.party,advanceReference:req.body?.advanceReference,invoiceReference:req.body?.billReference,date:req.body?.date,amount:req.body?.amount});
      res.status(201).json(result);
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'Supplier advance application conflicts with an existing ledger record.'});
      res.status(error.status||400).json({error:error.message||'Supplier advance could not be applied.'});
    }
  });
  router.post('/ledger/apply-customer-advance',async(req,res)=>{
    try {
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.customer_advance.apply',payload:{amountMinor:Math.round(Number(req.body?.amount||0)*100)},evidence:['customer_advance','ledger']});
      const result=await applyAdvancePostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,kind:'customer',
        party:req.body?.party,advanceReference:req.body?.advanceReference,invoiceReference:req.body?.invoiceReference,date:req.body?.date,amount:req.body?.amount});
      res.status(201).json(result);
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'Customer advance application conflicts with an existing ledger record.'});
      res.status(error.status||400).json({error:error.message||'Customer advance could not be applied.'});
    }
  });


  router.get('/bank-statement-imports',requirePrivateDocumentStorage,async(req,res)=>{
    try {
      const imports=(await db.query(`SELECT i.*,d.client_name,d.file_name,
        (SELECT COUNT(*) FROM bank_statement_import_lines l WHERE l.import_id=i.id) AS line_count,
        (SELECT COUNT(*) FROM bank_statement_import_lines l WHERE l.import_id=i.id AND l.status='matched') AS matched_count
        FROM bank_statement_imports i JOIN company_documents d ON d.id=i.document_id
        WHERE i.company_id=$1 ORDER BY i.created_at DESC LIMIT 50`,[req.user.company_id])).rows;
      res.json({imports:imports.map(row=>({...row,line_count:Number(row.line_count||0),matched_count:Number(row.matched_count||0),opening_balance:row.opening_balance==null?null:Number(row.opening_balance),closing_balance:row.closing_balance==null?null:Number(row.closing_balance)}))});
    } catch { res.status(500).json({error:'Bank statement imports could not be loaded.'}); }
  });
  router.get('/bank-statement-imports/:id',requirePrivateDocumentStorage,async(req,res)=>{
    const item=(await db.query('SELECT * FROM bank_statement_imports WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
    if(!item)return res.status(404).json({error:'Bank statement import not found.'});
    const lines=(await db.query('SELECT * FROM bank_statement_import_lines WHERE import_id=$1 AND company_id=$2 ORDER BY line_date,id',[item.id,req.user.company_id])).rows;
    res.json({import:{...item,opening_balance:item.opening_balance==null?null:Number(item.opening_balance),closing_balance:item.closing_balance==null?null:Number(item.closing_balance)},lines:lines.map(line=>({...line,amount_minor:Number(line.amount_minor||0),balance_minor:line.balance_minor==null?null:Number(line.balance_minor)}))});
  });
  router.post('/bank-statement-lines/:id/match',requirePrivateDocumentStorage,async(req,res)=>{
    try {
      const line=(await db.query('SELECT * FROM bank_statement_import_lines WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!line)return res.status(404).json({error:'Statement line not found.'});
      if(line.status==='matched')return res.status(409).json({error:'This statement line is already matched.'});
      const accountCode=String(req.body?.accountCode||'1010');
      if(!['1000','1010','1020'].includes(accountCode))return res.status(400).json({error:'Choose a valid cash or bank account.'});
      const journalId=String(req.body?.journalEntryId||'');
      const journal=(await db.query(`SELECT e.id,e.entry_date,e.currency,COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor
        FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
        WHERE e.id=$1 AND e.company_id=$2 AND e.source_type<>\'opening_balance\' AND l.account_code=$3 GROUP BY e.id`,[journalId,req.user.company_id,accountCode])).rows[0];
      if(!journal)return res.status(404).json({error:'Selected ledger entry does not affect the chosen bank account.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      const lineDate=line.line_date instanceof Date?line.line_date.toISOString().slice(0,10):line.line_date;
      const journalDate=journal.entry_date instanceof Date?journal.entry_date.toISOString().slice(0,10):journal.entry_date;
      const signed=line.direction==='credit'?Number(line.amount_minor):-Number(line.amount_minor);
      if(journal.currency!==company.base_currency||Number(journal.net_minor)!==signed||journalDate!==lineDate)return res.status(409).json({error:'Date, signed amount or currency does not exactly match. Check the source and ledger; do not force a match.'});
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const latest=(await client.query('SELECT * FROM bank_statement_import_lines WHERE id=$1 AND company_id=$2 FOR UPDATE',[line.id,req.user.company_id])).rows[0];
        if(!latest||latest.status!=='pending_review') { const error=new Error('Statement line changed during review. Refresh and retry.');error.status=409;throw error; }
        const importRow=(await client.query('SELECT status FROM bank_statement_imports WHERE id=$1 AND company_id=$2 FOR UPDATE',[latest.import_id,req.user.company_id])).rows[0];
        if(!importRow||importRow.status==='reconciled') { const error=new Error('This statement has already been reconciled.');error.status=409;throw error; }
        const already=await client.query('SELECT 1 FROM bank_reconciliation_lines WHERE company_id=$1 AND journal_entry_id=$2',[req.user.company_id,journalId]);
        if(already.rowCount) { const error=new Error('This ledger entry has already been reconciled.');error.status=409;throw error; }
        const duplicateMatch=await client.query("SELECT 1 FROM bank_statement_import_lines WHERE company_id=$1 AND matched_journal_id=$2 AND status='matched' AND id<>$3",[req.user.company_id,journalId,line.id]);
        if(duplicateMatch.rowCount) { const error=new Error('This ledger entry is already matched to another statement line.');error.status=409;throw error; }
        const updated=await client.query("UPDATE bank_statement_import_lines SET status='matched',matched_journal_id=$1 WHERE id=$2 AND company_id=$3 AND status='pending_review'",[journalId,line.id,req.user.company_id]);
        if(!updated.rowCount) { const error=new Error('Statement line changed during review. Refresh and retry.');error.status=409;throw error; }
      });
      res.json({matched:true,lineId:line.id,journalEntryId:journalId});
    } catch(error) { res.status(error.status||400).json({error:error.message||'Statement line could not be matched.'}); }
  });
  router.post('/bank-statement-lines/:id/post',requireAdmin,requirePrivateDocumentStorage,userLimiter,async(req,res)=>{
    try {
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.bank_statement_line.post',payload:{status:'posted'},evidence:['bank_statement','ledger']});
      const result=await postBankStatementLinePostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,
        lineId:String(req.params.id||''),counterAccountCode:req.body?.counterAccountCode,cashAccountCode:req.body?.cashAccountCode,memo:req.body?.memo||''});
      res.status(201).json(result);
    } catch(error) { res.status(error.status||pgError(error)).json({error:error.message||'The bank statement transaction could not be posted.'}); }
  });

  router.post('/bank-statement-imports/:id/reconcile',requirePrivateDocumentStorage,async(req,res)=>{
    try {
      const companyId=req.user.company_id,item=(await db.query('SELECT * FROM bank_statement_imports WHERE id=$1 AND company_id=$2',[req.params.id,companyId])).rows[0];
      if(!item)return res.status(404).json({error:'Bank statement import not found.'});
      if(item.status==='reconciled')return res.status(409).json({error:'This statement has already been reconciled.'});
      const statementStart=String(req.body?.statementStart||item.statement_start||''),statementEnd=String(req.body?.statementEnd||item.statement_end||'');
      const closingBalanceInput=req.body?.closingBalance??item.closing_balance;
      const closingBalance=Number(closingBalanceInput);
      const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
      if(!validDate(statementStart)||!validDate(statementEnd)||statementStart>statementEnd||closingBalanceInput===null||closingBalanceInput===undefined||closingBalanceInput===''||!Number.isFinite(closingBalance))return res.status(400).json({error:'Enter and verify valid statement dates and a finite closing balance (zero and overdraft balances are supported).'});
      const accountCode=String(req.body?.accountCode||'1010');
      if(!['1000','1010','1020'].includes(accountCode))return res.status(400).json({error:'Choose a valid bank account.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[companyId])).rows[0];
      if(item.currency!==company.base_currency)return res.status(409).json({error:'Statement currency differs from accounting currency. No ledger values were changed.'});
      const lines=(await db.query('SELECT * FROM bank_statement_import_lines WHERE import_id=$1 AND company_id=$2 ORDER BY line_date',[item.id,companyId])).rows;
      if(!lines.length||lines.some(line=>line.status!=='matched'||!line.matched_journal_id))return res.status(409).json({error:'Every statement line must be matched to a posted ledger entry. Missing transactions are not posted automatically.'});
      const matched=lines.map(line=>({journalId:line.matched_journal_id,amountMinor:line.direction==='credit'?Number(line.amount_minor):-Number(line.amount_minor)}));
      if(new Set(matched.map(line=>line.journalId)).size!==matched.length)return res.status(409).json({error:'A ledger entry cannot be matched more than once.'});
      const book=(await db.query('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date<=$3',[companyId,accountCode,statementEnd])).rows[0];
      const period=(await db.query('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date BETWEEN $3 AND $4 AND e.source_type<>\'opening_balance\'',[companyId,accountCode,statementStart,statementEnd])).rows[0];
      const outstanding=Number(period?.net_minor||0)-matched.reduce((sum,line)=>sum+line.amountMinor,0);
      const closingMinor=toSignedMinorUnits(closingBalance,company.base_currency),bookClosing=Number(book?.balance_minor||0),difference=closingMinor+outstanding-bookClosing;
      if(difference!==0)return res.status(409).json({error:'Statement does not reconcile. Check missing ledger items, duplicates and closing balance. No cash or ledger values were changed.',bookClosingMinor:bookClosing,differenceMinor:difference});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
        const locked=(await client.query('SELECT status FROM bank_statement_imports WHERE id=$1 AND company_id=$2 FOR UPDATE',[item.id,companyId])).rows[0];
        if(!locked||locked.status==='reconciled')throw new Error('This statement was reconciled by another request. Refresh and retry.');
        const latestBook=(await client.query('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date<=$3',[companyId,accountCode,statementEnd])).rows[0];
        const latestPeriod=(await client.query('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date BETWEEN $3 AND $4 AND e.source_type<>\'opening_balance\'',[companyId,accountCode,statementStart,statementEnd])).rows[0];
        const latestOutstanding=Number(latestPeriod?.net_minor||0)-matched.reduce((sum,line)=>sum+line.amountMinor,0);
        const latestBookClosing=Number(latestBook?.balance_minor||0);
        if(closingMinor+latestOutstanding-latestBookClosing!==0)throw new Error('The ledger changed while reconciliation was being prepared. Refresh and reconcile the current statement balance again.');
        const latest=(await client.query('SELECT id,status,matched_journal_id FROM bank_statement_import_lines WHERE import_id=$1 AND company_id=$2 FOR UPDATE',[item.id,companyId])).rows;
        if(latest.length!==matched.length||latest.some(line=>line.status!=='matched'||!line.matched_journal_id))throw new Error('Statement lines changed during review. Refresh and retry.');
        for(const match of matched)if((await client.query('SELECT 1 FROM bank_reconciliation_lines WHERE company_id=$1 AND journal_entry_id=$2',[companyId,match.journalId])).rowCount)throw new Error('A ledger entry has already been reconciled.');
        await client.query(`INSERT INTO bank_reconciliations(id,company_id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status,reconciled_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,0,'reconciled',now())`,[id,companyId,accountCode,statementStart,statementEnd,closingMinor,latestBookClosing]);
        for(const match of matched)await client.query('INSERT INTO bank_reconciliation_lines(reconciliation_id,company_id,journal_entry_id,statement_amount_minor) VALUES($1,$2,$3,$4)',[id,companyId,match.journalId,match.amountMinor]);
        await client.query("UPDATE bank_statement_imports SET statement_start=$1,statement_end=$2,closing_balance=$3,status='reconciled',updated_at=now() WHERE id=$4 AND company_id=$5",[statementStart,statementEnd,closingBalance,item.id,companyId]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[companyId,req.user.id,'bank_statement_reconciled',id,JSON.stringify({importId:item.id,documentId:item.document_id,accountCode,matchedCount:matched.length})]);
      });
      res.status(201).json({reconciled:true,reconciliationId:id,matchedCount:matched.length,differenceMinor:0});
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'A ledger entry has already been reconciled or this statement conflicts with an existing record.'});
      res.status(400).json({error:error.message||'Statement reconciliation failed.'});
    }
  });


  router.get('/ledger/audit-events',async(req,res)=>{
    try {
      const events=(await db.query(`SELECT e.id,e.actor_user_id,u.email AS actor_email,e.event_type,e.entity_id,e.details_json,e.created_at
        FROM ledger_audit_events e LEFT JOIN app_users u ON u.id=e.actor_user_id
        WHERE e.company_id=$1 ORDER BY e.id DESC LIMIT 200`,[req.user.company_id])).rows;
      res.json({events:events.map(event=>({...event,details:event.details_json||{}}))});
    } catch { res.status(500).json({error:'Ledger audit history could not be loaded.'}); }
  });
  router.get('/ledger/reconciliations',async(req,res)=>{
    try {
      const rows=(await db.query(`SELECT id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status,created_at,reconciled_at
        FROM bank_reconciliations WHERE company_id=$1 ORDER BY statement_end DESC,created_at DESC LIMIT 100`,[req.user.company_id])).rows;
      res.json({reconciliations:rows.map(row=>({...row,statement_closing_minor:Number(row.statement_closing_minor),book_closing_minor:Number(row.book_closing_minor),difference_minor:Number(row.difference_minor)}))});
    } catch { res.status(500).json({error:'Bank reconciliation history could not be loaded.'}); }
  });
  router.get('/ledger/accounts',async(req,res)=>{
    try {
      const result=await db.query('SELECT code,name,account_type FROM ledger_accounts WHERE company_id=$1 AND is_active=TRUE ORDER BY code',[req.user.company_id]);
      res.json({accounts:result.rows});
    } catch { res.status(500).json({error:'Ledger accounts could not be loaded.'}); }
  });
  router.get('/ledger/journals',async(req,res)=>{
    try {
      const headers=(await db.query(`SELECT e.id,e.entry_date,e.currency,e.source_type,e.source_id,e.description,e.total_debit_minor,e.total_credit_minor,e.created_at,
        s.settlement_type,src.source_id AS settled_source_id,src.description AS settled_description,s.amount_minor AS settled_amount_minor
        FROM journal_entries e LEFT JOIN ledger_settlements s ON s.settlement_journal_entry_id=e.id AND s.company_id=e.company_id
        LEFT JOIN journal_entries src ON src.id=s.source_journal_entry_id AND src.company_id=e.company_id
        WHERE e.company_id=$1 ORDER BY e.entry_date DESC,e.created_at DESC LIMIT 100`,[req.user.company_id])).rows;
      const journals=[];
      for(const header of headers) {
        const lines=(await db.query('SELECT line_number,account_code,debit_minor,credit_minor,memo FROM journal_lines WHERE journal_entry_id=$1 AND company_id=$2 ORDER BY line_number',[header.id,req.user.company_id])).rows;
        journals.push({...header,total_debit_minor:Number(header.total_debit_minor),total_credit_minor:Number(header.total_credit_minor),settled_amount_minor:header.settled_amount_minor==null?null:Number(header.settled_amount_minor),
          lines:lines.map(line=>({...line,debit_minor:Number(line.debit_minor),credit_minor:Number(line.credit_minor)}))});
      }
      res.json({journals});
    } catch { res.status(500).json({error:'Ledger history could not be loaded.'}); }
  });

  router.get('/finance/forecast-settings',async(req,res)=>{
    try {
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      const row=(await db.query('SELECT cash_buffer_minor,collection_speed_days,recurring_flows_json FROM company_finance_preferences WHERE company_id=$1',[req.user.company_id])).rows[0];
      const scale=10**new Intl.NumberFormat('en',{style:'currency',currency:company?.base_currency||'INR'}).resolvedOptions().maximumFractionDigits;
      const flows=Array.isArray(row?.recurring_flows_json)?row.recurring_flows_json:[];
      res.json({configured:Boolean(row),cashBuffer:Number(row?.cash_buffer_minor||0)/scale,collectionSpeedDays:Number(row?.collection_speed_days||0),
        recurringFlows:flows.map(flow=>({...flow,amount:Number(flow.amountMinor||0)/scale,amountMinor:undefined}))});
    } catch { res.status(500).json({error:'Finance forecast settings could not be loaded.'}); }
  });
  router.put('/finance/forecast-settings',async(req,res)=>{
    try {
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company)return res.status(404).json({error:'Company settings were not found.'});
      if(req.body?.recurringFlows!==undefined&&!Array.isArray(req.body.recurringFlows))return res.status(400).json({error:'Recurring cash-flow assumptions must be provided as a list.'});
      const cashBuffer=Number(req.body?.cashBuffer??0),collectionSpeedDays=Number(req.body?.collectionSpeedDays??0),flows=Array.isArray(req.body?.recurringFlows)?req.body.recurringFlows:[];
      if(!Number.isFinite(cashBuffer)||cashBuffer<0||cashBuffer>1e12)return res.status(400).json({error:'Cash buffer must be between 0 and 1,000,000,000,000.'});
      if(!Number.isInteger(collectionSpeedDays)||collectionSpeedDays<0||collectionSpeedDays>60)return res.status(400).json({error:'Collection speed must be a whole number from 0 to 60 days.'});
      if(flows.length>100)return res.status(413).json({error:'A maximum of 100 recurring cash-flow assumptions can be saved.'});
      const safeFlows=flows.map(flow=>{
        const label=String(flow?.label||'').trim().slice(0,100),direction=String(flow?.direction||''),amount=Number(flow?.amount),startDate=String(flow?.startDate||''),intervalDays=Number(flow?.intervalDays);
        if(!label||!['inflow','outflow'].includes(direction)||!Number.isFinite(amount)||amount<=0||amount>1e12||!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||Number.isNaN(Date.parse(startDate+'T00:00:00Z'))||new Date(startDate+'T00:00:00Z').toISOString().slice(0,10)!==startDate||![7,14,30,90,365].includes(intervalDays))throw new Error('Each recurring flow needs a label, direction, positive amount, valid start date and supported interval.');
        return {id:String(flow.id||crypto.randomUUID()).slice(0,80),label,direction,amountMinor:toMinorUnits(amount,company.base_currency),startDate,intervalDays};
      });
      const bufferMinor=cashBuffer===0?0:toMinorUnits(cashBuffer,company.base_currency);
      await db.transaction(async client=>{
        await client.query(`INSERT INTO company_finance_preferences(company_id,cash_buffer_minor,collection_speed_days,recurring_flows_json,updated_by)
          VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT(company_id) DO UPDATE SET cash_buffer_minor=excluded.cash_buffer_minor,
          collection_speed_days=excluded.collection_speed_days,recurring_flows_json=excluded.recurring_flows_json,updated_by=excluded.updated_by,updated_at=now()`,
          [req.user.company_id,bufferMinor,collectionSpeedDays,JSON.stringify(safeFlows),req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'forecast_settings_updated',req.user.company_id,JSON.stringify({cashBufferMinor:bufferMinor,collectionSpeedDays,recurringFlowCount:safeFlows.length})]);
      });
      res.json({saved:true});
    } catch(error) { res.status(400).json({error:error.message||'Finance forecast settings could not be saved.'}); }
  });
  router.get('/finance/open-items',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try {
      const companyId=req.user.company_id,company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[companyId])).rows[0];
      const type=String(req.query.type||'all');
      if(!['all','receivable','payable','tax'].includes(type))return res.status(400).json({error:'Choose all, receivable, payable or tax.'});
      const defs=[
        {kind:'receivable',source:'customer_invoice',account:'1100',settlement:'customer_receipt',table:'ledger_customer_advance_applications',column:'invoice_journal_entry_id',refund:'customer_refund',side:'debit'},
        {kind:'payable',source:'supplier_bill',account:'2000',settlement:'supplier_payment',table:'ledger_supplier_advance_applications',column:'bill_journal_entry_id',refund:'supplier_refund',side:'credit'},
        {kind:'tax',source:'tax_liability',account:'2100',settlement:'tax_payment',table:null,column:null,refund:null,side:'credit'}
      ].filter(def=>type==='all'||def.kind===type);
      const items=[];
      for(const def of defs) {
        const rows=(await db.query(`SELECT r.journal_entry_id,r.party_key,r.external_reference,r.due_date,r.expected_date,e.entry_date,e.description,
          COALESCE(SUM(l.${def.side}_minor),0) AS gross_minor FROM ledger_references r
          JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
          JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code=$3
          WHERE r.company_id=$1 AND r.source_type=$2 GROUP BY r.journal_entry_id,r.party_key,r.external_reference,r.due_date,r.expected_date,e.entry_date,e.description
          ORDER BY e.entry_date DESC,e.created_at DESC`,[companyId,def.source,def.account])).rows;
        for(const row of rows) {
          const settled=(await db.query('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_settlements WHERE company_id=$1 AND source_journal_entry_id=$2 AND settlement_type=$3',[companyId,row.journal_entry_id,def.settlement])).rows[0]?.amount||0;
          const advanced=def.table?(await db.query('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM '+def.table+' WHERE company_id=$1 AND '+def.column+'=$2',[companyId,row.journal_entry_id])).rows[0]?.amount||0:0;
          const refunded=def.refund?(await db.query('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_movements WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,def.refund,row.party_key,row.external_reference])).rows[0]?.amount||0:0;
          const notes=(await db.query(`SELECT COALESCE(SUM(CASE WHEN (direction='customer' AND note_type='credit') OR (direction='supplier' AND note_type='debit') THEN amount_minor ELSE -amount_minor END),0) AS adjustment_minor FROM finance_credit_debit_notes WHERE company_id=$1 AND original_journal_id=$2 AND status IN ('posted','refunded')`,[companyId,row.journal_entry_id])).rows[0]?.adjustment_minor||0;
          const gross=Number(row.gross_minor),noteAdjustment=Number(notes),paid=Number(settled)+Number(advanced)+Number(refunded)+noteAdjustment,balance=Math.max(0,gross-Number(settled)-Number(advanced)-Number(refunded)-noteAdjustment);
          if(balance>0)items.push({type:def.kind,journalId:row.journal_entry_id,party:row.party_key,reference:row.external_reference,date:row.entry_date,
            dueDate:row.due_date||row.entry_date,expectedDate:row.expected_date||row.due_date||row.entry_date,description:row.description,
            grossMinor:gross,settledMinor:Number(settled),advanceAppliedMinor:Number(advanced),refundedMinor:Number(refunded),noteAdjustmentMinor:noteAdjustment,balanceMinor:balance,status:paid>0?'part-paid':'open'});
        }
      }
      res.json({currency:company?.base_currency||'INR',items:items.sort((a,b)=>String(b.date).localeCompare(String(a.date)))});
    } catch { res.status(500).json({error:'Outstanding invoices and supplier bills could not be loaded.'}); }
  });

  router.get('/ledger/fixed-assets',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try {
      const rows=(await db.query(`SELECT a.*,e.description AS acquisition_description FROM fixed_assets a
        JOIN journal_entries e ON e.id=a.acquisition_journal_id AND e.company_id=a.company_id
        WHERE a.company_id=$1 ORDER BY a.created_at DESC`,[req.user.company_id])).rows;
      res.json({assets:rows.map(row=>({...row,cost_minor:Number(row.cost_minor||0),residual_minor:Number(row.residual_minor||0),accumulated_depreciation_minor:Number(row.accumulated_depreciation_minor||0)}))});
    } catch { res.status(500).json({error:'Fixed asset register could not be loaded.'}); }
  });
  router.post('/ledger/fixed-assets',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    const companyId=req.user.company_id;
    try {
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[companyId])).rows[0];
      if(!company)return res.status(404).json({error:'Company ledger was not found.'});
      const asset=normalizeFixedAsset(req.body?.asset,company.base_currency);
      const journalId=String(req.body?.acquisitionJournalId||'').trim();
      const journal=(await db.query("SELECT id,entry_date,source_type FROM journal_entries WHERE id=$1 AND company_id=$2",[journalId,companyId])).rows[0];
      if(!journal||journal.source_type!=='fixed_asset_purchase')return res.status(409).json({error:'Register the asset against a posted fixed-asset acquisition journal.'});
      const debit=(await db.query("SELECT COALESCE(SUM(debit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=$1 AND company_id=$2 AND account_code='1500'",[journalId,companyId])).rows[0];
      const scale=10**new Intl.NumberFormat('en',{style:'currency',currency:company.base_currency}).resolvedOptions().maximumFractionDigits;
      const costMinor=Math.round((asset.cost+Number.EPSILON)*scale),residualMinor=Math.round((asset.residualValue+Number.EPSILON)*scale);
      if(Number(debit?.amount||0)!==costMinor)return res.status(409).json({error:'Asset cost must exactly match the fixed-asset acquisition journal debit.'});
      const journalDate=journal.entry_date instanceof Date?journal.entry_date.toISOString().slice(0,10):String(journal.entry_date).slice(0,10);
      if(asset.acquisitionDate!==journalDate)return res.status(400).json({error:'Acquisition date must match the posted acquisition journal date.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
        await client.query(`INSERT INTO fixed_assets(id,company_id,name,reference,cost_minor,residual_minor,useful_life_months,method,acquisition_date,in_service_date,acquisition_journal_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [id,companyId,asset.name,asset.reference,costMinor,residualMinor,asset.usefulLifeMonths,asset.method,asset.acquisitionDate,asset.inServiceDate,journalId]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [companyId,req.user.id,'fixed_asset_registered',id,JSON.stringify({reference:asset.reference,name:asset.name,costMinor,residualMinor,usefulLifeMonths:asset.usefulLifeMonths,acquisitionJournalId:journalId})]);
        await publishBusinessEvent(client,{companyId,actorUserId:req.user.id,sourceType:'fixed_asset_registered',sourceId:id,journalId,date:asset.acquisitionDate,currency:company.base_currency,amountMinor:costMinor,party:asset.name,reference:asset.reference,transaction:{type:'fixed_asset_registered'}});
      });
      res.status(201).json({registered:true,assetId:id});
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'Asset reference is already registered or conflicts with the ledger.'});
      res.status(400).json({error:error?.message||'Fixed asset could not be registered.'});
    }
  });
  router.post('/ledger/fixed-assets/:id/depreciate',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    const companyId=req.user.company_id;
    try {
      const row=(await db.query('SELECT * FROM fixed_assets WHERE id=$1 AND company_id=$2',[String(req.params.id||''),companyId])).rows[0];
      if(!row)return res.status(404).json({error:'Fixed asset was not found.'});
      if(row.status!=='active')return res.status(409).json({error:'Disposed assets cannot be depreciated.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[companyId])).rows[0];
      const scale=10**new Intl.NumberFormat('en',{style:'currency',currency:company.base_currency}).resolvedOptions().maximumFractionDigits;
      const amount=n=>Number(n||0)/scale,throughDate=String(req.body?.throughDate||'');
      const lastDate=row.last_depreciation_date instanceof Date?row.last_depreciation_date.toISOString().slice(0,10):row.last_depreciation_date;
      if(lastDate&&throughDate<=lastDate)return res.status(409).json({error:'Depreciation date must be later than the last posted depreciation date.'});
      const asset={name:row.name,reference:row.reference,cost:amount(row.cost_minor),residualValue:amount(row.residual_minor),usefulLifeMonths:Number(row.useful_life_months),method:row.method,
        acquisitionDate:row.acquisition_date instanceof Date?row.acquisition_date.toISOString().slice(0,10):row.acquisition_date,
        inServiceDate:row.in_service_date instanceof Date?row.in_service_date.toISOString().slice(0,10):row.in_service_date,currency:company.base_currency};
      let postedCalc=calculateStraightLineDepreciation(asset,{throughDate,accumulatedDepreciation:amount(row.accumulated_depreciation_minor)});
      if(postedCalc.depreciationMinor<=0)return res.status(409).json({error:'No additional depreciation is due for this date; the asset may have reached its residual value or useful life.'});
      const journalId=crypto.randomUUID(),sourceId=row.id+':'+throughDate,description='Depreciation · '+row.name+' · '+row.reference;
      await db.transaction(async client=>{
        const locked=(await client.query('SELECT * FROM fixed_assets WHERE id=$1 AND company_id=$2 FOR UPDATE',[row.id,companyId])).rows[0];
        if(!locked||locked.status!=='active')throw new Error('The asset status changed before depreciation was posted.');
        const closedPeriod=await client.query("SELECT id FROM accounting_periods WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE",[companyId,throughDate]);
        if(closedPeriod.rowCount)throw Object.assign(new Error('Depreciation posting is blocked because its accounting period is closing or closed.'),{status:409});
        const currentAccumulated=amount(locked.accumulated_depreciation_minor);
        const openingAccumulatedMinor=Number(locked.accumulated_depreciation_minor||0);
        const recalculated=calculateStraightLineDepreciation(asset,{throughDate,accumulatedDepreciation:currentAccumulated});
        if(recalculated.depreciationMinor<=0)throw new Error('No additional depreciation is due for this date.');
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,$4,'fixed_asset_depreciation',$5,$6,$7,$7)`,
          [journalId,companyId,throughDate,company.base_currency,sourceId,description,recalculated.depreciationMinor]);
        await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,1,$3,$4,0,$5)',
          [journalId,companyId,'5300',recalculated.depreciationMinor,'Depreciation expense']);
        await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,2,$3,0,$4,$5)',
          [journalId,companyId,'1590',recalculated.depreciationMinor,'Accumulated depreciation']);
        postedCalc=recalculated;
        await client.query(`INSERT INTO fixed_asset_depreciation_runs(id,company_id,asset_id,period_start,period_end,depreciation_minor,opening_accumulated_minor,closing_accumulated_minor,journal_entry_id,status)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'posted')`,
          [crypto.randomUUID(),companyId,row.id,lastDate||asset.inServiceDate,throughDate,recalculated.depreciationMinor,openingAccumulatedMinor,recalculated.accumulatedAfterMinor,journalId]);
        await client.query('UPDATE fixed_assets SET accumulated_depreciation_minor=$1,last_depreciation_date=$2 WHERE id=$3 AND company_id=$4',
          [recalculated.accumulatedAfterMinor,throughDate,row.id,companyId]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [companyId,req.user.id,'fixed_asset_depreciation_posted',journalId,JSON.stringify({assetId:row.id,throughDate,depreciationMinor:recalculated.depreciationMinor,accumulatedAfterMinor:recalculated.accumulatedAfterMinor})]);
        await publishBusinessEvent(client,{companyId,actorUserId:req.user.id,sourceType:'fixed_asset_depreciation',sourceId:sourceId,journalId,date:throughDate,currency:company.base_currency,amountMinor:recalculated.depreciationMinor,party:row.name,reference:row.reference,transaction:{type:'fixed_asset_depreciation'}});
      });
      res.status(201).json({posted:true,journalId,depreciationMinor:postedCalc.depreciationMinor,accumulatedDepreciationMinor:postedCalc.accumulatedAfterMinor,remainingDepreciableMinor:postedCalc.remainingDepreciableMinor});
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'Depreciation journal already exists or conflicts with the ledger.'});
      res.status(400).json({error:error?.message||'Depreciation could not be posted.'});
    }
  });

  router.get('/ledger/trial-balance',async(req,res)=>{
    try {
      const rows=(await db.query(`SELECT a.code,a.name,a.account_type,a.normal_balance,
        COALESCE(SUM(l.debit_minor),0) AS debit_minor,COALESCE(SUM(l.credit_minor),0) AS credit_minor
        FROM ledger_accounts a LEFT JOIN journal_lines l ON l.company_id=a.company_id AND l.account_code=a.code
        WHERE a.company_id=$1 AND a.is_active=1
        GROUP BY a.code,a.name,a.account_type,a.normal_balance ORDER BY a.code`,[req.user.company_id])).rows;
      const accounts=rows.map(row=>({...row,debit_minor:Number(row.debit_minor||0),credit_minor:Number(row.credit_minor||0),
        net_minor:Number(row.debit_minor||0)-Number(row.credit_minor||0)}));
      const totalDebits=accounts.reduce((sum,row)=>sum+row.debit_minor,0),totalCredits=accounts.reduce((sum,row)=>sum+row.credit_minor,0);
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      res.json({currency:company?.base_currency||'INR',balanced:totalDebits===totalCredits,totalDebits,totalCredits,accounts});
    } catch { res.status(500).json({error:'Trial balance could not be loaded.'}); }
  });

  router.get('/budgets',async(req,res)=>{
    const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
    res.json({currency:company?.base_currency||'INR',targets:await listBudgetTargets(db,req.user.company_id)});
  });
  router.post('/budgets',async(req,res)=>{
    try { await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.budget.create',payload:{amountMinor:Number(req.body?.amountMinor||0),status:'proposed'},evidence:['finance_budget']}); const target=await saveBudgetTarget(db,req.body||{},req.user.company_id);res.status(201).json({target}); }
    catch(error) { res.status(400).json({error:error.message||'Budget target could not be saved.'}); }
  });
  router.get('/autonomy/insights',async(req,res)=>{
    res.json({insights:await listAutonomyInsights(db,req.user.company_id)});
  });

  router.get('/fx/rate',async(req,res)=>{
    try {
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company)return res.status(404).json({error:'Company accounting currency was not found.'});
      const quote=validateCurrencyCode(req.query.to||company.base_currency);
      const rate=await fetchFxRate(db,company.base_currency,quote,{date:req.query.date?String(req.query.date):null});
      res.json({...rate,accountingBaseCurrency:company.base_currency});
    } catch(error) {
      res.status(503).json({rateAvailable:false,error:'A reliable exchange rate is unavailable. Amounts must remain in the accounting base currency.',detail:String(error?.message||error).slice(0,180)});
    }
  });

  router.get('/settings/company',async(req,res)=>{
    const row=(await db.query('SELECT id,name,base_currency,display_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
    if(!row)return res.status(404).json({error:'Company settings were not found.'});
    res.json({id:row.id,name:row.name,baseCurrency:row.base_currency,displayCurrency:row.display_currency||row.base_currency});
  });
  router.put('/settings/company',requireAdmin,async(req,res)=>{
    const name=String(req.body?.name||'').trim();
    if(!name||name.length>140)return res.status(400).json({error:'Enter a company name between 1 and 140 characters.'});
    const result=await db.query('UPDATE companies SET name=$1 WHERE id=$2',[name,req.user.company_id]);
    if(!result.rowCount)return res.status(404).json({error:'Company settings were not found.'});
    res.json({saved:true,name});
  });
  router.get('/settings/currency',async(req,res)=>{
    const row=(await db.query('SELECT base_currency,display_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
    if(!row)return res.status(404).json({error:'Company settings were not found.'});
    res.json({baseCurrency:row.base_currency,displayCurrency:row.display_currency||row.base_currency});
  });
  router.put('/settings/currency',async(req,res)=>{
    try {
      const displayCurrency=validateCurrencyCode(req.body?.displayCurrency);
      const updated=await db.query('UPDATE companies SET display_currency=$1 WHERE id=$2',[displayCurrency,req.user.company_id]);
      if(!updated.rowCount)return res.status(404).json({error:'Company settings were not found.'});
      const row=(await db.query('SELECT base_currency,display_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      res.json({baseCurrency:row.base_currency,displayCurrency:row.display_currency});
    } catch(error) { res.status(400).json({error:error.message||'Display currency could not be saved.'}); }
  });

  function requirePrivateDocumentStorage(_req,res,next) {
    if(!accessGateEnabled)return res.status(503).json({error:'Server-side client documents are disabled until AUREX_ACCESS_USERNAME and AUREX_ACCESS_PASSWORD are configured.'});
    if(!documentStorage)return res.status(503).json({error:'Neon Object Storage is not configured.'});
    next();
  }
  const documentUploadLimiter=documentLimiter;
  const supportedDocumentTypes=new Set(['application/pdf','image/jpeg','image/png','image/webp',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/csv']);
  router.get('/company-documents',requirePrivateDocumentStorage,async(req,res)=>{
    const clientName=String(req.query.clientName||'').trim().slice(0,120);
    if(!clientName)return res.status(400).json({error:'A client name is required.'});
    const rows=(await db.query(`SELECT id,client_name,category,file_name,mime_type,size_bytes,extraction_status,review_status,reviewed_by,reviewed_at,review_note,posted_journal_id,
      extraction_json,extraction_error,created_at,updated_at FROM company_documents
      WHERE company_id=$1 AND client_name=$2 ORDER BY created_at DESC`,[req.user.company_id,clientName])).rows;
    res.json({documents:rows.map(row=>({...row,size_bytes:Number(row.size_bytes||0),extracted:row.extraction_json||null,extraction_json:undefined}))});
  });
  router.post('/company-documents',documentUploadLimiter,requirePrivateDocumentStorage,async(req,res)=>{
    let uploadedKey=null,uploadedDocumentId=null,uploadHash=null,uploadIdempotencyKey=null,uploadRequestHash=null;
    try {
      const clientName=String(req.body?.clientName||'').trim().slice(0,120);
      const category=String(req.body?.category||'other').trim().slice(0,60);
      const fileName=String(req.body?.fileName||'').trim().slice(0,180);
      const mimeType=String(req.body?.mimeType||'application/octet-stream').toLowerCase().slice(0,120);
      const encoded=req.body?.dataBase64;
      if(!clientName||!fileName)return res.status(400).json({error:'Client and file names are required.'});
      if(typeof encoded!=='string'||!encoded||encoded.length>21*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(400).json({error:'Invalid file data or file larger than 15 MB.'});
      const bytes=Buffer.from(encoded,'base64');
      if(!bytes.length||bytes.length>15*1024*1024)return res.status(413).json({error:'File must be 15 MB or smaller.'});
      const signatures={
        'application/pdf':bytes.subarray(0,5).toString('ascii')==='%PDF-',
        'image/jpeg':bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,
        'image/png':bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
        'image/webp':bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'
      };
      if(supportedDocumentTypes.has(mimeType)&&signatures[mimeType]===false)return res.status(415).json({error:'The file content does not match its declared format.'});
      if(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(mimeType)&&bytes.subarray(0,2).toString()!=='PK')return res.status(415).json({error:'The Office file signature is invalid.'});
      if(mimeType==='text/csv'&&bytes.includes(0))return res.status(415).json({error:'CSV file contains binary data.'});
      const hash=crypto.createHash('sha256').update(bytes).digest('hex');
      uploadHash=hash;uploadIdempotencyKey=String(req.get('Idempotency-Key')||hash).trim().slice(0,160);
      uploadRequestHash=hashIdempotencyPayload({clientName,category,fileName,mimeType,sha256:hash,sizeBytes:bytes.length});
      const reservation=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const inserted=await client.query(`INSERT INTO finance_idempotency_keys(company_id,operation,idempotency_key,request_hash,status)
          VALUES($1,'document.upload',$2,$3,'processing') ON CONFLICT(company_id,operation,idempotency_key) DO NOTHING RETURNING idempotency_key`,
          [req.user.company_id,uploadIdempotencyKey,uploadRequestHash]);
        const existingKey=(await client.query(`SELECT request_hash,status,response_json FROM finance_idempotency_keys
          WHERE company_id=$1 AND operation='document.upload' AND idempotency_key=$2 FOR UPDATE`,[req.user.company_id,uploadIdempotencyKey])).rows[0];
        if(!existingKey||existingKey.request_hash!==uploadRequestHash)return {conflict:'This Idempotency-Key was already used for a different document upload.'};
        if(!inserted.rowCount){
          if(existingKey.status==='completed'&&existingKey.response_json){const cached=typeof existingKey.response_json==='string'?JSON.parse(existingKey.response_json):existingKey.response_json;return {replay:cached};}
          if(existingKey.status==='failed')await client.query(`UPDATE finance_idempotency_keys SET status='processing',response_json=NULL,completed_at=NULL WHERE company_id=$1 AND operation='document.upload' AND idempotency_key=$2`,[req.user.company_id,uploadIdempotencyKey]);
          else return {conflict:'A document upload with this Idempotency-Key is already processing.'};
        }
        return {reserved:true};
      });
      if(reservation.conflict)return res.status(409).json({error:reservation.conflict});
      if(reservation.replay)return res.status(200).json({...reservation.replay,idempotentReplay:true});
      const existing=(await db.query('SELECT id,extraction_status FROM company_documents WHERE company_id=$1 AND client_name=$2 AND sha256=$3',[req.user.company_id,clientName,hash])).rows[0];
      if(existing){
        const response={duplicate:true,documentId:existing.id,extractionStatus:existing.extraction_status};
        await db.query(`UPDATE finance_idempotency_keys SET status='completed',response_json=$1::jsonb,resource_id=$2,completed_at=now()
          WHERE company_id=$3 AND operation='document.upload' AND idempotency_key=$4`,[JSON.stringify(response),existing.id,req.user.company_id,uploadIdempotencyKey]);
        return res.status(200).json(response);
      }
      const id=crypto.randomUUID(),status=supportedDocumentTypes.has(mimeType)?'queued':'unsupported';uploadedDocumentId=id;
      const stored=await documentStorage.upload({companyId:req.user.company_id,documentId:id,fileName,mimeType,bytes});
      uploadedKey=stored.key;
      await db.transaction(async client=>{
        await client.query(`INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,
          storage_provider,storage_bucket,storage_key,extraction_status)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [id,req.user.company_id,clientName,category,fileName,mimeType,bytes.length,hash,stored.provider,stored.bucket,stored.key,status]);
        await client.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,verification_json,started_at,finished_at)
          VALUES($1,$2,'upload',$3,$4,'succeeded',1,$5::jsonb,now(),now())`,
          [crypto.randomUUID(),req.user.company_id,id,uploadIdempotencyKey,JSON.stringify({verified:true,sha256:hash,sizeBytes:bytes.length,storageProvider:stored.provider})]);
        await client.query(`UPDATE finance_idempotency_keys SET status='completed',response_json=$1::jsonb,resource_id=$2,completed_at=now()
          WHERE company_id=$3 AND operation='document.upload' AND idempotency_key=$4 AND request_hash=$5`,
          [JSON.stringify({documentId:id,extractionStatus:status,stored:true}),id,req.user.company_id,uploadIdempotencyKey,uploadRequestHash]);
      });
      res.status(201).json({documentId:id,extractionStatus:status,stored:true});
    } catch(error) {
      if(uploadIdempotencyKey&&uploadRequestHash)try{await db.query(`UPDATE finance_idempotency_keys SET status='failed',completed_at=now() WHERE company_id=$1 AND operation='document.upload' AND idempotency_key=$2 AND request_hash=$3 AND status='processing'`,[req.user.company_id,uploadIdempotencyKey,uploadRequestHash]);}catch(idempotencyError){console.error('[Finance upload idempotency recovery]',idempotencyError?.message||idempotencyError)}
      let rolledBack=Boolean(uploadedKey);
      if(uploadedKey)try{await documentStorage.remove(uploadedKey)}catch(cleanupError){rolledBack=false;console.error('AUREX document object cleanup failed:',cleanupError?.message||cleanupError)}
      try{await db.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,error_code,error_summary,verification_json,started_at,finished_at)
        VALUES($1,$2,'upload',$3,$4,$5,1,$6,$7,$8::jsonb,now(),now())`,
        [crypto.randomUUID(),req.user.company_id,uploadedDocumentId,uploadIdempotencyKey,rolledBack?'rolled_back':'failed',String(error?.code||'UPLOAD_FAILED').slice(0,80),String(error?.message||'Document upload failed.').slice(0,500),JSON.stringify({objectCleanupSucceeded:rolledBack,sha256:uploadHash})]);}
      catch(recoveryError){console.error('[Finance upload recovery record]',recoveryError?.message||recoveryError)}
      if(error?.code==='23505')return res.status(409).json({error:'This document was uploaded by another request. Refresh the document list.'});
      console.error('AUREX company document upload failed:',error?.message||error);
      res.status(500).json({error:'The document could not be stored.'});
    }
  });
  router.get('/company-documents/:id/download',requirePrivateDocumentStorage,async(req,res)=>{
    try {
      const row=(await db.query('SELECT file_name,mime_type,storage_key FROM company_documents WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return res.status(404).json({error:'Document not found.'});
      await enforceCompanyPolicy(db,req,{department:'workforce',action:'workforce.employee_document.download',payload:{accessClass:row.access_class,status:'read'},evidence:['hr_employee_documents']});
      const bytes=await documentStorage.download(row.storage_key);
      res.setHeader('Content-Type',row.mime_type||'application/octet-stream');
      res.setHeader('Content-Disposition','attachment; filename="'+String(row.file_name).replace(/["\\\r\n]/g,'_')+'"');
      res.send(bytes);
    } catch { res.status(500).json({error:'The document could not be downloaded.'}); }
  });
  router.delete('/company-documents/:id',requirePrivateDocumentStorage,async(req,res)=>{
    try {
      const result=await db.transaction(async client=>{
        const doc=(await client.query('SELECT storage_key,review_status,posted_journal_id FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!doc)return {status:404,error:'Document not found.'};
        if(doc.review_status!=='rejected'||doc.posted_journal_id)return {status:409,error:'Only rejected documents that have not been posted to the ledger can be deleted.'};
        const deleted=await client.query("DELETE FROM company_documents WHERE id=$1 AND company_id=$2 AND review_status='rejected' AND posted_journal_id IS NULL RETURNING storage_key",[req.params.id,req.user.company_id]);
        if(!deleted.rowCount)return {status:409,error:'The document changed while deletion was being prepared. Refresh and retry.'};
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'document_deleted',req.params.id,JSON.stringify({reviewStatus:'rejected'})]);
        return {storageKey:deleted.rows[0].storage_key};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      try{await documentStorage.remove(result.storageKey)}catch(error){console.error('AUREX document object cleanup failed:',error?.message||error)}
      res.json({deleted:true});
    } catch(error) {
      if(error?.code==='23503')return res.status(409).json({error:'This document is linked to a bank statement import and cannot be deleted.'});
      res.status(500).json({error:'The document could not be deleted.'});
    }
  });
  router.post('/company-documents/:id/retry',requirePrivateDocumentStorage,async(req,res)=>{
    const result=await db.query("UPDATE company_documents SET extraction_status='queued',extraction_error=NULL,updated_at=now() WHERE id=$1 AND company_id=$2 AND extraction_status='failed'",[req.params.id,req.user.company_id]);
    if(!result.rowCount)return res.status(409).json({error:'Only failed document-reading jobs can be retried. Unsupported file formats cannot be retried yet.'});
    res.json({queued:true});
  });
  router.post('/company-documents/:id/mark-reviewed',requirePrivateDocumentStorage,async(req,res)=>{
    const result=await db.query("UPDATE company_documents SET extraction_status='reviewed',updated_at=now() WHERE id=$1 AND company_id=$2 AND extraction_status IN ('ready_for_review','needs_review')",[req.params.id,req.user.company_id]);
    if(!result.rowCount)return res.status(409).json({error:'Only completed document extractions can be marked reviewed.'});
    res.json({reviewed:true});
  });

  router.post('/company-documents/:id/approve',requireAdmin,requirePrivateDocumentStorage,async(req,res)=>{
    const note=String(req.body?.note||'').trim().slice(0,1000);
    try {
      const result=await db.transaction(async client=>{
        const doc=(await client.query('SELECT id,extraction_status,review_status,posted_journal_id FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!doc)return {status:404,error:'Document not found.'};
        if(!['ready_for_review','needs_review','reviewed'].includes(doc.extraction_status))return {status:409,error:'Only successfully extracted documents can be approved.'};
        if(doc.review_status!=='pending'||doc.posted_journal_id)return {status:409,error:'This document has already received a decision or has been posted.'};
        await client.query("UPDATE company_documents SET review_status='approved',reviewed_by=$1,reviewed_at=now(),review_note=$2,updated_at=now() WHERE id=$3 AND company_id=$4",
          [req.user.id,note||null,doc.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'document_approved',doc.id,JSON.stringify({note})]);
        return {approved:true,documentId:doc.id};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    } catch { res.status(500).json({error:'Document approval could not be saved.'}); }
  });
  router.post('/company-documents/:id/reject',requireAdmin,requirePrivateDocumentStorage,async(req,res)=>{
    const note=String(req.body?.note||'').trim().slice(0,1000);
    if(!note)return res.status(400).json({error:'Provide a reason for rejecting this document.'});
    try {
      const result=await db.transaction(async client=>{
        const doc=(await client.query('SELECT id,review_status,posted_journal_id FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!doc)return {status:404,error:'Document not found.'};
        if(doc.review_status!=='pending'||doc.posted_journal_id)return {status:409,error:'This document has already received a decision or has been posted.'};
        await client.query("UPDATE company_documents SET review_status='rejected',reviewed_by=$1,reviewed_at=now(),review_note=$2,updated_at=now() WHERE id=$3 AND company_id=$4",
          [req.user.id,note,doc.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'document_rejected',doc.id,JSON.stringify({note})]);
        return {rejected:true,documentId:doc.id};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    } catch { res.status(500).json({error:'Document rejection could not be saved.'}); }
  });

  router.get('/clients',async(req,res)=>{
    const rows=(await db.query('SELECT id,name,profile_json,created_at,updated_at FROM company_clients WHERE company_id=$1 ORDER BY lower(name)',[req.user.company_id])).rows;
    res.json({clients:rows.map(row=>({...((row.profile_json&&typeof row.profile_json==='object')?row.profile_json:{}),id:row.id,name:row.name,createdAt:row.created_at,updatedAt:row.updated_at}))});
  });
  router.post('/clients/sync',async(req,res)=>{
    try {
      const profiles=Array.isArray(req.body?.profiles)?req.body.profiles:[];
      if(profiles.length>1000)return res.status(413).json({error:'A maximum of 1,000 client profiles can be synchronized at once.'});
      await db.transaction(async client=>{
        for(const raw of profiles) {
          const profile=raw&&typeof raw==='object'?raw:{},name=String(profile.name||'').trim().slice(0,120);
          if(!name)continue;
          const safe={name,type:String(profile.type||'Client / Supplier').slice(0,80),contact:String(profile.contact||'').slice(0,120),
            email:String(profile.email||'').slice(0,180),phone:String(profile.phone||'').slice(0,50),website:String(profile.website||'').slice(0,180),
            industry:String(profile.industry||'').slice(0,120),taxId:String(profile.taxId||'').slice(0,100),address:String(profile.address||'').slice(0,1000),
            notes:String(profile.notes||'').slice(0,10000),tasks:String(profile.tasks||'').slice(0,5000),activity:Array.isArray(profile.activity)?profile.activity.slice(-200):[]};
          const json=JSON.stringify(safe);
          if(json.length>25000)throw new Error('A client profile is too large to save.');
          await client.query(`INSERT INTO company_clients(id,company_id,name,profile_json) VALUES($1,$2,$3,$4::jsonb)
            ON CONFLICT(company_id,name) DO UPDATE SET profile_json=excluded.profile_json,updated_at=now()`,
            [crypto.randomUUID(),req.user.company_id,name,json]);
        }
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'client_profiles_synchronized',req.user.company_id,JSON.stringify({submittedCount:profiles.length})]);
      });
      res.json({saved:profiles.length});
    } catch(error) { res.status(400).json({error:error.message||'Client records could not be saved.'}); }
  });




  router.post('/documents/extract',documentLimiter,async(req,res)=>{
    const startedAt=Date.now();
    try {
      if(!openai)return res.status(503).json({error:'Document reading is not configured on this server. Set OPENAI_API_KEY.'});
      const {fileName,mimeType,dataBase64}=req.body||{};
      if(!supportedDocumentTypes.has(mimeType))return res.status(415).json({error:'Supported files: PDF, JPG, PNG, WEBP, XLSX, DOCX and CSV.'});
      if(typeof dataBase64!=='string'||!dataBase64||dataBase64.length>20*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64))return res.status(400).json({error:'Invalid file data or file larger than 15 MB.'});
      const bytes=Buffer.from(dataBase64,'base64');
      if(!bytes.length||bytes.length>15*1024*1024)return res.status(413).json({error:'File must be 15 MB or smaller.'});
      const extracted=await extractDocument(openai,String(fileName||'document'),mimeType,bytes);
      const model=String(process.env.OPENAI_DOCUMENT_MODEL||'gpt-4.1-nano');
      res.json({extracted,model,durationMs:Date.now()-startedAt});
    } catch(error) {
      const status=Number(error?.status||error?.statusCode||0),code=String(error?.code||''),type=String(error?.type||''),message=String(error?.message||'');
      console.error('AUREX document extraction failed:',{status,code,type,message,durationMs:Date.now()-startedAt});
      if(message.startsWith('The document reader returned')||message.includes('file content does not match')||message.includes('Automatic reading supports'))return res.status(422).json({error:message});
      if(code==='ETIMEDOUT'||code==='ECONNABORTED'||/timed out/i.test(message))return res.status(504).json({error:'Document reading timed out. Try a smaller file or a clearer PDF.'});
      const quota=['insufficient_quota','billing_hard_limit_reached'].includes(code)||['insufficient_quota','billing_hard_limit_reached'].includes(type)||/exceeded your current quota|billing hard limit|insufficient quota|no remaining credits/i.test(message);
      if(status===401||status===403)return res.status(503).json({error:'AUREX cannot access the document-reading API. Check OPENAI_API_KEY and its permissions.'});
      if(status===402||(status===429&&quota))return res.status(503).json({error:'Document reading is unavailable because the OpenAI API account has no available credits or has reached its billing limit. Your document has not been saved and no financial records were changed.'});
      if(status===429)return res.status(503).json({error:'Document reading is temporarily rate-limited. Wait a minute and try again.'});
      if(status===400||status===404)return res.status(422).json({error:'The document-reading model rejected this file or model setting. Check OPENAI_DOCUMENT_MODEL.'});
      if(status>=500)return res.status(502).json({error:'The document-reading service is temporarily unavailable. Please retry shortly.'});
      res.status(500).json({error:'AUREX could not read this file. Check server logs for the extraction error.'});
    }
  });

  router.post('/support/tickets',supportLimiter,async(req,res)=>{
    try {
      const body=req.body||{},category=String(body.category||'').trim().slice(0,100),issue=String(body.issue||'').trim().slice(0,160);
      const subject=String(body.subject||'').trim().slice(0,140),description=String(body.description||'').trim().slice(0,5000);
      const replyEmail=String(body.replyEmail||'').trim().slice(0,180);
      if(!category||!issue||!subject||!description||!validEmail(replyEmail))return res.status(400).json({error:'Complete the category, issue, subject, description and a valid reply email.'});
      let screenshotBuffer=null,screenshotName=null,screenshotMime=null;
      if(body.screenshot) {
        screenshotMime=String(body.screenshot.mimeType||'');
        screenshotName=String(body.screenshot.name||'screenshot').replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,160);
        const encoded=body.screenshot.dataBase64;
        if(!['image/png','image/jpeg','image/webp'].includes(screenshotMime)||typeof encoded!=='string'||encoded.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(400).json({error:'Screenshot must be PNG, JPG or WEBP and no larger than 5 MB.'});
        screenshotBuffer=Buffer.from(encoded,'base64');
        if(!screenshotBuffer.length||screenshotBuffer.length>5*1024*1024)return res.status(413).json({error:'Screenshot must be 5 MB or smaller.'});
        const valid=screenshotMime==='image/png'?screenshotBuffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
          screenshotMime==='image/jpeg'?screenshotBuffer[0]===0xff&&screenshotBuffer[1]===0xd8&&screenshotBuffer[2]===0xff:
          screenshotBuffer.subarray(0,4).toString('ascii')==='RIFF'&&screenshotBuffer.subarray(8,12).toString('ascii')==='WEBP';
        if(!valid)return res.status(415).json({error:'Screenshot content does not match its file type.'});
      }
      const ticketId='AUX-'+crypto.randomBytes(4).toString('hex').toUpperCase();
      await db.query(`INSERT INTO support_tickets(id,category,issue,subject,description,reply_email,screenshot_name,screenshot_mime,screenshot_data,company_id,submitted_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [ticketId,category,issue,subject,description,replyEmail,screenshotName,screenshotMime,screenshotBuffer,req.user.company_id,req.user.id]);
      let emailSent=false;
      if(supportTransport) {
        try {
          await supportTransport.sendMail({from:process.env.SMTP_FROM||process.env.SMTP_USER,to:supportEmail,replyTo:replyEmail,
            subject:'[AUREX Support '+ticketId+'] '+subject,
            text:'Ticket: '+ticketId+'\nCategory: '+category+'\nIssue: '+issue+'\nReply email: '+replyEmail+'\n\n'+description,
            attachments:screenshotBuffer?[{filename:screenshotName,content:screenshotBuffer,contentType:screenshotMime}]:[]});
          emailSent=true;
        } catch(error) { console.error('AUREX support email delivery failed:',error?.message||error); }
      }
      res.status(201).json({ticketId,emailSent,stored:true});
    } catch(error) { console.error('AUREX support ticket error:',error?.message||error);res.status(500).json({error:'Support request could not be completed. Please retry.'}); }
  });

  router.get('/finance/open-payables',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const rows=await db.query(`SELECT r.journal_entry_id,r.party_key,r.external_reference,e.entry_date,
        COALESCE((SELECT SUM(l.credit_minor-l.debit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='2000'),0) AS original_minor,
        COALESCE((SELECT SUM(s.amount_minor) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='supplier_payment'),0) AS settled_minor,
        COALESCE((SELECT SUM(a.amount_minor) FROM ledger_supplier_advance_applications a WHERE a.bill_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor,
        COALESCE((SELECT SUM(p.amount_minor) FROM finance_payment_intents p WHERE p.company_id=e.company_id AND p.bill_journal_entry_id=e.id AND p.status IN ('awaiting_bank_execution','payment_sent')),0) AS reserved_minor,
        COALESCE((SELECT SUM(CASE WHEN n.note_type='debit' THEN n.amount_minor ELSE -n.amount_minor END) FROM finance_credit_debit_notes n WHERE n.company_id=e.company_id AND n.original_journal_id=e.id AND n.direction='supplier' AND n.status IN ('posted','refunded')),0) AS note_adjustment_minor
        FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
        WHERE r.company_id=$1 AND r.source_type='supplier_bill' ORDER BY e.entry_date DESC LIMIT 500`,[req.user.company_id]);
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      res.json({currency:company?.base_currency||'INR',bills:rows.rows.map(row=>({...row,note_adjustment_minor:Number(row.note_adjustment_minor||0),outstanding_minor:Math.max(0,Number(row.original_minor)-Number(row.settled_minor)-Number(row.advance_minor)-Number(row.reserved_minor)-Number(row.note_adjustment_minor||0))})).filter(row=>row.outstanding_minor>0)});
    }catch(error){res.status(500).json({error:'Open supplier bills could not be loaded.'});}
  });
  router.get('/departments/:department/operational-records',userLimiter,async(req,res)=>{
    const department=String(req.params.department||'');
    if(!['inventory','procurement','customer_success','operations','risk','strategy'].includes(department))return res.status(404).json({error:'Operational records are not configured for this department.'});
    if(!hasDepartmentAccess(req.user.role,req.user.departments||[],department))return res.status(403).json({error:'Department access is required.'});
    try{
      const rows=await db.query('SELECT id,department,record_type,title,status,owner_reference,amount_minor,currency,due_date,details_json,created_at,updated_at FROM department_operational_records WHERE company_id=$1 AND department=$2 ORDER BY updated_at DESC LIMIT 500',[req.user.company_id,department]);
      res.json({records:rows.rows});
    }catch(error){res.status(500).json({error:'Department operational records could not be loaded.'});}
  });
  router.get('/ai/context',aiLimiter,async(req,res)=>{
    try { const context=await buildVerifiedCompanyContext(db,req.user.company_id,{departments:req.user.departments||[],role:req.user.role}); res.json({context,source:'server_verified_records'}); }
    catch(error) { console.error('[AI context]',error?.message||error);res.status(500).json({error:'Verified company context could not be assembled.'}); }
  });
  async function enforceCompanyPolicy(client,req,{department,action,payload={},evidence=[]}={}){
    const rows=await client.query("SELECT id,enforcement,rule_json,scope_departments,status FROM company_operating_policies WHERE company_id=$1 AND status='active' AND (cardinality(scope_departments)=0 OR $2=ANY(scope_departments))",[req.user.company_id,department]);
    const result=evaluateCompanyPolicies(rows.rows,{department,action,payload,evidence});
    await auditDepartment(db,req.user,'company_policy_evaluated',action,{department,allowed:result.allowed,approvalRequired:result.approvalRequired,decisions:result.decisions});
    if(!result.allowed)throw Object.assign(new Error('This action is blocked by an active company operating policy.'),{status:403,policyEvaluation:result});
    if(result.approvalRequired)throw Object.assign(new Error('This action requires a separate approval under company policy.'),{status:409,policyEvaluation:result});
    return result;
  }

  router.get('/ai/company-policies',aiLimiter,async(req,res)=>{
    try{
      const allowed=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'].filter(d=>hasDepartmentAccess(req.user.role,req.user.departments||[],d));
      const result=await db.query('SELECT id,policy_key,title,description,scope_departments,enforcement,rule_json,version,status,created_at,updated_at FROM company_operating_policies WHERE company_id=$1 ORDER BY policy_key,version DESC',[req.user.company_id]);
      res.json({policies:result.rows.filter(row=>!row.scope_departments.length||row.scope_departments.every(d=>allowed.includes(d))).map(row=>({...row,canManage:['admin','developer'].includes(req.user.role)}))});
    }catch{res.status(500).json({error:'Company policies could not be loaded.'});}
  });
  router.post('/ai/company-policies',requireAdmin,aiLimiter,async(req,res)=>{
    try{
      const key=String(req.body?.policyKey||'').trim(),title=String(req.body?.title||'').trim(),description=String(req.body?.description||'').trim();
      const scope=assertDepartmentScope(req.body?.scopeDepartments||['finance','sales','workforce']);
      const enforcement=String(req.body?.enforcement||''),rule=req.body?.rule;
      if(!/^[a-z0-9_.-]{2,120}$/i.test(key)||!title||title.length>180||!['hard_block','approval_required','warning'].includes(enforcement)||!rule||typeof rule!=='object'||Array.isArray(rule))return res.status(400).json({error:'Provide a valid policy key, title, department scope, enforcement and rule.'});
      const id=crypto.randomUUID();
      await db.query('INSERT INTO company_operating_policies(id,company_id,policy_key,title,description,scope_departments,enforcement,rule_json,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)',[id,req.user.company_id,key,title,description,scope,enforcement,JSON.stringify(rule),req.user.id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'company_policy_created',$3,$4::jsonb)",[req.user.company_id,req.user.id,id,JSON.stringify({policyKey:key,scope,enforcement})]);
      res.status(201).json({id,status:'draft'});
    }catch(error){res.status(error.status||400).json({error:error.message||'Company policy could not be created.'});}
  });
  router.post('/ai/company-policies/:id/activate',requireAdmin,aiLimiter,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const row=(await client.query('SELECT * FROM company_operating_policies WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Policy not found.'};
        if(row.status!=='draft')return {status:409,error:'Only draft policies can be activated.'};
        await client.query("UPDATE company_operating_policies SET status='active',approved_by=$1,approved_at=now(),updated_at=now(),version=version+1 WHERE id=$2 AND company_id=$3",[req.user.id,row.id,req.user.company_id]);
        await auditDepartment(client,req.user,'company_policy_activated',row.id,{policyKey:row.policy_key,enforcement:row.enforcement});
        return {status:200,activated:true};
      });
      res.status(result.status).json(result);
    }catch{res.status(500).json({error:'Policy activation failed.'});}
  });

  router.get('/ai/business-memory',aiLimiter,async(req,res)=>{
    try{
      const allowed=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'].filter(d=>hasDepartmentAccess(req.user.role,req.user.departments||[],d));
      const rows=await db.query("SELECT id,department,memory_type,title,summary,source_type,source_id,evidence_json,visibility_departments,sensitivity,confidence,occurred_at,expires_at,created_at FROM business_memory_entries WHERE company_id=$1 AND (department=ANY($2::text[]) OR visibility_departments && $2::text[]) AND (expires_at IS NULL OR expires_at>now()) ORDER BY COALESCE(occurred_at,created_at) DESC LIMIT 250",[req.user.company_id,allowed]);
      res.json({entries:rows.rows.filter(row=>row.sensitivity!=='restricted'||allowed.includes(row.department))});
    }catch{res.status(500).json({error:'Business memory could not be loaded.'});}
  });
  router.post('/ai/business-memory',aiLimiter,async(req,res)=>{
    try{
      const department=String(req.body?.department||''),type=String(req.body?.memoryType||''),title=String(req.body?.title||'').trim(),summary=String(req.body?.summary||'').trim();
      if(!hasDepartmentAccess(req.user.role,req.user.departments||[],department))return res.status(403).json({error:'Department access is required to write this memory.'});
      const allowedTypes=new Set(['decision','outcome','risk','commitment','preference','lesson','milestone']);
      const evidence=Array.isArray(req.body?.evidence)?req.body.evidence:[];
      const context=await buildVerifiedCompanyContext(db,req.user.company_id,{departments:req.user.departments||[],role:req.user.role});
      const evidenceIds=new Set((context.evidence||[]).map(item=>String(item.id)));
      if(!allowedTypes.has(type)||!title||title.length>200||!summary||summary.length>4000||!req.body?.sourceType||!req.body?.sourceId||!evidence.length||evidence.some(id=>!evidenceIds.has(String(id))))return res.status(400).json({error:'Memory requires a valid type, title, summary, source and evidence IDs from current verified company context.'});
      const visibility=assertDepartmentScope(req.body?.visibilityDepartments?.length?req.body.visibilityDepartments:[department]);
      if(visibility.some(d=>!hasDepartmentAccess(req.user.role,req.user.departments||[],d)))return res.status(403).json({error:'You cannot share memory with a department you cannot access.'});
      const id=crypto.randomUUID(),confidence=Number(req.body?.confidence??1);
      await enforceCompanyPolicy(db,req,{department,action:'business_memory.create',payload:{status:'recorded',sensitivity:String(req.body?.sensitivity||'internal')},evidence});
      if(!Number.isFinite(confidence)||confidence<0||confidence>1)return res.status(400).json({error:'Confidence must be between 0 and 1.'});
      await db.query('INSERT INTO business_memory_entries(id,company_id,department,memory_type,title,summary,source_type,source_id,evidence_json,visibility_departments,sensitivity,confidence,occurred_at,expires_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15)',[id,req.user.company_id,department,type,title,summary,String(req.body.sourceType).slice(0,80),String(req.body.sourceId).slice(0,180),JSON.stringify(evidence),visibility,String(req.body?.sensitivity||'internal'),confidence,req.body?.occurredAt||null,req.body?.expiresAt||null,req.user.id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'business_memory_created',$3,$4::jsonb)",[req.user.company_id,req.user.id,id,JSON.stringify({department,type,evidence,visibility})]);
      res.status(201).json({id,created:true});
    }catch(error){res.status(error.status||400).json({error:error.message||'Business memory could not be created.'});}
  });

  router.post('/departments/sales/delivery-capacity-check',salesAccess,workforceAccess,userLimiter,async(req,res)=>{
    try{
      const start=String(req.body?.deliveryStart||''),end=String(req.body?.deliveryEnd||''),needed=Number(req.body?.requiredHeadcount);
      if(!Number.isInteger(needed)||needed<1||needed>10000)return res.status(400).json({error:'Required headcount must be a positive whole number.'});
      const from=new Date(start),to=new Date(end);
      if(!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||to<=from)return res.status(400).json({error:'Provide a valid delivery start and end.'});
      const date=from.toISOString().slice(0,10);
      const [employees,attendance,leaves,shifts]=await Promise.all([
        db.query("SELECT id,status FROM hr_employees WHERE company_id=$1 AND status='active'",[req.user.company_id]),
        db.query("SELECT employee_id,status FROM hr_attendance WHERE company_id=$1 AND attendance_date BETWEEN $2::date AND $3::date",[req.user.company_id,date,to.toISOString().slice(0,10)]),
        db.query("SELECT employee_id,start_date,end_date FROM hr_leave_requests WHERE company_id=$1 AND status='approved' AND start_date<=$3::date AND end_date>=$2::date",[req.user.company_id,date,to.toISOString().slice(0,10)]),
        db.query("SELECT employee_id,shift_start,shift_end,status FROM hr_shift_assignments WHERE company_id=$1 AND status IN ('scheduled','confirmed') AND shift_start<$3 AND shift_end>$2",[req.user.company_id,from.toISOString(),to.toISOString()])
      ]);
      const capacity=calculateWorkforceCapacity({employees:employees.rows,attendance:attendance.rows,approvedLeaves:leaves.rows,shifts:shifts.rows,start,end});
      const result={...capacity,requiredHeadcount:needed,sufficient:capacity.availableHeadcount>=needed,shortfall:Math.max(0,needed-capacity.availableHeadcount)};
      res.json({capacity:result,source:'tenant_scoped_workforce_records'});
    }catch(error){res.status(400).json({error:error.message||'Capacity could not be checked.'});}
  });
  router.post('/departments/sales/delivery-commitments',salesAccess,workforceAccess,userLimiter,async(req,res)=>{
    try{
      const opportunityId=String(req.body?.opportunityId||''),title=String(req.body?.title||'').trim(),start=String(req.body?.deliveryStart||''),end=String(req.body?.deliveryEnd||''),needed=Number(req.body?.requiredHeadcount);
      if(!opportunityId||!title||title.length>180)return res.status(400).json({error:'Select an opportunity and enter a commitment title.'});
      const from=new Date(start),to=new Date(end);
      if(!Number.isInteger(needed)||needed<1||!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||to<=from)return res.status(400).json({error:'A valid delivery interval and required headcount are required.'});
      const [opportunity,employees,attendance,leaves,shifts]=await Promise.all([
        db.query('SELECT id FROM sales_opportunities WHERE id=$1 AND company_id=$2',[opportunityId,req.user.company_id]),
        db.query("SELECT id,status FROM hr_employees WHERE company_id=$1 AND status='active'",[req.user.company_id]),
        db.query("SELECT employee_id,status FROM hr_attendance WHERE company_id=$1 AND attendance_date BETWEEN $2::date AND $3::date",[req.user.company_id,from.toISOString().slice(0,10),to.toISOString().slice(0,10)]),
        db.query("SELECT employee_id,start_date,end_date FROM hr_leave_requests WHERE company_id=$1 AND status='approved' AND start_date<=$3::date AND end_date>=$2::date",[req.user.company_id,from.toISOString().slice(0,10),to.toISOString().slice(0,10)]),
        db.query("SELECT employee_id,shift_start,shift_end,status FROM hr_shift_assignments WHERE company_id=$1 AND status IN ('scheduled','confirmed') AND shift_start<$3 AND shift_end>$2",[req.user.company_id,from.toISOString(),to.toISOString()])
      ]);
      if(!opportunity.rowCount)return res.status(404).json({error:'Sales opportunity not found.'});
      const capacity=calculateWorkforceCapacity({employees:employees.rows,attendance:attendance.rows,approvedLeaves:leaves.rows,shifts:shifts.rows,start,end});
      const status=capacity.availableHeadcount>=needed?'capacity_checked':'at_risk',id=crypto.randomUUID();
      await db.transaction(async client=>{
        await enforceCompanyPolicy(client,req,{department:'sales',action:'sales.delivery_commitment.create',payload:{requiredHeadcount:needed,status},evidence:['sales_delivery_commitments','workforce_capacity']});
        await client.query('INSERT INTO sales_delivery_commitments(id,company_id,opportunity_id,commitment_title,delivery_start,delivery_end,required_headcount,required_skills_json,capacity_snapshot_json,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11)',[id,req.user.company_id,opportunityId,title,from.toISOString(),to.toISOString(),needed,JSON.stringify(req.body?.requiredSkills||[]),JSON.stringify({...capacity,requiredHeadcount:needed,sufficient:capacity.availableHeadcount>=needed}),status,req.user.id]);
        await auditDepartment(client,req.user,'sales_delivery_commitment_capacity_checked',id,{opportunityId,status,capacity:capacity.availableHeadcount,required:needed});
      });
      res.status(201).json({id,status,capacity:{availableHeadcount:capacity.availableHeadcount,requiredHeadcount:needed,sufficient:capacity.availableHeadcount>=needed}});
    }catch(error){res.status(error.status||400).json({error:error.message||'Delivery commitment could not be recorded.'});}
  });

  router.get('/departments/sales/delivery-commitments',salesAccess,workforceAccess,userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT id,opportunity_id,commitment_title,delivery_start,delivery_end,required_headcount,capacity_snapshot_json,status,capacity_checked_at,approved_by,approved_at,created_at FROM sales_delivery_commitments WHERE company_id=$1 ORDER BY delivery_start DESC LIMIT 300',[req.user.company_id]);
      res.json({commitments:rows.rows});
    }catch{res.status(500).json({error:'Delivery commitments could not be loaded.'});}
  });
  router.post('/departments/sales/delivery-commitments/:id/approve',salesAccess,workforceAccess,userLimiter,async(req,res)=>{
    if(!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator approval is required before making a delivery commitment.'});
    try{
      const result=await db.transaction(async client=>{
        const row=(await client.query("SELECT * FROM sales_delivery_commitments WHERE id=$1 AND company_id=$2 FOR UPDATE",[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Delivery commitment not found.'};
        if(row.status!=='capacity_checked')return {status:409,error:'Only a capacity-checked commitment can be approved.'};
        const [employees,attendance,leaves,shifts]=await Promise.all([
          client.query("SELECT id,status FROM hr_employees WHERE company_id=$1 AND status='active'",[req.user.company_id]),
          client.query("SELECT employee_id,status FROM hr_attendance WHERE company_id=$1 AND attendance_date BETWEEN $2::date AND $3::date",[req.user.company_id,row.delivery_start.toISOString?.().slice(0,10)||String(row.delivery_start).slice(0,10),row.delivery_end.toISOString?.().slice(0,10)||String(row.delivery_end).slice(0,10)]),
          client.query("SELECT employee_id,start_date,end_date FROM hr_leave_requests WHERE company_id=$1 AND status='approved' AND start_date<=$3::date AND end_date>=$2::date",[req.user.company_id,row.delivery_start.toISOString?.().slice(0,10)||String(row.delivery_start).slice(0,10),row.delivery_end.toISOString?.().slice(0,10)||String(row.delivery_end).slice(0,10)]),
          client.query("SELECT employee_id,shift_start,shift_end,status FROM hr_shift_assignments WHERE company_id=$1 AND status IN ('scheduled','confirmed') AND shift_start<$3 AND shift_end>$2",[req.user.company_id,row.delivery_start,row.delivery_end])
        ]);
        const start=new Date(row.delivery_start),end=new Date(row.delivery_end);
        const capacity=calculateWorkforceCapacity({employees:employees.rows,attendance:attendance.rows,approvedLeaves:leaves.rows,shifts:shifts.rows,start,end});
        if(capacity.availableHeadcount<Number(row.required_headcount)){
          await client.query("UPDATE sales_delivery_commitments SET status='at_risk',capacity_snapshot_json=$1::jsonb,capacity_checked_at=now(),updated_at=now() WHERE id=$2 AND company_id=$3",[JSON.stringify({...capacity,requiredHeadcount:Number(row.required_headcount),sufficient:false}),row.id,req.user.company_id]);
          return {status:409,error:'Workforce capacity is no longer sufficient. The commitment has been marked at risk.',capacity};
        }
        await enforceCompanyPolicy(client,req,{department:'sales',action:'sales.delivery_commitment.approve',payload:{requiredHeadcount:Number(row.required_headcount),status:'approved'},evidence:['sales_delivery_commitments','workforce_capacity']});
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.capacity.commit',payload:{requiredHeadcount:Number(row.required_headcount),status:'approved'},evidence:['sales_delivery_commitments','workforce_capacity']});
        await client.query("UPDATE sales_delivery_commitments SET status='approved',capacity_snapshot_json=$1::jsonb,capacity_checked_at=now(),approved_by=$2,approved_at=now(),updated_at=now() WHERE id=$3 AND company_id=$4",[JSON.stringify({...capacity,requiredHeadcount:Number(row.required_headcount),sufficient:true}),req.user.id,row.id,req.user.company_id]);
        await auditDepartment(client,req.user,'sales_delivery_commitment_approved',row.id,{availableHeadcount:capacity.availableHeadcount,requiredHeadcount:Number(row.required_headcount)});
        return {status:200,approved:true,capacity};
      });
      if(result.error)return res.status(result.status).json({error:result.error,capacity:result.capacity});
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||500).json({error:error.message||'Delivery commitment approval failed.'});}
  });

  router.post('/ai/decision-simulations',aiLimiter,async(req,res)=>{
    try{
      const departments=assertDepartmentScope(req.body?.departments||['finance','sales','workforce']);
      if(departments.some(d=>!hasDepartmentAccess(req.user.role,req.user.departments||[],d)))return res.status(403).json({error:'Access to every simulation department is required.'});
      const context=await buildVerifiedCompanyContext(db,req.user.company_id,{departments:req.user.departments||[],role:req.user.role});
      const scenarios=Array.isArray(req.body?.scenarios)?req.body.scenarios:[];
      if(!scenarios.length||scenarios.length>12)return res.status(400).json({error:'Provide between 1 and 12 scenarios.'});
      const baseline={cashMinor:context.finance?.cashPosition?.cashMinor,receivablesMinor:context.finance?.workingCapital?.receivablesMinor};
      const results=simulateDecisionScenarios({baseline,scenarios});
      for(const department of departments)await enforceCompanyPolicy(db,req,{department,action:'decision_simulation.run',payload:{status:'simulated',scenarioCount:scenarios.length},evidence:(context.evidence||[]).map(item=>item.id)});
      const title=String(req.body?.title||'').trim(),question=String(req.body?.question||'').trim();
      if(!title||title.length>200||!question||question.length>2000)return res.status(400).json({error:'A title and decision question are required.'});
      const id=crypto.randomUUID(),assumptions=scenarios.map(item=>({id:item.id||null,label:item.label||null,cashDeltaMinor:item.cashDeltaMinor||0,additionalReceiptsMinor:item.additionalReceiptsMinor||0,additionalCostMinor:item.additionalCostMinor||0}));
      await db.query("INSERT INTO business_decision_simulations(id,company_id,title,decision_type,affected_departments,question,input_evidence_json,assumptions_json,scenarios_json,limitations_json,model_version,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,'deterministic-v1','ready',$11)",[id,req.user.company_id,title,String(req.body?.decisionType||'general').slice(0,80),departments,question,JSON.stringify(context.evidence||[]),JSON.stringify(assumptions),JSON.stringify(results),JSON.stringify(['Scenario deltas are assumptions, not verified facts.','Only the current posted cash and receivables baseline is sourced from authorised company records.','No operational or financial action is executed.']),req.user.id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'business_decision_simulation_created',$3,$4::jsonb)",[req.user.company_id,req.user.id,id,JSON.stringify({departments,evidence:context.evidence?.map(x=>x.id)||[]})]);
      res.status(201).json({id,baseline,results,evidence:context.evidence});
    }catch(error){res.status(error.status||400).json({error:error.message||'Decision simulation could not be created.'});}
  });
  router.get('/ai/decision-simulations',aiLimiter,async(req,res)=>{
    try{
      const allowed=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'].filter(d=>hasDepartmentAccess(req.user.role,req.user.departments||[],d));
      const rows=await db.query('SELECT id,title,decision_type,affected_departments,question,input_evidence_json,assumptions_json,scenarios_json,limitations_json,model_version,status,created_at FROM business_decision_simulations WHERE company_id=$1 ORDER BY created_at DESC LIMIT 100',[req.user.company_id]);
      res.json({simulations:rows.rows.filter(row=>row.affected_departments.every(d=>allowed.includes(d)))});
    }catch{res.status(500).json({error:'Decision simulations could not be loaded.'});}
  });

  router.post('/ai/department-agents/:department/run',aiLimiter,async(req,res)=>{
    try{
      const department=String(req.params.department||'');
      if(!['finance','sales','workforce'].includes(department)||!hasDepartmentAccess(req.user.role,req.user.departments||[],department))return res.status(403).json({error:'Access to this specialist department agent is required.'});
      const context=await buildVerifiedCompanyContext(db,req.user.company_id,{departments:req.user.departments||[],role:req.user.role});
      const questions={finance:'Act as the Finance specialist. Identify verified cash, working-capital, ledger and payroll-reconciliation risks. Separate facts from assumptions.',sales:'Act as the Sales specialist. Review pipeline, quotes, collections evidence and delivery-capacity dependencies. Do not promise capacity.',workforce:'Act as the Workforce specialist. Review attendance, leave, onboarding, approved hiring demand, shifts and capacity. Do not infer payroll cost from headcount.'};
      await enforceCompanyPolicy(db,req,{department,action:'department_agent.run',payload:{status:'requested'},evidence:(context.evidence||[]).map(item=>item.id)});
      const analysis=await runReliableAiAnalysis(openai,context,questions[department]);
      const id=crypto.randomUUID();
      await db.query('INSERT INTO department_agent_runs(id,company_id,department,agent_key,purpose,status,input_evidence_json,output_json,created_by,started_at,completed_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,now(),now())',[id,req.user.company_id,department,department+'_specialist',questions[department],analysis.provider==='openai'?'completed':'completed',JSON.stringify(context.evidence||[]),JSON.stringify(analysis),req.user.id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'department_agent_run_completed',$3,$4::jsonb)",[req.user.company_id,req.user.id,id,JSON.stringify({department,provider:analysis.provider,evidence:context.evidence?.map(x=>x.id)||[]})]);
      res.json({id,department,...analysis});
    }catch(error){res.status(500).json({error:'Department specialist analysis could not be completed.'});}
  });

  router.get('/departments/workforce/employees/:employeeId/documents',workforceAccess,sensitiveHrRecordsAccess,requirePrivateDocumentStorage,userLimiter,async(req,res)=>{
    try{
      const employee=await db.query('SELECT id FROM hr_employees WHERE id=$1 AND company_id=$2',[req.params.employeeId,req.user.company_id]);
      if(!employee.rowCount)return res.status(404).json({error:'Employee not found.'});
      const rows=await db.query('SELECT id,document_type,file_name,content_type,byte_size,checksum_sha256,access_class,uploaded_by,created_at FROM hr_employee_documents WHERE employee_id=$1 AND company_id=$2 ORDER BY created_at DESC',[req.params.employeeId,req.user.company_id]);
      res.json({documents:rows.rows});
    }catch{res.status(500).json({error:'Employee documents could not be loaded.'});}
  });
  router.post('/departments/workforce/employees/:employeeId/documents',workforceAccess,sensitiveHrRecordsAccess,documentUploadLimiter,requirePrivateDocumentStorage,async(req,res)=>{
    let uploadedKey=null;
    try{
      const fileName=String(req.body?.fileName||'').trim().slice(0,240),mimeType=String(req.body?.mimeType||'').toLowerCase(),documentType=String(req.body?.documentType||'other'),encoded=req.body?.dataBase64;
      const allowedTypes=new Set(['identity','address','contract','offer','qualification','policy_acknowledgement','performance','other']);
      const allowedMime=new Set(['application/pdf','image/jpeg','image/png','image/webp']);
      if(!fileName||!allowedTypes.has(documentType)||!allowedMime.has(mimeType)||typeof encoded!=='string'||!encoded||encoded.length>21*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(400).json({error:'Provide a supported PDF or image, file name and valid employee document type.'});
      const bytes=Buffer.from(encoded,'base64');
      if(!bytes.length||bytes.length>15*1024*1024)return res.status(413).json({error:'Employee document must be 15 MB or smaller.'});
      const valid=mimeType==='application/pdf'?bytes.subarray(0,5).toString('ascii')==='%PDF-':mimeType==='image/jpeg'?bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff:mimeType==='image/png'?bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP';
      if(!valid)return res.status(415).json({error:'The file signature does not match the declared content type.'});
      const employee=(await db.query('SELECT id FROM hr_employees WHERE id=$1 AND company_id=$2',[req.params.employeeId,req.user.company_id])).rows[0];
      if(!employee)return res.status(404).json({error:'Employee not found.'});
      const accessClass=String(req.body?.accessClass||'restricted');
      if(!['confidential','restricted'].includes(accessClass))return res.status(400).json({error:'Choose confidential or restricted document access.'});
      await enforceCompanyPolicy(db,req,{department:'workforce',action:'workforce.employee_document.upload',payload:{documentType,byteSize:bytes.length,accessClass},evidence:['workforce_employee_records']});
      const hash=crypto.createHash('sha256').update(bytes).digest('hex'),id=crypto.randomUUID();
      const stored=await documentStorage.upload({companyId:req.user.company_id,documentId:id,fileName,mimeType,bytes});
      uploadedKey=stored.key;
      await db.query('INSERT INTO hr_employee_documents(id,company_id,employee_id,document_type,file_name,storage_key,content_type,byte_size,checksum_sha256,access_class,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,req.user.company_id,employee.id,documentType,fileName,stored.key,mimeType,bytes.length,hash,accessClass,req.user.id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'hr_employee_document_uploaded',$3,$4::jsonb)",[req.user.company_id,req.user.id,id,JSON.stringify({employeeId:employee.id,documentType,checksum:hash})]);
      res.status(201).json({id,uploaded:true,checksum:hash});
    }catch(error){
      if(uploadedKey)try{await documentStorage.remove(uploadedKey)}catch{}
      res.status(error.code==='23505'?409:500).json({error:error.code==='23505'?'This employee document already exists.':'Employee document could not be stored.'});
    }
  });
  router.get('/departments/workforce/employee-documents/:id/download',workforceAccess,sensitiveHrRecordsAccess,requirePrivateDocumentStorage,userLimiter,async(req,res)=>{
    try{
      const row=(await db.query('SELECT file_name,content_type,storage_key,access_class FROM hr_employee_documents WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return res.status(404).json({error:'Employee document not found.'});
      if(row.access_class==='restricted'&&!['admin','developer'].includes(req.user.role)&&!req.user.departments?.includes('workforce'))return res.status(403).json({error:'Restricted employee document access is required.'});
      const bytes=await documentStorage.download(row.storage_key);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'hr_employee_document_downloaded',$3,'{}'::jsonb)",[req.user.company_id,req.user.id,req.params.id]);
      res.setHeader('Content-Type',row.content_type||'application/octet-stream');
      res.setHeader('Content-Disposition','attachment; filename="'+String(row.file_name).replace(/["\\\\\\r\\n]/g,'_')+'"');
      res.send(bytes);
    }catch{res.status(500).json({error:'Employee document could not be downloaded.'});}
  });

  router.get('/departments/workforce/capacity-forecasts',workforceAccess,salesAccess,userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT id,forecast_period_start,forecast_period_end,department_label,required_headcount,available_headcount,demand_evidence_json,assumptions_json,confidence,created_at FROM hr_capacity_forecasts WHERE company_id=$1 ORDER BY forecast_period_start DESC LIMIT 200',[req.user.company_id]);
      res.json({forecasts:rows.rows});
    }catch{res.status(500).json({error:'Workforce capacity forecasts could not be loaded.'});}
  });
  router.post('/departments/workforce/capacity-forecasts',workforceAccess,salesAccess,userLimiter,async(req,res)=>{
    try{
      const start=String(req.body?.periodStart||''),end=String(req.body?.periodEnd||''),department=String(req.body?.departmentLabel||'Delivery');
      if(!validDate(start)||!validDate(end)||end<start||!department.trim()||department.length>120)return res.status(400).json({error:'Provide a valid forecast period and department label.'});
      const [employees,attendance,leaves,shifts,commitments]=await Promise.all([
        db.query("SELECT id,status FROM hr_employees WHERE company_id=$1 AND status='active'",[req.user.company_id]),
        db.query("SELECT employee_id,status FROM hr_attendance WHERE company_id=$1 AND attendance_date BETWEEN $2::date AND $3::date",[req.user.company_id,start,end]),
        db.query("SELECT employee_id,start_date,end_date FROM hr_leave_requests WHERE company_id=$1 AND status='approved' AND start_date<=$3::date AND end_date>=$2::date",[req.user.company_id,start,end]),
        db.query("SELECT employee_id,shift_start,shift_end,status FROM hr_shift_assignments WHERE company_id=$1 AND status IN ('scheduled','confirmed') AND shift_start<$3::timestamptz AND shift_end>$2::timestamptz",[req.user.company_id,start+'T00:00:00Z',end+'T23:59:59Z']),
        db.query("SELECT id,required_headcount,commitment_title,delivery_start,delivery_end FROM sales_delivery_commitments WHERE company_id=$1 AND status NOT IN ('rejected','cancelled','fulfilled') AND delivery_start<=$3::timestamptz AND delivery_end>=$2::timestamptz",[req.user.company_id,start+'T00:00:00Z',end+'T23:59:59Z'])
      ]);
      const capacity=calculateWorkforceCapacity({employees:employees.rows,attendance:attendance.rows,approvedLeaves:leaves.rows,shifts:shifts.rows,start:start+'T00:00:00Z',end:end+'T23:59:59Z'});
      await enforceCompanyPolicy(db,req,{department:'workforce',action:'workforce.capacity_forecast.create',payload:{status:'calculated',requiredHeadcount:Number(commitments.rows.reduce((n,row)=>n+Number(row.required_headcount),0))},evidence:['workforce_attendance','workforce_leave','workforce_shifts','sales_delivery_commitments']});
      const required=commitments.rows.reduce((sum,row)=>sum+Number(row.required_headcount||0),0);
      if(!Number.isSafeInteger(required))return res.status(409).json({error:'Recorded delivery demand exceeds safe calculation limits.'});
      const id=crypto.randomUUID(),evidence=commitments.rows.map(row=>({id:row.id,title:row.commitment_title,requiredHeadcount:Number(row.required_headcount),deliveryStart:row.delivery_start,deliveryEnd:row.delivery_end}));
      const assumptions=['Only recorded, active delivery commitments are included; uncommitted pipeline demand is excluded.','Headcount is an aggregate and does not certify skill fit, productivity or employee consent.','Availability is conservative across the entire selected period.'];
      await db.query('INSERT INTO hr_capacity_forecasts(id,company_id,forecast_period_start,forecast_period_end,department_label,required_headcount,available_headcount,demand_evidence_json,assumptions_json,confidence,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,1,$10)',[id,req.user.company_id,start,end,department.trim(),required,capacity.availableHeadcount,JSON.stringify(evidence),JSON.stringify(assumptions),req.user.id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'workforce_capacity_forecast_created',$3,$4::jsonb)",[req.user.company_id,req.user.id,id,JSON.stringify({periodStart:start,periodEnd:end,requiredHeadcount:required,availableHeadcount:capacity.availableHeadcount,evidence:commitments.rows.map(row=>row.id)})]);
      res.status(201).json({id,requiredHeadcount:required,availableHeadcount:capacity.availableHeadcount,shortfall:Math.max(0,required-capacity.availableHeadcount),evidence,assumptions});
    }catch(error){res.status(400).json({error:error.message||'Workforce capacity forecast could not be created.'});}
  });

  router.get('/departments/workforce/shifts',workforceAccess,userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT s.id,s.employee_id,e.full_name,e.department,s.shift_start,s.shift_end,s.status,s.role_label,s.location,s.notes FROM hr_shift_assignments s JOIN hr_employees e ON e.id=s.employee_id AND e.company_id=s.company_id WHERE s.company_id=$1 ORDER BY s.shift_start DESC LIMIT 1000',[req.user.company_id]);
      res.json({shifts:rows.rows});
    }catch{res.status(500).json({error:'Workforce shifts could not be loaded.'});}
  });
  router.post('/departments/workforce/shifts',workforceAccess,userLimiter,async(req,res)=>{
    try{
      const employeeId=String(req.body?.employeeId||''),start=new Date(req.body?.shiftStart),end=new Date(req.body?.shiftEnd),status=String(req.body?.status||'scheduled');
      if(!employeeId||!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start||!['scheduled','confirmed'].includes(status))return res.status(400).json({error:'Choose an employee and a valid shift interval.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[req.user.company_id+':'+employeeId]);
        const employee=(await client.query("SELECT id FROM hr_employees WHERE id=$1 AND company_id=$2 AND status='active' FOR UPDATE",[employeeId,req.user.company_id])).rows[0];
        if(!employee)throw Object.assign(new Error('Active employee not found.'),{status:404});
        const conflict=await client.query("SELECT id FROM hr_shift_assignments WHERE company_id=$1 AND employee_id=$2 AND status IN ('scheduled','confirmed') AND shift_start<$4 AND shift_end>$3 LIMIT 1",[req.user.company_id,employeeId,start.toISOString(),end.toISOString()]);
        if(conflict.rowCount)throw Object.assign(new Error('This employee already has an overlapping scheduled shift.'),{status:409});
        const leave=await client.query("SELECT id FROM hr_leave_requests WHERE company_id=$1 AND employee_id=$2 AND status='approved' AND start_date<=$4::date AND end_date>=$3::date LIMIT 1",[req.user.company_id,employeeId,start.toISOString().slice(0,10),end.toISOString().slice(0,10)]);
        if(leave.rowCount)throw Object.assign(new Error('This employee has approved leave during the shift.'),{status:409});
        const attendance=await client.query("SELECT id FROM hr_attendance WHERE company_id=$1 AND employee_id=$2 AND attendance_date=$3 AND status IN ('absent','leave') LIMIT 1",[req.user.company_id,employeeId,start.toISOString().slice(0,10)]);
        if(attendance.rowCount)throw Object.assign(new Error('Attendance records mark this employee unavailable.'),{status:409});
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.shift.create',payload:{status},evidence:['workforce_attendance','workforce_leave','workforce_shifts']});
        await client.query('INSERT INTO hr_shift_assignments(id,company_id,employee_id,shift_start,shift_end,status,role_label,location,notes,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)',[id,req.user.company_id,employeeId,start.toISOString(),end.toISOString(),status,String(req.body?.roleLabel||'').slice(0,120)||null,String(req.body?.location||'').slice(0,160)||null,String(req.body?.notes||'').slice(0,1000)||null,req.user.id]);
        await auditDepartment(client,req.user,'workforce_shift_created',id,{employeeId,start:start.toISOString(),end:end.toISOString(),status});
      });
      res.status(201).json({id,created:true});
    }catch(error){res.status(error.status||400).json({error:error.message||'Shift could not be scheduled.'});}
  });
  router.patch('/departments/workforce/shifts/:id',workforceAccess,userLimiter,async(req,res)=>{
    try{
      const status=String(req.body?.status||'');
      if(!['scheduled','confirmed','completed','cancelled'].includes(status))return res.status(400).json({error:'Invalid shift status.'});
      const result=await db.transaction(async client=>{
        const row=(await client.query('SELECT * FROM hr_shift_assignments WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Shift not found.'};
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.shift.update',payload:{status},evidence:['workforce_shifts']});
        await client.query('UPDATE hr_shift_assignments SET status=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4',[status,req.user.id,row.id,req.user.company_id]);
        await auditDepartment(client,req.user,'workforce_shift_status_changed',row.id,{from:row.status,to:status});
        return {status:200,updated:true};
      });
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Shift could not be updated.'});}
  });

  router.get('/departments/workforce/payroll-runs',workforceAccess,financeAccess,userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT id,period_start,period_end,currency,status,gross_minor,employee_deductions_minor,employer_contributions_minor,net_payable_minor,finance_journal_entry_id,prepared_at,approved_at,posted_at,reconciled_at,created_at FROM hr_payroll_runs WHERE company_id=$1 ORDER BY period_start DESC LIMIT 100',[req.user.company_id]);
      res.json({payrollRuns:rows.rows});
    }catch{res.status(500).json({error:'Payroll runs could not be loaded.'});}
  });
  router.post('/departments/workforce/payroll-runs',workforceAccess,financeAccess,userLimiter,async(req,res)=>{
    try{
      if(!hasDepartmentAccess(req.user.role,req.user.departments||[],'finance'))return res.status(403).json({error:'Finance access is required to prepare a payroll run.'});
      const start=String(req.body?.periodStart||''),end=String(req.body?.periodEnd||''),currency=String(req.body?.currency||'INR').toUpperCase(),items=Array.isArray(req.body?.items)?req.body.items:[];
      if(!validDate(start)||!validDate(end)||end<start||!/^[A-Z]{3}$/.test(currency)||!items.length||items.length>1000)return res.status(400).json({error:'Provide a valid payroll period, currency and employee line items.'});
      const normalized=items.map(item=>({employeeId:String(item.employeeId||''),gross:Number(item.grossMinor),deductions:Number(item.employeeDeductionsMinor||0),employer:Number(item.employerContributionsMinor||0)}));
      if(normalized.some(x=>!x.employeeId||![x.gross,x.deductions,x.employer].every(Number.isSafeInteger)||x.gross<0||x.deductions<0||x.employer<0||x.deductions>x.gross)||new Set(normalized.map(x=>x.employeeId)).size!==normalized.length)return res.status(400).json({error:'Payroll amounts must be non-negative integer minor units with unique employees.'});
      const gross=normalized.reduce((n,x)=>n+x.gross,0),deductions=normalized.reduce((n,x)=>n+x.deductions,0),employer=normalized.reduce((n,x)=>n+x.employer,0),net=gross-deductions;
      if(gross<=0||![gross,deductions,employer,net].every(Number.isSafeInteger))return res.status(400).json({error:'Payroll totals must be positive and remain within safe integer limits.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await enforceCompanyPolicy(client,req,{department:'workforce',action:'workforce.payroll.prepare',payload:{amountMinor:gross,status:'prepared'},evidence:['workforce_employee_records','finance_ledger']});
        const employeeIds=normalized.map(x=>x.employeeId);
        const existing=await client.query("SELECT id FROM hr_employees WHERE company_id=$1 AND id=ANY($2::text[]) AND status='active'",[req.user.company_id,employeeIds]);
        if(existing.rowCount!==employeeIds.length)throw Object.assign(new Error('Every payroll line must reference an active employee in this company.'),{status:400});
        await client.query("INSERT INTO hr_payroll_runs(id,company_id,period_start,period_end,currency,status,gross_minor,employee_deductions_minor,employer_contributions_minor,net_payable_minor,prepared_by,prepared_at,evidence_json) VALUES($1,$2,$3,$4,$5,'prepared',$6,$7,$8,$9,$10,now(),$11::jsonb)",[id,req.user.company_id,start,end,currency,gross,deductions,employer,net,req.user.id,JSON.stringify(['workforce_employee_records','finance_ledger'])]);
        for(const item of normalized)await client.query('INSERT INTO hr_payroll_items(id,company_id,payroll_run_id,employee_id,gross_minor,employee_deductions_minor,employer_contributions_minor,net_payable_minor) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[crypto.randomUUID(),req.user.company_id,id,item.employeeId,item.gross,item.deductions,item.employer,item.gross-item.deductions]);
        await auditDepartment(client,req.user,'workforce_payroll_prepared',id,{periodStart:start,periodEnd:end,grossMinor:gross,deductionsMinor:deductions,employerContributionsMinor:employer,netPayableMinor:net,itemCount:normalized.length});
      });
      res.status(201).json({id,status:'prepared',grossMinor:gross,deductionsMinor:deductions,employerContributionsMinor:employer,netPayableMinor:net});
    }catch(error){res.status(error.status||400).json({error:error.message||'Payroll run could not be prepared.'});}
  });
  router.post('/departments/workforce/payroll-runs/:id/approve',workforceAccess,financeAccess,userLimiter,async(req,res)=>{
    if(!hasDepartmentAccess(req.user.role,req.user.departments||[],'finance'))return res.status(403).json({error:'Finance access is required to approve payroll.'});
    try{
      const result=await db.transaction(async client=>{
        const row=(await client.query('SELECT * FROM hr_payroll_runs WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Payroll run not found.'};
        if(row.status!=='prepared'&&row.status!=='reviewed')return {status:409,error:'Only a prepared or reviewed payroll run can be approved.'};
        await enforceCompanyPolicy(client,req,{department:'finance',action:'finance.payroll.approve',payload:{amountMinor:Number(row.gross_minor),status:'approved'},evidence:['workforce_payroll_items','finance_ledger']});
        await client.query("UPDATE hr_payroll_runs SET status='approved',approved_by=$1,approved_at=now(),updated_at=now() WHERE id=$2 AND company_id=$3",[req.user.id,row.id,req.user.company_id]);
        await auditDepartment(client,req.user,'finance_payroll_approved',row.id,{grossMinor:Number(row.gross_minor),netPayableMinor:Number(row.net_payable_minor)});
        return {status:200,approved:true};
      });
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Payroll approval failed.'});}
  });
  router.post('/departments/workforce/payroll-runs/:id/post',workforceAccess,financeAccess,userLimiter,async(req,res)=>{
    if(!hasDepartmentAccess(req.user.role,req.user.departments||[],'finance'))return res.status(403).json({error:'Finance access is required to post payroll.'});
    try{
      const candidate=(await db.query("SELECT * FROM hr_payroll_runs WHERE id=$1 AND company_id=$2 AND status='approved'",[req.params.id,req.user.company_id])).rows[0];
      if(!candidate)return res.status(409).json({error:'An approved payroll run is required before posting.'});
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.payroll.post',payload:{amountMinor:Number(candidate.gross_minor),status:'posted'},evidence:['workforce_payroll_items','finance_ledger']});
      const row=await db.transaction(async client=>{
        const locked=(await client.query("SELECT * FROM hr_payroll_runs WHERE id=$1 AND company_id=$2 FOR UPDATE",[req.params.id,req.user.company_id])).rows[0];
        if(!locked||locked.status!=='approved')return null;
        const claimed=await client.query("UPDATE hr_payroll_runs SET status='posting',updated_at=now() WHERE id=$1 AND company_id=$2 AND status='approved' RETURNING *",[locked.id,req.user.company_id]);
        return claimed.rows[0]||null;
      });
      if(!row)return res.status(409).json({error:'This payroll run is already being posted or has changed.'});
      let result=null;
      try{
        result=await postTransactionPostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,transaction:{id:row.id,type:'payroll',status:'completed',amount:Number(row.gross_minor)/100,employeeDeductions:Number(row.employee_deductions_minor)/100,employerContributions:Number(row.employer_contributions_minor)/100,currency:row.currency,date:String(row.period_end).slice(0,10),dueDate:String(row.period_end).slice(0,10),expectedDate:String(row.period_end).slice(0,10),party:'Payroll',reference:String(row.period_start).slice(0,10)+' to '+String(row.period_end).slice(0,10),cashAccountCode:String(req.body?.cashAccountCode||'1000')}});
      }catch(error){
        await db.query("UPDATE hr_payroll_runs SET status='approved',updated_at=now() WHERE id=$1 AND company_id=$2 AND status='posting'",[row.id,req.user.company_id]);
        throw error;
      }
      const saved=await db.query("UPDATE hr_payroll_runs SET status='posted',finance_journal_entry_id=$1,posted_by=$2,posted_at=now(),updated_at=now() WHERE id=$3 AND company_id=$4 AND status='posting'",[result.journalId,req.user.id,row.id,req.user.company_id]);
      if(!saved.rowCount)throw new Error('Payroll journal posted but payroll run status could not be finalized; leave the run locked for administrator reconciliation.');
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'workforce_payroll_posted',$3,$4::jsonb)",[req.user.company_id,req.user.id,row.id,JSON.stringify({journalId:result.journalId,totalDebitMinor:result.totalDebitMinor,totalCreditMinor:result.totalCreditMinor})]);
      res.json({posted:true,journalId:result.journalId});
    }catch(error){res.status(error.status||400).json({error:error.message||'Payroll could not be posted to Finance.'});}
  });
  router.post('/departments/workforce/payroll-runs/:id/reconcile',workforceAccess,financeAccess,userLimiter,async(req,res)=>{
    if(!hasDepartmentAccess(req.user.role,req.user.departments||[],'finance'))return res.status(403).json({error:'Finance access is required to reconcile payroll.'});
    try{
      const row=(await db.query("SELECT * FROM hr_payroll_runs WHERE id=$1 AND company_id=$2 AND status='posted'",[req.params.id,req.user.company_id])).rows[0];
      if(!row)return res.status(409).json({error:'A posted payroll run is required for reconciliation.'});
      const totals=await db.query('SELECT total_debit_minor,total_credit_minor FROM journal_entries WHERE id=$1 AND company_id=$2',[row.finance_journal_entry_id,req.user.company_id]);
      const journal=totals.rows[0];
      if(!journal||Number(journal.total_debit_minor)!==Number(journal.total_credit_minor)||Number(journal.total_debit_minor)!==Number(row.gross_minor)+Number(row.employer_contributions_minor))return res.status(409).json({error:'Payroll ledger journal does not reconcile to the approved payroll totals.'});
      await enforceCompanyPolicy(db,req,{department:'finance',action:'finance.payroll.reconcile',payload:{amountMinor:Number(row.gross_minor),status:'reconciled'},evidence:['workforce_payroll_items','finance_journal_entry']});
      await db.query("UPDATE hr_payroll_runs SET status='reconciled',reconciled_by=$1,reconciled_at=now(),updated_at=now() WHERE id=$2 AND company_id=$3 AND status='posted'",[req.user.id,row.id,req.user.company_id]);
      await db.query("INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,'workforce_payroll_reconciled',$3,$4::jsonb)",[req.user.company_id,req.user.id,row.id,JSON.stringify({journalId:row.finance_journal_entry_id,verifiedDebitMinor:Number(journal.total_debit_minor),verifiedCreditMinor:Number(journal.total_credit_minor)})]);
      res.json({reconciled:true,journalId:row.finance_journal_entry_id});
    }catch{res.status(500).json({error:'Payroll reconciliation failed.'});}
  });

  const WORKFLOW_TEMPLATES={
    sales_workforce_delivery_alignment:{
      title:'Sales and Workforce delivery alignment',
      sourceSignal:'sales_workforce_capacity',
      departments:['sales','workforce','finance'],
      steps:[
        {department:'sales',title:'Triage overdue Sales follow-ups',instructions:'Review each overdue open activity, confirm its owner and next action, and update the underlying Sales record. Record any customer delivery commitment that needs escalation.',evidence:['sales','sales_operations']},
        {department:'workforce',title:'Resolve onboarding and capacity blockers',instructions:'Review blocked and overdue onboarding tasks, identify the actual blocker, assign an owner and update each underlying HR task. Do not infer employee capacity from candidate counts.',evidence:['workforce','workforce_operations']},
        {department:'finance',title:'Validate approved cash and payroll assumptions',instructions:'Compare the proposed operational response with posted cash and approved payroll records. Record verified constraints only; do not convert headcount into an assumed payroll cost.',evidence:['ledger','cash_forecast']}
      ]
    },
    quote_to_cash_readiness:{
      title:'Quote approval and cash-readiness review',
      sourceSignal:'finance_sales_quote_approvals',
      departments:['sales','finance'],
      steps:[
        {department:'sales',title:'Resolve pending quote approvals',instructions:'Review each pending quote, confirm pricing and approval authority, and update the quote through its approved Sales workflow.',evidence:['sales','sales_operations']},
        {department:'finance',title:'Review collection assumptions against posted cash',instructions:'Review posted receivables, receipts and the cash forecast. Do not treat a quote or pipeline value as booked revenue or available cash.',evidence:['ledger','cash_forecast']}
      ]
    },
    hiring_budget_readiness:{
      title:'Hiring demand and Finance budget readiness',
      sourceSignal:'finance_workforce_hiring',
      departments:['workforce','finance'],
      steps:[
        {department:'workforce',title:'Validate open requisitions and hiring priorities',instructions:'Confirm the business need, approved headcount, requisition owner and target start dates. Update the source requisitions where required.',evidence:['workforce','workforce_operations']},
        {department:'finance',title:'Validate approved budget and payroll coverage',instructions:'Check approved budget targets and recorded payroll commitments. Do not estimate compensation from headcount or candidate counts.',evidence:['ledger','cash_forecast']}
      ]
    },
    inventory_procurement_replenishment_review:{
      title:'Inventory and Procurement replenishment review',
      sourceSignal:'inventory_procurement_replenishment_review',
      departments:['inventory','procurement'],
      steps:[
        {department:'inventory',title:'Verify stock and replenishment exposure',instructions:'Review at-risk, blocked or overdue stock and replenishment records. Confirm item identity, quantity, current availability and required date against source records.',evidence:['department_records']},
        {department:'procurement',title:'Confirm supplier order and delivery status',instructions:'Review active purchase requests and supplier orders, confirm supplier acknowledgement and expected delivery date, and update the underlying procurement record.',evidence:['department_records']}
      ]
    },
    customer_success_sales_followup_review:{
      title:'Customer Success and Sales follow-up review',
      sourceSignal:'customer_success_sales_followup_review',
      departments:['customer_success','sales'],
      steps:[
        {department:'customer_success',title:'Resolve overdue customer cases and renewals',instructions:'Review overdue or at-risk service cases and renewals. Confirm customer impact, owner, next contact and escalation status in the source record.',evidence:['department_records']},
        {department:'sales',title:'Align account ownership and commercial follow-up',instructions:'Review overdue Sales activities and stale opportunities. Confirm the account owner and next action without treating pipeline values as booked revenue.',evidence:['sales_operations']}
      ]
    },
    operations_workforce_capacity_review:{
      title:'Operations and Workforce capacity review',
      sourceSignal:'operations_workforce_capacity_review',
      departments:['operations','workforce'],
      steps:[
        {department:'operations',title:'Triage operational blockers and incidents',instructions:'Review blocked, at-risk or overdue operational tasks, processes and incidents. Confirm severity, owner, required skills and delivery impact.',evidence:['department_records']},
        {department:'workforce',title:'Validate workforce availability and staffing',instructions:'Review approved hiring demand, attendance exceptions and blocked onboarding. Confirm actual staffing and availability before any delivery commitment changes.',evidence:['workforce_operations']}
      ]
    },
    risk_finance_control_review:{
      title:'Risk and Finance control review',
      sourceSignal:'risk_finance_control_review',
      departments:['risk','finance'],
      steps:[
        {department:'risk',title:'Review active risks and exceptions',instructions:'Confirm the risk owner, mitigation, control evidence and next review date for active risk register and exception records.',evidence:['department_records']},
        {department:'finance',title:'Review relevant ledger and cash controls',instructions:'Review supporting posted-ledger and cash evidence for relevant financial exposure. Do not infer a loss or change a financial record without separate approval.',evidence:['ledger','cash_forecast']}
      ]
    },
    strategy_execution_alignment_review:{
      title:'Strategy and Operations execution alignment',
      sourceSignal:'strategy_execution_alignment_review',
      departments:['strategy','operations'],
      steps:[
        {department:'strategy',title:'Validate strategic milestone and initiative status',instructions:'Review blocked, at-risk or overdue goals, initiatives and milestones. Confirm the target, owner, evidence and next review date.',evidence:['department_records']},
        {department:'operations',title:'Confirm execution ownership and delivery plan',instructions:'Review linked operational tasks, processes and incidents. Confirm an accountable owner, dependencies and realistic completion date.',evidence:['department_records']}
      ]
    }
  };

  const workflowAccess=(req,workflow)=>workflow.departments.every(department=>hasDepartmentAccess(req.user.role,req.user.departments||[],department));
  router.get('/ai/workflows',aiLimiter,async(req,res)=>{
    try{
      const [workflows,steps]=await Promise.all([
        db.query('SELECT * FROM business_workflows WHERE company_id=$1 ORDER BY created_at DESC LIMIT 100',[req.user.company_id]),
        db.query('SELECT * FROM business_workflow_steps WHERE company_id=$1 ORDER BY workflow_id,sequence_no',[req.user.company_id])
      ]);
      const visible=workflows.rows.filter(row=>(WORKFLOW_TEMPLATES[row.workflow_type]?.departments||[]).some(department=>hasDepartmentAccess(req.user.role,req.user.departments||[],department)));
      res.json({workflows:visible.map(row=>{
        const template=WORKFLOW_TEMPLATES[row.workflow_type]||{departments:[]};
        const canSeeAll=workflowAccess(req,template);
        return {...row,rationale:canSeeAll?row.rationale:null,source_signal:canSeeAll?row.source_signal:'restricted',evidence_json:canSeeAll?parseJsonArray(row.evidence_json):[],canManage:canSeeAll,
          steps:steps.rows.filter(step=>step.workflow_id===row.id).filter(step=>hasDepartmentAccess(req.user.role,req.user.departments||[],step.department)).map(step=>({...step,evidence_json:parseJsonArray(step.evidence_json)}))};
      })});
    }catch(error){console.error('[ai-workflows-list]',error?.message||error);res.status(500).json({error:'Coordinated workflows could not be loaded.'});}
  });

  router.post('/ai/workflows',aiLimiter,async(req,res)=>{
    try{
      const workflowType=String(req.body?.workflowType||''),template=WORKFLOW_TEMPLATES[workflowType];
      if(!template)return res.status(400).json({error:'Choose a supported coordinated workflow.'});
      if(!workflowAccess(req,template))return res.status(403).json({error:'Access to every department in this coordinated workflow is required.'});
      const context=await buildVerifiedCompanyContext(db,req.user.company_id,{departments:req.user.departments||[],role:req.user.role});
      const signal=[...(context.threeDepartmentIntegration?.dependencySignals||[]),...(context.crossDepartment?.departmentSignals||[])].find(item=>item.id===template.sourceSignal);
      if(!signal||!template.departments.every(department=>(signal.departments||[]).includes(department)))return res.status(409).json({error:'The verified dependency signal is no longer active for every workflow department. Refresh company intelligence before proposing this workflow.'});
      const rationale=String(req.body?.rationale||'').trim().slice(0,2000);
      if(rationale.length<12)return res.status(400).json({error:'Add a short reason for coordinating these departments.'});
      const steps=template.steps.map(step=>({...step,evidence:step.evidence.filter(id=>context.evidence.some(item=>item.id===id))}));
      if(steps.some(step=>!step.evidence.length))return res.status(409).json({error:'Required evidence is unavailable for one or more workflow steps.'});
      const evidence=[...new Set(steps.flatMap(step=>step.evidence))];
      const workflowId=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('INSERT INTO business_workflows(id,company_id,workflow_type,title,rationale,source_signal,evidence_json,created_by) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)',
          [workflowId,req.user.company_id,workflowType,template.title,rationale,signal.id,JSON.stringify(evidence),req.user.id]);
        for(let index=0;index<steps.length;index++){
          const step=steps[index];
          await client.query('INSERT INTO business_workflow_steps(id,company_id,workflow_id,sequence_no,department,title,instructions,evidence_json) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)',
            [crypto.randomUUID(),req.user.company_id,workflowId,index+1,step.department,step.title,step.instructions,JSON.stringify(step.evidence)]);
        }
        await auditDepartment(client,req.user,'business_workflow_proposed',workflowId,{workflowType,sourceSignal:signal.id,departments:template.departments,evidence});
      });
      res.status(201).json({id:workflowId,status:'proposed',title:template.title,steps:steps.length,approvalRequired:true,message:'No work items have been created. An authorised cross-department approver must approve this workflow.'});
    }catch(error){console.error('[ai-workflow-propose]',error?.message||error);res.status(400).json({error:error.message||'Workflow could not be proposed.'});}
  });

  router.post('/ai/workflows/:id/reject',aiLimiter,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const workflow=(await client.query('SELECT * FROM business_workflows WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!workflow)return {status:404,error:'Workflow not found.'};
        const template=WORKFLOW_TEMPLATES[workflow.workflow_type];
        if(!template||!workflowAccess(req,template))return {status:403,error:'Access to every workflow department is required.'};
        if(workflow.status!=='proposed')return {status:409,error:'Only a proposed workflow can be rejected.'};
        await client.query("UPDATE business_workflows SET status='rejected',approved_by=$1,approved_at=now(),updated_at=now() WHERE id=$2 AND company_id=$3",[req.user.id,workflow.id,req.user.company_id]);
        await auditDepartment(client,req.user,'business_workflow_rejected',workflow.id,{workflowType:workflow.workflow_type});
        return {status:200,rejected:true};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch(error){res.status(500).json({error:'Workflow could not be rejected.'});}
  });

  router.post('/ai/workflows/:id/approve',aiLimiter,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const workflow=(await client.query('SELECT * FROM business_workflows WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!workflow)return {status:404,error:'Workflow not found.'};
        const template=WORKFLOW_TEMPLATES[workflow.workflow_type];
        if(!template||!workflowAccess(req,template))return {status:403,error:'Access to every workflow department is required.'};
        if(workflow.status!=='proposed')return {status:409,error:'Only a proposed workflow can be approved.'};
        let signalStillActive=false;
        if(workflow.source_signal==='sales_workforce_capacity'){
          const check=(await client.query(`SELECT
            EXISTS(SELECT 1 FROM sales_activities WHERE company_id=$1 AND status='open' AND due_at<now()) OR
            EXISTS(SELECT 1 FROM hr_requisitions WHERE company_id=$1 AND status='open') AS active`,[req.user.company_id])).rows[0];
          signalStillActive=Boolean(check?.active);
        }else if(workflow.source_signal==='finance_sales_quote_approvals'){
          const check=(await client.query("SELECT EXISTS(SELECT 1 FROM sales_quotes WHERE company_id=$1 AND status='pending_approval') AS active",[req.user.company_id])).rows[0];
          signalStillActive=Boolean(check?.active);
        }else if(workflow.source_signal==='finance_workforce_hiring'){
          const check=(await client.query("SELECT EXISTS(SELECT 1 FROM hr_requisitions WHERE company_id=$1 AND status='open' AND headcount>0) AS active",[req.user.company_id])).rows[0];
          signalStillActive=Boolean(check?.active);
        }else if(workflow.source_signal==='inventory_procurement_replenishment_review'){
          const today=new Date().toISOString().slice(0,10);
          const check=await client.query(`SELECT
            EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='inventory' AND record_type IN ('stock_item','stock_movement','replenishment') AND (status IN ('blocked','at_risk') OR (due_date<$2::date AND status NOT IN ('completed','cancelled')))) AS inventory_active,
            EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='procurement' AND record_type IN ('purchase_request','supplier_order') AND status NOT IN ('completed','cancelled')) AS procurement_active`,[req.user.company_id,today]);
          signalStillActive=Boolean(check.rows[0]?.inventory_active&&check.rows[0]?.procurement_active);
        }else if(workflow.source_signal==='customer_success_sales_followup_review'){
          const today=new Date().toISOString().slice(0,10);
          const check=await client.query(`SELECT
            EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='customer_success' AND record_type IN ('service_case','renewal') AND (status IN ('blocked','at_risk') OR (due_date<$2::date AND status NOT IN ('completed','cancelled')))) AS customer_active,
            (EXISTS(SELECT 1 FROM sales_activities WHERE company_id=$1 AND status='open' AND due_at<now()) OR EXISTS(SELECT 1 FROM sales_opportunities WHERE company_id=$1 AND stage NOT IN ('won','lost') AND updated_at<now()-interval '30 days')) AS sales_active`,[req.user.company_id,today]);
          signalStillActive=Boolean(check.rows[0]?.customer_active&&check.rows[0]?.sales_active);
        }else if(workflow.source_signal==='operations_workforce_capacity_review'){
          const today=new Date().toISOString().slice(0,10);
          const check=await client.query(`SELECT
            EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='operations' AND record_type IN ('operational_task','incident','process') AND (status IN ('blocked','at_risk') OR (due_date<$2::date AND status NOT IN ('completed','cancelled')))) AS operations_active,
            (EXISTS(SELECT 1 FROM hr_requisitions WHERE company_id=$1 AND status='open' AND headcount>0) OR EXISTS(SELECT 1 FROM hr_attendance WHERE company_id=$1 AND attendance_date=$2::date AND status IN ('absent','half_day')) OR EXISTS(SELECT 1 FROM hr_onboarding_tasks WHERE company_id=$1 AND status='blocked')) AS workforce_active`,[req.user.company_id,today]);
          signalStillActive=Boolean(check.rows[0]?.operations_active&&check.rows[0]?.workforce_active);
        }else if(workflow.source_signal==='risk_finance_control_review'){
          const check=await client.query(`SELECT EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='risk' AND record_type IN ('risk_register','exception','control') AND status NOT IN ('completed','cancelled')) AS active`,[req.user.company_id]);
          signalStillActive=Boolean(check.rows[0]?.active);
        }else if(workflow.source_signal==='strategy_execution_alignment_review'){
          const today=new Date().toISOString().slice(0,10);
          const check=await client.query(`SELECT
            EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='strategy' AND record_type IN ('strategic_goal','initiative','milestone') AND (status IN ('blocked','at_risk') OR (due_date<$2::date AND status NOT IN ('completed','cancelled')))) AS strategy_active,
            EXISTS(SELECT 1 FROM department_operational_records WHERE company_id=$1 AND department='operations' AND record_type IN ('operational_task','incident','process') AND status NOT IN ('completed','cancelled')) AS operations_active`,[req.user.company_id,today]);
          signalStillActive=Boolean(check.rows[0]?.strategy_active&&check.rows[0]?.operations_active);
        }
        if(!signalStillActive)return {status:409,error:'The source dependency is no longer active. Refresh intelligence and propose a new workflow.'};
        for(const department of template.departments)await enforceCompanyPolicy(client,req,{department,action:'workflow.approve',payload:{workflowType:workflow.workflow_type,status:'approved'},evidence:parseJsonArray(workflow.evidence_json)});
        const steps=(await client.query('SELECT * FROM business_workflow_steps WHERE workflow_id=$1 AND company_id=$2 ORDER BY sequence_no FOR UPDATE',[workflow.id,req.user.company_id])).rows;
        if(steps.length!==template.steps.length||steps.some((step,index)=>step.department!==template.steps[index].department))throw new Error('Workflow step integrity check failed.');
        const created=[];
        for(const step of steps){
          const workItemId=crypto.randomUUID();
          await client.query('INSERT INTO department_work_items(id,company_id,department,title,description,priority,status,created_by,updated_by,workflow_id) VALUES($1,$2,$3,$4,$5,$6,\'open\',$7,$7,$8)',
            [workItemId,req.user.company_id,step.department,step.title,step.instructions,'high',req.user.id,workflow.id]);
          await client.query("UPDATE business_workflow_steps SET status='open',work_item_id=$1,updated_at=now() WHERE id=$2 AND company_id=$3",[workItemId,step.id,req.user.company_id]);
          const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:step.department,eventType:'work_item_created',sourceId:workItemId,payload:{workItemId,workflowId:workflow.id,workflowTitle:workflow.title,stepId:step.id,department:step.department,title:step.title,origin:'approved_coordinated_workflow'}});
          created.push({stepId:step.id,workItemId,department:step.department,eventId:event?.eventId||null});
        }
        await client.query("UPDATE business_workflows SET status='in_progress',approved_by=$1,approved_at=now(),updated_at=now() WHERE id=$2 AND company_id=$3",[req.user.id,workflow.id,req.user.company_id]);
        await auditDepartment(client,req.user,'business_workflow_approved',workflow.id,{workflowType:workflow.workflow_type,createdSteps:created});
        return {status:200,approved:true,workflowId:workflow.id,created};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch(error){console.error('[ai-workflow-approve]',error?.message||error);res.status(400).json({error:error.message||'Workflow could not be approved.'});}
  });

  router.post('/ai/workflows/:id/steps/:stepId/status',aiLimiter,async(req,res)=>{
    try{
      const status=String(req.body?.status||''),statusNote=String(req.body?.statusNote||'').trim().slice(0,1000);
      if(!['open','in_progress','blocked'].includes(status))return res.status(400).json({error:'Choose Open, In progress or Blocked.'});
      if(status==='blocked'&&statusNote.length<10)return res.status(400).json({error:'Explain the blocker in at least 10 characters.'});
      const result=await db.transaction(async client=>{
        const workflow=(await client.query('SELECT id,status FROM business_workflows WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!workflow)return {status:404,error:'Workflow not found.'};
        if(!['in_progress','completed'].includes(workflow.status))return {status:409,error:'The workflow must be approved before its tasks can change.'};
        const step=(await client.query('SELECT * FROM business_workflow_steps WHERE id=$1 AND workflow_id=$2 AND company_id=$3 FOR UPDATE',[req.params.stepId,workflow.id,req.user.company_id])).rows[0];
        if(!step)return {status:404,error:'Workflow step not found.'};
        if(!hasDepartmentAccess(req.user.role,req.user.departments||[],step.department))return {status:403,error:'Access to the step department is required.'};
        if(!step.work_item_id)return {status:409,error:'This workflow step has no approved work item.'};
        const updated=await client.query('UPDATE department_work_items SET status=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4 AND department=$5 AND workflow_id=$6 RETURNING id,status,updated_at',[status,req.user.id,step.work_item_id,req.user.company_id,step.department,workflow.id]);
        if(!updated.rowCount)return {status:409,error:'The linked department work item could not be found.'};
        const persisted=(await client.query('SELECT id,status,updated_at FROM department_work_items WHERE id=$1 AND company_id=$2 AND department=$3',[step.work_item_id,req.user.company_id,step.department])).rows[0];
        if(!persisted||persisted.status!==status)throw new Error('The workflow task status could not be re-read and verified.');
        await client.query('UPDATE business_workflow_steps SET status=$1,status_note=$2,completed_by=NULL,completed_at=NULL,verified_at=NULL,verification_json=NULL,updated_at=now() WHERE id=$3 AND company_id=$4',[status,status==='blocked'?statusNote:null,step.id,req.user.company_id]);
        const progress=(await client.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status='verified')::int AS verified FROM business_workflow_steps WHERE workflow_id=$1 AND company_id=$2",[workflow.id,req.user.company_id])).rows[0]||{};
        const verification={method:'workflow_reopened_or_progress_updated',verifiedSteps:Number(progress.verified),totalSteps:Number(progress.total),checkedAt:new Date().toISOString(),changedStepId:step.id};
        await client.query("UPDATE business_workflows SET status='in_progress',completed_at=NULL,verification_json=$1::jsonb,updated_at=now() WHERE id=$2 AND company_id=$3",[JSON.stringify(verification),workflow.id,req.user.company_id]);
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:step.department,eventType:'work_item_status_changed',sourceId:persisted.id+':'+status+':'+String(persisted.updated_at),payload:{workItemId:persisted.id,workflowId:workflow.id,stepId:step.id,status,origin:'workflow_step_status_update'}});
        await auditDepartment(client,req.user,'business_workflow_step_status_changed',step.id,{workflowId:workflow.id,workItemId:persisted.id,status,statusNote:status==='blocked'?statusNote:null,departmentEventId:event?.eventId||null});
        return {status:200,updated:true,stepStatus:status,workflowStatus:'in_progress'};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch(error){console.error('[ai-workflow-step-status]',error?.message||error);res.status(500).json({error:'Workflow step status could not be updated.'});}
  });

  router.post('/ai/workflows/:id/steps/:stepId/complete',aiLimiter,async(req,res)=>{
    try{
      const completionNote=String(req.body?.completionNote||'').trim().slice(0,1200);
      if(completionNote.length<10)return res.status(400).json({error:'Add a completion note of at least 10 characters.'});
      const result=await db.transaction(async client=>{
        const workflow=(await client.query('SELECT id,workflow_type,status FROM business_workflows WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!workflow)return {status:404,error:'Workflow not found.'};
        if(!['in_progress','completed'].includes(workflow.status))return {status:409,error:'The workflow must be approved before its steps can be completed.'};
        const step=(await client.query('SELECT * FROM business_workflow_steps WHERE id=$1 AND workflow_id=$2 AND company_id=$3 FOR UPDATE',[req.params.stepId,workflow.id,req.user.company_id])).rows[0];
        if(!step)return {status:404,error:'Workflow step not found.'};
        if(!hasDepartmentAccess(req.user.role,req.user.departments||[],step.department))return {status:403,error:'Access to the step department is required.'};
        if(!step.work_item_id)return {status:409,error:'This workflow step has no approved work item.'};
        if(step.status==='verified')return {status:200,alreadyVerified:true,workflowStatus:workflow.status};
        if(['pending','cancelled'].includes(step.status))return {status:409,error:'This workflow step is not eligible for completion.'};
        await enforceCompanyPolicy(client,req,{department:step.department,action:'workflow.step.complete',payload:{status:'completed'},evidence:parseJsonArray(step.evidence_json)});
        const updated=await client.query("UPDATE department_work_items SET status='completed',updated_by=$1,updated_at=now() WHERE id=$2 AND company_id=$3 AND department=$4 AND workflow_id=$5 RETURNING id,title,status,updated_at",[req.user.id,step.work_item_id,req.user.company_id,step.department,workflow.id]);
        if(!updated.rowCount)return {status:409,error:'The linked department work item could not be found.'};
        const persisted=(await client.query('SELECT id,title,status,updated_at FROM department_work_items WHERE id=$1 AND company_id=$2 AND department=$3',[step.work_item_id,req.user.company_id,step.department])).rows[0];
        if(!persisted||persisted.status!=='completed')throw new Error('The completed work item could not be re-read and verified.');
        const proof={method:'persisted_work_item_plus_owner_attestation',completionNote,completedBy:req.user.id,completedAt:persisted.updated_at,workItemId:persisted.id,workItemTitle:persisted.title,workItemStatus:persisted.status};
        await client.query("UPDATE business_workflow_steps SET status='verified',completed_by=$1,completed_at=$2,verified_at=now(),verification_json=$3::jsonb,updated_at=now() WHERE id=$4 AND company_id=$5",[req.user.id,persisted.updated_at,JSON.stringify(proof),step.id,req.user.company_id]);
        const attemptNo=Math.max(1,Number(step.attempt_count||0));
        await client.query("INSERT INTO business_workflow_step_attempts(id,company_id,workflow_id,step_id,attempt_no,status,input_evidence_json,output_evidence_json,started_at,finished_at) VALUES($1,$2,$3,$4,$5,'verified',$6::jsonb,$7::jsonb,COALESCE($8,now()),now()) ON CONFLICT(step_id,attempt_no) DO UPDATE SET status='verified',output_evidence_json=excluded.output_evidence_json,finished_at=now()",
          [crypto.randomUUID(),req.user.company_id,workflow.id,step.id,attemptNo,JSON.stringify(parseJsonArray(step.evidence_json)),JSON.stringify([persisted.id,'owner_attestation']),step.last_attempt_at||null]);
        await client.query('UPDATE business_workflow_steps SET attempt_count=GREATEST(attempt_count,$1),last_attempt_at=now(),next_attempt_at=NULL,last_error_code=NULL WHERE id=$2 AND company_id=$3',[attemptNo,step.id,req.user.company_id]);
        const progress=(await client.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status='verified')::int AS verified FROM business_workflow_steps WHERE workflow_id=$1 AND company_id=$2",[workflow.id,req.user.company_id])).rows[0]||{};
        const complete=Number(progress.total)>0&&Number(progress.total)===Number(progress.verified);
        const verification={method:'persisted_work_items_plus_owner_attestations',verifiedSteps:Number(progress.verified),totalSteps:Number(progress.total),checkedAt:new Date().toISOString(),triggeredByStepId:step.id};
        await client.query('UPDATE business_workflows SET status=$1,completed_at=CASE WHEN $1=\'completed\' THEN COALESCE(completed_at,now()) ELSE NULL END,verification_json=$2::jsonb,updated_at=now() WHERE id=$3 AND company_id=$4',[complete?'completed':'in_progress',JSON.stringify(verification),workflow.id,req.user.company_id]);
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:step.department,eventType:'work_item_status_changed',sourceId:persisted.id+':completed:'+String(persisted.updated_at),payload:{workItemId:persisted.id,workflowId:workflow.id,stepId:step.id,status:'completed',origin:'workflow_step_completion'}});
        await auditDepartment(client,req.user,'business_workflow_step_verified',step.id,{workflowId:workflow.id,workItemId:persisted.id,department:step.department,completionNote,verification,departmentEventId:event?.eventId||null});
        return {status:200,verified:true,workflowId:workflow.id,stepId:step.id,workflowStatus:complete?'completed':'in_progress',verification};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch(error){console.error('[ai-workflow-step-complete]',error?.message||error);res.status(500).json({error:'Workflow step could not be completed and verified.'});}
  });

  router.post('/ai/workflows/:id/steps/:stepId/retry',aiLimiter,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const workflow=(await client.query('SELECT id,status FROM business_workflows WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!workflow)return {status:404,error:'Workflow not found.'};
        if(!['in_progress','failed'].includes(workflow.status))return {status:409,error:'Only an active or failed workflow can retry a step.'};
        const step=(await client.query('SELECT * FROM business_workflow_steps WHERE id=$1 AND workflow_id=$2 AND company_id=$3 FOR UPDATE',[req.params.stepId,workflow.id,req.user.company_id])).rows[0];
        if(!step)return {status:404,error:'Workflow step not found.'};
        if(!hasDepartmentAccess(req.user.role,req.user.departments||[],step.department))return {status:403,error:'Access to the step department is required.'};
        if(!step.work_item_id||step.status!=='blocked')return {status:409,error:'Only a blocked linked workflow step can be retried.'};
        const nextAttempt=Number(step.attempt_count||0)+1;
        if(nextAttempt>Number(step.max_attempts||3))return {status:409,error:'The maximum retry count has been reached. Escalation is required.'};
        await enforceCompanyPolicy(client,req,{department:step.department,action:'workflow.step.retry',payload:{status:'open',attempt:nextAttempt},evidence:parseJsonArray(step.evidence_json)});
        await client.query("UPDATE department_work_items SET status='open',updated_by=$1,updated_at=now() WHERE id=$2 AND company_id=$3 AND department=$4 AND status='blocked'",[req.user.id,step.work_item_id,req.user.company_id,step.department]);
        await client.query("INSERT INTO business_workflow_step_attempts(id,company_id,workflow_id,step_id,attempt_no,status,input_evidence_json) VALUES($1,$2,$3,$4,$5,'started',$6::jsonb)",[crypto.randomUUID(),req.user.company_id,workflow.id,step.id,nextAttempt,JSON.stringify(parseJsonArray(step.evidence_json))]);
        await client.query("UPDATE business_workflow_steps SET status='open',attempt_count=$1,last_attempt_at=now(),next_attempt_at=NULL,last_error_code=NULL,verification_json=NULL,completed_by=NULL,completed_at=NULL,verified_at=NULL,updated_at=now() WHERE id=$2 AND company_id=$3",[nextAttempt,step.id,req.user.company_id]);
        await auditDepartment(client,req.user,'business_workflow_step_retry_started',step.id,{workflowId:workflow.id,attempt:nextAttempt});
        return {status:200,retried:true,attempt:nextAttempt};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||500).json({error:error.message||'Workflow step retry could not be started.'});}
  });

  router.post('/ai/workflows/:id/verify',aiLimiter,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const workflow=(await client.query('SELECT * FROM business_workflows WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!workflow)return {status:404,error:'Workflow not found.'};
        const template=WORKFLOW_TEMPLATES[workflow.workflow_type];
        if(!template||!workflowAccess(req,template))return {status:403,error:'Access to every workflow department is required.'};
        if(!['in_progress','completed'].includes(workflow.status))return {status:409,error:'Only an approved workflow can be verified.'};
        const steps=(await client.query(`SELECT s.*,w.status AS work_item_status,w.title AS work_item_title,w.updated_at AS work_item_updated_at
          FROM business_workflow_steps s LEFT JOIN department_work_items w ON w.id=s.work_item_id AND w.company_id=s.company_id AND w.department=s.department
          WHERE s.workflow_id=$1 AND s.company_id=$2 ORDER BY s.sequence_no FOR UPDATE OF s`,[workflow.id,req.user.company_id])).rows;
        const verified=[];
        for(const step of steps){
          const attestation=step.verification_json&&typeof step.verification_json==='object'?step.verification_json:{};
          const complete=step.work_item_id&&step.work_item_status==='completed'&&String(attestation.completionNote||'').trim().length>=10;
          if(complete){
            const proof={method:'persisted_work_item_plus_owner_attestation',workItemId:step.work_item_id,workItemTitle:step.work_item_title,workItemStatus:step.work_item_status,completionNote:attestation.completionNote,completedBy:step.completed_by,completedAt:step.completed_at,checkedAt:new Date().toISOString()};
            await client.query("UPDATE business_workflow_steps SET status='verified',verified_at=COALESCE(verified_at,now()),verification_json=$1::jsonb,updated_at=now() WHERE id=$2 AND company_id=$3",[JSON.stringify(proof),step.id,req.user.company_id]);
            verified.push({stepId:step.id,verified:true});
          }else{
            await client.query("UPDATE business_workflow_steps SET status=CASE WHEN $1='blocked' THEN 'blocked' WHEN $1='in_progress' THEN 'in_progress' WHEN $1='completed' THEN 'completed' ELSE 'open' END,verification_json=NULL,completed_by=NULL,completed_at=NULL,verified_at=NULL,updated_at=now() WHERE id=$2 AND company_id=$3",[step.work_item_status||'open',step.id,req.user.company_id]);
            verified.push({stepId:step.id,verified:false,workItemStatus:step.work_item_status||'missing'});
          }
        }
        const complete=verified.length===steps.length&&verified.length>0&&verified.every(item=>item.verified);
        const verification={method:'all_work_items_persisted_as_completed_with_owner_attestations',verifiedSteps:verified.filter(item=>item.verified).length,totalSteps:steps.length,checkedAt:new Date().toISOString(),steps:verified};
        await client.query('UPDATE business_workflows SET status=$1,completed_at=CASE WHEN $1=\'completed\' THEN COALESCE(completed_at,now()) ELSE NULL END,verification_json=$2::jsonb,updated_at=now() WHERE id=$3 AND company_id=$4',[complete?'completed':'in_progress',JSON.stringify(verification),workflow.id,req.user.company_id]);
        await auditDepartment(client,req.user,complete?'business_workflow_completed':'business_workflow_verification_checked',workflow.id,verification);
        return {status:200,completed:complete,verification};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch(error){console.error('[ai-workflow-verify]',error?.message||error);res.status(500).json({error:'Workflow outcome could not be verified.'});}
  });

  router.get('/ai/actions',aiLimiter,async(req,res)=>{
    try { const rows=await db.query('SELECT id,action_type,payload_json,evidence_json,rationale,status,created_at,approved_at,executed_at,outcome_json FROM ai_action_proposals WHERE company_id=$1 ORDER BY created_at DESC LIMIT 100',[req.user.company_id]);res.json({actions:rows.rows}); }
    catch { res.status(500).json({error:'AI action proposals could not be loaded.'}); }
  });
  router.post('/ai/actions',aiLimiter,async(req,res)=>{
    try {
      const actionType=String(req.body?.actionType||''),payload=normalizeActionPayload(actionType,req.body?.payload||{}),department=actionDepartment(actionType,payload),rationale=String(req.body?.rationale||'').trim().slice(0,1200);
      if(!department||!hasDepartmentAccess(req.user.role,req.user.departments||[],department))return res.status(403).json({error:'You are not authorized for this action department.'});
      if(!rationale)return res.status(400).json({error:'Provide the recommendation rationale.'});
      const companyId=req.user.company_id;
      if(actionType==='sales.set_next_action'&&!(await db.query('SELECT id FROM sales_opportunities WHERE id=$1 AND company_id=$2',[payload.opportunityId,companyId])).rowCount)return res.status(404).json({error:'Sales opportunity not found in this company.'});
      if(actionType==='finance.prepare_supplier_payment'){
        const bill=(await db.query(`SELECT r.journal_entry_id,r.party_key,r.external_reference,
          COALESCE((SELECT SUM(l.credit_minor-l.debit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='2000'),0) AS original_minor,
          COALESCE((SELECT SUM(s.amount_minor) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='supplier_payment'),0) AS settled_minor,
          COALESCE((SELECT SUM(a.amount_minor) FROM ledger_supplier_advance_applications a WHERE a.bill_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor
          FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
          WHERE r.company_id=$1 AND r.source_type='supplier_bill' AND r.journal_entry_id=$2`,[companyId,payload.billJournalEntryId])).rows[0];
        if(!bill)return res.status(404).json({error:'Supplier bill was not found in this company.'});
        const reserved=Number((await db.query("SELECT COALESCE(SUM(amount_minor),0) AS amount FROM finance_payment_intents WHERE company_id=$1 AND bill_journal_entry_id=$2 AND status IN ('awaiting_bank_execution','payment_sent')",[companyId,payload.billJournalEntryId])).rows[0]?.amount||0);
        const outstanding=remainingSupplierBillMinor({originalMinor:bill.original_minor,settledMinor:bill.settled_minor,advanceMinor:bill.advance_minor,reservedMinor:reserved});
        try{validateSupplierPaymentAmount(payload.amountMinor,outstanding);}catch(error){return res.status(409).json({error:error.message});}
      }
      if(actionType==='workforce.review_leave_request'&&!(await db.query("SELECT id FROM hr_leave_requests WHERE id=$1 AND company_id=$2 AND status='pending'",[payload.leaveRequestId,companyId])).rowCount)return res.status(404).json({error:'Pending leave request not found in this company.'});
      if(actionType==='department.update_work_item'&&!(await db.query('SELECT id FROM department_work_items WHERE id=$1 AND company_id=$2 AND department=$3',[payload.workItemId,companyId,payload.department])).rowCount)return res.status(404).json({error:'Department work item not found in this company.'});
      if(actionType==='department.update_record'&&!(await db.query('SELECT id FROM department_operational_records WHERE id=$1 AND company_id=$2 AND department=$3',[payload.recordId,companyId,payload.department])).rowCount)return res.status(404).json({error:'Department operational record not found in this company.'});
      const context=await buildVerifiedCompanyContext(db,companyId,{departments:req.user.departments||[],role:req.user.role});
      const allowedEvidence={sales:['sales','events','department_work_items'],finance:['ledger','cash_forecast','monitor','events','department_work_items'],workforce:['workforce','events','department_work_items'],inventory:['department_records','events','department_work_items'],procurement:['department_records','events','department_work_items'],customer_success:['department_records','events','department_work_items'],operations:['department_records','events','department_work_items'],risk:['department_records','monitor','events','department_work_items'],strategy:['department_records','events','department_work_items']}[department]||[];
      const requestedEvidence=Array.isArray(req.body?.evidenceIds)?req.body.evidenceIds:allowedEvidence;
      const evidence=requestedEvidence.filter(id=>allowedEvidence.includes(id)&&context.evidence.some(item=>item.id===id));
      if(!evidence.length)return res.status(400).json({error:'At least one verified evidence source is required.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('INSERT INTO ai_action_proposals(id,company_id,created_by,action_type,payload_json,evidence_json,rationale) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)',[id,companyId,req.user.id,actionType,JSON.stringify(payload),JSON.stringify(evidence),rationale]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[companyId,req.user.id,'ai_action_proposed',id,JSON.stringify({actionType,department,evidence})]);
      });
      res.status(201).json({id,status:'pending_approval',department,message:'No action has been executed. An authorised user must approve it.'});
    } catch(error) { res.status(400).json({error:error.message||'AI action proposal could not be created.'}); }
  });
  router.post('/ai/actions/:id/reject',aiLimiter,async(req,res)=>{
    try { const result=await db.transaction(async client=>{
      const row=(await client.query('SELECT id,action_type,payload_json,status FROM ai_action_proposals WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return {status:404,error:'Action proposal not found.'}; if(row.status!=='pending')return {status:409,error:'Only a pending action can be rejected.'};
      const department=actionDepartment(row.action_type,row.payload_json);
      if(!hasDepartmentAccess(req.user.role,req.user.departments||[],department))return {status:403,error:'Approval permission for this department is required.'};
      await client.query("UPDATE ai_action_proposals SET status='rejected',approved_by=$1,approved_at=now() WHERE id=$2 AND company_id=$3",[req.user.id,row.id,req.user.company_id]);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'ai_action_rejected',row.id,JSON.stringify({department})]); return {status:200,rejected:true};
    }); if(result.error)return res.status(result.status).json({error:result.error});res.json(result); } catch { res.status(500).json({error:'Action proposal could not be rejected.'}); }
  });
  router.post('/ai/actions/:id/approve',aiLimiter,async(req,res)=>{
    try { const result=await db.transaction(async client=>{
      const row=(await client.query('SELECT * FROM ai_action_proposals WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
      if(!row)return {status:404,error:'Action proposal not found.'}; if(row.status!=='pending')return {status:409,error:'Only a pending action can be approved.'};
      const payload=normalizeActionPayload(row.action_type,row.payload_json),department=actionDepartment(row.action_type,payload);
      await enforceCompanyPolicy(client,req,{department,action:'ai_action.'+row.action_type,payload,evidence:parseJsonArray(row.evidence_json)});
      if(!['admin','developer'].includes(req.user.role)&&!(req.user.departments||[]).includes(department))return {status:403,error:'Approval permission for this department is required.'};
      let outcome={verified:false,department,actionType:row.action_type,verifiedAt:new Date().toISOString()};
      if(row.action_type==='sales.set_next_action'){
        const updated=await client.query('UPDATE sales_opportunities SET next_action=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4 RETURNING id,next_action,updated_at',[payload.nextAction,req.user.id,payload.opportunityId,req.user.company_id]);
        if(!updated.rowCount)throw new Error('The target sales opportunity no longer exists.');
        const verified=(await client.query('SELECT id,next_action FROM sales_opportunities WHERE id=$1 AND company_id=$2',[payload.opportunityId,req.user.company_id])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.next_action===payload.nextAction),entityId:payload.opportunityId,field:'next_action',value:verified?.next_action||null};
        if(!outcome.verified)throw new Error('Sales action execution could not be verified.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'sales',eventType:'opportunity_updated',sourceId:payload.opportunityId,payload:{opportunityId:payload.opportunityId,changedField:'next_action',nextAction:payload.nextAction,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='finance.set_budget_target'){
        const company=(await client.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
        if(!company)throw new Error('Company accounting currency was not found.');
        const amountMinor=toMinorUnits(payload.targetAmount,company.base_currency||'INR'),budgetId=crypto.randomUUID();
        await client.query(`INSERT INTO company_budgets(id,company_id,metric,label,target_minor,period_start,period_end)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(company_id,metric,period_start,period_end)
          DO UPDATE SET label=excluded.label,target_minor=excluded.target_minor,updated_at=now()`,
          [budgetId,req.user.company_id,payload.metric,payload.label,amountMinor,payload.periodStart,payload.periodEnd]);
        const verified=(await client.query('SELECT id,metric,label,target_minor,period_start,period_end FROM company_budgets WHERE company_id=$1 AND metric=$2 AND period_start=$3 AND period_end=$4',[req.user.company_id,payload.metric,payload.periodStart,payload.periodEnd])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&Number(verified.target_minor)===Number(amountMinor)),entityId:verified?.id||null,value:verified||null};
        if(!outcome.verified)throw new Error('Finance budget target could not be verified after saving.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'finance',eventType:'budget_target_updated',sourceId:verified.id,payload:{metric:payload.metric,label:payload.label,periodStart:payload.periodStart,periodEnd:payload.periodEnd,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='finance.prepare_supplier_payment'){
        const bill=(await client.query(`SELECT r.journal_entry_id,r.party_key,r.external_reference,
          COALESCE((SELECT SUM(l.credit_minor-l.debit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='2000'),0) AS original_minor,
          COALESCE((SELECT SUM(s.amount_minor) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='supplier_payment'),0) AS settled_minor,
          COALESCE((SELECT SUM(a.amount_minor) FROM ledger_supplier_advance_applications a WHERE a.bill_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor
          FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
          WHERE r.company_id=$1 AND r.source_type='supplier_bill' AND r.journal_entry_id=$2 FOR UPDATE OF e`,[req.user.company_id,payload.billJournalEntryId])).rows[0];
        if(!bill)throw new Error('Supplier bill was not found in this company.');
        const reserved=Number((await client.query("SELECT COALESCE(SUM(amount_minor),0) AS amount FROM finance_payment_intents WHERE company_id=$1 AND bill_journal_entry_id=$2 AND status IN ('awaiting_bank_execution','payment_sent')",[req.user.company_id,payload.billJournalEntryId])).rows[0]?.amount||0);
        const outstanding=remainingSupplierBillMinor({originalMinor:bill.original_minor,settledMinor:bill.settled_minor,advanceMinor:bill.advance_minor,reservedMinor:reserved});
        validateSupplierPaymentAmount(payload.amountMinor,outstanding);
        const company=(await client.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
        const intentId=crypto.randomUUID(),outcomeDetails={verified:true,status:'awaiting_bank_execution',externalTransferSent:false,amountMinor:payload.amountMinor,currency:company?.base_currency||'INR',billJournalEntryId:payload.billJournalEntryId,supplier:bill.party_key,reference:bill.external_reference,executionDate:payload.executionDate};
        await client.query(`INSERT INTO finance_payment_intents(id,company_id,bill_journal_entry_id,supplier_party_key,supplier_reference,amount_minor,currency,execution_date,status,created_by,approved_by,outcome_json)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,'awaiting_bank_execution',$9,$9,$10::jsonb)`,
          [intentId,req.user.company_id,payload.billJournalEntryId,bill.party_key,bill.external_reference,payload.amountMinor,company?.base_currency||'INR',payload.executionDate,row.created_by,JSON.stringify(outcomeDetails)]);
        const verified=(await client.query("SELECT id,status,amount_minor,currency FROM finance_payment_intents WHERE id=$1 AND company_id=$2",[intentId,req.user.company_id])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.status==='awaiting_bank_execution'&&Number(verified.amount_minor)===payload.amountMinor),entityId:intentId,value:outcomeDetails};
        if(!outcome.verified)throw new Error('Payment instruction could not be verified after saving.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'finance',eventType:'supplier_payment_instruction_approved',sourceId:intentId,payload:{paymentIntentId:intentId,billJournalEntryId:payload.billJournalEntryId,amountMinor:payload.amountMinor,currency:company?.base_currency||'INR',status:'awaiting_bank_execution',externalTransferSent:false}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='workforce.review_leave_request'){
        const updated=await client.query("UPDATE hr_leave_requests SET status=$1,reviewed_by=$2,reviewed_at=now() WHERE id=$3 AND company_id=$4 AND status='pending' RETURNING employee_id,leave_type,start_date,end_date,status",[payload.decision,req.user.id,payload.leaveRequestId,req.user.company_id]);
        if(!updated.rowCount)throw new Error('The leave request is no longer pending or does not exist in this company.');
        const verified=(await client.query('SELECT status FROM hr_leave_requests WHERE id=$1 AND company_id=$2',[payload.leaveRequestId,req.user.company_id])).rows[0];
        outcome={...outcome,verified:verified?.status===payload.decision,entityId:payload.leaveRequestId,value:verified?.status||null};
        if(!outcome.verified)throw new Error('HR leave decision could not be verified.');
        const item=updated.rows[0],event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'leave_'+payload.decision,sourceId:payload.leaveRequestId+':'+payload.decision,payload:{leaveRequestId:payload.leaveRequestId,employeeId:item.employee_id,leaveType:item.leave_type,startDate:item.start_date,endDate:item.end_date,status:payload.decision,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='department.create_work_item'){
        const workItemId=crypto.randomUUID();
        await client.query('INSERT INTO department_work_items(id,company_id,department,title,description,priority,status,due_date,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,\'open\',$7,$8,$8)',[workItemId,req.user.company_id,payload.department,payload.title,payload.description,payload.priority,payload.dueDate,req.user.id]);
        const verified=(await client.query('SELECT id,department,title,status FROM department_work_items WHERE id=$1 AND company_id=$2',[workItemId,req.user.company_id])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.title===payload.title&&verified.status==='open'),entityId:workItemId,value:verified||null};
        if(!outcome.verified)throw new Error('Department work item creation could not be verified.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:payload.department,eventType:'work_item_created',sourceId:workItemId,payload:{workItemId,title:payload.title,priority:payload.priority,dueDate:payload.dueDate,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='department.update_work_item'){
        const linkedStep=(await client.query(`SELECT s.id,s.workflow_id FROM business_workflow_steps s
          JOIN department_work_items w ON w.id=s.work_item_id AND w.company_id=s.company_id
          WHERE w.id=$1 AND w.company_id=$2 AND w.department=$3 FOR UPDATE OF s`,[payload.workItemId,req.user.company_id,payload.department])).rows[0]||null;
        if(linkedStep&&payload.status==='completed'&&payload.completionNote.length<10)throw new Error('Add a completion note of at least 10 characters so the workflow outcome can be verified.');
        const updated=await client.query('UPDATE department_work_items SET status=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4 AND department=$5 RETURNING id,title,status,updated_at',[payload.status,req.user.id,payload.workItemId,req.user.company_id,payload.department]);
        if(!updated.rowCount)throw new Error('Department work item not found in this company.');
        const verified=(await client.query('SELECT id,title,status,updated_at FROM department_work_items WHERE id=$1 AND company_id=$2 AND department=$3',[payload.workItemId,req.user.company_id,payload.department])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.status===payload.status),entityId:payload.workItemId,value:verified||null};
        if(!outcome.verified)throw new Error('Department work item update could not be verified.');
        if(linkedStep){
          if(payload.status==='completed'){
            const proof={method:'persisted_work_item_plus_owner_attestation',completionNote:payload.completionNote,completedBy:req.user.id,completedAt:verified.updated_at,workItemId:verified.id,workItemTitle:verified.title,workItemStatus:verified.status};
            await client.query("UPDATE business_workflow_steps SET status='verified',completed_by=$1,completed_at=$2,verified_at=now(),verification_json=$3::jsonb,updated_at=now() WHERE id=$4 AND company_id=$5",[req.user.id,verified.updated_at,JSON.stringify(proof),linkedStep.id,req.user.company_id]);
          }else{
            const stepStatus=payload.status==='cancelled'?'cancelled':payload.status;
            await client.query('UPDATE business_workflow_steps SET status=$1,completed_by=NULL,completed_at=NULL,verified_at=NULL,verification_json=NULL,updated_at=now() WHERE id=$2 AND company_id=$3',[stepStatus,linkedStep.id,req.user.company_id]);
          }
          const progress=(await client.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status='verified')::int AS verified FROM business_workflow_steps WHERE workflow_id=$1 AND company_id=$2",[linkedStep.workflow_id,req.user.company_id])).rows[0]||{};
          const workflowComplete=Number(progress.total)>0&&Number(progress.total)===Number(progress.verified);
          const workflowVerification={method:'persisted_work_items_plus_owner_attestations',verifiedSteps:Number(progress.verified),totalSteps:Number(progress.total),checkedAt:new Date().toISOString(),triggeredByWorkItemId:verified.id};
          await client.query('UPDATE business_workflows SET status=$1,completed_at=CASE WHEN $1=\'completed\' THEN COALESCE(completed_at,now()) ELSE NULL END,verification_json=$2::jsonb,updated_at=now() WHERE id=$3 AND company_id=$4',[workflowComplete?'completed':'in_progress',JSON.stringify(workflowVerification),linkedStep.workflow_id,req.user.company_id]);
          await auditDepartment(client,req.user,payload.status==='completed'?'business_workflow_step_verified':'business_workflow_step_updated',linkedStep.id,{workflowId:linkedStep.workflow_id,workItemId:verified.id,status:payload.status,completionNote:payload.status==='completed'?payload.completionNote:null,workflowComplete,verification:workflowVerification});
          outcome.workflow={id:linkedStep.workflow_id,status:workflowComplete?'completed':'in_progress',stepVerified:payload.status==='completed'};
        }
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:payload.department,eventType:'work_item_status_changed',sourceId:payload.workItemId+':'+payload.status+':'+String(verified.updated_at),payload:{workItemId:payload.workItemId,status:payload.status,workflowId:linkedStep?.workflow_id||null,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='department.create_record'){
        const recordId=crypto.randomUUID();
        await client.query(`INSERT INTO department_operational_records(id,company_id,department,record_type,title,status,owner_reference,amount_minor,currency,due_date,details_json,created_by,updated_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$12)`,
          [recordId,req.user.company_id,payload.department,payload.recordType,payload.title,payload.status,payload.ownerReference,payload.amountMinor,payload.currency,payload.dueDate,JSON.stringify(payload.details),req.user.id]);
        const verified=(await client.query('SELECT id,department,record_type,title,status FROM department_operational_records WHERE id=$1 AND company_id=$2',[recordId,req.user.company_id])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.title===payload.title&&verified.record_type===payload.recordType),entityId:recordId,value:verified||null};
        if(!outcome.verified)throw new Error('Department operational record creation could not be verified.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:payload.department,eventType:'operational_record_created',sourceId:recordId,payload:{recordId,recordType:payload.recordType,title:payload.title,status:payload.status,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else if(row.action_type==='department.update_record'){
        const updated=await client.query('UPDATE department_operational_records SET status=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4 AND department=$5 RETURNING id,department,record_type,title,status',[payload.status,req.user.id,payload.recordId,req.user.company_id,payload.department]);
        if(!updated.rowCount)throw new Error('Department operational record not found in this company.');
        const verified=(await client.query('SELECT id,department,record_type,title,status FROM department_operational_records WHERE id=$1 AND company_id=$2 AND department=$3',[payload.recordId,req.user.company_id,payload.department])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.status===payload.status),entityId:payload.recordId,value:verified||null};
        if(!outcome.verified)throw new Error('Department operational record update could not be verified.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:payload.department,eventType:'operational_record_status_changed',sourceId:payload.recordId+':'+payload.status,payload:{recordId:payload.recordId,recordType:verified.record_type,status:payload.status,origin:'approved_ai_action'}});
        outcome.departmentEventId=event?.eventId||null;
      } else throw new Error('This approved action has no execution handler.');
      if(!outcome.verified)throw new Error('Action outcome verification failed.');
      await client.query("UPDATE ai_action_proposals SET status='executed',approved_by=$1,approved_at=now(),executed_at=now(),outcome_json=$2::jsonb WHERE id=$3 AND company_id=$4",[req.user.id,JSON.stringify(outcome),row.id,req.user.company_id]);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'ai_action_executed',row.id,JSON.stringify(outcome)]);
      return {status:200,executed:true,outcome};
    }); if(result.error)return res.status(result.status).json({error:result.error});res.json(result); } catch(error) { res.status(400).json({error:error.message||'Approved action could not be executed.'}); }
  });
  router.post('/ai/ask',aiLimiter,async(req,res)=>{
    try {
      const question=String(req.body?.question||'').trim(); if(!question||question.length>1500)return res.status(400).json({error:'Enter a question up to 1,500 characters.'});
      const context=await buildVerifiedCompanyContext(db,req.user.company_id,{departments:req.user.departments||[],role:req.user.role}),companyId=req.user.company_id;
      await db.query('INSERT INTO ai_conversations(company_id,role,content) VALUES($1,$2,$3)',[companyId,'user',question]);
      const analysis=await runReliableAiAnalysis(openai,context,question);
      const {answer,provider,model}=analysis;
      await db.query('INSERT INTO ai_conversations(company_id,role,content) VALUES($1,$2,$3)',[companyId,'assistant',answer]);
      res.json({answer,provider,model,failureReason:analysis.failureReason||null,evidence:context.evidence,contextAsOf:context.company.asOf});
    } catch(error) { console.error('BUSINEST AI error:',error?.message||error);res.status(500).json({error:'BUSINEST could not assemble verified company intelligence. No action was taken.'}); }
  });
  router.get('/ai/history',async(req,res)=>{ const rows=(await db.query('SELECT role,content,created_at FROM ai_conversations WHERE company_id=$1 ORDER BY id DESC LIMIT 50',[req.user.company_id])).rows.reverse();res.json({messages:rows}); });

  // Additional tenant-scoped Sales and HR operational resources.
  const resourceConfigs={
    sales:{
      leads:{table:'sales_leads',columns:{fullName:'full_name',companyName:'company_name',email:'email',phone:'phone',source:'source',ownerEmail:'owner_email',notes:'notes'},required:['fullName','companyName'],event:'sales_lead_created'},
      accounts:{table:'sales_accounts',columns:{name:'name',industry:'industry',website:'website',billingEmail:'billing_email',phone:'phone',ownerEmail:'owner_email',status:'status',notes:'notes'},required:['name'],event:'sales_account_created'},
      contacts:{table:'sales_contacts',columns:{accountId:'account_id',fullName:'full_name',email:'email',phone:'phone',jobTitle:'job_title',isPrimary:'is_primary'},required:['accountId','fullName'],event:'sales_contact_created'},
      activities:{table:'sales_activities',columns:{activityType:'activity_type',subject:'subject',details:'details',accountId:'account_id',opportunityId:'opportunity_id',leadId:'lead_id',ownerEmail:'owner_email',dueAt:'due_at'},required:['activityType','subject'],event:'sales_activity_created'},
      quotes:{table:'sales_quotes',columns:{opportunityId:'opportunity_id',quoteNumber:'quote_number',status:'status',currency:'currency',subtotalMinor:'subtotal_minor',taxMinor:'tax_minor',totalMinor:'total_minor',validUntil:'valid_until',lineItems:'line_items'},required:['opportunityId','quoteNumber','currency','subtotalMinor','totalMinor'],event:'sales_quote_created'},
      targets:{table:'sales_targets',columns:{ownerEmail:'owner_email',periodStart:'period_start',periodEnd:'period_end',targetMinor:'target_minor',currency:'currency'},required:['periodStart','periodEnd','targetMinor','currency'],event:'sales_target_created'}
    },
    workforce:{
      attendance:{table:'hr_attendance',columns:{employeeId:'employee_id',attendanceDate:'attendance_date',status:'status',checkIn:'check_in',checkOut:'check_out',hours:'hours',notes:'notes'},required:['employeeId','attendanceDate','status'],event:'workforce_attendance_recorded'},
      requisitions:{table:'hr_requisitions',columns:{title:'title',department:'department',employmentType:'employment_type',headcount:'headcount',status:'status',location:'location',salaryMinMinor:'salary_min_minor',salaryMaxMinor:'salary_max_minor',description:'description',hiringManagerEmail:'hiring_manager_email',targetStartDate:'target_start_date'},required:['title','department','employmentType'],event:'workforce_requisition_created'},
      candidates:{table:'hr_candidates',columns:{requisitionId:'requisition_id',fullName:'full_name',email:'email',phone:'phone',source:'source',stage:'stage',rating:'rating',notes:'notes'},required:['requisitionId','fullName'],event:'workforce_candidate_created'},
      onboarding:{table:'hr_onboarding_tasks',columns:{employeeId:'employee_id',title:'title',ownerEmail:'owner_email',dueDate:'due_date',status:'status'},required:['employeeId','title'],event:'workforce_onboarding_task_created'},
      reviews:{table:'hr_performance_reviews',columns:{employeeId:'employee_id',periodStart:'review_period_start',periodEnd:'review_period_end',rating:'rating',goals:'goals',strengths:'strengths',developmentAreas:'development_areas',managerComments:'manager_comments',status:'status',reviewerEmail:'reviewer_email'},required:['employeeId','periodStart','periodEnd','rating'],event:'workforce_performance_review_created'},
      leaveBalances:{table:'hr_leave_balances',orderBy:'updated_at',createdBy:false,columns:{employeeId:'employee_id',leaveYear:'leave_year',leaveType:'leave_type',entitledDays:'entitled_days',carriedDays:'carried_days',adjustmentDays:'adjustment_days'},required:['employeeId','leaveYear','leaveType','entitledDays'],event:'workforce_leave_balance_created'}
    }
  };
  const resourceStatus={
    leads:['new','contacted','qualified','disqualified'],
    accounts:['prospect','customer','inactive'],
    activities:['open','completed','cancelled'],
    quotes:['draft','pending_approval','approved','sent','accepted','rejected','expired','cancelled'],
    requisitions:['draft','open','on_hold','filled','cancelled'],
    candidates:['applied','screening','interview','offer','hired','rejected','withdrawn'],
    onboarding:['open','in_progress','completed','blocked'],
    reviews:['draft','submitted','acknowledged','closed']
  };
  const resourceSelect=async(department,resource,req,res)=>{
    const config=resourceConfigs[department]?.[resource];if(!config)return null;
    if(department==='sales'&&resource==='targets'){
      const rows=await db.query("SELECT t.*,COALESCE(SUM(o.amount_minor),0)::bigint AS actual_minor,CASE WHEN t.target_minor=0 THEN 0 ELSE ROUND(COALESCE(SUM(o.amount_minor),0)*100.0/t.target_minor,2) END AS attainment_percent FROM sales_targets t LEFT JOIN sales_opportunities o ON o.company_id=t.company_id AND o.stage='won' AND o.currency=t.currency AND o.expected_close_date BETWEEN t.period_start AND t.period_end AND (t.owner_email IS NULL OR lower(o.owner_email)=lower(t.owner_email)) WHERE t.company_id=$1 GROUP BY t.id ORDER BY t.period_start DESC LIMIT 500",[req.user.company_id]);
      return rows.rows;
    }
    if(department==='workforce'&&resource==='attendance'){
      const rows=await db.query('SELECT a.*,e.full_name,e.work_email FROM hr_attendance a JOIN hr_employees e ON e.id=a.employee_id AND e.company_id=a.company_id WHERE a.company_id=$1 ORDER BY a.attendance_date DESC LIMIT 1000',[req.user.company_id]);
      return rows.rows;
    }
    if(department==='workforce'&&resource==='requisitions'){
      const rows=await db.query('SELECT r.*,COUNT(c.id)::int AS candidate_count FROM hr_requisitions r LEFT JOIN hr_candidates c ON c.requisition_id=r.id AND c.company_id=r.company_id WHERE r.company_id=$1 GROUP BY r.id ORDER BY r.created_at DESC LIMIT 1000',[req.user.company_id]);
      return rows.rows;
    }
    if(department==='workforce'&&resource==='candidates'){
      const rows=await db.query('SELECT c.*,r.title AS role_title FROM hr_candidates c JOIN hr_requisitions r ON r.id=c.requisition_id AND r.company_id=c.company_id WHERE c.company_id=$1 ORDER BY c.created_at DESC LIMIT 1000',[req.user.company_id]);
      return rows.rows;
    }
    if(department==='workforce'&&resource==='onboarding'){
      const rows=await db.query('SELECT t.*,e.full_name,e.work_email FROM hr_onboarding_tasks t JOIN hr_employees e ON e.id=t.employee_id AND e.company_id=t.company_id WHERE t.company_id=$1 ORDER BY t.created_at DESC LIMIT 1000',[req.user.company_id]);
      if(process.env.NODE_ENV==='test')console.log('[workforce-onboarding-list]',req.user.company_id,rows.rowCount,rows.rows.map(row=>row.title));
      return rows.rows;
    }
    if(department==='workforce'&&resource==='reviews'){
      const rows=await db.query('SELECT r.*,e.full_name,e.work_email FROM hr_performance_reviews r JOIN hr_employees e ON e.id=r.employee_id AND e.company_id=r.company_id WHERE r.company_id=$1 ORDER BY r.review_period_end DESC LIMIT 1000',[req.user.company_id]);
      return rows.rows;
    }
    if(department==='workforce'&&resource==='leaveBalances'){
      const rows=await db.query("SELECT b.*,e.full_name,COALESCE((SELECT SUM(LEAST(l.end_date,make_date(b.leave_year,12,31))-GREATEST(l.start_date,make_date(b.leave_year,1,1))+1) FROM hr_leave_requests l WHERE l.company_id=b.company_id AND l.employee_id=b.employee_id AND l.leave_type=b.leave_type AND l.status='approved' AND l.start_date<=make_date(b.leave_year,12,31) AND l.end_date>=make_date(b.leave_year,1,1)),0) AS used_days,GREATEST(0,b.entitled_days+b.carried_days+b.adjustment_days-COALESCE((SELECT SUM(LEAST(l.end_date,make_date(b.leave_year,12,31))-GREATEST(l.start_date,make_date(b.leave_year,1,1))+1) FROM hr_leave_requests l WHERE l.company_id=b.company_id AND l.employee_id=b.employee_id AND l.leave_type=b.leave_type AND l.status='approved' AND l.start_date<=make_date(b.leave_year,12,31) AND l.end_date>=make_date(b.leave_year,1,1)),0)) AS available_days FROM hr_leave_balances b JOIN hr_employees e ON e.id=b.employee_id AND e.company_id=b.company_id WHERE b.company_id=$1 ORDER BY b.leave_year DESC,e.full_name LIMIT 1000",[req.user.company_id]);
      return rows.rows;
    }
    const rows=await db.query('SELECT * FROM '+config.table+' WHERE company_id=$1 ORDER BY '+(config.orderBy||'created_at')+' DESC LIMIT 1000',[req.user.company_id]);
    return rows.rows;
  };
  router.post('/departments/sales/leads/:id/convert',salesAccess,userLimiter,async(req,res)=>{
    const amount=Number(req.body?.amountMinor||0),probability=Number(req.body?.probability??25),currency=String(req.body?.currency||'INR').toUpperCase();
    if(!Number.isSafeInteger(amount)||amount<0||!Number.isInteger(probability)||probability<0||probability>100||!/^[A-Z]{3}$/.test(currency))return res.status(400).json({error:'Check opportunity amount, currency and probability.'});
    const opportunityId=crypto.randomUUID();
    try{
      await db.transaction(async client=>{
        const lead=(await client.query("SELECT * FROM sales_leads WHERE id=$1 AND company_id=$2 AND status='qualified' AND converted_opportunity_id IS NULL FOR UPDATE",[req.params.id,req.user.company_id])).rows[0];
        if(!lead)throw Object.assign(new Error('Lead not found or already converted.'),{status:404});
        const expected=req.body?.expectedCloseDate||null;if(expected&&!validDate(expected))throw Object.assign(new Error('Expected close date must use YYYY-MM-DD.'),{status:400});
        await client.query('INSERT INTO sales_opportunities(id,company_id,name,customer_name,stage,amount_minor,currency,probability,expected_close_date,owner_email,next_action,notes,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)',[opportunityId,req.user.company_id,(typeof req.body?.name==='string'?req.body.name.trim().slice(0,180):'')||lead.company_name,lead.company_name,'qualified',amount,currency,probability,expected,lead.owner_email,'Contact converted lead',lead.notes,req.user.id]);
        await client.query("UPDATE sales_leads SET status='converted',converted_opportunity_id=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4",[opportunityId,req.user.id,lead.id,req.user.company_id]);
        await auditDepartment(client,req.user,'sales_lead_converted',lead.id,{opportunityId,amountMinor:amount,currency});
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'sales',eventType:'opportunity_created',sourceId:opportunityId,payload:{opportunityId,name:lead.company_name,customer:lead.company_name,stage:'qualified',amountMinor:amount,currency,probability}});
      });
      res.status(201).json({converted:true,opportunityId});
    }catch(error){console.error('[sales-lead-conversion]',{code:error.code||null,status:error.status||null,message:error.message||'unknown'});res.status(error.status||500).json({error:error.status?error.message:'Lead could not be converted.'});}
  });
  router.get('/departments/:department/:resource',userLimiter,async(req,res,next)=>{
    const department=String(req.params.department||''),resource=String(req.params.resource||'');
    if(!resourceConfigs[department]?.[resource])return next();
    return (department==='sales'?salesAccess:workforceAccess)(req,res,async()=>{
      try{const rows=await resourceSelect(department,resource,req,res);res.json({[resource]:rows});}
      catch(error){console.error('[department-resource-list]',department,resource,error?.code||'UNKNOWN',error?.message||'Unknown database error');res.status(500).json({error:'Department records could not be loaded.',...(process.env.NODE_ENV==='test'?{detail:String(error?.message||'Unknown database error').slice(0,500)}:{})});}
    });
  });
  router.post('/departments/:department/:resource',userLimiter,async(req,res,next)=>{
    const department=String(req.params.department||''),resource=String(req.params.resource||''),config=resourceConfigs[department]?.[resource];
    if(!config)return next();
    return (department==='sales'?salesAccess:workforceAccess)(req,res,async()=>{
      const body=req.body||{};
      for(const key of config.required)if(body[key]===undefined||body[key]===null||String(body[key]).trim()==='')return res.status(400).json({error:'Complete all required fields.'});
      const fields=Object.entries(config.columns).filter(([key])=>body[key]!==undefined);
      if(!fields.length)return res.status(400).json({error:'No supported fields were supplied.'});
      const values=[],columns=['id','company_id'],params=['$1','$2'];
      const id=crypto.randomUUID();values.push(id,req.user.company_id);
      for(const [key,column] of fields){
        let value=body[key];
        // Empty optional datetime inputs must be stored as SQL NULL, not an invalid empty timestamp.
        if(['dueAt','checkIn','checkOut','validUntil','dueDate','targetStartDate'].includes(key)&&value==='')value=null;
        if(['email','billingEmail','ownerEmail','hiringManagerEmail','reviewerEmail'].includes(key)&&value&&!validEmail(String(value)))return res.status(400).json({error:'Enter a valid email address.'});
        if(['dueAt','checkIn','checkOut'].includes(key)&&value&&!Number.isFinite(Date.parse(String(value))))return res.status(400).json({error:'Enter a valid date and time.'});
        if(key==='employmentType'&&!employmentTypes.has(String(value)))return res.status(400).json({error:'Choose a valid employment type.'});
        if(key==='leaveType'&&!leaveTypes.has(String(value)))return res.status(400).json({error:'Choose a valid leave type.'});
        if(['goals','lineItems'].includes(key)){if(!Array.isArray(value))return res.status(400).json({error:key+' must be a list.'});value=JSON.stringify(value.slice(0,100));}
        if(['subtotalMinor','taxMinor','totalMinor','targetMinor','salaryMinMinor','salaryMaxMinor'].includes(key)){value=Number(value);if(!Number.isSafeInteger(value)||value<0)return res.status(400).json({error:'Amounts must be non-negative safe integers in minor units.'});}
        if(['headcount','rating','leaveYear'].includes(key)){value=Number(value);if(!Number.isInteger(value))return res.status(400).json({error:'A whole number is required.'});}
        if(['entitledDays','carriedDays','adjustmentDays'].includes(key)){value=Number(value);if(!Number.isFinite(value)||Math.abs(value)>366)return res.status(400).json({error:'Leave day values must be within 366 days.'});if(key!=='adjustmentDays'&&value<0)return res.status(400).json({error:'Entitled and carried leave days cannot be negative.'});}
        if(key==='currency'){value=String(value).toUpperCase();if(!/^[A-Z]{3}$/.test(value))return res.status(400).json({error:'Currency must be a three-letter code.'});}
        if(['periodStart','periodEnd','attendanceDate','validUntil','dueDate','targetStartDate'].includes(key)&&value&&!validDate(value))return res.status(400).json({error:'Dates must use YYYY-MM-DD.'});
        if(key==='status'&&resourceStatus[resource]&&!resourceStatus[resource].includes(String(value)))return res.status(400).json({error:'Invalid record status.'});
        if(key==='stage'&&resourceStatus[resource]&&!resourceStatus[resource].includes(String(value)))return res.status(400).json({error:'Invalid pipeline stage.'});
        if(key==='activityType'&&!['call','email','meeting','task','note','demo'].includes(String(value)))return res.status(400).json({error:'Invalid Sales activity type.'});
        if(department==='sales'&&resource==='quotes'&&key==='status'&&!['draft','pending_approval'].includes(String(value)))return res.status(400).json({error:'Quotes must be approved through the approval workflow.'});
        columns.push(column);values.push(value);params.push(String.fromCharCode(36)+values.length+(key==='goals'||key==='lineItems'?'::jsonb':''));
      }
      if(department==='sales'&&resource==='quotes'){
        const subtotal=Number(body.subtotalMinor),tax=Number(body.taxMinor||0),total=Number(body.totalMinor);
        if(!Number.isSafeInteger(subtotal)||subtotal<0||!Number.isSafeInteger(tax)||tax<0||total!==subtotal+tax)return res.status(400).json({error:'Quote total must equal subtotal plus tax.'});
      }
      if(department==='sales'&&resource==='activities'&&['accountId','opportunityId','leadId'].filter(k=>body[k]).length>1)return res.status(400).json({error:'Link an activity to only one sales record.'});
      if(department==='workforce'&&resource==='attendance'){
        if(!['present','absent','remote','half_day','holiday','leave'].includes(String(body.status)))return res.status(400).json({error:'Invalid attendance status.'});
        if(body.hours!==undefined&&body.hours!==null&&(!Number.isFinite(Number(body.hours))||Number(body.hours)<0||Number(body.hours)>24))return res.status(400).json({error:'Attendance hours must be between 0 and 24.'});
      }
      if(config.createdBy!==false){columns.push('created_by');values.push(req.user.id);params.push(String.fromCharCode(36)+values.length);}
      if(['sales_leads','sales_accounts','sales_quotes','hr_attendance','hr_requisitions','hr_candidates','hr_onboarding_tasks','hr_performance_reviews','hr_leave_balances'].includes(config.table)){columns.push('updated_by');values.push(req.user.id);params.push(String.fromCharCode(36)+values.length);}
      try{
        await db.transaction(async client=>{
          await enforceCompanyPolicy(client,req,{department,action:department+'.'+resource+'.create',payload:body,evidence:[resource]});
          let sql='INSERT INTO '+config.table+'('+columns.join(',')+') VALUES('+params.join(',')+')';
          if(config.table==='hr_leave_balances')sql+=' ON CONFLICT(company_id,employee_id,leave_year,leave_type) DO UPDATE SET entitled_days=EXCLUDED.entitled_days,carried_days=EXCLUDED.carried_days,adjustment_days=EXCLUDED.adjustment_days,updated_by=EXCLUDED.updated_by,updated_at=now()';
          if(config.table==='hr_attendance')sql+=' ON CONFLICT(company_id,employee_id,attendance_date) DO UPDATE SET status=EXCLUDED.status,check_in=EXCLUDED.check_in,check_out=EXCLUDED.check_out,hours=EXCLUDED.hours,notes=EXCLUDED.notes,updated_by=EXCLUDED.updated_by,updated_at=now()';
          const saved=await client.query(sql+' RETURNING id',values);
          const savedId=saved.rows[0]?.id||id;
          await auditDepartment(client,req.user,config.event,savedId,{resource,department});
          await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,
            sourceDepartment:department==='workforce'?'workforce':department,eventType:config.event,sourceId:savedId,
            payload:{resource,recordId:savedId,event:config.event}});
        });
        res.status(201).json({id,created:true});
      }catch(error){console.error('[department-resource-save]',department,resource,error?.code||'UNKNOWN',error?.message||'Unknown database error');const status=error.code==='23505'?409:error.code==='23503'?404:500;res.status(status).json({error:error.code==='23505'?'This record already exists.':error.code==='23503'?'A linked record was not found in this company.':'Department record could not be saved.',...(process.env.NODE_ENV==='test'?{detail:String(error?.message||'Unknown database error').slice(0,500)}:{})});}
    });
  });
  router.patch('/departments/:department/:resource/:id',userLimiter,async(req,res,next)=>{
    const department=String(req.params.department||''),resource=String(req.params.resource||''),config=resourceConfigs[department]?.[resource],status=String(req.body?.status||'');
    if(!config||!resourceStatus[resource])return next();
    return (department==='sales'?salesAccess:workforceAccess)(req,res,async()=>{
      if(!resourceStatus[resource].includes(status))return res.status(400).json({error:'Choose a valid status.'});
      if(resource==='quotes'&&['approved','rejected'].includes(status)&&!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator approval is required for quote decisions.'});
      try{
        const result=await db.transaction(async client=>{
          const statusColumn=resource==='candidates'?'stage':'status';
          const current=resource==='quotes'?(await client.query('SELECT status FROM sales_quotes WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0]:null;
          await enforceCompanyPolicy(client,req,{department,action:department+'.'+resource+'.status_change',payload:{status},evidence:[resource]});
          const quoteTransitions={draft:['pending_approval','approved','cancelled'],pending_approval:['approved','rejected','cancelled'],approved:['sent','cancelled'],sent:['accepted','expired','cancelled'],accepted:[],rejected:[],expired:[],cancelled:[]};
          if(resource==='quotes'&&(!current||!quoteTransitions[current.status]?.includes(status)))throw Object.assign(new Error('The requested quote status transition is not allowed.'),{status:409});
          const setParts=[statusColumn+'=$1','updated_at=now()'];
          const updateValues=[status,req.params.id,req.user.company_id];
          if(resource!=='activities'){setParts.push('updated_by=$4');updateValues.push(req.user.id);}
          if(resource==='quotes'){
            setParts.push("approved_by=CASE WHEN $1='approved' THEN $4 WHEN $1='rejected' THEN NULL ELSE approved_by END");
            setParts.push("approved_at=CASE WHEN $1='approved' THEN now() WHEN $1='rejected' THEN NULL ELSE approved_at END");
          }
          const updated=await client.query('UPDATE '+config.table+' SET '+setParts.join(',')+' WHERE id=$2 AND company_id=$3 RETURNING id',updateValues);
          if(!updated.rowCount)return false;
          await auditDepartment(client,req.user,config.event+'_status_changed',req.params.id,{status});
          await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,
            sourceDepartment:department==='workforce'?'workforce':department,eventType:config.event+'_status_changed',
            sourceId:req.params.id,payload:{resource,recordId:req.params.id,status}});
          return true;
        });
        if(!result)return res.status(404).json({error:'Department record not found.'});
        res.json({updated:true});
      }catch(error){res.status(error.status||500).json({error:error.status?error.message:'Department record could not be updated.'});}
    });
  });

router.post('/finance/notes/:id/refund',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const paymentDate=String(req.body?.paymentDate||new Date().toISOString().slice(0,10));
      const cashCode=String(req.body?.cashAccountCode||'1010');
      if(!validFinanceDate(paymentDate)||!['1000','1010','1020'].includes(cashCode))return res.status(400).json({error:'Provide a valid refund date and cash/bank account.'});
      const result=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const note=(await client.query('SELECT * FROM finance_credit_debit_notes WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!note)return {status:404,error:'Credit/debit note not found.'};
        const eligible=(note.direction==='customer'&&note.note_type==='credit')||(note.direction==='supplier'&&note.note_type==='debit');
        if(!eligible||note.status!=='posted'||note.refund_journal_id)return {status:409,error:'Only an unrefunded customer credit note or supplier debit note can be refunded.'};
        const original=(await client.query('SELECT id,source_type,currency FROM journal_entries WHERE id=$1 AND company_id=$2 FOR UPDATE',[note.original_journal_id,req.user.company_id])).rows[0];
        const expectedSource=note.direction==='customer'?'customer_invoice':'supplier_bill';
        if(!original||original.source_type!==expectedSource)return {status:409,error:'The original invoice or bill could not be verified.'};
        const company=(await client.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
        if(!company||original.currency!==company.base_currency||note.currency!==company.base_currency)return {status:409,error:'Note refund currency does not match the company accounting currency.'};
        const reference=(await client.query('SELECT external_reference FROM ledger_references WHERE company_id=$1 AND journal_entry_id=$2 AND party_key=$3',[req.user.company_id,original.id,note.party_key])).rows[0];
        if(!reference)return {status:409,error:'The original invoice/bill counterparty reference could not be verified.'};
        const originalLines=(await client.query('SELECT account_code,debit_minor,credit_minor FROM journal_lines WHERE company_id=$1 AND journal_entry_id=$2',[req.user.company_id,original.id])).rows;
        const grossMinor=originalLines.filter(line=>line.account_code===(note.direction==='customer'?'1100':'2000')).reduce((n,line)=>n+Number(note.direction==='customer'?line.debit_minor:line.credit_minor),0);
        const cashSql=note.direction==='customer'
          ?`SELECT COALESCE(SUM(l.debit_minor),0) AS amount_minor FROM ledger_settlements s JOIN journal_lines l ON l.company_id=s.company_id AND l.journal_entry_id=s.settlement_journal_entry_id
             WHERE s.company_id=$1 AND s.source_journal_entry_id=$2 AND s.settlement_type='customer_receipt' AND l.account_code=ANY($3::text[])`
          :`SELECT COALESCE(SUM(l.credit_minor),0) AS amount_minor FROM ledger_settlements s JOIN journal_lines l ON l.company_id=s.company_id AND l.journal_entry_id=s.settlement_journal_entry_id
             WHERE s.company_id=$1 AND s.source_journal_entry_id=$2 AND s.settlement_type='supplier_payment' AND l.account_code=ANY($3::text[])`;
        const cash=(await client.query(cashSql,[req.user.company_id,original.id,['1000','1010','1020']])).rows[0];
        const adjustments=(await client.query(`SELECT COALESCE(SUM(CASE WHEN (direction='customer' AND note_type='credit') OR (direction='supplier' AND note_type='debit') THEN amount_minor ELSE -amount_minor END),0) AS amount_minor
          FROM finance_credit_debit_notes WHERE company_id=$1 AND original_journal_id=$2 AND status IN ('posted','refunded')`,[req.user.company_id,original.id])).rows[0];
        const priorRefunds=(await client.query(`SELECT
          COALESCE((SELECT SUM(amount_minor) FROM finance_credit_debit_notes WHERE company_id=$1 AND original_journal_id=$2 AND status='refunded' AND id<>$3),0)+
          COALESCE((SELECT SUM(amount_minor) FROM ledger_movements WHERE company_id=$1 AND source_type=$4 AND party_key=$5 AND external_reference=$6),0) AS amount_minor`,
          [req.user.company_id,original.id,note.id,note.direction==='customer'?'customer_refund':'supplier_refund',note.party_key,reference.external_reference])).rows[0];
        const adjustedGross=Math.max(0,grossMinor-Number(adjustments?.amount_minor||0));
        const availableRefund=Math.max(0,Number(cash?.amount_minor||0)-adjustedGross-Number(priorRefunds?.amount_minor||0));
        if(Number(note.amount_minor)>availableRefund)return {status:409,error:'The original invoice/bill does not have enough confirmed overpayment to refund this full note. Outstanding customer/supplier balances cannot be paid back as refunds.'};
        if(note.direction==='customer'){
          const cashBalance=(await client.query('SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[req.user.company_id,cashCode])).rows[0];
          if(Number(cashBalance?.balance_minor||0)<Number(note.amount_minor))return {status:409,error:'The selected cash/bank ledger balance is insufficient for this customer refund.'};
        }
        const blocked=await client.query("SELECT id FROM accounting_periods WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE",[req.user.company_id,paymentDate]);
        if(blocked.rowCount)return {status:409,error:'Note refund is blocked because its accounting period is closing or closed.'};
        const accountCodes=[note.direction==='customer'?'1100':'2000',cashCode];
        const accounts=await client.query('SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=ANY($2::text[])',[req.user.company_id,accountCodes]);
        if(accounts.rowCount!==new Set(accountCodes).size)return {status:409,error:'The required receivable/payable or cash ledger account is missing.'};
        const existing=(await client.query('SELECT id FROM journal_entries WHERE company_id=$1 AND source_type=$2 AND source_id=$3',[req.user.company_id,note.direction==='customer'?'customer_refund':'supplier_refund','note-refund-'+note.id])).rows[0];
        if(existing)return {status:409,error:'A refund journal already exists for this note.'};
        const journalId=crypto.randomUUID(),sourceType=note.direction==='customer'?'customer_refund':'supplier_refund',amount=Number(note.amount_minor);
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
          [journalId,req.user.company_id,paymentDate,company.base_currency,sourceType,'note-refund-'+note.id,(note.direction==='customer'?'Customer credit note refund · ':'Supplier debit note refund · ')+note.note_number,amount]);
        const lines=note.direction==='customer'
          ?[{code:'1100',debit:amount,credit:0,memo:'Settle customer credit note balance'},{code:cashCode,debit:0,credit:amount,memo:'Confirmed customer refund'}]
          :[{code:cashCode,debit:amount,credit:0,memo:'Confirmed supplier refund received'},{code:'2000',debit:0,credit:amount,memo:'Settle supplier debit note balance'}];
        for(const [index,line] of lines.entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [journalId,req.user.company_id,index+1,line.code,line.debit,line.credit,line.memo]);
        await client.query("UPDATE finance_credit_debit_notes SET refund_journal_id=$1,status='refunded' WHERE id=$2 AND company_id=$3 AND status='posted' AND refund_journal_id IS NULL",[journalId,note.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'credit_debit_note_refunded',note.id,JSON.stringify({refundJournalId:journalId,originalJournalId:original.id,amountMinor:amount,paymentDate,sourceType})]);
        return {status:201,posted:true,noteId:note.id,journalId,originalJournalId:original.id,amountMinor:amount,currency:company.base_currency,sourceType};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Credit/debit note refund could not be posted.'});}
  });

router.get('/finance/notes',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const rows=await db.query(`SELECT n.*,o.entry_date AS original_date,j.entry_date AS note_date
        FROM finance_credit_debit_notes n
        JOIN journal_entries o ON o.id=n.original_journal_id AND o.company_id=n.company_id
        JOIN journal_entries j ON j.id=n.note_journal_id AND j.company_id=n.company_id
        WHERE n.company_id=$1 ORDER BY n.created_at DESC LIMIT 300`,[req.user.company_id]);
      res.json({notes:rows.rows});
    }catch{res.status(500).json({error:'Credit and debit notes could not be loaded.'});}
  });

router.post('/finance/notes',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const body=req.body||{},noteType=String(body.noteType||''),direction=String(body.direction||''),noteNumber=String(body.noteNumber||'').trim().slice(0,100);
      const originalJournalId=String(body.originalJournalId||''),noteDate=String(body.noteDate||new Date().toISOString().slice(0,10));
      const partyKey=String(body.partyKey||'').trim().slice(0,160),reason=String(body.reason||'').trim().slice(0,500);
      const amountMinor=Number(body.amountMinor),taxMinor=Number(body.taxMinor||0);
      if(!['credit','debit'].includes(noteType)||!['customer','supplier'].includes(direction)||!noteNumber||!originalJournalId||!partyKey||!reason||!validFinanceDate(noteDate)||!Number.isSafeInteger(amountMinor)||amountMinor<=0||!Number.isSafeInteger(taxMinor)||taxMinor<0||taxMinor>=amountMinor)return res.status(400).json({error:'Provide a valid note type, party direction, note number, original journal, date, reason and integer minor-unit amounts.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company)return res.status(404).json({error:'Company ledger was not found.'});
      const noteId=crypto.randomUUID(),sourceType=direction==='customer'?'customer_invoice':'supplier_bill';
      const isReduction=(direction==='customer'&&noteType==='credit')||(direction==='supplier'&&noteType==='debit');
      const result=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const original=(await client.query('SELECT id,source_type,currency FROM journal_entries WHERE id=$1 AND company_id=$2 FOR UPDATE',[originalJournalId,req.user.company_id])).rows[0];
        if(!original||original.source_type!==sourceType||original.currency!==company.base_currency)return {status:409,error:'The original journal is not a matching posted invoice or supplier bill in this company.'};
        const reference=(await client.query('SELECT journal_entry_id FROM ledger_references WHERE company_id=$1 AND journal_entry_id=$2 AND party_key=$3',[req.user.company_id,originalJournalId,partyKey.toLowerCase()])).rows[0];
        if(!reference)return {status:409,error:'The original invoice or bill does not match the supplied counterparty.'};
        const originalLines=(await client.query('SELECT account_code,debit_minor,credit_minor FROM journal_lines WHERE company_id=$1 AND journal_entry_id=$2',[req.user.company_id,originalJournalId])).rows;
        const receivable=direction==='customer',gross=originalLines.filter(line=>line.account_code===(receivable?'1100':'2000')).reduce((n,line)=>n+Number(receivable?line.debit_minor:line.credit_minor),0);
        const taxCodes=receivable?['2110','2120','2130','2140']:['1410','1420','1430','1440'];
        const originalTaxLines=originalLines.filter(line=>taxCodes.includes(line.account_code)&&(receivable?Number(line.credit_minor)>0:Number(line.debit_minor)>0));
        const originalTax=originalTaxLines.reduce((n,line)=>n+Number(receivable?line.credit_minor:line.debit_minor),0);
        const prior=(await client.query(`SELECT note_type,direction,amount_minor,tax_minor FROM finance_credit_debit_notes
          WHERE company_id=$1 AND original_journal_id=$2 AND status IN ('posted','refunded')`,[req.user.company_id,originalJournalId])).rows;
        const priorReduction=prior.filter(n=>(n.direction==='customer'&&n.note_type==='credit')||(n.direction==='supplier'&&n.note_type==='debit')).reduce((n,x)=>n+Number(x.amount_minor),0);
        const priorIncrease=prior.filter(n=>!((n.direction==='customer'&&n.note_type==='credit')||(n.direction==='supplier'&&n.note_type==='debit'))).reduce((n,x)=>n+Number(x.amount_minor),0);
        const remaining=gross-priorReduction+priorIncrease;
        if(amountMinor>remaining)return {status:409,error:'The note exceeds the remaining original invoice or bill value after earlier notes.'};
        const priorTaxReduction=prior.filter(n=>(n.direction==='customer'&&n.note_type==='credit')||(n.direction==='supplier'&&n.note_type==='debit')).reduce((n,x)=>n+Number(x.tax_minor),0);
        const priorTaxIncrease=prior.filter(n=>!((n.direction==='customer'&&n.note_type==='credit')||(n.direction==='supplier'&&n.note_type==='debit'))).reduce((n,x)=>n+Number(x.tax_minor),0);
        if(taxMinor>Math.max(0,originalTax-priorTaxReduction+priorTaxIncrease))return {status:409,error:'The note tax exceeds the remaining original tax balance after earlier notes.'};
        const purchaseAccount=String(body.purchaseAccountCode||originalLines.find(line=>['5100','1200','1500'].includes(line.account_code)&&Number(line.debit_minor)>0)?.account_code||'');
        const revenueAccount=originalLines.find(line=>['4000','4100'].includes(line.account_code)&&Number(line.credit_minor)>0)?.account_code;
        if(receivable&&!revenueAccount)return {status:409,error:'The original invoice has no supported revenue account for a credit/debit note.'};
        if(!receivable&&!originalLines.some(line=>line.account_code===purchaseAccount&&Number(line.debit_minor)>0))return {status:409,error:'Select a purchase, inventory or asset account present on the original supplier bill.'};
        let remainingTax=taxMinor;
        const taxAllocations=originalTaxLines.map((line,index)=>{
          const sourceAmount=Number(receivable?line.credit_minor:line.debit_minor);
          const amount=index===originalTaxLines.length-1?remainingTax:Math.floor(taxMinor*sourceAmount/Math.max(1,originalTax));
          remainingTax-=amount;return {code:line.account_code,amount};
        }).filter(x=>x.amount>0);
        if(taxMinor>0&&taxAllocations.reduce((n,x)=>n+x.amount,0)!==taxMinor)return {status:409,error:'Original GST lines cannot support the requested tax allocation.'};
        const netMinor=amountMinor-taxMinor,journalId=crypto.randomUUID(),lines=[];
        if(receivable){
          if(isReduction){lines.push({code:'4050',debit:netMinor,credit:0});for(const t of taxAllocations)lines.push({code:t.code,debit:t.amount,credit:0});lines.push({code:'1100',debit:0,credit:amountMinor});}
          else{lines.push({code:'1100',debit:amountMinor,credit:0},{code:revenueAccount,debit:0,credit:netMinor});for(const t of taxAllocations)lines.push({code:t.code,debit:0,credit:t.amount});}
        }else{
          if(isReduction){lines.push({code:'2000',debit:amountMinor,credit:0},{code:purchaseAccount,debit:0,credit:netMinor});for(const t of taxAllocations)lines.push({code:t.code,debit:0,credit:t.amount});}
          else{lines.push({code:purchaseAccount,debit:netMinor,credit:0});for(const t of taxAllocations)lines.push({code:t.code,debit:t.amount,credit:0});lines.push({code:'2000',debit:0,credit:amountMinor});}
        }
        const journalAccounts=await client.query('SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=ANY($2::text[])',[req.user.company_id,[...new Set(lines.map(x=>x.code))]]);
        if(journalAccounts.rowCount!==new Set(lines.map(x=>x.code)).size)return {status:409,error:'One or more ledger accounts required by the original note are missing.'};
        const blocked=await client.query("SELECT id FROM accounting_periods WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE",[req.user.company_id,noteDate]);
        if(blocked.rowCount)return {status:409,error:'Credit/debit note posting is blocked because its accounting period is closing or closed.'};
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
          [journalId,req.user.company_id,noteDate,company.base_currency,direction+'_'+noteType+'_note',noteId,noteType.toUpperCase()+' note '+noteNumber+' · '+partyKey,amountMinor]);
        for(const [index,line] of lines.entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [journalId,req.user.company_id,index+1,line.code,line.debit,line.credit,reason]);
        await client.query(`INSERT INTO finance_credit_debit_notes(id,company_id,note_type,direction,party_key,note_number,original_journal_id,note_journal_id,currency,amount_minor,tax_minor,reason,status)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'posted')`,
          [noteId,req.user.company_id,noteType,direction,partyKey.toLowerCase(),noteNumber,originalJournalId,journalId,company.base_currency,amountMinor,taxMinor,reason]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'credit_debit_note_posted',noteId,JSON.stringify({noteType,direction,noteNumber,originalJournalId,journalId,amountMinor,taxMinor,reason})]);
        return {status:201,posted:true,noteId,journalId,originalJournalId,amountMinor,taxMinor,currency:company.base_currency};
      });
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Credit/debit note could not be posted.'});}
  });

router.post('/finance/fx/revalue',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const body=req.body||{},foreignCurrency=validateCurrencyCode(body.foreignCurrency),priorDate=String(body.priorDate||''),valuationDate=String(body.valuationDate||'');
      const accountCode=String(body.accountCode||'').trim(),foreignBalanceMinor=Number(body.foreignBalanceMinor),balanceSource=String(body.balanceSource||''),evidenceReference=String(body.evidenceReference||'').trim().slice(0,240);
      if(!validFinanceDate(priorDate)||!validFinanceDate(valuationDate)||priorDate>=valuationDate)return res.status(400).json({error:'Provide a valid prior valuation date before the closing valuation date.'});
      if(!Number.isSafeInteger(foreignBalanceMinor)||foreignBalanceMinor<=0)return res.status(400).json({error:'Foreign-currency balance must be a positive safe integer in minor units.'});
      if(!['bank_statement','customer_subledger','supplier_subledger','loan_register','manual_reconciled'].includes(balanceSource)||!evidenceReference)return res.status(400).json({error:'Select a reconciled balance source and provide its statement, subledger or reconciliation reference. Unattested balances cannot be revalued.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company)return res.status(404).json({error:'Company accounting currency was not found.'});
      const baseCurrency=validateCurrencyCode(company.base_currency);
      if(baseCurrency===foreignCurrency)return res.status(400).json({error:'Foreign currency must differ from the company base currency.'});
      const account=(await db.query('SELECT code,account_type,normal_balance FROM ledger_accounts WHERE company_id=$1 AND code=$2 AND is_active=1',[req.user.company_id,accountCode])).rows[0];
      if(!account||!['asset','liability'].includes(account.account_type))return res.status(400).json({error:'FX revaluation is restricted to active monetary asset or liability accounts.'});
      const [priorQuote,closingQuote]=await Promise.all([
        fetchFxRate(db,foreignCurrency,baseCurrency,{date:priorDate}),
        fetchFxRate(db,foreignCurrency,baseCurrency,{date:valuationDate})
      ]);
      if(priorQuote.stale||closingQuote.stale||!String(priorQuote.source).includes('Frankfurter')||!String(closingQuote.source).includes('Frankfurter'))return res.status(503).json({error:'A verified, non-stale Frankfurter/ECB reference rate is required. No journal was posted.'});
      const exponent=currency=>new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
      const calculated=calculateFxRevaluation({foreignBalanceMinor,priorRate:priorQuote.rate,closingRate:closingQuote.rate,foreignMinorUnit:exponent(foreignCurrency),baseMinorUnit:exponent(baseCurrency)});
      if(calculated.differenceBaseMinor===0)return res.status(409).json({error:'No FX adjustment is required for this balance.'});
      const difference=Math.abs(calculated.differenceBaseMinor),gain=calculated.differenceBaseMinor>0;
      let first,second;
      if(account.account_type==='asset')first=gain?{code:accountCode,debit:difference,credit:0}:{code:'5450',debit:difference,credit:0},second=gain?{code:'4300',debit:0,credit:difference}:{code:accountCode,debit:0,credit:difference};
      else first=gain?{code:'5450',debit:difference,credit:0}:{code:accountCode,debit:difference,credit:0},second=gain?{code:accountCode,debit:0,credit:difference}:{code:'4300',debit:0,credit:difference};
      const journalId=crypto.randomUUID(),sourceId='fx-revaluation:'+accountCode+':'+foreignCurrency+':'+valuationDate;
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const blocked=await client.query("SELECT id FROM accounting_periods WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE",[req.user.company_id,valuationDate]);
        if(blocked.rowCount)throw Object.assign(new Error('FX revaluation is blocked because its accounting period is closing or closed.'),{status:409});
        const duplicate=await client.query('SELECT id FROM finance_fx_revaluations WHERE company_id=$1 AND account_code=$2 AND foreign_currency=$3 AND valuation_date=$4 FOR UPDATE',[req.user.company_id,accountCode,foreignCurrency,valuationDate]);
        if(duplicate.rowCount)throw Object.assign(new Error('This account already has an FX revaluation for the selected date.'),{status:409});
        const accounts=await client.query('SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=ANY($2::text[])',[req.user.company_id,[first.code,second.code]]);
        if(accounts.rowCount!==new Set([first.code,second.code]).size)throw new Error('Required FX gain/loss ledger accounts are missing.');
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,$4,'fx_revaluation',$5,$6,$7,$7)`,
          [journalId,req.user.company_id,valuationDate,baseCurrency,sourceId,'FX revaluation · '+accountCode+' · '+foreignCurrency,difference]);
        for(const [index,line] of [first,second].entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [journalId,req.user.company_id,index+1,line.code,line.debit,line.credit,'FX revaluation using Frankfurter / ECB reference rate']);
        await client.query(`INSERT INTO finance_fx_revaluations(id,company_id,account_code,foreign_currency,base_currency,valuation_date,foreign_balance_minor,prior_rate,closing_rate,prior_base_minor,closing_base_minor,difference_base_minor,balance_source,evidence_reference,journal_entry_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [crypto.randomUUID(),req.user.company_id,accountCode,foreignCurrency,baseCurrency,valuationDate,foreignBalanceMinor,priorQuote.rate,closingQuote.rate,calculated.priorBaseMinor,calculated.closingBaseMinor,calculated.differenceBaseMinor,balanceSource,evidenceReference,journalId]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'fx_revaluation_posted',journalId,JSON.stringify({accountCode,foreignCurrency,baseCurrency,foreignBalanceMinor,priorRate:priorQuote.rate,priorRateDate:priorQuote.rateDate,closingRate:closingQuote.rate,closingRateDate:closingQuote.rateDate,rateSource:closingQuote.source,balanceSource,evidenceReference,calculated})]);
      });
      res.status(201).json({posted:true,journalId,accountCode,foreignCurrency,baseCurrency,balanceSource,evidenceReference,...calculated,priorRate:priorQuote.rate,priorRateDate:priorQuote.rateDate,closingRate:closingQuote.rate,closingRateDate:closingQuote.rateDate,rateSource:closingQuote.source});
    }catch(error){res.status(error.status||503).json({error:error.message||'FX revaluation could not be completed.'});}
  });

router.get('/finance/periods',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT id,period_name,start_date,end_date,status,closed_by,closed_at,closing_journal_id,created_at FROM accounting_periods WHERE company_id=$1 ORDER BY start_date DESC',[req.user.company_id]);
      res.json({periods:rows.rows});
    }catch{res.status(500).json({error:'Accounting periods could not be loaded.'});}
  });

router.post('/finance/periods',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const name=String(req.body?.periodName||'').trim().slice(0,80),start=String(req.body?.startDate||''),end=String(req.body?.endDate||'');
      if(!name||!validFinanceDate(start)||!validFinanceDate(end)||end<start)return res.status(400).json({error:'Provide a period name and valid start/end dates.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const overlap=await client.query('SELECT id FROM accounting_periods WHERE company_id=$1 AND NOT(end_date<$2 OR start_date>$3) FOR UPDATE',[req.user.company_id,start,end]);
        if(overlap.rowCount)throw Object.assign(new Error('Accounting periods cannot overlap.'),{status:409});
        await client.query("INSERT INTO accounting_periods(id,company_id,period_name,start_date,end_date,status) VALUES($1,$2,$3,$4,$5,'open')",
          [id,req.user.company_id,name,start,end]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'accounting_period_created',id,JSON.stringify({name,start,end})]);
      });
      res.status(201).json({created:true,id,periodName:name,startDate:start,endDate:end,status:'open'});
    }catch(error){res.status(error.status||400).json({error:error.message||'Accounting period could not be created.'});}
  });

router.post('/finance/periods/:id/close',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const period=(await client.query('SELECT * FROM accounting_periods WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!period)return {status:404,error:'Accounting period not found.'};
        if(!['open','reopened'].includes(period.status))return {status:409,error:'Only an open or reopened accounting period can be closed.'};
        const [documents,bankLines,statutory,journals,payroll,bankReconciliations]=await Promise.all([
          client.query("SELECT COUNT(*)::int AS count FROM company_documents WHERE company_id=$1 AND created_at::date BETWEEN $2 AND $3 AND review_status<>'rejected' AND posted_journal_id IS NULL",[req.user.company_id,period.start_date,period.end_date]),
          client.query("SELECT COUNT(*)::int AS count FROM bank_statement_import_lines WHERE company_id=$1 AND line_date BETWEEN $2 AND $3 AND status='pending_review'",[req.user.company_id,period.start_date,period.end_date]),
          client.query("SELECT COUNT(*)::int AS count FROM payroll_statutory_liabilities WHERE company_id=$1 AND due_date<=$2 AND paid_minor<assessed_minor AND status<>'disputed'",[req.user.company_id,period.end_date]),
          client.query(`SELECT COUNT(*)::int AS count FROM journal_entries e
            WHERE e.company_id=$1 AND e.entry_date BETWEEN $2 AND $3 AND
            (e.total_debit_minor<>e.total_credit_minor OR
             e.total_debit_minor<>(SELECT COALESCE(SUM(l.debit_minor),0) FROM journal_lines l WHERE l.company_id=e.company_id AND l.journal_entry_id=e.id) OR
             e.total_credit_minor<>(SELECT COALESCE(SUM(l.credit_minor),0) FROM journal_lines l WHERE l.company_id=e.company_id AND l.journal_entry_id=e.id))`,
            [req.user.company_id,period.start_date,period.end_date]),
          client.query("SELECT COUNT(*)::int AS count FROM payroll_runs WHERE company_id=$1 AND period_start<=$3 AND period_end>=$2 AND status IN ('draft','approved')",[req.user.company_id,period.start_date,period.end_date]),
          client.query("SELECT COUNT(*)::int AS count FROM bank_reconciliations WHERE company_id=$1 AND statement_end BETWEEN $2 AND $3 AND status<>'reconciled'",[req.user.company_id,period.start_date,period.end_date])
        ]);
        const blockers=validatePeriodClose({periodStart:period.start_date,periodEnd:period.end_date,
          unpostedDocuments:Number(documents.rows[0]?.count||0)+Number(payroll.rows[0]?.count||0),
          unreconciledBankLines:Number(bankLines.rows[0]?.count||0)+Number(bankReconciliations.rows[0]?.count||0),
          unpaidStatutoryLiabilities:Number(statutory.rows[0]?.count||0),unbalancedJournalCount:Number(journals.rows[0]?.count||0)});
        if(!blockers.canClose)return {status:409,error:'Accounting period has unresolved close blockers.',blockers:blockers.blockers};
        let closingJournalId=null;
        if(req.body?.yearEndClose===true){
          const accounts=(await client.query(`SELECT a.code,a.account_type,a.normal_balance,
            COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.debit_minor ELSE 0 END),0) AS debits,COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.credit_minor ELSE 0 END),0) AS credits
            FROM ledger_accounts a LEFT JOIN journal_lines l ON l.company_id=a.company_id AND l.account_code=a.code
            LEFT JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id AND e.entry_date BETWEEN $2 AND $3
            WHERE a.company_id=$1 AND a.account_type IN ('income','contra_income','expense')
            GROUP BY a.code,a.account_type,a.normal_balance ORDER BY a.code`,
            [req.user.company_id,period.start_date,period.end_date])).rows;
          const closingLines=[];let totalRevenue=0,totalExpense=0;
          for(const account of accounts){
            const debits=Number(account.debits||0),credits=Number(account.credits||0);
            const balance=account.account_type==='income'?credits-debits:debits-credits;
            if(account.account_type==='income')totalRevenue+=balance;else if(account.account_type==='contra_income')totalRevenue-=balance;else totalExpense+=balance;
            if(balance>0)closingLines.push(account.account_type==='income'?{code:account.code,debit:balance,credit:0}:{code:account.code,debit:0,credit:balance});
            else if(balance<0)closingLines.push(account.account_type==='income'?{code:account.code,debit:0,credit:-balance}:{code:account.code,debit:-balance,credit:0});
          }
          const netIncome=totalRevenue-totalExpense;
          if(netIncome>0)closingLines.push({code:'3100',debit:0,credit:netIncome});
          else if(netIncome<0)closingLines.push({code:'3100',debit:-netIncome,credit:0});
          const debits=closingLines.reduce((n,line)=>n+line.debit,0),credits=closingLines.reduce((n,line)=>n+line.credit,0);
          if(debits!==credits)throw new Error('Year-end closing journal did not balance. Period remains open.');
          if(closingLines.length){
            const retained=await client.query("SELECT code FROM ledger_accounts WHERE company_id=$1 AND code='3100'",[req.user.company_id]);
            if(!retained.rowCount)throw new Error('Retained earnings account 3100 is missing.');
            closingJournalId=crypto.randomUUID();
            const company=(await client.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
            await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
              VALUES($1,$2,$3,$4,'year_end_close',$5,$6,$7,$8)`,
              [closingJournalId,req.user.company_id,period.end_date,company.base_currency,period.id,'Year-end close · '+period.period_name,debits,credits]);
            for(const [index,line] of closingLines.entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
              [closingJournalId,req.user.company_id,index+1,line.code,line.debit,line.credit,'Year-end profit and loss closing']);
          }
        }
        await client.query("UPDATE accounting_periods SET status='closed',closed_by=$1,closed_at=now(),closing_journal_id=$2 WHERE id=$3 AND company_id=$4",
          [req.user.id,closingJournalId,period.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'accounting_period_closed',period.id,JSON.stringify({periodName:period.period_name,yearEndClose:req.body?.yearEndClose===true,closingJournalId})]);
        return {status:200,closed:true,id:period.id,closingJournalId,yearEndClose:req.body?.yearEndClose===true};
      });
      if(result.error)return res.status(result.status).json({error:result.error,blockers:result.blockers});
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Accounting period could not be closed.'});}
  });

router.get('/finance/recurring',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT id,document_type,party_key,currency,frequency,interval_count,next_run_date,end_date,last_generated_date,status,created_at,updated_at FROM recurring_finance_documents WHERE company_id=$1 ORDER BY next_run_date',[req.user.company_id]);
      res.json({schedules:rows.rows});
    }catch{res.status(500).json({error:'Recurring Finance schedules could not be loaded.'});}
  });

router.post('/finance/recurring',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const body=req.body||{},documentType=String(body.documentType||''),partyKey=String(body.partyKey||'').trim().slice(0,160);
      const frequency=String(body.frequency||''),intervalCount=Number(body.intervalCount||1),nextRunDate=String(body.nextRunDate||''),endDate=body.endDate?String(body.endDate):null;
      const template=body.template&&typeof body.template==='object'&&!Array.isArray(body.template)?body.template:{};
      const amountMinor=Number(template.amountMinor),taxMinor=Number(template.taxMinor||0);
      if(!['customer_invoice','supplier_bill'].includes(documentType)||!partyKey||!['weekly','monthly','quarterly','yearly'].includes(frequency)||!Number.isSafeInteger(intervalCount)||intervalCount<1||intervalCount>120||!validFinanceDate(nextRunDate)||(endDate&&(!validFinanceDate(endDate)||endDate<nextRunDate)))return res.status(400).json({error:'Provide a valid document type, party, frequency, interval and schedule date.'});
      if(!Number.isSafeInteger(amountMinor)||amountMinor<=0||!Number.isSafeInteger(taxMinor)||taxMinor<0||taxMinor>amountMinor)return res.status(400).json({error:'Recurring template must contain a positive integer-minor-unit amount and valid tax amount.'});
      const currency=validateCurrencyCode(body.currency||'INR');
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company||currency!==company.base_currency)return res.status(409).json({error:'Recurring documents must use the company base currency.'});
      const dueOffset=Number(template.dueDateOffsetDays??0),expectedOffset=Number(template.expectedDateOffsetDays??dueOffset);
      if(!Number.isSafeInteger(dueOffset)||dueOffset<0||dueOffset>365||!Number.isSafeInteger(expectedOffset)||expectedOffset<0||expectedOffset>365)return res.status(400).json({error:'Due and expected payment offsets must be between 0 and 365 days.'});
      if(documentType==='supplier_bill'&&(!['5100','1200','1500'].includes(String(template.purchaseAccountCode||'5100'))||!['recoverable','nonrecoverable'].includes(String(template.taxTreatment||'nonrecoverable'))))return res.status(400).json({error:'Supplier bill template needs a valid purchase account and tax treatment.'});
      const id=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        await client.query(`INSERT INTO recurring_finance_documents(id,company_id,document_type,party_key,template_json,currency,frequency,interval_count,next_run_date,end_date,created_by)
          VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11)`,
          [id,req.user.company_id,documentType,partyKey,JSON.stringify({...template,amountMinor,taxMinor,dueDateOffsetDays:dueOffset,expectedDateOffsetDays:expectedOffset}),currency,frequency,intervalCount,nextRunDate,endDate,req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'recurring_finance_schedule_created',id,JSON.stringify({documentType,partyKey,currency,frequency,intervalCount,nextRunDate,endDate})]);
      });
      res.status(201).json({created:true,id,status:'active',nextRunDate});
    }catch(error){res.status(error.status||400).json({error:error.message||'Recurring Finance schedule could not be created.'});}
  });

router.post('/finance/recurring/:id/pause',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const row=(await client.query('SELECT id,status FROM recurring_finance_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Recurring schedule not found.'};
        if(row.status!=='active')return {status:409,error:'Only an active recurring schedule can be paused.'};
        await client.query("UPDATE recurring_finance_documents SET status='paused',updated_at=now() WHERE id=$1 AND company_id=$2",[row.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'recurring_finance_schedule_paused',row.id,'{}']);
        return {status:200,paused:true,id:row.id};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch{res.status(500).json({error:'Recurring schedule could not be paused.'});}
  });

router.post('/finance/recurring/:id/resume',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const row=(await client.query('SELECT id,status,end_date,next_run_date FROM recurring_finance_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!row)return {status:404,error:'Recurring schedule not found.'};
        if(row.status!=='paused')return {status:409,error:'Only a paused recurring schedule can be resumed.'};
        if(row.end_date&&String(row.end_date).slice(0,10)<String(row.next_run_date).slice(0,10))return {status:409,error:'Recurring schedule has passed its end date.'};
        await client.query("UPDATE recurring_finance_documents SET status='active',updated_at=now() WHERE id=$1 AND company_id=$2",[row.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'recurring_finance_schedule_resumed',row.id,'{}']);
        return {status:200,resumed:true,id:row.id};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch{res.status(500).json({error:'Recurring schedule could not be resumed.'});}
  });

router.get('/finance/loans',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const loans=(await db.query(`SELECT l.*,COALESCE(SUM(i.principal_due_minor-i.principal_paid_minor),0) AS scheduled_principal_remaining_minor,
        COUNT(i.id)::int AS installment_count FROM finance_loans l LEFT JOIN finance_loan_installments i ON i.loan_id=l.id AND i.company_id=l.company_id
        WHERE l.company_id=$1 GROUP BY l.id ORDER BY l.maturity_date`,[req.user.company_id])).rows;
      res.json({loans:loans.map(loan=>({...loan,principal_minor:Number(loan.principal_minor),outstanding_principal_minor:Number(loan.outstanding_principal_minor),scheduled_principal_remaining_minor:Number(loan.scheduled_principal_remaining_minor)}))});
    }catch{res.status(500).json({error:'Loan register could not be loaded.'});}
  });

router.post('/finance/loans',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const body=req.body||{},lender=String(body.lenderName||'').trim().slice(0,160),reference=String(body.reference||'').trim().slice(0,120);
      const start=String(body.startDate||''),principal=Number(body.principalMinor),bps=Number(body.annualInterestBps),term=Number(body.termMonths);
      if(!lender||!reference||!validFinanceDate(start)||!Number.isSafeInteger(principal)||principal<=0||!Number.isSafeInteger(bps)||bps<0||bps>100000||!Number.isSafeInteger(term)||term<1||term>1200)return res.status(400).json({error:'Provide a lender, unique reference, valid start date, principal in minor units, annual rate in basis points and term in months.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company||company.base_currency!==String(body.currency||company.base_currency))return res.status(409).json({error:'Loan currency must match the company base currency until foreign-currency loan settlement is enabled.'});
      const disbursement=(await db.query(`SELECT m.journal_entry_id,m.amount_minor,e.currency FROM ledger_movements m
        JOIN journal_entries e ON e.id=m.journal_entry_id AND e.company_id=m.company_id
        WHERE m.company_id=$1 AND m.source_type='loan_received' AND m.party_key=$2 AND m.external_reference=$3`,
        [req.user.company_id,lender.toLowerCase(),reference.toLowerCase()])).rows;
      if(disbursement.length!==1||Number(disbursement[0].amount_minor)!==principal||disbursement[0].currency!==company.base_currency)return res.status(409).json({error:'Loan principal must exactly match one verified, posted loan-receipt journal for this lender and reference.'});
      const schedule=buildLoanAmortization({principalMinor:principal,annualInterestBps:bps,termMonths:term,startDate:start});
      if(!schedule.length)return res.status(400).json({error:'A valid repayment schedule could not be calculated.'});
      const id=crypto.randomUUID(),maturity=schedule.at(-1).dueDate;
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const duplicate=await client.query('SELECT id FROM finance_loans WHERE company_id=$1 AND reference=$2 FOR UPDATE',[req.user.company_id,reference]);
        if(duplicate.rowCount)throw Object.assign(new Error('A loan with this reference already exists.'),{status:409});
        await client.query(`INSERT INTO finance_loans(id,company_id,lender_name,reference,currency,principal_minor,outstanding_principal_minor,annual_interest_bps,compounding,start_date,maturity_date,disbursement_journal_id)
          VALUES($1,$2,$3,$4,$5,$6,$6,$7,'monthly',$8,$9,$10)`,
          [id,req.user.company_id,lender,reference,company.base_currency,principal,bps,start,maturity,disbursement[0].journal_entry_id]);
        for(const installment of schedule)await client.query(`INSERT INTO finance_loan_installments(id,company_id,loan_id,installment_number,due_date,opening_principal_minor,principal_due_minor,interest_due_minor)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
          [crypto.randomUUID(),req.user.company_id,id,installment.installmentNumber,installment.dueDate,installment.openingPrincipalMinor,installment.principalDueMinor,installment.interestDueMinor]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'loan_schedule_created',id,JSON.stringify({lender,reference,principalMinor:principal,annualInterestBps:bps,termMonths:term,installmentCount:schedule.length,disbursementJournalId:disbursement[0].journal_entry_id})]);
      });
      res.status(201).json({created:true,loanId:id,installmentCount:schedule.length,maturityDate:maturity,schedule});
    }catch(error){res.status(error.status||400).json({error:error.message||'Loan schedule could not be created.'});}
  });

router.get('/finance/loans/:id/installments',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const loan=(await db.query('SELECT id,currency FROM finance_loans WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!loan)return res.status(404).json({error:'Loan was not found.'});
      const rows=await db.query('SELECT id,installment_number,due_date,opening_principal_minor,principal_due_minor,interest_due_minor,principal_paid_minor,interest_paid_minor,status,payment_journal_id FROM finance_loan_installments WHERE company_id=$1 AND loan_id=$2 ORDER BY installment_number',[req.user.company_id,loan.id]);
      res.json({currency:loan.currency,installments:rows.rows});
    }catch{res.status(500).json({error:'Loan repayment schedule could not be loaded.'});}
  });

router.post('/finance/loans/:id/installments/:number/settle',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const loan=(await db.query('SELECT id,lender_name,reference,currency FROM finance_loans WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id])).rows[0];
      if(!loan)return res.status(404).json({error:'Loan was not found.'});
      const installmentNumber=Number(req.params.number);
      if(!Number.isSafeInteger(installmentNumber)||installmentNumber<1)return res.status(400).json({error:'Installment number is invalid.'});
      const installment=(await db.query('SELECT principal_due_minor,interest_due_minor,principal_paid_minor,interest_paid_minor,status,due_date FROM finance_loan_installments WHERE company_id=$1 AND loan_id=$2 AND installment_number=$3',[req.user.company_id,loan.id,installmentNumber])).rows[0];
      if(!installment)return res.status(404).json({error:'Loan installment was not found.'});
      if(!['scheduled','part_paid'].includes(installment.status))return res.status(409).json({error:'This installment has already been settled.'});
      const principalMinor=Number(installment.principal_due_minor)-Number(installment.principal_paid_minor),interestMinor=Number(installment.interest_due_minor)-Number(installment.interest_paid_minor);
      if(principalMinor<=0||interestMinor<0)return res.status(409).json({error:'Installment balances are inconsistent; settlement is blocked.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(company?.base_currency!==loan.currency)return res.status(409).json({error:'Loan settlement currency no longer matches the company base currency.'});
      const scale=10**new Intl.NumberFormat('en',{style:'currency',currency:loan.currency}).resolvedOptions().maximumFractionDigits;
      const result=await postTransactionPostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,idempotencyKey:req.get('Idempotency-Key')||null,
        transaction:{id:'loan-installment-'+loan.id+'-'+installmentNumber,type:'loan-out',status:'completed',date:String(req.body?.paymentDate||new Date().toISOString().slice(0,10)),
          party:loan.lender_name,reference:loan.reference,amount:(principalMinor+interestMinor)/scale,interestAmount:interestMinor/scale,
          currency:loan.currency,cashAccountCode:req.body?.cashAccountCode||'1000',loanInstallment:{loanId:loan.id,installmentNumber}}});
      res.status(201).json({...result,installmentNumber,principalPaidMinor:principalMinor,interestPaidMinor:interestMinor});
    }catch(error){res.status(error.status||400).json({error:error.message||'Loan installment could not be settled.'});}
  });

router.get('/finance/payroll/runs',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const rows=await db.query('SELECT r.id,r.period_start,r.period_end,r.payment_date,r.currency,r.status,r.gross_pay_minor,r.employee_deductions_minor,r.employer_contributions_minor,r.net_pay_minor,r.journal_entry_id,r.created_at,r.approved_by,r.posted_at,COALESCE((SELECT SUM(p.amount_minor) FROM payroll_net_payments p WHERE p.company_id=r.company_id AND p.payroll_run_id=r.id),0) AS net_paid_minor FROM payroll_runs r WHERE r.company_id=$1 ORDER BY r.period_start DESC LIMIT 100',[req.user.company_id]);
      res.json({runs:rows.rows});
    }catch{res.status(500).json({error:'Payroll runs could not be loaded.'});}
  });

router.post('/finance/payroll/runs',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const body=req.body||{},start=String(body.periodStart||''),end=String(body.periodEnd||''),employees=Array.isArray(body.employees)?body.employees:[];
      if(!validFinanceDate(start)||!validFinanceDate(end)||end<start||start.slice(0,7)!==end.slice(0,7))return res.status(400).json({error:'Payroll must cover one valid calendar month.'});
      if(start.slice(8,10)!=='01')return res.status(400).json({error:'Payroll period must start on the first day of the month.'});
      if(!employees.length||employees.length>500)return res.status(400).json({error:'Provide between 1 and 500 employee payroll rows.'});
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company||String(company.base_currency).trim()!=='INR')return res.status(409).json({error:'India statutory payroll currently requires an INR base-currency company.'});
      const employeeIds=employees.map(row=>String(row?.employeeId||'')).filter(Boolean);
      if(employeeIds.length!==employees.length||new Set(employeeIds).size!==employeeIds.length)return res.status(400).json({error:'Every payroll row must reference a distinct employee ID.'});
      const registered=await db.query('SELECT id FROM hr_employees WHERE company_id=$1 AND id=ANY($2::text[])',[req.user.company_id,employeeIds]);
      if(registered.rowCount!==employeeIds.length)return res.status(400).json({error:'One or more employees do not belong to this company.'});
      const month=Number(start.slice(5,7)),allLines=[],liabilityTotals=new Map();
      let grossTotal=0,deductionsTotal=0,employerTotal=0,netTotal=0;
      for(const employee of employees){
        const employeeId=String(employee.employeeId);
        const earnings=payrollComponents(employee.earnings,'earning',employeeId);
        const manualDeductions=payrollComponents(employee.employeeDeductions,'employee_deduction',employeeId);
        const manualEmployer=payrollComponents(employee.employerContributions,'employer_contribution',employeeId);
        const gross=earnings.reduce((n,x)=>n+x.amountMinor,0);
        const statutory=calculateIndiaPayrollStatutory({
          pfWagesMinor:employee.pfWagesMinor||0,esiWagesMinor:employee.esiWagesMinor||0,
          grossMonthlyWagesMinor:gross,month,payrollPeriodStart:start,payrollPeriodEnd:end,stateCode:employee.stateCode||'IN',
          pfCovered:employee.pfCovered===true,esiCovered:employee.esiCovered===true,
          esiCoverageContinues:employee.esiCoverageContinues===true,dailyWageMinor:employee.dailyWageMinor==null?null:employee.dailyWageMinor,
          employeeWithDisability:employee.employeeWithDisability===true,
          incomeTaxTdsMinor:employee.incomeTaxTdsMinor||0
        });
        const statutoryEmployee=[
          ['statutory_pf_employee',statutory.employee.providentFundMinor],
          ['statutory_esi_employee',statutory.employee.esiMinor],
          ['statutory_professional_tax',statutory.employee.professionalTaxMinor],
          ['statutory_income_tax_tds',statutory.employee.incomeTaxTdsMinor]
        ].filter(([,amount])=>amount>0).map(([componentCode,amountMinor])=>({id:crypto.randomUUID(),employeeId,componentCode,componentType:'employee_deduction',amountMinor,metadata:{ruleset:statutory.ruleset}}));
        const statutoryEmployer=[
          ['statutory_pf_employer',statutory.employer.providentFundMinor],
          ['statutory_esi_employer',statutory.employer.esiMinor]
        ].filter(([,amount])=>amount>0).map(([componentCode,amountMinor])=>({id:crypto.randomUUID(),employeeId,componentCode,componentType:'employer_contribution',amountMinor,metadata:{ruleset:statutory.ruleset}}));
        const employeeDeductions=[...manualDeductions,...statutoryEmployee];
        const employerContributions=[...manualEmployer,...statutoryEmployer];
        const totals=calculatePayroll({earnings,employeeDeductions,employerContributions});
        grossTotal+=totals.grossPayMinor;deductionsTotal+=totals.employeeDeductionsMinor;
        employerTotal+=totals.employerContributionsMinor;netTotal+=totals.netPayMinor;
        allLines.push(...earnings,...employeeDeductions,...employerContributions);
        for(const liability of statutory.liabilities){
          const key=liability.authorityCode+'|'+liability.liabilityType;
          const item=liabilityTotals.get(key)||{authorityCode:liability.authorityCode,liabilityType:liability.liabilityType,amountMinor:0};
          item.amountMinor+=liability.amountMinor;liabilityTotals.set(key,item);
        }
      }
      for(const liability of liabilityTotals.values()){
        const due=String(body.statutoryDueDates?.[liability.authorityCode]||'');
        if(!validFinanceDate(due))return res.status(400).json({error:'Provide a valid statutory due date for '+liability.authorityCode+'.'});
      }
      const runId=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const duplicate=await client.query('SELECT id FROM payroll_runs WHERE company_id=$1 AND period_start=$2 AND period_end=$3 FOR UPDATE',[req.user.company_id,start,end]);
        if(duplicate.rowCount)throw Object.assign(new Error('A payroll run already exists for this period.'),{status:409});
        await client.query(`INSERT INTO payroll_runs(id,company_id,period_start,period_end,payment_date,currency,status,gross_pay_minor,employee_deductions_minor,employer_contributions_minor,net_pay_minor,created_by)
          VALUES($1,$2,$3,$4,$5,'INR','draft',$6,$7,$8,$9,$10)`,
          [runId,req.user.company_id,start,end,validFinanceDate(body.paymentDate)?body.paymentDate:null,grossTotal,deductionsTotal,employerTotal,netTotal,req.user.id]);
        for(const line of allLines){
          await client.query('INSERT INTO payroll_run_lines(id,company_id,payroll_run_id,employee_reference,component_code,component_type,amount_minor,metadata_json) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)',
            [line.id,req.user.company_id,runId,line.employeeId,line.componentCode,line.componentType,line.amountMinor,JSON.stringify(line.metadata||{})]);
        }
        for(const liability of liabilityTotals.values()){
          await client.query(`INSERT INTO payroll_statutory_liabilities(id,company_id,payroll_run_id,authority_code,liability_type,due_date,currency,assessed_minor)
            VALUES($1,$2,$3,$4,$5,$6,'INR',$7)`,
            [crypto.randomUUID(),req.user.company_id,runId,liability.authorityCode,liability.liabilityType,body.statutoryDueDates[liability.authorityCode],liability.amountMinor]);
        }
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'payroll_run_created',runId,JSON.stringify({periodStart:start,periodEnd:end,employeeCount:employees.length,grossTotal,netTotal,employerTotal,ruleset:'IN_2026_27_EFFECTIVE_2026_11_21'})]);
      });
      res.status(201).json({id:runId,status:'draft',currency:'INR',employeeCount:employees.length,grossPayMinor:grossTotal,employeeDeductionsMinor:deductionsTotal,employerContributionsMinor:employerTotal,netPayMinor:netTotal,statutoryLiabilities:[...liabilityTotals.values()]});
    }catch(error){res.status(error.status||400).json({error:error.message||'Payroll draft could not be created.'});}
  });

router.post('/finance/payroll/runs/:id/approve',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const run=(await client.query('SELECT id,status FROM payroll_runs WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!run)return {status:404,error:'Payroll run not found.'};
        if(run.status!=='draft')return {status:409,error:'Only a draft payroll run can be approved.'};
        await client.query("UPDATE payroll_runs SET status='approved',approved_by=$1,updated_at=now() WHERE id=$2 AND company_id=$3",[req.user.id,run.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'payroll_run_approved',run.id,JSON.stringify({approvedBy:req.user.id})]);
        return {status:200,approved:true,id:run.id};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.json(result);
    }catch{res.status(500).json({error:'Payroll approval could not be saved.'});}
  });

router.post('/finance/payroll/runs/:id/post',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const run=(await client.query('SELECT * FROM payroll_runs WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!run)return {status:404,error:'Payroll run not found.'};
        if(run.status!=='approved')return {status:409,error:'Only an approved payroll run can be posted.'};
        const blocked=await client.query("SELECT id FROM accounting_periods WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE",[req.user.company_id,run.period_end]);
        if(blocked.rowCount)return {status:409,error:'Payroll posting is blocked because its accounting period is closing or closed.'};
        const lines=(await client.query('SELECT employee_reference,component_code,component_type,amount_minor FROM payroll_run_lines WHERE company_id=$1 AND payroll_run_id=$2',[req.user.company_id,run.id])).rows;
        const sum=(predicate)=>lines.filter(predicate).reduce((n,line)=>n+Number(line.amount_minor),0);
        const gross=sum(line=>line.component_type==='earning');
        const employeePfEsi=sum(line=>line.component_type==='employee_deduction'&&['statutory_pf_employee','statutory_esi_employee'].includes(line.component_code));
        const pt=sum(line=>line.component_code==='statutory_professional_tax');
        const tds=sum(line=>line.component_code==='statutory_income_tax_tds');
        const otherEmployee=sum(line=>line.component_type==='employee_deduction'&&!['statutory_pf_employee','statutory_esi_employee','statutory_professional_tax','statutory_income_tax_tds'].includes(line.component_code));
        const employer=sum(line=>line.component_type==='employer_contribution');
        const net=Number(run.net_pay_minor);
        const debitTotal=gross+employer,creditTotal=net+employeePfEsi+otherEmployee+pt+tds+employer;
        if(debitTotal<=0||debitTotal!==creditTotal||gross!==Number(run.gross_pay_minor)||employer!==Number(run.employer_contributions_minor)||net!==Number(run.net_pay_minor))throw new Error('Payroll ledger totals do not reconcile. Posting was stopped.');
        const accountCodes=['5600','5610','2180',...(employeePfEsi+otherEmployee?['2160']:[]),...(employer?['2170']:[]),...(pt?['2100']:[]),...(tds?['2150']:[])];
        const accounts=await client.query('SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=ANY($2::text[])',[req.user.company_id,accountCodes]);
        if(accounts.rowCount!==new Set(accountCodes).size)throw new Error('One or more required payroll ledger accounts are missing. Add the approved chart-of-accounts mapping before posting.');
        const journalId=crypto.randomUUID(),periodReference=String(run.period_start).slice(0,10)+'/'+String(run.period_end).slice(0,10);
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,'INR','payroll_run',$4,$5,$6,$6)`,
          [journalId,req.user.company_id,run.period_end,run.id,'Payroll accrual · '+periodReference,debitTotal]);
        const journalLines=[
          ['5600',gross,0,'Gross salaries and wages'],
          ['5610',employer,0,'Employer statutory and other contributions'],
          ['2180',0,net,'Net salaries payable'],
          ['2160',0,employeePfEsi+otherEmployee,'Employee payroll deductions payable'],
          ['2170',0,employer,'Employer payroll contributions payable'],
          ['2100',0,pt,'Karnataka professional tax payable'],
          ['2150',0,tds,'Salary TDS payable']
        ].filter(([,debit,credit])=>debit>0||credit>0);
        for(const [index,line] of journalLines.entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [journalId,req.user.company_id,index+1,line[0],line[1],line[2],line[3]]);
        await client.query('INSERT INTO ledger_references(company_id,source_type,party_key,external_reference,journal_entry_id,due_date,expected_date) VALUES($1,$2,$3,$4,$5,$6,$6)',
          [req.user.company_id,'payroll_run','payroll',periodReference,journalId,run.payment_date||run.period_end]);
        await client.query("UPDATE payroll_statutory_liabilities SET liability_journal_id=$1 WHERE company_id=$2 AND payroll_run_id=$3",[journalId,req.user.company_id,run.id]);
        await client.query("UPDATE payroll_runs SET status='posted',journal_entry_id=$1,posted_at=now(),updated_at=now() WHERE id=$2 AND company_id=$3",
          [journalId,run.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'payroll_run_posted',run.id,JSON.stringify({journalId,debitTotal,creditTotal,employeeCount:new Set(lines.map(line=>line.employee_reference)).size})]);
        return {status:200,posted:true,id:run.id,journalId,totalDebitMinor:debitTotal,totalCreditMinor:creditTotal,currency:'INR'};
      });
      if(result.error)return res.status(result.status).json({error:result.error});
      res.status(result.status).json(result);
    }catch(error){res.status(error.status||400).json({error:error.message||'Payroll run could not be posted.'});}
  });

router.get('/finance/payroll/liabilities',requireDepartment('finance'),userLimiter,async(req,res)=>{
    try{
      const rows=await db.query(`SELECT l.id,l.payroll_run_id,l.authority_code,l.liability_type,l.due_date,l.currency,l.assessed_minor,l.paid_minor,l.status,r.period_start,r.period_end,r.status AS payroll_status,
        COALESCE((SELECT SUM(p.employee_amount_minor) FROM payroll_statutory_payments p WHERE p.company_id=l.company_id AND p.liability_id=l.id),0) AS employee_paid_minor,
        COALESCE((SELECT SUM(p.employer_amount_minor) FROM payroll_statutory_payments p WHERE p.company_id=l.company_id AND p.liability_id=l.id),0) AS employer_paid_minor,
        COALESCE((SELECT SUM(x.amount_minor) FROM payroll_run_lines x WHERE x.company_id=l.company_id AND x.payroll_run_id=l.payroll_run_id AND x.component_code=CASE WHEN l.liability_type='provident_fund' THEN 'statutory_pf_employee' WHEN l.liability_type='esi' THEN 'statutory_esi_employee' WHEN l.liability_type='professional_tax' THEN 'statutory_professional_tax' WHEN l.liability_type='income_tax' THEN 'statutory_income_tax_tds' ELSE '' END),0) AS employee_assessed_minor,
        COALESCE((SELECT SUM(x.amount_minor) FROM payroll_run_lines x WHERE x.company_id=l.company_id AND x.payroll_run_id=l.payroll_run_id AND x.component_code=CASE WHEN l.liability_type='provident_fund' THEN 'statutory_pf_employer' WHEN l.liability_type='esi' THEN 'statutory_esi_employer' ELSE '' END),0) AS employer_assessed_minor
        FROM payroll_statutory_liabilities l JOIN payroll_runs r ON r.id=l.payroll_run_id AND r.company_id=l.company_id
        WHERE l.company_id=$1 ORDER BY l.due_date DESC LIMIT 500`,[req.user.company_id]);
      res.json({liabilities:rows.rows.map(row=>({...row,assessed_minor:Number(row.assessed_minor),paid_minor:Number(row.paid_minor),outstanding_minor:Number(row.assessed_minor)-Number(row.paid_minor),employee_paid_minor:Number(row.employee_paid_minor),employer_paid_minor:Number(row.employer_paid_minor),employee_assessed_minor:Number(row.employee_assessed_minor),employer_assessed_minor:Number(row.employer_assessed_minor)}))});
    }catch{res.status(500).json({error:'Payroll statutory liabilities could not be loaded.'});}
  });

router.post('/finance/payroll/liabilities/:id/pay',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const key=String(req.get('Idempotency-Key')||'').trim();
      if(!key||key.length>160)return res.status(400).json({error:'A unique Idempotency-Key is required for every statutory remittance.'});
      const paymentDate=String(req.body?.paymentDate||new Date().toISOString().slice(0,10));
      const cashCode=String(req.body?.cashAccountCode||'1010');
      const paymentReference=String(req.body?.paymentReference||('PAY-'+key.slice(0,32))).trim().slice(0,120);
      if(!validFinanceDate(paymentDate)||!['1000','1010','1020'].includes(cashCode)||!paymentReference)return res.status(400).json({error:'Provide a valid payment date, cash/bank account and remittance reference.'});
      const employeeAmount=Number(req.body?.employeeAmountMinor??req.body?.amountMinor),employerAmount=Number(req.body?.employerAmountMinor||0);
      if(!Number.isSafeInteger(employeeAmount)||employeeAmount<0||!Number.isSafeInteger(employerAmount)||employerAmount<0||employeeAmount+employerAmount<=0)return res.status(400).json({error:'Remittance amounts must be positive integer minor units.'});
      const requestHash=hashIdempotencyPayload({liabilityId:req.params.id,paymentDate,cashCode,paymentReference,employeeAmount,employerAmount});
      const outcome=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const existing=(await client.query('SELECT id,request_hash,journal_entry_id,amount_minor FROM payroll_statutory_payments WHERE company_id=$1 AND idempotency_key=$2 FOR UPDATE',[req.user.company_id,key])).rows[0];
        if(existing){
          if(existing.request_hash!==requestHash)return {status:409,error:'This Idempotency-Key was already used for a different statutory payment.'};
          return {status:200,posted:true,idempotentReplay:true,paymentId:existing.id,journalId:existing.journal_entry_id,amountMinor:Number(existing.amount_minor)};
        }
        const liability=(await client.query(`SELECT l.*,r.period_start,r.period_end,r.status AS payroll_status
          FROM payroll_statutory_liabilities l JOIN payroll_runs r ON r.id=l.payroll_run_id AND r.company_id=l.company_id
          WHERE l.id=$1 AND l.company_id=$2 FOR UPDATE OF l,r`,[req.params.id,req.user.company_id])).rows[0];
        if(!liability)return {status:404,error:'Payroll statutory liability not found.'};
        if(liability.payroll_status!=='posted'&&liability.payroll_status!=='paid')return {status:409,error:'The payroll run must be posted before its statutory liability can be paid.'};
        if(liability.status==='disputed'||liability.status==='paid')return {status:409,error:'This statutory liability is disputed or already fully paid.'};
        const outstanding=Number(liability.assessed_minor)-Number(liability.paid_minor);
        if(outstanding<=0||employeeAmount+employerAmount>outstanding)return {status:409,error:'Remittance exceeds the remaining statutory liability.'};
        let employeePart=employeeAmount,employerPart=employerAmount,employeeCode=null,employerCode=null;
        if(liability.liability_type==='provident_fund'){employeeCode='2160';employerCode='2170';}
        else if(liability.liability_type==='esi'){employeeCode='2160';employerCode='2170';}
        else if(liability.liability_type==='professional_tax'){employeeCode='2100';if(employerAmount!==0)return {status:400,error:'Professional tax remittance must be recorded as an employee deduction.'};}
        else if(liability.liability_type==='income_tax'){employeeCode='2150';if(employerAmount!==0)return {status:400,error:'Salary TDS remittance must be recorded as an employee deduction.'};}
        else return {status:409,error:'This liability type needs a configured statutory ledger mapping before payment.'};
        if(['provident_fund','esi'].includes(liability.liability_type)){
          const componentCodes=liability.liability_type==='provident_fund'?['statutory_pf_employee','statutory_pf_employer']:['statutory_esi_employee','statutory_esi_employer'];
          const original=(await client.query('SELECT component_code,component_type,COALESCE(SUM(amount_minor),0) AS amount_minor FROM payroll_run_lines WHERE company_id=$1 AND payroll_run_id=$2 AND component_code=ANY($3::text[]) GROUP BY component_code,component_type',[req.user.company_id,liability.payroll_run_id,componentCodes])).rows;
          const paid=(await client.query('SELECT COALESCE(SUM(employee_amount_minor),0) AS employee_paid,COALESCE(SUM(employer_amount_minor),0) AS employer_paid FROM payroll_statutory_payments WHERE company_id=$1 AND liability_id=$2',[req.user.company_id,liability.id])).rows[0];
          const employeeDue=Number(original.find(x=>x.component_code===componentCodes[0])?.amount_minor||0)-Number(paid?.employee_paid||0);
          const employerDue=Number(original.find(x=>x.component_code===componentCodes[1])?.amount_minor||0)-Number(paid?.employer_paid||0);
          if(employeePart>employeeDue||employerPart>employerDue||employeePart+employerPart!==employeeAmount+employerAmount)return {status:409,error:'Employee/employer remittance split exceeds the remaining PF/ESI component balances.'};
        }else{
          const componentCode=liability.liability_type==='professional_tax'?'statutory_professional_tax':'statutory_income_tax_tds';
          const original=(await client.query('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM payroll_run_lines WHERE company_id=$1 AND payroll_run_id=$2 AND component_code=$3',[req.user.company_id,liability.payroll_run_id,componentCode])).rows[0];
          if(employeePart>Number(original?.amount||0)-Number(liability.paid_minor))return {status:409,error:'Payment exceeds the original statutory deduction.'};
        }
        const amountMinor=employeePart+employerPart,accountCodes=[employeeCode,...(employerPart>0&&employerCode?[employerCode]:[]),cashCode];
        const accounts=await client.query('SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=ANY($2::text[])',[req.user.company_id,[...new Set(accountCodes)]]);
        if(accounts.rowCount!==new Set(accountCodes).size)return {status:409,error:'Required statutory or cash ledger accounts are missing.'};
        const cash=(await client.query('SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[req.user.company_id,cashCode])).rows[0];
        if(Number(cash?.balance_minor||0)<amountMinor)return {status:409,error:'The selected cash/bank ledger balance is insufficient for this remittance.'};
        const journalId=crypto.randomUUID(),paymentId=crypto.randomUUID(),periodReference=String(liability.period_start).slice(0,10)+'/'+String(liability.period_end).slice(0,10);
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,'INR','payroll_statutory_payment',$4,$5,$6,$6)`,
          [journalId,req.user.company_id,paymentDate,paymentId,'Statutory remittance · '+liability.authority_code+' · '+periodReference,amountMinor]);
        const lines=[];
        if(employeePart>0)lines.push({code:employeeCode,debit:employeePart,credit:0});
        if(employerPart>0&&employerCode)lines.push({code:employerCode,debit:employerPart,credit:0});
        lines.push({code:cashCode,debit:0,credit:amountMinor});
        for(const [index,line] of lines.entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',[journalId,req.user.company_id,index+1,line.code,line.debit,line.credit,'Verified statutory remittance · '+liability.authority_code]);
        await client.query(`INSERT INTO payroll_statutory_payments(id,company_id,liability_id,amount_minor,employee_amount_minor,employer_amount_minor,payment_date,payment_reference,journal_entry_id,idempotency_key,request_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [paymentId,req.user.company_id,liability.id,amountMinor,employeePart,employerPart,paymentDate,paymentReference,journalId,key,requestHash]);
        const paidTotal=Number(liability.paid_minor)+amountMinor,status=paidTotal===Number(liability.assessed_minor)?'paid':'part_paid';
        await client.query('UPDATE payroll_statutory_liabilities SET paid_minor=$1,status=$2 WHERE id=$3 AND company_id=$4',[paidTotal,status,liability.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_movements(id,company_id,source_type,party_key,external_reference,amount_minor,tax_minor,journal_entry_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [crypto.randomUUID(),req.user.company_id,'payroll_statutory_payment','payroll',periodReference,amountMinor,employeePart,journalId]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'payroll_statutory_liability_paid',liability.id,JSON.stringify({paymentId,journalId,amountMinor,employeePart,employerPart,paymentReference,authorityCode:liability.authority_code})]);
        await client.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,verification_json,started_at,finished_at)
          VALUES($1,$2,'bank_payment',$3,$4,'verified',1,$5::jsonb,now(),now())`,
          [crypto.randomUUID(),req.user.company_id,paymentId,key,JSON.stringify({verified:true,journalId,amountMinor,liabilityId:liability.id,bankTransferExecuted:false})]);
        return {status:201,posted:true,paymentId,journalId,amountMinor,employeeAmountMinor:employeePart,employerAmountMinor:employerPart,status};
      });
      if(outcome.error)return res.status(outcome.status).json({error:outcome.error});
      res.status(outcome.status).json(outcome);
    }catch(error){res.status(error.status||400).json({error:error.message||'Statutory remittance could not be posted.'});}
  });

router.post('/finance/payroll/runs/:id/pay-net',requireDepartment('finance'),requireAdmin,async(req,res)=>{
    try{
      const key=String(req.get('Idempotency-Key')||'').trim(),amountMinor=Number(req.body?.amountMinor),paymentDate=String(req.body?.paymentDate||new Date().toISOString().slice(0,10));
      const cashCode=String(req.body?.cashAccountCode||'1010'),paymentReference=String(req.body?.paymentReference||('NET-'+key.slice(0,32))).trim().slice(0,120);
      if(!key||key.length>160||!Number.isSafeInteger(amountMinor)||amountMinor<=0||!validFinanceDate(paymentDate)||!['1000','1010','1020'].includes(cashCode)||!paymentReference)return res.status(400).json({error:'Provide an Idempotency-Key, positive integer amount, valid payment date, cash/bank account and payment reference.'});
      const requestHash=hashIdempotencyPayload({payrollRunId:req.params.id,amountMinor,paymentDate,cashCode,paymentReference});
      const outcome=await db.transaction(async client=>{
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[req.user.company_id]);
        const existing=(await client.query('SELECT id,request_hash,journal_entry_id,amount_minor FROM payroll_net_payments WHERE company_id=$1 AND idempotency_key=$2 FOR UPDATE',[req.user.company_id,key])).rows[0];
        if(existing){
          if(existing.request_hash!==requestHash)return {status:409,error:'This Idempotency-Key was already used for a different payroll payment.'};
          return {status:200,posted:true,idempotentReplay:true,paymentId:existing.id,journalId:existing.journal_entry_id,amountMinor:Number(existing.amount_minor)};
        }
        const run=(await client.query('SELECT * FROM payroll_runs WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id])).rows[0];
        if(!run)return {status:404,error:'Payroll run not found.'};
        if(!['posted','paid'].includes(run.status))return {status:409,error:'Only a posted payroll run can be paid.'};
        const blocked=await client.query("SELECT id FROM accounting_periods WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE",[req.user.company_id,paymentDate]);
        if(blocked.rowCount)return {status:409,error:'Salary payment is blocked because its accounting period is closing or closed.'};
        const paid=(await client.query('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM payroll_net_payments WHERE company_id=$1 AND payroll_run_id=$2',[req.user.company_id,run.id])).rows[0];
        const outstanding=Number(run.net_pay_minor)-Number(paid?.amount||0);
        if(amountMinor>outstanding||outstanding<=0)return {status:409,error:'Salary payment exceeds the remaining net payroll payable.'};
        const cash=(await client.query('SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[req.user.company_id,cashCode])).rows[0];
        if(Number(cash?.balance_minor||0)<amountMinor)return {status:409,error:'The selected cash/bank ledger balance is insufficient for this salary payment.'};
        const accounts=await client.query('SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=ANY($2::text[])',[req.user.company_id,['2180',cashCode]]);
        if(accounts.rowCount!==new Set(['2180',cashCode]).size)return {status:409,error:'Net payroll payable or cash ledger account is missing.'};
        const paymentId=crypto.randomUUID(),journalId=crypto.randomUUID();
        await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
          VALUES($1,$2,$3,'INR','payroll_net_payment',$4,$5,$6,$6)`,[journalId,req.user.company_id,paymentDate,paymentId,'Net salary payment · '+run.period_start+' / '+run.period_end,amountMinor]);
        await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,1,$3,$4,0,$5)',[journalId,req.user.company_id,'2180',amountMinor,'Net salaries payable settlement']);
        await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,2,$3,0,$4,$5)',[journalId,req.user.company_id,cashCode,amountMinor,'Verified salary bank payment']);
        await client.query(`INSERT INTO payroll_net_payments(id,company_id,payroll_run_id,amount_minor,payment_date,payment_reference,journal_entry_id,idempotency_key,request_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[paymentId,req.user.company_id,run.id,amountMinor,paymentDate,paymentReference,journalId,key,requestHash]);
        const totalPaid=Number(paid?.amount||0)+amountMinor,status=totalPaid===Number(run.net_pay_minor)?'paid':'posted';
        await client.query('UPDATE payroll_runs SET status=$1,updated_at=now() WHERE id=$2 AND company_id=$3',[status,run.id,req.user.company_id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [req.user.company_id,req.user.id,'payroll_net_salary_paid',run.id,JSON.stringify({paymentId,journalId,amountMinor,paymentReference,totalPaid,status})]);
        await client.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,verification_json,started_at,finished_at)
          VALUES($1,$2,'bank_payment',$3,$4,'verified',1,$5::jsonb,now(),now())`,
          [crypto.randomUUID(),req.user.company_id,paymentId,key,JSON.stringify({verified:true,journalId,amountMinor,payrollRunId:run.id,bankTransferExecuted:false})]);
        return {status:201,posted:true,paymentId,journalId,amountMinor,totalPaidMinor:totalPaid,status};
      });
      if(outcome.error)return res.status(outcome.status).json({error:outcome.error});
      res.status(outcome.status).json(outcome);
    }catch(error){res.status(error.status||400).json({error:error.message||'Net salary payment could not be posted.'});}
  });

  const migrationAdmin=(req,res,next)=>requireAdmin(req,res,next);
  // XLSX workbook inspection is tenant-authenticated and never writes imported records.
  router.post('/migration/workbook/sheets',migrationAdmin,async(req,res)=>{
    try{
      const encoded=req.body?.dataBase64;
      if(typeof encoded!=='string'||!encoded||encoded.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(400).json({error:'Choose a valid XLSX workbook no larger than 5 MB.'});
      const buffer=Buffer.from(encoded,'base64');
      if(!buffer.length||buffer.length>5*1024*1024)return res.status(413).json({error:'Excel workbooks must be 5 MB or smaller.'});
      const sheets=await listOfficeSheets(buffer,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.json({sheets});
    }catch(error){res.status(400).json({error:error.message||'Excel worksheets could not be read.'});}
  });
  router.post('/migration/workbook/rows',migrationAdmin,async(req,res)=>{
    try{
      const encoded=req.body?.dataBase64,sheetName=String(req.body?.sheetName||'');
      if(typeof encoded!=='string'||!encoded||encoded.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(400).json({error:'Choose a valid XLSX workbook no larger than 5 MB.'});
      const buffer=Buffer.from(encoded,'base64');
      if(!buffer.length||buffer.length>5*1024*1024)return res.status(413).json({error:'Excel workbooks must be 5 MB or smaller.'});
      const result=await extractOfficeRows(buffer,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',sheetName);
      res.json(result);
    }catch(error){res.status(400).json({error:error.message||'Excel worksheet rows could not be read.'});}
  });

  // Self-service migration centre: stage, validate, review, then explicitly commit records.
  router.get('/migration/batches',migrationAdmin,async(req,res)=>{
    try{const result=await db.query('SELECT id,source_system,entity_type,file_name,status,total_rows,valid_rows,invalid_rows,imported_rows,created_at,reviewed_at FROM migration_batches WHERE company_id=$1 ORDER BY created_at DESC LIMIT 50',[req.user.company_id]);res.json({batches:result.rows});}
    catch{res.status(500).json({error:'Migration batches could not be loaded.'});}
  });
  router.post('/migration/batches',migrationAdmin,async(req,res)=>{
    try{
      const sourceSystem=String(req.body?.sourceSystem||'').trim().slice(0,80),entityType=String(req.body?.entityType||''),fileName=String(req.body?.fileName||'import.csv').trim().slice(0,180)||'import.csv',csvText=String(req.body?.csvText||'');
      if(!sourceSystem)return res.status(400).json({error:'Choose the source system.'});
      const schema=migrationSchema(entityType);if(!schema)return res.status(400).json({error:'Choose Sales Leads, Sales Accounts or HR Employees.'});
      const department=schema.department;
      if(!['admin','developer'].includes(req.user.role)&&!(req.user.departments||[]).includes(department))return res.status(403).json({error:'Your account does not have access to this department.'});
      const workbookBase64=typeof req.body?.workbookBase64==='string'?req.body.workbookBase64:'',sheetName=String(req.body?.sheetName||'');
      let rawRows;
      if(workbookBase64){if(workbookBase64.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(workbookBase64))return res.status(400).json({error:'Choose a valid XLSX workbook no larger than 5 MB.'});const workbook=Buffer.from(workbookBase64,'base64');if(!workbook.length||workbook.length>5*1024*1024)return res.status(413).json({error:'Excel workbooks must be 5 MB or smaller.'});rawRows=(await extractOfficeRows(workbook,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',sheetName)).rows;}else rawRows=parseCsv(csvText);
      const headers=Object.keys(rawRows[0]||{}),mapping=req.body?.mapping&&typeof req.body.mapping==='object'?req.body.mapping:suggestMapping(headers,entityType);
      if(Object.entries(mapping).some(([field,header])=>!schema.fields.includes(field)||(header&&!headers.includes(String(header)))))return res.status(400).json({error:'The column mapping contains an unsupported field or source heading.'});
      const id=crypto.randomUUID(),staged=[],seen=new Set();
      for(let i=0;i<rawRows.length;i++){
        const mapped={};for(const field of schema.fields){const header=mapping[field];mapped[field]=header?rawRows[i][header]??'':'';}
        const checked=validateMigrationRow(mapped,entityType),key=entityType==='hr_employees'?String(checked.data.work_email||'').toLowerCase():entityType==='sales_accounts'?String(checked.data.name||'').toLowerCase():[checked.data.email||'',checked.data.company_name||'',checked.data.full_name||''].join('|').toLowerCase();
        if(key&&!checked.errors.length&&seen.has(key))checked.errors.push('Duplicate record within this upload');
        if(key&&!checked.errors.length)seen.add(key);
        staged.push({id:crypto.randomUUID(),rowNumber:i+2,data:checked.data,errors:checked.errors,status:checked.errors.length?'invalid':'valid'});
      }
      const validRows=staged.filter(row=>row.status==='valid').length,invalidRows=staged.length-validRows;
      await db.transaction(async client=>{
        await client.query('INSERT INTO migration_batches(id,company_id,created_by,source_system,entity_type,file_name,total_rows,valid_rows,invalid_rows,mapping_json) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)',[id,req.user.company_id,req.user.id,sourceSystem,entityType,fileName,staged.length,validRows,invalidRows,JSON.stringify(mapping)]);
        for(const row of staged)await client.query('INSERT INTO migration_batch_rows(id,batch_id,company_id,row_number,row_data,errors_json,status) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)',[row.id,id,req.user.company_id,row.rowNumber,JSON.stringify(row.data),JSON.stringify(row.errors),row.status]);
      });
      res.status(201).json({batchId:id,totalRows:staged.length,validRows,invalidRows,mapping,fields:schema.fields,required:schema.required});
    }catch(error){res.status(400).json({error:error.message||'CSV import could not be staged.'});}
  });
  router.get('/migration/batches/:id',migrationAdmin,async(req,res)=>{
    try{
      const batch=await db.query('SELECT id,source_system,entity_type,file_name,status,total_rows,valid_rows,invalid_rows,imported_rows,mapping_json,created_at,reviewed_at FROM migration_batches WHERE id=$1 AND company_id=$2',[req.params.id,req.user.company_id]);
      if(!batch.rowCount)return res.status(404).json({error:'Migration batch not found.'});
      const rows=await db.query('SELECT row_number,row_data,errors_json,status,imported_record_id FROM migration_batch_rows WHERE batch_id=$1 AND company_id=$2 ORDER BY row_number LIMIT 5000',[req.params.id,req.user.company_id]);
      res.json({batch:batch.rows[0],rows:rows.rows});
    }catch{res.status(500).json({error:'Migration review could not be loaded.'});}
  });
  router.post('/migration/batches/:id/approve',migrationAdmin,async(req,res)=>{
    try{
      const outcome=await db.transaction(async client=>{
        const found=await client.query('SELECT * FROM migration_batches WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id]),batch=found.rows[0];
        if(!batch)throw Object.assign(new Error('Migration batch not found.'),{status:404});
        if(batch.status!=='review')throw Object.assign(new Error('This migration batch has already been reviewed.'),{status:409});
        const rows=await client.query("SELECT * FROM migration_batch_rows WHERE batch_id=$1 AND company_id=$2 AND status='valid' ORDER BY row_number FOR UPDATE",[batch.id,req.user.company_id]);
        if(!rows.rowCount)throw Object.assign(new Error('There are no valid rows to import.'),{status:409});
        let imported=0,duplicates=0;
        for(const item of rows.rows){
          const data=item.row_data||{},recordId=crypto.randomUUID();let duplicate;
          if(batch.entity_type==='hr_employees')duplicate=await client.query('SELECT id FROM hr_employees WHERE company_id=$1 AND lower(work_email)=lower($2) LIMIT 1',[req.user.company_id,data.work_email]);
          else if(batch.entity_type==='sales_accounts')duplicate=await client.query('SELECT id FROM sales_accounts WHERE company_id=$1 AND lower(name)=lower($2) LIMIT 1',[req.user.company_id,data.name]);
          else duplicate=await client.query("SELECT id FROM sales_leads WHERE company_id=$1 AND lower(coalesce(email,''))=lower(coalesce($2,'')) AND lower(company_name)=lower($3) AND lower(full_name)=lower($4) LIMIT 1",[req.user.company_id,data.email,data.company_name,data.full_name]);
          if(duplicate.rowCount){await client.query("UPDATE migration_batch_rows SET status='duplicate',errors_json='[\"Matching record already exists in this workspace\"]'::jsonb WHERE id=$1 AND company_id=$2",[item.id,req.user.company_id]);duplicates++;continue;}
          if(batch.entity_type==='hr_employees'){
            await client.query('INSERT INTO hr_employees(id,company_id,full_name,work_email,job_title,department,manager_email,employment_type,status,start_date,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',[recordId,req.user.company_id,data.full_name,data.work_email,data.job_title,data.department,data.manager_email,data.employment_type||'full_time',data.status||'active',data.start_date||null,req.user.id]);
          }else if(batch.entity_type==='sales_accounts'){
            await client.query('INSERT INTO sales_accounts(id,company_id,name,industry,website,billing_email,phone,owner_email,status,notes,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',[recordId,req.user.company_id,data.name,data.industry,data.website,data.billing_email,data.phone,data.owner_email,data.status||'prospect',data.notes,req.user.id]);
          }else{
            await client.query('INSERT INTO sales_leads(id,company_id,full_name,company_name,email,phone,source,status,owner_email,notes,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',[recordId,req.user.company_id,data.full_name,data.company_name,data.email,data.phone,data.source||'other',data.status||'new',data.owner_email,data.notes,req.user.id]);
          }
          await client.query("UPDATE migration_batch_rows SET status='imported',imported_record_id=$1 WHERE id=$2 AND company_id=$3",[recordId,item.id,req.user.company_id]);imported++;
        }
        await client.query("UPDATE migration_batches SET status='imported',imported_rows=$1,reviewed_at=now() WHERE id=$2 AND company_id=$3",[imported,batch.id,req.user.company_id]);
        await auditDepartment(client,req.user,'migration_batch_imported',batch.id,{sourceSystem:batch.source_system,entityType:batch.entity_type,totalRows:batch.total_rows,importedRows:imported,duplicates,invalidRows:batch.invalid_rows});
        return {importedRows:imported,duplicateRows:duplicates,invalidRows:Number(batch.invalid_rows||0)};
      });
      res.json({approved:true,...outcome});
    }catch(error){res.status(error.status||500).json({error:error.message||'Migration import failed. No unverified financial balances were imported.'});}
  });
  router.post('/migration/batches/:id/rollback',migrationAdmin,async(req,res)=>{
    try{
      const result=await db.transaction(async client=>{
        const found=await client.query('SELECT * FROM migration_batches WHERE id=$1 AND company_id=$2 FOR UPDATE',[req.params.id,req.user.company_id]),batch=found.rows[0];
        if(!batch)throw Object.assign(new Error('Migration batch not found.'),{status:404});
        if(batch.status!=='imported')throw Object.assign(new Error('Only an imported batch can be rolled back.'),{status:409});
        const rows=await client.query("SELECT * FROM migration_batch_rows WHERE batch_id=$1 AND company_id=$2 AND status='imported' ORDER BY row_number FOR UPDATE",[batch.id,req.user.company_id]);
        let rolledBack=0,alreadyAbsent=0;
        for(const item of rows.rows){
          const recordId=item.imported_record_id;
          let record,dependencies;
          if(batch.entity_type==='hr_employees'){
            record=await client.query('SELECT id FROM hr_employees WHERE id=$1 AND company_id=$2 AND updated_at=created_at FOR UPDATE',[recordId,req.user.company_id]);
            dependencies=await client.query('SELECT EXISTS(SELECT 1 FROM hr_leave_requests WHERE company_id=$1 AND employee_id=$2) OR EXISTS(SELECT 1 FROM hr_attendance WHERE company_id=$1 AND employee_id=$2) OR EXISTS(SELECT 1 FROM hr_leave_balances WHERE company_id=$1 AND employee_id=$2) OR EXISTS(SELECT 1 FROM hr_onboarding_tasks WHERE company_id=$1 AND employee_id=$2) OR EXISTS(SELECT 1 FROM hr_performance_reviews WHERE company_id=$1 AND employee_id=$2) OR EXISTS(SELECT 1 FROM hr_payroll_items WHERE company_id=$1 AND employee_id=$2) AS has_dependencies',[req.user.company_id,recordId]);
          }else if(batch.entity_type==='sales_accounts'){
            record=await client.query('SELECT id FROM sales_accounts WHERE id=$1 AND company_id=$2 AND updated_at=created_at FOR UPDATE',[recordId,req.user.company_id]);
            dependencies=await client.query('SELECT EXISTS(SELECT 1 FROM sales_contacts WHERE company_id=$1 AND account_id=$2) OR EXISTS(SELECT 1 FROM sales_activities WHERE company_id=$1 AND account_id=$2) AS has_dependencies',[req.user.company_id,recordId]);
          }else{
            record=await client.query('SELECT id FROM sales_leads WHERE id=$1 AND company_id=$2 AND updated_at=created_at AND converted_opportunity_id IS NULL FOR UPDATE',[recordId,req.user.company_id]);
            dependencies=await client.query('SELECT EXISTS(SELECT 1 FROM sales_activities WHERE company_id=$1 AND lead_id=$2) AS has_dependencies',[req.user.company_id,recordId]);
          }
          if(!record.rowCount){
            const exists=await client.query('SELECT id FROM '+(batch.entity_type==='hr_employees'?'hr_employees':batch.entity_type==='sales_accounts'?'sales_accounts':'sales_leads')+' WHERE id=$1 AND company_id=$2',[recordId,req.user.company_id]);
            if(exists.rowCount)throw Object.assign(new Error('Rollback blocked: an imported record was edited after import or converted. Review it manually before removing it.'),{status:409});
            alreadyAbsent++;
          }else{
            if(dependencies.rows[0]?.has_dependencies)throw Object.assign(new Error('Rollback blocked: an imported record now has dependent HR or Sales records. Reassign or remove those dependencies first.'),{status:409});
            const table=batch.entity_type==='hr_employees'?'hr_employees':batch.entity_type==='sales_accounts'?'sales_accounts':'sales_leads';
            const deleted=await client.query('DELETE FROM '+table+' WHERE id=$1 AND company_id=$2',[recordId,req.user.company_id]);
            if(!deleted.rowCount)throw Object.assign(new Error('Rollback could not safely remove every imported record.'),{status:409});
            rolledBack++;
          }
          await client.query("UPDATE migration_batch_rows SET status='rolled_back',errors_json='[]'::jsonb WHERE id=$1 AND company_id=$2",[item.id,req.user.company_id]);
        }
        await client.query("UPDATE migration_batches SET status='rolled_back',reviewed_at=now() WHERE id=$1 AND company_id=$2",[batch.id,req.user.company_id]);
        await auditDepartment(client,req.user,'migration_batch_rolled_back',batch.id,{sourceSystem:batch.source_system,entityType:batch.entity_type,rolledBackRows:rolledBack,alreadyAbsentRows:alreadyAbsent});
        return {rolledBackRows:rolledBack,alreadyAbsentRows:alreadyAbsent};
      });
      res.json({rolledBack:true,...result});
    }catch(error){res.status(error.status||500).json({error:error.message||'Migration rollback failed safely. No dependent records were removed.'});}
  });
  router.post('/migration/batches/:id/cancel',migrationAdmin,async(req,res)=>{
    try{const result=await db.query("UPDATE migration_batches SET status='cancelled',reviewed_at=now() WHERE id=$1 AND company_id=$2 AND status='review' RETURNING id",[req.params.id,req.user.company_id]);if(!result.rowCount)return res.status(409).json({error:'Only a batch awaiting review can be cancelled.'});res.json({cancelled:true});}
    catch{res.status(500).json({error:'Migration batch could not be cancelled.'});}
  });

  router.use((req,res)=>res.status(501).json({error:'This AUREX endpoint is not yet migrated to PostgreSQL. SQLite remains the active production runtime.'}));
  return router;
}
