import crypto from 'node:crypto';
const DEPARTMENTS=['finance','sales','workforce'];

const canSee=(access,department)=>access?.[department]===true;
const n=value=>Number.isFinite(Number(value))?Number(value):0;

/**
 * Deterministic integration layer for BUSINEST's first three native departments.
 * It never estimates money, infers causation, creates actions, or exposes a
 * department unless the caller has permission for it.
 */
export function buildThreeDepartmentIntegration({access={},finance=null,sales=null,workforce=null,eventDeliveries=[],evidence=[],activeWorkflows=[],asOf=null}={}){
  const visible=DEPARTMENTS.filter(department=>canSee(access,department));
  const allowedEvidence=evidence.filter(item=>{
    if(item.id==='ledger'||item.id==='cash_forecast'||item.id==='monitor')return canSee(access,'finance');
    if(item.id==='sales'||item.id==='sales_operations')return canSee(access,'sales');
    if(item.id==='workforce'||item.id==='workforce_operations')return canSee(access,'workforce');
    return item.id==='events'&&visible.length>0;
  });
  const pairDefinitions=[
    {a:'finance',b:'sales',name:'cash_and_commercial_demand',purpose:'Compare posted cash and cash forecast with sales pipeline, quote approvals and collections activity.',guardrail:'Pipeline and quotes are not cash or booked revenue.'},
    {a:'finance',b:'workforce',name:'cash_and_workforce_capacity',purpose:'Review approved payroll and cash commitments alongside hiring demand, attendance and onboarding.',guardrail:'Headcount is not a payroll-cost estimate; use approved payroll records only.'},
    {a:'sales',b:'workforce',name:'commercial_and_people_capacity',purpose:'Review opportunity workload, follow-up capacity and hiring/onboarding readiness together.',guardrail:'Correlation is not causation; candidate counts do not prove available delivery capacity.'}
  ];
  const connections=pairDefinitions.filter(pair=>canSee(access,pair.a)&&canSee(access,pair.b)).map(pair=>({...pair,departments:[pair.a,pair.b]}));

  const s=sales?.operations||{},w=workforce?.operations||{};
  const dependencies=[];
  if(canSee(access,'finance')&&canSee(access,'sales')){
    if(n(s.qualifiedUnconvertedLeads)>0)dependencies.push({id:'finance_sales_qualified_leads',departments:['finance','sales'],signal:'qualified_leads_waiting',severity:n(s.overdueActivities)>0?'warning':'info',facts:{qualifiedUnconvertedLeads:n(s.qualifiedUnconvertedLeads),overdueActivities:n(s.overdueActivities)},interpretation:'Qualified demand exists; review conversion and collection assumptions against the cash forecast. No revenue or cash is assumed.'});
    if(n(s.quotesPendingApproval)>0)dependencies.push({id:'finance_sales_quote_approvals',departments:['finance','sales'],signal:'quotes_need_approval',severity:'warning',facts:{quotesPendingApproval:n(s.quotesPendingApproval)},interpretation:'Quote approvals may affect future commercial activity, but do not change the ledger until a valid transaction is posted.'});
  }
  if(canSee(access,'finance')&&canSee(access,'workforce')){
    if(n(w.openRequisitionHeadcount)>0)dependencies.push({id:'finance_workforce_hiring',departments:['finance','workforce'],signal:'hiring_capacity_review',severity:'info',facts:{openRequisitionHeadcount:n(w.openRequisitionHeadcount),activeEmployees:n(workforce.activeEmployees)},interpretation:'Review hiring demand against approved budgets and payroll data. No salary or cash impact is estimated.'});
    if(n(w.blockedOnboardingTasks)>0||n(w.overdueOnboardingTasks)>0)dependencies.push({id:'finance_workforce_onboarding',departments:['finance','workforce'],signal:'onboarding_execution_risk',severity:'warning',facts:{blockedOnboardingTasks:n(w.blockedOnboardingTasks),overdueOnboardingTasks:n(w.overdueOnboardingTasks)},interpretation:'Workforce onboarding is delayed; confirm whether any approved start dates or payroll assumptions need review.'});
  }
  if(canSee(access,'sales')&&canSee(access,'workforce')){
    if(n(s.overdueActivities)>0||n(w.openRequisitionHeadcount)>0)dependencies.push({id:'sales_workforce_capacity',departments:['sales','workforce'],signal:'sales_capacity_alignment',severity:n(s.overdueActivities)>0?'warning':'info',facts:{overdueSalesActivities:n(s.overdueActivities),openHiringHeadcount:n(w.openRequisitionHeadcount),activeCandidates:n(w.activeCandidates)},interpretation:'Compare sales follow-up workload with hiring and onboarding capacity; neither metric alone proves a capacity shortfall.'});
  }

  const workflowCandidates=dependencies.map(item=>({
    id:'review_'+item.id,sourceSignal:item.id,departments:item.departments,
    title:item.signal==='quotes_need_approval'?'Review pending quote approvals':item.signal==='hiring_capacity_review'?'Review hiring against approved budget':item.signal==='onboarding_execution_risk'?'Resolve overdue onboarding dependencies':item.signal==='sales_capacity_alignment'?'Review Sales and HR capacity alignment':'Review Sales demand against cash assumptions',
    status:'suggested_not_created',approvalRequired:true,execution:'No action is created or executed by this analysis.'
  }));
  const eventRows=eventDeliveries.filter(item=>visible.includes(item.target_department));
  const pendingRows=eventRows.filter(item=>item.status==='pending');
  const oldestPendingAt=pendingRows.map(item=>item.oldest_created_at).filter(Boolean).sort((a,b)=>new Date(a)-new Date(b))[0]||null;
  const oldestPendingAgeHours=oldestPendingAt&&asOf?Math.max(0,Math.round((new Date(asOf)-new Date(oldestPendingAt))/3600000)):null;
  const eventHealth={
    visibleDepartments:visible,
    pendingDeliveries:pendingRows.reduce((sum,item)=>sum+n(item.count),0),
    acknowledgedDeliveries:eventRows.filter(item=>item.status==='acknowledged').reduce((sum,item)=>sum+n(item.count),0),
    oldestPendingAt,
    oldestPendingAgeHours,
    stalePendingDeliveries:oldestPendingAgeHours!==null&&oldestPendingAgeHours>=24,
    meaning:'Acknowledgement confirms that a department has seen a routed event; it does not verify completion of downstream business work.'
  };
  const anomalies=[];
  if(canSee(access,'sales')&&n(s.overdueActivities)>0)anomalies.push({id:'sales_overdue_followups',department:'sales',severity:'warning',count:n(s.overdueActivities),evidence:['sales_operations'],meaning:'Open Sales activities are past due.'});
  if(canSee(access,'workforce')&&(n(w.blockedOnboardingTasks)>0||n(w.overdueOnboardingTasks)>0))anomalies.push({id:'workforce_onboarding_delay',department:'workforce',severity:'warning',count:n(w.blockedOnboardingTasks)+n(w.overdueOnboardingTasks),evidence:['workforce_operations'],meaning:'Onboarding tasks are blocked or overdue.'});
  if(canSee(access,'sales')&&n(s.quotesPendingApproval)>0)anomalies.push({id:'sales_quote_approval_backlog',department:'sales',severity:'info',count:n(s.quotesPendingApproval),evidence:['sales_operations'],meaning:'Quotes are waiting for approval.'});
  if(canSee(access,'sales')&&canSee(access,'workforce')&&n(s.overdueActivities)>0&&(n(w.blockedOnboardingTasks)>0||n(w.overdueOnboardingTasks)>0))anomalies.push({id:'sales_workforce_delivery_capacity_risk',departments:['sales','workforce'],severity:'warning',facts:{overdueSalesActivities:n(s.overdueActivities),blockedOnboardingTasks:n(w.blockedOnboardingTasks),overdueOnboardingTasks:n(w.overdueOnboardingTasks)},evidence:['sales_operations','workforce_operations'],meaning:'Sales follow-ups and workforce onboarding are both delayed. This is a coordination risk to review, not proof that one caused the other.'});

  const impactPreviews=dependencies.map(item=>({
    signalId:item.id,departments:item.departments,
    knownImpact:item.interpretation,
    unknowns:['No unapproved revenue is counted as cash.','No payroll cost is inferred from headcount.','No numeric downstream impact is shown without verified source records.'],
    beforeApproval:'Require an authorised owner to review the underlying records and provide any missing assumptions.'
  }));
  const layers={
    sharedBusinessContext:{status:'active',departments:visible,evidence:allowedEvidence.map(item=>item.id)},
    relationshipGraph:{status:'active',connections},
    dependencyDetection:{status:'active',signals:dependencies},
    coordinatedWorkflowProposals:{status:'approval_gated_execution_available',items:workflowCandidates,active:activeWorkflows,rule:'A proposal creates no tasks. Approval creates linked department work items atomically; each task requires an authorised owner to complete it with a completion note.'},
    impactSimulation:{status:'qualitative_only',previews:impactPreviews},
    eventMonitoring:{status:'read_only',health:eventHealth},
    closedLoopVerification:{status:'persisted_record_and_owner_attestation',activeWorkflows:activeWorkflows.map(item=>({id:item.id,status:item.status,verifiedSteps:n(item.verifiedSteps??item.verified_steps),totalSteps:n(item.totalSteps??item.total_steps)})),rule:'A department event acknowledgement is not a verified business outcome. A coordinated workflow is complete only when every linked department work item is persisted as completed and its authorised owner supplies a completion note; the system re-reads each source work item and stores a verification record.'},
    crossDepartmentAnomalyDetection:{status:'active_rules_based',findings:anomalies},
    permissionControlledBusinessMemory:{status:'active',evidence:allowedEvidence,departments:visible,rule:'Only authorised department facts and their evidence identifiers are included.'}
  };
  const opportunities=[];
  if(canSee(access,'sales')&&n(s.qualifiedUnconvertedLeads)>0)opportunities.push({id:'sales_qualified_lead_conversion',departments:['sales'],severity:'opportunity',count:n(s.qualifiedUnconvertedLeads),evidence:['sales_operations'],interpretation:'Qualified leads are awaiting conversion review. Confirm customer intent and create an opportunity only after Sales validation.'});
  if(canSee(access,'sales')&&n(s.liveQuotes)>0&&n(s.quotesPendingApproval)===0)opportunities.push({id:'sales_live_quote_followthrough',departments:['sales'],severity:'opportunity',count:n(s.liveQuotes),evidence:['sales_operations'],interpretation:'Live quotes have no pending approval backlog. Review customer follow-through; quote values are not booked revenue.'});
  if(canSee(access,'workforce')&&n(w.openRequisitionHeadcount)>0&&n(w.activeCandidates)>0)opportunities.push({id:'workforce_candidate_pipeline',departments:['workforce'],severity:'opportunity',count:n(w.activeCandidates),evidence:['workforce_operations'],interpretation:'Active candidates can be matched against open requisitions. Candidate counts are not approved hires or available capacity.'});
  return {version:3,asOf,departments:visible,layers,dependencySignals:dependencies,opportunitySignals:opportunities,workflowCandidates,activeWorkflows,eventHealth,anomalies};
}


