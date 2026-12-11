import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import OpenAI from 'openai';
import Database from 'better-sqlite3';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const db = new Database(process.env.DB_PATH || path.join(__dirname, 'aurex.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ai_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(company_id) REFERENCES companies(id)
);
CREATE INDEX IF NOT EXISTS idx_ai_company_time ON ai_conversations(company_id, created_at);
`);
db.prepare(`INSERT OR IGNORE INTO companies(id,name,base_currency) VALUES(?,?,?)`)
  .run('demo-company', 'AUREX Demo Company', 'USD');

// Render terminates HTTPS at its edge proxy. Trust only the first proxy hop.
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"]
    }
  },
  referrerPolicy: { policy: 'no-referrer' },
  crossOriginEmbedderPolicy: false
}));

// Prototype access is fail-closed: configure both values in Render before opening the site.
const accessUsername = process.env.AUREX_ACCESS_USERNAME || '';
const accessPassword = process.env.AUREX_ACCESS_PASSWORD || '';
const authLimiter = rateLimit({windowMs:15*60_000,limit:30,standardHeaders:true,legacyHeaders:false,message:{error:'Too many authentication attempts. Try again later.'}});
function safeEqual(a,b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left,right);
}
app.use((req,res,next) => {
  if (process.env.NODE_ENV === 'production' && !req.secure) return res.redirect(308, 'https://' + req.get('host') + req.originalUrl);
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Pragma','no-cache');
  res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
  if (!accessUsername || accessPassword.length < 24) {
    return res.status(503).type('text').send('AUREX preview is locked. Configure AUREX_ACCESS_USERNAME and a strong AUREX_ACCESS_PASSWORD (at least 24 characters) in the server environment.');
  }
  const header = req.headers.authorization || '';
  const match = /^Basic\\s+([A-Za-z0-9+/=]+)$/.exec(header);
  let suppliedUser = '', suppliedPassword = '';
  if (match) {
    try {
      const decoded = Buffer.from(match[1],'base64').toString('utf8');
      const split = decoded.indexOf(':');
      if (split >= 0) { suppliedUser = decoded.slice(0,split); suppliedPassword = decoded.slice(split+1); }
    } catch {}
  }
  const valid = safeEqual(suppliedUser,accessUsername) & safeEqual(suppliedPassword,accessPassword);
  if (!valid) {
    authLimiter(req,res,() => {
      res.setHeader('WWW-Authenticate','Basic realm="AUREX Private Preview", charset="UTF-8"');
      res.status(401).type('text').send('Authentication required.');
    });
    return;
  }
  if (['POST','PUT','PATCH','DELETE'].includes(req.method) && req.headers.origin) {
    const expectedOrigin = `${req.protocol}://${req.get('host')}`;
    if (req.headers.origin !== expectedOrigin) return res.status(403).json({error:'Cross-origin request blocked.'});
  }
  next();
});

app.use('/api', rateLimit({windowMs:60_000,limit:120,standardHeaders:true,legacyHeaders:false}));
app.use(express.json({limit:'22mb',strict:true}));
app.use(express.static(path.join(__dirname,'public'),{dotfiles:'deny',index:false,fallthrough:true}));

const aiLimiter = rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false});
const openai = process.env.OPENAI_API_KEY ? new OpenAI({apiKey:process.env.OPENAI_API_KEY}) : null;

