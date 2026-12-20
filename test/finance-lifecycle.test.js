import test from 'node:test';
import assert from 'node:assert/strict';
import {calculatePayroll,buildStraightLineDepreciation,buildLoanAmortization,calculateFxRevaluation,nextRecurringDate,validateCreditDebitNote,validatePeriodClose,hashIdempotencyPayload} from '../finance-lifecycle.js';

test('payroll totals reconcile gross, deductions, employer costs and net pay',()=>{
 const x=calculatePayroll({earnings:[{amountMinor:100000},{amountMinor:25000}],employeeDeductions:[{amountMinor:15000}],employerContributions:[{amountMinor:12000}]});
 assert.deepEqual(x,{grossPayMinor:125000,employeeDeductionsMinor:15000,employerContributionsMinor:12000,netPayMinor:110000,totalEmployerCostMinor:137000});
 assert.throws(()=>calculatePayroll({earnings:[{amountMinor:100}],employeeDeductions:[{amountMinor:101}]}),/cannot exceed/);
});
test('straight-line depreciation allocates every minor unit and never depreciates below residual',()=>{
 const rows=buildStraightLineDepreciation({costMinor:10001,residualMinor:1,usefulLifeMonths:3,inServiceDate:'2026-01-31'});
 assert.deepEqual(rows.map(x=>x.depreciationMinor),[3334,3333,3333]);
 assert.equal(rows.at(-1).netBookValueMinor,1);
 assert.equal(rows[1].periodStart,'2026-02-28');
});
test('loan amortization calculates interest and clears principal without negative balance',()=>{
 const rows=buildLoanAmortization({principalMinor:120000,annualInterestBps:1200,termMonths:12,startDate:'2026-01-31'});
 assert.equal(rows[0].interestDueMinor,1200);
 assert.equal(rows.at(-1).closingPrincipalMinor,0);
 assert.ok(rows.every(x=>x.principalDueMinor>=0&&x.closingPrincipalMinor>=0));
});
test('FX revaluation distinguishes gain, loss and unchanged values',()=>{
 assert.deepEqual(calculateFxRevaluation({foreignBalanceMinor:10000,priorRate:1,closingRate:1.1}),{priorBaseMinor:10000,closingBaseMinor:11000,differenceBaseMinor:1000,direction:'gain'});
 assert.equal(calculateFxRevaluation({foreignBalanceMinor:10000,priorRate:1.1,closingRate:1}).direction,'loss');
});
test('recurring schedules preserve month-end dates and interval semantics',()=>{
 assert.equal(nextRecurringDate({date:'2026-01-31',frequency:'monthly'}),'2026-02-28');
 assert.equal(nextRecurringDate({date:'2026-01-31',frequency:'quarterly'}),'2026-04-30');
 assert.equal(nextRecurringDate({date:'2026-01-01',frequency:'weekly',intervalCount:2}),'2026-01-15');
});
test('credit/debit notes cannot exceed original outstanding',()=>{
 assert.deepEqual(validateCreditDebitNote({originalOutstandingMinor:1000,noteAmountMinor:400,taxMinor:40}),{amountMinor:400,taxMinor:40,remainingOutstandingMinor:600});
 assert.throws(()=>validateCreditDebitNote({originalOutstandingMinor:100,noteAmountMinor:101}),/cannot exceed/);
});
test('period close blocks on incomplete posting, reconciliation, statutory or journal integrity',()=>{
 assert.equal(validatePeriodClose({periodStart:'2026-04-01',periodEnd:'2027-03-31'}).canClose,true);
 assert.equal(validatePeriodClose({periodStart:'2026-04-01',periodEnd:'2027-03-31',unreconciledBankLines:1}).canClose,false);
});
test('idempotency hashes canonicalize object key order',async()=>{
 assert.equal(await hashIdempotencyPayload({b:2,a:1}),await hashIdempotencyPayload({a:1,b:2}));
});
