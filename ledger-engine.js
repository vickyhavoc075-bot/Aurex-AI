function currencyExponent(currency) {
  const code=String(currency||'').toUpperCase();
  if(!Intl.supportedValuesOf('currency').includes(code))throw new Error('Currency must be a valid ISO 4217 currency code.');
  try {
    return new Intl.NumberFormat('en',{style:'currency',currency:code}).resolvedOptions().maximumFractionDigits;
  } catch {
    throw new Error('Currency must be a valid ISO 4217 currency code.');
  }
}

export function toMinorUnits(value, currency = 'INR') {
  const amount = Number(value);
  const code = String(currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || !Number.isFinite(amount) || amount <= 0 || amount > 1e12) {
    throw new Error('Amount and currency must be valid positive monetary values.');
  }
  const exponent = currencyExponent(code);
  const scale = 10 ** exponent;
  const minor = Math.round((amount + Number.EPSILON) * scale);
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new Error('Amount is too small or too large to post safely.');
  return minor;
}

export function toSignedMinorUnits(value,currency='INR') {
  const amount=Number(value);
  if(!Number.isFinite(amount)||Math.abs(amount)>1e12)throw new Error('Balance and currency must be valid finite monetary values.');
  if(amount===0)return 0;
  return Math.sign(amount)*toMinorUnits(Math.abs(amount),currency);
}

export function calculateSettlementFx({
  settlementType,
  baseCurrency='INR',
  sourceCurrency=baseCurrency,
  settlementCurrency=sourceCurrency,
  sourceForeignAmountMinor=null,
  sourceCarryingAmountMinor,
  priorForeignSettledMinor=0,
  priorBaseSettledMinor=0,
  priorCarryingSettledMinor=0,
  priorLegacySettlementCount=0,
  settlementForeignAmountMinor=null,
  settlementBaseAmountMinor
}={}) {
  const base=String(baseCurrency||'INR').toUpperCase();
  const source=String(sourceCurrency||base).toUpperCase();
  const settlement=String(settlementCurrency||base).toUpperCase();
  if(!['customer_receipt','supplier_payment','tax_payment'].includes(settlementType))throw new Error('A supported settlement type is required.');
  if(!/^[A-Z]{3}$/.test(base)||!/^[A-Z]{3}$/.test(source)||!/^[A-Z]{3}$/.test(settlement))throw new Error('Settlement currencies must be valid ISO 4217 currency codes.');
  if(source!==settlement)throw new Error('Settlement currency must match the original invoice, bill or tax-liability currency. Convert using a verified rate in that currency before settlement.');
  const integer=(value,label,{min=0}={})=>{
    const number=Number(value);
    if(!Number.isSafeInteger(number)||number<min)throw new Error(label+' must be a safe integer minor-unit amount.');
    return number;
  };
  const originalCarrying=integer(sourceCarryingAmountMinor,'Original carrying amount',{min:1});
  const baseSettlement=integer(settlementBaseAmountMinor,'Settlement base amount',{min:1});
  const priorCarrying=integer(priorCarryingSettledMinor,'Prior carrying amount');
  const priorBase=integer(priorBaseSettledMinor,'Prior base settlement amount');
  if(priorCarrying>originalCarrying)throw new Error('Previously relieved carrying amount exceeds the original open balance.');
  const foreign=source!==base;
  if(!foreign&&priorCarrying!==priorBase)throw new Error('Prior base-currency settlement and carrying-value evidence do not reconcile.');
  if(foreign&&Number(priorLegacySettlementCount||0)>0)throw new Error('Earlier foreign-currency settlements lack verified carrying-value evidence. Reconcile the historical settlements before posting another foreign-currency settlement.');
  const originalForeign=foreign?integer(sourceForeignAmountMinor,'Original foreign amount',{min:1}):originalCarrying;
  const priorForeign=foreign?integer(priorForeignSettledMinor,'Prior foreign settlement amount'):priorBase;
  const settlementForeign=foreign?integer(settlementForeignAmountMinor,'Foreign settlement amount',{min:1}):baseSettlement;
  const remainingForeign=originalForeign-priorForeign;
  const remainingCarrying=originalCarrying-priorCarrying;
  if(remainingForeign<=0||remainingCarrying<=0||settlementForeign>remainingForeign||(!foreign&&baseSettlement>remainingCarrying))throw new Error('Settlement exceeds the remaining foreign-currency or carrying-value balance.');
  let carryingAmountMinor;
  if(!foreign)carryingAmountMinor=baseSettlement;
  else if(settlementForeign===remainingForeign)carryingAmountMinor=remainingCarrying;
  else {
    const numerator=BigInt(remainingCarrying)*BigInt(settlementForeign);
    const denominator=BigInt(remainingForeign);
    carryingAmountMinor=Number((numerator+denominator/2n)/denominator);
  }
  if(!Number.isSafeInteger(carryingAmountMinor)||carryingAmountMinor<=0||carryingAmountMinor>remainingCarrying)throw new Error('The carrying value for this settlement could not be calculated safely.');
  const difference=baseSettlement-carryingAmountMinor;
  let realizedFxDirection='none';
  if(difference!==0){
    if(settlementType==='customer_receipt')realizedFxDirection=difference>0?'gain':'loss';
    else realizedFxDirection=difference>0?'loss':'gain';
  }
  const realizedFxMinor=Math.abs(difference);
  return {
    foreignAmountMinor:settlementForeign,
    carryingAmountMinor,
    realizedFxMinor,
    realizedFxDirection,
    fxAccountCode:realizedFxDirection==='gain'?'4300':realizedFxDirection==='loss'?'5450':null,
    fxDebitMinor:realizedFxDirection==='loss'?realizedFxMinor:0,
    fxCreditMinor:realizedFxDirection==='gain'?realizedFxMinor:0
  };
}