function cleanSnapshot(s) {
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
    currency: String(s.currency || 'USD').slice(0,8),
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

function calculateSnapshot(s) {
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

app.get('/api/health', (_req,res) => res.json({
  status:'ok',
  aiConfigured:Boolean(openai),
  database:'connected',
  product:'AUREX Finance Intelligence'
}));


const documentLimiter = rateLimit({windowMs:60_000,limit:8,standardHeaders:true,legacyHeaders:false});
app.post('/api/documents/extract', documentLimiter, async (req,res) => {
  try {
    if (!openai) return res.status(503).json({error:'Document extraction is not configured. Add OPENAI_API_KEY on the server.'});
    const {fileName,mimeType,dataBase64} = req.body || {};
    const allowed = new Set(['application/pdf','image/jpeg','image/png','image/webp']);
    if (!allowed.has(mimeType)) return res.status(415).json({error:'Supported files: PDF, JPG, PNG and WEBP.'});
    if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length > 20*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
      return res.status(400).json({error:'Invalid file data or file larger than 15 MB.'});
    }
    const bytes = Buffer.from(dataBase64,'base64');
    if (!bytes.length || bytes.length > 15*1024*1024) return res.status(413).json({error:'File must be 15 MB or smaller.'});
    // Do not trust the browser-supplied MIME type; verify the file signature.
    const signatures = {
      'application/pdf': bytes.subarray(0,5).toString('ascii') === '%PDF-',
      'image/jpeg': bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
      'image/png': bytes.length >= 8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
      'image/webp': bytes.length >= 12 && bytes.subarray(0,4).toString('ascii') === 'RIFF' && bytes.subarray(8,12).toString('ascii') === 'WEBP'
    };
    if (!signatures[mimeType]) return res.status(415).json({error:'The file content does not match its declared format.'});
    const isPdf = mimeType === 'application/pdf';
    const dataUrl = `data:${mimeType};base64,${dataBase64}`;
    const content = isPdf
      ? [{type:'input_file',filename:String(fileName||'document.pdf').slice(0,180),file_data:dataUrl}]
      : [{type:'input_image',image_url:dataUrl,detail:'high'}];
    const response = await openai.responses.create({
      model: process.env.OPENAI_DOCUMENT_MODEL || 'gpt-4.1-mini',
      instructions: `You extract information from business documents. Read the supplied document carefully. Never guess or invent missing values. Return only valid JSON with this exact shape: {"document_type":"sales_invoice|supplier_bill|receipt|bank_statement|tax_document|purchase_order|credit_note|other","party_name":string|null,"document_number":string|null,"document_date":"YYYY-MM-DD"|null,"due_date":"YYYY-MM-DD"|null,"currency":string|null,"subtotal":number|null,"tax_amount":number|null,"total_amount":number|null,"amount_paid":number|null,"balance_due":number|null,"payment_status":"paid|unpaid|part_paid|unknown","line_items":[{"description":string,"quantity":number|null,"unit_price":number|null,"amount":number|null}],"tax_ids":[string],"notes":string[],"confidence":"high|medium|low","needs_review":string[]}. Use numeric values without currency symbols. Dates must be ISO format only when clearly readable. If a value is absent or uncertain, use null and explain in needs_review. Do not assume an invoice is paid unless the document explicitly indicates payment.`,
      input:[{role:'user',content:[{type:'input_text',text:'Extract the document fields for review. Source filename: '+String(fileName||'uploaded document').slice(0,180)},...content]}],
      store:false
    });
    const raw=(response.output_text||'').trim();
    let extracted;
    try { extracted=JSON.parse(raw); } catch { throw new Error('The document reader returned an invalid extraction. Please retry or enter the details manually.'); }
    if (!extracted || typeof extracted !== 'object' || !Array.isArray(extracted.line_items) || !Array.isArray(extracted.needs_review)) throw new Error('The extracted result was incomplete. Please retry.');
    res.json({extracted,model:process.env.OPENAI_DOCUMENT_MODEL||'gpt-4.1-mini'});
  } catch(err) {
    console.error('AUREX document extraction error:',err?.message||err);
    res.status(500).json({error:err?.message==='The document reader returned an invalid extraction. Please retry or enter the details manually.'?err.message:'AUREX could not read this document. Check the file and server configuration, then retry.'});
  }
});

app.post('/api/ai/ask', aiLimiter, async (req,res) => {
  try {
    if (!openai) return res.status(503).json({error:'AI is not configured. Add OPENAI_API_KEY to your .env file and restart AUREX.'});
    const question = String(req.body?.question || '').trim();
    if (!question || question.length > 1500) return res.status(400).json({error:'Enter a question up to 1,500 characters.'});
    const snapshot = calculateSnapshot(cleanSnapshot(req.body?.snapshot));
    const companyId = 'demo-company'; // Replace with authenticated tenant identity before production.
    db.prepare('INSERT INTO ai_conversations(company_id,role,content) VALUES(?,?,?)').run(companyId,'user',question);

    const system = `You are AUREX, a rigorous financial intelligence analyst inside a business finance application.
Use only the supplied financial snapshot for company-specific facts. Never invent transactions, balances, dates, causes, forecasts, or integrations.
The dashboard forecast is a simplified demonstration model with sample data and assumptions. Explicitly say so when conclusions depend on it. Server-side deterministic calculations override any client-supplied forecast totals.
Treat verifiedCalculations as the sole source of derived financial figures. Never perform mental arithmetic, recalculate, interpolate, or invent a number. Quote calculated values exactly from verifiedCalculations. You may explain what they mean, but if a requested figure is not supplied there, say it is not currently calculated and do not estimate it.
If information is missing, say what is missing. Do not claim to have accessed a bank, accounting system, email, or external data.
Do not provide regulated investment, tax, legal, or lending advice. Do not execute or claim to execute payments, transfers, reminders, or other external actions.
For recommendations, explain the expected benefit, risk, assumptions, and what a human should verify before acting.
Be concise, specific, and commercially useful. Use the currency supplied in the snapshot.`;
    const response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || 'gpt-6.2-astra',
      instructions: system,
      input: [
        {role:'user',content:`FINANCIAL SNAPSHOT (treat as unverified demo inputs unless connected to a verified source):\n${JSON.stringify(snapshot)}\n\nQUESTION:\n${question}`}
      ],
      store: false
    });
    const answer = (response.output_text || '').trim();
    if (!answer) throw new Error('The AI returned an empty response.');
    db.prepare('INSERT INTO ai_conversations(company_id,role,content) VALUES(?,?,?)').run(companyId,'assistant',answer);
    res.json({answer,model:process.env.OPENAI_MODEL || 'gpt-6.2-astra'});
  } catch (err) {
    console.error('AUREX AI error:', err?.message || err);
    res.status(500).json({error:'AUREX could not complete the analysis. Check server logs and API configuration.'});
  }
});

app.get('/api/ai/history', (_req,res) => {
  const rows = db.prepare(`SELECT role,content,created_at FROM ai_conversations
    WHERE company_id=? ORDER BY id DESC LIMIT 50`).all('demo-company').reverse();
  res.json({messages:rows});
});

app.use((req,res,next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return res.sendFile(path.join(__dirname,'public','index.html'));
  }
  next();
});

app.listen(PORT, () => {
  console.log(`AUREX Finance Intelligence running at http://localhost:${PORT}`);
  console.log(`AI configured: ${Boolean(openai)}`);
});
