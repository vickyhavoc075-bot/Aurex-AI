import crypto from 'node:crypto';
import { buildLedgerFinancialReport } from './finance-reporting-engine.js';
import { buildLedgerCashForecast } from './finance-cash-forecast.js';

const safeNumber = value => Number(value || 0);
const monthStart = date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString().slice(0,10);

export async function buildVerifiedCompanyContext(db, companyId, { asOf = new Date(), departments = [], role = 'user' } = {}) {
  const company = (await db.query('SELECT id,name,base_currency FROM companies WHERE id=$1',[companyId])).rows[0];
  if (!company) throw new Error('Company was not found.');
  const end = asOf.toISOString().slice(0,10);
  const canSeeSales=['admin','developer'].includes(role)||departments.includes('sales');
  const canSeeWorkforce=['admin','developer'].includes(role)||departments.includes('workforce');
  const startDate = new Date(asOf); startDate.setUTCDate(startDate.getUTCDate()-29);
  const from = startDate.toISOString().slice(0,10);
  const [finance,cashForecast,sales,workforce,events,insights] = await Promise.all([
    buildLedgerFinancialReport(db,companyId,{from,to:end,asOf:end}),
    buildLedgerCashForecast(db,companyId,{days:60,asOf:end}),
    canSeeSales ? db.query(`SELECT COUNT(*) FILTER(WHERE stage NOT IN ('won','lost'))::int AS open_count,
      COUNT(*) FILTER(WHERE stage='won')::int AS won_count,
      COALESCE(SUM(CASE WHEN stage NOT IN ('won','lost') AND currency=$2 THEN ROUND(amount_minor*probability/100.0) ELSE 0 END),0) AS weighted_pipeline_minor,
      COUNT(*) FILTER(WHERE stage NOT IN ('won','lost') AND updated_at < now()-interval '30 days')::int AS stale_count,
      COUNT(*) FILTER(WHERE stage NOT IN ('won','lost') AND expected_close_date < $3::date)::int AS overdue_close_count
      FROM sales_opportunities WHERE company_id=$1`,[companyId,company.base_currency,end]) : Promise.resolve({rows:[{}]}),
    canSeeWorkforce ? db.query(`SELECT COUNT(*) FILTER(WHERE status='active')::int AS active_count,
      COUNT(*) FILTER(WHERE status='on_leave')::int AS on_leave_count,
      COUNT(*) FILTER(WHERE status='inactive')::int AS inactive_count,
      (SELECT COUNT(*)::int FROM hr_leave_requests WHERE company_id=$1 AND status='pending') AS pending_leave_count
      FROM hr_employees WHERE company_id=$1`,[companyId]) : Promise.resolve({rows:[{}]}),
    db.query(`SELECT source_department,event_type,COUNT(*)::int AS count
      FROM business_event_deliveries d JOIN business_event_outbox o ON o.id=d.event_id AND o.company_id=d.company_id
      WHERE d.company_id=$1 AND d.status='pending' GROUP BY source_department,event_type ORDER BY count DESC LIMIT 30`,[companyId]),
    db.query(`SELECT severity,category,title,detail,last_seen FROM autonomy_insights
      WHERE company_id=$1 AND status='open' ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,last_seen DESC LIMIT 30`,[companyId])
  ]);
  const s=sales.rows[0]||{}, h=workforce.rows[0]||{};
  const evidence = [
    {id:'ledger',source:'Posted general ledger',verified:true,asOf:end},
    {id:'cash_forecast',source:'60-day ledger cash forecast with recorded assumptions; forecast values are estimates',verified:true,asOf:end},
    ...(canSeeSales?[{id:'sales',source:'Sales opportunities table',verified:true,asOf:end}]:[]),
    ...(canSeeWorkforce?[{id:'workforce',source:'HR employee and leave registers',verified:true,asOf:end}]:[]),
    {id:'events',source:'Department event outbox',verified:true,asOf:end},
    {id:'monitor',source:'Autonomy monitor findings',verified:true,asOf:end}
  ];
  return {
    company:{id:company.id,name:company.name,currency:company.base_currency,asOf:end,period:{from,to:end}},
    finance:{profitAndLoss:finance.profitAndLoss,balanceSheet:finance.balanceSheet,cashPosition:finance.cashPosition,
      workingCapital:finance.workingCapital,taxSummary:finance.taxSummary,trialBalance:finance.trialBalance,cashForecast},
    access:{sales:canSeeSales,workforce:canSeeWorkforce},
    sales:canSeeSales?{openOpportunities:safeNumber(s.open_count),wonOpportunities:safeNumber(s.won_count),
      weightedPipelineMinor:safeNumber(s.weighted_pipeline_minor),staleOpportunities:safeNumber(s.stale_count),
      overdueCloseDates:safeNumber(s.overdue_close_count)}:null,
    workforce:canSeeWorkforce?{activeEmployees:safeNumber(h.active_count),onLeave:safeNumber(h.on_leave_count),
      inactiveEmployees:safeNumber(h.inactive_count),pendingLeaveRequests:safeNumber(h.pending_leave_count)}:null,
    crossDepartment:{pendingBusinessEvents:events.rows,openMonitorFindings:insights.rows},
    evidence
  };
}

