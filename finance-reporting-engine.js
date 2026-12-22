const CASH_ACCOUNTS = new Set(['1000','1010','1020']);

function validDate(value, label) {
  const date=String(value||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date) {
    throw new Error(label+' must be a valid YYYY-MM-DD date.');
  }
  return date;
}

function accountBalances(db, companyId, asOf, fromDate=null) {
  const params=fromDate?[companyId,fromDate,asOf]:[companyId,asOf];
  const dateFilter=fromDate?'e.entry_date BETWEEN ? AND ?':'e.entry_date <= ?';
  return db.prepare(`SELECT a.code,a.name,a.account_type,a.normal_balance,
      COALESCE(SUM(l.debit_minor),0) AS debit_minor,
      COALESCE(SUM(l.credit_minor),0) AS credit_minor
    FROM ledger_accounts a
    LEFT JOIN journal_entries e ON e.company_id=a.company_id AND ${dateFilter}
    LEFT JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code=a.code
    WHERE a.company_id=? AND a.is_active=1
    GROUP BY a.code,a.name,a.account_type,a.normal_balance
    ORDER BY a.code`).all(...(fromDate?[fromDate,asOf,companyId]:[asOf,companyId]));
}

function signedBalance(row) {
  return Number(row.debit_minor||0)-Number(row.credit_minor||0);
}

export function summarizeTaxAccounts(accounts=[]){
  const byCode=new Map((accounts||[]).map(row=>[String(row.code||row.accountCode),row]));
  const balance=(code,type)=>{
    const row=byCode.get(code);if(!row)return 0;
    const net=signedBalance(row);
    return type==='asset'?net:-net;
  };
  const sum=(codes,type)=>codes.reduce((total,code)=>total+balance(code,type),0);
  const gstInputCreditMinor=sum(['1400','1410','1420','1430','1440'],'asset');
  const gstOutputLiabilityMinor=sum(['2110','2120','2130','2140'],'liability');
  const tdsReceivableMinor=balance('1450','asset');
  const tdsPayableMinor=balance('2150','liability');
  const otherTaxLiabilityMinor=balance('2100','liability');
  return {asOfBasis:'Posted ledger balances as of the report date; this is a management summary, not a statutory return or filing.',
    gstInputCreditMinor,gstOutputLiabilityMinor,netGstPayableMinor:gstOutputLiabilityMinor-gstInputCreditMinor,
    tdsReceivableMinor,tdsPayableMinor,otherTaxLiabilityMinor,
    netTaxPositionMinor:gstOutputLiabilityMinor-gstInputCreditMinor+tdsPayableMinor+otherTaxLiabilityMinor-tdsReceivableMinor};
}

