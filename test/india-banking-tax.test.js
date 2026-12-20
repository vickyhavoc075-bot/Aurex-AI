import test from 'node:test';
import '../routes/postgres-router.js';
import assert from 'node:assert/strict';
import {calculateGst,calculateTds,prepareGstr1,prepareGstr3b,prepareTdsReturn,validateIndianGstin} from '../india-tax-engine.js';
import {buildBankConsent,setuAaConfig} from '../banking-setu-aa.js';
test('GST calculator splits intra-state tax exactly and preserves paise',()=>{const x=calculateGst({taxableAmount:1016.10,rate:18});assert.equal(x.cgstMinor,9145);assert.equal(x.sgstMinor,9145);assert.equal(x.totalMinor,119900);});
test('GST calculator uses IGST for inter-state supplies',()=>{const x=calculateGst({taxableAmount:1000,rate:18,supplyType:'inter_state'});assert.equal(x.igstMinor,18000);assert.equal(x.cgstMinor+x.sgstMinor,0);});
test('GST calculator rejects inconsistent place-of-supply classification',()=>assert.throws(()=>calculateGst({taxableAmount:100,rate:18,supplyType:'intra_state',placeOfSupplyState:'29',registrationState:'27'}),/differs/));
test('TDS calculator applies threshold only to amount exceeding threshold',()=>{const x=calculateTds({baseAmount:50000,priorFinancialYearAmount:90000,threshold:100000,rate:10,section:'194C'});assert.equal(x.eligibleAmount,40000);assert.equal(x.tdsAmount,4000);});
test('return builders separate GSTR-1 and GSTR-3B and mark draft-only',()=>{const docs=[{document_type:'sales_invoice',document_number:'S1',document_date:'2026-04-01',taxable_minor:100000,cgst_minor:9000,sgst_minor:9000,igst_minor:0,cess_minor:0},{document_type:'purchase_invoice',taxable_minor:50000,cgst_minor:4500,sgst_minor:4500,igst_minor:0,cess_minor:0}];assert.equal(prepareGstr1(docs,'2026-04').documentCount,1);assert.equal(prepareGstr3b(docs,'2026-04').eligibleItcCandidate.cgstMinor,4500);});
test('GSTIN format check identifies structure only',()=>{assert.equal(validateIndianGstin('29BRMPV2264B1ZI').valid,true);assert.equal(validateIndianGstin('29BRMPV2264B1Z').valid,false);});
test('Setu consent requires valid mobile and bounded date range',()=>{assert.throws(()=>buildBankConsent({mobile:'123',from:'2026-01-01',to:'2026-02-01'}),/mobile/);});
test('Setu config is not reported configured without both credentials',()=>assert.equal(setuAaConfig({SETU_AA_ACCESS_TOKEN:'x'}).configured,false));

test('GST return builders net credit notes against sales and purchase documents',()=>{
 const docs=[
  {document_type:'sales_invoice',taxable_minor:100000,cgst_minor:9000,sgst_minor:9000,igst_minor:0,cess_minor:0},
  {document_type:'sales_credit_note',taxable_minor:10000,cgst_minor:900,sgst_minor:900,igst_minor:0,cess_minor:0},
  {document_type:'purchase_invoice',taxable_minor:50000,cgst_minor:4500,sgst_minor:4500,igst_minor:0,cess_minor:0},
  {document_type:'purchase_debit_note',taxable_minor:5000,cgst_minor:450,sgst_minor:450,igst_minor:0,cess_minor:0}
 ];
 const one=prepareGstr1(docs,'2026-04');assert.equal(one.summary.taxableMinor,90000);assert.equal(one.creditNotes.length,1);
 const three=prepareGstr3b(docs,'2026-04');assert.equal(three.outwardSupplies.cgstMinor,8100);assert.equal(three.eligibleItcCandidate.cgstMinor,4050);
});
test('TDS return draft groups deductions by section and totals challan deposits',()=>{
 const result=prepareTdsReturn([
  {document_type:'tds_deduction',tds_section:'194C',tds_base_minor:100000,tds_minor:10000},
  {document_type:'tds_deposit',tds_minor:10000}
 ],'2026-Q1');
 assert.equal(result.totalTdsMinor,10000);assert.equal(result.totalDepositedMinor,10000);assert.equal(result.sections[0].section,'194C');
});
