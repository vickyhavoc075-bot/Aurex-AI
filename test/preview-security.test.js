import test from 'node:test';
import assert from 'node:assert/strict';
import { readPreviewAccessConfig } from '../preview-security.js';

test('development and tests may omit the shared preview access gate',()=>{
  assert.deepEqual(readPreviewAccessConfig({nodeEnv:'test',username:'',password:''}),{accessUsername:'',accessPassword:'',accessGateEnabled:false});
});
test('production refuses to start without both preview credentials',()=>{
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'production',hosted:false,username:'',password:''}),/Production requires/);
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'development',hosted:true,username:'',password:''}),/Production requires/);
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'production',username:'preview',password:''}),/Set both/);
});
test('production refuses weak preview passwords',()=>{
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'production',username:'preview',password:'short'}),/at least 24 characters/);
});
test('production accepts a long password and development rejects partial credentials',()=>{
  assert.equal(readPreviewAccessConfig({nodeEnv:'production',username:'preview',password:'a'.repeat(24)}).accessGateEnabled,true);
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'development',username:'preview',password:''}),/Set both/);
});

test('prototype keeps HTTPS and employee-session protections without a browser Basic Auth challenge',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const trust=source.indexOf("app.set('trust proxy', 1)");
  const redirect=source.indexOf("if (process.env.NODE_ENV === 'production' && !req.secure)");
  const authLimiter=source.indexOf('const previewAuthLimiter = rateLimit');
  assert.ok(trust>=0&&redirect>trust&&authLimiter>redirect,'TLS redirect and failed-login limiter must remain in place');
  assert.match(source,/HTTP Basic preview authentication removed/,'the prototype must not trigger a browser Basic Auth prompt');
  assert.equal(source.includes('WWW-Authenticate'),false,'no HTTP Basic challenge header may be sent');
});
test('hosted production APIs fail closed when persistent database storage is not configured',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(source, /if \(process\.env\.NODE_ENV === 'production' \|\| process\.env\.RENDER_SERVICE_ID\) \{\s*app\.use\('\/api', \(req,res,next\) => \{\s*if \(req\.path === '\/health'\) return next\(\);\s*return requirePersistentTenantData\(req,res,next\);/);
});

test('protected state-changing API requests require a matching Origin header',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(source, /if \(accessGateEnabled && \['POST','PUT','PATCH','DELETE'\]\.includes\(req\.method\)\) \{\s*const expectedOrigin = `\$\{req\.protocol\}:\/\/\$\{req\.get\('host'\)\}`;\s*if \(!req\.headers\.origin \|\| req\.headers\.origin !== expectedOrigin \|\| req\.get\('sec-fetch-site'\) === 'cross-site'\)/);
});