export function validateJournalEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('A journal entry is required.');
  const currency = String(entry.currency || 'INR').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Journal currency must be a three-letter ISO code.');
  const date = String(entry.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0,10) !== date) {
    throw new Error('Journal date must be a valid YYYY-MM-DD date.');
  }
  const sourceType = String(entry.sourceType || '').trim().slice(0,60);
  const sourceId = String(entry.sourceId || '').trim().slice(0,120);
  const description = String(entry.description || '').trim().slice(0,500);
  if (!sourceType || !sourceId || !description) throw new Error('Journal source type, source ID and description are required.');
  if (!Array.isArray(entry.lines) || entry.lines.length < 2 || entry.lines.length > 100) {
    throw new Error('A journal entry must contain between 2 and 100 lines.');
  }
  let debits = 0, credits = 0;
  const lines = entry.lines.map((line, index) => {
    if (!line || typeof line !== 'object') throw new Error(`Invalid journal line ${index + 1}.`);
    const accountCode = String(line.accountCode || '').trim();
    if (!/^[A-Z0-9_-]{2,30}$/.test(accountCode)) throw new Error(`Invalid account code on journal line ${index + 1}.`);
    const debit = line.debit == null ? 0 : Number(line.debit);
    const credit = line.credit == null ? 0 : Number(line.credit);
    if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0 || (debit > 0 && credit > 0)) {
      throw new Error(`Journal line ${index + 1} must have either a debit or a credit, not both.`);
    }
    const debitMinor = debit === 0 ? 0 : toMinorUnits(debit, currency);
    const creditMinor = credit === 0 ? 0 : toMinorUnits(credit, currency);
    if ((debitMinor === 0) === (creditMinor === 0)) throw new Error(`Journal line ${index + 1} must contain one positive amount.`);
    debits += debitMinor;
    credits += creditMinor;
    return { accountCode, debitMinor, creditMinor, memo: String(line.memo || '').slice(0,240) };
  });
  if (debits <= 0 || debits !== credits) throw new Error('Journal entry is not balanced: total debits must equal total credits.');
  const transactionCurrency=String(entry.transactionCurrency||currency).toUpperCase();
  const exchangeRate=entry.exchangeRate==null?null:Number(entry.exchangeRate);
  const foreignTotalMinor=entry.foreignTotalMinor==null?null:Number(entry.foreignTotalMinor);
  const fxRateSource=entry.fxRateSource==null?null:String(entry.fxRateSource);
  const fxRateDate=entry.fxRateDate==null?null:String(entry.fxRateDate);
  const fxRateFetchedAt=entry.fxRateFetchedAt==null?null:String(entry.fxRateFetchedAt);
  if(transactionCurrency!==currency&&(!Number.isFinite(exchangeRate)||exchangeRate<=0||!Number.isSafeInteger(foreignTotalMinor)||foreignTotalMinor<=0||!fxRateSource||!/^\d{4}-\d{2}-\d{2}$/.test(fxRateDate)||!fxRateFetchedAt)) throw new Error('Foreign-currency journals require a positive verified rate, source, rate date, fetch timestamp and foreign amount.');
  if(transactionCurrency===currency&&(exchangeRate!==null||foreignTotalMinor!==null||fxRateSource!==null||fxRateDate!==null||fxRateFetchedAt!==null)) throw new Error('Base-currency journals must not include foreign exchange metadata.');
  return { date, currency, transactionCurrency, exchangeRate, foreignTotalMinor, fxRateSource, fxRateDate, fxRateFetchedAt, sourceType, sourceId, description, counterparty:String(entry.counterparty||'').trim().slice(0,120), externalReference:String(entry.externalReference||'').trim().slice(0,120), lines, totalDebitMinor: debits, totalCreditMinor: credits };
}

