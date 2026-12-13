const CURRENCY_CODE=/^[A-Z]{3}$/;
const isValidIsoDate=value=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return false;const parsed=new Date(value+'T00:00:00Z');return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;};

export function ensureFxSchema(db){
  // PostgreSQL schema is managed exclusively by versioned SQL migrations.
  if (typeof db.query === 'function') return;
  const columns=db.pragma('table_info(companies)');
  if(!columns.some(column=>column.name==='display_currency')){
    db.exec("ALTER TABLE companies ADD COLUMN display_currency TEXT NOT NULL DEFAULT 'INR'");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS exchange_rates(
      base_currency TEXT NOT NULL, quote_currency TEXT NOT NULL, rate_date TEXT NOT NULL,
      rate REAL NOT NULL CHECK(rate>0), source TEXT NOT NULL, fetched_at TEXT NOT NULL,
      PRIMARY KEY(base_currency,quote_currency,rate_date)
    );
    CREATE INDEX IF NOT EXISTS idx_exchange_rates_pair_date ON exchange_rates(base_currency,quote_currency,rate_date DESC);
  `);
}

export function validateCurrencyCode(value){
  const code=String(value||'').toUpperCase();
  if(!CURRENCY_CODE.test(code))throw new Error('Currency must be a valid three-letter ISO code.');
  if(!Intl.supportedValuesOf('currency').includes(code))throw new Error('Currency must be a valid ISO 4217 currency code.');
  try { new Intl.NumberFormat('en',{style:'currency',currency:code}); }
  catch { throw new Error('Currency must be a valid ISO 4217 currency code.'); }
  return code;
}

export async function fetchFxRate(db,from,to,{date=null,fetchImpl=globalThis.fetch,now=Date.now()}={}){
  const base=validateCurrencyCode(from),quote=validateCurrencyCode(to);
  if(date&&(!isValidIsoDate(date)||date>new Date(now).toISOString().slice(0,10)))throw new Error('Historical exchange-rate date must be a valid date no later than today.');
  if(base===quote)return{base,quote,rate:1,rateDate:date||new Date(now).toISOString().slice(0,10),source:'Identity',fetchedAt:new Date(now).toISOString(),stale:false};
  let cached;
  if (typeof db.query === 'function') {
    const result = date
      ? await db.query('SELECT * FROM exchange_rates WHERE base_currency=$1 AND quote_currency=$2 AND rate_date=$3', [base, quote, date])
      : await db.query('SELECT * FROM exchange_rates WHERE base_currency=$1 AND quote_currency=$2 ORDER BY rate_date DESC LIMIT 1', [base, quote]);
    cached = result.rows[0] || null;
  } else {
    const cachedQuery=date
      ? db.prepare('SELECT * FROM exchange_rates WHERE base_currency=? AND quote_currency=? AND rate_date=?')
      : db.prepare('SELECT * FROM exchange_rates WHERE base_currency=? AND quote_currency=? ORDER BY rate_date DESC LIMIT 1');
    cached=date?cachedQuery.get(base,quote,date):cachedQuery.get(base,quote);
  }
  const cacheAge=cached?now-Date.parse(cached.fetched_at):Infinity;
  const cachedRate=cached?Number(cached.rate):null;
  const cachedRateDate=cached?(cached.rate_date instanceof Date?cached.rate_date.toISOString().slice(0,10):String(cached.rate_date)):null;
  const cachedFetchedAt=cached?new Date(cached.fetched_at).toISOString():null;
  if(date&&cached)return{base,quote,rate:cachedRate,rateDate:cachedRateDate,source:cached.source,fetchedAt:cachedFetchedAt,stale:false};
  if(!date&&cached&&cacheAge<6*60*60*1000)return{base,quote,rate:cachedRate,rateDate:cachedRateDate,source:cached.source,fetchedAt:cachedFetchedAt,stale:false};
  const endpoint=date
    ?'https://api.frankfurter.dev/v1/'+encodeURIComponent(date)+'?base='+base+'&symbols='+quote
    :'https://api.frankfurter.dev/v1/latest?base='+base+'&symbols='+quote;
  try{
    const response=await fetchImpl(endpoint,{headers:{accept:'application/json'},signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error('Exchange-rate provider returned HTTP '+response.status+'.');
    const payload=await response.json(),rate=Number(payload?.rates?.[quote]),rateDate=String(payload?.date||'');
    if(!Number.isFinite(rate)||rate<=0||!/^\d{4}-\d{2}-\d{2}$/.test(rateDate))throw new Error('Exchange-rate provider returned an invalid rate.');
    const fetchedAt=new Date(now).toISOString();
    if (typeof db.query === 'function') {
      await db.query(`INSERT INTO exchange_rates(base_currency,quote_currency,rate_date,rate,source,fetched_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(base_currency,quote_currency,rate_date) DO UPDATE SET
        rate=excluded.rate,source=excluded.source,fetched_at=excluded.fetched_at`,
        [base,quote,rateDate,rate,'Frankfurter / ECB reference rates',fetchedAt]);
    } else {
      db.prepare(`INSERT INTO exchange_rates(base_currency,quote_currency,rate_date,rate,source,fetched_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(base_currency,quote_currency,rate_date) DO UPDATE SET
        rate=excluded.rate,source=excluded.source,fetched_at=excluded.fetched_at`)
        .run(base,quote,rateDate,rate,'Frankfurter / ECB reference rates',fetchedAt);
    }
    return{base,quote,rate,rateDate,source:'Frankfurter / ECB reference rates',fetchedAt,stale:false};
  }catch(error){
    if(!date&&cached&&cacheAge<7*24*60*60*1000)return{base,quote,rate:cachedRate,rateDate:cachedRateDate,source:cached.source,fetchedAt:cachedFetchedAt,stale:true,warning:'Live rates are unavailable. This cached rate may be stale.'};
    throw error;
  }
}
