import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {ensureFxSchema,fetchFxRate,validateCurrencyCode} from '../fx-engine.js';

function fixture(){
 const db=new Database(':memory:');
 db.exec("CREATE TABLE companies(id TEXT PRIMARY KEY,name TEXT,base_currency TEXT NOT NULL DEFAULT 'INR')");
 db.exec("INSERT INTO companies(id,name,base_currency) VALUES('demo-company','Demo','INR')");
 ensureFxSchema(db);return db;
}
test('FX schema keeps accounting base currency separate from display currency',()=>{
 const db=fixture();const row=db.prepare('SELECT base_currency,display_currency FROM companies').get();
 assert.equal(row.base_currency,'INR');assert.equal(row.display_currency,'INR');db.close();
});
test('latest FX rates are validated and cached',async()=>{
 const db=fixture(),now=Date.parse('2026-12-12T00:00:00Z');
 const rate=await fetchFxRate(db,'INR','USD',{now,fetchImpl:async()=>({ok:true,json:async()=>({date:'2026-12-11',rates:{USD:0.0121}})})});
 assert.equal(rate.rate,0.0121);assert.equal(rate.rateDate,'2026-12-11');assert.equal(rate.stale,false);
 const cached=await fetchFxRate(db,'INR','USD',{now:now+1000,fetchImpl:async()=>{throw new Error('should use cache')}});
 assert.equal(cached.rate,0.0121);db.close();
});
test('provider failure uses a visibly stale cached rate only within the allowed fallback window',async()=>{
 const db=fixture(),now=Date.parse('2026-12-12T00:00:00Z');
 await fetchFxRate(db,'INR','USD',{now,fetchImpl:async()=>({ok:true,json:async()=>({date:'2026-12-11',rates:{USD:0.0121}})})});
 const result=await fetchFxRate(db,'INR','USD',{now:now+7*60*60*1000,fetchImpl:async()=>{throw new Error('offline')}});
 assert.equal(result.stale,true);assert.ok(result.warning);db.close();
});
test('invalid currency codes are rejected',()=>{
 assert.throws(()=>validateCurrencyCode('US'));assert.throws(()=>validateCurrencyCode('USDD'));assert.throws(()=>validateCurrencyCode('ZZZ'));
});


test('FX lookup rejects impossible and future historical dates before calling the provider',async()=>{
 const db=fixture();let called=false;
 const fetchImpl=async()=>{called=true;throw new Error('must not be called')};
 await assert.rejects(fetchFxRate(db,'INR','USD',{date:'2026-02-30',now:Date.parse('2026-12-12T00:00:00Z'),fetchImpl}),/valid date/);
 await assert.rejects(fetchFxRate(db,'INR','USD',{date:'2026-12-13',now:Date.parse('2026-12-12T00:00:00Z'),fetchImpl}),/valid date/);
 assert.equal(called,false);db.close();
});


test('identity FX rates still validate historical dates',async()=>{
 const db=fixture();
 await assert.rejects(fetchFxRate(db,'INR','INR',{date:'2026-02-30',now:Date.parse('2026-12-12T00:00:00Z')}),/valid date/);
 const result=await fetchFxRate(db,'INR','INR',{date:'2026-12-11',now:Date.parse('2026-12-12T00:00:00Z')});
 assert.equal(result.rateDate,'2026-12-11');db.close();
});