export const DEFAULT_CHART_OF_ACCOUNTS = Object.freeze([
  { code: '1000', name: 'Cash and bank control', type: 'asset', normalBalance: 'debit' },
  { code: '1010', name: 'Current bank account', type: 'asset', normalBalance: 'debit' },
  { code: '1020', name: 'Cash in hand', type: 'asset', normalBalance: 'debit' },
  { code: '1100', name: 'Accounts receivable', type: 'asset', normalBalance: 'debit' },
  { code: '1200', name: 'Inventory', type: 'asset', normalBalance: 'debit' },
  { code: '1300', name: 'Supplier advances', type: 'asset', normalBalance: 'debit' },
  { code: '1400', name: 'Input tax recoverable - general', type: 'asset', normalBalance: 'debit' },
  { code: '1440', name: 'Input GST recoverable - unclassified', type: 'asset', normalBalance: 'debit' },
  { code: '1410', name: 'Input CGST recoverable', type: 'asset', normalBalance: 'debit' },
  { code: '1420', name: 'Input SGST recoverable', type: 'asset', normalBalance: 'debit' },
  { code: '1430', name: 'Input IGST recoverable', type: 'asset', normalBalance: 'debit' },
  { code: '1450', name: 'TDS receivable / tax deducted at source', type: 'asset', normalBalance: 'debit' },
  { code: '1500', name: 'Fixed assets', type: 'asset', normalBalance: 'debit' },
  { code: '1600', name: 'Investments and fixed deposits', type: 'asset', normalBalance: 'debit' },
  { code: '1590', name: 'Accumulated depreciation', type: 'contra_asset', normalBalance: 'credit' },
  { code: '2000', name: 'Accounts payable', type: 'liability', normalBalance: 'credit' },
  { code: '2100', name: 'Tax payable - general', type: 'liability', normalBalance: 'credit' },
  { code: '2110', name: 'Output CGST payable', type: 'liability', normalBalance: 'credit' },
  { code: '2120', name: 'Output SGST payable', type: 'liability', normalBalance: 'credit' },
  { code: '2130', name: 'Output IGST payable', type: 'liability', normalBalance: 'credit' },
  { code: '2140', name: 'Output GST payable - unclassified', type: 'liability', normalBalance: 'credit' },
  { code: '2150', name: 'TDS payable / withholding liability', type: 'liability', normalBalance: 'credit' },
  { code: '2160', name: 'Employee payroll deductions payable', type: 'liability', normalBalance: 'credit' },
  { code: '2170', name: 'Employer payroll contributions payable', type: 'liability', normalBalance: 'credit' },
  { code: '2180', name: 'Net payroll payable', type: 'liability', normalBalance: 'credit' },
  { code: '2200', name: 'Customer advances', type: 'liability', normalBalance: 'credit' },
  { code: '2300', name: 'Loans payable', type: 'liability', normalBalance: 'credit' },
  { code: '3000', name: 'Owner capital', type: 'equity', normalBalance: 'credit' },
  { code: '3200', name: 'Investor capital', type: 'equity', normalBalance: 'credit' },
  { code: '3100', name: 'Retained earnings', type: 'equity', normalBalance: 'credit' },
  { code: '4000', name: 'Sales revenue', type: 'income', normalBalance: 'credit' },
  { code: '4050', name: 'Sales returns and allowances', type: 'contra_income', normalBalance: 'debit' },
  { code: '4100', name: 'Other income', type: 'income', normalBalance: 'credit' },
  { code: '4200', name: 'Gain on disposal of assets', type: 'income', normalBalance: 'credit' },
  { code: '4300', name: 'Foreign exchange gain', type: 'income', normalBalance: 'credit' },
  { code: '5000', name: 'Cost of goods sold', type: 'expense', normalBalance: 'debit' },
  { code: '5100', name: 'Operating expenses', type: 'expense', normalBalance: 'debit' },
  { code: '5200', name: 'Tax expense', type: 'expense', normalBalance: 'debit' },
  { code: '5300', name: 'Depreciation expense', type: 'expense', normalBalance: 'debit' },
  { code: '5400', name: 'Loss on disposal of assets', type: 'expense', normalBalance: 'debit' },
  { code: '5450', name: 'Foreign exchange loss', type: 'expense', normalBalance: 'debit' },
  { code: '5500', name: 'Loan interest expense', type: 'expense', normalBalance: 'debit' },
  { code: '5600', name: 'Salaries and wages expense', type: 'expense', normalBalance: 'debit' },
  { code: '5610', name: 'Employer payroll contributions expense', type: 'expense', normalBalance: 'debit' }
]);


