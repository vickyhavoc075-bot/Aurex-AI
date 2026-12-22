import test from 'node:test';
import assert from 'node:assert/strict';
import {buildThreeDepartmentIntegration,runThreeDepartmentAnomalyScan} from '../three-department-intelligence.js';

const facts={
  access:{finance:true,sales:true,workforce:true},
  finance:{cashForecast:{available:true}},
  sales:{operations:{qualifiedUnconvertedLeads:4,quotesPendingApproval:2,overdueActivities:3}},
  workforce:{activeEmployees:12,operations:{openRequisitionHeadcount:3,activeCandidates:5,overdueOnboardingTasks:2,blockedOnboardingTasks:1}},
  eventDeliveries:[{target_department:'sales',status:'pending',count:2,oldest_created_at:'2026-12-19T00:00:00.000Z'},{target_department:'workforce',status:'acknowledged',count:1}],
  evidence:[{id:'ledger'},{id:'cash_forecast'},{id:'sales'},{id:'sales_operations'},{id:'workforce'},{id:'workforce_operations'},{id:'events'},{id:'department_records'}],
  asOf:'2026-12-21'
};

test('the nine integration layers are present for Finance Sales and HR',()=>{
  const result=buildThreeDepartmentIntegration(facts);
  assert.deepEqual(result.departments,['finance','sales','workforce']);
  assert.equal(Object.keys(result.layers).length,9);
  assert.equal(result.layers.relationshipGraph.connections.length,3);
  assert.equal(result.layers.dependencyDetection.signals.length,5);
  assert.equal(result.layers.coordinatedWorkflowProposals.items.length,5);
  assert.equal(result.layers.impactSimulation.status,'qualitative_only');
  assert.equal(result.layers.eventMonitoring.health.pendingDeliveries,2);
  assert.equal(result.layers.eventMonitoring.health.oldestPendingAgeHours,48);
  assert.equal(result.layers.eventMonitoring.health.stalePendingDeliveries,true);
  assert.equal(result.layers.closedLoopVerification.status,'persisted_record_and_owner_attestation');
  assert.ok(result.layers.crossDepartmentAnomalyDetection.findings.length>=3);
  assert.ok(result.layers.permissionControlledBusinessMemory.evidence.every(item=>item.id!=='department_records'));
});

test('department permissions remove every connection, signal, workflow and evidence requiring restricted data',()=>{
  const result=buildThreeDepartmentIntegration({...facts,access:{finance:true,sales:false,workforce:true}});
  assert.deepEqual(result.departments,['finance','workforce']);
  assert.deepEqual(result.layers.relationshipGraph.connections.map(item=>item.departments),[['finance','workforce']]);
  assert.ok(result.dependencySignals.every(item=>!item.departments.includes('sales')));
  assert.ok(result.workflowCandidates.every(item=>!item.departments.includes('sales')));
  assert.ok(result.layers.permissionControlledBusinessMemory.evidence.every(item=>!['sales','sales_operations'].includes(item.id)));
  assert.equal(result.layers.crossDepartmentAnomalyDetection.findings.some(item=>item.department==='sales'),false);
});

test('missing departments do not get inferred and no action is executed automatically',()=>{
  const result=buildThreeDepartmentIntegration({access:{finance:true},finance:{},sales:{operations:{qualifiedUnconvertedLeads:9}},workforce:null});
  assert.deepEqual(result.departments,['finance']);
  assert.equal(result.dependencySignals.length,0);
  assert.equal(result.workflowCandidates.length,0);
  assert.ok(result.workflowCandidates.every(item=>item.status==='suggested_not_created'));
  assert.match(result.layers.closedLoopVerification.rule,/not a verified business outcome/);
});


test('scheduled cross-department anomaly scan persists and resolves a tenant-scoped Sales HR coordination alert',async()=>{
  const calls=[];
  const db={async query(sql,values=[]){
    calls.push({sql,values});
    if(sql==='SELECT id FROM companies')return {rows:[{id:'tenant-a'}]};
    if(sql.includes('SELECT COUNT(*)::int FROM sales_activities'))return {rows:[{overdue_sales_activities:3,blocked_onboarding_tasks:1,overdue_onboarding_tasks:2,pending_quotes:0}]};
    return {rows:[],rowCount:1};
  }};
  const asOf=new Date('2026-12-21T12:00:00.000Z');
  const findings=await runThreeDepartmentAnomalyScan(db,{asOf});
  assert.equal(findings.length,1);
  assert.equal(findings[0].companyId,'tenant-a');
  assert.equal(findings[0].overdueSalesActivities,3);
  const insert=calls.find(item=>item.sql.includes('INSERT INTO autonomy_insights'));
  assert.ok(insert);
  assert.equal(insert.values[1],'tenant-a');
  assert.match(insert.values[3],/3 overdue open follow-ups/);
  assert.match(insert.values[3],/not proof of causation/);
  const clearDb={async query(sql,values=[]){if(sql==='SELECT id FROM companies')return {rows:[{id:'tenant-a'}]};if(sql.includes('SELECT COUNT(*)::int FROM sales_activities'))return {rows:[{overdue_sales_activities:0,blocked_onboarding_tasks:0,overdue_onboarding_tasks:0}]};calls.push({sql,values});return {rows:[],rowCount:1};}};
  const resolved=await runThreeDepartmentAnomalyScan(clearDb,{asOf});
  assert.equal(resolved.length,0);
  assert.ok(calls.some(item=>item.sql.includes("SET status='resolved'")&&item.values.includes('tenant-a')));
});


test('live coordinated workflows are visible only as authorised progress and verification evidence',()=>{
  const activeWorkflows=[{id:'wf-1',title:'Sales and Workforce delivery alignment',status:'in_progress',verifiedSteps:1,totalSteps:3}];
  const result=buildThreeDepartmentIntegration({...facts,activeWorkflows});
  assert.equal(result.version,3);
  assert.equal(result.layers.coordinatedWorkflowProposals.status,'approval_gated_execution_available');
  assert.equal(result.layers.coordinatedWorkflowProposals.active[0].id,'wf-1');
  assert.equal(result.layers.closedLoopVerification.activeWorkflows[0].verifiedSteps,1);
  assert.match(result.layers.closedLoopVerification.rule,/completion note/);
});


test('specialist integration emits evidence-backed opportunity signals without inventing impact',()=>{
  const result=buildThreeDepartmentIntegration({
    access:{finance:true,sales:true,workforce:true},
    finance:{cashPosition:{cashMinor:50000}},
    sales:{operations:{qualifiedUnconvertedLeads:4,liveQuotes:2,quotesPendingApproval:0}},
    workforce:{activeEmployees:8,operations:{openRequisitionHeadcount:3,activeCandidates:5}},
    evidence:[{id:'sales_operations'},{id:'workforce_operations'},{id:'ledger'}]
  });
  assert.deepEqual(result.opportunitySignals.map(item=>item.id),['sales_qualified_lead_conversion','sales_live_quote_followthrough','workforce_candidate_pipeline']);
  assert.ok(result.opportunitySignals.every(item=>item.evidence.length>0&&item.interpretation));
});
