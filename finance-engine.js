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
      const amount = number(x.amount,'amount');
      if (amount < 0) throw new Error(`Invalid ${name} amount: values cannot be negative.`);
      return {
        name: String(x.customer || x.supplier || 'Unspecified').slice(0,120),
        amount,
        dueInDays: number(x.dueInDays,'due date'),
        expectedInDays: number(x.expectedInDays ?? x.paymentInDays ?? x.dueInDays,'expected date'),
        delayDays: number(x.delayDays ?? x.earlyDays ?? 0,'delay')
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
  return {
    currency: String(s.currency || 'INR').slice(0,8),
    cashToday: number(s.cashToday,'cash balance'),
    minimumCashBuffer: number(s.minimumCashBuffer,'cash buffer'),
    forecastDays: Math.min(365,Math.max(1,number(s.forecastDays || 60,'forecast days'))),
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
