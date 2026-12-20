import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateLedgerCashForecast,summarizeSalesPipeline,calculateOpenItemBalanceMinor} from '../finance-cash-forecast.js';

test('cash forecast rolls posted cash forward using receivables and payables',()=>{
 const result=calculateLedgerCashForecast({asOf:'2026-12-16',days:30,openingCashMinor:100000,cashBufferMinor:50000,
  receivables:[{party:'Client A',balanceMinor:30000,expectedDate:'2026-12-20'}],
  payables:[{party:'Supplier B',balanceMinor:20000,expectedDate:'2026-12-22'}],hasCashLedgerActivity:true});
 assert.equal(result.projectedClosingCashMinor,110000);
 assert.equal(result.expectedInflowsMinor,30000);
 assert.equal(result.expectedOutflowsMinor,20000);
 assert.equal(result.bufferStatus,'healthy');
});
test('overdue invoices are scheduled from the forecast date and collection acceleration is bounded',()=>{
 const result=calculateLedgerCashForecast({asOf:'2026-12-16',days:7,openingCashMinor:1000,collectionSpeedDays:20,
  receivables:[{balanceMinor:500,expectedDate:'2026-11-01'}],hasCashLedgerActivity:true});
 assert.equal(result.events[0].date,'2026-12-16');
 assert.equal(result.projectedClosingCashMinor,1500);
});
test('recurring assumptions create forecast-only inflows and outflows',()=>{
 const result=calculateLedgerCashForecast({asOf:'2026-12-16',days:30,openingCashMinor:10000,
  recurringFlows:[{id:'salary',label:'Payroll provision',direction:'outflow',amountMinor:1000,startDate:'2026-12-01',intervalDays:14},
   {id:'rent',label:'Rent',direction:'outflow',amountMinor:500,startDate:'2026-12-20',intervalDays:30}],hasCashLedgerActivity:true});
 assert.equal(result.expectedOutflowsMinor,2500);
 assert.equal(result.projectedClosingCashMinor,7500);
 assert.equal(result.recurringFlowCount,2);
});
test('forecast refuses to label cash healthy when no cash ledger activity exists',()=>{
 const result=calculateLedgerCashForecast({asOf:'2026-12-16',days:14,openingCashMinor:0,cashBufferMinor:0,hasCashLedgerActivity:false});
 assert.equal(result.bufferStatus,'insufficient_data');
});
test('cash below the configured buffer raises attention',()=>{
 const result=calculateLedgerCashForecast({asOf:'2026-12-16',days:7,openingCashMinor:100,cashBufferMinor:500,
  payables:[{balanceMinor:200,expectedDate:'2026-12-17'}],hasCashLedgerActivity:true});
 assert.equal(result.bufferStatus,'needs_attention');
 assert.equal(result.lowestCashMinor,-100);
});

test('payroll statutory dues are included as future operating cash outflows',()=>{
 const result=calculateLedgerCashForecast({asOf:'2026-12-16',days:30,openingCashMinor:100000,
  payrollDues:[{party:'Payroll',reference:'PAY-2026-12',balanceMinor:22000,expectedDate:'2027-01-15'}],hasCashLedgerActivity:true});
 assert.equal(result.expectedOutflowsMinor,22000);
 assert.equal(result.projectedClosingCashMinor,78000);
 assert.equal(result.events[0].kind,'payroll_statutory_payment');
});

test('Sales pipeline is probability-weighted but never counted as posted cash',()=>{
 const pipeline=summarizeSalesPipeline({open_opportunity_count:'3',gross_minor:'1000000',weighted_minor:'425000',within_horizon_weighted_minor:'300000',missing_close_date_count:'1',other_currency_count:'1'},'INR');
 assert.equal(pipeline.opportunityCount,3);
 assert.equal(pipeline.grossAmountMinor,1000000);
 assert.equal(pipeline.weightedAmountMinor,425000);
 assert.equal(pipeline.weightedCloseWithinHorizonMinor,300000);
 assert.equal(pipeline.missingCloseDateCount,1);
 assert.equal(pipeline.excludedOtherCurrencyCount,1);
 assert.equal(pipeline.includedInCashForecast,false);
});

test('refunds do not reduce the unpaid balance of an invoice or bill',()=>{
 const balance=calculateOpenItemBalanceMinor({grossMinor:100000,settledMinor:40000,advanceMinor:10000,refundedMinor:20000});
 assert.equal(balance,50000);
});
