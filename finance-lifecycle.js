import { createHash as nodeCreateHash } from 'node:crypto';
const integer=(value,label,{min=0,max=Number.MAX_SAFE_INTEGER}={})=>{
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error(label+' must be a safe integer in the permitted range.');
  return n;
};
const date=(value,label='Date')=>{
  const s=String(value||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||Number.isNaN(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)throw new Error(label+' must be a real YYYY-MM-DD date.');
  return s;
};
const round=(n)=>{if(!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)throw new Error('Calculated amount exceeds safe integer precision.');return Math.round(n);};
const monthEnd=(year,month)=>new Date(Date.UTC(year,month+1,0)).getUTCDate();
const addMonths=(iso,count)=>{
  const [y,m,d]=date(iso).split('-').map(Number), target=new Date(Date.UTC(y,m-1+count,1));
  const yy=target.getUTCFullYear(),mm=target.getUTCMonth();
  return [yy,String(mm+1).padStart(2,'0'),String(Math.min(d,monthEnd(yy,mm))).padStart(2,'0')].join('-');
};

export function calculatePayroll({earnings=[],employeeDeductions=[],employerContributions=[]}){
  const sum=(items,label)=>items.reduce((a,x)=>a+integer(x.amountMinor,label),0);
  const gross=sum(earnings,'Earning'),employee=sum(employeeDeductions,'Employee deduction'),employer=sum(employerContributions,'Employer contribution');
  if(employee>gross)throw new Error('Employee deductions cannot exceed gross pay.');
  return {grossPayMinor:gross,employeeDeductionsMinor:employee,employerContributionsMinor:employer,netPayMinor:gross-employee,totalEmployerCostMinor:gross+employer};
}

export function buildStraightLineDepreciation({costMinor,residualMinor=0,usefulLifeMonths,inServiceDate,periods}){
  const cost=integer(costMinor,'Asset cost',{min:1}),residual=integer(residualMinor,'Residual value');
  const life=integer(usefulLifeMonths,'Useful life',{min:1,max:1200});
  if(residual>=cost)throw new Error('Residual value must be lower than asset cost.');
  const start=date(inServiceDate,'In-service date'), depreciable=cost-residual, base=Math.floor(depreciable/life), remainder=depreciable-base*life;
  const count=periods==null?life:integer(periods,'Period count',{min:1,max:life});
  let accumulated=0;
  return Array.from({length:count},(_,i)=>{
    const amount=base+(i<remainder?1:0); accumulated+=amount;
    return {periodNumber:i+1,periodStart:addMonths(start,i),depreciationMinor:amount,accumulatedMinor:accumulated,netBookValueMinor:cost-accumulated};
  });
}

export function buildLoanAmortization({principalMinor,annualInterestBps,termMonths,startDate,paymentDay=1}){
  const principal=integer(principalMinor,'Loan principal',{min:1}),bps=integer(annualInterestBps,'Annual interest rate',{max:100000}),term=integer(termMonths,'Loan term',{min:1,max:1200});
  date(startDate,'Loan start date');integer(paymentDay,'Payment day',{min:1,max:28});
  const monthlyRate=bps/10000/12;
  const payment=monthlyRate===0?Math.ceil(principal/term):Math.ceil(principal*monthlyRate/(1-Math.pow(1+monthlyRate,-term)));
  let balance=principal;
  return Array.from({length:term},(_,i)=>{
    const interest=round(balance*monthlyRate), principalDue=Math.min(balance,Math.max(0,payment-interest)), total=principalDue+interest;
    balance-=principalDue;
    return {installmentNumber:i+1,dueDate:addMonths(startDate,i+1),openingPrincipalMinor:balance+principalDue,principalDueMinor:principalDue,interestDueMinor:interest,totalDueMinor:total,closingPrincipalMinor:balance};
  }).filter(x=>x.totalDueMinor>0);
}

export function calculateFxRevaluation({foreignBalanceMinor,priorRate,closingRate,foreignMinorUnit=2,baseMinorUnit=2}){
  const balance=integer(foreignBalanceMinor,'Foreign currency balance',{min:0});
  const prior=Number(priorRate),closing=Number(closingRate),foreignScale=10**integer(foreignMinorUnit,'Foreign currency minor-unit exponent',{max:3}),baseScale=10**integer(baseMinorUnit,'Base currency minor-unit exponent',{max:3});
  if(!Number.isFinite(prior)||prior<=0||!Number.isFinite(closing)||closing<=0)throw new Error('FX rates must be positive finite numbers.');
  const priorBase=round(balance/foreignScale*prior*baseScale),closingBase=round(balance/foreignScale*closing*baseScale);
  return {priorBaseMinor:priorBase,closingBaseMinor:closingBase,differenceBaseMinor:closingBase-priorBase,direction:closingBase>priorBase?'gain':closingBase<priorBase?'loss':'no_change'};
}

export function nextRecurringDate({date:current,frequency,intervalCount=1}){
  date(current,'Recurring date');const n=integer(intervalCount,'Recurring interval',{min:1,max:120});
  if(frequency==='weekly'){const d=new Date(current+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+7*n);return d.toISOString().slice(0,10);}
  if(frequency==='monthly')return addMonths(current,n);
  if(frequency==='quarterly')return addMonths(current,3*n);
  if(frequency==='yearly')return addMonths(current,12*n);
  throw new Error('Recurring frequency must be weekly, monthly, quarterly or yearly.');
}

export function validateCreditDebitNote({originalOutstandingMinor,noteAmountMinor,taxMinor=0}){
  const outstanding=integer(originalOutstandingMinor,'Original outstanding'),amount=integer(noteAmountMinor,'Note amount',{min:1}),tax=integer(taxMinor,'Tax amount');
  if(tax>amount)throw new Error('Note tax cannot exceed the note amount.');
  if(amount>outstanding)throw new Error('Credit/debit note cannot exceed the original document outstanding balance.');
  return {amountMinor:amount,taxMinor:tax,remainingOutstandingMinor:outstanding-amount};
}

export function validatePeriodClose({periodStart,periodEnd,unpostedDocuments=0,unreconciledBankLines=0,unpaidStatutoryLiabilities=0,unbalancedJournalCount=0}){
  const start=date(periodStart,'Period start'),end=date(periodEnd,'Period end');
  if(end<start)throw new Error('Accounting period end must not precede its start.');
  const blockers={unpostedDocuments:integer(unpostedDocuments,'Unposted documents'),unreconciledBankLines:integer(unreconciledBankLines,'Unreconciled bank lines'),unpaidStatutoryLiabilities:integer(unpaidStatutoryLiabilities,'Unpaid statutory liabilities'),unbalancedJournalCount:integer(unbalancedJournalCount,'Unbalanced journals')};
  return {periodStart:start,periodEnd:end,canClose:Object.values(blockers).every(x=>x===0),blockers};
}

export function hashIdempotencyPayload(payload){
  // Stable key order prevents semantically identical JSON requests from hashing differently.
  const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.keys(value).sort().reduce((o,k)=>(o[k]=stable(value[k]),o),{}):value;
  return nodeCreateHash('sha256').update(JSON.stringify(stable(payload))).digest('hex');
}


// Effective-dated India payroll defaults for statutory year 2026-27.
// PF coverage ceiling: ₹25,000 effective 17-Sep-2026; ESI ceiling: ₹21,000
// (₹25,000 for eligible employees with disability) effective 21-Nov-2026.
// Karnataka PT: ₹200 monthly, ₹300 in February, for monthly salary >= ₹25,000.
// Income-tax TDS is supplied by the employer's employee-specific tax computation;
// this function deliberately does not guess declarations, regime, rebates or reliefs.
// India statutory reference basis (effective dates are explicit in the returned ruleset):
// - Code on Social Security provisions brought into force 21 Nov 2025: Ministry of Labour Gazette S.O. 5319(E).
// - EPF mandatory-coverage ceiling raised to ₹25,000 from 17 Sep 2026: PIB Ministry of Labour release PRID=2310973.
// - ESIC 0.75% employee / 3.25% employer, ₹21,000 general / ₹25,000 disability wage ceiling,
//   and employee-share exemption below ₹176/day: ESIC official publication "Know Your ESI Scheme".
// These are calculation inputs only; employer coverage, wage definition, member eligibility and local rules still require verification.
export function calculateIndiaPayrollStatutory({
  pfWagesMinor=0, esiWagesMinor=0, grossMonthlyWagesMinor=0, month,
  stateCode='KA', pfCovered=false, esiCovered=false, esiCoverageContinues=false, dailyWageMinor=null, employeeWithDisability=false,
  incomeTaxTdsMinor=0, pfWageCeilingMinor=2500000,
  esiWageCeilingMinor=2100000, payrollPeriodStart=null, payrollPeriodEnd=null
}){
  const pfWages=integer(pfWagesMinor,'PF wages'),esiWages=integer(esiWagesMinor,'ESI wages'),
    gross=integer(grossMonthlyWagesMinor,'Gross monthly wages'),tds=integer(incomeTaxTdsMinor,'Income-tax TDS'),
    monthNumber=integer(month,'Payroll month',{min:1,max:12});
  const state=String(stateCode||'').toUpperCase();
  const roundNearestRupee=value=>Math.round(value/100)*100;
  const roundUpRupee=value=>Math.ceil(value/100)*100;
  let employeePf=0,employerPf=0,eps=0,epf=0;
  if(pfCovered){
    let basis=Math.min(pfWages,integer(pfWageCeilingMinor,'PF wage ceiling',{min:1}));
    if(payrollPeriodStart!=null||payrollPeriodEnd!=null){
      const start=date(payrollPeriodStart,'Payroll period start'),end=date(payrollPeriodEnd,'Payroll period end');
      if(end<start)throw new Error('Payroll period end must not precede its start.');
      const oldCeiling=1500000,newCeiling=2500000,effective='2026-09-17';
      if(end<effective)basis=Math.min(pfWages,oldCeiling);
      else if(start>=effective)basis=Math.min(pfWages,newCeiling);
      else{
        const dayMs=86400000,totalDays=Math.round((Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/dayMs)+1;
        const oldDays=Math.round((Date.parse(effective+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/dayMs);
        const newDays=totalDays-oldDays;
        basis=(Math.min(pfWages,oldCeiling)*oldDays+Math.min(pfWages,newCeiling)*newDays)/totalDays;
      }
    }
    employeePf=roundNearestRupee(basis*0.12);
    employerPf=roundNearestRupee(basis*0.12);
    eps=roundNearestRupee(Math.min(basis,2500000)*0.0833);
    epf=Math.max(0,employerPf-eps);
  }
  let employeeEsi=0,employerEsi=0;
  const esiCeiling=employeeWithDisability?2500000:integer(esiWageCeilingMinor,'ESI wage ceiling',{min:1});
  const belowEsiCeiling=esiWages<=esiCeiling;
  const dailyWage=dailyWageMinor==null?null:integer(dailyWageMinor,'ESI daily wages',{min:1});
  const employeeEsiExempt=dailyWage!==null&&dailyWage<17600;
  if(esiCovered&&(belowEsiCeiling||esiCoverageContinues)){
    employeeEsi=employeeEsiExempt?0:roundUpRupee(esiWages*0.0075);
    employerEsi=roundUpRupee(esiWages*0.0325);
  }
  const professionalTax=(state==='KA'||state==='29')&&gross>=2500000?(monthNumber===2?30000:20000):0;
  const employeeDeductionsMinor=employeePf+employeeEsi+professionalTax+tds;
  const employerContributionsMinor=employerPf+employerEsi;
  return {
    ruleset:'IN_2026_27_SOCIAL_SECURITY_CODE_2025_11_21_EPFO_CEILING_2026_09_17',
    currency:'INR',
    employee:{providentFundMinor:employeePf,esiMinor:employeeEsi,esiEmployeeContributionExempt:employeeEsiExempt,professionalTaxMinor:professionalTax,incomeTaxTdsMinor:tds,totalDeductionsMinor:employeeDeductionsMinor},
    employer:{providentFundMinor:employerPf,epsMinor:eps,epfMinor:epf,esiMinor:employerEsi,totalContributionsMinor:employerContributionsMinor},
    liabilities:[
      ...(employeePf+employerPf? [{authorityCode:'EPFO',liabilityType:'provident_fund',amountMinor:employeePf+employerPf}]:[]),
      ...(employeeEsi+employerEsi? [{authorityCode:'ESIC',liabilityType:'esi',amountMinor:employeeEsi+employerEsi}]:[]),
      ...(professionalTax? [{authorityCode:'KARNATAKA_COMMERCIAL_TAXES',liabilityType:'professional_tax',amountMinor:professionalTax}]:[]),
      ...(tds? [{authorityCode:'INCOME_TAX',liabilityType:'income_tax',amountMinor:tds}]:[])
    ]
  };
}
