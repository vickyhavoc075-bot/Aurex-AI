const CURRENCY_MINOR_UNITS = new Map([
  ['BHD', 3], ['IQD', 3], ['JOD', 3], ['KWD', 3], ['OMR', 3], ['TND', 3],
  ['JPY', 0], ['KRW', 0], ['VND', 0], ['CLP', 0]
]);

export function toMinorUnits(value, currency = 'INR') {
  const amount = Number(value);
  const code = String(currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || !Number.isFinite(amount) || amount <= 0 || amount > 1e12) {
    throw new Error('Amount and currency must be valid positive monetary values.');
  }
  const exponent = CURRENCY_MINOR_UNITS.get(code) ?? 2;
  const scale = 10 ** exponent;
  const minor = Math.round((amount + Number.EPSILON) * scale);
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new Error('Amount is too small or too large to post safely.');
  return minor;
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
  return { date, currency, sourceType, sourceId, description, lines, totalDebitMinor: debits, totalCreditMinor: credits };
}

export const DEFAULT_CHART_OF_ACCOUNTS = Object.freeze([
  { code: '1000', name: 'Cash and bank', type: 'asset', normalBalance: 'debit' },
  { code: '1100', name: 'Accounts receivable', type: 'asset', normalBalance: 'debit' },
  { code: '1200', name: 'Inventory', type: 'asset', normalBalance: 'debit' },
  { code: '1300', name: 'Supplier advances', type: 'asset', normalBalance: 'debit' },
  { code: '1500', name: 'Fixed assets', type: 'asset', normalBalance: 'debit' },
  { code: '1590', name: 'Accumulated depreciation', type: 'contra_asset', normalBalance: 'credit' },
  { code: '2000', name: 'Accounts payable', type: 'liability', normalBalance: 'credit' },
  { code: '2100', name: 'Tax payable', type: 'liability', normalBalance: 'credit' },
  { code: '2200', name: 'Customer advances', type: 'liability', normalBalance: 'credit' },
  { code: '2300', name: 'Loans payable', type: 'liability', normalBalance: 'credit' },
  { code: '3000', name: 'Owner capital', type: 'equity', normalBalance: 'credit' },
  { code: '3100', name: 'Retained earnings', type: 'equity', normalBalance: 'credit' },
  { code: '4000', name: 'Sales revenue', type: 'income', normalBalance: 'credit' },
  { code: '4100', name: 'Other income', type: 'income', normalBalance: 'credit' },
  { code: '5000', name: 'Cost of goods sold', type: 'expense', normalBalance: 'debit' },
  { code: '5100', name: 'Operating expenses', type: 'expense', normalBalance: 'debit' },
  { code: '5200', name: 'Tax expense', type: 'expense', normalBalance: 'debit' },
  { code: '5300', name: 'Depreciation expense', type: 'expense', normalBalance: 'debit' }
]);
