function currencyScale(currency) {
  const code=String(currency||'').toUpperCase();
  if(!Intl.supportedValuesOf('currency').includes(code))throw new Error('Currency must be a valid ISO 4217 currency code.');
  return 10 ** new Intl.NumberFormat('en',{style:'currency',currency:code}).resolvedOptions().maximumFractionDigits;
}
function validISODate(value, label) { const date=String(value||''); if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date) throw new Error(`${label} must be a valid YYYY-MM-DD date.`); return date; }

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
  const rawRecurring = rawAssumptions.recurringFlows == null ? [] : rawAssumptions.recurringFlows;
  if (!Array.isArray(rawRecurring) || rawRecurring.length > 100) throw new Error('Invalid recurring cash-flow assumptions.');
  const recurringFlows = rawRecurring.map((flow,index) => {
    if (!flow || typeof flow !== 'object' || Array.isArray(flow)) throw new Error(`Invalid recurring cash-flow assumption ${index+1}.`);
    const direction=String(flow.direction||'');
    if (!['inflow','outflow'].includes(direction)) throw new Error(`Invalid recurring cash-flow direction on item ${index+1}.`);
    const amount=number(flow.amount,`recurring cash-flow amount ${index+1}`);
    if (amount<=0) throw new Error(`Recurring cash-flow amount ${index+1} must be greater than zero.`);
    const intervalDays=number(flow.intervalDays,`recurring interval ${index+1}`);
    if (![7,14,30,90,365].includes(intervalDays)) throw new Error(`Recurring cash-flow interval ${index+1} must be 7, 14, 30, 90 or 365 days.`);
    return {description:String(flow.description||flow.label||'Recurring cash flow').slice(0,160),direction,amount,startDate:validISODate(flow.startDate,`Recurring start date ${index+1}`),intervalDays};
  });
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
    payrollAmount: assumptionNumber('payrollAmount'),
    recurringFlows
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
  if (!/^[A-Z]{3}$/.test(currency) || !Intl.supportedValuesOf('currency').includes(currency)) throw new Error('Currency must be a valid ISO 4217 currency code.');
  const forecastDays = number(s.forecastDays == null ? 60 : s.forecastDays,'forecast days');
  if (!Number.isInteger(forecastDays) || forecastDays < 1 || forecastDays > 365) throw new Error('Forecast days must be a whole number from 1 to 365.');
  const forecastStartDate=validISODate(s.forecastStartDate || new Date().toISOString().slice(0,10),'Forecast start date');
  const minimumCashBuffer = number(s.minimumCashBuffer,'cash buffer');
  if (minimumCashBuffer < 0) throw new Error('Cash buffer cannot be negative.');
  return {
    currency,
    cashToday: number(s.cashToday,'cash balance'),
    minimumCashBuffer,
    forecastDays,
    forecastStartDate,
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
  // Use integer minor units throughout the simulation to avoid floating-point drift.
  const scale = currencyScale(s.currency);
  const toMinor = (value,label) => {
    const n=Number(value);
    if(!Number.isFinite(n) || Math.abs(n)>1e12) throw new Error(`Invalid ${label}.`);
    const minor=Math.round((n+Number.EPSILON)*scale);
    if(!Number.isSafeInteger(minor)) throw new Error(`${label} exceeds safe monetary precision.`);
    return minor;
  };
  const fromMinor = value => Math.round(value)/scale;
  const assumptions = s.assumptions || {};
  const dailyInflow = toMinor(assumptions.dailyOperatingInflow ?? 0,'daily operating inflow');
  const rentDays = Array.isArray(assumptions.rentDays) ? assumptions.rentDays : [];
  const payrollDays = Array.isArray(assumptions.payrollDays) ? assumptions.payrollDays : [];
  const rentAmount = toMinor(assumptions.rentAmount ?? 0,'rent amount');
  const payrollAmount = toMinor(assumptions.payrollAmount ?? 0,'payroll amount');
  const recurring = Array.isArray(assumptions.recurringFlows) ? assumptions.recurringFlows : [];
  const start=Date.parse(s.forecastStartDate+'T00:00:00Z');
  const receipts = s.receivables.map(item=>({...item,amountMinor:toMinor(item.amount,'receivable amount')}));
  const payments = s.payables.map(item=>({...item,amountMinor:toMinor(item.amount,'payable amount')}));
  let balance = toMinor(s.cashToday,'cash balance');
  let lowest = { balance, day: 0 };
  for (let day = 1; day <= s.forecastDays; day++) {
    balance += dailyInflow;
    for (const item of receipts) if (item.expectedInDays === day) balance += item.amountMinor;
    for (const item of payments) if (item.expectedInDays === day) balance -= item.amountMinor;
    if (rentDays.includes(day)) balance -= rentAmount;
    if (payrollDays.includes(day)) balance -= payrollAmount;
    const currentDay=start+day*86400000;
    for (const flow of recurring) {
      const first=Date.parse(flow.startDate+'T00:00:00Z');
      const elapsed=Math.round((currentDay-first)/86400000);
      if(elapsed>=0 && elapsed%flow.intervalDays===0) {
        const amount=toMinor(flow.amount,'recurring cash-flow amount');
        balance += flow.direction==='inflow' ? amount : -amount;
      }
    }
    if (balance < lowest.balance) lowest = { balance, day };
  }
  const totalReceivables=receipts.reduce((sum,item)=>sum+item.amountMinor,0);
  const totalPayables=payments.reduce((sum,item)=>sum+item.amountMinor,0);
  const forecastEndCash=fromMinor(balance),lowestForecastCash=fromMinor(lowest.balance);
  return {
    ...s,
    forecastEndCash,
    lowestForecastCash,
    lowestForecastDay: lowest.day,
    verifiedCalculations: {
      method: 'Deterministic server-side daily cash-flow simulation using integer minor units',
      forecastStartDate:s.forecastStartDate,
      forecastDays: s.forecastDays,
      forecastEndCash,
      lowestForecastCash,
      lowestForecastDay: lowest.day,
      totalReceivables: fromMinor(totalReceivables),
      totalPayables: fromMinor(totalPayables),
      minimumCashBuffer: s.minimumCashBuffer,
      bufferShortfall: fromMinor(Math.max(0,toMinor(s.minimumCashBuffer,'minimum cash buffer')-lowest.balance))
    }
  };
}
