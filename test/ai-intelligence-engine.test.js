import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeActionPayload, actionDepartment, hasDepartmentAccess, detectRobustSeasonalAnomaly, remainingSupplierBillMinor, validateSupplierPaymentAmount, runPredictiveAnomalyScan, runReliableAiAnalysis, detectNineDepartmentDependencies } from '../ai-intelligence-engine.js';

test('AI actions validate Sales Finance HR and all nine department work-item actions',()=>{
  assert.deepEqual(normalizeActionPayload('sales.set_next_action',{opportunityId:'opp-1',nextAction:'Call customer'}),{opportunityId:'opp-1',nextAction:'Call customer'});
  assert.equal(actionDepartment('finance.set_budget_target',{}),'finance');
  assert.equal(actionDepartment('workforce.review_leave_request',{}),'workforce');
  assert.deepEqual(normalizeActionPayload('finance.set_budget_target',{metric:'expense_limit',label:'Operating costs',targetAmount:50000,periodStart:'2026-12-01',periodEnd:'2026-12-31'}),{metric:'expense_limit',label:'Operating costs',targetAmount:50000,periodStart:'2026-12-01',periodEnd:'2026-12-31'});
  assert.deepEqual(normalizeActionPayload('workforce.review_leave_request',{leaveRequestId:'leave-1',decision:'approved'}),{leaveRequestId:'leave-1',decision:'approved'});
  assert.deepEqual(normalizeActionPayload('finance.prepare_supplier_payment',{billJournalEntryId:'bill-1',amountMinor:12500,executionDate:'2026-12-31'}),{billJournalEntryId:'bill-1',amountMinor:12500,executionDate:'2026-12-31'});
  assert.equal(actionDepartment('finance.prepare_supplier_payment',{}),'finance');
  assert.throws(()=>normalizeActionPayload('finance.prepare_supplier_payment',{billJournalEntryId:'bill-1',amountMinor:0,executionDate:'2026-12-31'}),/positive amount/);

  for(const department of ['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']){
    const payload=normalizeActionPayload('department.create_work_item',{department,title:'Review exception',priority:'high'});
    assert.equal(payload.department,department);
    assert.equal(actionDepartment('department.create_work_item',payload),department);
  }
  assert.throws(()=>normalizeActionPayload('finance.make_payment',{amount:500}),/not supported/);
  assert.throws(()=>normalizeActionPayload('sales.set_next_action',{opportunityId:'',nextAction:'Call'}),/required/);
  assert.throws(()=>normalizeActionPayload('department.create_work_item',{department:'unknown',title:'Bad'}),/supported department/);
  const recordTypes={inventory:'stock_item',procurement:'purchase_request',customer_success:'service_case',operations:'incident',risk:'control',strategy:'initiative'};
  for(const [department,recordType] of Object.entries(recordTypes)){
    const record=normalizeActionPayload('department.create_record',{department,recordType,title:'Example record',status:'open',details:{source:'test'}});
    assert.equal(record.department,department);
    assert.equal(actionDepartment('department.create_record',record),department);
  }
  for(const department of Object.keys(recordTypes)){
    const update=normalizeActionPayload('department.update_record',{department,recordId:'record-1',status:'in_progress'});
    assert.equal(update.department,department);
    assert.equal(update.recordId,'record-1');
    assert.equal(actionDepartment('department.update_record',update),department);
    assert.throws(()=>normalizeActionPayload('department.update_record',{department,recordId:'record-1',status:'unknown'}),/valid status/);
  }
  assert.equal(hasDepartmentAccess('user',['finance'],'finance'),true);
  assert.equal(hasDepartmentAccess('user',['finance'],'workforce'),false);
  assert.equal(hasDepartmentAccess('admin',[],'risk'),true);

});
test('supplier payment instructions cannot exceed verified bill balance after settlements, advances and reservations',()=>{
  const available=remainingSupplierBillMinor({originalMinor:'100000',settledMinor:'20000',advanceMinor:'10000',reservedMinor:'15000'});
  assert.equal(available,55000);
  assert.equal(validateSupplierPaymentAmount(55000,available),true);
  assert.throws(()=>validateSupplierPaymentAmount(55001,available),/exceeds the supplier bill balance/);
  assert.throws(()=>validateSupplierPaymentAmount(0,available),/positive safe integer/);
  assert.throws(()=>remainingSupplierBillMinor({originalMinor:'9007199254740992'}),/safe currency precision/);
});

