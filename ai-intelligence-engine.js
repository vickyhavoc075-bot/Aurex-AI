import crypto from 'node:crypto';
import { buildLedgerFinancialReport } from './finance-reporting-engine.js';
import { buildLedgerCashForecast } from './finance-cash-forecast.js';
import { buildThreeDepartmentIntegration, runThreeDepartmentAnomalyScan } from './three-department-intelligence.js';

const safeNumber = value => Number(value || 0);
const monthStart = date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString().slice(0,10);

const NINE_DEPARTMENTS=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];

export function detectNineDepartmentDependencies({
  records=[],
  visibleDepartments=[],
  salesOperations={},
  workforceOperations={},
  evidenceIds=[]
}={}) {
  const visible=new Set(visibleDepartments.filter(item=>NINE_DEPARTMENTS.includes(item)));
  const evidence=new Set(evidenceIds);
  if(!evidence.has('department_records'))return [];
  const rows=records.filter(row=>visible.has(row.department));
  const count=row=>Number(row?.count||0);
  const active=row=>row&&!['completed','cancelled'].includes(row.status)&&count(row)>0;
  const find=(department,types)=>rows.filter(row=>row.department===department&&types.includes(row.record_type));
  const signals=[];
  const add=(id,severity,title,detail,departments,requiredEvidence=['department_records'])=>{
    if(!departments.every(department=>visible.has(department)))return;
    const usedEvidence=requiredEvidence.filter(item=>evidence.has(item));
    if(!usedEvidence.includes('department_records'))return;
    signals.push({id,severity,title,detail,departments,evidence:usedEvidence,relationship:'review_only'});
  };

  for(const row of rows){
    const overdue=Number(row.overdue||0);
    if(overdue>0)add(
      row.department+'_'+row.record_type+'_overdue',
      ['risk','operations'].includes(row.department)?'high':'warning',
      row.record_type.replaceAll('_',' ')+' records are overdue',
      overdue+' overdue '+row.record_type.replaceAll('_',' ')+' record(s) in '+row.department.replaceAll('_',' ')+'. Review the source records and assign an owner.',
      [row.department]
    );
    if(['blocked','at_risk'].includes(row.status)&&count(row)>0)add(
      row.department+'_'+row.record_type+'_'+row.status,
      row.department==='risk'?'critical':'warning',
      row.record_type.replaceAll('_',' ')+' records are '+row.status.replaceAll('_',' '),
      count(row)+' '+row.record_type.replaceAll('_',' ')+' record(s) are marked '+row.status.replaceAll('_',' ')+'. Verify the current evidence and next action.',
      [row.department]
    );
  }

  for(const row of rows){
    if(row.department==='risk'&&['risk_register','exception'].includes(row.record_type)&&row.status==='open'&&count(row)>0)add(
      'risk_'+row.record_type+'_open','warning',
      'Active '+row.record_type.replaceAll('_',' ')+' records need review',
      count(row)+' open '+row.record_type.replaceAll('_',' ')+' record(s) remain active. Confirm the risk owner, mitigation and review date.',
      ['risk']
    );
    if(row.department==='operations'&&row.record_type==='incident'&&row.status==='open'&&count(row)>0)add(
      'operations_incident_open','warning',
      'Open operational incidents need triage',
      count(row)+' operational incident(s) remain open. Confirm severity, owner and resolution plan.',
      ['operations']
    );
  }

  const inventoryExposure=find('inventory',['stock_item','stock_movement','replenishment'])
    .some(row=>active(row)&&(['blocked','at_risk'].includes(row.status)||Number(row.overdue||0)>0));
  const procurementExposure=find('procurement',['purchase_request','supplier_order'])
    .some(row=>active(row));
  if(inventoryExposure&&procurementExposure)add(
    'inventory_procurement_replenishment_review','warning',
    'Inventory and procurement need a joint review',
    'Inventory records show a blocked, at-risk or overdue item while purchase requests or supplier orders remain active. Check item references, quantities and expected delivery dates; this signal does not prove a stock shortage.',
    ['inventory','procurement']
  );

  const customerExposure=find('customer_success',['service_case','renewal'])
    .some(row=>active(row)&&(['at_risk','blocked'].includes(row.status)||Number(row.overdue||0)>0));
  const salesFollowupPressure=Number(salesOperations.overdue_activities||0)>0||Number(salesOperations.stale_opportunities||0)>0;
  if(customerExposure&&salesFollowupPressure)add(
    'customer_success_sales_followup_review','warning',
    'Customer Success and Sales need a joint review',
    'A customer service case or renewal is overdue or at risk while Sales has overdue follow-ups or stale opportunities. Review customer ownership and next actions; do not infer that one caused the other.',
    ['customer_success','sales'],
    ['department_records','sales_operations']
  );

  const operationsExposure=find('operations',['operational_task','incident','process'])
    .some(row=>active(row)&&(['blocked','at_risk'].includes(row.status)||Number(row.overdue||0)>0));
  const workforcePressure=Number(workforceOperations.open_requisition_headcount||0)>0
    ||Number(workforceOperations.attendance_exceptions_today||0)>0
    ||Number(workforceOperations.blocked_onboarding_tasks||0)>0;
  if(operationsExposure&&workforcePressure)add(
    'operations_workforce_capacity_review','warning',
    'Operations and Workforce need a capacity review',
    'An operational task, incident or process is blocked, at risk or overdue while workforce hiring, attendance or onboarding exceptions are present. Confirm actual staffing and ownership before changing delivery commitments.',
    ['operations','workforce'],
    ['department_records','workforce_operations']
  );

  const riskExposure=find('risk',['risk_register','exception','control'])
    .some(row=>active(row));
  if(riskExposure&&visible.has('finance'))add(
    'risk_finance_control_review','high',
    'Open risk records require Finance control review',
    'The Risk register contains active risk, exception or control records. Review relevant financial exposure and supporting ledger evidence; no financial loss or causal relationship is assumed.',
    ['risk','finance'],
    ['department_records','ledger']
  );

  const strategyExposure=find('strategy',['strategic_goal','initiative','milestone'])
    .some(row=>active(row)&&(['blocked','at_risk'].includes(row.status)||Number(row.overdue||0)>0));
  const operationsExecution=find('operations',['operational_task','incident','process']).some(row=>active(row));
  if(strategyExposure&&visible.has('operations')&&operationsExecution)add(
    'strategy_execution_alignment_review','warning',
    'Strategy milestones need execution alignment',
    'A strategic goal, initiative or milestone is blocked, at risk or overdue while an Operations task, process or incident remains active. Review ownership and dates before revising commitments.',
    ['strategy','operations']
  );

  const rank={critical:0,high:1,warning:2,info:3};
  return signals.sort((a,b)=>(rank[a.severity]??9)-(rank[b.severity]??9)||a.id.localeCompare(b.id));
}