/**
 * Scheduled deterministic cross-department monitor for the live Finance/Sales/HR
 * launch scope. Persists only evidence-backed findings; it never executes work.
 */
export async function runThreeDepartmentAnomalyScan(db,{asOf=new Date()}={}){
  const companies=(await db.query('SELECT id FROM companies')).rows;
  const created=[];
  const today=asOf.toISOString().slice(0,10);
  for(const company of companies){
    const metrics=(await db.query(`SELECT
      (SELECT COUNT(*)::int FROM sales_activities WHERE company_id=$1 AND status='open' AND due_at<=$2::timestamptz) AS overdue_sales_activities,
      (SELECT COUNT(*)::int FROM sales_quotes WHERE company_id=$1 AND status='pending_approval') AS pending_quotes,
      (SELECT COUNT(*)::int FROM hr_onboarding_tasks WHERE company_id=$1 AND status='blocked') AS blocked_onboarding_tasks,
      (SELECT COUNT(*)::int FROM hr_onboarding_tasks WHERE company_id=$1 AND status IN ('open','in_progress','blocked') AND due_date<$3::date) AS overdue_onboarding_tasks`,[company.id,asOf.toISOString(),today])).rows[0]||{};
    const overdueSales=n(metrics.overdue_sales_activities),blocked=n(metrics.blocked_onboarding_tasks),overdueOnboarding=n(metrics.overdue_onboarding_tasks);
    const key=company.id+':cross-dept:sales-workforce-capacity:'+today;
    const active=overdueSales>0&&(blocked+overdueOnboarding)>0;
    if(active){
      const detail='Sales has '+overdueSales+' overdue open follow-ups, while Workforce has '+blocked+' blocked and '+overdueOnboarding+' overdue onboarding tasks. Review the two work queues together. This is a coordination warning, not proof of causation or a quantified revenue impact.';
      await db.query(`INSERT INTO autonomy_insights(id,company_id,dedupe_key,severity,category,title,detail,status,first_seen,last_seen)
        VALUES($1,$2,$3,'warning','Cross-department coordination','Sales and Workforce delivery pressure needs review',$4,'open',$5,$5)
        ON CONFLICT(dedupe_key) DO UPDATE SET detail=excluded.detail,status='open',last_seen=excluded.last_seen,resolved_at=NULL`,
        [crypto.randomUUID(),company.id,key,detail,asOf.toISOString()]);
      created.push({companyId:company.id,key,overdueSalesActivities:overdueSales,blockedOnboardingTasks:blocked,overdueOnboardingTasks:overdueOnboarding});
    }else{
      await db.query(`UPDATE autonomy_insights SET status='resolved',resolved_at=$1
        WHERE company_id=$2 AND dedupe_key=$3 AND status='open'`,[asOf.toISOString(),company.id,key]);
    }
  }
  return created;
}
