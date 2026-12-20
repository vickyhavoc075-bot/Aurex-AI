const STATES = new Set(Array.from({length:38},(_,i)=>String(i+1).padStart(2,'0')).concat(['97','99']));
const round = value => Math.round((Number(value)+Number.EPSILON)*100)/100;
const moneyMinor = value => {
  const n=Number(value);
  if(!Number.isFinite(n)||n<0)throw new Error('Taxable amounts must be finite non-negative rupee values.');
  return Math.round(n*100);
};
export function validateIndianGstin(gstin) {
  const value=String(gstin||'').trim().toUpperCase();
  if(!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value))return {valid:false,reason:'GSTIN format is invalid.'};
  if(!STATES.has(value.slice(0,2)))return {valid:false,reason:'GSTIN state code is not recognised.'};
  return {valid:true,stateCode:value.slice(0,2),pan:value.slice(2,12)};
}
export function calculateGst({taxableAmount,rate,supplyType='intra_state',placeOfSupplyState,registrationState,cessRate=0}) {
  const taxable=Number(taxableAmount),gstRate=Number(rate),cess=Number(cessRate);
  if(!Number.isFinite(taxable)||taxable<0||!Number.isFinite(gstRate)||gstRate<0||gstRate>100||!Number.isFinite(cess)||cess<0||cess>100)throw new Error('Enter valid taxable amount and GST/cess rates.');
  if(!['intra_state','inter_state','export','exempt','nil_rated'].includes(supplyType))throw new Error('Unsupported GST supply type.');
  const taxableMinor=moneyMinor(taxable),taxMinor=Math.round(taxableMinor*gstRate/100),cessMinor=Math.round(taxableMinor*cess/100);
  let cgstMinor=0,sgstMinor=0,igstMinor=0;
  if(supplyType==='intra_state') { cgstMinor=Math.floor(taxMinor/2);sgstMinor=taxMinor-cgstMinor; }
  if(supplyType==='inter_state')igstMinor=taxMinor;
  if(['export','exempt','nil_rated'].includes(supplyType)&&taxMinor!==0)throw new Error('Export, exempt and nil-rated supplies cannot carry ordinary output GST in this calculator.');
  if(supplyType==='intra_state'&&placeOfSupplyState&&registrationState&&String(placeOfSupplyState)!==String(registrationState))throw new Error('Place of supply differs from registration state; classify this as inter-state if legally applicable.');
  if(supplyType==='inter_state'&&placeOfSupplyState&&registrationState&&String(placeOfSupplyState)===String(registrationState))throw new Error('Place of supply matches registration state; verify whether this is intra-state.');
  return {taxableMinor,cgstMinor,sgstMinor,igstMinor,cessMinor,totalTaxMinor:cgstMinor+sgstMinor+igstMinor+cessMinor,totalMinor:taxableMinor+cgstMinor+sgstMinor+igstMinor+cessMinor,rate:gstRate,cessRate:cess,supplyType};
}
export function calculateTds({baseAmount,rate,threshold=0,priorFinancialYearAmount=0,section,rounding='rupee'}) {
  const base=Number(baseAmount),pct=Number(rate),limit=Number(threshold),prior=Number(priorFinancialYearAmount);
  if(!Number.isFinite(base)||base<0||!Number.isFinite(pct)||pct<0||pct>100||!Number.isFinite(limit)||limit<0||!Number.isFinite(prior)||prior<0)throw new Error('Enter valid TDS base, rate, threshold and prior financial-year amount.');
  const eligible=Math.max(0,prior+base-limit)-Math.max(0,prior-limit);
  const exact=eligible*pct/100;
  const amount=rounding==='rupee'?Math.round(exact):round(exact);
  return {section:String(section||'').trim(),baseAmount:round(base),threshold:round(limit),priorFinancialYearAmount:round(prior),eligibleAmount:round(eligible),rate:pct,tdsAmount:round(amount),calculationBasis:'Configured section rate and threshold; confirm current law, PAN status, nature of payment and exemptions before posting.'};
}
function sum(rows,key){return rows.reduce((n,row)=>n+Number(row[key]||0),0);}
export function prepareGstr1(documents=[],period) {
  const valid=documents.filter(d=>['sales_invoice','sales_credit_note'].includes(d.document_type||d.documentType));
  const issues=[];
  for(const d of valid){if(!d.document_number)issues.push('A sales document is missing its invoice/credit-note number.');if(!d.document_date)issues.push('A sales document is missing its date.');if(!Number.isFinite(Number(d.taxable_minor??d.taxableMinor)))issues.push('A sales document has an invalid taxable amount.');}
  const map=d=>({documentNumber:d.document_number||d.documentNumber,date:d.document_date||d.documentDate,recipientGstin:d.counterparty_gstin||d.counterpartyGstin||null,placeOfSupply:d.place_of_supply_state||d.placeOfSupplyState||null,supplyType:d.supply_type||d.supplyType,taxableMinor:Number(d.taxable_minor??d.taxableMinor??0),cgstMinor:Number(d.cgst_minor??d.cgstMinor??0),sgstMinor:Number(d.sgst_minor??d.sgstMinor??0),igstMinor:Number(d.igst_minor??d.igstMinor??0),cessMinor:Number(d.cess_minor??d.cessMinor??0)});
  const invoices=valid.filter(d=>(d.document_type||d.documentType)==='sales_invoice').map(map);
  const creditNotes=valid.filter(d=>(d.document_type||d.documentType)==='sales_credit_note').map(map);
  const total=(key)=>sum(invoices,key)-sum(creditNotes,key);
  return {returnType:'GSTR1',period,documentCount:valid.length,summary:{taxableMinor:total('taxableMinor'),cgstMinor:total('cgstMinor'),sgstMinor:total('sgstMinor'),igstMinor:total('igstMinor'),cessMinor:total('cessMinor')},outwardSupplies:invoices,creditNotes,validation:{valid:issues.length===0,issues},filingStatus:'draft_only'};
}
export function prepareGstr3b(documents=[],period) {
  const sales=documents.filter(d=>['sales_invoice','sales_credit_note'].includes(d.document_type||d.documentType));
  const purchases=documents.filter(d=>['purchase_invoice','purchase_debit_note'].includes(d.document_type||d.documentType));
  const netTax=(rows,key)=>rows.reduce((n,d)=>{const sign=['sales_credit_note','purchase_debit_note'].includes(d.document_type||d.documentType)?-1:1;return n+sign*Number(d[key]||0)},0);
  const outward={taxableMinor:netTax(sales,'taxable_minor'),cgstMinor:netTax(sales,'cgst_minor'),sgstMinor:netTax(sales,'sgst_minor'),igstMinor:netTax(sales,'igst_minor'),cessMinor:netTax(sales,'cess_minor')};
  const itc={taxableMinor:netTax(purchases,'taxable_minor'),cgstMinor:netTax(purchases,'cgst_minor'),sgstMinor:netTax(purchases,'sgst_minor'),igstMinor:netTax(purchases,'igst_minor'),cessMinor:netTax(purchases,'cess_minor')};
  return {returnType:'GSTR3B',period,outwardSupplies:outward,eligibleItcCandidate:itc,netTaxCandidate:{cgstMinor:outward.cgstMinor-itc.cgstMinor,sgstMinor:outward.sgstMinor-itc.sgstMinor,igstMinor:outward.igstMinor-itc.igstMinor,cessMinor:outward.cessMinor-itc.cessMinor},validation:{valid:false,issues:['ITC eligibility, reverse charge, place of supply, exempt supplies, credit-note timing, utilisation order and GSTN auto-populated data require reconciliation and review before this draft can be validated.']},filingStatus:'draft_only'};
}
export function prepareTdsReturn(documents=[],period,formType='26Q') {
  if(!['24Q','26Q','27Q'].includes(String(formType)))throw new Error('TDS form must be 24Q, 26Q or 27Q.');
  const deductions=documents.filter(d=>(d.document_type||d.documentType)==='tds_deduction');
  const deposits=documents.filter(d=>(d.document_type||d.documentType)==='tds_deposit');
  const issues=[];
  for(const d of deductions){if(!d.tds_section)issues.push('A TDS deduction is missing its section.');if(d.tds_minor==null)issues.push('A TDS deduction is missing its calculated/verified amount.');}
  const bySection=new Map();
  for(const d of deductions){const key=String(d.tds_section||'UNCLASSIFIED');const item=bySection.get(key)||{section:key,deductionCount:0,baseMinor:0,tdsMinor:0};item.deductionCount++;item.baseMinor+=Number(d.tds_base_minor||0);item.tdsMinor+=Number(d.tds_minor||0);bySection.set(key,item);}
  issues.push('Select and validate the applicable deductee category, PAN, challan allocation, section-wise rate, lower/nil deduction certificates and statutory due dates before filing.');
  return {returnType:'TDS',formType,period,deductionCount:deductions.length,depositCount:deposits.length,sections:[...bySection.values()],totalBaseMinor:deductions.reduce((n,d)=>n+Number(d.tds_base_minor||0),0),totalTdsMinor:deductions.reduce((n,d)=>n+Number(d.tds_minor||0),0),totalDepositedMinor:deposits.reduce((n,d)=>n+Number(d.tds_minor||d.taxable_minor||0),0),deductions:deductions.map(d=>({date:d.document_date,party:d.counterparty_name,documentNumber:d.document_number,section:d.tds_section,baseMinor:Number(d.tds_base_minor||0),tdsMinor:Number(d.tds_minor||0),metadata:d.metadata_json||{}})),validation:{valid:false,issues},filingStatus:'draft_only',notice:'Form 26Q/24Q/27Q mapping, deductee PAN validation, challan matching, lower/nil deduction certificates, thresholds and statutory due dates must be reviewed before filing.'};
}