export async function buildVerifiedCompanyContext(db, companyId, { asOf = new Date(), departments = [], role = 'user' } = {}) {
  const company = (await db.query('SELECT id,name,base_currency FROM companies WHERE id=$1',[companyId])).rows[0];
  if (!company) throw new Error('Company was not found.');
  const end = asOf.toISOString().slice(0,10);
  const canSeeFinance=hasDepartmentAccess(role,departments,'finance');
  const canSeeSales=hasDepartmentAccess(role,departments,'sales');
  const canSeeWorkforce=hasDepartmentAccess(role,departments,'workforce');
  const startDate = new Date(asOf); startDate.setUTCDate(startDate.getUTCDate()-29);
  const from = startDate.toISOString().slice(0,10);
  const [finance,cashForecast,sales,workforce,salesOperations,workforceOperations,events,workItems,departmentRecords,insights,workflowRows] = await Promise.all([
    canSeeFinance?buildLedgerFinancialReport(db,companyId,{from,to:end,asOf:end}):Promise.resolve(null),
    canSeeFinance?buildLedgerCashForecast(db,companyId,{days:60,asOf:end}):Promise.resolve(null),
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
    canSeeSales ? db.query(`SELECT
      (SELECT COUNT(*)::int FROM sales_leads WHERE company_id=$1 AND status IN ('new','contacted','qualified')) AS active_leads,
      (SELECT COUNT(*)::int FROM sales_leads WHERE company_id=$1 AND status='qualified' AND converted_opportunity_id IS NULL) AS qualified_unconverted_leads,
      (SELECT COUNT(*)::int FROM sales_quotes WHERE company_id=$1 AND status='pending_approval') AS quotes_pending_approval,
      (SELECT COUNT(*)::int FROM sales_quotes WHERE company_id=$1 AND status IN ('sent','accepted')) AS live_quotes,
      (SELECT COALESCE(SUM(total_minor),0)::bigint FROM sales_quotes WHERE company_id=$1 AND status IN ('sent','accepted') AND currency=$2) AS live_quote_value_minor,
      (SELECT COUNT(*)::int FROM sales_activities WHERE company_id=$1 AND status='open' AND due_at < now()) AS overdue_activities,
      (SELECT COUNT(*)::int FROM sales_targets WHERE company_id=$1 AND period_start<=$3::date AND period_end>=$3::date AND currency=$2) AS active_targets`,[companyId,company.base_currency,end]) : Promise.resolve({rows:[{}]}),
    canSeeWorkforce ? db.query(`SELECT
      (SELECT COUNT(*)::int FROM hr_requisitions WHERE company_id=$1 AND status='open') AS open_requisitions,
      (SELECT COALESCE(SUM(headcount),0)::int FROM hr_requisitions WHERE company_id=$1 AND status='open') AS open_requisition_headcount,
      (SELECT COUNT(*)::int FROM hr_candidates WHERE company_id=$1 AND stage IN ('applied','screening','interview','offer')) AS active_candidates,
      (SELECT COUNT(*)::int FROM hr_onboarding_tasks WHERE company_id=$1 AND status IN ('open','in_progress','blocked') AND due_date<$2::date) AS overdue_onboarding_tasks,
      (SELECT COUNT(*)::int FROM hr_onboarding_tasks WHERE company_id=$1 AND status='blocked') AS blocked_onboarding_tasks,
      (SELECT COUNT(*)::int FROM hr_performance_reviews WHERE company_id=$1 AND status IN ('draft','submitted')) AS outstanding_reviews,
      (SELECT COUNT(*)::int FROM hr_attendance WHERE company_id=$1 AND attendance_date=$2::date AND status IN ('absent','half_day')) AS attendance_exceptions_today`,[companyId,end]) : Promise.resolve({rows:[{}]}),
    db.query(`SELECT target_department,status,COUNT(*)::int AS count,MIN(created_at) AS oldest_created_at
      FROM business_event_deliveries WHERE company_id=$1 GROUP BY target_department,status ORDER BY target_department,status`,[companyId]),
    db.query(`SELECT department,COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status IN ('open','in_progress','blocked'))::int AS open
      FROM department_work_items WHERE company_id=$1 GROUP BY department`,[companyId]),
    db.query(`SELECT department,record_type,status,COUNT(*)::int AS count,
      COUNT(*) FILTER(WHERE due_date < $2::date AND status NOT IN ('completed','cancelled'))::int AS overdue,
      COALESCE(SUM(amount_minor),0) AS amount_minor
      FROM department_operational_records WHERE company_id=$1 GROUP BY department,record_type,status ORDER BY department,record_type,status`,[companyId,end]),
    db.query(`SELECT severity,category,title,detail,last_seen FROM autonomy_insights
      WHERE company_id=$1 AND status='open' ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,last_seen DESC LIMIT 30`,[companyId]),
    db.query(`SELECT w.id,w.workflow_type,w.title,w.status,w.source_signal,w.created_at,w.approved_at,w.completed_at,
      COUNT(s.id)::int AS total_steps,COUNT(s.id) FILTER(WHERE s.status='verified')::int AS verified_steps
      FROM business_workflows w LEFT JOIN business_workflow_steps s ON s.workflow_id=w.id AND s.company_id=w.company_id
      WHERE w.company_id=$1 GROUP BY w.id ORDER BY w.created_at DESC LIMIT 30`,[companyId])
  ]);
  const s=sales.rows[0]||{}, h=workforce.rows[0]||{};
  const evidence = [
    ...(canSeeFinance?[{id:'ledger',source:'Posted general ledger',verified:true,asOf:end},{id:'cash_forecast',source:'60-day ledger cash forecast with recorded assumptions; forecast values are estimates',verified:true,asOf:end}]:[]),
    ...(canSeeSales?[{id:'sales',source:'Sales opportunities table',verified:true,asOf:end},{id:'sales_operations',source:'Sales leads, quotes, activities and active target aggregates',verified:true,asOf:end}]:[]),
    ...(canSeeWorkforce?[{id:'workforce',source:'HR employee and leave registers',verified:true,asOf:end},{id:'workforce_operations',source:'HR attendance, hiring pipeline, onboarding and performance review aggregates',verified:true,asOf:end}]:[]),
    ...(departments.length||['admin','developer'].includes(role)?[{id:'events',source:'Cross-department event delivery register',verified:true,asOf:end},{id:'department_work_items',source:'Approved department work-item register for authorised departments',verified:true,asOf:end}]:[]),
    ...( ['inventory','procurement','customer_success','operations','risk','strategy'].some(department=>hasDepartmentAccess(role,departments,department))?[{id:'department_records',source:'Structured operational records for authorised departments',verified:true,asOf:end}]:[]),
    ...(canSeeFinance?[{id:'monitor',source:'Autonomy monitor findings',verified:true,asOf:end}]:[])
  ];
  const visibleDepartments=NINE_DEPARTMENTS.filter(department=>hasDepartmentAccess(role,departments,department));
  const departmentSignals=detectNineDepartmentDependencies({
    records:departmentRecords.rows,
    visibleDepartments,
    salesOperations:{...(salesOperations.rows[0]||{}),stale_opportunities:s.stale_count},
    workforceOperations:workforceOperations.rows[0]||{},
    evidenceIds:evidence.map(item=>item.id)
  });
  const departmentWorkflowCandidates=departmentSignals.map(signal=>({
    id:'review_'+signal.id,sourceSignal:signal.id,title:signal.title,departments:signal.departments,
    status:'suggested_not_created',approvalRequired:true,evidence:signal.evidence
  }));
  const workflowDepartments={sales_workforce_delivery_alignment:['sales','workforce','finance'],quote_to_cash_readiness:['sales','finance'],hiring_budget_readiness:['workforce','finance'],inventory_procurement_replenishment_review:['inventory','procurement'],customer_success_sales_followup_review:['customer_success','sales'],operations_workforce_capacity_review:['operations','workforce'],risk_finance_control_review:['risk','finance'],strategy_execution_alignment_review:['strategy','operations']};
  const activeWorkflows=workflowRows.rows.filter(item=>(workflowDepartments[item.workflow_type]||[]).every(department=>hasDepartmentAccess(role,departments,department))).map(item=>({
    id:item.id,type:item.workflow_type,title:item.title,status:item.status,sourceSignal:item.source_signal,
    totalSteps:Number(item.total_steps||0),verifiedSteps:Number(item.verified_steps||0),
    createdAt:item.created_at,approvedAt:item.approved_at,completedAt:item.completed_at
  }));
  const threeDepartmentIntegration=buildThreeDepartmentIntegration({
    access:{finance:canSeeFinance,sales:canSeeSales,workforce:canSeeWorkforce},
    finance:canSeeFinance?{profitAndLoss:finance.profitAndLoss,cashPosition:finance.cashPosition,cashForecast}:null,
    sales:canSeeSales?{operations:{qualifiedUnconvertedLeads:safeNumber((salesOperations.rows[0]||{}).qualified_unconverted_leads),quotesPendingApproval:safeNumber((salesOperations.rows[0]||{}).quotes_pending_approval),overdueActivities:safeNumber((salesOperations.rows[0]||{}).overdue_activities)}}:null,
    workforce:canSeeWorkforce?{activeEmployees:safeNumber(h.active_count),operations:{openRequisitionHeadcount:safeNumber((workforceOperations.rows[0]||{}).open_requisition_headcount),activeCandidates:safeNumber((workforceOperations.rows[0]||{}).active_candidates),overdueOnboardingTasks:safeNumber((workforceOperations.rows[0]||{}).overdue_onboarding_tasks),blockedOnboardingTasks:safeNumber((workforceOperations.rows[0]||{}).blocked_onboarding_tasks)}}:null,
    eventDeliveries:events.rows,evidence,activeWorkflows,asOf:end
  });
  return {
    company:{id:company.id,name:company.name,currency:company.base_currency,asOf:end,period:{from,to:end}},
    finance:canSeeFinance?{profitAndLoss:finance.profitAndLoss,balanceSheet:finance.balanceSheet,cashPosition:finance.cashPosition,
      workingCapital:finance.workingCapital,taxSummary:finance.taxSummary,trialBalance:finance.trialBalance,cashForecast}:null,
    access:{finance:canSeeFinance,sales:canSeeSales,workforce:canSeeWorkforce},
    sales:canSeeSales?{openOpportunities:safeNumber(s.open_count),wonOpportunities:safeNumber(s.won_count),
      weightedPipelineMinor:safeNumber(s.weighted_pipeline_minor),staleOpportunities:safeNumber(s.stale_count),
      overdueCloseDates:safeNumber(s.overdue_close_count),operations:{
        activeLeads:safeNumber((salesOperations.rows[0]||{}).active_leads),
        qualifiedUnconvertedLeads:safeNumber((salesOperations.rows[0]||{}).qualified_unconverted_leads),
        quotesPendingApproval:safeNumber((salesOperations.rows[0]||{}).quotes_pending_approval),
        liveQuotes:safeNumber((salesOperations.rows[0]||{}).live_quotes),
        liveQuoteValueMinor:safeNumber((salesOperations.rows[0]||{}).live_quote_value_minor),
        overdueActivities:safeNumber((salesOperations.rows[0]||{}).overdue_activities),
        activeTargets:safeNumber((salesOperations.rows[0]||{}).active_targets)
      }}:null,
    workforce:canSeeWorkforce?{activeEmployees:safeNumber(h.active_count),onLeave:safeNumber(h.on_leave_count),
      inactiveEmployees:safeNumber(h.inactive_count),pendingLeaveRequests:safeNumber(h.pending_leave_count),operations:{
        openRequisitions:safeNumber((workforceOperations.rows[0]||{}).open_requisitions),
        openRequisitionHeadcount:safeNumber((workforceOperations.rows[0]||{}).open_requisition_headcount),
        activeCandidates:safeNumber((workforceOperations.rows[0]||{}).active_candidates),
        overdueOnboardingTasks:safeNumber((workforceOperations.rows[0]||{}).overdue_onboarding_tasks),
        blockedOnboardingTasks:safeNumber((workforceOperations.rows[0]||{}).blocked_onboarding_tasks),
        outstandingReviews:safeNumber((workforceOperations.rows[0]||{}).outstanding_reviews),
        attendanceExceptionsToday:safeNumber((workforceOperations.rows[0]||{}).attendance_exceptions_today)
      }}:null,
    crossDepartment:{
      integration:{
        financeSales:canSeeFinance&&canSeeSales?{
          cashForecastAvailable:true,
          weightedSalesPipelineMinor:safeNumber(s.weighted_pipeline_minor),
          liveQuoteValueMinor:safeNumber((salesOperations.rows[0]||{}).live_quote_value_minor),
          qualifiedLeadsAwaitingConversion:safeNumber((salesOperations.rows[0]||{}).qualified_unconverted_leads),
          overdueSalesFollowUps:safeNumber((salesOperations.rows[0]||{}).overdue_activities),
          interpretation:'Sales pipeline and quotes are commercial indicators, not posted cash or booked revenue. Compare them with the posted-ledger cash forecast; do not add pipeline values to cash.'
        }:null,
        financeWorkforce:canSeeFinance&&canSeeWorkforce?{
          activeEmployees:safeNumber(h.active_count),
          openHiringHeadcount:safeNumber((workforceOperations.rows[0]||{}).open_requisition_headcount),
          overdueOnboardingTasks:safeNumber((workforceOperations.rows[0]||{}).overdue_onboarding_tasks),
          pendingLeaveApprovals:safeNumber(h.pending_leave_count),
          interpretation:'Hiring demand and workforce obligations should be reviewed against Finance cash and approved payroll records. Headcount is not a payroll expense estimate.'
        }:null,
        salesWorkforce:canSeeSales&&canSeeWorkforce?{
          openOpportunities:safeNumber(s.open_count),
          activeCandidates:safeNumber((workforceOperations.rows[0]||{}).active_candidates),
          openHiringHeadcount:safeNumber((workforceOperations.rows[0]||{}).open_requisition_headcount),
          interpretation:'Compare sales capacity demand with open hiring and candidate pipeline; no causal link is assumed.'
        }:null
      },
      departmentCoverage:['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']
        .filter(department=>['admin','developer'].includes(role)||departments.includes(department))
        .map(department=>({
          department,
          operationalRecords:true,
          recordModel:['finance','sales','workforce'].includes(department)?'native_department_register':'structured_operational_records',
          workItems:(workItems.rows.find(item=>item.department===department)||{}).total||0,
          openWorkItems:(workItems.rows.find(item=>item.department===department)||{}).open||0,
          eventDeliveries:events.rows.filter(item=>item.target_department===department),
          domainRecords:departmentRecords.rows.filter(item=>item.department===department)
        })),
      pairwiseConnections:(()=>{
        const visible=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']
          .filter(department=>['admin','developer'].includes(role)||departments.includes(department));
        const coverage=visible.map(department=>({
          department,
          records:departmentRecords.rows.filter(item=>item.department===department),
          workItems:workItems.rows.find(item=>item.department===department)||{total:0,open:0},
          inboundEvents:events.rows.filter(item=>item.target_department===department)
        }));
        const pairs=[];
        for(let i=0;i<coverage.length;i++)for(let j=i+1;j<coverage.length;j++){
          const a=coverage[i],b=coverage[j];
          pairs.push({
            departments:[a.department,b.department],
            connection:'shared operational context and routed events',
            firstDepartment:{recordGroups:a.records,workItems:a.workItems},
            secondDepartment:{recordGroups:b.records,workItems:b.workItems},
            eventDeliveryCounts:{
              firstDepartment:a.inboundEvents.reduce((sum,item)=>sum+Number(item.count||0),0),
              secondDepartment:b.inboundEvents.reduce((sum,item)=>sum+Number(item.count||0),0)
            },
            interpretation:'A relationship for review, not proof of causation. Use only the records and events shown; do not infer missing values.'
          });
        }
        return pairs;
      })(),
      pendingBusinessEvents:events.rows.filter(item=>['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'].includes(item.target_department)&&item.status==='pending'&&hasDepartmentAccess(role,departments,item.target_department)),
      departmentSignals,
      workflowCandidates:departmentWorkflowCandidates,
      openMonitorFindings:canSeeFinance?insights.rows:[]
    },
    evidence,
    threeDepartmentIntegration
  };
}

