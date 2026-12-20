import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {ensureAutonomySchema} from '../autonomy-engine.js';
import {startDocumentWorker} from '../document-worker.js';

test('AI bank statement reading stores review rows without creating cash ledger entries',async()=>{
 const db=new Database(':memory:');
 db.exec("CREATE TABLE companies(id TEXT PRIMARY KEY,name TEXT,base_currency TEXT); INSERT INTO companies VALUES('co-1','Test Co','INR'); CREATE TABLE journal_entries(id TEXT PRIMARY KEY,company_id TEXT);");
 ensureAutonomySchema(db);
 const extracted={document_type:'bank_statement',statement_start:'2026-12-01',statement_end:'2026-12-31',
  opening_balance:10000,closing_balance:11250,currency:'INR',bank_name:'Test Bank',account_last4:'1234',
  bank_transactions:[{date:'2026-12-01',description:'Customer receipt',amount:1250,direction:'credit',balance:11250,reference:'R-1'}],
  confidence:'high',needs_review:[]};
 const openai={responses:{create:async()=>({output_text:JSON.stringify(extracted)})}};
 const worker=startDocumentWorker(db,openai);
 try{
  const csv=Buffer.from('Date,Description,Amount\n2026-12-01,Customer receipt,1250.00\n');
  db.prepare(`INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,file_data,extraction_status)
   VALUES('doc-1','co-1','Client A','bank','statement.csv','text/csv',?,?,?,'queued')`).run(csv.length,'sha256-test',csv);
  await worker.tick();
  const doc=db.prepare('SELECT extraction_status FROM company_documents WHERE id=?').get('doc-1');
  const imp=db.prepare('SELECT * FROM bank_statement_imports WHERE document_id=?').get('doc-1');
  const lines=db.prepare('SELECT * FROM bank_statement_import_lines WHERE import_id=?').all(imp.id);
  assert.equal(doc.extraction_status,'ready_for_review');assert.equal(imp.status,'needs_review');
  assert.equal(lines.length,1);assert.equal(lines[0].amount_minor,125000);assert.equal(lines[0].status,'pending_review');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n,0);
 }finally{worker.stop();db.close()}
});


test('stale processing documents recover after restart without duplicating bank statement lines',async()=>{
 const db=new Database(':memory:');
 db.exec("CREATE TABLE companies(id TEXT PRIMARY KEY,name TEXT,base_currency TEXT); INSERT INTO companies VALUES('co-1','Test Co','INR'); CREATE TABLE journal_entries(id TEXT PRIMARY KEY,company_id TEXT);");
 ensureAutonomySchema(db);
 const extracted={document_type:'bank_statement',statement_start:'2026-12-01',statement_end:'2026-12-31',opening_balance:10000,closing_balance:11250,currency:'INR',bank_name:'Test Bank',account_last4:'1234',bank_transactions:[{date:'2026-12-01',description:'Customer receipt',amount:1250,direction:'credit',balance:11250,reference:'R-1'}],confidence:'high',needs_review:[]};
 const openai={responses:{create:async()=>({output_text:JSON.stringify(extracted)})}};
 const worker=startDocumentWorker(db,openai);
 const csv=Buffer.from('Date,Description,Amount\\n2026-12-01,Customer receipt,1250.00\\n');
 db.prepare("INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,file_data,extraction_status,updated_at) VALUES('doc-stale','co-1','Client A','bank','statement.csv','text/csv',?,?,?,'processing','2000-01-01 00:00:00')").run(csv.length,'sha256-stale',csv);
 try{
  await worker.tick();
  assert.equal(db.prepare("SELECT extraction_status FROM company_documents WHERE id='doc-stale'").get().extraction_status,'ready_for_review');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bank_statement_import_lines').get().n,1);
  db.prepare("UPDATE company_documents SET extraction_status='queued' WHERE id='doc-stale'").run();
  await worker.tick();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bank_statement_import_lines').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n,0);
 }finally{worker.stop();db.close()}
});


test('unknown bank statement balances remain null instead of becoming zero',async()=>{
 const db=new Database(':memory:');
 db.exec("CREATE TABLE companies(id TEXT PRIMARY KEY,name TEXT,base_currency TEXT); INSERT INTO companies VALUES('co-1','Test Co','INR'); CREATE TABLE journal_entries(id TEXT PRIMARY KEY,company_id TEXT);");
 ensureAutonomySchema(db);
 const extracted={document_type:'bank_statement',statement_start:null,statement_end:null,
  opening_balance:null,closing_balance:null,currency:'INR',bank_name:'Test Bank',account_last4:'1234',
  bank_transactions:[],confidence:'medium',needs_review:['Opening and closing balances are not visible']};
 const openai={responses:{create:async()=>({output_text:JSON.stringify(extracted)})}};
 const worker=startDocumentWorker(db,openai);
 try{
  const csv=Buffer.from('Date,Description,Amount\\n');
  db.prepare(`INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,file_data,extraction_status)
   VALUES('doc-null-balances','co-1','Client A','bank','statement.csv','text/csv',?,?,?,'queued')`).run(csv.length,'sha256-null',csv);
  await worker.tick();
  const imp=db.prepare('SELECT opening_balance,closing_balance FROM bank_statement_imports WHERE document_id=?').get('doc-null-balances');
  assert.equal(imp.opening_balance,null);
  assert.equal(imp.closing_balance,null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n,0);
 }finally{worker.stop();db.close()}
});