export async function runPredictiveAnomalyScan(db,{asOf=new Date()}={}) {
  const companies=(await db.query('SELECT id,base_currency FROM companies')).rows;
  const created=[];
  const end=asOf.toISOString().slice(0,10);
  const currentStart=monthStart(asOf);
  const previousMonthLastDay=new Date(Date.UTC(asOf.getUTCFullYear(),asOf.getUTCMonth(),0)).getUTCDate();
  const comparableDay=Math.min(asOf.getUTCDate(),previousMonthLastDay);
  const previousEnd=new Date(Date.UTC(asOf.getUTCFullYear(),asOf.getUTCMonth()-1,comparableDay)).toISOString().slice(0,10);
  const previousStart=new Date(Date.UTC(asOf.getUTCFullYear(),asOf.getUTCMonth()-1,1)).toISOString().slice(0,10);
  for(const company of companies){
    const activeKeys=new Set();
    const periods=(await db.query(`SELECT
      COALESCE(SUM(l.debit_minor-l.credit_minor) FILTER(WHERE a.account_type='expense'),0) AS expenses,
      COALESCE(SUM(l.credit_minor-l.debit_minor) FILTER(WHERE a.account_type='income'),0) AS revenue
      FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id AND l.company_id=j.company_id
      JOIN ledger_accounts a ON a.company_id=l.company_id AND a.code=l.account_code
      WHERE j.company_id=$1 AND j.source_type<>'opening_balance'
      AND j.entry_date BETWEEN $2 AND $3`,[company.id,currentStart,end])).rows[0]||{};
    const prior=(await db.query(`SELECT
      COALESCE(SUM(l.debit_minor-l.credit_minor) FILTER(WHERE a.account_type='expense'),0) AS expenses,
      COALESCE(SUM(l.credit_minor-l.debit_minor) FILTER(WHERE a.account_type='income'),0) AS revenue
      FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id AND l.company_id=j.company_id
      JOIN ledger_accounts a ON a.company_id=l.company_id AND a.code=l.account_code
      WHERE j.company_id=$1 AND j.source_type<>'opening_balance'
      AND j.entry_date BETWEEN $2 AND $3`,[company.id,previousStart,previousEnd])).rows[0]||{};
    const rules=[
      {key:'expense-spike',base:safeNumber(prior.expenses),actual:safeNumber(periods.expenses),threshold:1.5,kind:'expense',title:'Expense run-rate is materially higher',direction:'increase'},
      {key:'revenue-drop',base:safeNumber(prior.revenue),actual:safeNumber(periods.revenue),threshold:.7,kind:'revenue',title:'Revenue is materially below the previous month',direction:'decrease'}
    ];
    for(const rule of rules){
      if(rule.base<=0)continue;
      const breached=rule.direction==='increase'?rule.actual>rule.base*rule.threshold:rule.actual<rule.base*rule.threshold;
      if(!breached)continue;
      const pct=Math.round((rule.actual-rule.base)/rule.base*100);
      const key=company.id+':predictive:'+rule.key+':'+currentStart;
      activeKeys.add(key);
      const detail=rule.kind+' posted-ledger total is '+pct+'% '+(pct>=0?'higher':'lower')+' than the previous comparable month-to-date period. Current comparison period: '+currentStart+' to '+end+'. Previous comparable period: '+previousStart+' to '+previousEnd+'. This is a screening alert, not a causal diagnosis.';
      await db.query(`INSERT INTO autonomy_insights(id,company_id,dedupe_key,severity,category,title,detail,status,first_seen,last_seen)
        VALUES($1,$2,$3,'warning','Predictive anomaly', $4,$5,'open',$6,$6)
        ON CONFLICT(dedupe_key) DO UPDATE SET detail=excluded.detail,status='open',last_seen=excluded.last_seen,resolved_at=NULL`,
        [crypto.randomUUID(),company.id,key,rule.title,detail,asOf.toISOString()]);
      created.push({companyId:company.id,key,title:rule.title});
    }
    const previous=(await db.query("SELECT dedupe_key FROM autonomy_insights WHERE company_id=$1 AND status='open' AND dedupe_key LIKE $2",[company.id,company.id+':predictive:%'])).rows;
    for(const item of previous)if(!activeKeys.has(item.dedupe_key))await db.query("UPDATE autonomy_insights SET status='resolved',resolved_at=$1 WHERE company_id=$2 AND dedupe_key=$3 AND status='open'",[asOf.toISOString(),company.id,item.dedupe_key]);
  }
  return created;
}