const median = values => {
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return 0;
  const middle=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
};

export function detectRobustSeasonalAnomaly({currentValue,elapsedDays,month,history=[],direction='increase'}){
  const current=Number(currentValue),days=Math.max(1,Number(elapsedDays)||1);
  const rate=current/days*30.4375;
  const usable=history.map(item=>{
    const period=String(item.period||'').slice(0,10),value=Number(item.value);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(period)||!Number.isFinite(value))return null;
    const year=Number(period.slice(0,4)),m=Number(period.slice(5,7));
    const monthDays=new Date(Date.UTC(year,m,0)).getUTCDate();
    return {year,month:m,rate:value/monthDays*30.4375};
  }).filter(Boolean).sort((a,b)=>a.year-b.year||a.month-b.month);
  const seasonal=usable.filter(item=>item.month===Number(month));
  const baselineSet=seasonal.length>=2?seasonal:usable.slice(-12);
  if(baselineSet.length<(seasonal.length>=2?2:6))return {detected:false,reason:'insufficient_history',sampleSize:baselineSet.length,seasonal:seasonal.length>=2};
  const values=baselineSet.map(item=>item.rate),center=median(values);
  const mad=median(values.map(value=>Math.abs(value-center)));
  const scale=mad>0?1.4826*mad:Math.max(Math.abs(center)*0.08,1);
  const robustZ=(rate-center)/scale;
  const relative=center===0?0:(rate-center)/Math.abs(center);
  const detected=direction==='increase'?(robustZ>=3.5&&relative>=0.25):(robustZ<=-3.5&&relative<=-0.25);
  return {detected,rate,baseline:center,robustZ,relativeChangePct:center?Math.round(relative*100):null,sampleSize:baselineSet.length,seasonal:seasonal.length>=2};
}

