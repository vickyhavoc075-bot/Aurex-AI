const DEPARTMENT_KEYS = new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
function eventTargets(sourceType, transaction = {}) {
  const type=String(sourceType||'');
  const routes={
    customer_invoice:['sales','customer_success'],
    customer_receipt:['sales','customer_success'],
    customer_refund:['sales','customer_success'],
    customer_advance:['sales','customer_success'],
    supplier_bill:['procurement','operations'],
    supplier_payment:['procurement','risk'],
    supplier_advance:['procurement'],
    payroll_run:['workforce','risk'],
    payroll_statutory_payment:['workforce','risk'],
    gst_payment:['risk'],
    tds_deposit:['risk'],
    loan_received:['risk','strategy'],
    loan_repayment:['risk','strategy'],
    investor_funding:['strategy'],
    owner_contribution:['strategy'],
    fixed_asset_purchase:['operations','risk'],
    fixed_asset_registered:['operations','risk'],
    fixed_asset_disposal:['operations','risk'],
    bank_statement_line:['risk','operations'],
    cash_to_bank_transfer:['risk']
  };
  const targets=new Set(routes[type]||[]);
  if(type==='supplier_bill'&&String(transaction.purchaseAccountCode||'')==='1200')targets.add('inventory');
  return [...targets].filter(x=>DEPARTMENT_KEYS.has(x));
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
  finance:['sales','workforce','procurement','risk','strategy'],
  sales:['finance','workforce','customer_success','inventory','strategy'],
  workforce:['finance','sales','operations'],
  inventory:['finance','procurement','sales','operations','risk'],
  procurement:['finance','inventory','operations','risk'],
  customer_success:['sales','finance','operations'],
  operations:['finance','workforce','risk','strategy'],
  risk:['finance','operations','strategy'],
  strategy:['finance','operations','sales']
};

const OPERATIONAL_RECORD_ROUTES = {
  inventory:{
    stock_item:['finance','procurement','operations'],
    stock_movement:['finance','sales','procurement','operations','risk'],
    replenishment:['finance','procurement','operations']
  },
  procurement:{
    purchase_request:['finance','inventory','operations'],
    supplier_order:['finance','inventory','operations'],
    supplier:['finance','operations','risk']
  },
  customer_success:{
    customer_account:['sales','finance'],
    service_case:['sales','operations'],
    renewal:['sales','finance']
  },
  operations:{
    process:['strategy','risk'],
    operational_task:['workforce','risk'],
    incident:['risk','finance']
  },
  risk:{
    risk_register:['finance','operations','strategy'],
    control:['finance','operations'],
    exception:['finance','operations']
  },
  strategy:{
    strategic_goal:['finance','operations'],
    initiative:['finance','operations','sales'],
    milestone:['operations','finance']
  }
};

export function departmentEventTargets(sourceDepartment,eventType,payload={}) {
  const source=String(sourceDepartment||'');
  const type=String(eventType||'');
  if(!DEPARTMENT_KEYS.has(source))return [];
  if(source==='finance'){
    const financeRoutes={
      budget_target_updated:['sales','workforce','procurement','strategy'],
      supplier_payment_instruction_approved:['procurement','risk'],
      work_item_created:['sales','workforce','procurement','risk','strategy'],
      work_item_status_changed:['sales','workforce','procurement','risk','strategy']
    };
    return financeRoutes[type]||[];
  }
  if(type==='work_item_created'||type==='work_item_status_changed')return source==='sales'?['finance','workforce']:source==='workforce'?['finance','sales']:[...(DEPARTMENT_EVENT_ROUTES[source]||[])];
  if(type==='operational_record_created'||type==='operational_record_status_changed'){
    const recordType=String(payload.recordType||payload.record_type||'');
    return [...(OPERATIONAL_RECORD_ROUTES[source]?.[recordType]||[])];
  }
  if(source==='sales'&&!/^(opportunity_(created|updated|deleted)|sales_(lead|account|contact|activity|quote|target)_created|sales_(lead|account|contact|activity|quote|target)_status_changed)$/.test(type))return [];
  if(source==='workforce'&&!/^(employee_(created|updated)|leave_(requested|approved|rejected)|workforce_(attendance_recorded|leave_balance_created|requisition_created|candidate_created|onboarding_task_created|performance_review_created|employee_created|leave_requested|leave_approved|leave_rejected)(?:_status_changed)?)$/.test(type))return [];
  if(source!=='sales'&&source!=='workforce')return [];
  return source==='sales'?['finance','workforce']:['finance','sales'];
}

export async function publishDepartmentEvent(client,{companyId,actorUserId,sourceDepartment,eventType,sourceId,payload={}}) {
  const safePayload=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:{};
  const targets=departmentEventTargets(sourceDepartment,eventType,safePayload);
  if(!targets.length)return null;
  const eventTypeKey=String(sourceDepartment)+'.'+String(eventType);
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
