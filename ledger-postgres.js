import crypto from 'node:crypto';
import { buildTransactionJournal, calculateSettlementFx } from './ledger-engine.js';
import { publishBusinessEvent } from './business-event-engine.js';
import { hashIdempotencyPayload, nextRecurringDate } from './finance-lifecycle.js';

const OUTPUT_GST_CODES=['2100','2110','2120','2130','2140'];
const INPUT_GST_CODES=['1400','1410','1420','1430','1440'];

export class LedgerPostingError extends Error {
  constructor(message,status=400) { super(message); this.name='LedgerPostingError'; this.status=status; }
}
const one=async(client,sql,values=[]) => (await client.query(sql,values)).rows[0]||null;
const many=async(client,sql,values=[]) => (await client.query(sql,values)).rows;
const num=value=>Number(value||0);
const reject=(message,status=409)=>{throw new LedgerPostingError(message,status)};
async function payrollOutstanding(client,companyId,party,reference) {
  const run=await one(client,`SELECT r.journal_entry_id,
      COALESCE(SUM(CASE WHEN l.account_code='2160' THEN l.credit_minor-l.debit_minor ELSE 0 END),0) AS employee_minor,
      COALESCE(SUM(CASE WHEN l.account_code='2170' THEN l.credit_minor-l.debit_minor ELSE 0 END),0) AS employer_minor
    FROM ledger_references r JOIN journal_lines l ON l.journal_entry_id=r.journal_entry_id AND l.company_id=r.company_id
    WHERE r.company_id=$1 AND r.source_type='payroll_run' AND r.party_key=$2 AND r.external_reference=$3
    GROUP BY r.journal_entry_id`,[companyId,party,reference]);
  if(!run)return null;
  const paid=await one(client,`SELECT COALESCE(SUM(tax_minor),0) AS employee_paid_minor,
      COALESCE(SUM(amount_minor-tax_minor),0) AS employer_paid_minor
    FROM ledger_movements WHERE company_id=$1 AND source_type='payroll_statutory_payment' AND party_key=$2 AND external_reference=$3`,
    [companyId,party,reference]);
  return {employeeMinor:Math.max(0,num(run.employee_minor)-num(paid?.employee_paid_minor)),
    employerMinor:Math.max(0,num(run.employer_minor)-num(paid?.employer_paid_minor))};
}
function validatePayrollRemittance(journal,outstanding) {
  if(!outstanding)reject('No posted payroll run with this period reference was found.');
  const employee=journal.lines.filter(line=>line.accountCode==='2160'&&line.debitMinor>0).reduce((sum,line)=>sum+line.debitMinor,0);
  const employer=journal.lines.filter(line=>line.accountCode==='2170'&&line.debitMinor>0).reduce((sum,line)=>sum+line.debitMinor,0);
  if(employee>outstanding.employeeMinor)reject('Employee deductions remitted exceed the unpaid amount for this payroll period.');
  if(employer>outstanding.employerMinor)reject('Employer contributions remitted exceed the unpaid amount for this payroll period.');
}

