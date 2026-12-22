const ACTIVE_DEPARTMENTS=new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
const parse=value=>{if(value&&typeof value==='object')return value;try{return JSON.parse(String(value||'{}'));}catch{return {};}};
const iso=value=>new Date(value).toISOString();

export function evaluateCompanyPolicies(policies,{action,department,payload={},evidence=[]}={}){
  const decisions=[];
  for(const row of policies||[]){
    if(row.status!=='active')continue;
    const scopes=Array.isArray(row.scope_departments)?row.scope_departments:parse(row.scope_departments);
    if(scopes.length&&!scopes.includes(department))continue;
    const rule=parse(row.rule_json);
    if(rule.action&&rule.action!=='*'&&rule.action!==action)continue;
    if(rule.block_if_missing_evidence&&(!Array.isArray(evidence)||evidence.length===0)){
      decisions.push({policyId:row.id,enforcement:row.enforcement,reason:'required_evidence_missing'});continue;
    }
    if(Number.isFinite(Number(rule.max_amount_minor))&&Number(payload.amountMinor||0)>Number(rule.max_amount_minor)){
      decisions.push({policyId:row.id,enforcement:row.enforcement,reason:'amount_exceeds_policy_limit',limitMinor:Number(rule.max_amount_minor)});continue;
    }
    if(Array.isArray(rule.forbidden_statuses)&&rule.forbidden_statuses.includes(String(payload.status||''))){
      decisions.push({policyId:row.id,enforcement:row.enforcement,reason:'status_not_permitted'});continue;
    }
    if(Array.isArray(rule.allowed_values)&&rule.field&& !rule.allowed_values.includes(payload[rule.field])){
      decisions.push({policyId:row.id,enforcement:row.enforcement,reason:'value_not_permitted',field:rule.field});continue;
    }
  }
  const blocked=decisions.some(item=>item.enforcement==='hard_block');
  const approvalRequired=decisions.some(item=>item.enforcement==='approval_required');
  return {allowed:!blocked,blocked,approvalRequired,decisions,policyCount:(policies||[]).filter(row=>row.status==='active').length};
}

export function calculateWorkforceCapacity({employees=[],attendance=[],approvedLeaves=[],shifts=[],start,end}={}){
  const from=new Date(start),to=new Date(end);
  if(!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||to<=from)throw new Error('A valid delivery interval is required.');
  const active=new Map(employees.filter(e=>e.status==='active').map(e=>[String(e.id),e]));
  const unavailable=new Set();
  for(const row of attendance)if(['absent','leave'].includes(row.status))unavailable.add(String(row.employee_id));
  for(const row of approvedLeaves)if(new Date(row.start_date+'T00:00:00Z')<to&&new Date(row.end_date+'T23:59:59Z')>=from)unavailable.add(String(row.employee_id));
  for(const row of shifts)if(['scheduled','confirmed'].includes(row.status)&&new Date(row.shift_start)<to&&new Date(row.shift_end)>from)unavailable.add(String(row.employee_id));
  const unavailableCount=[...unavailable].filter(id=>active.has(id)).length;
  return {activeHeadcount:active.size,unavailableHeadcount:unavailableCount,availableHeadcount:Math.max(0,active.size-unavailableCount),interval:{start:iso(from),end:iso(to)},evidenceCounts:{employees:active.size,attendance:attendance.length,approvedLeaves:approvedLeaves.length,overlappingShifts:shifts.length},limitations:['Headcount availability is not skill certification or productivity.','Overlapping leave, attendance and shifts are counted once per employee.','No employee-level records are exposed in this aggregate result.']};
}

export function simulateDecisionScenarios({baseline={},scenarios=[]}={}){
  const cash=Number(baseline.cashMinor),receivables=Number(baseline.receivablesMinor),payroll=Number(baseline.payrollMinor);
  const base={cashMinor:Number.isFinite(cash)?cash:null,receivablesMinor:Number.isFinite(receivables)?receivables:null,payrollMinor:Number.isFinite(payroll)?payroll:null};
  return scenarios.map((scenario,index)=>{
    const cashDelta=Number(scenario.cashDeltaMinor||0),receipts=Number(scenario.additionalReceiptsMinor||0),cost=Number(scenario.additionalCostMinor||0);
    if(![cashDelta,receipts,cost].every(Number.isSafeInteger))throw new Error('Scenario monetary assumptions must be integer minor units.');
    const projected=base.cashMinor===null?null:base.cashMinor+cashDelta+receipts-cost;
    return {id:String(scenario.id||'scenario-'+(index+1)),label:String(scenario.label||'Scenario '+(index+1)).slice(0,120),baseline:base,assumptions:{cashDeltaMinor:cashDelta,additionalReceiptsMinor:receipts,additionalCostMinor:cost},projectedCashMinor:projected,confidence:'assumption_driven',limitations:['This is a deterministic what-if calculation, not a forecast or accounting entry.','User-supplied assumptions are not verified facts.','No cash movement or business action is executed.']};
  });
}

export function detectThreeDepartmentDependencies({finance={},sales={},workforce={}}={}){
  const signals=[];
  if(Number(sales.pendingDeliveryCommitments||0)>0&&Number(workforce.availableHeadcount||0)<Number(sales.requiredHeadcount||0))signals.push({id:'sales_workforce_capacity',severity:'high',departments:['sales','workforce'],evidence:['sales_delivery_commitments','workforce_capacity'],interpretation:'Known delivery demand exceeds currently available workforce headcount.'});
  if(Number(workforce.openRequisitionHeadcount||0)>0&&Number(finance.approvedHiringBudgetMinor||0)===0)signals.push({id:'finance_workforce_hiring',severity:'medium',departments:['finance','workforce'],evidence:['workforce_requisitions','finance_approved_budget'],interpretation:'Open hiring demand exists but no approved hiring budget evidence was supplied.'});
  if(Number(finance.overdueReceivablesMinor||0)>0&&Number(finance.cashForecastMinimumMinor||0)<Number(finance.minimumCashBufferMinor||0))signals.push({id:'finance_sales_cash_collection',severity:'high',departments:['finance','sales'],evidence:['sales_receivables','finance_cash_forecast'],interpretation:'Overdue customer balances coincide with a forecast cash-buffer shortfall; this is correlation, not proven causation.'});
  return signals;
}

export function assertDepartmentScope(departments=[]){
  const normalized=[...new Set(departments)];
  if(!normalized.length||normalized.some(item=>!ACTIVE_DEPARTMENTS.has(item)))throw new Error('Only the nine supported business department scopes are allowed.');
  return normalized;
}
