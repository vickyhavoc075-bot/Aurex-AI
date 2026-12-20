const INVOICE_TYPES=new Set(['sales','purchase']);
const WORKING_CAPITAL_TYPES=new Set(['tax']);
const BANKING_TYPES=new Set([
  'received','paid','tax-paid','tds-paid','gst-paid','payroll','payroll-settlement',
  'supplier-advance','advance','investor','capital','loan-in','loan-out','income',
  'asset-buy','refund-out','refund-in','investment','asset-sale','transfer','adjustment'
]);
const BANKING_PATHS=[
  '/banking','/bank-statement-imports','/bank-statement-lines','/ledger/reconcile-bank',
  '/ledger/reconciliations','/ledger/accounts','/ledger/opening-balances','/ledger/apply-supplier-advance',
  '/ledger/apply-customer-advance','/ledger/fixed-assets'
];
export function financeFeatureForRequest(pathname,body={}) {
  const path=String(pathname||'').split('?')[0];
  if(path.startsWith('/departments/finance/business-events'))return 'finance.activity';
  if(path.startsWith('/company-documents')||path.startsWith('/documents'))return 'finance.documents';
  if(path.startsWith('/clients'))return 'finance.clients';
  if(path.startsWith('/finance/reports'))return 'finance.reports';
  if(path==='/finance/cash-forecast')return 'finance.charts';
  if(path==='/finance/dashboard-summary')return 'finance.intelligence';
  if(BANKING_PATHS.some(prefix=>path.startsWith(prefix)))return 'finance.banking';
  if(path.startsWith('/tax/india/'))return 'finance.working_capital';
  if(path.startsWith('/tax/india/'))return 'finance.working_capital';
  if(path.startsWith('/budgets')||path==='/finance/open-items')return 'finance.working_capital';
  if(path.startsWith('/autonomy')||path.startsWith('/ai'))return 'finance.intelligence';
  if(path==='/ledger/post-transaction') {
    const type=String(body?.transaction?.type||'').trim().toLowerCase();
    if(INVOICE_TYPES.has(type))return 'finance.invoices';
    if(WORKING_CAPITAL_TYPES.has(type))return 'finance.working_capital';
    if(BANKING_TYPES.has(type))return 'finance.banking';
    return 'finance.settings';
  }
  if(path.startsWith('/settings/')||path==='/finance/forecast-settings'||path.startsWith('/fx/'))return 'finance.settings';
  if(path==='/ledger/audit-events'||path==='/ledger/journals')return 'finance.activity';
  if(path==='/ledger/trial-balance')return 'finance.reports';
  if(path.startsWith('/finance/')||path.startsWith('/ledger/'))return 'finance.overview';
  return null;
}

export function hasFinanceFeatureAccess({departments=[],featureKey,permission}) {
  if(permission!==null&&permission!==undefined)return Number(permission.allowed)===1;
  return departments.includes('finance')&&['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(featureKey);
}
