import { buildLedgerFinancialReport } from './finance-reporting-engine.js';

function validDate(value,label='Date'){
  const date=String(value||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw new Error(label+' must be a valid YYYY-MM-DD date.');
  const parsed=new Date(date+'T00:00:00Z');
  if(Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)throw new Error(label+' must be a valid YYYY-MM-DD date.');
  return date;
}
function shiftDate(value,days){
  const date=new Date(value+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+days);return date.toISOString().slice(0,10);
}
function intervalDays(value){
  const n=Number(value);return [7,14,30,90,365].includes(n)?n:30;
}
export function calculateOpenItemBalanceMinor({grossMinor=0,settledMinor=0,advanceMinor=0}={}){
  const gross=Math.max(0,Math.trunc(Number(grossMinor)||0));
  const settled=Math.max(0,Math.trunc(Number(settledMinor)||0));
  const advance=Math.max(0,Math.trunc(Number(advanceMinor)||0));
  return Math.max(0,gross-settled-advance);
}
export function calculateLedgerCashForecast({asOf,days=60,openingCashMinor=0,cashBufferMinor=0,collectionSpeedDays=0,receivables=[],payables=[],taxes=[],payrollDues=[],recurringFlows=[],hasCashLedgerActivity=true}){
  const start=validDate(asOf,'Forecast date'),horizon=Math.max(7,Math.min(180,Math.trunc(Number(days)||60)));
  const end=shiftDate(start,horizon),events=new Map(),eventRows=[];
  const add=(date,direction,amountMinor,kind,label,source)=>{
    const day=validDate(date,'Forecast event date');if(day<start||day>end)return;
    const amount=Math.max(0,Math.trunc(Number(amountMinor)||0));if(!amount)return;
    const row=events.get(day)||{date:day,inflowsMinor:0,outflowsMinor:0,events:[]};
    if(direction==='inflow')row.inflowsMinor+=amount;else row.outflowsMinor+=amount;
    row.events.push({kind,label:String(label||kind).slice(0,160),amountMinor:amount,source});
    events.set(day,row);eventRows.push({date:day,direction,kind,label:String(label||kind).slice(0,160),amountMinor:amount,source});
  };
  for(const item of receivables){
    const expected=validDate(item.expectedDate||item.dueDate||start,'Receivable expected date');
    const shifted=shiftDate(expected,-Math.max(0,Math.min(60,Math.trunc(Number(collectionSpeedDays)||0))));
    add(shifted<start?start:shifted,'inflow',item.balanceMinor,'customer_receipt',item.party||'Customer receivable',item.reference||null);
  }
  for(const item of payables)add((item.expectedDate||item.dueDate||start)<start?start:(item.expectedDate||item.dueDate||start),'outflow',item.balanceMinor,'supplier_payment',item.party||'Supplier payable',item.reference||null);
  for(const item of taxes)add((item.expectedDate||item.dueDate||start)<start?start:(item.expectedDate||item.dueDate||start),'outflow',item.balanceMinor,'tax_payment',item.party||'Tax liability',item.reference||null);
  for(const item of payrollDues)add((item.expectedDate||item.dueDate||start)<start?start:(item.expectedDate||item.dueDate||start),'outflow',item.balanceMinor,item.eventType||'payroll_statutory_payment',item.party||'Payroll statutory dues',item.reference||null);
  let recurringCount=0;
  for(const flow of recurringFlows.slice(0,100)){
    const amount=Math.max(0,Math.trunc(Number(flow.amountMinor)||0));if(!amount)continue;
    const interval=intervalDays(flow.intervalDays);let date=validDate(flow.startDate||start,'Recurring flow start date');
    while(date<start)date=shiftDate(date,interval);
    for(let count=0;count<Math.ceil(horizon/interval)+2&&date<=end;count++,date=shiftDate(date,interval)){
      add(date,flow.direction==='inflow'?'inflow':'outflow',amount,'recurring_assumption',flow.label||'Recurring cash flow',flow.id||null);
    }
    recurringCount++;
  }
  const opening=Math.trunc(Number(openingCashMinor)||0),buffer=Math.max(0,Math.trunc(Number(cashBufferMinor)||0));
  let cash=opening,lowest=opening,lowestDate=start,totalIn=0,totalOut=0;
  const points=[];
  for(let offset=0;offset<=horizon;offset++){
    const date=shiftDate(start,offset),day=events.get(date)||{inflowsMinor:0,outflowsMinor:0,events:[]};
    cash+=day.inflowsMinor-day.outflowsMinor;totalIn+=day.inflowsMinor;totalOut+=day.outflowsMinor;
    if(cash<lowest){lowest=cash;lowestDate=date}
    points.push({date,cashMinor:cash,inflowsMinor:day.inflowsMinor,outflowsMinor:day.outflowsMinor});
  }
  const openItemCount=receivables.length+payables.length+taxes.length+payrollDues.length;
  const bufferStatus=!hasCashLedgerActivity?'insufficient_data':lowest<buffer?'needs_attention':'healthy';
  return {asOf:start,days:horizon,currency:null,openingCashMinor:opening,projectedClosingCashMinor:cash,
    lowestCashMinor:lowest,lowestDate, cashBufferMinor:buffer,bufferStatus,
    expectedInflowsMinor:totalIn,expectedOutflowsMinor:totalOut,netExpectedMovementMinor:totalIn-totalOut,
    openItemCount,recurringFlowCount:recurringCount,hasCashLedgerActivity:Boolean(hasCashLedgerActivity),
    basis:'Posted ledger receivables, payables, tax liabilities and payroll statutory dues plus explicitly saved recurring assumptions. This is a forecast, not a bank balance or guarantee.',
    limitations:['No live bank feed is assumed.','Payroll and operational costs are included only when recorded as ledger items or recurring assumptions.','Expected invoice settlement dates are estimates, not confirmed receipts.'],
    events:eventRows.sort((a,b)=>a.date.localeCompare(b.date)),points};
}
export function summarizeSalesPipeline(row={},currency='INR'){
  const count=Math.max(0,Math.trunc(Number(row.open_opportunity_count)||0));
  const gross=Math.max(0,Math.trunc(Number(row.gross_minor)||0));
  const weighted=Math.max(0,Math.trunc(Number(row.weighted_minor)||0));
  const horizon=Math.max(0,Math.trunc(Number(row.within_horizon_weighted_minor)||0));
  return {opportunityCount:count,grossAmountMinor:gross,weightedAmountMinor:weighted,
    weightedCloseWithinHorizonMinor:horizon,missingCloseDateCount:Math.max(0,Math.trunc(Number(row.missing_close_date_count)||0)),
    excludedOtherCurrencyCount:Math.max(0,Math.trunc(Number(row.other_currency_count)||0)),currency:String(currency||'INR').toUpperCase(),
    includedInCashForecast:false,basis:'Open Sales opportunities weighted by their recorded probability. Excluded from cash balances until converted to posted invoices and settlement assumptions.'};
}
export async function buildLedgerCashForecast(db,companyId,{days=60,asOf=new Date().toISOString().slice(0,10)}={}){
  const date=validDate(asOf,'Forecast date');
  const horizon=Math.max(7,Math.min(180,Math.trunc(Number(days)||60))),horizonEnd=shiftDate(date,horizon);
  const report=await buildLedgerFinancialReport(db,companyId,{asOf:date});
  const [preferences,items,cashActivity,salesPipelineRows,payrollNetRows,payrollLiabilityRows]=await Promise.all([
    db.query('SELECT cash_buffer_minor,collection_speed_days,recurring_flows_json FROM company_finance_preferences WHERE company_id=$1',[companyId]),
    db.query(`SELECT r.source_type,r.party_key,r.external_reference,r.due_date,r.expected_date,e.entry_date,
      SUM(CASE WHEN r.source_type='customer_invoice' THEN l.debit_minor ELSE l.credit_minor END) AS gross_minor,
      COALESCE((SELECT SUM(CASE WHEN (n.direction='customer' AND n.note_type='credit') OR (n.direction='supplier' AND n.note_type='debit') THEN n.amount_minor ELSE -n.amount_minor END)
        FROM finance_credit_debit_notes n WHERE n.company_id=e.company_id AND n.original_journal_id=e.id AND n.status IN ('posted','refunded')),0) AS note_adjustment_minor,
      CASE WHEN r.source_type='payroll_run' THEN
        COALESCE((SELECT SUM(m.amount_minor) FROM ledger_movements m JOIN journal_entries me ON me.id=m.journal_entry_id AND me.company_id=m.company_id
          WHERE m.company_id=r.company_id AND m.source_type='payroll_statutory_payment' AND m.party_key=r.party_key AND m.external_reference=r.external_reference AND me.entry_date<=$2),0)
      ELSE COALESCE((SELECT SUM(CASE WHEN s.realized_fx_direction='legacy_unverified' THEN s.amount_minor ELSE COALESCE(s.carrying_amount_minor,s.amount_minor) END) FROM ledger_settlements s JOIN journal_entries se ON se.id=s.settlement_journal_entry_id AND se.company_id=s.company_id
        WHERE s.company_id=r.company_id AND s.source_journal_entry_id=e.id AND se.entry_date<=$2),0) END AS settled_minor,
      CASE WHEN r.source_type='customer_invoice' THEN
        COALESCE((SELECT SUM(a.amount_minor) FROM ledger_customer_advance_applications a JOIN journal_entries ae ON ae.id=a.application_journal_entry_id AND ae.company_id=a.company_id
          WHERE a.company_id=r.company_id AND a.invoice_journal_entry_id=e.id AND ae.entry_date<=$2),0)
      WHEN r.source_type='supplier_bill' THEN
        COALESCE((SELECT SUM(a.amount_minor) FROM ledger_supplier_advance_applications a JOIN journal_entries ae ON ae.id=a.application_journal_entry_id AND ae.company_id=a.company_id
          WHERE a.company_id=r.company_id AND a.bill_journal_entry_id=e.id AND ae.entry_date<=$2),0)
      ELSE 0 END AS advance_minor
      FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
      JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
        AND ((r.source_type='customer_invoice' AND l.account_code='1100')
          OR (r.source_type='supplier_bill' AND l.account_code='2000')
          OR (r.source_type='tax_liability' AND l.account_code='2100')
          OR (r.source_type='payroll_run' AND l.account_code IN ('2160','2170')))
      WHERE r.company_id=$1 AND r.source_type IN ('customer_invoice','supplier_bill','tax_liability','payroll_run') AND e.entry_date<=$2
      GROUP BY r.company_id,r.source_type,r.party_key,r.external_reference,r.due_date,r.expected_date,e.id,e.entry_date
      ORDER BY COALESCE(r.expected_date,r.due_date,e.entry_date),e.entry_date`,[companyId,date]),
    db.query(`SELECT COUNT(*)::int AS count FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id
      WHERE l.company_id=$1 AND l.account_code IN ('1000','1010','1020') AND e.entry_date<=$2`,[companyId,date]),
    db.query(`SELECT COUNT(*) FILTER(WHERE currency=$4)::int AS open_opportunity_count,
      COALESCE(SUM(amount_minor) FILTER(WHERE currency=$4),0) AS gross_minor,
      COALESCE(SUM(ROUND(amount_minor*probability/100.0)) FILTER(WHERE currency=$4),0) AS weighted_minor,
      COALESCE(SUM(CASE WHEN currency=$4 AND expected_close_date BETWEEN $2 AND $3 THEN ROUND(amount_minor*probability/100.0) ELSE 0 END),0) AS within_horizon_weighted_minor,
      COUNT(*) FILTER(WHERE currency=$4 AND expected_close_date IS NULL)::int AS missing_close_date_count,
      COUNT(*) FILTER(WHERE currency<>$4)::int AS other_currency_count
      FROM sales_opportunities WHERE company_id=$1 AND stage NOT IN ('won','lost')`,[companyId,date,horizonEnd,report.currency]),
    db.query(`SELECT r.id,r.period_start,r.period_end,r.payment_date,r.net_pay_minor,
      COALESCE((SELECT SUM(p.amount_minor) FROM payroll_net_payments p WHERE p.company_id=r.company_id AND p.payroll_run_id=r.id),0) AS paid_minor
      FROM payroll_runs r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
      WHERE r.company_id=$1 AND r.status IN ('posted','paid') AND e.entry_date<=$2
      ORDER BY COALESCE(r.payment_date,r.period_end),r.period_start`,[companyId,date]),
    db.query(`SELECT l.authority_code,l.liability_type,l.due_date,l.assessed_minor-l.paid_minor AS outstanding_minor,r.period_start,r.period_end
      FROM payroll_statutory_liabilities l JOIN payroll_runs r ON r.id=l.payroll_run_id AND r.company_id=l.company_id
      WHERE l.company_id=$1 AND r.status IN ('posted','paid') AND l.status IN ('open','part_paid','disputed') AND l.assessed_minor>l.paid_minor
      ORDER BY l.due_date,l.authority_code`,[companyId])
  ]);
  const preferencesRow=preferences.rows[0]||{},flows=Array.isArray(preferencesRow.recurring_flows_json)?preferencesRow.recurring_flows_json:[];
  const receivables=[],payables=[],taxes=[],payrollDues=[];
  for(const row of items.rows){
    const balance=calculateOpenItemBalanceMinor({grossMinor:Number(row.gross_minor)-Number(row.note_adjustment_minor||0),settledMinor:row.settled_minor,advanceMinor:row.advance_minor});if(balance<=0)continue;
    const expectedDate=row.expected_date?String(row.expected_date).slice(0,10):row.due_date?String(row.due_date).slice(0,10):String(row.entry_date).slice(0,10);
    const item={party:row.party_key,reference:row.external_reference,balanceMinor:balance,expectedDate,dueDate:row.due_date?String(row.due_date).slice(0,10):null};
    if(row.source_type==='customer_invoice')receivables.push(item);
    else if(row.source_type==='supplier_bill')payables.push(item);
    else if(row.source_type==='payroll_run')continue;
    else taxes.push(item);
  }
  for(const row of payrollLiabilityRows.rows){const balance=Math.max(0,Number(row.outstanding_minor||0));if(balance<=0)continue;const dueDate=String(row.due_date).slice(0,10);payrollDues.push({party:String(row.authority_code)+' '+String(row.liability_type),reference:String(row.period_start).slice(0,10)+'/'+String(row.period_end).slice(0,10),balanceMinor:balance,expectedDate:dueDate,dueDate});}
  for(const row of payrollNetRows.rows){const balance=Math.max(0,Number(row.net_pay_minor)-Number(row.paid_minor||0));if(balance<=0)continue;const expectedDate=row.payment_date?String(row.payment_date).slice(0,10):String(row.period_end).slice(0,10);payrollDues.push({party:'Net salaries payable',eventType:'payroll_net_payment',reference:String(row.period_start).slice(0,10)+'/'+String(row.period_end).slice(0,10),balanceMinor:balance,expectedDate,dueDate:expectedDate});}
  const result=calculateLedgerCashForecast({asOf:date,days,openingCashMinor:report.cashPosition.cashMinor,
    cashBufferMinor:preferencesRow.cash_buffer_minor,collectionSpeedDays:preferencesRow.collection_speed_days,
    receivables,payables,taxes,payrollDues,recurringFlows:flows,hasCashLedgerActivity:Number(cashActivity.rows[0]?.count||0)>0});
  const salesPipeline=summarizeSalesPipeline(salesPipelineRows.rows[0]||{},report.currency);
  return {...result,currency:report.currency,companyId,receivablesCount:receivables.length,payablesCount:payables.length,taxLiabilityCount:taxes.length,payrollDuesCount:payrollDues.length,salesPipeline,
    source:'server-posted-ledger'};
}
