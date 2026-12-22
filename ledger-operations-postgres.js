import crypto from 'node:crypto';
import { toMinorUnits, toSignedMinorUnits } from './ledger-engine.js';
import { publishBusinessEvent } from './business-event-engine.js';

export class LedgerOperationError extends Error {
  constructor(message,status=400) { super(message); this.name='LedgerOperationError'; this.status=status; }
}
const one=async(client,sql,values=[]) => (await client.query(sql,values)).rows[0]||null;
const many=async(client,sql,values=[]) => (await client.query(sql,values)).rows;
const num=value=>Number(value||0);
const reject=(message,status=400)=>{throw new LedgerOperationError(message,status)};
function validDate(value) {
  const date=String(value||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const parsed=new Date(date+'T00:00:00Z');
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
}

export async function postOpeningBalancesPostgres(db,{companyId,actorUserId,date,input}) {
  const company=await one(db,'SELECT base_currency FROM companies WHERE id=$1',[companyId]);
  if(!company)reject('Company ledger was not found.',404);
  if(!validDate(date))reject('Enter a valid opening balance date in YYYY-MM-DD format.');
  if(!Array.isArray(input)||input.length<2||input.length>100)reject('Enter between 2 and 100 opening balance account lines.');
  let debitTotal=0,creditTotal=0;
  const seen=new Set(),lines=[];
  for(const [index,line] of input.entries()) {
    const code=String(line?.accountCode||'').trim();
    if(seen.has(code))reject('Each account can appear only once in the opening balance entry. Combine its balance into one line.');
    seen.add(code);
    const account=await one(db,'SELECT code,account_type FROM ledger_accounts WHERE company_id=$1 AND code=$2 AND is_active=TRUE',[companyId,code]);
    if(!account)reject('Opening balance line '+(index+1)+' uses an inactive or unknown account.');
    if(['income','expense'].includes(account.account_type))reject('Opening balances must use balance-sheet accounts, not income or expense accounts.');
    const debit=line?.debit==null||line.debit===''?0:toMinorUnits(line.debit,company.base_currency);
    const credit=line?.credit==null||line.credit===''?0:toMinorUnits(line.credit,company.base_currency);
    if((debit>0)===(credit>0))reject('Each opening balance line must contain either a debit or a credit amount.');
    debitTotal+=debit;creditTotal+=credit;
    lines.push({accountCode:code,debitMinor:debit,creditMinor:credit,memo:String(line.memo||'Opening balance').slice(0,240)});
  }
  if(debitTotal<=0||debitTotal!==creditTotal)reject('Opening balances must balance exactly. Total debits must equal total credits.');
  const journalId=crypto.randomUUID();
  await db.transaction(async client=>{
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
    const existing=await one(client,'SELECT 1 FROM journal_entries WHERE company_id=$1 LIMIT 1',[companyId]);
    if(existing)reject('Opening balances can only be entered before any other ledger journal. Use a reviewed adjustment journal after bookkeeping has started.',409);
    await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
      VALUES($1,$2,$3,$4,'opening_balance',$5,'Verified opening balances',$6,$7)`,
      [journalId,companyId,date,company.base_currency,'opening-'+date,debitTotal,creditTotal]);
    for(const [index,line] of lines.entries())await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [journalId,companyId,index+1,line.accountCode,line.debitMinor,line.creditMinor,line.memo]);
    await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
      [companyId,actorUserId,'opening_balances_posted',journalId,JSON.stringify({date,currency:company.base_currency,lineCount:lines.length,totalDebitMinor:debitTotal,totalCreditMinor:creditTotal})]);
  });
  return {posted:true,journalId,date,currency:company.base_currency,totalDebitMinor:debitTotal,totalCreditMinor:creditTotal};
}

export async function reconcileBankPostgres(db,{companyId,actorUserId,accountCode,statementStart,statementEnd,statementClosingBalance,matchedEntries}) {
  if(!['1000','1010','1020'].includes(accountCode))reject('Select a supported cash or bank ledger account.');
  const company=await one(db,'SELECT base_currency FROM companies WHERE id=$1',[companyId]);
  if(!company)reject('Company ledger was not found.',404);
  if(!validDate(statementStart)||!validDate(statementEnd)||statementStart>statementEnd)reject('Enter a valid statement date range.');
  if(statementClosingBalance===null||statementClosingBalance===undefined||statementClosingBalance==='')reject('Enter a verified bank statement closing balance. A genuine zero balance is valid.');
  let statementClosing;try{statementClosing=toSignedMinorUnits(statementClosingBalance,company.base_currency)}catch(error){reject(error.message)}
  if(!Array.isArray(matchedEntries)||matchedEntries.length>500)reject('Provide the bank statement transactions matched to ledger entries (maximum 500).');
  const seen=new Set(),matched=[];
  for(const [index,item] of matchedEntries.entries()) {
    const journalId=String(item?.journalEntryId||'').trim();
    if(!journalId||seen.has(journalId))reject('Each matched ledger journal must be selected once.');
    seen.add(journalId);
    const row=await one(db,`SELECT e.id,e.entry_date,e.currency,COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor
      FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
      WHERE e.company_id=$1 AND e.id=$2 AND e.source_type<>\'opening_balance\' AND l.account_code=$3 GROUP BY e.id`,[companyId,journalId,accountCode]);
    const entryDate=row?.entry_date instanceof Date?row.entry_date.toISOString().slice(0,10):String(row?.entry_date||'').slice(0,10);
    if(!row||entryDate<statementStart||entryDate>statementEnd)reject('Matched journal '+(index+1)+' is not a transaction for this account within the statement period.');
    if(row.currency!==company.base_currency)reject('Bank statement and ledger currencies must match.');
    const signed=Number(item.statementAmount);
    if(!Number.isFinite(signed)||signed===0)reject('Each matched statement amount must be a non-zero signed amount (positive deposit, negative withdrawal).');
    const expected=Math.sign(signed)*toMinorUnits(Math.abs(signed),company.base_currency);
    if(expected!==num(row.net_minor))reject('Statement amount does not match the selected ledger transaction for '+journalId+'.');
    if(await one(db,'SELECT 1 FROM bank_reconciliation_lines WHERE company_id=$1 AND journal_entry_id=$2',[companyId,journalId]))reject('A selected ledger transaction has already been reconciled.');
    matched.push({journalId,amountMinor:expected});
  }
  const book=await one(db,'SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date<=$3',[companyId,accountCode,statementEnd]);
  const period=await one(db,'SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date BETWEEN $3 AND $4 AND e.source_type<>\'opening_balance\'',[companyId,accountCode,statementStart,statementEnd]);
  const bookClosing=num(book?.balance_minor),periodNet=num(period?.net_minor),matchedNet=matched.reduce((sum,item)=>sum+item.amountMinor,0);
  const outstandingNet=periodNet-matchedNet,adjustedStatement=statementClosing+outstandingNet,difference=adjustedStatement-bookClosing;
  let finalBookClosing=bookClosing,finalOutstandingNet=outstandingNet,finalDifference=difference;
  if(difference!==0)reject('The statement does not reconcile. Check unmatched bank statement lines, missing ledger entries, duplicate matches and the closing balance. Book closing: '+bookClosing+'. Adjusted statement: '+adjustedStatement+'. Difference: '+difference+'.');
  const reconciliationId=crypto.randomUUID();
  await db.transaction(async client=>{
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
    const latestBook=await one(client,'SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date<=$3',[companyId,accountCode,statementEnd]);
    const latestPeriod=await one(client,'SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=$1 AND l.account_code=$2 AND e.entry_date BETWEEN $3 AND $4 AND e.source_type<>\'opening_balance\'',[companyId,accountCode,statementStart,statementEnd]);
    finalBookClosing=num(latestBook?.balance_minor);
    finalOutstandingNet=num(latestPeriod?.net_minor)-matchedNet;
    finalDifference=statementClosing+finalOutstandingNet-finalBookClosing;
    if(finalDifference!==0)reject('The ledger changed while reconciliation was being prepared. Refresh and reconcile the current statement balance again.',409);
    for(const item of matched)if(await one(client,'SELECT 1 FROM bank_reconciliation_lines WHERE company_id=$1 AND journal_entry_id=$2',[companyId,item.journalId]))reject('A selected ledger transaction has already been reconciled.');
    await client.query(`INSERT INTO bank_reconciliations(id,company_id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status,reconciled_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,0,'reconciled',now())`,
      [reconciliationId,companyId,accountCode,statementStart,statementEnd,statementClosing,finalBookClosing]);
    for(const item of matched)await client.query('INSERT INTO bank_reconciliation_lines(reconciliation_id,company_id,journal_entry_id,statement_amount_minor) VALUES($1,$2,$3,$4)',
      [reconciliationId,companyId,item.journalId,item.amountMinor]);
    await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
      [companyId,actorUserId,'bank_reconciliation_completed',reconciliationId,JSON.stringify({accountCode,start:statementStart,end:statementEnd,statementClosingMinor:statementClosing,bookClosingMinor:finalBookClosing,matchedCount:matched.length,outstandingBookItemsMinor:finalOutstandingNet})]);
  });
  return {reconciled:true,reconciliationId,accountCode,statementClosingMinor:statementClosing,bookClosingMinor:finalBookClosing,outstandingBookItemsMinor:finalOutstandingNet,differenceMinor:finalDifference,matchedCount:matched.length};
}

export async function applyAdvancePostgres(db,{companyId,actorUserId,kind,party,advanceReference,invoiceReference,date,amount}) {
  const supplier=kind==='supplier';
  if(!['supplier','customer'].includes(kind))reject('Choose a supported advance type.');
  party=String(party||'').trim().toLowerCase();
  advanceReference=String(advanceReference||'').trim().toLowerCase();
  invoiceReference=String(invoiceReference||'').trim().toLowerCase();
  if(!party||!advanceReference||!invoiceReference)reject(supplier?'Supplier name, advance reference and supplier bill reference are required.':'Customer name, advance reference and sales invoice reference are required.');
  if(!validDate(date))reject('Enter a valid application date.');
  const company=await one(db,'SELECT base_currency FROM companies WHERE id=$1',[companyId]);
  if(!company)reject('Company ledger was not found.',404);
  const amountMinor=toMinorUnits(amount,company.base_currency);
  const advanceType=supplier?'supplier_advance':'customer_advance',invoiceType=supplier?'supplier_bill':'customer_invoice';
  const advance=await one(db,'SELECT journal_entry_id FROM ledger_references WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,advanceType,party,advanceReference]);
  const invoice=await one(db,'SELECT journal_entry_id FROM ledger_references WHERE company_id=$1 AND source_type=$2 AND party_key=$3 AND external_reference=$4',[companyId,invoiceType,party,invoiceReference]);
  if(!advance||!invoice)reject(supplier?'The matching supplier advance and supplier bill must both exist for this supplier.':'The matching customer advance and sales invoice must both exist for this customer.',404);
  const advanceAccount=supplier?'1300':'2200',invoiceAccount=supplier?'2000':'1100';
  const advanceSide=supplier?'debit_minor':'credit_minor',invoiceSide=supplier?'credit_minor':'debit_minor';
  const advanceTable=supplier?'ledger_supplier_advance_applications':'ledger_customer_advance_applications';
  const advanceColumn=supplier?'advance_journal_entry_id':'advance_journal_entry_id';
  const invoiceColumn=supplier?'bill_journal_entry_id':'invoice_journal_entry_id';
  const settlementType=supplier?'supplier_payment':'customer_receipt';
  const getBalances=async client=>{
    const advanceOriginal=await one(client,'SELECT COALESCE(SUM('+advanceSide+'),0) AS amount FROM journal_lines WHERE journal_entry_id=$1 AND company_id=$2 AND account_code=$3',[advance.journal_entry_id,companyId,advanceAccount]);
    const advanceApplied=await one(client,'SELECT COALESCE(SUM(amount_minor),0) AS amount FROM '+advanceTable+' WHERE company_id=$1 AND '+advanceColumn+'=$2',[companyId,advance.journal_entry_id]);
    const invoiceOriginal=await one(client,'SELECT COALESCE(SUM('+invoiceSide+'),0) AS amount FROM journal_lines WHERE journal_entry_id=$1 AND company_id=$2 AND account_code=$3',[invoice.journal_entry_id,companyId,invoiceAccount]);
    const invoiceSettled=await one(client,'SELECT COALESCE(SUM(CASE WHEN realized_fx_direction='legacy_unverified' THEN amount_minor ELSE COALESCE(carrying_amount_minor,amount_minor) END),0) AS amount FROM ledger_settlements WHERE company_id=$1 AND source_journal_entry_id=$2 AND settlement_type=$3',[companyId,invoice.journal_entry_id,settlementType]);
    const invoiceAdvanced=await one(client,'SELECT COALESCE(SUM(amount_minor),0) AS amount FROM '+advanceTable+' WHERE company_id=$1 AND '+invoiceColumn+'=$2',[companyId,invoice.journal_entry_id]);
    return {advanceOriginal:num(advanceOriginal?.amount),advanceApplied:num(advanceApplied?.amount),invoiceOriginal:num(invoiceOriginal?.amount),invoiceSettled:num(invoiceSettled?.amount),invoiceAdvanced:num(invoiceAdvanced?.amount)};
  };
  const initial=await getBalances(db);
  let finalBalances=initial;
  if(amountMinor>initial.advanceOriginal-initial.advanceApplied)reject('Application exceeds the unapplied '+(supplier?'supplier':'customer')+' advance balance.',409);
  if(amountMinor>initial.invoiceOriginal-initial.invoiceSettled-initial.invoiceAdvanced)reject('Application exceeds the outstanding '+(supplier?'supplier bill':'sales invoice')+' balance.',409);
  const journalId=crypto.randomUUID(),applicationId=crypto.randomUUID();
  await db.transaction(async client=>{
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
    await client.query('SELECT id FROM journal_entries WHERE id = ANY($1::text[]) FOR UPDATE',[[advance.journal_entry_id,invoice.journal_entry_id]]);
    const current=await getBalances(client);
    if(amountMinor>current.advanceOriginal-current.advanceApplied)reject('Application exceeds the remaining unapplied advance balance.',409);
    if(amountMinor>current.invoiceOriginal-current.invoiceSettled-current.invoiceAdvanced)reject('Application exceeds the outstanding invoice balance.',409);
    finalBalances=current;
    const sourceType=supplier?'supplier_advance_application':'customer_advance_application';
    const description=(supplier?'Supplier advance applied · ':'Customer advance applied · ')+party+' · '+advanceReference+' → '+invoiceReference;
    await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
      [journalId,companyId,date,company.base_currency,sourceType,applicationId,description,amountMinor]);
    const firstAccount=supplier?'2000':'2200',secondAccount=supplier?'1300':'1100';
    await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,1,$3,$4,0,$5)',
      [journalId,companyId,firstAccount,amountMinor,supplier?'Reduce supplier bill payable':'Recognise customer advance against earned invoice']);
    await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,2,$3,0,$4,$5)',
      [journalId,companyId,secondAccount,amountMinor,supplier?'Apply supplier advance':'Reduce customer receivable']);
    if(supplier)await client.query('INSERT INTO ledger_supplier_advance_applications(id,company_id,advance_journal_entry_id,bill_journal_entry_id,application_journal_entry_id,amount_minor) VALUES($1,$2,$3,$4,$5,$6)',
      [applicationId,companyId,advance.journal_entry_id,invoice.journal_entry_id,journalId,amountMinor]);
    else await client.query('INSERT INTO ledger_customer_advance_applications(id,company_id,advance_journal_entry_id,invoice_journal_entry_id,application_journal_entry_id,amount_minor) VALUES($1,$2,$3,$4,$5,$6)',
      [applicationId,companyId,advance.journal_entry_id,invoice.journal_entry_id,journalId,amountMinor]);
    await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
      [companyId,actorUserId,supplier?'supplier_advance_applied':'customer_advance_applied',journalId,JSON.stringify({party,advanceReference,invoiceReference,amountMinor,advanceJournalId:advance.journal_entry_id,invoiceJournalId:invoice.journal_entry_id})]);
  });
  return supplier
    ?{applied:true,journalId,amountMinor,remainingAdvanceMinor:finalBalances.advanceOriginal-finalBalances.advanceApplied-amountMinor,remainingBillMinor:finalBalances.invoiceOriginal-finalBalances.invoiceSettled-finalBalances.invoiceAdvanced-amountMinor}
    :{applied:true,journalId,amountMinor,remainingAdvanceMinor:finalBalances.advanceOriginal-finalBalances.advanceApplied-amountMinor,remainingInvoiceMinor:finalBalances.invoiceOriginal-finalBalances.invoiceSettled-finalBalances.invoiceAdvanced-amountMinor};
}