test('seasonal anomaly detector uses seasonal median and robust MAD baseline',()=>{
  const history=[{period:'2024-12-01',value:100000},{period:'2025-12-01',value:105000},{period:'2026-10-01',value:99000},{period:'2026-11-01',value:101000}];
  const result=detectRobustSeasonalAnomaly({currentValue:220000,elapsedDays:20,month:12,history,direction:'increase'});
  assert.equal(result.detected,true,'detection result: '+JSON.stringify(result));assert.equal(result.seasonal,true,'seasonal result: '+JSON.stringify(result));assert.equal(result.sampleSize,2,'sample size result: '+JSON.stringify(result));
});

test('predictive scan creates tenant-scoped robust seasonal expense anomaly',async()=>{
  const calls=[];
  const history=['2026-06-01','2026-07-01','2026-08-01','2026-09-01','2026-10-01','2026-11-01'].map(period=>({period,expenses:'100000',revenue:'120000'}));
  const db={async query(sql,values=[]){
    calls.push({sql,values});
    if(sql==='SELECT id,base_currency FROM companies')return {rows:[{id:'tenant-a',base_currency:'INR'}]};
    if(sql.includes('GROUP BY date_trunc'))return {rows:history};
    if(sql.includes('FROM journal_entries')&&sql.includes('BETWEEN'))return {rows:[{expenses:'180000',revenue:'120000'}]};
    if(sql.includes('INSERT INTO autonomy_insights'))return {rowCount:1,rows:[]};
    if(sql.includes('SELECT dedupe_key FROM autonomy_insights'))return {rows:[]};
    if(sql.includes('UPDATE autonomy_insights SET status'))return {rowCount:1,rows:[]};
    throw new Error('Unexpected query: '+sql);
  }};
  const findings=await runPredictiveAnomalyScan(db,{asOf:new Date('2026-12-20T12:00:00.000Z')});
  assert.ok(findings.some(item=>item.key==='tenant-a:predictive:expense-spike:2026-12-01'));
  const insert=calls.find(item=>item.sql.includes('INSERT INTO autonomy_insights'));
  assert.ok(insert);assert.equal(insert.values[1],'tenant-a');assert.match(insert.values[4],/robust rolling 12-month/);
});

test('AI provider failure returns an explicit deterministic fallback',async()=>{
  const context={company:{name:'Example Co',asOf:'2026-12-20'},sales:null,workforce:null,
    crossDepartment:{openMonitorFindings:[],departmentSignals:[{title:'Inventory and Procurement need a joint review',detail:'Stock and supplier records require review.',evidence:['department_records']}],workflowCandidates:[{title:'Inventory and Procurement replenishment review',departments:['inventory','procurement']}]}};
  const result=await runReliableAiAnalysis({responses:{create:async()=>{throw new Error('provider timeout');}}},context,'What is happening?');
  assert.equal(result.provider,'rules_fallback');
  assert.equal(result.failureReason,'provider_request_failed');
  assert.match(result.answer,/deterministic system summary/);
  assert.match(result.answer,/restricted/);
  assert.match(result.answer,/No action was taken/);
});

test('AI provider success returns only the provider answer',async()=>{
  const context={company:{name:'Example Co',asOf:'2026-12-20'},sales:null,workforce:null,crossDepartment:{openMonitorFindings:[]},evidence:[{id:'ledger'}]};
  let requestOptions;
  const result=await runReliableAiAnalysis({responses:{create:async(_payload,options)=>{requestOptions=options;return {output_text:'Evidence-backed answer [ledger].'};}}},context,'Question?');
  assert.deepEqual(requestOptions,{timeout:30000,maxRetries:2});
  assert.equal(result.provider,'openai');
  assert.equal(result.answer,'Evidence-backed answer [ledger].');
});

test('AI output with unsupported evidence identifiers is replaced by safe fallback',async()=>{
  const context={company:{name:'Example Co',asOf:'2026-12-20'},sales:null,workforce:null,
    crossDepartment:{openMonitorFindings:[]},evidence:[{id:'ledger'}]};
  const result=await runReliableAiAnalysis({responses:{create:async()=>({output_text:'The company has a problem [made_up_source].'})}},context,'Question?');
  assert.equal(result.provider,'rules_fallback');
  assert.equal(result.failureReason,'provider_request_failed');
  assert.match(result.answer,/deterministic system summary/);
});


