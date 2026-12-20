import crypto from 'node:crypto';
import { extractOfficeText } from './office-reader.js';
import { toMinorUnits } from './ledger-engine.js';
import { createDocumentStorage } from './storage/neon-object-storage.js';

const OFFICE_MIME=new Set(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/csv']);
const SUPPORTED = new Set(['application/pdf','image/jpeg','image/png','image/webp',...OFFICE_MIME]);
function validISODate(value) {
  const date=String(value||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const parsed=new Date(date+'T00:00:00Z');
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
}

export async function extractDocument(openai, fileName, mimeType, bytes) {
  if (!SUPPORTED.has(mimeType)) throw new Error('Automatic reading supports PDF, JPG, PNG, WEBP, XLSX, DOCX and CSV. Legacy XLS and DOC files are not supported.');
  const dataBase64=bytes.toString('base64');
  const signature={
    'application/pdf':bytes.subarray(0,5).toString('ascii')==='%PDF-',
    'image/jpeg':bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,
    'image/png':bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
    'image/webp':bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'
  };
  if(SUPPORTED.has(mimeType)&&!OFFICE_MIME.has(mimeType)&&!signature[mimeType]) throw new Error('The file content does not match its declared format.');
  const dataUrl='data:'+mimeType+';base64,'+dataBase64;
  const office=OFFICE_MIME.has(mimeType)?await extractOfficeText(bytes,mimeType):null;
  const content=office?[{type:'input_text',text:'Extracted document contents. Preserve rows, dates, signs and values exactly:\\n'+office}]:mimeType==='application/pdf'
    ?[{type:'input_file',filename:String(fileName||'document.pdf').slice(0,180),file_data:dataUrl}]
    :[{type:'input_image',image_url:dataUrl,detail:'high'}];
  const response=await openai.responses.create({
    model:String(process.env.OPENAI_DOCUMENT_MODEL||'gpt-4.1-nano'),
    instructions:'Read this business document carefully. Never guess. Return JSON with document_type (sales_invoice, supplier_bill, receipt, bank_statement, tax_document, purchase_order, credit_note, contract, payroll, inventory_document, other), party_name, document_number, document_date, due_date, currency, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_status (paid, unpaid, part_paid, unknown), line_items array of description, quantity, unit_price and amount, statement_start, statement_end, opening_balance, closing_balance, bank_name, account_last4, and bank_transactions array of date, description, amount, direction (credit or debit), balance and reference, tax_ids array, notes array, confidence (high, medium, low), and needs_review array. Use null for missing or uncertain fields. Do not infer missing balances, payment status, or dates. Mark any ambiguous or conflicting value in needs_review. Never create ledger entries from a bank statement; it is source evidence only. Never create ledger entries from a statement; it is source evidence only.',
    input:[{role:'user',content:[{type:'input_text',text:'Extract the contents and relevant business information from: '+String(fileName||'uploaded document').slice(0,180)},...content]}],
    text:{format:{type:'json_object'}},max_output_tokens:3000,store:false
  },{timeout:45000,maxRetries:0});
  const extracted=JSON.parse((response.output_text||'').trim());
  if(!extracted||typeof extracted!=='object'||!Array.isArray(extracted.needs_review)) throw new Error('The document reader returned an incomplete result.');
  return extracted;
}

function startPostgresDocumentWorker(db,openai,{intervalMs=1000,onError=()=>{},storage:providedStorage=null}={}) {
  const storage=providedStorage||createDocumentStorage();
  let busy=false,stopped=false,currentTick=null;
  const tick=()=>{
    if(stopped)return Promise.resolve();
    if(busy)return currentTick;
    busy=true;
    currentTick=(async()=>{
    let job=null;
    try {
      job=await db.transaction(async client=>{
        await client.query(`UPDATE company_documents SET extraction_status='queued',updated_at=now()
          WHERE extraction_status='processing' AND updated_at < now()-interval '10 minutes'`);
        const candidate=await client.query(`SELECT id FROM company_documents
          WHERE extraction_status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
        if(!candidate.rows[0])return null;
        const claimed=await client.query(`UPDATE company_documents SET extraction_status='processing',updated_at=now()
          WHERE id=$1 AND extraction_status='queued' RETURNING *`,[candidate.rows[0].id]);
        return claimed.rows[0]||null;
      });
      if(!job)return;
      if(!openai) throw new Error('Document reading is not configured. Set OPENAI_API_KEY on the server.');
      const bytes=await storage.download(job.storage_key);
      const extracted=await extractDocument(openai,job.file_name,job.mime_type,bytes);
      const status=extracted.confidence==='low'||extracted.needs_review.length?'needs_review':'ready_for_review';
      await db.transaction(async client=>{
        if(extracted.document_type==='bank_statement'&&Array.isArray(extracted.bank_transactions)){
          const companyResult=await client.query('SELECT base_currency FROM companies WHERE id=$1',[job.company_id]);
          const company=companyResult.rows[0];
          const requestedCurrency=String(extracted.currency||company?.base_currency||'INR').toUpperCase();
          const currency=/^[A-Z]{3}$/.test(requestedCurrency)?requestedCurrency:(company?.base_currency||'INR');
          const importId=crypto.randomUUID();
          const inserted=await client.query(`INSERT INTO bank_statement_imports(id,company_id,document_id,statement_start,statement_end,opening_balance,closing_balance,currency,bank_name,account_last4,status)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'needs_review') ON CONFLICT(document_id) DO NOTHING RETURNING id`,
            [importId,job.company_id,job.id,validISODate(extracted.statement_start)?extracted.statement_start:null,validISODate(extracted.statement_end)?extracted.statement_end:null,
              extracted.opening_balance!==null&&extracted.opening_balance!==undefined&&extracted.opening_balance!==''&&Number.isFinite(Number(extracted.opening_balance))?Number(extracted.opening_balance):null,
              extracted.closing_balance!==null&&extracted.closing_balance!==undefined&&extracted.closing_balance!==''&&Number.isFinite(Number(extracted.closing_balance))?Number(extracted.closing_balance):null,
              currency,String(extracted.bank_name||'').slice(0,120),String(extracted.account_last4||'').slice(-4)]);
          const savedImportId=inserted.rows[0]?.id||(await client.query('SELECT id FROM bank_statement_imports WHERE document_id=$1',[job.id])).rows[0]?.id;
          if(!savedImportId)throw new Error('Bank statement import could not be persisted.');
          for(const [lineIndex,line] of extracted.bank_transactions.slice(0,5000).entries()){
            const amount=Number(line.amount),direction=line.direction==='credit'?'credit':line.direction==='debit'?'debit':null;
            if(!direction||!Number.isFinite(amount)||amount<=0||!validISODate(line.date))continue;
            let amountMinor;try{amountMinor=toMinorUnits(amount,currency)}catch{continue}
            let balanceMinor=null;if(line.balance!=null&&Number.isFinite(Number(line.balance))){try{balanceMinor=toMinorUnits(Number(line.balance),currency)}catch{}}
            const lineId=crypto.createHash('sha256').update(job.id+':'+lineIndex).digest('hex');
            await client.query(`INSERT INTO bank_statement_import_lines(id,import_id,company_id,line_date,description,amount_minor,direction,balance_minor,reference)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
              [lineId,savedImportId,job.company_id,String(line.date),String(line.description||'Statement transaction').slice(0,240),amountMinor,direction,balanceMinor,String(line.reference||'').slice(0,120)]);
          }
        }
        await client.query(`UPDATE company_documents SET extraction_status=$1,extraction_json=$2::jsonb,
          extraction_error=NULL,updated_at=now() WHERE id=$3 AND company_id=$4`,
          [status,JSON.stringify(extracted),job.id,job.company_id]);
      });
    } catch(error) {
      if(job?.id) {
        try {
          await db.query(`UPDATE company_documents SET extraction_status='failed',extraction_error=$1,updated_at=now()
            WHERE id=$2 AND company_id=$3`,[String(error?.message||error).slice(0,500),job.id,job.company_id]);
        } catch(updateError) { onError(updateError,job.id); }
      }
      onError(error,job?.id);
    }
    })().finally(()=>{busy=false;currentTick=null});
    return currentTick;
  };
  tick().catch(onError);
  const timer=setInterval(()=>tick().catch(onError),Math.max(500,intervalMs));timer.unref?.();
  return {stop(){stopped=true;clearInterval(timer)},tick,storage};
}