export function buildTransactionJournal(transaction, companyCurrency = 'INR') {
  if (!transaction || typeof transaction !== 'object' || Array.isArray(transaction)) throw new Error('A transaction is required.');
  const type = String(transaction.type || '');
  let amount = Number(transaction.amount);
  const date = String(transaction.date || '').slice(0,10);
  const party = String(transaction.party || '').trim().slice(0,120);
  const sourceId = String(transaction.id || '').trim().slice(0,120);
  const baseCurrency = String(companyCurrency || 'INR').toUpperCase();
  const requestedCurrency = transaction.currency == null ? baseCurrency : String(transaction.currency).toUpperCase();
  let fxMetadata=null;
  if(requestedCurrency!==baseCurrency){
    const fx=transaction.fxRate;
    const rate=Number(fx?.rate),rateDate=String(fx?.rateDate||''),source=String(fx?.source||''),fetchedAt=String(fx?.fetchedAt||'');
    if(!Number.isFinite(rate)||rate<=0||fx?.stale===true||!source||!/^\d{4}-\d{2}-\d{2}$/.test(rateDate)||!fetchedAt||fx?.base!==requestedCurrency||fx?.quote!==baseCurrency) throw new Error('Foreign-currency posting requires a fresh, dated exchange rate from the configured reference-rate provider. Refresh the rate and retry.');
    const foreignTotalMinor=toMinorUnits(amount,requestedCurrency);
    const convert=value=>value==null||value===''?value:Number(value)*rate;
    transaction={...transaction,currency:baseCurrency,amount:convert(transaction.amount),taxAmount:convert(transaction.taxAmount),interestAmount:convert(transaction.interestAmount),tdsAmount:convert(transaction.tdsAmount),gstCreditUsed:convert(transaction.gstCreditUsed),assetCost:convert(transaction.assetCost),accumulatedDepreciation:convert(transaction.accumulatedDepreciation)};
    amount=Number(transaction.amount);
    fxMetadata={transactionCurrency:requestedCurrency,foreignTotalMinor,exchangeRate:rate,fxRateSource:source,fxRateDate:rateDate,fxRateFetchedAt:fetchedAt};
  }
  const currency = baseCurrency;
  const taxAmount = transaction.taxAmount == null || transaction.taxAmount === '' ? 0 : Number(transaction.taxAmount);
  const interestAmount = transaction.interestAmount == null || transaction.interestAmount === '' ? 0 : Number(transaction.interestAmount);
  const reference = String(transaction.reference || '').trim();
  const purchaseAccountCode = String(transaction.purchaseAccountCode || '');
  const cashAccountCode = String(transaction.cashAccountCode || '1000');
  if (!['1000','1010','1020'].includes(cashAccountCode)) throw new Error('Choose a valid cash or bank account.');
  const taxTreatment = String(transaction.taxTreatment || 'nonrecoverable');
  const gstType = String(transaction.gstType || 'general');
  const tdsAmount = transaction.tdsAmount == null || transaction.tdsAmount === '' ? 0 : Number(transaction.tdsAmount);
  const tdsSection = String(transaction.tdsSection || '').trim().slice(0,40);
  const gstCreditUsed = transaction.gstCreditUsed == null || transaction.gstCreditUsed === '' ? 0 : Number(transaction.gstCreditUsed);
  const gstOutputAccountCode = String(transaction.gstOutputAccountCode || '2140');
  const gstInputAccountCode = String(transaction.gstInputAccountCode || '1440');
  if (!party || !sourceId) throw new Error('Transaction party and ID are required for ledger posting.');
  if (!Number.isFinite(taxAmount) || taxAmount < 0) throw new Error('Tax amount must be zero or a positive amount.');
  if (!Number.isFinite(interestAmount) || interestAmount < 0) throw new Error('Loan interest must be zero or a positive amount.');
  if (!Number.isFinite(tdsAmount) || tdsAmount < 0) throw new Error('TDS withheld must be zero or a positive amount.');
  if (!Number.isFinite(gstCreditUsed) || gstCreditUsed < 0) throw new Error('GST input credit applied must be zero or a positive amount.');
  if (type !== 'gst-paid' && gstCreditUsed > 0) throw new Error('GST input credit can only be applied when settling a GST liability.');
  if (type === 'gst-paid' && (!['2110','2120','2130','2140'].includes(gstOutputAccountCode) || (gstCreditUsed > 0 && !['1400','1410','1420','1430','1440'].includes(gstInputAccountCode)))) throw new Error('Choose valid GST output liability and input credit accounts.');
  if (!['general','intra','inter'].includes(gstType)) throw new Error('Choose a valid GST treatment: general tax, intra-state GST or inter-state GST.');
  if (type !== 'loan-out' && interestAmount > 0) throw new Error('Interest amount is only supported on loan repayment transactions.');
  const grossMinor = toMinorUnits(amount,currency);
  const taxMinor = taxAmount === 0 ? 0 : toMinorUnits(taxAmount,currency);
  if (taxMinor >= grossMinor) throw new Error('Tax amount must be smaller than the total transaction amount.');
  const tdsMinor = tdsAmount === 0 ? 0 : toMinorUnits(tdsAmount,currency);
  const gstCreditMinor = gstCreditUsed === 0 ? 0 : toMinorUnits(gstCreditUsed,currency);
  if (gstCreditMinor > grossMinor) throw new Error('GST input credit applied cannot exceed the GST liability being settled.');
  if (tdsMinor >= grossMinor) throw new Error('TDS withheld must be less than the gross settlement amount.');
  if (tdsMinor > 0 && !['received','paid'].includes(type)) throw new Error('TDS withholding is only supported on customer receipts and supplier payments.');
  if (tdsSection && !/^[A-Za-z0-9./ -]+$/.test(tdsSection)) throw new Error('TDS section must contain only letters, numbers, spaces, dots, slashes or hyphens.');
  const gstLines = (minor,side,kind,taxClass) => {
    if (!minor) return [];
    const direction = side === 'debit' ? 'debit' : 'credit';
    const group = taxClass || (side === 'debit' ? 'input' : 'output');
    const make = (accountCode,value) => value > 0 ? {accountCode,[direction]:value/scale} : null;
    const codes = group === 'input' ? {cgst:'1410',sgst:'1420',igst:'1430',general:'1440'} : {cgst:'2110',sgst:'2120',igst:'2130',general:'2140'};
    if (kind === 'intra') { const cgst = Math.floor(minor/2); return [make(codes.cgst,cgst),make(codes.sgst,minor-cgst)].filter(Boolean); }
    if (kind === 'inter') return [make(codes.igst,minor)];
    return [make(codes.general,minor)];
  };
  const scale = 10 ** currencyExponent(currency);
  const netAmount = (grossMinor-taxMinor)/scale;
  const normalizedGross = grossMinor/scale;
  const normalizedTax = taxMinor/scale;
  let sourceType, description, lines;
  const completed = transaction.status === 'completed';
  const pending = transaction.status === 'pending';
  const settlementOnly = ['received','paid','tax-paid','tds-paid','gst-paid','refund-out'].includes(type);
  if (settlementOnly && !completed) throw new Error('A receipt or payment must be confirmed before posting.');
  if (['sales','purchase','tax'].includes(type) && !pending) throw new Error('Invoices, supplier bills and tax liabilities must remain pending until separately settled.');
  if (!settlementOnly && !['sales','purchase','tax'].includes(type) && !completed) throw new Error('This transaction must be completed and verified before posting.');
  if (settlementOnly && taxMinor > 0 && type !== 'refund-out') throw new Error('Tax breakdown belongs on the original invoice or bill, not on its settlement.');
  if (type === 'loan-out' && taxMinor > 0) throw new Error('Loan repayment tax must be recorded separately from principal and interest.');
  if (type === 'sales') {
    sourceType = 'customer_invoice';
    description = 'Customer invoice · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:'1100',debit:normalizedGross},{accountCode:'4000',credit:netAmount}];
    if (taxMinor > 0) lines.push(...gstLines(taxMinor,'credit',gstType,'output'));
  } else if (type === 'purchase') {
    if (!['5100','1200','1500'].includes(purchaseAccountCode)) throw new Error('Choose whether this supplier bill is an operating expense, inventory or fixed asset.');
    if (!['recoverable','nonrecoverable'].includes(taxTreatment)) throw new Error('Choose a valid supplier tax treatment.');
    sourceType = 'supplier_bill';
    description = 'Supplier bill · ' + party + (reference ? ' · ' + reference : '');
    const purchaseDebit = taxMinor > 0 && taxTreatment === 'recoverable' ? netAmount : normalizedGross;
    lines = [{accountCode:purchaseAccountCode,debit:purchaseDebit},{accountCode:'2000',credit:normalizedGross}];
    if (taxMinor > 0 && taxTreatment === 'recoverable') lines.push(...gstLines(taxMinor,'debit',gstType,'input'));
  } else if (type === 'tax') {
    sourceType = 'tax_liability';
    description = 'Tax liability · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:'5200',debit:normalizedGross},{accountCode:'2100',credit:normalizedGross}];
  } else if (type === 'payroll') {
    const deductionsMinor=transaction.employeeDeductions==null||transaction.employeeDeductions===''?0:toMinorUnits(transaction.employeeDeductions,currency);
    const employerMinor=transaction.employerContributions==null||transaction.employerContributions===''?0:toMinorUnits(transaction.employerContributions,currency);
    if(!reference)throw new Error('A unique payroll period reference is required.');
    if(deductionsMinor>=grossMinor)throw new Error('Employee payroll deductions must be less than gross payroll.');
    sourceType='payroll_run';
    description='Payroll run · '+party+' · '+reference;
    lines=[{accountCode:'5600',debit:normalizedGross}];
    if(employerMinor>0)lines.push({accountCode:'5610',debit:employerMinor/scale});
    lines.push({accountCode:cashAccountCode,credit:(grossMinor-deductionsMinor)/scale});
    if(deductionsMinor>0)lines.push({accountCode:'2160',credit:deductionsMinor/scale});
    if(employerMinor>0)lines.push({accountCode:'2170',credit:employerMinor/scale});
  } else if (type === 'payroll-settlement') {
    const employeeMinor=transaction.employeeDeductionPayment==null||transaction.employeeDeductionPayment===''?0:toMinorUnits(transaction.employeeDeductionPayment,currency);
    const employerMinor=transaction.employerContributionPayment==null||transaction.employerContributionPayment===''?0:toMinorUnits(transaction.employerContributionPayment,currency);
    if(!reference)throw new Error('Enter the payroll period reference for this statutory remittance.');
    if(employeeMinor+employerMinor!==grossMinor)throw new Error('The remittance total must equal employee deductions plus employer contributions.');
    if(employeeMinor+employerMinor<=0)throw new Error('Enter a positive payroll statutory remittance amount.');
    sourceType='payroll_statutory_payment';
    description='Payroll statutory remittance · '+party+' · '+reference;
    lines=[];
    if(employeeMinor>0)lines.push({accountCode:'2160',debit:employeeMinor/scale});
    if(employerMinor>0)lines.push({accountCode:'2170',debit:employerMinor/scale});
    lines.push({accountCode:cashAccountCode,credit:normalizedGross});
  } else if (type === 'received') {
    sourceType = 'customer_receipt';
    description = 'Customer receipt · ' + party + (tdsMinor > 0 && tdsSection ? ' · TDS ' + tdsSection : '') + (reference ? ' · ' + reference : '');
    lines = [{accountCode:cashAccountCode,debit:(grossMinor-tdsMinor)/scale},...(tdsMinor>0?[{accountCode:'1450',debit:tdsMinor/scale}]:[]),{accountCode:'1100',credit:normalizedGross}];
  } else if (type === 'paid') {
    sourceType = 'supplier_payment';
    description = 'Supplier payment · ' + party + (tdsMinor > 0 && tdsSection ? ' · TDS ' + tdsSection : '') + (reference ? ' · ' + reference : '');
    lines = [{accountCode:'2000',debit:normalizedGross},{accountCode:cashAccountCode,credit:(grossMinor-tdsMinor)/scale},...(tdsMinor>0?[{accountCode:'2150',credit:tdsMinor/scale}]:[])];
  } else if (type === 'tax-paid') {
    sourceType = 'tax_payment';
    description = 'Tax payment · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:'2100',debit:normalizedGross},{accountCode:cashAccountCode,credit:normalizedGross}];
  } else if (type === 'tds-paid') {
    sourceType = 'tds_payment';
    description = 'TDS deposited · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:'2150',debit:normalizedGross},{accountCode:cashAccountCode,credit:normalizedGross}];
  } else if (type === 'gst-paid') {
    sourceType = 'gst_payment';
    description = 'GST liability settled · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:gstOutputAccountCode,debit:normalizedGross}];
    if (gstCreditMinor > 0) lines.push({accountCode:gstInputAccountCode,credit:gstCreditMinor/scale});
    if (grossMinor-gstCreditMinor > 0) lines.push({accountCode:cashAccountCode,credit:(grossMinor-gstCreditMinor)/scale});
  } else if (type === 'supplier-advance') {
    sourceType = 'supplier_advance';
    description = 'Supplier advance paid · ' + party + (reference ? ' · ' + reference : '');
    if (!reference) throw new Error('A unique supplier advance reference is required.');
    lines = [{accountCode:'1300',debit:normalizedGross},{accountCode:cashAccountCode,credit:normalizedGross}];
  } else if (type === 'advance') {
    if (!reference) throw new Error('A unique customer advance reference is required.');
    sourceType = 'customer_advance';
    description = 'Customer advance · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:cashAccountCode,debit:normalizedGross},{accountCode:'2200',credit:normalizedGross}];
  } else if (type === 'investor' || type === 'capital') {
    sourceType = type === 'investor' ? 'investor_funding' : 'owner_contribution';
    description = (type === 'investor' ? 'Investor funding · ' : 'Owner capital · ') + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:cashAccountCode,debit:normalizedGross},{accountCode:type==='investor'?'3200':'3000',credit:normalizedGross}];
  } else if (type === 'loan-in') {
    sourceType = 'loan_received';
    description = 'Loan received · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:cashAccountCode,debit:normalizedGross},{accountCode:'2300',credit:normalizedGross}];
  } else if (type === 'loan-out') {
    sourceType = 'loan_repayment';
    description = 'Loan principal repaid · ' + party + (reference ? ' · ' + reference : '');
    const interestMinor=interestAmount===0?0:toMinorUnits(interestAmount,currency);
    if(interestMinor>=grossMinor) throw new Error('Loan interest must be less than the total repayment so that principal remains positive.');
    lines=[{accountCode:'2300',debit:(grossMinor-interestMinor)/scale}];
    if(interestMinor>0) lines.push({accountCode:'5500',debit:interestMinor/scale});
    lines.push({accountCode:cashAccountCode,credit:normalizedGross});
  } else if (type === 'income') {
    sourceType = 'other_income_receipt';
    description = 'Other income received · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:cashAccountCode,debit:normalizedGross},{accountCode:'4100',credit:normalizedGross}];
  } else if (type === 'asset-buy') {
    sourceType = 'fixed_asset_purchase';
    description = 'Fixed asset purchase · ' + party + (reference ? ' · ' + reference : '');
    lines = [{accountCode:'1500',debit:normalizedGross},{accountCode:cashAccountCode,credit:normalizedGross}];
  } else if (type === 'refund-out') {
    sourceType='customer_refund';
    description='Customer refund paid · '+party+(reference?' · '+reference:'');
    lines=[{accountCode:'4050',debit:netAmount}];
    if(taxMinor>0) lines.push(...gstLines(taxMinor,'debit',gstType,'output'));
    lines.push({accountCode:cashAccountCode,credit:normalizedGross});
  } else if (type === 'refund-in') {
    const refundAccountCode=String(transaction.refundAccountCode||'');
    if (!['5000','5100','1200','1500'].includes(refundAccountCode)) throw new Error('Choose the original expense, inventory or fixed-asset account being refunded.');
    if(!['recoverable','nonrecoverable'].includes(taxTreatment)) throw new Error('Choose the original supplier tax treatment for this refund.');
    sourceType='supplier_refund';
    description='Supplier refund received · '+party+(reference?' · '+reference:'');
    lines=[{accountCode:cashAccountCode,debit:normalizedGross}];
    if(taxMinor>0 && taxTreatment==='recoverable') {
      lines.push({accountCode:refundAccountCode,credit:netAmount});
      lines.push(...gstLines(taxMinor,'credit',gstType,'input'));
    } else {
      lines.push({accountCode:refundAccountCode,credit:normalizedGross});
    }
  } else if (type === 'investment') {
    sourceType='investment_purchase';
    description='Investment or fixed deposit placed · '+party+(reference?' · '+reference:'');
    lines=[{accountCode:'1600',debit:normalizedGross},{accountCode:cashAccountCode,credit:normalizedGross}];
  } else if (type === 'asset-sale') {
    const costMinor=toMinorUnits(transaction.assetCost,currency);
    const accumulatedMinor=transaction.accumulatedDepreciation==null||transaction.accumulatedDepreciation===''?0:toMinorUnits(transaction.accumulatedDepreciation,currency);
    if(accumulatedMinor>costMinor) throw new Error('Accumulated depreciation cannot exceed the original asset cost.');
    const netProceedsMinor=grossMinor-taxMinor;
    const bookMinor=costMinor-accumulatedMinor;
    sourceType='fixed_asset_disposal';
    description='Fixed asset sale · '+party+(reference?' · '+reference:'');
    lines=[{accountCode:cashAccountCode,debit:normalizedGross}];
    if(accumulatedMinor>0) lines.push({accountCode:'1590',debit:accumulatedMinor/scale});
    lines.push({accountCode:'1500',credit:costMinor/scale});
    if(taxMinor>0) lines.push(...gstLines(taxMinor,'credit',gstType,'output'));
    if(netProceedsMinor>bookMinor) lines.push({accountCode:'4200',credit:(netProceedsMinor-bookMinor)/scale});
    else if(netProceedsMinor<bookMinor) lines.push({accountCode:'5400',debit:(bookMinor-netProceedsMinor)/scale});
  } else if (type === 'transfer') {
    const from=String(transaction.fromAccountCode||''),to=String(transaction.toAccountCode||'');
    const allowed=['1000','1010','1020'];
    if(!allowed.includes(from)||!allowed.includes(to)||from===to) throw new Error('Choose two different cash or bank accounts for the transfer.');
    sourceType='cash_transfer';
    description='Internal cash / bank transfer · '+from+' to '+to+(reference?' · '+reference:'');
    lines=[{accountCode:to,debit:normalizedGross},{accountCode:from,credit:normalizedGross}];
  } else if (type === 'adjustment') {
    const offset=String(transaction.adjustmentAccountCode||''),direction=String(transaction.adjustmentDirection||''),reason=String(transaction.adjustmentReason||'').trim();
    const validOffsets=DEFAULT_CHART_OF_ACCOUNTS.map(account=>account.code).filter(code=>!['1000','1010','1020'].includes(code));
    if(!validOffsets.includes(offset)||!['increase','decrease'].includes(direction)||reason.length<5) throw new Error('Choose a valid offset account, adjustment direction and a reason of at least 5 characters.');
    sourceType='cash_balance_adjustment';
    description='Cash balance adjustment · '+reason;
    lines=direction==='increase'?[{accountCode:cashAccountCode,debit:normalizedGross},{accountCode:offset,credit:normalizedGross}]:[{accountCode:offset,debit:normalizedGross},{accountCode:cashAccountCode,credit:normalizedGross}];
  } else {
    throw new Error('This transaction type does not have an approved ledger mapping yet. No financial record can be posted safely.');
  }
  return validateJournalEntry({date,currency,...(fxMetadata||{}),sourceType,sourceId,description,counterparty:party,externalReference:reference,lines});
}