export async function runPredictiveAnomalyScan(db,{asOf=new Date()}={}) {
  const companies=(await db.query('SELECT id,base_currency FROM companies')).rows;
  const created=[];
  const end=asOf.toISOString().slice(0,10),currentStart=monthStart(asOf),elapsedDays=asOf.getUTCDate();
  const historyStart=new Date(Date.UTC(asOf.getUTCFullYear(),asOf.getUTCMonth()-24,1)).toISOString().slice(0,10);
  const month=asOf.getUTCMonth()+1;
  for(const company of companies){
    const activeKeys=new Set();
    const historyRows=(await db.query(`SELECT date_trunc('month',j.entry_date)::date AS period,
      COALESCE(SUM(l.debit_minor-l.credit_minor) FILTER(WHERE a.account_type='expense'),0) AS expenses,
      COALESCE(SUM(l.credit_minor-l.debit_minor) FILTER(WHERE a.account_type='income'),0) AS revenue
      FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id AND l.company_id=j.company_id
      JOIN ledger_accounts a ON a.company_id=l.company_id AND a.code=l.account_code
      WHERE j.company_id=$1 AND j.source_type<>'opening_balance' AND j.entry_date >= $2 AND j.entry_date < $3
      GROUP BY date_trunc('month',j.entry_date)::date ORDER BY period`,[company.id,historyStart,currentStart])).rows;
    const current=(await db.query(`SELECT
      COALESCE(SUM(l.debit_minor-l.credit_minor) FILTER(WHERE a.account_type='expense'),0) AS expenses,
      COALESCE(SUM(l.credit_minor-l.debit_minor) FILTER(WHERE a.account_type='income'),0) AS revenue
      FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id AND l.company_id=j.company_id
      JOIN ledger_accounts a ON a.company_id=l.company_id AND a.code=l.account_code
      WHERE j.company_id=$1 AND j.source_type<>'opening_balance' AND j.entry_date BETWEEN $2 AND $3`,[company.id,currentStart,end])).rows[0]||{};
    const rules=[
      {key:'expense-spike',field:'expenses',direction:'increase',title:'Expense run-rate is an unusual seasonal outlier'},
      {key:'revenue-drop',field:'revenue',direction:'decrease',title:'Revenue run-rate is an unusual seasonal outlier'}
    ];
    for(const rule of rules){
      const anomaly=detectRobustSeasonalAnomaly({currentValue:safeNumber(current[rule.field]),elapsedDays,month,
        history:historyRows.map(item=>({period:item.period,value:safeNumber(item[rule.field])})),direction:rule.direction});
      if(!anomaly.detected)continue;
      const key=company.id+':predictive:'+rule.key+':'+currentStart;
      activeKeys.add(key);
      const detail=rule.field+' posted-ledger run-rate is '+anomaly.relativeChangePct+'% '+(rule.direction==='increase'?'above':'below')+
        ' a robust '+(anomaly.seasonal?'same-calendar-month seasonal':'rolling 12-month')+' baseline. Robust z-score: '+
        anomaly.robustZ.toFixed(2)+'. Baseline samples: '+anomaly.sampleSize+'. Current period: '+currentStart+' to '+end+
        '. This statistical alert is a screening signal, not a causal diagnosis or a trained-ML prediction.';
      await db.query(`INSERT INTO autonomy_insights(id,company_id,dedupe_key,severity,category,title,detail,status,first_seen,last_seen)
        VALUES($1,$2,$3,'warning','Seasonal statistical anomaly',$4,$5,'open',$6,$6)
        ON CONFLICT(dedupe_key) DO UPDATE SET detail=excluded.detail,status='open',last_seen=excluded.last_seen,resolved_at=NULL`,
        [crypto.randomUUID(),company.id,key,rule.title,detail,asOf.toISOString()]);
      created.push({companyId:company.id,key,title:rule.title,anomaly});
    }
    const previous=(await db.query("SELECT dedupe_key FROM autonomy_insights WHERE company_id=$1 AND status='open' AND dedupe_key LIKE $2",[company.id,company.id+':predictive:%'])).rows;
    for(const item of previous)if(!activeKeys.has(item.dedupe_key))await db.query("UPDATE autonomy_insights SET status='resolved',resolved_at=$1 WHERE company_id=$2 AND dedupe_key=$3 AND status='open'",[asOf.toISOString(),company.id,item.dedupe_key]);
  }
  return created;
}

