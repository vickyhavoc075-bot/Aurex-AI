const DEPARTMENT_KEYS = new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);

function eventTargets(sourceType, transaction = {}) {
  const type=String(sourceType||'');
  const targets=new Set();
  if(['customer_invoice','customer_receipt','customer_refund','customer_advance'].includes(type)) ['sales','customer_success','operations'].forEach(x=>targets.add(x));
  if(['supplier_bill','supplier_payment','supplier_advance','supplier_refund'].includes(type)) ['procurement','operations'].forEach(x=>targets.add(x));
  if(['payroll_run','payroll_statutory_payment'].includes(type)) ['workforce','risk'].forEach(x=>targets.add(x));
  if(['tax_liability','tax_payment','gst_payment','tds_payment'].includes(type)) ['risk'].forEach(x=>targets.add(x));
  if(['loan_received','loan_repayment','investor_funding','owner_contribution','investment_purchase','other_income_receipt'].includes(type)) ['strategy','risk'].forEach(x=>targets.add(x));
  if(['fixed_asset_purchase','fixed_asset_registered','fixed_asset_depreciation','fixed_asset_disposal'].includes(type)) ['operations','strategy'].forEach(x=>targets.add(x));
  if(['cash_balance_adjustment','cash_transfer'].includes(type)) ['risk','strategy'].forEach(x=>targets.add(x));
  if(type==='bank_statement_line') ['strategy','risk'].forEach(x=>targets.add(x));
  if(transaction.purchaseAccountCode==='1200'||transaction.inventoryImpact===true) targets.add('inventory');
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

export function departmentEventTargets(sourceDepartment,eventType) {
  const source=String(sourceDepartment||'');
  const type=String(eventType||'');
  const routes={
    sales:['finance','customer_success','operations'],
    workforce:['finance','operations','risk'],
    inventory:['finance','procurement','operations','sales'],
    procurement:['finance','inventory','operations'],
    customer_success:['finance','sales','operations'],
    operations:['finance','sales','inventory','procurement'],
    risk:['finance','operations'],
    strategy:['finance','sales','operations','risk']
  };
  if(!routes[source])return [];
  if(source==='sales'&&!/^(opportunity_(created|updated|deleted)|sales_(lead|account|contact|activity|quote|target)_created|sales_(lead|account|contact|activity|quote|target)_status_changed)$/.test(type))return [];
  if(source==='workforce'&&!/^(employee_(created|updated)|leave_(requested|approved|rejected)|workforce_(attendance_recorded|leave_balance_created|requisition_created|candidate_created|onboarding_task_created|performance_review_created|employee_created|leave_requested|leave_approved|leave_rejected)(?:_status_changed)?)$/.test(type))return [];
  return routes[source].filter(key=>DEPARTMENT_KEYS.has(key));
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
