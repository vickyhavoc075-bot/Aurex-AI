import crypto from 'node:crypto';
import { postTransactionPostgres } from './ledger-postgres.js';

const iso=value=>value instanceof Date?value.toISOString().slice(0,10):String(value||'').slice(0,10);
const addDays=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
const safeInt=(value,label,{min=0,max=Number.MAX_SAFE_INTEGER}={})=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error(label+' is outside its permitted range.');return n;};
function parseTemplate(value){if(value&&typeof value==='object')return value;try{return JSON.parse(String(value||'{}'));}catch{throw new Error('Recurring document template is not valid JSON.');}}

export function startRecurringFinanceScheduler(db,{intervalMs=60_000,batchSize=20,onError=error=>console.error('[Finance recurring scheduler]',error?.message||error)}={}){
  let stopped=false,running=false;
  const runDue=async()=>{
    if(stopped||running)return;
    running=true;
    try{
      const due=await db.query(`SELECT id,company_id,document_type,party_key,currency,frequency,interval_count,next_run_date,end_date,template_json,created_by
        FROM recurring_finance_documents WHERE status='active' AND next_run_date<=CURRENT_DATE
        ORDER BY next_run_date,id LIMIT $1`,[safeInt(batchSize,'Scheduler batch size',{min:1,max:100})]);
      for(const row of due.rows){
        if(stopped)break;
        const scheduledDate=iso(row.next_run_date),template=parseTemplate(row.template_json);
        try{
          const amountMinor=safeInt(template.amountMinor,'Recurring invoice/bill amount',{min:1});
          const taxMinor=safeInt(template.taxMinor||0,'Recurring tax amount');
          if(taxMinor>amountMinor)throw new Error('Recurring tax amount cannot exceed the document total.');
          const currency=String(row.currency||'INR').toUpperCase();
          const scale=10**new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
          const dueOffset=safeInt(template.dueDateOffsetDays??0,'Due-date offset',{max:365});
          const expectedOffset=safeInt(template.expectedDateOffsetDays??dueOffset,'Expected-date offset',{max:365});
          const prefix=String(template.referencePrefix||'REC').replace(/[^A-Za-z0-9_-]/g,'').slice(0,24)||'REC';
          const transaction={
            id:'recurring:'+row.id+':'+scheduledDate,
            type:row.document_type==='customer_invoice'?'sales':'purchase',
            status:'pending',date:scheduledDate,dueDate:addDays(scheduledDate,dueOffset),expectedDate:addDays(scheduledDate,expectedOffset),
            party:String(row.party_key),reference:prefix+'-'+String(row.id).slice(0,8)+'-'+scheduledDate.replace(/-/g,''),
            amount:amountMinor/scale,taxAmount:taxMinor/scale,currency,
            taxTreatment:String(template.taxTreatment||'nonrecoverable'),
            gstType:String(template.gstType||'general'),
            purchaseAccountCode:String(template.purchaseAccountCode||'5100'),
            recurringSchedule:{scheduleId:row.id,scheduledDate}
          };
          await postTransactionPostgres(db,{companyId:row.company_id,actorUserId:row.created_by||null,transaction,idempotencyKey:'recurring:'+row.id+':'+scheduledDate});
        }catch(error){
          if(Number(error?.status)!==409){
            try{await db.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,error_code,error_summary,finished_at)
              VALUES($1,$2,'posting',$3,$4,'failed',1,$5,$6,now())`,
              [crypto.randomUUID(),row.company_id,row.id,'recurring:'+row.id+':'+scheduledDate,String(error?.code||'RECURRING_GENERATION_FAILED').slice(0,80),String(error?.message||'Recurring document generation failed.').slice(0,500)]);}
            catch(recoveryError){onError(recoveryError);}
            onError(error);
          }
        }
      }
    }catch(error){onError(error);}
    finally{running=false;}
  };
  const timer=setInterval(runDue,Math.max(10_000,Number(intervalMs)||60_000));
  timer.unref?.();
  runDue();
  return {runDue,stop(){stopped=true;clearInterval(timer);}};
}
