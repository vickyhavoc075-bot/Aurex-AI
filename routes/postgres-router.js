import express from 'express';
import crypto from 'node:crypto';
import { DEFAULT_CHART_OF_ACCOUNTS } from '../ledger-engine.js';

const SESSION_TTL_MS=12*60*60*1000;
const DEPARTMENTS=new Set(['finance']);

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
function pgError(error) {
  if(error?.code==='23505')return 409;
  if(error?.code==='23503')return 400;
  return 500;
}

export function createPostgresRouter({db,accessGateEnabled=false}) {
  const router=express.Router();
  const sessionLimiter=(req,res,next)=>next();
  const userLimiter=(req,res,next)=>next();

  router.get('/health',async(_req,res)=>{
    try { await db.query('SELECT 1'); res.json({ok:true,database:'postgresql'}); }
    catch { res.status(503).json({ok:false,database:'unavailable'}); }
  });

  router.get('/auth/status',async(_req,res)=>{
    const result=await db.query('SELECT COUNT(*)::int AS count FROM app_users');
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
        await client.query("INSERT INTO companies(id,name,base_currency) VALUES('aurex-platform','AUREX Platform','INR') ON CONFLICT(id) DO NOTHING");
        await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,'aurex-platform','developer','[]'::jsonb)",
          [crypto.randomUUID(),email,hash,salt]);
      });
      res.status(201).json({created:true});
    } catch(error) { if(error.message==='DEVELOPER_EXISTS')return res.status(409).json({error:'A platform developer account already exists.'});res.status(pgError(error)).json({error:'Platform developer account could not be created.'}); }
  });

  router.post('/auth/bootstrap-admin',sessionLimiter,async(req,res)=>{
    try {
      if(process.env.NODE_ENV==='production'&&!accessGateEnabled)return res.status(503).json({error:'Protected preview access must be configured before the first administrator can be created.'});
      const count=await db.query('SELECT COUNT(*)::int AS count FROM app_users');
      if(Number(count.rows[0]?.count||0)>0)return res.status(409).json({error:'An employee account already exists.'});
      const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
      const companyName=String(req.body?.companyName||'').trim().slice(0,140);
      if(!validEmail(email))return res.status(400).json({error:'Enter a valid administrator email.'});
      if(password.length<12||password.length>128)return res.status(400).json({error:'Use a password between 12 and 128 characters.'});
      if(!companyName)return res.status(400).json({error:'Enter your company name to create its workspace.'});
      const {salt,hash}=await hashAccountPassword(password),userId=crypto.randomUUID(),companyId=crypto.randomUUID();
      await db.transaction(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(724190340)');
        const again=await client.query('SELECT COUNT(*)::int AS count FROM app_users');
        if(Number(again.rows[0]?.count||0)>0)throw new Error('An administrator account was already created. Sign in instead.');
        await client.query('INSERT INTO companies(id,name,base_currency) VALUES($1,$2,$3)',[companyId,companyName,'INR']);
        for(const account of DEFAULT_CHART_OF_ACCOUNTS) {
          await client.query('INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES($1,$2,$3,$4,$5)',
            [companyId,account.code,account.name,account.type,account.normalBalance]);
        }
        await client.query("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES($1,$2,$3,$4,1,0,$5,'admin',$6::jsonb)",
          [userId,email,hash,salt,companyId,JSON.stringify(['finance'])]);
        await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
          [companyId,userId,'company_workspace_created',companyId,JSON.stringify({name:companyName,adminEmail:email,initialSetup:true})]);
      });
      res.status(201).json({created:true,companyName});
    } catch(error) { res.status(pgError(error)).json({error:error.message==='An administrator account was already created. Sign in instead.'?error.message:'Administrator account could not be created.'}); }
  });

  router.post('/auth/login',sessionLimiter,async(req,res)=>{
    try {
      const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
      if(!validEmail(email)||password.length<12||password.length>128)return res.status(400).json({error:'Enter your registered work email and password.'});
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

  router.get('/account/config',requireAdmin,(_req,res)=>{
    res.json({maxActiveUsers:3,selfRegistrationEnabled:false,emailVerificationEnabled:false,signInEnabled:true});
  });

  router.get('/account/users',requireAdmin,async(req,res)=>{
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
      if(!['admin','user'].includes(role))return res.status(400).json({error:'Choose Admin or User. Developer access is reserved for platform operators.'});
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
      if(!['admin','user'].includes(role))return res.status(400).json({error:'Choose Admin or User. Developer access is reserved for platform operators.'});
      if(!departments.length||departments.some(value=>!DEPARTMENTS.has(value)))return res.status(400).json({error:'Select valid department permissions.'});
      const result=await db.transaction(async client=>{
        const updated=await client.query('UPDATE app_users SET role=$1,departments_json=$2::jsonb,updated_at=now() WHERE id=$3 AND company_id=$4',[role,JSON.stringify(departments),id,req.user.company_id]);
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
      const result=await client.query('UPDATE app_users SET active=0,updated_at=now() WHERE id=$1 AND company_id=$2 AND active=1',[id,req.user.company_id]);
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
      const updated=await client.query('UPDATE app_users SET active=1,updated_at=now() WHERE id=$1 AND company_id=$2 AND active=0',[id,req.user.company_id]);
      if(updated.rowCount)await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [req.user.company_id,req.user.id,'employee_enabled',id,JSON.stringify({seatLimit:3})]);
      return {changes:updated.rowCount,limit:false};
    });
    if(result.limit)return res.status(409).json({error:'This company already has 3 active employees. Disable another employee before reactivating this account.'});
    if(!result.changes)return res.status(404).json({error:'Disabled employee account not found.'});
    res.json({enabled:true});
  });

  router.post('/account/change-password',async(req,res)=>{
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

  router.use((req,res)=>res.status(501).json({error:'This AUREX endpoint is not yet migrated to PostgreSQL. SQLite remains the active production runtime.'}));
  return router;
}