const ACTION_DEPARTMENTS = new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
const BUDGET_METRICS = new Set(['revenue_target','expense_limit','cash_minimum','receivables_limit','payables_limit','gross_profit_target','inventory_limit','debt_limit','tax_liability_limit']);
const validDate = value => /^\\d{4}-\\d{2}-\\d{2}$/.test(String(value||'')) && !Number.isNaN(Date.parse(String(value)+'T00:00:00Z'));

export function actionDepartment(type,payload={}){
  if(type==='sales.set_next_action')return 'sales';
  if(type==='finance.set_budget_target')return 'finance';
  if(type==='workforce.review_leave_request')return 'workforce';
  if(type==='department.create_work_item'||type==='department.update_work_item')return String(payload.department||'');
  return '';
}

export function normalizeActionPayload(type,payload={}){
  if(type==='sales.set_next_action'){
    const opportunityId=String(payload.opportunityId||'').trim();
    const nextAction=String(payload.nextAction||'').trim().slice(0,500);
    if(!opportunityId||!nextAction)throw new Error('A sales opportunity and next action are required.');
    return {opportunityId,nextAction};
  }
  if(type==='finance.set_budget_target'){
    const metric=String(payload.metric||'');
    const label=String(payload.label||'').trim().slice(0,100);
    const periodStart=String(payload.periodStart||''),periodEnd=String(payload.periodEnd||'');
    const targetAmount=Number(payload.targetAmount);
    if(!BUDGET_METRICS.has(metric)||!label||!validDate(periodStart)||!validDate(periodEnd)||periodEnd<periodStart||!Number.isFinite(targetAmount)||targetAmount<=0||targetAmount>1e12)throw new Error('A valid Finance budget metric, label, date range and positive target amount are required.');
    return {metric,label,periodStart,periodEnd,targetAmount};
  }
  if(type==='workforce.review_leave_request'){
    const leaveRequestId=String(payload.leaveRequestId||'').trim();
    const decision=String(payload.decision||'').trim();
    if(!leaveRequestId||!['approved','rejected'].includes(decision))throw new Error('A leave request and approve/reject decision are required.');
    return {leaveRequestId,decision};
  }
  if(type==='department.create_work_item'){
    const department=String(payload.department||'').trim();
    const title=String(payload.title||'').trim().slice(0,180);
    const description=String(payload.description||'').trim().slice(0,2000);
    const priority=String(payload.priority||'normal');
    const dueDate=payload.dueDate?String(payload.dueDate):null;
    if(!ACTION_DEPARTMENTS.has(department)||!title||!['low','normal','high','critical'].includes(priority)||(dueDate&&!validDate(dueDate)))throw new Error('A supported department, title, priority and optional ISO due date are required.');
    return {department,title,description,priority,dueDate};
  }
  if(type==='department.update_work_item'){
    const department=String(payload.department||'').trim(),workItemId=String(payload.workItemId||'').trim(),status=String(payload.status||'');
    if(!ACTION_DEPARTMENTS.has(department)||!workItemId||!['open','in_progress','blocked','completed','cancelled'].includes(status))throw new Error('A supported department, work item and valid status are required.');
    return {department,workItemId,status};
  }
  throw new Error('This action type is not supported for approval execution.');
}

