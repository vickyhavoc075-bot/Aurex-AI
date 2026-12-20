import test from 'node:test';
import assert from 'node:assert/strict';
import { startDocumentWorker } from '../document-worker.js';

test('PostgreSQL document worker claims a job and reads its bytes from object storage', async () => {
  const calls=[];
  let transactions=0;
  const job={
    id:'123e4567-e89b-12d3-a456-426614174000',
    company_id:'company-1',
    file_name:'invoice.pdf',
    mime_type:'application/pdf',
    storage_key:'companies/company-1/documents/123e4567-e89b-12d3-a456-426614174000'
  };
  const db={
    async transaction(work) {
      transactions++;
      const client={async query(sql,values=[]) {
        calls.push({sql,values});
        if(sql.includes('SELECT id FROM company_documents')) return {rows:[{id:job.id}]};
        if(sql.includes('RETURNING *')) return {rows:[job]};
        return {rows:[],rowCount:1};
      }};
      return work(client);
    },
    async query(sql,values=[]) { calls.push({sql,values}); return {rows:[],rowCount:1}; }
  };
  const downloaded=[];
  const storage={async download(key){downloaded.push(key);return Buffer.from('%PDF-1.4 test document');}};
  const openai={responses:{async create(){
    return {output_text:JSON.stringify({
      document_type:'other',needs_review:[],confidence:'high'
    })};
  }}};
  const worker=startDocumentWorker(db,openai,{intervalMs:100000,storage});
  const pending=worker.tick();
  await pending;
  worker.stop();
  assert.equal(downloaded.length,1);
  assert.equal(downloaded[0],job.storage_key);
  assert.equal(transactions,2);
  assert.ok(calls.some(call=>call.sql.includes('FOR UPDATE SKIP LOCKED')));
  const save=calls.find(call=>call.sql.includes('extraction_status=$1'));
  assert.ok(save);
  assert.equal(save.values[0],'ready_for_review');
  assert.ok(save.sql.includes('extraction_json=$2::jsonb'));
});


test('PostgreSQL document worker preserves missing statement balances as null',async()=>{
 const calls=[];
 const job={id:'doc-null-pg',company_id:'company-1',file_name:'statement.csv',mime_type:'text/csv',storage_key:'companies/company-1/documents/doc-null-pg'};
 let transactions=0;
 const db={
  async transaction(work){
   transactions++;
   return work({async query(sql,values=[]){
    calls.push({sql,values});
    if(sql.includes('SELECT id FROM company_documents'))return {rows:[{id:job.id}],rowCount:1};
    if(sql.includes('RETURNING *'))return {rows:[job],rowCount:1};
    if(sql.includes('SELECT base_currency FROM companies'))return {rows:[{base_currency:'INR'}],rowCount:1};
    if(sql.includes('INSERT INTO bank_statement_imports'))return {rows:[{id:'import-null-pg'}],rowCount:1};
    return {rows:[],rowCount:1};
   }});
  },
  async query(sql,values=[]){calls.push({sql,values});return {rows:[],rowCount:1};}
 };
 const extracted={document_type:'bank_statement',statement_start:null,statement_end:null,opening_balance:null,closing_balance:null,
  currency:'INR',bank_name:'Test Bank',account_last4:'1234',bank_transactions:[],confidence:'medium',needs_review:['Missing balances']};
 const storage={async download(){return Buffer.from('Date,Description,Amount');}};
 const openai={responses:{async create(){return {output_text:JSON.stringify(extracted)};}}};
 const worker=startDocumentWorker(db,openai,{intervalMs:100000,storage});
 try{
  await worker.tick();
  const insert=calls.find(call=>call.sql.includes('INSERT INTO bank_statement_imports'));
  assert.ok(insert);
  assert.equal(insert.values[5],null);
  assert.equal(insert.values[6],null);
  assert.equal(transactions,2);
 }finally{worker.stop();}
});
