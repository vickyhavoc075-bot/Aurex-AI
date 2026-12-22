import test from 'node:test';
import assert from 'node:assert/strict';
import {calculatePayroll,buildStraightLineDepreciation,buildLoanAmortization,calculateFxRevaluation,nextRecurringDate,validateCreditDebitNote,validatePeriodClose,hashIdempotencyPayload,calculateIndiaPayrollStatutory} from '../finance-lifecycle.js';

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
 assert.equal(calculateFxRevaluation({foreignBalanceMinor:1000,priorRate:0.006,closingRate:0.0065,foreignMinorUnit:0,baseMinorUnit:2}).closingBaseMinor,650);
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


test('India 2026-27 statutory payroll applies PF, ESI, Karnataka PT and declared TDS inputs',()=>{
 const x=calculateIndiaPayrollStatutory({pfWagesMinor:3000000,esiWagesMinor:2000000,grossMonthlyWagesMinor:3000000,month:1,pfCovered:true,esiCovered:true,incomeTaxTdsMinor:5000});
 assert.equal(x.employee.providentFundMinor,300000);
 assert.equal(x.employer.epsMinor,208300);
 assert.equal(x.employer.epfMinor,91700);
 assert.equal(x.employee.esiMinor,15000);
 assert.equal(x.employer.esiMinor,65000);
 assert.equal(x.employee.professionalTaxMinor,20000);
 assert.equal(x.employee.incomeTaxTdsMinor,5000);
 assert.equal(x.employee.totalDeductionsMinor,340000);
 assert.equal(x.employer.totalContributionsMinor,365000);
 assert.equal(x.ruleset,'IN_2026_27_SOCIAL_SECURITY_CODE_2025_11_21_EPFO_CEILING_2026_09_17');
});
test('India statutory payroll respects ESI coverage ceiling and Karnataka February PT',()=>{
 const regular=calculateIndiaPayrollStatutory({esiWagesMinor:2200000,grossMonthlyWagesMinor:2600000,month:2,esiCovered:true});
 assert.equal(regular.employee.esiMinor,0);
 assert.equal(regular.employee.professionalTaxMinor,30000);
 const disability=calculateIndiaPayrollStatutory({esiWagesMinor:2400000,grossMonthlyWagesMinor:2400000,month:2,esiCovered:true,employeeWithDisability:true});
 assert.ok(disability.employee.esiMinor>0);
 assert.equal(disability.employee.professionalTaxMinor,0);
});

test('India ESI contribution continues through an active contribution period and exempts low daily wages only from employee share',()=>{
 const continued=calculateIndiaPayrollStatutory({esiWagesMinor:2400000,grossMonthlyWagesMinor:2600000,month:12,esiCovered:true,esiCoverageContinues:true,dailyWageMinor:20000});
 assert.equal(continued.employee.esiMinor,18000);
 assert.equal(continued.employer.esiMinor,78000);
 const lowDaily=calculateIndiaPayrollStatutory({esiWagesMinor:2000000,grossMonthlyWagesMinor:2000000,month:12,esiCovered:true,dailyWageMinor:17000});
 assert.equal(lowDaily.employee.esiMinor,0);
 assert.equal(lowDaily.employee.esiEmployeeContributionExempt,true);
 assert.equal(lowDaily.employer.esiMinor,65000);
 const boundary=calculateIndiaPayrollStatutory({esiWagesMinor:2000000,grossMonthlyWagesMinor:2000000,month:12,esiCovered:true,dailyWageMinor:17600});
 assert.equal(boundary.employee.esiMinor,15000,'the statutory exemption is for wages below ₹176 per day');
});

test('India EPF ceiling is effective-dated across the 17 September 2026 change',()=>{
 const before=calculateIndiaPayrollStatutory({pfWagesMinor:2000000,grossMonthlyWagesMinor:3000000,month:8,pfCovered:true,payrollPeriodStart:'2026-08-01',payrollPeriodEnd:'2026-08-31'});
 assert.equal(before.employee.providentFundMinor,180000,'August remains capped at ₹15,000');
 const transition=calculateIndiaPayrollStatutory({pfWagesMinor:2000000,grossMonthlyWagesMinor:3000000,month:9,pfCovered:true,payrollPeriodStart:'2026-09-01',payrollPeriodEnd:'2026-09-30'});
 assert.equal(transition.employee.providentFundMinor,208000,'September prorates the ₹15,000 and ₹25,000 ceilings over the 16/14-day periods');
 const after=calculateIndiaPayrollStatutory({pfWagesMinor:2000000,grossMonthlyWagesMinor:3000000,month:10,pfCovered:true,payrollPeriodStart:'2026-10-01',payrollPeriodEnd:'2026-10-31'});
 assert.equal(after.employee.providentFundMinor,240000,'October uses the revised ₹25,000 ceiling');
});