export function startPredictiveAnomalyMonitor(db,{intervalMs=300000,onError=()=>{}}={}){
  if(typeof db?.query!=='function')return {tick:async()=>[],stop(){}};
  let stopped=false,running=false;
  const tick=async()=>{
    if(stopped||running)return;
    running=true;
    try{await runPredictiveAnomalyScan(db);}catch(error){onError(error);}finally{running=false;}
  };
  void tick();
  const timer=setInterval(()=>void tick(),Math.max(60000,intervalMs));
  timer.unref?.();
  return {tick,stop(){stopped=true;clearInterval(timer);}};
}

export async function runReliableAiAnalysis(openai,context,question,{model=process.env.OPENAI_MODEL||'gpt-6.2-astra'}={}){
  const fallback=()=>{
    const findings=(context.crossDepartment?.openMonitorFindings||[]).slice(0,8)
      .map(item=>'- '+item.title+': '+item.detail+' [monitor]').join('\\n');
    return {
      answer:'The AI provider is unavailable. This is a deterministic system summary, not AI-generated analysis.\\n\\n'+
        'Company: '+context.company.name+' [ledger]. Date: '+context.company.asOf+'.\\n'+
        'Open sales opportunities: '+(context.sales?context.sales.openOpportunities:'restricted')+
        '; stale: '+(context.sales?context.sales.staleOpportunities:'restricted')+' [sales].\\n'+
        'Active employees: '+(context.workforce?context.workforce.activeEmployees:'restricted')+
        '; pending leave requests: '+(context.workforce?context.workforce.pendingLeaveRequests:'restricted')+' [workforce].\\n'+
        (findings?'Monitor findings:\\n'+findings:'No open monitor findings [monitor].')+'\\nNo action was taken.',
      provider:'rules_fallback',model:null
    };
  };
  if(!openai)return {...fallback(),failureReason:'provider_not_configured'};
  const instructions='You are BUSINEST, a rigorous business operating intelligence analyst. Use only the server-assembled verified company context. Never use browser/client snapshots or invent company facts. Every factual claim must include evidence IDs in square brackets, selected only from the supplied evidence list. Distinguish posted ledger facts, sales pipeline, workforce aggregates, event queue, and monitor findings. Sales pipeline is not booked revenue. HR values are aggregate counts only. Explain uncertainty and missing data. Recommendations must include evidence IDs, expected benefit, risks, assumptions, and a human verification step. Do not provide statutory, legal, investment or lending advice. Never claim to execute an action. Actions require a separate proposal and human approval. Quote supplied financial values exactly; do not calculate.';
  try{
    const response=await openai.responses.create({model,instructions,
      input:[{role:'user',content:'VERIFIED COMPANY CONTEXT:\\n'+JSON.stringify(context)+'\\nQUESTION:\\n'+question}],store:false});
    const answer=String(response.output_text||'').trim();
    if(!answer)throw new Error('The AI provider returned an empty response.');
    const allowed=new Set((context.evidence||[]).map(item=>String(item.id)));
    const citations=[...answer.matchAll(/\[([a-z0-9_-]+)\]/gi)].map(match=>match[1]);
    if(!citations.length||citations.some(id=>!allowed.has(id)))throw new Error('AI answer did not contain valid evidence citations.');
    return {answer,provider:'openai',model};
  }catch(error){
    return {...fallback(),failureReason:'provider_request_failed'};
  }
}
