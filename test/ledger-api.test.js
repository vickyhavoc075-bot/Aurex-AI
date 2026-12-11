import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('ledger API enforces invoice, tax, refund and loan settlement limits', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aurex-ledger-'));
  process.env.DB_PATH = path.join(directory, 'test.sqlite');
  process.env.PORT = '0';
  process.env.NODE_ENV = 'test';

  const { server, db } = await import('../server.js');
  try {
    await new Promise((resolve, reject) => {
      if (server.listening) return resolve();
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    let counter = 0;
    async function post(transaction) {
      const response = await fetch(base + '/api/ledger/post-transaction', {
        method: 'POST',
        headers: {'Content-Type':'application/json','Origin':base},
        body: JSON.stringify({transaction:{date:'2026-12-12',currency:'INR',cashAccountCode:'1000',...transaction,id:transaction.id || 'api-test-' + (++counter)}})
      });
      return {status:response.status,body:await response.json()};
    }
    const record = async (type, party, amount, extra={}) => post({type,party,amount,status:'completed',...extra});

    assert.equal((await record('capital','Owner',1000)).status,201);
    assert.equal((await record('sales','Customer A',1000,{status:'pending',reference:'INV-API-1'})).status,201);
    assert.equal((await record('received','Customer A',600,{reference:'INV-API-1'})).status,201);
    const overReceipt = await record('received','Customer A',500,{reference:'INV-API-1'});
    assert.equal(overReceipt.status,409);
    assert.match(overReceipt.body.error,/exceeds the remaining balance/i);
    assert.equal((await record('received','Customer A',400,{reference:'INV-API-1'})).status,201);

    assert.equal((await record('purchase','Supplier A',1000,{status:'pending',reference:'BILL-API-1',purchaseAccountCode:'5100'})).status,201);
    assert.equal((await record('paid','Supplier A',600,{reference:'BILL-API-1'})).status,201);
    const overPayment = await record('paid','Supplier A',500,{reference:'BILL-API-1'});
    assert.equal(overPayment.status,409);
    assert.match(overPayment.body.error,/exceeds the remaining balance/i);

    assert.equal((await record('tax','Tax Authority',200,{status:'pending',reference:'TAX-API-1'})).status,201);
    assert.equal((await record('tax-paid','Tax Authority',150,{reference:'TAX-API-1'})).status,201);
    const overTax = await record('tax-paid','Tax Authority',100,{reference:'TAX-API-1'});
    assert.equal(overTax.status,409);
    assert.match(overTax.body.error,/exceeds the recorded general tax liability|exceeds the remaining balance/i);

    assert.equal((await record('refund-out','Customer A',500,{reference:'INV-API-1'})).status,201);
    const overRefund = await record('refund-out','Customer A',600,{reference:'INV-API-1'});
    assert.equal(overRefund.status,409);
    assert.match(overRefund.body.error,/refund exceeds/i);

    assert.equal((await record('loan-in','Lender A',300,{reference:'LOAN-API-1'})).status,201);
    assert.equal((await record('loan-out','Lender A',200,{reference:'LOAN-API-1'})).status,201);
    const overLoan = await record('loan-out','Lender A',150,{reference:'LOAN-API-1'});
    assert.equal(overLoan.status,409);
    assert.match(overLoan.body.error,/loan principal repayment exceeds/i);

    const trialBalance = await fetch(base + '/api/ledger/trial-balance');
    const trial = await trialBalance.json();
    assert.equal(trial.balanced,true);
    assert.equal(trial.totalDebits,trial.totalCredits);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    await rm(directory,{recursive:true,force:true});
  }
});
