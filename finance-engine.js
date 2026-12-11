export function cleanSnapshot(s) {
  if (!s || typeof s !== 'object') throw new Error('A financial snapshot is required.');
  const number = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > 1e12) throw new Error(`Invalid ${name}.`);
    return n;
  };
  const arr = (v, name) => {
    if (!Array.isArray(v) || v.length > 500) throw new Error(`Invalid ${name}.`);
    return v.map(x => {
      if (!x || typeof x !== 'object') throw new Error(`Invalid ${name} entry.`);
      const amount = number(x.amount,'amount');
      const dueInDays = number(x.dueInDays,'due date');
      const expectedInDays = number(x.expectedInDays ?? x.paymentInDays ?? x.dueInDays,'expected date');
      const delayDays = number(x.delayDays ?? x.earlyDays ?? 0,'delay');
      if (amount <= 0) throw new Error(`Invalid ${name} amount: values must be greater than zero.`);
      for (const [label, days] of [['due date',dueInDays],['expected date',expectedInDays],['delay',delayDays]]) {
        if (!Number.isInteger(days) || days < 0 || days > 365) throw new Error(`Invalid ${name} ${label}: use whole days from 0 to 365.`);
      }
      return {
        name: String(x.customer || x.supplier || 'Unspecified').slice(0,120),
        amount,
        dueInDays,
        expectedInDays,
        delayDays
      };
    });
  };
  const rawAssumptions = s.assumptions && typeof s.assumptions === 'object' ? s.assumptions : {};
  const assumptionNumber = (key) => rawAssumptions[key] == null ? 0 : number(rawAssumptions[key],key);
  const assumptionDays = (key) => {
    const values = rawAssumptions[key] == null ? [] : rawAssumptions[key];
    if (!Array.isArray(values) || values.length > 100) throw new Error(`Invalid ${key}.`);
    return values.map(v => number(v,key));
  };
  const assumptions = {
    dailyOperatingInflow: assumptionNumber('dailyOperatingInflow'),
    rentDays: assumptionDays('rentDays'),
    payrollDays: assumptionDays('payrollDays'),
    rentAmount: assumptionNumber('rentAmount'),
    payrollAmount: assumptionNumber('payrollAmount')
  };
  if (assumptions.dailyOperatingInflow < 0 || assumptions.rentAmount < 0 || assumptions.payrollAmount < 0) {
    throw new Error('Forecast inflows and scheduled expense amounts cannot be negative.');
  }
  for (const key of ['rentDays','payrollDays']) {
    const days = assumptions[key];
    if (days.some(day => !Number.isInteger(day) || day < 1 || day > 365) || new Set(days).size !== days.length) {
      throw new Error(`Invalid ${key}: use unique whole forecast days from 1 to 365.`);
    }
  }
  const currency = String(s.currency || 'INR').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must be a three-letter ISO currency code.');
  const forecastDays = number(s.forecastDays || 60,'forecast days');
  if (!Number.isInteger(forecastDays) || forecastDays < 1) throw new Error('Forecast days must be a whole number from 1 to 365.');
  const minimumCashBuffer = number(s.minimumCashBuffer,'cash buffer');
  if (minimumCashBuffer < 0) throw new Error('Cash buffer cannot be negative.');
  return {
    currency,
    cashToday: number(s.cashToday,'cash balance'),
    minimumCashBuffer,
    forecastDays: Math.min(365,forecastDays),
    forecastEndCash: number(s.forecastEndCash,'ending cash'),
    lowestForecastCash: number(s.lowestForecastCash,'lowest cash'),
    lowestForecastDay: number(s.lowestForecastDay,'lowest cash day'),
    receivables: arr(s.receivables || [],'receivables'),
    payables: arr(s.payables || [],'payables'),
    assumptions,
    insights: Array.isArray(s.insights) ? s.insights.slice(0,12).map(i=>({
      severity:String(i.severity||'info').slice(0,20),
      title:String(i.title||'').slice(0,160),
      detail:String(i.detail||'').slice(0,700)
    })) : []
  };
}

export function calculateSnapshot(s) {
  // Authoritative arithmetic lives on the server; the language model only explains it.
  const assumptions = s.assumptions || {};
  const dailyInflow = Number(assumptions.dailyOperatingInflow ?? 0);
  const rentDays = Array.isArray(assumptions.rentDays) ? assumptions.rentDays.map(Number) : [];
  const payrollDays = Array.isArray(assumptions.payrollDays) ? assumptions.payrollDays.map(Number) : [];
  const rentAmount = Number(assumptions.rentAmount ?? 0);
  const payrollAmount = Number(assumptions.payrollAmount ?? 0);
  const receipts = s.receivables;
  const payments = s.payables;
  let balance = s.cashToday;
  let lowest = { balance, day: 0 };
  for (let day = 1; day <= s.forecastDays; day++) {
    balance += dailyInflow;
    for (const item of receipts) if (item.expectedInDays === day) balance += item.amount;
    for (const item of payments) if (item.expectedInDays === day) balance -= item.amount;
    if (rentDays.includes(day)) balance -= rentAmount;
    if (payrollDays.includes(day)) balance -= payrollAmount;
    if (balance < lowest.balance) lowest = { balance, day };
  }
  return {
    ...s,
    forecastEndCash: Math.round(balance * 100) / 100,
    lowestForecastCash: Math.round(lowest.balance * 100) / 100,
    lowestForecastDay: lowest.day,
    verifiedCalculations: {
      method: 'Deterministic server-side daily cash-flow simulation',
      forecastDays: s.forecastDays,
      forecastEndCash: Math.round(balance * 100) / 100,
      lowestForecastCash: Math.round(lowest.balance * 100) / 100,
      lowestForecastDay: lowest.day,
      totalReceivables: Math.round(receipts.reduce((sum, x) => sum + x.amount, 0) * 100) / 100,
      totalPayables: Math.round(payments.reduce((sum, x) => sum + x.amount, 0) * 100) / 100,
      minimumCashBuffer: s.minimumCashBuffer,
      bufferShortfall: Math.max(0, Math.round((s.minimumCashBuffer - lowest.balance) * 100) / 100)
    }
  };
}