const ACTION_DEPARTMENTS = new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
const BUDGET_METRICS = new Set(['revenue_target','expense_limit','cash_minimum','receivables_limit','payables_limit','gross_profit_target','inventory_limit','debt_limit','tax_liability_limit']);
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value||'')) && !Number.isNaN(Date.parse(String(value)+'T00:00:00Z'));

export function hasDepartmentAccess(role,departments=[],department=''){return ['admin','developer'].includes(role)||(Array.isArray(departments)&&departments.includes(department));}

export function remainingSupplierBillMinor({originalMinor=0,settledMinor=0,advanceMinor=0,reservedMinor=0}={}){
  const values=[originalMinor,settledMinor,advanceMinor,reservedMinor].map(Number);
  if(values.some(value=>!Number.isSafeInteger(value)||value<0))throw new Error('Supplier bill balances exceed supported safe currency precision.');
  return Math.max(0,values[0]-values[1]-values[2]-values[3]);
}
export function validateSupplierPaymentAmount(amountMinor,availableMinor){
  if(!Number.isSafeInteger(Number(amountMinor))||Number(amountMinor)<=0)throw new Error('Payment amount must be a positive safe integer in minor currency units.');
  if(Number(amountMinor)>Number(availableMinor))throw new Error('Payment amount exceeds the supplier bill balance remaining after settlements, advances and approved instructions.');
  return true;
}

