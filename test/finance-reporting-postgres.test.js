import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedgerFinancialReport, summarizeTaxAccounts } from '../finance-reporting-engine.js';

test('PostgreSQL finance report uses tenant-scoped parameterized reads and normalizes bigint values', async () => {
  const calls = [];
  let transactionCount=0;
  const query=async(sql, values=[]) => {
      calls.push({ sql, values });
      if(sql==='SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')return {rows:[]};
      if (sql.includes('SELECT base_currency FROM companies')) return { rows: [{ base_currency: 'INR' }] };
      if (sql.includes('FROM ledger_accounts a')) return { rows: [
        { code: '1000', name: 'Cash', account_type: 'asset', normal_balance: 'debit', debit_minor: '100000', credit_minor: '0' },
        { code: '4000', name: 'Sales', account_type: 'income', normal_balance: 'credit', debit_minor: '0', credit_minor: '100000' },
        { code: '1590', name: 'Accumulated depreciation', account_type: 'contra_asset', normal_balance: 'credit', debit_minor: '0', credit_minor: '5000' }
      ] };
      if (sql.includes('FROM ledger_references r') && sql.includes("customer_invoice")) return { rows: [
        { party_key: 'Client A', external_reference: 'INV-1', entry_date: '2026-12-01', original_minor: '50000', settled_minor: '10000', advance_minor: '5000' }
      ] };
      if (sql.includes('FROM ledger_references r') && sql.includes("supplier_bill")) return { rows: [] };
      if (sql.includes("to_char(e.entry_date")) return { rows: [{ month: '2026-12', net_minor: '100000' }] };
      if (sql.includes('SUM(l.debit_minor-l.credit_minor) AS net_minor')) return { rows: [
        { id: 'j1', entry_date: '2026-12-01', source_type: 'customer_receipt', source_id: 'r1', description: 'Receipt', net_minor: '100000' }
      ] };
      throw new Error('Unexpected query: ' + sql);
  };
  const db={query,async transaction(work){transactionCount++;return work({query});}};
  const report = await buildLedgerFinancialReport(db, 'co-1', {
    from: '2026-12-01', to: '2026-12-31', asOf: '2026-12-31'
  });
  assert.equal(report.companyId, 'co-1');
  assert.equal(report.currency, 'INR');
  assert.equal(report.profitAndLoss.revenueMinor, 100000);
  assert.equal(report.cashPosition.cashMinor, 100000);
  assert.equal(report.balanceSheet.assetsMinor, 95000);
  assert.equal(report.balanceSheet.accounts.find(account=>account.accountCode==='1590').balanceMinor, -5000);
  assert.equal(report.workingCapital.receivablesMinor, 35000);
  assert.equal(report.cashFlowStatement.netOperatingMinor, 100000);
  assert.equal(transactionCount,1);
  assert.ok(calls.some(call=>call.sql==='SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'));
  assert.ok(calls.filter(call=>call.sql!=='SET TRANSACTION ISOLATION LEVEL REPEATABLE READ').every(call => call.values.length > 0));
  assert.ok(calls.some(call => call.sql.includes('a.is_active=1')));
  assert.ok(calls.some(call => call.sql.includes('COALESCE(s.carrying_amount_minor,s.amount_minor)')), 'open receivables and payables use carrying value relieved, not settlement cash value');
  const cashMovementQueries=calls.filter(call=>call.sql.includes("l.account_code IN ('1000','1010','1020')"));
  assert.equal(cashMovementQueries.length,2);
  assert.ok(cashMovementQueries.every(call=>call.sql.includes("e.source_type<>'opening_balance'")));
  assert.ok(calls.every(call => !call.sql.includes('=?')));
});

test('GST and TDS report derives net tax position from posted ledger balances',()=>{
  const summary=summarizeTaxAccounts([
    {code:'1410',debit_minor:'3000',credit_minor:'0'},
    {code:'1420',debit_minor:'2000',credit_minor:'0'},
    {code:'2110',debit_minor:'0',credit_minor:'4000'},
    {code:'2120',debit_minor:'0',credit_minor:'1000'},
    {code:'1450',debit_minor:'1000',credit_minor:'0'},
    {code:'2150',debit_minor:'0',credit_minor:'1500'},
    {code:'2100',debit_minor:'0',credit_minor:'2000'}
  ]);
  assert.equal(summary.gstInputCreditMinor,5000);
  assert.equal(summary.gstOutputLiabilityMinor,5000);
  assert.equal(summary.netGstPayableMinor,0);
  assert.equal(summary.tdsReceivableMinor,1000);
  assert.equal(summary.tdsPayableMinor,1500);
  assert.equal(summary.otherTaxLiabilityMinor,2000);
  assert.equal(summary.netTaxPositionMinor,2500);
  assert.match(summary.asOfBasis,/not a statutory return or filing/);
});