export function buildLedgerFinancialReport(db, companyId, options={}) {
  if (typeof db?.query === 'function') return buildLedgerFinancialReportPostgres(db,companyId,options);
  const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
  if(!company) throw new Error('Company ledger was not found.');
  const asOf=validDate(options.asOf||new Date().toISOString().slice(0,10),'Report as-of date');
  const from=validDate(options.from||asOf,'Report start date');
  const to=validDate(options.to||asOf,'Report end date');
  if(from>to) throw new Error('Report start date must not be after its end date.');

  const allAsOf=accountBalances(db,companyId,asOf);
  const period=accountBalances(db,companyId,to,from);
  const cumulative=accountBalances(db,companyId,asOf,'0001-01-01');
  const money=minor=>Number(minor||0);
  const pnl=period.filter(a=>['income','contra_income','expense'].includes(a.account_type)).map(a=>({
    accountCode:a.code,account:a.name,type:a.account_type,debitsMinor:money(a.debit_minor),creditsMinor:money(a.credit_minor),
    balanceMinor:a.account_type==='income'?money(a.credit_minor)-money(a.debit_minor):money(a.debit_minor)-money(a.credit_minor)
  }));
  const revenueMinor=pnl.filter(a=>a.type==='income').reduce((n,a)=>n+a.balanceMinor,0);
  const contraRevenueMinor=pnl.filter(a=>a.type==='contra_income').reduce((n,a)=>n+a.balanceMinor,0);
  const expensesMinor=pnl.filter(a=>a.type==='expense').reduce((n,a)=>n+a.balanceMinor,0);
  const netRevenueMinor=revenueMinor-contraRevenueMinor;
  const netProfitMinor=netRevenueMinor-expensesMinor;
  const cumulativeProfitMinor=cumulative.filter(a=>['income','contra_income','expense'].includes(a.account_type)).reduce((total,a)=>{
    const balance=a.account_type==='income'?money(a.credit_minor)-money(a.debit_minor):money(a.debit_minor)-money(a.credit_minor);
    return total+(a.account_type==='income'?balance:a.account_type==='contra_income'?-balance:-balance);
  },0);

  const balanceSheet=allAsOf.filter(a=>['asset','contra_asset','liability','equity'].includes(a.account_type)).map(a=>({
    accountCode:a.code,account:a.name,type:a.account_type,balanceMinor:
      ['asset','contra_asset'].includes(a.account_type)?signedBalance(a):-signedBalance(a)
  }));
  const assetsMinor=balanceSheet.filter(a=>a.type==='asset'||a.type==='contra_asset').reduce((n,a)=>n+a.balanceMinor,0);
  const liabilitiesMinor=balanceSheet.filter(a=>a.type==='liability').reduce((n,a)=>n+a.balanceMinor,0);
  const equityMinor=balanceSheet.filter(a=>a.type==='equity').reduce((n,a)=>n+a.balanceMinor,0);
  const trialBalanceAccounts=allAsOf.map(a=>({
    accountCode:a.code,account:a.name,type:a.account_type,
    debitsMinor:money(a.debit_minor),creditsMinor:money(a.credit_minor),
    balanceMinor:signedBalance(a)
  }));
  const trialBalanceDebitMinor=trialBalanceAccounts.reduce((sum,a)=>sum+a.debitsMinor,0);
  const trialBalanceCreditMinor=trialBalanceAccounts.reduce((sum,a)=>sum+a.creditsMinor,0);

  const cashRows=allAsOf.filter(a=>CASH_ACCOUNTS.has(a.code));
  const cashMinor=cashRows.reduce((n,a)=>n+signedBalance(a),0);
  const receivables=db.prepare(`SELECT r.party_key,r.external_reference,e.entry_date,
      COALESCE((SELECT SUM(l.debit_minor-l.credit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='1100'),0) AS original_minor,
      COALESCE((SELECT SUM(CASE WHEN s.realized_fx_direction='legacy_unverified' THEN s.amount_minor ELSE COALESCE(s.carrying_amount_minor,s.amount_minor) END) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='customer_receipt'),0) AS settled_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM ledger_customer_advance_applications a WHERE a.invoice_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor
    FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
    WHERE r.company_id=? AND r.source_type='customer_invoice' AND e.entry_date<=?
    ORDER BY e.entry_date,r.external_reference`).all(companyId,asOf).map(r=>({...r,outstanding_minor:Math.max(0,r.original_minor-r.settled_minor-r.advance_minor)})).filter(r=>r.outstanding_minor>0);
  const payables=db.prepare(`SELECT r.party_key,r.external_reference,e.entry_date,
      COALESCE((SELECT SUM(l.credit_minor-l.debit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='2000'),0) AS original_minor,
      COALESCE((SELECT SUM(CASE WHEN s.realized_fx_direction='legacy_unverified' THEN s.amount_minor ELSE COALESCE(s.carrying_amount_minor,s.amount_minor) END) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='supplier_payment'),0) AS settled_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM ledger_supplier_advance_applications a WHERE a.bill_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor
    FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
    WHERE r.company_id=? AND r.source_type='supplier_bill' AND e.entry_date<=?
    ORDER BY e.entry_date,r.external_reference`).all(companyId,asOf).map(r=>({...r,outstanding_minor:Math.max(0,r.original_minor-r.settled_minor-r.advance_minor)})).filter(r=>r.outstanding_minor>0);

  const cashMovements=db.prepare(`SELECT substr(e.entry_date,1,7) AS month,
      SUM(l.debit_minor-l.credit_minor) AS net_minor
    FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
    WHERE e.company_id=? AND e.entry_date BETWEEN ? AND ? AND l.account_code IN ('1000','1010','1020') AND e.source_type<>'opening_balance'
    GROUP BY substr(e.entry_date,1,7) ORDER BY month`).all(companyId,from,to);

  // Management cash-flow classification uses the transaction's recorded source type.
  // Unknown source types remain explicitly unclassified rather than being guessed.
  const operatingTypes=new Set(['customer_receipt','supplier_payment','tax_payment','tds_payment','gst_payment','supplier_advance','customer_advance','customer_refund','supplier_refund','other_income_receipt','payroll_run','payroll_statutory_payment','payroll_net_payment']);
  const investingTypes=new Set(['fixed_asset_purchase','fixed_asset_disposal','investment_purchase']);
  const financingTypes=new Set(['investor_funding','owner_contribution','loan_received','loan_repayment']);
  const cashFlowEntries=db.prepare(`SELECT e.id,e.entry_date,e.source_type,e.source_id,e.description,
      SUM(l.debit_minor-l.credit_minor) AS net_minor
    FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
    WHERE e.company_id=? AND e.entry_date BETWEEN ? AND ? AND l.account_code IN ('1000','1010','1020') AND e.source_type<>'opening_balance'
    GROUP BY e.id,e.entry_date,e.source_type,e.source_id,e.description
    ORDER BY e.entry_date,e.created_at,e.id`).all(companyId,from,to).map(row=>({
      ...row,
      classification:operatingTypes.has(row.source_type)?'operating':
        investingTypes.has(row.source_type)?'investing':
        financingTypes.has(row.source_type)?'financing':
        row.source_type==='cash_transfer'?'internal_transfer':'unclassified'
    }));
  const sumCashFlow=classification=>cashFlowEntries.filter(row=>row.classification===classification).reduce((sum,row)=>sum+Number(row.net_minor||0),0);
  const cashFlowStatement={
    basis:'Management classification from posted journal source types; unclassified entries are shown separately.',
    netOperatingMinor:sumCashFlow('operating'),
    netInvestingMinor:sumCashFlow('investing'),
    netFinancingMinor:sumCashFlow('financing'),
    netUnclassifiedMinor:sumCashFlow('unclassified'),
    internalTransfersMinor:sumCashFlow('internal_transfer'),
    netChangeMinor:cashFlowEntries.reduce((sum,row)=>sum+Number(row.net_minor||0),0),
    entries:cashFlowEntries
  };

  return {
    companyId,currency:company.base_currency,period:{from,to,asOf},
    profitAndLoss:{revenueMinor,contraRevenueMinor,netRevenueMinor,expensesMinor,netProfitMinor,accounts:pnl},
    balanceSheet:{asOf,assetsMinor,liabilitiesMinor,equityMinor,periodNetProfitMinor:netProfitMinor,cumulativeUnclosedProfitMinor:cumulativeProfitMinor,
      balancingDifferenceMinor:assetsMinor-liabilitiesMinor-equityMinor-cumulativeProfitMinor,accounts:balanceSheet},
    trialBalance:{asOf,totalDebitsMinor:trialBalanceDebitMinor,totalCreditsMinor:trialBalanceCreditMinor,
      balanced:trialBalanceDebitMinor===trialBalanceCreditMinor,accounts:trialBalanceAccounts},
    cashPosition:{asOf,cashMinor,accounts:cashRows.map(a=>({accountCode:a.code,account:a.name,balanceMinor:signedBalance(a)}))},
    taxSummary:summarizeTaxAccounts(allAsOf),
    workingCapital:{asOf,receivablesMinor:receivables.reduce((n,r)=>n+r.outstanding_minor,0),payablesMinor:payables.reduce((n,r)=>n+r.outstanding_minor,0),
      receivables:receivables.map(r=>({party:r.party_key,reference:r.external_reference,invoiceDate:r.entry_date,originalMinor:r.original_minor,settledMinor:r.settled_minor,advanceAppliedMinor:r.advance_minor,outstandingMinor:r.outstanding_minor})),
      payables:payables.map(r=>({party:r.party_key,reference:r.external_reference,billDate:r.entry_date,originalMinor:r.original_minor,settledMinor:r.settled_minor,advanceAppliedMinor:r.advance_minor,outstandingMinor:r.outstanding_minor}))},
    cashMovements,
    cashFlowStatement
  };
}

