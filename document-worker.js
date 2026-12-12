import crypto from 'node:crypto';

const SUPPORTED = new Set(['application/pdf','image/jpeg','image/png','image/webp']);

async function extract(openai, fileName, mimeType, bytes) {
  if (!SUPPORTED.has(mimeType)) throw new Error('This file type is stored, but automatic reading currently supports PDF, JPG, PNG and WEBP.');
  const dataBase64=bytes.toString('base64');
  const signature={
    'application/pdf':bytes.subarray(0,5).toString('ascii')==='%PDF-',
    'image/jpeg':bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,
    'image/png':bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
    'image/webp':bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'
  };
  if(!signature[mimeType]) throw new Error('The file content does not match its declared format.');
  const dataUrl='data:'+mimeType+';base64,'+dataBase64;
  const content=mimeType==='application/pdf'
    ?[{type:'input_file',filename:String(fileName||'document.pdf').slice(0,180),file_data:dataUrl}]
    :[{type:'input_image',image_url:dataUrl,detail:'high'}];
  const response=await openai.responses.create({
    model:String(process.env.OPENAI_DOCUMENT_MODEL||'gpt-4.1-nano'),
    instructions:'Read this business document carefully. Never guess. Return JSON with document_type (sales_invoice, supplier_bill, receipt, bank_statement, tax_document, purchase_order, credit_note, contract, payroll, inventory_document, other), party_name, document_number, document_date, due_date, currency, subtotal, tax_amount, total_amount, amount_paid, balance_due, payment_status (paid, unpaid, part_paid, unknown), line_items array of description, quantity, unit_price and amount, bank_transactions array of date, description, amount, direction (credit or debit), balance and reference, tax_ids array, notes array, confidence (high, medium, low), and needs_review array. Use null for missing or uncertain fields. Do not infer missing balances, payment status, or dates. Mark any ambiguous or conflicting value in needs_review.',
    input:[{role:'user',content:[{type:'input_text',text:'Extract the contents and relevant business information from: '+String(fileName||'uploaded document').slice(0,180)},...content]}],
    text:{format:{type:'json_object'}},max_output_tokens:3000,store:false
  },{timeout:45000,maxRetries:0});
  const extracted=JSON.parse((response.output_text||'').trim());
  if(!extracted||typeof extracted!=='object'||!Array.isArray(extracted.needs_review)) throw new Error('The document reader returned an incomplete result.');
  return extracted;
}

export function startDocumentWorker(db,openai,{intervalMs=1000,onError=()=>{}}={}) {
  let busy=false,stopped=false;
  const tick=async()=>{
    if(busy||stopped)return;
    const claim=db.transaction(()=>{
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
      const extracted=await extract(openai,job.file_name,job.mime_type,job.file_data);
      const status=extracted.confidence==='low'||extracted.needs_review.length?'needs_review':'ready_for_review';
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
