export function sanitizeFinanceWorkspaceState(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Finance workspace state must be an object.');
  }
  const clean = (value, depth = 0) => {
    if (depth > 8) return null;
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, 4000);
    if (Array.isArray(value)) return value.slice(0, 5000).map(item => clean(item, depth + 1));
    if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).slice(0, 100).map(([key, item]) =>
        [String(key).slice(0, 100), clean(item, depth + 1)]));
    }
    return null;
  };
  const state = {};
  for (const key of ['cash', 'buffer', 'speed', 'swept']) {
    if (typeof input[key] === 'number' && Number.isFinite(input[key]) && Math.abs(input[key]) <= 1e12) {
      state[key] = input[key];
    }
  }
  const limits = { recv: 2000, pay: 2000, log: 500, transactions: 5000, invoiceActivity: 300, advances: 2000, capital: 2000, recurringFlows: 2000 };
  for (const [key, limit] of Object.entries(limits)) {
    if (Array.isArray(input[key])) state[key] = input[key].slice(-limit).map(item => clean(item));
  }
  return state;
}