export function actionDepartment(type,payload={}){
  if(type==='sales.set_next_action')return 'sales';
  if(type==='finance.set_budget_target'||type==='finance.prepare_supplier_payment')return 'finance';
  if(type==='workforce.review_leave_request')return 'workforce';
  if(type==='department.create_work_item'||type==='department.update_work_item'||type==='department.create_record'||type==='department.update_record')return String(payload.department||'');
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
  if(type==='finance.prepare_supplier_payment'){
    const billJournalEntryId=String(payload.billJournalEntryId||'').trim();
    const amountMinor=Number(payload.amountMinor);
    const executionDate=String(payload.executionDate||'');
    if(!billJournalEntryId||!Number.isSafeInteger(amountMinor)||amountMinor<=0||!validDate(executionDate))throw new Error('A supplier bill, positive amount in minor currency units and valid execution date are required.');
    return {billJournalEntryId,amountMinor,executionDate};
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
    const completionNote=String(payload.completionNote||'').trim().slice(0,1200);
    if(!ACTION_DEPARTMENTS.has(department)||!workItemId||!['open','in_progress','blocked','completed','cancelled'].includes(status))throw new Error('A supported department, work item and valid status are required.');
    return {department,workItemId,status,completionNote};
  }
  if(type==='department.create_record'){
    const department=String(payload.department||'').trim(),recordType=String(payload.recordType||'').trim();
    const allowed={
      inventory:['stock_item','stock_movement','replenishment'],
      procurement:['purchase_request','supplier_order','supplier'],
      customer_success:['customer_account','service_case','renewal'],
      operations:['process','operational_task','incident'],
      risk:['risk_register','control','exception'],
      strategy:['strategic_goal','initiative','milestone']
    };
    const title=String(payload.title||'').trim().slice(0,180),status=String(payload.status||'open');
    const dueDate=payload.dueDate?String(payload.dueDate):null;
    const amountMinor=payload.amountMinor===null||payload.amountMinor===undefined||payload.amountMinor===''?null:Number(payload.amountMinor);
    const currency=payload.currency?String(payload.currency).toUpperCase():null;
    if(!allowed[department]?.includes(recordType)||!title||!['open','in_progress','blocked','completed','cancelled','at_risk'].includes(status)||(dueDate&&!validDate(dueDate))||(amountMinor!==null&&(!Number.isSafeInteger(amountMinor)||amountMinor<0))||(currency&&!/^[A-Z]{3}$/.test(currency)))throw new Error('A valid department record type, title, status and optional date/amount/currency are required.');
    const details=payload.details&&typeof payload.details==='object'&&!Array.isArray(payload.details)?payload.details:{};
    if(JSON.stringify(details).length>5000)throw new Error('Department record details are too large.');
    return {department,recordType,title,status,dueDate,amountMinor,currency,details,ownerReference:String(payload.ownerReference||'').trim().slice(0,180)||null};
  }
  if(type==='department.update_record'){
    const department=String(payload.department||'').trim(),recordId=String(payload.recordId||'').trim(),status=String(payload.status||'');
    if(!['inventory','procurement','customer_success','operations','risk','strategy'].includes(department)||!recordId||!['open','in_progress','blocked','completed','cancelled','at_risk'].includes(status))throw new Error('A supported department, record and valid status are required.');
    return {department,recordId,status};
  }
  throw new Error('This action type is not supported for approval execution.');
}

