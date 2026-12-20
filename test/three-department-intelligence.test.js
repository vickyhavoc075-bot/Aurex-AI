import test from 'node:test';
import assert from 'node:assert/strict';
import {buildThreeDepartmentIntegration} from '../three-department-intelligence.js';

const facts={
  access:{finance:true,sales:true,workforce:true},
  finance:{cashForecast:{available:true}},
  sales:{operations:{qualifiedUnconvertedLeads:4,quotesPendingApproval:2,overdueActivities:3}},
  workforce:{activeEmployees:12,operations:{openRequisitionHeadcount:3,activeCandidates:5,overdueOnboardingTasks:2,blockedOnboardingTasks:1}},
  eventDeliveries:[{target_department:'sales',status:'pending',count:2},{target_department:'workforce',status:'acknowledged',count:1}],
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
  assert.equal(result.layers.closedLoopVerification.status,'acknowledgement_only');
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
