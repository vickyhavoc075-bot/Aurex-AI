const DEPARTMENT_KEYS = new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
const ACTIVE_DEPARTMENTS = new Set(['finance','sales','workforce']);

function eventTargets(sourceType, transaction = {}) {
  const type=String(sourceType||'');
  const targets=new Set();
  if(['customer_invoice','customer_receipt','customer_refund','customer_advance'].includes(type))targets.add('sales');
  if(['payroll_run','payroll_statutory_payment'].includes(type))targets.add('workforce');
  return [...targets].filter(x=>ACTIVE_DEPARTMENTS.has(x));
}

export async function publishBusinessEvent(client, {companyId,actorUserId,sourceType,sourceId,journalId,date,currency,amountMinor,party,reference,transaction={}}) {
  const targets=eventTargets(sourceType,transaction);
  if(!targets.length)return null;
  const eventType='finance.'+String(sourceType||'transaction').replace(/[^a-z0-9_]+/gi,'_');
  const payload={
    sourceDepartment:'finance',sourceType:String(sourceType||''),sourceId:String(sourceId||''),
    journalId:String(journalId||''),date:String(date||''),currency:String(currency||''),
    amountMinor:Number(amountMinor||0),party:String(party||'').slice(0,180),
    reference:String(reference||'').slice(0,120),transactionType:String(transaction.type||'')
  };
  const inserted=await client.query(`INSERT INTO business_event_outbox(id,company_id,source_department,event_type,source_id,journal_id,payload_json)
    VALUES(gen_random_uuid()::text,$1,'finance',$2,$3,$4,$5::jsonb)
    ON CONFLICT(company_id,source_department,event_type,source_id) DO NOTHING
    RETURNING id`,[companyId,eventType,String(sourceId||''),journalId,JSON.stringify(payload)]);
  if(!inserted.rowCount)return null;
  const eventId=inserted.rows[0].id;
  for(const department of targets) await client.query(`INSERT INTO business_event_deliveries(id,company_id,event_id,target_department)
    VALUES(gen_random_uuid()::text,$1,$2,$3) ON CONFLICT(event_id,target_department) DO NOTHING`,[companyId,eventId,department]);
  return {eventId,targets};
}

export { eventTargets };

const DEPARTMENT_EVENT_ROUTES = {
  finance:['sales','workforce'],
  sales:['finance','workforce'],
  workforce:['finance','sales']
};

export function departmentEventTargets(sourceDepartment,eventType) {
  const source=String(sourceDepartment||'');
  const type=String(eventType||'');
  if(!ACTIVE_DEPARTMENTS.has(source))return [];
  if(source==='finance'){
    const financeRoutes={
      budget_target_updated:['sales','workforce'],
      supplier_payment_instruction_approved:[],
      work_item_created:['sales','workforce'],
      work_item_status_changed:['sales','workforce'],
      operational_record_created:['sales','workforce'],
      operational_record_status_changed:['sales','workforce']
    };
    return financeRoutes[type]||[];
  }
  if(source==='sales'&&!/^(opportunity_(created|updated|deleted)|sales_(lead|account|contact|activity|quote|target)_created|sales_(lead|account|contact|activity|quote|target)_status_changed|work_item_(created|status_changed))$/.test(type))return [];
  if(source==='workforce'&&!/^(employee_(created|updated)|leave_(requested|approved|rejected)|workforce_(attendance_recorded|leave_balance_created|requisition_created|candidate_created|onboarding_task_created|performance_review_created|employee_created|leave_requested|leave_approved|leave_rejected)(?:_status_changed)?|work_item_(created|status_changed))$/.test(type))return [];
  return (DEPARTMENT_EVENT_ROUTES[source]||[]).filter(key=>ACTIVE_DEPARTMENTS.has(key));
}

export async function publishDepartmentEvent(client,{companyId,actorUserId,sourceDepartment,eventType,sourceId,payload={}}) {
  const targets=departmentEventTargets(sourceDepartment,eventType);
  if(!targets.length)return null;
  const eventTypeKey=String(sourceDepartment)+'.'+String(eventType);
  const safePayload=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:{};
  const inserted=await client.query(`INSERT INTO business_event_outbox(id,company_id,source_department,event_type,source_id,payload_json)
    VALUES(gen_random_uuid()::text,$1,$2,$3,$4,$5::jsonb)
    ON CONFLICT(company_id,source_department,event_type,source_id) DO NOTHING
    RETURNING id`,[companyId,sourceDepartment,eventTypeKey,String(sourceId),JSON.stringify(safePayload)]);
  if(!inserted.rowCount)return null;
  const eventId=inserted.rows[0].id;
  for(const department of targets)await client.query(`INSERT INTO business_event_deliveries(id,company_id,event_id,target_department)
    VALUES(gen_random_uuid()::text,$1,$2,$3) ON CONFLICT(event_id,target_department) DO NOTHING`,[companyId,eventId,department]);
  return {eventId,targets};
}

export function departmentConnectionMatrix() {
  return Object.fromEntries(Object.entries(DEPARTMENT_EVENT_ROUTES).map(([source,targets])=>[source,[...targets]]));
}
