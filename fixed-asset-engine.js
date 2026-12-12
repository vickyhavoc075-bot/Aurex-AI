const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value, label) {
  const date = String(value || '');
  if (!ISO_DATE.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z')) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) {
    throw new Error(label + ' must be a valid YYYY-MM-DD date.');
  }
  return date;
}

export function normalizeFixedAsset(input, currency = 'INR') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Asset details are required.');
  const name = String(input.name || '').trim().slice(0, 120);
  const reference = String(input.reference || '').trim().slice(0, 120);
  if (!name || !reference) throw new Error('Asset name and unique acquisition reference are required.');
  const cost = Number(input.cost);
  const residualValue = Number(input.residualValue ?? 0);
  const usefulLifeMonths = Number(input.usefulLifeMonths);
  if (!Number.isFinite(cost) || cost <= 0 || cost > 1e12) throw new Error('Asset cost must be a positive valid amount.');
  if (!Number.isFinite(residualValue) || residualValue < 0 || residualValue >= cost) throw new Error('Residual value must be zero or greater and below asset cost.');
  if (!Number.isInteger(usefulLifeMonths) || usefulLifeMonths < 1 || usefulLifeMonths > 1200) throw new Error('Useful life must be a whole number of months from 1 to 1200.');
  const currencyCode=String(currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyCode) || !Intl.supportedValuesOf('currency').includes(currencyCode)) throw new Error('Company currency is invalid.');
  const method = String(input.method || 'straight_line');
  if (method !== 'straight_line') throw new Error('Only straight-line depreciation is currently supported.');
  const inServiceDate = validDate(input.inServiceDate, 'In-service date');
  const acquisitionDate = validDate(input.acquisitionDate || inServiceDate, 'Acquisition date');
  if (inServiceDate < acquisitionDate) throw new Error('In-service date cannot be earlier than acquisition date.');
  return { name, reference, cost, residualValue, usefulLifeMonths, method, acquisitionDate, inServiceDate, currency: String(currency).toUpperCase() };
}

export function calculateStraightLineDepreciation(asset, options = {}) {
  const normalized = normalizeFixedAsset(asset, asset.currency || 'INR');
  const throughDate = validDate(options.throughDate, 'Depreciation date');
  const accumulated = Number(options.accumulatedDepreciation || 0);
  if (!Number.isFinite(accumulated) || accumulated < 0) throw new Error('Accumulated depreciation must be zero or a positive amount.');
  const depreciableBase = normalized.cost - normalized.residualValue;
  if (accumulated > depreciableBase + 0.000001) throw new Error('Accumulated depreciation cannot exceed the depreciable amount.');
  if (throughDate < normalized.inServiceDate) throw new Error('Depreciation cannot be posted before the asset is in service.');
  const start = Date.parse(normalized.inServiceDate + 'T00:00:00Z');
  const end = Date.parse(throughDate + 'T00:00:00Z');
  const elapsedMonths = Math.max(0, (new Date(throughDate + 'T00:00:00Z').getUTCFullYear() - new Date(start).getUTCFullYear()) * 12 +
    (new Date(throughDate + 'T00:00:00Z').getUTCMonth() - new Date(start).getUTCMonth()) + 1);
  const months = Math.min(normalized.usefulLifeMonths, elapsedMonths);
  const scale = 10 ** new Intl.NumberFormat('en',{style:'currency',currency:normalized.currency}).resolvedOptions().maximumFractionDigits;
  const toMinor = n => Math.round((n + Number.EPSILON) * scale);
  const baseMinor = toMinor(depreciableBase);
  const targetMinor = Math.min(baseMinor, Math.round(baseMinor * months / normalized.usefulLifeMonths));
  const accumulatedMinor = toMinor(accumulated);
  const amountMinor = Math.max(0, targetMinor - accumulatedMinor);
  return {
    throughDate, elapsedMonths: months, usefulLifeMonths: normalized.usefulLifeMonths,
    depreciableBaseMinor: baseMinor, accumulatedBeforeMinor: accumulatedMinor,
    depreciationMinor: amountMinor, accumulatedAfterMinor: accumulatedMinor + amountMinor,
    remainingDepreciableMinor: Math.max(0, baseMinor - accumulatedMinor - amountMinor),
    currency: normalized.currency
  };
}