async function accountBalancesPostgres(db,companyId,asOf,fromDate=null) {
  const dateFilter=fromDate?'e.entry_date BETWEEN $2 AND $3':'e.entry_date <= $2';
  const values=fromDate?[companyId,fromDate,asOf]:[companyId,asOf];
  const result=await db.query(`SELECT a.code,a.name,a.account_type,a.normal_balance,
      COALESCE(SUM(l.debit_minor),0) AS debit_minor,
      COALESCE(SUM(l.credit_minor),0) AS credit_minor
    FROM ledger_accounts a
    LEFT JOIN journal_entries e ON e.company_id=a.company_id AND ${dateFilter}
    LEFT JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code=a.code
    WHERE a.company_id=$1 AND a.is_active=1
    GROUP BY a.code,a.name,a.account_type,a.normal_balance
    ORDER BY a.code`,values);
  return result.rows;
}

async function buildLedgerFinancialReportPostgres(db,companyId,options={}) {
  if(typeof db?.transaction!=='function')return buildLedgerFinancialReportPostgresInternal(db,companyId,options);
  return db.transaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    return buildLedgerFinancialReportPostgresInternal({query:(sql,values)=>client.query(sql,values)},companyId,options);
  });
}

async function buildLedgerFinancialReportPostgresInternal(db,companyId,options={}) {
  const companyResult=await db.query('SELECT base_currency FROM companies WHERE id=$1',[companyId]);
  const company=companyResult.rows[0];
  if(!company) throw new Error('Company ledger was not found.');
  const asOf=validDate(options.asOf||new Date().toISOString().slice(0,10),'Report as-of date');
  const from=validDate(options.from||asOf,'Report start date');
  const to=validDate(options.to||asOf,'Report end date');
  if(from>to) throw new Error('Report start date must not be after its end date.');

  const allAsOf=await accountBalancesPostgres(db,companyId,asOf);
  const period=await accountBalancesPostgres(db,companyId,to,from);
  const cumulative=await accountBalancesPostgres(db,companyId,asOf,'0001-01-01');
  const money=minor=>Number(minor||0);
  const pnl=period.filter(a=>['income','contra_income','expense'].includes(a.account_type)).map(a=>({
    accountCode:a.code,account:a.name,type:a.account_type,debitsMinor:money(a.debit_minor),creditsMinor:money(a.credit_minor),
    balanceMinor:a.account_type==='income'?money(a.credit_minor)-money(a.debit_minor):money(a.debit_minor)-money(a.credit_minor)
  }));
  const revenueMinor=pnl.filter(a=>a.type==='income').reduce((n,a)=>n+a.balanceMinor,0);
  const contraRevenueMinor=pnl.filter(a=>a.type==='contra_income').reduce((n,a)=>n+a.balanceMinor,0);
  const expensesMinor=pnl.filter(a=>a.type==='expense').reduce((n,a)=>n+a.balanceMinor,0);
  const netRevenueMinor=revenueMinor-contraRevenueMinor;
  const netProfitMinor=netRevenueMinor-expensesMinor;
  const cumulativeProfitMinor=cumulative.filter(a=>['income','contra_income','expense'].includes(a.account_type)).reduce((total,a)=>{
    const balance=a.account_type==='income'?money(a.credit_minor)-money(a.debit_minor):money(a.debit_minor)-money(a.credit_minor);
    return total+(a.account_type==='income'?balance:a.account_type==='contra_income'?-balance:-balance);
  },0);

  const balanceSheet=allAsOf.filter(a=>['asset','contra_asset','liability','equity'].includes(a.account_type)).map(a=>({
    accountCode:a.code,account:a.name,type:a.account_type,balanceMinor:
      ['asset','contra_asset'].includes(a.account_type)?signedBalance(a):-signedBalance(a)
  }));
  const assetsMinor=balanceSheet.filter(a=>a.type==='asset'||a.type==='contra_asset').reduce((n,a)=>n+a.balanceMinor,0);
  const liabilitiesMinor=balanceSheet.filter(a=>a.type==='liability').reduce((n,a)=>n+a.balanceMinor,0);
  const equityMinor=balanceSheet.filter(a=>a.type==='equity').reduce((n,a)=>n+a.balanceMinor,0);
  const trialBalanceAccounts=allAsOf.map(a=>({
    accountCode:a.code,account:a.name,type:a.account_type,
    debitsMinor:money(a.debit_minor),creditsMinor:money(a.credit_minor),balanceMinor:signedBalance(a)
  }));
  const trialBalanceDebitMinor=trialBalanceAccounts.reduce((sum,a)=>sum+a.debitsMinor,0);
  const trialBalanceCreditMinor=trialBalanceAccounts.reduce((sum,a)=>sum+a.creditsMinor,0);
  const cashRows=allAsOf.filter(a=>CASH_ACCOUNTS.has(a.code));
  const cashMinor=cashRows.reduce((n,a)=>n+signedBalance(a),0);

  const receivableResult=await db.query(`SELECT r.party_key,r.external_reference,e.entry_date,
      COALESCE((SELECT SUM(l.debit_minor-l.credit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='1100'),0) AS original_minor,
      COALESCE((SELECT SUM(CASE WHEN s.realized_fx_direction='legacy_unverified' THEN s.amount_minor ELSE COALESCE(s.carrying_amount_minor,s.amount_minor) END) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='customer_receipt'),0) AS settled_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM ledger_customer_advance_applications a WHERE a.invoice_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor
    FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
    WHERE r.company_id=$1 AND r.source_type='customer_invoice' AND e.entry_date<=$2
    ORDER BY e.entry_date,r.external_reference`,[companyId,asOf]);
  const receivables=receivableResult.rows.map(r=>({...r,original_minor:money(r.original_minor),settled_minor:money(r.settled_minor),advance_minor:money(r.advance_minor),
    outstanding_minor:Math.max(0,money(r.original_minor)-money(r.settled_minor)-money(r.advance_minor))})).filter(r=>r.outstanding_minor>0);

  const payableResult=await db.query(`SELECT r.party_key,r.external_reference,e.entry_date,
      COALESCE((SELECT SUM(l.credit_minor-l.debit_minor) FROM journal_lines l WHERE l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code='2000'),0) AS original_minor,
      COALESCE((SELECT SUM(CASE WHEN s.realized_fx_direction='legacy_unverified' THEN s.amount_minor ELSE COALESCE(s.carrying_amount_minor,s.amount_minor) END) FROM ledger_settlements s WHERE s.source_journal_entry_id=e.id AND s.company_id=e.company_id AND s.settlement_type='supplier_payment'),0) AS settled_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM ledger_supplier_advance_applications a WHERE a.bill_journal_entry_id=e.id AND a.company_id=e.company_id),0) AS advance_minor
    FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
    WHERE r.company_id=$1 AND r.source_type='supplier_bill' AND e.entry_date<=$2
    ORDER BY e.entry_date,r.external_reference`,[companyId,asOf]);
  const payables=payableResult.rows.map(r=>({...r,original_minor:money(r.original_minor),settled_minor:money(r.settled_minor),advance_minor:money(r.advance_minor),
    outstanding_minor:Math.max(0,money(r.original_minor)-money(r.settled_minor)-money(r.advance_minor))})).filter(r=>r.outstanding_minor>0);

  const cashMovementResult=await db.query(`SELECT to_char(e.entry_date,'YYYY-MM') AS month,
      SUM(l.debit_minor-l.credit_minor) AS net_minor
    FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
    WHERE e.company_id=$1 AND e.entry_date BETWEEN $2 AND $3 AND l.account_code IN ('1000','1010','1020') AND e.source_type<>'opening_balance'
    GROUP BY to_char(e.entry_date,'YYYY-MM') ORDER BY month`,[companyId,from,to]);
  const cashMovements=cashMovementResult.rows.map(r=>({...r,net_minor:money(r.net_minor)}));

  const operatingTypes=new Set(['customer_receipt','supplier_payment','tax_payment','tds_payment','gst_payment','supplier_advance','customer_advance','customer_refund','supplier_refund','other_income_receipt','payroll_run','payroll_statutory_payment','payroll_net_payment']);
  const investingTypes=new Set(['fixed_asset_purchase','fixed_asset_disposal','investment_purchase']);
  const financingTypes=new Set(['investor_funding','owner_contribution','loan_received','loan_repayment']);
  const cashFlowResult=await db.query(`SELECT e.id,e.entry_date,e.source_type,e.source_id,e.description,
      SUM(l.debit_minor-l.credit_minor) AS net_minor
    FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
    WHERE e.company_id=$1 AND e.entry_date BETWEEN $2 AND $3 AND l.account_code IN ('1000','1010','1020') AND e.source_type<>'opening_balance'
    GROUP BY e.id,e.entry_date,e.source_type,e.source_id,e.description,e.created_at
    ORDER BY e.entry_date,e.created_at,e.id`,[companyId,from,to]);
  const cashFlowEntries=cashFlowResult.rows.map(row=>({...row,net_minor:money(row.net_minor),
    classification:operatingTypes.has(row.source_type)?'operating':
      investingTypes.has(row.source_type)?'investing':
      financingTypes.has(row.source_type)?'financing':
      row.source_type==='cash_transfer'?'internal_transfer':'unclassified'}));
  const sumCashFlow=classification=>cashFlowEntries.filter(row=>row.classification===classification).reduce((sum,row)=>sum+row.net_minor,0);
  const cashFlowStatement={
    basis:'Management classification from posted journal source types; unclassified entries are shown separately.',
    netOperatingMinor:sumCashFlow('operating'),netInvestingMinor:sumCashFlow('investing'),
    netFinancingMinor:sumCashFlow('financing'),netUnclassifiedMinor:sumCashFlow('unclassified'),
    internalTransfersMinor:sumCashFlow('internal_transfer'),
    netChangeMinor:cashFlowEntries.reduce((sum,row)=>sum+row.net_minor,0),entries:cashFlowEntries
  };

  return {
    companyId,currency:company.base_currency,period:{from,to,asOf},
    profitAndLoss:{revenueMinor,contraRevenueMinor,netRevenueMinor,expensesMinor,netProfitMinor,accounts:pnl},
    balanceSheet:{asOf,assetsMinor,liabilitiesMinor,equityMinor,periodNetProfitMinor:netProfitMinor,cumulativeUnclosedProfitMinor:cumulativeProfitMinor,
      balancingDifferenceMinor:assetsMinor-liabilitiesMinor-equityMinor-cumulativeProfitMinor,accounts:balanceSheet},
    trialBalance:{asOf,totalDebitsMinor:trialBalanceDebitMinor,totalCreditsMinor:trialBalanceCreditMinor,
      balanced:trialBalanceDebitMinor===trialBalanceCreditMinor,accounts:trialBalanceAccounts},
    cashPosition:{asOf,cashMinor,accounts:cashRows.map(a=>({accountCode:a.code,account:a.name,balanceMinor:signedBalance(a)}))},
    taxSummary:summarizeTaxAccounts(allAsOf),
    workingCapital:{asOf,receivablesMinor:receivables.reduce((n,r)=>n+r.outstanding_minor,0),payablesMinor:payables.reduce((n,r)=>n+r.outstanding_minor,0),
      receivables:receivables.map(r=>({party:r.party_key,reference:r.external_reference,invoiceDate:r.entry_date,originalMinor:r.original_minor,settledMinor:r.settled_minor,advanceAppliedMinor:r.advance_minor,outstandingMinor:r.outstanding_minor})),
      payables:payables.map(r=>({party:r.party_key,reference:r.external_reference,billDate:r.entry_date,originalMinor:r.original_minor,settledMinor:r.settled_minor,advanceAppliedMinor:r.advance_minor,outstandingMinor:r.outstanding_minor}))},
    cashMovements,cashFlowStatement
  };
}
