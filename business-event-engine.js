const DEPARTMENT_KEYS = new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);

function eventTargets(sourceType, transaction = {}) {
  const type=String(sourceType||'');
  const targets=new Set();
  const add=(...departments)=>departments.forEach(department=>targets.add(department));
  if(['customer_invoice','customer_receipt','customer_refund','customer_advance'].includes(type)) add('sales','customer_success','operations','strategy');
  if(['supplier_bill','supplier_payment','supplier_advance','supplier_refund'].includes(type)) add('procurement','operations','risk');
  if(['payroll_run','payroll_statutory_payment'].includes(type)) add('workforce','risk','operations','strategy');
  if(['tax_liability','tax_payment','gst_payment','tds_payment'].includes(type)) add('risk','strategy');
  if(['loan_received','loan_repayment','investor_funding','owner_contribution','investment_purchase','other_income_receipt'].includes(type)) add('strategy','risk','operations');
  if(['fixed_asset_purchase','fixed_asset_registered','fixed_asset_depreciation','fixed_asset_disposal'].includes(type)) add('operations','strategy','inventory');
  if(['cash_balance_adjustment','cash_transfer'].includes(type)) add('risk','strategy','operations');
  if(type==='bank_statement_line') add('strategy','risk','operations');
  if(transaction.purchaseAccountCode==='1200'||transaction.inventoryImpact===true) add('inventory','procurement','operations');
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
  finance:['sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'],
  sales:['finance','customer_success','operations','workforce','inventory','strategy','risk'],
  workforce:['finance','operations','risk','sales','strategy'],
  inventory:['finance','procurement','operations','sales','customer_success','risk','strategy'],
  procurement:['finance','inventory','operations','risk','strategy'],
  customer_success:['finance','sales','operations','risk','strategy'],
  operations:['finance','sales','inventory','procurement','workforce','customer_success','risk','strategy'],
  risk:['finance','operations','procurement','workforce','sales','customer_success','strategy'],
  strategy:['finance','sales','operations','risk','workforce','inventory','procurement','customer_success']
};

export function departmentEventTargets(sourceDepartment,eventType) {
  const source=String(sourceDepartment||'');
  const type=String(eventType||'');
  if(!DEPARTMENT_KEYS.has(source))return [];
  if(source==='finance'){
    const financeRoutes={
      budget_target_updated:['sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'],
      supplier_payment_instruction_approved:['procurement','operations','risk'],
      work_item_created:['sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'],
      work_item_status_changed:['sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'],
      operational_record_created:['sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'],
      operational_record_status_changed:['sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']
    };
    return financeRoutes[type]||[];
  }
  if(source==='sales'&&!/^(opportunity_(created|updated|deleted)|sales_(lead|account|contact|activity|quote|target)_created|sales_(lead|account|contact|activity|quote|target)_status_changed)$/.test(type))return [];
  if(source==='workforce'&&!/^(employee_(created|updated)|leave_(requested|approved|rejected)|workforce_(attendance_recorded|leave_balance_created|requisition_created|candidate_created|onboarding_task_created|performance_review_created|employee_created|leave_requested|leave_approved|leave_rejected)(?:_status_changed)?)$/.test(type))return [];
  return DEPARTMENT_EVENT_ROUTES[source].filter(key=>DEPARTMENT_KEYS.has(key));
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