export function startPredictiveAnomalyMonitor(db,{intervalMs=300000,onError=()=>{}}={}){
  if(typeof db?.query!=='function')return {tick:async()=>[],stop(){}};
  let stopped=false,running=false;
  const tick=async()=>{
    if(stopped||running)return;
    running=true;
    try{await runPredictiveAnomalyScan(db);await runThreeDepartmentAnomalyScan(db);}catch(error){onError(error);}finally{running=false;}
  };
  void tick();
  const timer=setInterval(()=>void tick(),Math.max(60000,intervalMs));
  timer.unref?.();
  return {tick,stop(){stopped=true;clearInterval(timer);}};
}

export async function runReliableAiAnalysis(openai,context,question,{model=process.env.OPENAI_MODEL||'gpt-6.2-astra'}={}){
  const fallback=()=>{
    const findings=(context.crossDepartment?.openMonitorFindings||[]).slice(0,8)
      .map(item=>'- '+item.title+': '+item.detail+' [monitor]').join('\n');
    const integration=context.threeDepartmentIntegration||{};
    const dependencySummary=(integration.dependencySignals||[]).slice(0,6).map(item=>'- '+item.signal+': '+item.interpretation+' ['+(item.departments.includes('finance')?'ledger, cash_forecast, ':'')+(item.departments.includes('sales')?'sales_operations, ':'')+(item.departments.includes('workforce')?'workforce_operations':'').replace(/, $/,'')+']').join('\n');
    const anomalySummary=(integration.anomalies||[]).slice(0,6).map(item=>'- '+item.meaning+' ['+(item.evidence||[]).join(', ')+']').join('\n');
    const departmentSignalSummary=(context.crossDepartment?.departmentSignals||[]).slice(0,8).map(item=>'- '+item.title+': '+item.detail+' ['+(item.evidence||[]).join(', ')+']').join('\n');
    const workflowSummary=[...(integration.activeWorkflows||[]).map(item=>'- '+item.title+': '+item.status+' ('+item.verifiedSteps+'/'+item.totalSteps+' steps verified)'),...(integration.workflowCandidates||[]).slice(0,6).map(item=>'- '+item.title+' (proposal only; approval required)'),...(context.crossDepartment?.workflowCandidates||[]).slice(0,6).map(item=>'- '+item.title+' across '+item.departments.join(' + ')+' (proposal only; approval required)')].join('\n');
    return {
      answer:'The AI provider is unavailable. This is a deterministic system summary, not AI-generated analysis.\n\n'+
        'Company: '+context.company.name+' [events]. Date: '+context.company.asOf+'.\n'+
        'Finance access: '+(context.access?.finance?'available':'restricted')+'.'+(context.finance?' Posted-ledger context is available [ledger].':'')+'\n'+
        'Open sales opportunities: '+(context.sales?context.sales.openOpportunities:'restricted')+
        '; stale: '+(context.sales?context.sales.staleOpportunities:'restricted')+
        '; qualified leads awaiting conversion: '+(context.sales?.operations?.qualifiedUnconvertedLeads??'restricted')+
        '; pending quote approvals: '+(context.sales?.operations?.quotesPendingApproval??'restricted')+
        '; overdue sales follow-ups: '+(context.sales?.operations?.overdueActivities??'restricted')+' [sales, sales_operations].\n'+
        'Active employees: '+(context.workforce?context.workforce.activeEmployees:'restricted')+
        '; pending leave requests: '+(context.workforce?context.workforce.pendingLeaveRequests:'restricted')+
        '; open hiring headcount: '+(context.workforce?.operations?.openRequisitionHeadcount??'restricted')+
        '; overdue onboarding tasks: '+(context.workforce?.operations?.overdueOnboardingTasks??'restricted')+' [workforce, workforce_operations].\n'+
        (context.crossDepartment?.integration?.financeSales?'Finance-Sales connection: '+JSON.stringify(context.crossDepartment.integration.financeSales)+' [ledger, cash_forecast, sales, sales_operations].\n':'')+
        (context.crossDepartment?.integration?.financeWorkforce?'Finance-HR connection: '+JSON.stringify(context.crossDepartment.integration.financeWorkforce)+' [ledger, cash_forecast, workforce, workforce_operations].\n':'')+
        (findings?'Monitor findings:\n'+findings:'No open monitor findings [monitor].')+'\n'+
        (dependencySummary?'Cross-department dependency signals:\n'+dependencySummary+'\n':'')+
        (anomalySummary?'Cross-department and department anomalies:\n'+anomalySummary+'\n':'')+
        (departmentSignalSummary?'Nine-department operational review signals:\n'+departmentSignalSummary+'\n':'')+
        (workflowSummary?'Suggested reviews (not created or executed):\n'+workflowSummary+'\n':'')+
        'No action was taken.',
      provider:'rules_fallback',model:null
    };
  };
  if(!openai)return {...fallback(),failureReason:'provider_not_configured'};
  const instructions='You are BUSINEST, a rigorous business operating intelligence analyst. Use only the server-assembled verified company context. The finance section may be null when the user lacks Finance permission; never infer or reveal restricted departmental data. The current native integration scope is Finance, Sales and Workforce (HR). Other departments are intentionally deferred; do not present their generic record models as completed native integrations. The threeDepartmentIntegration.layers describe only the first three native departments: Finance, Sales and Workforce. The crossDepartment.departmentCoverage and crossDepartment.pairwiseConnections arrays may also include permission-filtered structured operational records and work items from all nine departments; treat those six additional departments as generic record layers, not completed native integrations. Use the nine integration layers to identify evidence-backed dependencies, and use crossDepartment.departmentSignals as permission-filtered operational review signals across the nine departments. Explain the linked departments, assumptions and evidence IDs; these signals are not proof of causation. Use crossDepartment.workflowCandidates and threeDepartmentIntegration.workflowCandidates only as suggestions; no workflow exists until an authorised user proposes it and all required departments approve it. Report live workflow progress and explain verified completion. A workflow task is verified only when its linked work item is persisted as completed and its authorised owner supplies a completion note; the system re-reads the source record. Never imply causation, treat an event acknowledgement as completed work, invent numeric impact, or expose restricted departments. Never use browser/client snapshots or invent company facts. Every factual claim must include evidence IDs in square brackets, selected only from the supplied evidence list. Distinguish posted ledger facts, sales pipeline, quote and lead aggregates, workforce aggregates, event queue, and monitor findings. Sales pipeline and live quote values are not posted cash or booked revenue. HR values are aggregate counts only; headcount and hiring plans are not payroll expense. Use the supplied financeSales, financeWorkforce and salesWorkforce integration summaries to explain cross-department trade-offs, and use opportunitySignals only as evidence-backed opportunities for human review; do not infer causation or combine incompatible values. Explain uncertainty and missing data. Recommendations must include evidence IDs, expected benefit, risks, assumptions, and a human verification step. Do not provide statutory, legal, investment or lending advice. Never claim to execute an action. Actions require a separate proposal and human approval. Quote supplied financial values exactly; do not calculate.';
  try{
    const response=await openai.responses.create({model,instructions,
      input:[{role:'user',content:'VERIFIED COMPANY CONTEXT:\n'+JSON.stringify(context)+'\nQUESTION:\n'+question}],store:false},{timeout:30000,maxRetries:2});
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