export async function postBankStatementLinePostgres(db,{companyId,actorUserId,lineId,counterAccountCode,cashAccountCode='1010',memo=''}) {
  const id=crypto.randomUUID();
  const result=await db.transaction(async client=>{
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
    const line=await one(client,`SELECT l.*,i.currency,i.status AS import_status,i.account_last4,i.bank_name
      FROM bank_statement_import_lines l JOIN bank_statement_imports i ON i.id=l.import_id AND i.company_id=l.company_id
      WHERE l.id=$1 AND l.company_id=$2 FOR UPDATE OF l,i`,[lineId,companyId]);
    if(!line)reject('Bank statement line was not found in this company.',404);
    if(line.status!=='pending_review')reject('Only an unmatched statement line can be posted. It may already be matched or processed.',409);
    if(line.import_status==='reconciled')reject('A reconciled bank statement cannot be changed. Create a reviewed adjustment instead.',409);
    const amount=BigInt(String(line.amount_minor||0));
    if(amount<=0n||amount>BigInt(Number.MAX_SAFE_INTEGER))reject('The statement line amount is invalid or exceeds safe posting precision.');
    const direction=String(line.direction||'');
    if(!['credit','debit'].includes(direction))reject('The statement line direction is invalid.');
    const accountCode=String(counterAccountCode||'').trim();
    if(!/^[0-9]{3,6}$/.test(accountCode)||['1000','1010','1020'].includes(accountCode))reject('Choose a valid non-cash counter-account.');
    const account=await one(client,'SELECT code,name,account_type FROM ledger_accounts WHERE company_id=$1 AND code=$2 AND is_active=TRUE',[companyId,accountCode]);
    if(!account)reject('The selected counter-account is inactive or does not belong to this company.');
    const company=await one(client,'SELECT base_currency FROM companies WHERE id=$1',[companyId]);
    const currency=String(line.currency||company?.base_currency||'').toUpperCase();
    if(!company||currency!==String(company.base_currency).toUpperCase())reject('The statement currency must match the company ledger currency before posting.');
    const lineDate=line.line_date instanceof Date?line.line_date.toISOString().slice(0,10):String(line.line_date||'').slice(0,10);
    if(!validDate(lineDate))reject('The statement line must have a valid transaction date.');
    const debitCash=direction==='credit';
    const total=amount.toString();
    const description=String(memo||line.description||'Bank statement transaction').trim().slice(0,240);
    const cashCode=String(cashAccountCode||'');
    if(!['1000','1010'].includes(cashCode))reject('Choose the bank account that owns this statement before posting.');
    const cashAccount=await one(client,'SELECT code FROM ledger_accounts WHERE company_id=$1 AND code=$2 AND is_active=TRUE',[companyId,cashCode]);
    if(!cashAccount)reject('The selected bank account is inactive or unavailable.');
    await client.query(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
      VALUES($1,$2,$3,$4,'bank_statement_line',$5,$6,$7,$7)`,
      [id,companyId,lineDate,currency,line.id,description,total]);
    const first=debitCash?{account:cashCode,debit:total,credit:'0'}:{account:accountCode,debit:total,credit:'0'};
    const second=debitCash?{account:accountCode,debit:'0',credit:total}:{account:cashCode,debit:'0',credit:total};
    await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,1,$3,$4,$5,$6)',
      [id,companyId,first.account,first.debit,first.credit,description]);
    await client.query('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES($1,$2,2,$3,$4,$5,$6)',
      [id,companyId,second.account,second.debit,second.credit,description]);
    const updated=await client.query(`UPDATE bank_statement_import_lines SET status='matched',matched_journal_id=$1,review_note=$2
      WHERE id=$3 AND company_id=$4 AND status='pending_review'`,[id,'Posted from bank statement after explicit account classification: '+accountCode,line.id,companyId]);
    if(updated.rowCount!==1)reject('The statement line changed during posting. Refresh and review it again.',409);
    await client.query('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES($1,$2,$3,$4,$5::jsonb)',
      [companyId,actorUserId,'bank_statement_line_posted',line.id,JSON.stringify({journalId:id,counterAccountCode:accountCode,counterAccountName:account.name,direction,amountMinor:total,currency,description})]);
    await publishBusinessEvent(client,{companyId,actorUserId,sourceType:'bank_statement_line',sourceId:line.id,journalId:id,date:lineDate,currency,amountMinor:Number(amount),party:line.description,reference:line.reference||'',transaction:{type:'bank_statement_line'}});
    return {posted:true,journalId:id,lineId:line.id,amountMinor:total,currency,counterAccountCode:accountCode,cashAccountCode:cashCode};
  });
  return result;
}