export async function postTransactionPostgres(db,{companyId,actorUserId,transaction,documentId=null,idempotencyKey=null}) {
  const requiresInvoiceEvidence=['sales','purchase'].includes(String(transaction?.type||''));
  const sourceTypeInput=String(transaction?.type||'');
  if(['sales','purchase','tax'].includes(sourceTypeInput)&&transaction?.status!=='pending')reject('Invoices, supplier bills and tax liabilities must be recorded as pending. Record the actual receipt or payment as a separate verified transaction.',400);
  if(!['sales','purchase','tax'].includes(sourceTypeInput)&&transaction?.status!=='completed')reject('Receipts, payments and other completed transactions must be verified and recorded as completed.',400);
  const company=await one(db,'SELECT base_currency FROM companies WHERE id=$1',[companyId]);
  if(!company)reject('Company ledger was not found.',404);
  const isOpenItem=['sales','purchase','tax'].includes(sourceTypeInput);
  const hasForecastReference=isOpenItem||sourceTypeInput==='payroll';
  const dueDate=hasForecastReference?String(transaction.dueDate||transaction.date||''):null;
  const expectedDate=hasForecastReference?String(transaction.expectedDate||transaction.dueDate||transaction.date||''):null;
  const validIsoDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  if(hasForecastReference&&(!validIsoDate(dueDate)||!validIsoDate(expectedDate)||dueDate<String(transaction.date||'')||expectedDate<String(transaction.date||'')))reject('Enter valid due and expected payment dates on or after the transaction date.',400);
  const journal=buildTransactionJournal(transaction,company.base_currency);
  const loanInstallment=transaction?.loanInstallment&&typeof transaction.loanInstallment==='object'?transaction.loanInstallment:null;
  const recurringSchedule=transaction?.recurringSchedule&&typeof transaction.recurringSchedule==='object'?transaction.recurringSchedule:null;
  const safeIdempotencyKey=idempotencyKey==null?'':String(idempotencyKey).trim();
  if(safeIdempotencyKey.length>160)reject('Idempotency-Key must be 160 characters or fewer.',400);
  const requestHash=hashIdempotencyPayload({transaction,documentId});
  const party=journal.counterparty.toLowerCase(),reference=journal.externalReference.toLowerCase();
  const cashOutTypes=['supplier_advance','supplier_payment','tax_payment','tds_payment','gst_payment','loan_repayment','fixed_asset_purchase','investment_purchase','customer_refund','payroll_run','payroll_statutory_payment'];
  const needsSourceBalance=cashOutTypes.includes(journal.sourceType)||journal.sourceType==='cash_transfer'||(journal.sourceType==='cash_balance_adjustment'&&transaction.adjustmentDirection==='decrease');
  let sourceAccount=null,cashRequiredMinor=0;
  if(needsSourceBalance) {
    sourceAccount=journal.sourceType==='cash_transfer'?String(transaction.fromAccountCode||''):String(transaction.cashAccountCode||'1000');
    cashRequiredMinor=journal.lines.filter(line=>line.accountCode===sourceAccount).reduce((sum,line)=>sum+line.creditMinor,0);
  }
  if(journal.sourceType==='gst_payment') {
    const outputLine=journal.lines.find(line=>OUTPUT_GST_CODES.slice(1).includes(line.accountCode)&&line.debitMinor>0);
    const inputLine=journal.lines.find(line=>INPUT_GST_CODES.includes(line.accountCode)&&line.creditMinor>0);
    const outputAvailable=outputLine?await one(db,'SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,outputLine.accountCode]):null;
    if(!outputLine||num(outputAvailable?.balance_minor)<outputLine.debitMinor)reject('The GST settlement exceeds the recorded balance in the selected output GST liability account.');
    if(inputLine) {
      const inputAvailable=await one(db,'SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,inputLine.accountCode]);
      if(num(inputAvailable?.balance_minor)<inputLine.creditMinor)reject('The GST input tax credit applied exceeds the available balance in the selected input GST account.');
    }
  }
  if(journal.sourceType==='tds_payment') {
    const required=journal.lines.filter(line=>line.accountCode==='2150').reduce((sum,line)=>sum+line.debitMinor,0);
    const available=await one(db,'SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,'2150']);
    if(num(available?.balance_minor)<required)reject('The TDS deposit exceeds the recorded TDS withholding liability. Record the supplier payment with TDS withheld first.');
  }
  if(journal.sourceType==='tax_payment') {
    const required=journal.lines.filter(line=>line.accountCode==='2100').reduce((sum,line)=>sum+line.debitMinor,0);
    const available=await one(db,'SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,'2100']);
    if(num(available?.balance_minor)<required)reject('The tax payment exceeds the recorded general tax liability.');
  }

  if(journal.sourceType==='payroll_statutory_payment') {
    if(!reference)reject('Enter the original payroll period reference for this remittance.',400);
    validatePayrollRemittance(journal,await payrollOutstanding(db,companyId,party,reference));
  }

  let refundContext=null;
  if(['customer_refund','supplier_refund'].includes(journal.sourceType)) {
    if(!reference)reject('A refund must reference the original invoice or supplier bill.');
    const originalType=journal.sourceType==='customer_refund'?'customer_invoice':'supplier_bill';
    const original=await one(db,'SELECT journal_entry_id FROM ledger_references WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,originalType,party,reference]);
    if(!original)reject('No original invoice or supplier bill with this party and reference exists in the ledger.');
    const originalLines=await many(db,'SELECT account_code,debit_minor,credit_minor FROM journal_lines WHERE journal_entry_id=$1 AND company_id=$2',[original.journal_entry_id,companyId]);
    const originalGross=journal.sourceType==='customer_refund'
      ?originalLines.filter(line=>line.account_code==='1100').reduce((n,line)=>n+num(line.debit_minor),0)
      :originalLines.filter(line=>line.account_code==='2000').reduce((n,line)=>n+num(line.credit_minor),0);
    const settled=await one(db,'SELECT COALESCE(SUM(amount_minor),0) AS amount_minor FROM ledger_settlements WHERE company_id=$1 AND source_journal_entry_id=$2',[companyId,original.journal_entry_id]);
    const cashSql=journal.sourceType==='customer_refund'
      ?`SELECT COALESCE(SUM(l.debit_minor),0) AS amount_minor FROM ledger_settlements s JOIN journal_lines l ON l.journal_entry_id=s.settlement_journal_entry_id AND l.company_id=s.company_id WHERE s.company_id=$1 AND s.source_journal_entry_id=$2 AND s.settlement_type='customer_receipt' AND l.account_code IN ('1000','1010','1020')`
      :`SELECT COALESCE(SUM(l.credit_minor),0) AS amount_minor FROM ledger_settlements s JOIN journal_lines l ON l.journal_entry_id=s.settlement_journal_entry_id AND l.company_id=s.company_id WHERE s.company_id=$1 AND s.source_journal_entry_id=$2 AND s.settlement_type='supplier_payment' AND l.account_code IN ('1000','1010','1020')`;
    const cash=await one(db,cashSql,[companyId,original.journal_entry_id]);
    const prior=await one(db,'SELECT COALESCE(SUM(amount_minor),0) AS amount_minor,COALESCE(SUM(tax_minor),0) AS tax_minor FROM ledger_movements WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,journal.sourceType,party,reference]);
    const noteAdjustments=await one(db,`SELECT
      COALESCE(SUM(CASE WHEN (direction='customer' AND note_type='credit') OR (direction='supplier' AND note_type='debit') THEN amount_minor ELSE 0 END),0) AS amount_minor,
      COALESCE(SUM(CASE WHEN (direction='customer' AND note_type='credit') OR (direction='supplier' AND note_type='debit') THEN tax_minor ELSE 0 END),0) AS tax_minor
      FROM finance_credit_debit_notes WHERE company_id=$1 AND original_journal_id=$2 AND status IN ('posted','refunded') AND ($3::text IS NULL OR id<>$3)`,
      [companyId,original.journal_entry_id,transaction.creditDebitNoteId||null]);
    const refundGross=journal.totalDebitMinor;
    if(refundGross>originalGross-num(prior?.amount_minor)-num(noteAdjustments?.amount_minor))reject('The refund exceeds the remaining original invoice or bill value after linked credit/debit notes.');
    if(refundGross>num(cash?.amount_minor)-num(prior?.amount_minor))reject('The refund exceeds the cash actually received from the customer or the net cash actually paid to the supplier.');
    const refundTaxLines=journal.lines.filter(line=>journal.sourceType==='customer_refund'?OUTPUT_GST_CODES.includes(line.accountCode)&&line.debitMinor>0:INPUT_GST_CODES.includes(line.accountCode)&&line.creditMinor>0);
    const originalTaxLines=originalLines.filter(line=>journal.sourceType==='customer_refund'?OUTPUT_GST_CODES.includes(line.account_code)&&num(line.credit_minor)>0:INPUT_GST_CODES.includes(line.account_code)&&num(line.debit_minor)>0);
    const originalTaxCodes=new Set(originalTaxLines.map(line=>line.account_code));
    if(refundTaxLines.some(line=>!originalTaxCodes.has(line.accountCode)))reject('The refund GST treatment does not match the original invoice or bill tax accounts.');
    const originalTaxMinor=originalTaxLines.reduce((n,line)=>n+(journal.sourceType==='customer_refund'?num(line.credit_minor):num(line.debit_minor)),0);
    const refundTaxMinor=refundTaxLines.reduce((n,line)=>n+(journal.sourceType==='customer_refund'?line.debitMinor:line.creditMinor),0);
    if(refundTaxMinor>originalTaxMinor-num(prior?.tax_minor)-num(noteAdjustments?.tax_minor))reject('The tax reversal exceeds the original tax amount remaining after linked notes and refunds.');
    const originalPurchaseAccount=journal.sourceType==='supplier_refund'?originalLines.find(line=>['5100','1200','1500'].includes(line.account_code)&&num(line.debit_minor)>0)?.account_code:null;
    if(journal.sourceType==='supplier_refund'&&(!originalPurchaseAccount||transaction.refundAccountCode!==originalPurchaseAccount))reject('The supplier refund must reverse the same expense, inventory or asset account as the original bill.');
    refundContext={originalJournalId:original.journal_entry_id,originalTaxCodes:[...originalTaxCodes],originalPurchaseAccount,refundTaxMinor,linkedNoteId:transaction.creditDebitNoteId?String(transaction.creditDebitNoteId):null};
  }

  if(journal.sourceType==='loan_repayment') {
    const principal=journal.lines.filter(line=>line.accountCode==='2300'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0);
    const movement=await one(db,'SELECT COALESCE(SUM(CASE WHEN source_type=$1 THEN amount_minor ELSE -amount_minor END),0) AS principal_minor FROM ledger_movements WHERE company_id=$2 AND party_key=$3 AND external_reference=$4 AND source_type IN ($1,$5)',['loan_received',companyId,party,reference,'loan_repayment']);
    if(principal>num(movement?.principal_minor))reject('The loan principal repayment exceeds the amount of principal recorded as received from this lender.');
  }

  if(journal.externalReference&&['customer_invoice','supplier_bill','tax_liability','supplier_advance','customer_advance','payroll_run'].includes(journal.sourceType)) {
    const duplicate=await one(db,'SELECT journal_entry_id FROM ledger_references WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,journal.sourceType,party,reference]);
    if(duplicate)reject('An invoice or supplier bill with this reference is already recorded for this party.',409);
  }
  const existing=await one(db,'SELECT id FROM journal_entries WHERE company_id=$1 AND source_type=$2 AND source_id=$3',[companyId,journal.sourceType,journal.sourceId]);
  if(existing)reject('This transaction has already been posted to the ledger.',409);

  const settlementConfig={
    customer_receipt:{sourceType:'customer_invoice',accountCode:'1100',side:'debit',settlementSide:'credit'},
    supplier_payment:{sourceType:'supplier_bill',accountCode:'2000',side:'credit',settlementSide:'debit'},
    tax_payment:{sourceType:'tax_liability',accountCode:'2100',side:'credit',settlementSide:'debit'}
  }[journal.sourceType];
  let settlementSource=null,settlementAmountMinor=0,settlementFx=null;
  if(settlementConfig) {
    if(!reference)reject('Enter the exact original invoice, bill or tax-liability reference. Settlement without a source reference is not permitted.',400);
    settlementSource=await one(db,`SELECT r.journal_entry_id,r.transaction_currency,r.foreign_amount_minor,
        COALESCE(SUM(l.${settlementConfig.side}_minor),0) AS original_minor
      FROM ledger_references r JOIN journal_lines l ON l.journal_entry_id=r.journal_entry_id AND l.company_id=r.company_id AND l.account_code=$1
      WHERE r.company_id=$2 AND r.source_type=$3 AND r.party_key=$4 AND r.external_reference=$5
      GROUP BY r.journal_entry_id,r.transaction_currency,r.foreign_amount_minor`,[settlementConfig.accountCode,companyId,settlementConfig.sourceType,party,reference]);
    if(!settlementSource)reject('No matching posted original invoice, bill or tax liability was found for this party and reference.');
    settlementSource.original_minor=num(settlementSource.original_minor);
    settlementAmountMinor=journal.lines.filter(line=>line.accountCode===settlementConfig.accountCode).reduce((sum,line)=>sum+line[settlementConfig.settlementSide+'Minor'],0);
    const prior=await one(db,`SELECT COALESCE(SUM(amount_minor),0) AS base_settled_minor,
        COALESCE(SUM(foreign_amount_minor),0) AS foreign_settled_minor,
        COALESCE(SUM(carrying_amount_minor),0) AS carrying_settled_minor,
        COUNT(*) FILTER (WHERE realized_fx_direction='legacy_unverified') AS legacy_settlement_count
      FROM ledger_settlements WHERE company_id=$1 AND source_journal_entry_id=$2`,[companyId,settlementSource.journal_entry_id]);
    const sourceCurrency=String(settlementSource.transaction_currency||journal.currency).toUpperCase();
    try{
      settlementFx=calculateSettlementFx({
        settlementType:journal.sourceType,baseCurrency:journal.currency,sourceCurrency,
        settlementCurrency:journal.transactionCurrency,
        sourceForeignAmountMinor:settlementSource.foreign_amount_minor,
        sourceCarryingAmountMinor:settlementSource.original_minor,
        priorForeignSettledMinor:num(prior?.foreign_settled_minor),
        priorBaseSettledMinor:num(prior?.base_settled_minor),
        priorCarryingSettledMinor:num(prior?.carrying_settled_minor),
        priorLegacySettlementCount:num(prior?.legacy_settlement_count),
        settlementForeignAmountMinor:journal.foreignTotalMinor,
        settlementBaseAmountMinor:settlementAmountMinor
      });
    }catch(error){reject(error.message,409);}
    const settlementLine=journal.lines.find(line=>line.accountCode===settlementConfig.accountCode&&line[settlementConfig.settlementSide+'Minor']>0);
    if(!settlementLine)reject('The settlement journal does not contain the expected receivable or payable control line.');
    settlementLine[settlementConfig.settlementSide+'Minor']=settlementFx.carryingAmountMinor;
    if(settlementFx.realizedFxMinor>0)journal.lines.push({
      accountCode:settlementFx.fxAccountCode,
      debitMinor:settlementFx.fxDebitMinor,
      creditMinor:settlementFx.fxCreditMinor,
      memo:'Realized FX '+settlementFx.realizedFxDirection+' · '+sourceCurrency+' settlement'
    });
    journal.totalDebitMinor=journal.lines.reduce((sum,line)=>sum+line.debitMinor,0);
    journal.totalCreditMinor=journal.lines.reduce((sum,line)=>sum+line.creditMinor,0);
    if(journal.totalDebitMinor<=0||journal.totalDebitMinor!==journal.totalCreditMinor)reject('The realized FX settlement journal could not be balanced safely.',500);
  }

  const journalId=crypto.randomUUID();
  let transactionResult;
  try {
    transactionResult=await db.transaction(async client=>{
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
    if(safeIdempotencyKey){
      const inserted=await client.query(`INSERT INTO finance_idempotency_keys(company_id,operation,idempotency_key,request_hash,status)
        VALUES($1,'ledger.post_transaction',$2,$3,'processing') ON CONFLICT(company_id,operation,idempotency_key) DO NOTHING RETURNING idempotency_key`,
        [companyId,safeIdempotencyKey,requestHash]);
      const existingKey=await one(client,`SELECT request_hash,status,response_json FROM finance_idempotency_keys
        WHERE company_id=$1 AND operation='ledger.post_transaction' AND idempotency_key=$2 FOR UPDATE`,[companyId,safeIdempotencyKey]);
      if(!existingKey||existingKey.request_hash!==requestHash)reject('This Idempotency-Key was already used for a different request.',409);
      if(!inserted.rowCount){
        if(existingKey.status==='completed'&&existingKey.response_json){
          const cached=typeof existingKey.response_json==='string'?JSON.parse(existingKey.response_json):existingKey.response_json;
          return {...cached,idempotentReplay:true};
        }
        reject('An operation with this Idempotency-Key is already in progress or requires recovery.',409);
      }
    }
    if(needsSourceBalance){
      const currentBalance=await one(client,'SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,sourceAccount]);
      if(num(currentBalance?.balance_minor)<cashRequiredMinor)reject('The selected cash or bank account no longer has sufficient posted ledger balance. Another payment may have used the available funds; refresh the ledger and retry.',409);
    }
    const lockedPeriods=await many(client,`SELECT id,status FROM accounting_periods
      WHERE company_id=$1 AND start_date<=$2 AND end_date>=$2 AND status IN ('closing','closed') FOR UPDATE`,[companyId,journal.date]);
    if(lockedPeriods.length)reject('Posting is blocked because the transaction date belongs to an accounting period that is closing or closed.',409);
    let loanSettlementContext=null;
    if(journal.sourceType==='loan_repayment'&&loanInstallment){
      const loanId=String(loanInstallment.loanId||''),installmentNumber=Number(loanInstallment.installmentNumber);
      if(!loanId||!Number.isSafeInteger(installmentNumber)||installmentNumber<1)reject('Loan installment reference is invalid.',400);
      const loan=await one(client,'SELECT id,lender_name,reference,currency,outstanding_principal_minor,status FROM finance_loans WHERE id=$1 AND company_id=$2 FOR UPDATE',[loanId,companyId]);
      if(!loan||loan.status!=='active')reject('Active loan schedule was not found in this company.',409);
      if(String(loan.currency)!==journal.currency||String(loan.lender_name).toLowerCase()!==party||String(loan.reference).toLowerCase()!==reference)reject('Loan repayment details do not match the registered loan.',409);
      const installment=await one(client,'SELECT id,principal_due_minor,interest_due_minor,principal_paid_minor,interest_paid_minor,status FROM finance_loan_installments WHERE company_id=$1 AND loan_id=$2 AND installment_number=$3 FOR UPDATE',[companyId,loanId,installmentNumber]);
      if(!installment||!['scheduled','part_paid'].includes(installment.status))reject('The loan installment is missing or already settled.',409);
      const principalDue=num(installment.principal_due_minor)-num(installment.principal_paid_minor);
      const interestDue=num(installment.interest_due_minor)-num(installment.interest_paid_minor);
      const principalPosted=journal.lines.filter(line=>line.accountCode==='2300'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0);
      const interestPosted=journal.lines.filter(line=>line.accountCode==='5500'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0);
      if(principalDue<=0||interestDue<0||principalPosted!==principalDue||interestPosted!==interestDue)reject('The payment must exactly settle the remaining principal and interest of this installment.',409);
      if(principalPosted>num(loan.outstanding_principal_minor))reject('Loan installment principal exceeds the registered outstanding loan balance.',409);
      loanSettlementContext={loanId,installmentId:installment.id,installmentNumber,principalPosted,interestPosted,remainingPrincipal:num(loan.outstanding_principal_minor)-principalPosted};
    }
    if(refundContext?.linkedNoteId){
      const note=await one(client,'SELECT id,direction,note_type,amount_minor,tax_minor,original_journal_id,status,refund_journal_id FROM finance_credit_debit_notes WHERE id=$1 AND company_id=$2 FOR UPDATE',[refundContext.linkedNoteId,companyId]);
      const expectedDirection=journal.sourceType==='customer_refund'?'customer':'supplier',expectedType=journal.sourceType==='customer_refund'?'credit':'debit';
      if(!note||note.status!=='posted'||note.refund_journal_id||note.original_journal_id!==refundContext.originalJournalId||note.direction!==expectedDirection||note.note_type!==expectedType)reject('The linked credit/debit note is not eligible for this refund.',409);
      if(journal.totalDebitMinor!==num(note.amount_minor)||refundContext.refundTaxMinor!==num(note.tax_minor))reject('A linked note refund must exactly match the remaining note amount and tax.',409);
      refundContext.noteId=note.id;
    }
    let recurringContext=null;
    if(recurringSchedule){
      const scheduleId=String(recurringSchedule.scheduleId||''),scheduledDate=String(recurringSchedule.scheduledDate||'');
      if(!scheduleId||!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate))reject('Recurring document schedule reference is invalid.',400);
      const schedule=await one(client,'SELECT id,document_type,frequency,interval_count,next_run_date,end_date,status,template_json FROM recurring_finance_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[scheduleId,companyId]);
      if(!schedule||schedule.status!=='active')reject('Recurring document schedule is not active in this company.',409);
      const nextRun=schedule.next_run_date instanceof Date?schedule.next_run_date.toISOString().slice(0,10):String(schedule.next_run_date).slice(0,10);
      if(nextRun!==scheduledDate||scheduledDate>new Date().toISOString().slice(0,10))reject('Recurring schedule is no longer due for this date.',409);
      const expectedType=schedule.document_type==='customer_invoice'?'customer_invoice':'supplier_bill';
      if(journal.sourceType!==expectedType)reject('Recurring document type does not match the generated ledger transaction.',409);
      const existingRun=await one(client,'SELECT id FROM recurring_finance_document_runs WHERE company_id=$1 AND schedule_id=$2 AND scheduled_date=$3',[companyId,scheduleId,scheduledDate]);
      if(existingRun)reject('This recurring document has already been generated for the scheduled date.',409);
      if(journal.sourceId!=='recurring:'+scheduleId+':'+scheduledDate)reject('Recurring generated document ID does not match its schedule.',409);
      recurringContext={scheduleId,scheduledDate,frequency:schedule.frequency,intervalCount:Number(schedule.interval_count),endDate:schedule.end_date};
    }
    let linkedDocument=null;
    if(requiresInvoiceEvidence&&!documentId)reject('Upload the exact original invoice or supplier bill, complete document extraction and approval, and link it before posting. No journal was created.',400);
    if(documentId) {
      linkedDocument=await one(client,'SELECT id,review_status,posted_journal_id,extraction_status,extraction_json FROM company_documents WHERE id=$1 AND company_id=$2 FOR UPDATE',[String(documentId),companyId]);
      if(!linkedDocument)reject('The source document was not found in this company workspace.',404);
      if(linkedDocument.review_status!=='approved')reject('The original source document must be reviewed and explicitly approved before its transaction can be posted.',403);
      if(linkedDocument.posted_journal_id)reject('This source document has already been posted to the ledger.',409);
      const expectedDocumentType=sourceTypeInput==='sales'?'sales_invoice':sourceTypeInput==='purchase'?'supplier_bill':null;
      let extractedDocument=null;
      try{extractedDocument=typeof linkedDocument.extraction_json==='string'?JSON.parse(linkedDocument.extraction_json):linkedDocument.extraction_json;}catch{}
      if(requiresInvoiceEvidence) {
        if(!expectedDocumentType||extractedDocument?.document_type!==expectedDocumentType)reject('The approved source document type does not match this sales invoice or supplier bill. No journal was posted.',409);
        const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
        const mismatches=[
          ['party',normalize(extractedDocument.party_name),normalize(transaction.party)],
          ['invoice/bill number',normalize(extractedDocument.document_number),normalize(transaction.reference)],
          ['date',String(extractedDocument.document_date||''),String(transaction.date||'')]
        ].filter(([,source,entered])=>!source||!entered||source!==entered);
        const compareMoney=(field,entered)=>{
          const source=Number(extractedDocument[field]),value=Number(entered);
          if(extractedDocument[field]===null||extractedDocument[field]===undefined||extractedDocument[field]===''||!Number.isFinite(source)||!Number.isFinite(value)||Math.abs(Math.round(source*100)-Math.round(value*100))>1)mismatches.push([field,String(extractedDocument[field]??'not extracted'),String(entered??'not entered')]);
        };
        compareMoney('total_amount',transaction.amount);
        compareMoney('tax_amount',transaction.taxAmount||0);
        if(extractedDocument.currency&&transaction.currency&&String(extractedDocument.currency).toUpperCase()!==String(transaction.currency).toUpperCase())mismatches.push(['currency',String(extractedDocument.currency),String(transaction.currency)]);
        if(mismatches.length)reject('The entered invoice does not match the approved original document: '+mismatches.map(([field,source,entered])=>field+' (document: '+source+'; entered: '+entered+')').join('; ')+'. Correct the values before posting.',409);
      } else if(!expectedDocumentType||extractedDocument?.document_type!==expectedDocumentType) {
        reject('The approved source document type does not match this sales invoice or supplier bill. No journal was posted.',409);
      }
    }
    if(journal.sourceType==='payroll_statutory_payment') {
      validatePayrollRemittance(journal,await payrollOutstanding(client,companyId,party,reference));
    }
    if(refundContext) {
      const originalLines=await many(client,'SELECT account_code,debit_minor,credit_minor FROM journal_lines WHERE journal_entry_id=$1 AND company_id=$2',[refundContext.originalJournalId,companyId]);
      const originalGross=journal.sourceType==='customer_refund'
        ?originalLines.filter(line=>line.account_code==='1100').reduce((n,line)=>n+num(line.debit_minor),0)
        :originalLines.filter(line=>line.account_code==='2000').reduce((n,line)=>n+num(line.credit_minor),0);
      const cashSql=journal.sourceType==='customer_refund'
        ?`SELECT COALESCE(SUM(l.debit_minor),0) AS amount_minor FROM ledger_settlements s JOIN journal_lines l ON l.journal_entry_id=s.settlement_journal_entry_id AND l.company_id=s.company_id WHERE s.company_id=$1 AND s.source_journal_entry_id=$2 AND s.settlement_type='customer_receipt' AND l.account_code IN ('1000','1010','1020')`
        :`SELECT COALESCE(SUM(l.credit_minor),0) AS amount_minor FROM ledger_settlements s JOIN journal_lines l ON l.journal_entry_id=s.settlement_journal_entry_id AND l.company_id=s.company_id WHERE s.company_id=$1 AND s.source_journal_entry_id=$2 AND s.settlement_type='supplier_payment' AND l.account_code IN ('1000','1010','1020')`;
      const cash=await one(client,cashSql,[companyId,refundContext.originalJournalId]);
      const prior=await one(client,'SELECT COALESCE(SUM(amount_minor),0) AS amount_minor,COALESCE(SUM(tax_minor),0) AS tax_minor FROM ledger_movements WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,journal.sourceType,party,reference]);
      if(journal.totalDebitMinor>originalGross-num(prior?.amount_minor))reject('The refund exceeds the remaining original invoice or bill value.');
      if(journal.totalDebitMinor>num(cash?.amount_minor)-num(prior?.amount_minor))reject('The refund exceeds the cash actually received from the customer or the net cash actually paid to the supplier.');
      const refundTaxLines=journal.lines.filter(line=>journal.sourceType==='customer_refund'?OUTPUT_GST_CODES.includes(line.accountCode)&&line.debitMinor>0:INPUT_GST_CODES.includes(line.accountCode)&&line.creditMinor>0);
      const originalTaxLines=originalLines.filter(line=>journal.sourceType==='customer_refund'?OUTPUT_GST_CODES.includes(line.account_code)&&num(line.credit_minor)>0:INPUT_GST_CODES.includes(line.account_code)&&num(line.debit_minor)>0);
      const originalTaxCodes=new Set(originalTaxLines.map(line=>line.account_code));
      if(refundTaxLines.some(line=>!originalTaxCodes.has(line.accountCode)))reject('The refund GST treatment does not match the original invoice or bill tax accounts.');
      const originalTaxMinor=originalTaxLines.reduce((n,line)=>n+(journal.sourceType==='customer_refund'?num(line.credit_minor):num(line.debit_minor)),0);
      const refundTaxMinor=refundTaxLines.reduce((n,line)=>n+(journal.sourceType==='customer_refund'?line.debitMinor:line.creditMinor),0);
      if(refundTaxMinor>originalTaxMinor-num(prior?.tax_minor))reject('The tax reversal exceeds the original tax amount remaining to be refunded.');
      if(journal.sourceType==='supplier_refund') {
        const originalPurchaseAccount=originalLines.find(line=>['5100','1200','1500'].includes(line.account_code)&&num(line.debit_minor)>0)?.account_code;
        if(!originalPurchaseAccount||transaction.refundAccountCode!==originalPurchaseAccount)reject('The supplier refund must reverse the same expense, inventory or asset account as the original bill.');
      }
    }
    if(needsSourceBalance) {
      const available=await one(client,'SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,sourceAccount]);
      if(num(available?.balance_minor)<cashRequiredMinor)reject('The selected cash or bank account no longer has sufficient posted ledger balance for this payment.');
    }
    if(journal.sourceType==='gst_payment') {
      const outputLine=journal.lines.find(line=>OUTPUT_GST_CODES.slice(1).includes(line.accountCode)&&line.debitMinor>0);
      const inputLine=journal.lines.find(line=>INPUT_GST_CODES.includes(line.accountCode)&&line.creditMinor>0);
      const outputAvailable=outputLine?await one(client,'SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,outputLine.accountCode]):null;
      if(!outputLine||num(outputAvailable?.balance_minor)<outputLine.debitMinor)reject('The GST liability balance changed before posting. Refresh and retry.');
      if(inputLine) {
        const inputAvailable=await one(client,'SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,inputLine.accountCode]);
        if(num(inputAvailable?.balance_minor)<inputLine.creditMinor)reject('The GST input credit balance changed before posting. Refresh and retry.');
      }
    }
    if(journal.sourceType==='tds_payment') {
      const required=journal.lines.filter(line=>line.accountCode==='2150').reduce((sum,line)=>sum+line.debitMinor,0);
      const available=await one(client,'SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,'2150']);
      if(num(available?.balance_minor)<required)reject('The TDS liability balance changed before posting. Refresh and retry.');
    }
    if(journal.sourceType==='tax_payment') {
      const required=journal.lines.filter(line=>line.accountCode==='2100').reduce((sum,line)=>sum+line.debitMinor,0);
      const available=await one(client,'SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=$1 AND account_code=$2',[companyId,'2100']);
      if(num(available?.balance_minor)<required)reject('The tax liability balance changed before posting. Refresh and retry.');
    }
    if(journal.sourceType==='loan_repayment') {
      const principal=journal.lines.filter(line=>line.accountCode==='2300'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0);
      const movement=await one(client,'SELECT COALESCE(SUM(CASE WHEN source_type=$1 THEN amount_minor ELSE -amount_minor END),0) AS principal_minor FROM ledger_movements WHERE company_id=$2 AND party_key=$3 AND external_reference=$4 AND source_type IN ($1,$5)',['loan_received',companyId,party,reference,'loan_repayment']);
      if(principal>num(movement?.principal_minor))reject('The loan principal balance changed before posting. Refresh and retry.');
    }
    const duplicate=await one(client,'SELECT id FROM journal_entries WHERE company_id=$1 AND source_type=$2 AND source_id=$3',[companyId,journal.sourceType,journal.sourceId]);
    if(duplicate)reject('This transaction has already been posted to the ledger.',409);
    if(journal.externalReference&&['customer_invoice','supplier_bill','tax_liability','supplier_advance','customer_advance'].includes(journal.sourceType)) {
      const ref=await one(client,'SELECT journal_entry_id FROM ledger_references WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,journal.sourceType,party,reference]);
      if(ref)reject('An invoice or supplier bill with this reference is already recorded for this party.',409);
    }
    if(settlementConfig&&!settlementSource) {
      settlementSource=await one(client,`SELECT r.journal_entry_id,COALESCE(SUM(l.${settlementConfig.side}_minor),0) AS original_minor
        FROM ledger_references r JOIN journal_lines l ON l.journal_entry_id=r.journal_entry_id AND l.company_id=r.company_id AND l.account_code=$1
        WHERE r.company_id=$2 AND r.source_type=$3 AND r.party_key=$4 AND r.external_reference=$5 GROUP BY r.journal_entry_id`,
        [settlementConfig.accountCode,companyId,settlementConfig.sourceType,party,reference]);
      if(!settlementSource)reject('No matching posted original invoice, bill or tax liability was found for this party and reference.');
      settlementSource.original_minor=num(settlementSource.original_minor);
      settlementAmountMinor=journal.lines.filter(line=>line.accountCode===settlementConfig.accountCode).reduce((sum,line)=>sum+line[settlementConfig.settlementSide+'Minor'],0);
    }
    if(settlementSource) {
      const current=await one(client,'SELECT COALESCE(SUM(amount_minor),0) AS amount_minor FROM ledger_settlements WHERE company_id=$1 AND source_journal_entry_id=$2',[companyId,settlementSource.journal_entry_id]);
      if(settlementAmountMinor<=0||num(current?.amount_minor)+settlementAmountMinor>settlementSource.original_minor)reject('The remaining balance changed before posting. Refresh and retry with the correct amount.');
    }
    await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor,
        transaction_currency,foreign_total_minor,exchange_rate,fx_rate_source,fx_rate_date,fx_rate_fetched_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [journalId,companyId,journal.date,journal.currency,journal.sourceType,journal.sourceId,journal.description,journal.totalDebitMinor,journal.totalCreditMinor,
        journal.transactionCurrency,journal.foreignTotalMinor,journal.exchangeRate,journal.fxRateSource,journal.fxRateDate,journal.fxRateFetchedAt]);
    if(journal.externalReference&&['customer_invoice','supplier_bill','tax_liability','supplier_advance','customer_advance'].includes(journal.sourceType)) {
      await client.query(`INSERT INTO ledger_references(company_id,source_type,party_key,external_reference,journal_entry_id,due_date,expected_date,
          transaction_currency,foreign_amount_minor,exchange_rate,fx_rate_source,fx_rate_date)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [companyId,journal.sourceType,party,reference,journalId,dueDate,expectedDate,journal.transactionCurrency,
          journal.foreignTotalMinor,journal.exchangeRate,journal.fxRateSource,journal.fxRateDate]);
    }
    for(const [index,line] of journal.lines.entries()) {
      await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [journalId,companyId,index+1,line.accountCode,line.debitMinor,line.creditMinor,line.memo]);
    }
    if(['customer_refund','supplier_refund','loan_received','loan_repayment','payroll_statutory_payment'].includes(journal.sourceType)) {
      const amountMinor=journal.sourceType==='loan_received'
        ?journal.lines.filter(line=>line.accountCode==='2300'&&line.creditMinor>0).reduce((n,line)=>n+line.creditMinor,0)
        :journal.sourceType==='loan_repayment'
          ?journal.lines.filter(line=>line.accountCode==='2300'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0)
          :journal.sourceType==='payroll_statutory_payment'
            ?journal.lines.filter(line=>['2160','2170'].includes(line.accountCode)&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0)
            :journal.totalDebitMinor;
      const taxMinor=journal.sourceType==='customer_refund'
        ?journal.lines.filter(line=>OUTPUT_GST_CODES.includes(line.accountCode)&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0)
        :journal.sourceType==='supplier_refund'
          ?journal.lines.filter(line=>INPUT_GST_CODES.includes(line.accountCode)&&line.creditMinor>0).reduce((n,line)=>n+line.creditMinor,0)
          :journal.sourceType==='payroll_statutory_payment'
            ?journal.lines.filter(line=>line.accountCode==='2160'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0)
            :0;
      await client.query('INSERT INTO ledger_movements(id,company_id,source_type,party_key,external_reference,amount_minor,tax_minor,journal_entry_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [crypto.randomUUID(),companyId,journal.sourceType,party,reference,amountMinor,taxMinor,journalId]);
    }
    if(settlementSource)await client.query(`INSERT INTO ledger_settlements(company_id,source_journal_entry_id,settlement_journal_entry_id,amount_minor,settlement_type,
        transaction_currency,foreign_amount_minor,carrying_amount_minor,settlement_exchange_rate,fx_rate_source,fx_rate_date,realized_fx_minor,realized_fx_direction)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [companyId,settlementSource.journal_entry_id,journalId,settlementAmountMinor,journal.sourceType,journal.transactionCurrency,
        journal.transactionCurrency===journal.currency?null:settlementFx.foreignAmountMinor,settlementFx.carryingAmountMinor,
        journal.exchangeRate,journal.fxRateSource,journal.fxRateDate,settlementFx.realizedFxMinor,settlementFx.realizedFxDirection]);

    if(recurringContext){
      await client.query('INSERT INTO recurring_finance_document_runs(id,company_id,schedule_id,scheduled_date,generated_journal_id) VALUES($1,$2,$3,$4,$5)',
        [crypto.randomUUID(),companyId,recurringContext.scheduleId,recurringContext.scheduledDate,journalId]);
      const nextDate=nextRecurringDate({date:recurringContext.scheduledDate,frequency:recurringContext.frequency,intervalCount:recurringContext.intervalCount});
      const endDate=recurringContext.endDate instanceof Date?recurringContext.endDate.toISOString().slice(0,10):recurringContext.endDate?String(recurringContext.endDate).slice(0,10):null;
      const status=endDate&&nextDate>endDate?'completed':'active';
      await client.query('UPDATE recurring_finance_documents SET last_generated_date=$1,next_run_date=$2,status=$3,updated_at=now() WHERE id=$4 AND company_id=$5',
        [recurringContext.scheduledDate,nextDate,status,recurringContext.scheduleId,companyId]);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [companyId,actorUserId,'recurring_finance_document_generated',recurringContext.scheduleId,JSON.stringify({scheduledDate:recurringContext.scheduledDate,journalId,nextRunDate:nextDate,status})]);
    }
    if(refundContext?.noteId){
      const linked=await client.query("UPDATE finance_credit_debit_notes SET refund_journal_id=$1,status='refunded' WHERE id=$2 AND company_id=$3 AND status='posted' AND refund_journal_id IS NULL",
        [journalId,refundContext.noteId,companyId]);
      if(!linked.rowCount)reject('The credit/debit note refund link changed before posting.',409);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [companyId,actorUserId,'credit_debit_note_refunded',refundContext.noteId,JSON.stringify({refundJournalId:journalId,originalJournalId:refundContext.originalJournalId})]);
    }
    if(loanSettlementContext){
      const installmentUpdate=await client.query(`UPDATE finance_loan_installments SET principal_paid_minor=principal_due_minor,interest_paid_minor=interest_due_minor,payment_journal_id=$1,status='paid'
        WHERE id=$2 AND company_id=$3 AND status IN ('scheduled','part_paid')`,[journalId,loanSettlementContext.installmentId,companyId]);
      if(!installmentUpdate.rowCount)reject('Loan installment changed before settlement was committed.',409);
      await client.query(`UPDATE finance_loans SET outstanding_principal_minor=$1,status=CASE WHEN $1=0 THEN 'repaid' ELSE 'active' END
        WHERE id=$2 AND company_id=$3`,[loanSettlementContext.remainingPrincipal,loanSettlementContext.loanId,companyId]);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [companyId,actorUserId,'loan_installment_settled',loanSettlementContext.installmentId,JSON.stringify({journalId,loanId:loanSettlementContext.loanId,installmentNumber:loanSettlementContext.installmentNumber,principalMinor:loanSettlementContext.principalPosted,interestMinor:loanSettlementContext.interestPosted})]);
    }
    await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
      [companyId,actorUserId,'journal_posted',journalId,JSON.stringify({sourceType:journal.sourceType,sourceId:journal.sourceId,date:journal.date,currency:journal.currency,totalDebitMinor:journal.totalDebitMinor,totalCreditMinor:journal.totalCreditMinor,externalReference:journal.externalReference||'',settlementFx:settlementFx?{sourceJournalEntryId:settlementSource.journal_entry_id,transactionCurrency:journal.transactionCurrency,foreignAmountMinor:settlementFx.foreignAmountMinor,settlementBaseAmountMinor:settlementAmountMinor,carryingAmountMinor:settlementFx.carryingAmountMinor,realizedFxMinor:settlementFx.realizedFxMinor,realizedFxDirection:settlementFx.realizedFxDirection}:null})]);
    await publishBusinessEvent(client,{companyId,actorUserId,sourceType:journal.sourceType,sourceId:journal.sourceId,journalId,date:journal.date,currency:journal.currency,amountMinor:journal.totalDebitMinor,party,reference,transaction});
    if(linkedDocument) {
      const linked=await client.query("UPDATE company_documents SET posted_journal_id=$1,updated_at=now() WHERE id=$2 AND company_id=$3 AND review_status='approved' AND posted_journal_id IS NULL",
        [journalId,linkedDocument.id,companyId]);
      if(!linked.rowCount)reject('The source document changed during posting. No journal was committed.',409);
      await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
        [companyId,actorUserId,'document_posted_to_ledger',linkedDocument.id,JSON.stringify({journalId,sourceType:journal.sourceType,sourceId:journal.sourceId})]);
    }
    const response={posted:true,journalId,sourceType:journal.sourceType,sourceId:journal.sourceId,totalDebitMinor:journal.totalDebitMinor,totalCreditMinor:journal.totalCreditMinor,currency:journal.currency};
    await client.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,verification_json,started_at,finished_at)
      VALUES($1,$2,'posting',$3,$4,'succeeded',1,$5::jsonb,now(),now())`,
      [crypto.randomUUID(),companyId,journalId,safeIdempotencyKey||null,JSON.stringify({verified:true,sourceType:journal.sourceType,sourceId:journal.sourceId,totalDebitMinor:journal.totalDebitMinor,totalCreditMinor:journal.totalCreditMinor})]);
    if(safeIdempotencyKey)await client.query(`UPDATE finance_idempotency_keys SET status='completed',response_json=$1::jsonb,resource_id=$2,completed_at=now()
      WHERE company_id=$3 AND operation='ledger.post_transaction' AND idempotency_key=$4`,
      [JSON.stringify(response),journalId,companyId,safeIdempotencyKey]);
    return response;
    });
  } catch(error) {
    try{
      await db.query(`INSERT INTO finance_recovery_operations(id,company_id,operation_type,resource_id,idempotency_key,status,attempt,error_code,error_summary,verification_json,started_at,finished_at)
        VALUES($1,$2,'posting',$3,$4,'failed',1,$5,$6,'{}'::jsonb,now(),now())`,
        [crypto.randomUUID(),companyId,String(transaction?.id||'').slice(0,160)||null,safeIdempotencyKey||null,String(error?.code||error?.status||'POSTING_FAILED').slice(0,80),String(error?.message||'Ledger posting failed.').slice(0,500)]);
    }catch(recoveryError){console.error('[Finance posting recovery record]',recoveryError?.message||recoveryError);}
    throw error;
  }
  return transactionResult;
}