test('deterministic fallback still reports three-department integration signals without AI credits',async()=>{
  const context={company:{name:'Example Co',asOf:'2026-12-21'},access:{finance:true,sales:true,workforce:true},finance:{},sales:{openOpportunities:2,staleOpportunities:0,operations:{qualifiedUnconvertedLeads:1,quotesPendingApproval:1,overdueActivities:2}},workforce:{activeEmployees:5,pendingLeaveRequests:0,operations:{openRequisitionHeadcount:1,overdueOnboardingTasks:1}},crossDepartment:{openMonitorFindings:[],departmentSignals:[{title:'Inventory and Procurement need a joint review',detail:'Stock and supplier records require review.',evidence:['department_records']}],workflowCandidates:[{title:'Inventory and Procurement replenishment review',departments:['inventory','procurement']}]},evidence:[{id:'sales_operations'},{id:'workforce_operations'}],threeDepartmentIntegration:{dependencySignals:[{signal:'sales_capacity_alignment',departments:['sales','workforce'],interpretation:'Review sales follow-ups with onboarding capacity.'}],anomalies:[{meaning:'Sales and HR queues are both delayed.',evidence:['sales_operations','workforce_operations']}],workflowCandidates:[{title:'Review Sales and HR capacity'}]}};
  const result=await runReliableAiAnalysis({responses:{create:async()=>{throw new Error('insufficient_quota');}}},context,'What needs attention?');
  assert.equal(result.provider,'rules_fallback');
  assert.match(result.answer,/Cross-department dependency signals/);
  assert.match(result.answer,/Sales and HR queues are both delayed/);
  assert.match(result.answer,/Review Sales and HR capacity/);
  assert.match(result.answer,/Inventory and Procurement need a joint review/);
  assert.match(result.answer,/Inventory and Procurement replenishment review across inventory \\+ procurement/);
  assert.match(result.answer,/No action was taken/);
});


test('nine-department dependency signals are evidence-backed, cross-linked and permission-filtered',()=>{
  const departments=['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy'];
  const records=[
    {department:'inventory',record_type:'stock_item',status:'at_risk',count:1,overdue:0},
    {department:'procurement',record_type:'supplier_order',status:'open',count:2,overdue:0},
    {department:'customer_success',record_type:'service_case',status:'open',count:1,overdue:1},
    {department:'operations',record_type:'incident',status:'blocked',count:1,overdue:0},
    {department:'operations',record_type:'incident',status:'open',count:2,overdue:0},
    {department:'risk',record_type:'exception',status:'open',count:1,overdue:0},
    {department:'strategy',record_type:'milestone',status:'in_progress',count:1,overdue:1}
  ];
  const signals=detectNineDepartmentDependencies({
    records,visibleDepartments:departments,
    salesOperations:{overdue_activities:2},
    workforceOperations:{open_requisition_headcount:3,attendance_exceptions_today:1},
    evidenceIds:['department_records','sales_operations','workforce_operations','ledger']
  });
  const ids=signals.map(item=>item.id);
  for(const id of ['inventory_stock_item_at_risk','customer_success_service_case_overdue','operations_incident_blocked','operations_incident_open','risk_exception_open','strategy_milestone_overdue','inventory_procurement_replenishment_review','customer_success_sales_followup_review','operations_workforce_capacity_review','risk_finance_control_review','strategy_execution_alignment_review'])assert.ok(ids.includes(id),'missing signal '+id);
  for(const signal of signals){
    assert.ok(signal.evidence.includes('department_records'));
    assert.equal(signal.relationship,'review_only');
    assert.ok(signal.departments.every(department=>departments.includes(department)));
  }
  const inventoryOnly=detectNineDepartmentDependencies({records,visibleDepartments:['inventory'],evidenceIds:['department_records']});
  assert.ok(inventoryOnly.every(signal=>signal.departments.length===1&&signal.departments[0]==='inventory'));
  assert.deepEqual(detectNineDepartmentDependencies({records,visibleDepartments:departments,evidenceIds:['ledger']}),[]);
});
