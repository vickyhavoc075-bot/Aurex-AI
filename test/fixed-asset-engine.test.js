import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFixedAsset, calculateStraightLineDepreciation } from '../fixed-asset-engine.js';

const asset = {
  name:'Office laptop', reference:'FA-LAPTOP-001', cost:120000,
  residualValue:12000, usefulLifeMonths:36, method:'straight_line',
  acquisitionDate:'2026-01-10', inServiceDate:'2026-01-15', currency:'INR'
};

test('normalizes a valid fixed asset and computes straight-line depreciation', () => {
  const normalized=normalizeFixedAsset(asset,'INR');
  assert.equal(normalized.name,'Office laptop');
  const result=calculateStraightLineDepreciation(asset,{throughDate:'2026-03-31'});
  assert.equal(result.elapsedMonths,3);
  assert.equal(result.depreciableBaseMinor,10800000);
  assert.equal(result.depreciationMinor,900000);
  assert.equal(result.accumulatedAfterMinor,900000);
});

test('caps depreciation at the depreciable base and preserves residual value', () => {
  const result=calculateStraightLineDepreciation(asset,{throughDate:'2035-01-01'});
  assert.equal(result.depreciationMinor,10800000);
  assert.equal(result.remainingDepreciableMinor,0);
});

test('does not depreciate before the asset is in service', () => {
  assert.throws(()=>calculateStraightLineDepreciation(asset,{throughDate:'2026-01-14'}),/before the asset is in service/i);
});

test('rejects accumulated depreciation above the depreciable base', () => {
  assert.throws(()=>calculateStraightLineDepreciation(asset,{throughDate:'2026-03-31',accumulatedDepreciation:108001}),/cannot exceed/i);
});

test('rejects invalid asset life, residual value, dates and unsupported methods', () => {
  assert.throws(()=>normalizeFixedAsset({...asset,usefulLifeMonths:0},'INR'),/useful life/i);
  assert.throws(()=>normalizeFixedAsset({...asset,residualValue:120000},'INR'),/residual value/i);
  assert.throws(()=>normalizeFixedAsset({...asset,inServiceDate:'2026-02-30'},'INR'),/valid YYYY-MM-DD/i);
  assert.throws(()=>normalizeFixedAsset({...asset,method:'declining_balance'},'INR'),/straight-line/i);
});

test('resumes depreciation from the previously accumulated amount without double counting', () => {
  const first=calculateStraightLineDepreciation(asset,{throughDate:'2026-02-28'});
  const next=calculateStraightLineDepreciation(asset,{throughDate:'2026-03-31',accumulatedDepreciation:first.accumulatedAfterMinor/100});
  assert.equal(first.depreciationMinor,600000);
  assert.equal(next.depreciationMinor,300000);
  assert.equal(next.accumulatedAfterMinor,900000);
});


test('fixed asset depreciation uses ISO currency precision',()=>{
 const zeroDecimal={...asset,currency:'XAF',cost:1200,residualValue:0,usefulLifeMonths:12};
 const result=calculateStraightLineDepreciation(zeroDecimal,{throughDate:'2026-01-31'});
 assert.equal(result.depreciableBaseMinor,1200);
 assert.throws(()=>normalizeFixedAsset({...asset,currency:'ZZZ'},'ZZZ'),/currency is invalid/i);
});
