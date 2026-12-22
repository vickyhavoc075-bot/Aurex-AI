import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCompanyPolicies, calculateWorkforceCapacity, simulateDecisionScenarios, detectThreeDepartmentDependencies, assertDepartmentScope } from '../business-intelligence-service.js';

test('policy evaluation hard-blocks and requires approvals deterministically',()=>{
  const policies=[
    {id:'p1',status:'active',scope_departments:['sales'],enforcement:'hard_block',rule_json:{action:'sales.commit',max_amount_minor:1000}},
    {id:'p2',status:'active',scope_departments:['sales'],enforcement:'approval_required',rule_json:{action:'sales.commit',block_if_missing_evidence:true}}
  ];
  const result=evaluateCompanyPolicies(policies,{department:'sales',action:'sales.commit',payload:{amountMinor:1500},evidence:[]});
  assert.equal(result.allowed,false);
  assert.equal(result.blocked,true);
  assert.equal(result.approvalRequired,true);
  assert.equal(result.decisions.length,2);
});
test('policy evaluation ignores unrelated departments and actions',()=>{
  const result=evaluateCompanyPolicies([{id:'p',status:'active',scope_departments:['finance'],enforcement:'hard_block',rule_json:{action:'finance.post'}}],{department:'sales',action:'sales.create'});
  assert.equal(result.allowed,true);
});
test('workforce capacity counts unavailable employees once and detects shift overlap',()=>{
  const result=calculateWorkforceCapacity({
    employees:[{id:'a',status:'active'},{id:'b',status:'active'},{id:'c',status:'active'},{id:'d',status:'inactive'}],
    attendance:[{employee_id:'a',status:'absent'}],
    approvedLeaves:[{employee_id:'b',start_date:'2026-12-21',end_date:'2026-12-22'}],
    shifts:[{employee_id:'b',shift_start:'2026-12-21T10:00:00Z',shift_end:'2026-12-21T12:00:00Z',status:'confirmed'}],
    start:'2026-12-21T09:00:00Z',end:'2026-12-21T13:00:00Z'
  });
  assert.equal(result.activeHeadcount,3);
  assert.equal(result.unavailableHeadcount,2);
  assert.equal(result.availableHeadcount,1);
});
test('decision simulations preserve verified baseline and label assumptions',()=>{
  const [result]=simulateDecisionScenarios({baseline:{cashMinor:10000,receivablesMinor:3000},scenarios:[{id:'x',cashDeltaMinor:-1000,additionalReceiptsMinor:2000,additionalCostMinor:500}]});
  assert.equal(result.projectedCashMinor,10500);
  assert.equal(result.confidence,'assumption_driven');
  assert.ok(result.limitations.length>=2);
});
test('dependency detection only emits evidence-backed cross-department conditions',()=>{
  const signals=detectThreeDepartmentDependencies({finance:{cashForecastMinimumMinor:100,minimumCashBufferMinor:200,overdueReceivablesMinor:500},sales:{pendingDeliveryCommitments:1,requiredHeadcount:5},workforce:{availableHeadcount:2,openRequisitionHeadcount:2}});
  assert.deepEqual(signals.map(x=>x.id),['sales_workforce_capacity','finance_workforce_hiring','finance_sales_cash_collection']);
});


test('policy and simulation scopes accept all nine departments and reject unknown scopes',()=>{
  const departments=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];
  assert.deepEqual(assertDepartmentScope(departments),departments);
  assert.deepEqual(assertDepartmentScope(['finance','finance','risk']),['finance','risk']);
  assert.throws(()=>assertDepartmentScope(['finance','unknown']),/nine supported business department scopes/);
  assert.throws(()=>assertDepartmentScope([]),/nine supported business department scopes/);
});
