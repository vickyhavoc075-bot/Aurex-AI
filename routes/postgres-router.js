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

const SESSION_TTL_MS=12*60*60*1000;
const DEPARTMENTS=new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
const FEATURE_KEYS=new Set(['finance.overview','finance.invoices','finance.documents','finance.banking','finance.working_capital','finance.intelligence','finance.charts','finance.activity','finance.reports','finance.clients','finance.settings']);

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

  const salesAccess=requireDepartment('sales'),workforceAccess=requireDepartment('workforce');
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
      await client.query('DELETE FROM sales_opportunities WHERE id=$1 AND company_id=$2',[id,req.user.company_id]);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'sales_opportunity_deleted',id,JSON.stringify(row)]);
      await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'sales',eventType:'opportunity_deleted',sourceId:id,payload:{opportunityId:id,name:row.name,customer:row.customer_name,stage:row.stage,amountMinor:Number(row.amount_minor),currency:row.currency}});
      return {deleted:true};
    });
    if(result.notFound)return res.status(404).json({error:'Opportunity not found.'});
    res.json({deleted:true});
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
        await client.query('INSERT INTO hr_employees(id,company_id,full_name,work_email,job_title,department,manager_email,employment_type,status,start_date,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',
          [id,req.user.company_id,fullName,email,title,department,String(req.body?.managerEmail||'').trim()||null,employmentType,status,req.body?.startDate||null,req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'workforce_employee_created',id,JSON.stringify({fullName,email,title,department,employmentType,status,startDate:req.body?.startDate||null})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'employee_created',sourceId:id,payload:{employeeId:id,jobTitle:title,department,employmentType,status,startDate:req.body?.startDate||null}});
      });
      res.status(201).json({id,created:true});
    } catch(error) { res.status(error.code==='23505'?409:500).json({error:error.code==='23505'?'An employee with that work email already exists.':'Employee record could not be saved.'}); }
  });
  router.put('/departments/workforce/employees/:id',workforceAccess,userLimiter,async(req,res)=>{
    try {
      const id=String(req.params.id||''),fullName=String(req.body?.fullName||'').trim(),email=String(req.body?.workEmail||'').trim().toLowerCase(),title=String(req.body?.jobTitle||'').trim(),department=String(req.body?.department||'').trim(),employmentType=String(req.body?.employmentType||'full_time'),status=String(req.body?.status||'active');
      if(!fullName||!validEmail(email)||!title||!department||!employmentTypes.has(employmentType)||!employeeStatuses.has(status))return res.status(400).json({error:'Check the employee details and status.'});
      const result=await db.transaction(async client=>{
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
        await client.query('INSERT INTO hr_leave_requests(id,company_id,employee_id,leave_type,start_date,end_date,reason,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,req.user.company_id,employeeId,leaveType,start,end,String(req.body?.reason||'').trim()||null,req.user.id]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',[req.user.company_id,req.user.id,'workforce_leave_requested',id,JSON.stringify({employeeId,leaveType,start,end})]);
        await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:'workforce',eventType:'leave_requested',sourceId:id,payload:{leaveRequestId:id,employeeId,leaveType,startDate:start,endDate:end,status:'pending'}});
      });
      res.status(201).json({id,created:true});
    } catch { res.status(500).json({error:'Leave request could not be saved.'}); }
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
      const transaction={...(req.body?.transaction||{})};
      const company=(await db.query('SELECT base_currency FROM companies WHERE id=$1',[req.user.company_id])).rows[0];
      if(!company)throw Object.assign(new Error('Company ledger was not found.'),{status:404});
      const requestedCurrency=String(transaction.currency||company.base_currency).toUpperCase();
      if(requestedCurrency!==String(company.base_currency).toUpperCase()){
        const fx=await fetchFxRate(db,requestedCurrency,company.base_currency,{date:String(transaction.date||'')});
        if(fx.stale)throw Object.assign(new Error('The exchange-rate provider returned only a stale cached rate. Foreign-currency posting is paused until a fresh rate is available.'),{status:503});
        transaction.fxRate=fx;
      }
      const result=await postTransactionPostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,transaction,documentId:req.body?.documentId||null,idempotencyKey:req.get('Idempotency-Key')||null});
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


  // India bank connectivity: consent-first Account Aggregator flow. Imported transactions
  // remain unmatched until a human maps them to the accounting ledger.
  router.get('/banking/status',async(_req,res)=>{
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
      const result=await postOpeningBalancesPostgres(db,{companyId:req.user.company_id,actorUserId:req.user.id,date:String(req.body?.date||''),input:req.body?.lines});
      res.status(201).json(result);
    } catch(error) {
      if(error?.code==='23505')return res.status(409).json({error:'Opening balances conflict with an existing ledger record.'});
      res.status(error.status||400).json({error:error.message||'Opening balances could not be posted.'});
    }
  });
  router.post('/ledger/reconcile-bank',async(req,res)=>{
    try {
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
  router.get('/finance/open-items',async(req,res)=>{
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
    try { const target=await saveBudgetTarget(db,req.body||{},req.user.company_id);res.status(201).json({target}); }
    catch(error) { res.status(400).json({error:error.message||'Budget target could not be saved.'}); }
  });
  router.get('/autonomy/insights',async(req,res)=>{
    res.json({insights:await listAutonomyInsights(db,req.user.company_id)});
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


  const validFinanceDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))&&!Number.isNaN(Date.parse(String(value)+'T00:00:00Z'))&&new Date(String(value)+'T00:00:00Z').toISOString().slice(0,10)===String(value);
  const payrollComponents=(items,type,employeeId)=>{
    const grouped=new Map();
    for(const [index,item] of (Array.isArray(items)?items:[]).entries()){
      const amount=Number(item?.amountMinor);
      if(!Number.isSafeInteger(amount)||amount<0)throw new Error('Payroll component amounts must be non-negative safe integer minor units.');
      const code=type+'_'+String(item?.componentCode||item?.code||(index+1)).toLowerCase().replace(/[^a-z0-9_]/g,'_').slice(0,50);
      const prior=grouped.get(code)||{id:crypto.randomUUID(),companyId:null,employeeId,componentCode:code,componentType:type,amountMinor:0,metadata:{label:String(item?.label||code).slice(0,120)}};
      prior.amountMinor+=amount;
      if(!Number.isSafeInteger(prior.amountMinor))throw new Error('Payroll component total exceeds safe integer precision.');
      grouped.set(code,prior);
    }
    return [...grouped.values()];
  };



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
        await client.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,verification_json,started_at,finished_at)
          VALUES($1,$2,'bank_payment',$3,$4,'verified',1,$5::jsonb,now(),now())`,
          [crypto.randomUUID(),req.user.company_id,intentId,row.id,JSON.stringify({verified:true,bankInstructionCreated:true,externalTransferSent:false,status:'awaiting_bank_execution'})]);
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
        const updated=await client.query('UPDATE department_work_items SET status=$1,updated_by=$2,updated_at=now() WHERE id=$3 AND company_id=$4 AND department=$5 RETURNING id,title,status',[payload.status,req.user.id,payload.workItemId,req.user.company_id,payload.department]);
        if(!updated.rowCount)throw new Error('Department work item not found in this company.');
        const verified=(await client.query('SELECT id,title,status FROM department_work_items WHERE id=$1 AND company_id=$2 AND department=$3',[payload.workItemId,req.user.company_id,payload.department])).rows[0];
        outcome={...outcome,verified:Boolean(verified&&verified.status===payload.status),entityId:payload.workItemId,value:verified||null};
        if(!outcome.verified)throw new Error('Department work item update could not be verified.');
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:payload.department,eventType:'work_item_status_changed',sourceId:payload.workItemId+':'+payload.status,payload:{workItemId:payload.workItemId,status:payload.status,origin:'approved_ai_action'}});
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
        const event=await publishDepartmentEvent(client,{companyId:req.user.company_id,actorUserId:req.user.id,sourceDepartment:payload.department,eventType:'operational_record_status_changed',sourceId:payload.recordId+':'+payload.status,payload:{recordId:payload.recordId,status:payload.status,origin:'approved_ai_action'}});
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
  router.use((req,res)=>res.status(501).json({error:'This AUREX endpoint is not yet migrated to PostgreSQL. SQLite remains the active production runtime.'}));
  return router;
}