export function startDocumentWorker(db,openai,{intervalMs=1000,onError=()=>{},storage=null}={}) {
  if(typeof db?.query==='function') return startPostgresDocumentWorker(db,openai,{intervalMs,onError,storage});
  let busy=false,stopped=false;
  const tick=async()=>{
    if(busy||stopped)return;
    const claim=db.transaction(()=>{
      // A process crash can leave a job in processing forever. Extraction calls have a 45-second timeout,
      // so a ten-minute lease is safely stale and can be returned to the queue.
      db.prepare("UPDATE company_documents SET extraction_status='queued',updated_at=CURRENT_TIMESTAMP WHERE extraction_status='processing' AND updated_at < datetime('now','-10 minutes')").run();
      const candidate=db.prepare("SELECT id FROM company_documents WHERE extraction_status='queued' ORDER BY created_at LIMIT 1").get();
      if(!candidate)return null;
      const changed=db.prepare("UPDATE company_documents SET extraction_status='processing',updated_at=CURRENT_TIMESTAMP WHERE id=? AND extraction_status='queued'").run(candidate.id);
      return changed.changes?db.prepare("SELECT * FROM company_documents WHERE id=?").get(candidate.id):null;
    });
    const job=claim();
    if(!job)return;
    busy=true;
    try {
      if(!openai) throw new Error('Document reading is not configured. Set OPENAI_API_KEY on the server.');
      const extracted=await extractDocument(openai,job.file_name,job.mime_type,job.file_data);
      const status=extracted.confidence==='low'||extracted.needs_review.length?'needs_review':'ready_for_review';
      if(extracted.document_type==='bank_statement'&&Array.isArray(extracted.bank_transactions)){
        const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(job.company_id);
        const requestedCurrency=String(extracted.currency||company?.base_currency||'INR').toUpperCase();
        const currency=/^[A-Z]{3}$/.test(requestedCurrency)?requestedCurrency:(company?.base_currency||'INR');
        const importId=crypto.randomUUID();
        db.prepare(`INSERT INTO bank_statement_imports(id,company_id,document_id,statement_start,statement_end,opening_balance,closing_balance,currency,bank_name,account_last4,status)
          VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(document_id) DO NOTHING`)
          .run(importId,job.company_id,job.id,extracted.statement_start||null,extracted.statement_end||null,
            extracted.opening_balance!==null&&extracted.opening_balance!==undefined&&extracted.opening_balance!==''&&Number.isFinite(Number(extracted.opening_balance))?Number(extracted.opening_balance):null,
            extracted.closing_balance!==null&&extracted.closing_balance!==undefined&&extracted.closing_balance!==''&&Number.isFinite(Number(extracted.closing_balance))?Number(extracted.closing_balance):null,
            currency,String(extracted.bank_name||'').slice(0,120),String(extracted.account_last4||'').slice(-4),'needs_review');
        const savedImport=db.prepare('SELECT id FROM bank_statement_imports WHERE document_id=?').get(job.id);
        const insert=db.prepare(`INSERT OR IGNORE INTO bank_statement_import_lines(id,import_id,company_id,line_date,description,amount_minor,direction,balance_minor,reference)
          VALUES(?,?,?,?,?,?,?,?,?)`);
        for(const [lineIndex,line] of extracted.bank_transactions.slice(0,5000).entries()){
          const amount=Number(line.amount),direction=line.direction==='credit'?'credit':line.direction==='debit'?'debit':null;
          if(!direction||!Number.isFinite(amount)||amount<=0||!/^\d{4}-\d{2}-\d{2}$/.test(String(line.date||'')))continue;
          let amountMinor;try{amountMinor=toMinorUnits(amount,currency)}catch{continue}
          let balanceMinor=null;if(line.balance!=null&&Number.isFinite(Number(line.balance))){try{balanceMinor=toMinorUnits(Number(line.balance),currency)}catch{}}
          insert.run(crypto.createHash('sha256').update(job.id+':'+lineIndex).digest('hex'),savedImport.id,job.company_id,String(line.date),String(line.description||'Statement transaction').slice(0,240),amountMinor,direction,balanceMinor,String(line.reference||'').slice(0,120));
        }
      }
      // Mark the document complete only after all bank-statement review rows have been persisted.
      // Stable line IDs make a retried extraction safe if the process stops midway through this write.
      db.prepare('UPDATE company_documents SET extraction_status=?,extraction_json=?,extraction_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(status,JSON.stringify(extracted),job.id);
    } catch(error) {
      db.prepare("UPDATE company_documents SET extraction_status='failed',extraction_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(String(error?.message||error).slice(0,500),job.id);
      onError(error,job.id);
    } finally {busy=false}
  };
  tick().catch(onError);
  const timer=setInterval(()=>tick().catch(onError),Math.max(500,intervalMs));timer.unref?.();
  return {stop(){stopped=true;clearInterval(timer)},tick};
}
