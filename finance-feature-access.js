const INVOICE_TYPES=new Set(['sales','purchase','tax']);
const BANKING_PATHS=[
  '/bank-statement-imports','/bank-statement-lines','/ledger/reconcile-bank',
  '/ledger/reconciliations','/ledger/opening-balances','/ledger/apply-supplier-advance',
  '/ledger/apply-customer-advance','/ledger/fixed-assets'
];
export function financeFeatureForRequest(pathname,body={}) {
  const path=String(pathname||'').split('?')[0];
  if(path.startsWith('/company-documents')||path.startsWith('/documents'))return 'finance.documents';
  if(path.startsWith('/clients'))return 'finance.clients';
  if(path.startsWith('/finance/reports'))return 'finance.reports';
  if(BANKING_PATHS.some(prefix=>path.startsWith(prefix)))return 'finance.banking';
  if(path.startsWith('/budgets')||path==='/finance/open-items')return 'finance.working_capital';
  if(path.startsWith('/autonomy')||path.startsWith('/ai'))return 'finance.intelligence';
  if(path==='/ledger/post-transaction') {
    const type=String(body?.transaction?.type||'').trim().toLowerCase();
    return INVOICE_TYPES.has(type)?'finance.invoices':'finance.banking';
  }
  if(path.startsWith('/settings/')||path==='/finance/forecast-settings'||path.startsWith('/fx/'))return 'finance.settings';
  if(path==='/ledger/audit-events'||path==='/ledger/journals')return 'finance.activity';
  if(path==='/ledger/trial-balance')return 'finance.reports';
  if(path.startsWith('/finance/')||path.startsWith('/ledger/'))return 'finance.overview';
  return null;
}
