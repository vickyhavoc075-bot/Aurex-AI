import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeActionPayload, runPredictiveAnomalyScan } from '../ai-intelligence-engine.js';

test('AI action payload accepts only bounded sales follow-up actions',()=>{
  assert.deepEqual(normalizeActionPayload('sales.set_next_action',{opportunityId:'opp-1',nextAction:'Call customer'}),{
    opportunityId:'opp-1',nextAction:'Call customer'
  });
  assert.throws(()=>normalizeActionPayload('finance.make_payment',{amount:500}),/not supported/);
  assert.throws(()=>normalizeActionPayload('sales.set_next_action',{opportunityId:'',nextAction:'Call'}),/required/);
});

test('predictive scan creates a tenant-scoped expense anomaly with period evidence',async()=>{
  const calls=[];
  const db={async query(sql,values=[]){
    calls.push({sql,values});
    if(sql==='SELECT id,base_currency FROM companies')return {rows:[{id:'tenant-a',base_currency:'INR'}]};
    if(sql.includes('FROM journal_entries')){
      const isCurrent=values[2]==='2026-12-20';
      return {rows:[isCurrent?{expenses:'180000',revenue:'70000'}:{expenses:'100000',revenue:'120000'}]};
    }
    if(sql.includes('INSERT INTO autonomy_insights'))return {rowCount:1,rows:[]};
    throw new Error('Unexpected query: '+sql);
  }};
  const findings=await runPredictiveAnomalyScan(db,{asOf:new Date('2026-12-20T12:00:00.000Z')});
  assert.ok(findings.some(item=>item.key==='tenant-a:predictive:expense-spike:2026-12-01'));
  const insert=calls.find(item=>item.sql.includes('INSERT INTO autonomy_insights'));
  assert.ok(insert);
  assert.equal(insert.values[1],'tenant-a');
  assert.match(insert.values[4],/150% higher/);
});
