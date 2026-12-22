import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import OpenAI from 'openai';
import { cleanSnapshot, calculateSnapshot } from './finance-engine.js';
import { buildLedgerFinancialReport } from './finance-reporting-engine.js';
import { DEFAULT_CHART_OF_ACCOUNTS, buildTransactionJournal, toMinorUnits } from './ledger-engine.js';
import { normalizeFixedAsset, calculateStraightLineDepreciation } from './fixed-asset-engine.js';
import { ensureAutonomySchema, saveBudgetTarget, listBudgetTargets, listAutonomyInsights, startAutonomyMonitor } from './autonomy-engine.js';
import { startDocumentWorker } from './document-worker.js';
import { ensureFxSchema, fetchFxRate, validateCurrencyCode } from './fx-engine.js';
import Database from 'better-sqlite3';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readPreviewAccessConfig } from './preview-security.js';
import { startDatabaseBackup } from './backup-engine.js';
import { sanitizeFinanceWorkspaceState } from './finance-workspace-state.js';
import { createPostgresDatabase } from './db/postgres.js';
import { createDocumentStorage, isDocumentStorageConfigured } from './storage/neon-object-storage.js';
import { createPostgresRouter } from './routes/postgres-router.js';
import { startPredictiveAnomalyMonitor } from './ai-intelligence-engine.js';
import { startRecurringFinanceScheduler } from './recurring-finance-scheduler.js';
import { financeFeatureForRequest, hasFinanceFeatureAccess } from './finance-feature-access.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const isPostgresMode = Boolean(process.env.DATABASE_URL);
export const db = isPostgresMode ? createPostgresDatabase() : new Database(process.env.DB_PATH || path.join(__dirname, 'aurex.sqlite'));
const documentStorage = isPostgresMode ? createDocumentStorage() : null;
if (!isPostgresMode) {
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'INR',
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
CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK(email_verified IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_app_users_active ON app_users(active);
CREATE TABLE IF NOT EXISTS app_sessions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 csrf_token TEXT NOT NULL, expires_at TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES app_users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry ON app_sessions(expires_at);
CREATE TABLE IF NOT EXISTS company_finance_preferences (
 company_id TEXT PRIMARY KEY, cash_buffer_minor INTEGER NOT NULL DEFAULT 0,
 collection_speed_days INTEGER NOT NULL DEFAULT 0, recurring_flows_json TEXT NOT NULL DEFAULT '[]',
 updated_by TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id) REFERENCES companies(id)
);
CREATE TABLE IF NOT EXISTS company_clients (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, name TEXT NOT NULL, profile_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(company_id,name), FOREIGN KEY(company_id) REFERENCES companies(id)
);
CREATE INDEX IF NOT EXISTS idx_company_clients_name ON company_clients(company_id,name);
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  issue TEXT NOT NULL,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  reply_email TEXT NOT NULL,
  screenshot_name TEXT,
  screenshot_mime TEXT,
  screenshot_data BLOB,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_support_created ON support_tickets(created_at);
CREATE TABLE IF NOT EXISTS ledger_accounts (
 company_id TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
 account_type TEXT NOT NULL CHECK(account_type IN ('asset','contra_asset','liability','equity','income','contra_income','expense')),
 normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 PRIMARY KEY(company_id,code), FOREIGN KEY(company_id) REFERENCES companies(id)
);
CREATE TABLE IF NOT EXISTS journal_entries (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, entry_date TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(length(currency)=3), transaction_currency TEXT CHECK(transaction_currency IS NULL OR length(transaction_currency)=3),
 foreign_total_minor INTEGER CHECK(foreign_total_minor IS NULL OR foreign_total_minor>0), exchange_rate REAL CHECK(exchange_rate IS NULL OR exchange_rate>0),
 fx_rate_source TEXT, fx_rate_date TEXT, fx_rate_fetched_at TEXT, source_type TEXT NOT NULL, source_id TEXT NOT NULL,
 description TEXT NOT NULL, total_debit_minor INTEGER NOT NULL CHECK(total_debit_minor > 0),
 total_credit_minor INTEGER NOT NULL CHECK(total_credit_minor > 0 AND total_credit_minor=total_debit_minor),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(company_id,source_type,source_id), UNIQUE(id,company_id),
 FOREIGN KEY(company_id) REFERENCES companies(id)
);
CREATE TABLE IF NOT EXISTS journal_lines (
 id INTEGER PRIMARY KEY AUTOINCREMENT, journal_entry_id TEXT NOT NULL, company_id TEXT NOT NULL,
 line_number INTEGER NOT NULL CHECK(line_number > 0), account_code TEXT NOT NULL,
 debit_minor INTEGER NOT NULL DEFAULT 0 CHECK(debit_minor >= 0), credit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_minor >= 0),
 memo TEXT NOT NULL DEFAULT '', CHECK((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0)),
 UNIQUE(journal_entry_id,line_number), FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,account_code) REFERENCES ledger_accounts(company_id,code)
);
CREATE INDEX IF NOT EXISTS idx_journal_company_date ON journal_entries(company_id,entry_date);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(company_id,account_code);
CREATE TABLE IF NOT EXISTS ledger_references (
 company_id TEXT NOT NULL, source_type TEXT NOT NULL, party_key TEXT NOT NULL,
 external_reference TEXT NOT NULL, journal_entry_id TEXT NOT NULL, transaction_currency TEXT,
 foreign_amount_minor INTEGER CHECK(foreign_amount_minor IS NULL OR foreign_amount_minor>0),
 exchange_rate REAL CHECK(exchange_rate IS NULL OR exchange_rate>0), fx_rate_source TEXT, fx_rate_date TEXT,
 PRIMARY KEY(company_id,source_type,party_key,external_reference),
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS ledger_settlements (
 company_id TEXT NOT NULL, source_journal_entry_id TEXT NOT NULL,
 settlement_journal_entry_id TEXT NOT NULL UNIQUE, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
 settlement_type TEXT NOT NULL CHECK(settlement_type IN ('customer_receipt','supplier_payment','tax_payment')),
 transaction_currency TEXT, foreign_amount_minor INTEGER CHECK(foreign_amount_minor IS NULL OR foreign_amount_minor>0),
 carrying_amount_minor INTEGER CHECK(carrying_amount_minor IS NULL OR carrying_amount_minor>0),
 settlement_exchange_rate REAL CHECK(settlement_exchange_rate IS NULL OR settlement_exchange_rate>0),
 fx_rate_source TEXT, fx_rate_date TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(source_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(settlement_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_ledger_settlements_source ON ledger_settlements(company_id,source_journal_entry_id);
CREATE TABLE IF NOT EXISTS ledger_supplier_advance_applications (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, advance_journal_entry_id TEXT NOT NULL,
 bill_journal_entry_id TEXT NOT NULL, application_journal_entry_id TEXT NOT NULL UNIQUE,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(advance_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(bill_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(application_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_supplier_advance_application_advance ON ledger_supplier_advance_applications(company_id,advance_journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_supplier_advance_application_bill ON ledger_supplier_advance_applications(company_id,bill_journal_entry_id);
CREATE TABLE IF NOT EXISTS ledger_customer_advance_applications (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, advance_journal_entry_id TEXT NOT NULL,
 invoice_journal_entry_id TEXT NOT NULL, application_journal_entry_id TEXT NOT NULL UNIQUE,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(advance_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(invoice_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(application_journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_customer_advance_application_advance ON ledger_customer_advance_applications(company_id,advance_journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_customer_advance_application_invoice ON ledger_customer_advance_applications(company_id,invoice_journal_entry_id);


CREATE TABLE IF NOT EXISTS ledger_movements (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, source_type TEXT NOT NULL,
 party_key TEXT NOT NULL, external_reference TEXT NOT NULL DEFAULT '',
 amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0), tax_minor INTEGER NOT NULL DEFAULT 0 CHECK(tax_minor >= 0),
 journal_entry_id TEXT NOT NULL,
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_ledger_movements_lookup ON ledger_movements(company_id,source_type,party_key,external_reference);

CREATE TABLE IF NOT EXISTS ledger_audit_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, company_id TEXT NOT NULL, event_type TEXT NOT NULL,
 entity_id TEXT NOT NULL, details_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id) REFERENCES companies(id)
);
CREATE INDEX IF NOT EXISTS idx_ledger_audit_company_time ON ledger_audit_events(company_id,created_at);
-- SQLite development/restore path mirrors PostgreSQL append-only audit behaviour.
CREATE TRIGGER IF NOT EXISTS ledger_audit_events_no_update
BEFORE UPDATE ON ledger_audit_events
BEGIN
 SELECT RAISE(ABORT,'Ledger audit events are append-only; record a compensating event instead.');
END;
CREATE TRIGGER IF NOT EXISTS ledger_audit_events_no_delete
BEFORE DELETE ON ledger_audit_events
BEGIN
 SELECT RAISE(ABORT,'Ledger audit events are append-only; record a compensating event instead.');
END;
CREATE TABLE IF NOT EXISTS fixed_assets (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, name TEXT NOT NULL, reference TEXT NOT NULL,
 cost_minor INTEGER NOT NULL CHECK(cost_minor>0), residual_minor INTEGER NOT NULL CHECK(residual_minor>=0 AND residual_minor<cost_minor),
 useful_life_months INTEGER NOT NULL CHECK(useful_life_months BETWEEN 1 AND 1200), method TEXT NOT NULL CHECK(method='straight_line'),
 acquisition_date TEXT NOT NULL, in_service_date TEXT NOT NULL, acquisition_journal_id TEXT NOT NULL,
 accumulated_depreciation_minor INTEGER NOT NULL DEFAULT 0 CHECK(accumulated_depreciation_minor>=0),
 last_depreciation_date TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disposed')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(company_id,reference),
 FOREIGN KEY(company_id) REFERENCES companies(id),
 FOREIGN KEY(acquisition_journal_id,company_id) REFERENCES journal_entries(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_fixed_assets_company_status ON fixed_assets(company_id,status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fixed_assets_acquisition_once ON fixed_assets(company_id,acquisition_journal_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fixed_assets_id_company ON fixed_assets(id,company_id);
CREATE TABLE IF NOT EXISTS payroll_runs (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 period_start TEXT NOT NULL, period_end TEXT NOT NULL, payment_date TEXT,
 currency TEXT NOT NULL CHECK(length(currency)=3), status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','posted','paid','cancelled')),
 gross_pay_minor INTEGER NOT NULL DEFAULT 0 CHECK(gross_pay_minor>=0),
 employee_deductions_minor INTEGER NOT NULL DEFAULT 0 CHECK(employee_deductions_minor>=0),
 employer_contributions_minor INTEGER NOT NULL DEFAULT 0 CHECK(employer_contributions_minor>=0),
 net_pay_minor INTEGER NOT NULL DEFAULT 0 CHECK(net_pay_minor>=0), journal_entry_id TEXT,
 created_by TEXT, approved_by TEXT, posted_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(period_end>=period_start), CHECK(net_pay_minor=gross_pay_minor-employee_deductions_minor),
 UNIQUE(company_id,period_start,period_end), UNIQUE(id,company_id),
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_payroll_runs_company_period ON payroll_runs(company_id,period_start,period_end,status);
CREATE TABLE IF NOT EXISTS payroll_run_lines (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 payroll_run_id TEXT NOT NULL, employee_reference TEXT NOT NULL, component_code TEXT NOT NULL,
 component_type TEXT NOT NULL CHECK(component_type IN ('earning','employee_deduction','employer_contribution')),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>=0), tax_code TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_run_id,company_id) REFERENCES payroll_runs(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,payroll_run_id,employee_reference,component_code)
);
CREATE INDEX IF NOT EXISTS idx_payroll_lines_run ON payroll_run_lines(company_id,payroll_run_id);
CREATE TABLE IF NOT EXISTS payroll_statutory_liabilities (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, payroll_run_id TEXT NOT NULL,
 authority_code TEXT NOT NULL, liability_type TEXT NOT NULL CHECK(liability_type IN ('income_tax','provident_fund','esi','professional_tax','other')),
 due_date TEXT NOT NULL, currency TEXT NOT NULL CHECK(length(currency)=3), assessed_minor INTEGER NOT NULL CHECK(assessed_minor>=0),
 paid_minor INTEGER NOT NULL DEFAULT 0 CHECK(paid_minor>=0 AND paid_minor<=assessed_minor), liability_journal_id TEXT,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','part_paid','paid','disputed')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(liability_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,payroll_run_id,authority_code,liability_type), UNIQUE(id,company_id),
 FOREIGN KEY(payroll_run_id,company_id) REFERENCES payroll_runs(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_payroll_statutory_due ON payroll_statutory_liabilities(company_id,status,due_date);
CREATE TABLE IF NOT EXISTS payroll_statutory_payments (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, liability_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), payment_date TEXT NOT NULL, payment_reference TEXT NOT NULL,
 journal_entry_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(liability_id,company_id) REFERENCES payroll_statutory_liabilities(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,idempotency_key), UNIQUE(company_id,payment_reference)
);
CREATE TABLE IF NOT EXISTS payroll_net_payments (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, payroll_run_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), payment_date TEXT NOT NULL, payment_reference TEXT NOT NULL,
 journal_entry_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(payroll_run_id,company_id) REFERENCES payroll_runs(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,idempotency_key), UNIQUE(company_id,payment_reference)
);
CREATE TABLE IF NOT EXISTS fixed_asset_depreciation_runs (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, asset_id TEXT NOT NULL,
 period_start TEXT NOT NULL, period_end TEXT NOT NULL, depreciation_minor INTEGER NOT NULL CHECK(depreciation_minor>0),
 opening_accumulated_minor INTEGER NOT NULL CHECK(opening_accumulated_minor>=0),
 closing_accumulated_minor INTEGER NOT NULL CHECK(closing_accumulated_minor>=opening_accumulated_minor),
 journal_entry_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(period_end>=period_start),
 CHECK(closing_accumulated_minor=opening_accumulated_minor+depreciation_minor),
 FOREIGN KEY(asset_id,company_id) REFERENCES fixed_assets(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,asset_id,period_start,period_end)
);
CREATE INDEX IF NOT EXISTS idx_asset_depreciation_period ON fixed_asset_depreciation_runs(company_id,period_end);
CREATE TABLE IF NOT EXISTS finance_loans (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, lender_name TEXT NOT NULL, reference TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(length(currency)=3), principal_minor INTEGER NOT NULL CHECK(principal_minor>0),
 outstanding_principal_minor INTEGER NOT NULL CHECK(outstanding_principal_minor>=0 AND outstanding_principal_minor<=principal_minor),
 annual_interest_bps INTEGER NOT NULL CHECK(annual_interest_bps BETWEEN 0 AND 100000),
 compounding TEXT NOT NULL DEFAULT 'monthly' CHECK(compounding IN ('simple','monthly')),
 start_date TEXT NOT NULL, maturity_date TEXT NOT NULL, disbursement_journal_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','repaid','defaulted','cancelled')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(maturity_date>=start_date), FOREIGN KEY(disbursement_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,reference), UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_finance_loans_status ON finance_loans(company_id,status,maturity_date);
CREATE TABLE IF NOT EXISTS finance_loan_installments (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, loan_id TEXT NOT NULL,
 installment_number INTEGER NOT NULL CHECK(installment_number>0), due_date TEXT NOT NULL,
 opening_principal_minor INTEGER NOT NULL CHECK(opening_principal_minor>=0), principal_due_minor INTEGER NOT NULL CHECK(principal_due_minor>=0),
 interest_due_minor INTEGER NOT NULL CHECK(interest_due_minor>=0), principal_paid_minor INTEGER NOT NULL DEFAULT 0 CHECK(principal_paid_minor>=0 AND principal_paid_minor<=principal_due_minor),
 interest_paid_minor INTEGER NOT NULL DEFAULT 0 CHECK(interest_paid_minor>=0 AND interest_paid_minor<=interest_due_minor), payment_journal_id TEXT,
 status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','part_paid','paid','overdue')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(loan_id,company_id) REFERENCES finance_loans(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(payment_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,loan_id,installment_number)
);
CREATE INDEX IF NOT EXISTS idx_loan_installments_due ON finance_loan_installments(company_id,status,due_date);
CREATE TABLE IF NOT EXISTS finance_fx_revaluations (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, account_code TEXT NOT NULL,
 foreign_currency TEXT NOT NULL CHECK(length(foreign_currency)=3), base_currency TEXT NOT NULL CHECK(length(base_currency)=3),
 valuation_date TEXT NOT NULL, foreign_balance_minor INTEGER NOT NULL, prior_rate REAL NOT NULL CHECK(prior_rate>0),
 closing_rate REAL NOT NULL CHECK(closing_rate>0), prior_base_minor INTEGER NOT NULL, closing_base_minor INTEGER NOT NULL,
 difference_base_minor INTEGER NOT NULL, balance_source TEXT NOT NULL DEFAULT 'user_attested' CHECK(balance_source IN ('bank_statement','customer_subledger','supplier_subledger','loan_register','manual_reconciled','user_attested')), journal_entry_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(company_id,account_code) REFERENCES ledger_accounts(company_id,code) ON DELETE RESTRICT,
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,account_code,foreign_currency,valuation_date)
);
CREATE TABLE IF NOT EXISTS finance_credit_debit_notes (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 note_type TEXT NOT NULL CHECK(note_type IN ('credit','debit')), direction TEXT NOT NULL CHECK(direction IN ('customer','supplier')),
 party_key TEXT NOT NULL, note_number TEXT NOT NULL, original_journal_id TEXT NOT NULL, note_journal_id TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(length(currency)=3), amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 tax_minor INTEGER NOT NULL DEFAULT 0 CHECK(tax_minor>=0 AND tax_minor<=amount_minor), reason TEXT NOT NULL, refund_journal_id TEXT,
 status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('draft','posted','refunded','cancelled')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(original_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(note_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(refund_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,note_number)
);
CREATE TABLE IF NOT EXISTS recurring_finance_documents (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 document_type TEXT NOT NULL CHECK(document_type IN ('customer_invoice','supplier_bill')), party_key TEXT NOT NULL,
 template_json TEXT NOT NULL, currency TEXT NOT NULL CHECK(length(currency)=3),
 frequency TEXT NOT NULL CHECK(frequency IN ('weekly','monthly','quarterly','yearly')),
 interval_count INTEGER NOT NULL DEFAULT 1 CHECK(interval_count BETWEEN 1 AND 120), next_run_date TEXT NOT NULL, end_date TEXT,
 last_generated_date TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','completed')),
 created_by TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(end_date IS NULL OR end_date>=next_run_date), UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_recurring_finance_due ON recurring_finance_documents(company_id,status,next_run_date);
CREATE TABLE IF NOT EXISTS recurring_finance_document_runs (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, schedule_id TEXT NOT NULL,
 scheduled_date TEXT NOT NULL, generated_journal_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(schedule_id,company_id) REFERENCES recurring_finance_documents(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(generated_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,schedule_id,scheduled_date)
);
CREATE TABLE IF NOT EXISTS accounting_periods (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, period_name TEXT NOT NULL,
 start_date TEXT NOT NULL, end_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closing','closed','reopened')),
 closed_by TEXT, closed_at TEXT, reopened_by TEXT, reopened_at TEXT, closing_journal_id TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(end_date>=start_date),
 FOREIGN KEY(closing_journal_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT,
 UNIQUE(company_id,period_name), UNIQUE(company_id,start_date,end_date)
);
CREATE INDEX IF NOT EXISTS idx_accounting_periods_range ON accounting_periods(company_id,start_date,end_date,status);
CREATE TABLE IF NOT EXISTS finance_idempotency_keys (
 company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT, operation TEXT NOT NULL, idempotency_key TEXT NOT NULL,
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64), response_json TEXT, resource_id TEXT,
 status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','completed','failed')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, completed_at TEXT, PRIMARY KEY(company_id,operation,idempotency_key)
);
CREATE TABLE IF NOT EXISTS finance_recovery_operations (
 id TEXT PRIMARY KEY, company_id TEXT REFERENCES companies(id) ON DELETE RESTRICT,
 operation_type TEXT NOT NULL CHECK(operation_type IN ('upload','posting','bank_import','bank_payment','backup','restore')),
 resource_id TEXT, idempotency_key TEXT, status TEXT NOT NULL CHECK(status IN ('started','succeeded','failed','rolled_back','verified')),
 attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt>0), error_code TEXT, error_summary TEXT,
 verification_json TEXT NOT NULL DEFAULT '{}', started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_finance_recovery_status ON finance_recovery_operations(status,started_at);
CREATE TABLE IF NOT EXISTS finance_backup_restore_drills (
 id TEXT PRIMARY KEY, provider TEXT NOT NULL, backup_reference TEXT NOT NULL, restore_reference TEXT,
 status TEXT NOT NULL CHECK(status IN ('planned','running','passed','failed')), started_at TEXT NOT NULL,
 finished_at TEXT, verification_json TEXT NOT NULL DEFAULT '{}', error_summary TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bank_reconciliations (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL, account_code TEXT NOT NULL,
 statement_start TEXT NOT NULL, statement_end TEXT NOT NULL, statement_closing_minor INTEGER NOT NULL,
 book_closing_minor INTEGER NOT NULL, difference_minor INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('in_progress','reconciled')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reconciled_at TEXT,
 FOREIGN KEY(company_id,account_code) REFERENCES ledger_accounts(company_id,code)
);
CREATE TABLE IF NOT EXISTS bank_reconciliation_lines (
 id INTEGER PRIMARY KEY AUTOINCREMENT, reconciliation_id TEXT NOT NULL, company_id TEXT NOT NULL,
 journal_entry_id TEXT NOT NULL, statement_amount_minor INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(reconciliation_id,journal_entry_id),
 FOREIGN KEY(reconciliation_id) REFERENCES bank_reconciliations(id) ON DELETE RESTRICT,
 FOREIGN KEY(journal_entry_id,company_id) REFERENCES journal_entries(id,company_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_reconciliation_entry_once ON bank_reconciliation_lines(company_id,journal_entry_id);

`);
const payrollPaymentColumns=new Set(db.prepare("PRAGMA table_info(payroll_statutory_payments)").all().map(column=>column.name));
if(!payrollPaymentColumns.has('employee_amount_minor'))db.exec('ALTER TABLE payroll_statutory_payments ADD COLUMN employee_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(employee_amount_minor>=0)');
if(!payrollPaymentColumns.has('employer_amount_minor'))db.exec('ALTER TABLE payroll_statutory_payments ADD COLUMN employer_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(employer_amount_minor>=0)');
if(!payrollPaymentColumns.has('request_hash'))db.exec('ALTER TABLE payroll_statutory_payments ADD COLUMN request_hash TEXT');
const fxEvidenceColumns=new Set(db.prepare("PRAGMA table_info(finance_fx_revaluations)").all().map(column=>column.name));
if(!fxEvidenceColumns.has('evidence_reference'))db.exec('ALTER TABLE finance_fx_revaluations ADD COLUMN evidence_reference TEXT');
const fxRevaluationColumns=new Set(db.prepare("PRAGMA table_info(finance_fx_revaluations)").all().map(column=>column.name));
if(!fxRevaluationColumns.has('balance_source'))db.exec("ALTER TABLE finance_fx_revaluations ADD COLUMN balance_source TEXT NOT NULL DEFAULT 'user_attested'");
const auditColumns=new Set(db.prepare("PRAGMA table_info(ledger_audit_events)").all().map(column=>column.name));
if(!auditColumns.has('actor_user_id'))db.exec('ALTER TABLE ledger_audit_events ADD COLUMN actor_user_id TEXT');
const journalFxColumns=new Set(db.prepare("PRAGMA table_info(journal_entries)").all().map(column=>column.name));
for(const [name,type] of [['transaction_currency','TEXT'],['foreign_total_minor','INTEGER'],['exchange_rate','REAL'],['fx_rate_source','TEXT'],['fx_rate_date','TEXT'],['fx_rate_fetched_at','TEXT']]){
  if(!journalFxColumns.has(name))db.exec('ALTER TABLE journal_entries ADD COLUMN '+name+' '+type);
}
const referenceColumns=new Set(db.prepare("PRAGMA table_info(ledger_references)").all().map(column=>column.name));
for(const [name,type] of [['transaction_currency','TEXT'],['foreign_amount_minor','INTEGER'],['exchange_rate','REAL'],['fx_rate_source','TEXT'],['fx_rate_date','TEXT']]){
  if(!referenceColumns.has(name))db.exec('ALTER TABLE ledger_references ADD COLUMN '+name+' '+type);
}
const settlementFxColumns=new Set(db.prepare("PRAGMA table_info(ledger_settlements)").all().map(column=>column.name));
for(const [name,type] of [['transaction_currency','TEXT'],['foreign_amount_minor','INTEGER'],['carrying_amount_minor','INTEGER'],['settlement_exchange_rate','REAL'],['fx_rate_source','TEXT'],['fx_rate_date','TEXT'],['realized_fx_minor','INTEGER NOT NULL DEFAULT 0'],['realized_fx_direction',"TEXT NOT NULL DEFAULT 'legacy_unverified'"]]){
  if(!settlementFxColumns.has(name))db.exec('ALTER TABLE ledger_settlements ADD COLUMN '+name+' '+type);
}
db.exec(`UPDATE ledger_settlements SET realized_fx_minor=0,realized_fx_direction='none'
  WHERE EXISTS(SELECT 1 FROM journal_entries source JOIN companies c ON c.id=ledger_settlements.company_id
    WHERE source.id=ledger_settlements.source_journal_entry_id AND source.company_id=ledger_settlements.company_id
      AND (source.transaction_currency IS NULL OR upper(source.transaction_currency)=upper(c.base_currency)))`);
if(!referenceColumns.has('due_date'))db.exec('ALTER TABLE ledger_references ADD COLUMN due_date TEXT');
if(!referenceColumns.has('expected_date'))db.exec('ALTER TABLE ledger_references ADD COLUMN expected_date TEXT');
const supportColumns=new Set(db.prepare("PRAGMA table_info(support_tickets)").all().map(column=>column.name));
if(!supportColumns.has('company_id'))db.exec('ALTER TABLE support_tickets ADD COLUMN company_id TEXT');
if(!supportColumns.has('submitted_by'))db.exec('ALTER TABLE support_tickets ADD COLUMN submitted_by TEXT');
const ledgerAccountsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ledger_accounts'").get()?.sql || '';
if (!ledgerAccountsSchema.includes("'contra_income'")) {
  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE ledger_accounts_new (
        company_id TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
        account_type TEXT NOT NULL CHECK(account_type IN ('asset','contra_asset','liability','equity','income','contra_income','expense')),
        normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
        PRIMARY KEY(company_id,code), FOREIGN KEY(company_id) REFERENCES companies(id)
      );
      INSERT INTO ledger_accounts_new(company_id,code,name,account_type,normal_balance,is_active)
        SELECT company_id,code,name,account_type,normal_balance,is_active FROM ledger_accounts;
      DROP TABLE ledger_accounts;
      ALTER TABLE ledger_accounts_new RENAME TO ledger_accounts;
      COMMIT;`);
  } catch (migrationError) {
    try { db.exec('ROLLBACK'); } catch {}
    throw migrationError;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

db.prepare(`INSERT OR IGNORE INTO companies(id,name,base_currency) VALUES(?,?,?)`)
  .run('demo-company', 'AUREX Demo Company', 'INR');
const seedLedgerAccount = db.prepare(`INSERT OR IGNORE INTO ledger_accounts
  (company_id,code,name,account_type,normal_balance) VALUES(?,?,?,?,?)`);
for (const account of DEFAULT_CHART_OF_ACCOUNTS) {
  seedLedgerAccount.run('demo-company',account.code,account.name,account.type,account.normalBalance);
}

const appUserColumns=new Set(db.prepare("PRAGMA table_info(app_users)").all().map(column=>column.name));
if(!appUserColumns.has('company_id'))db.exec("ALTER TABLE app_users ADD COLUMN company_id TEXT NOT NULL DEFAULT 'demo-company'");
if(!appUserColumns.has('role'))db.exec("ALTER TABLE app_users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
if(!appUserColumns.has('departments_json'))db.exec("ALTER TABLE app_users ADD COLUMN departments_json TEXT NOT NULL DEFAULT '[\"finance\"]'");
db.exec("CREATE INDEX IF NOT EXISTS idx_app_users_company ON app_users(company_id,active)");
ensureAutonomySchema(db);
ensureFxSchema(db);
} else {
  const migrationState = await db.query("SELECT 1 FROM public.aurex_schema_migrations WHERE version='0004_finance_workspace_state.sql' LIMIT 1");
  if (!migrationState.rowCount) {
    throw new Error('AUREX PostgreSQL migrations are incomplete. Run npm run db:migrate:pg before starting the server.');
  }
  ensureAutonomySchema(db);
  ensureFxSchema(db);
}
if (!isPostgresMode) {
  db.exec(`CREATE TABLE IF NOT EXISTS finance_workspace_state (
    company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
}
const databaseBackup = isPostgresMode ? { stop() {} } : startDatabaseBackup(db,{databasePath:process.env.DB_PATH,backupDirectory:process.env.BACKUP_DIR,onError:error=>console.error('AUREX database backup failed:',error?.message||error)});

// Render terminates HTTPS at its edge proxy. Trust only the first proxy hop.
app.set('trust proxy', 1);

// Redirect plaintext production requests before issuing HTTP Basic credentials.
// Render terminates TLS at its trusted edge proxy; req.secure reflects X-Forwarded-Proto.
app.use((req,res,next) => {
  if (process.env.NODE_ENV === 'production' && !req.secure) return res.redirect(308, 'https://' + req.get('host') + req.originalUrl);
  next();
});

// Development and automated tests may run without the shared gate. Production must fail closed.
const {accessUsername,accessPassword,accessGateEnabled}=readPreviewAccessConfig();
function requirePersistentTenantData(_req,res,next){
  if(!accessGateEnabled)return res.status(503).json({error:'Protected preview access credentials are not configured.'});
  if(isPostgresMode)return next();
  // Explicit prototype mode permits disposable SQLite data on the isolated preview service only.
  if(process.env.AUREX_DEMO_MODE==='1')return next();
  if(!process.env.DB_PATH)return res.status(503).json({error:'Persistent database storage is not configured.'});
  next();
}
const previewAuthLimiter = rateLimit({windowMs:15*60_000,limit:20,skipSuccessfulRequests:true,standardHeaders:true,legacyHeaders:false,handler:(_req,res)=>res.status(429).json({error:'Too many requests. Please wait a minute and try again.'})});
app.use((req,res,next)=>accessGateEnabled?previewAuthLimiter(req,res,next):next());
function constantTimeTextEqual(actual, expected) {
  const a = Buffer.from(String(actual));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a,b);
}
// HTTP Basic preview authentication removed: the prototype uses its employee session flow.

app.use(helmet({
  hsts: process.env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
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
      formAction: ["'self'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
    }
  },
  referrerPolicy: { policy: 'no-referrer' },
  crossOriginEmbedderPolicy: false
}));

// Employee authentication, CSRF protection and server-side department/tenant authorization are enforced below.
// Keep the separate hosted HTTP Basic Access gate enabled as an additional preview perimeter control.
app.use((req,res,next) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Pragma','no-cache');
  res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
  if (accessGateEnabled && ['POST','PUT','PATCH','DELETE'].includes(req.method)) {
    const expectedOrigin = `${req.protocol}://${req.get('host')}`;
    if (!req.headers.origin || req.headers.origin !== expectedOrigin || req.get('sec-fetch-site') === 'cross-site') {
      return res.status(403).json({error:'Cross-origin or origin-less state-changing request blocked.'});
    }
  }
  next();
});

app.use('/api', rateLimit({windowMs:60_000,limit:120,standardHeaders:true,legacyHeaders:false,skip:req=>['GET','HEAD','OPTIONS'].includes(req.method)}));
app.use(express.json({limit:'22mb',strict:true}));
const SESSION_TTL_MS=12*60*60*1000;
const sessionLimiter=rateLimit({windowMs:15*60_000,limit:10,standardHeaders:true,legacyHeaders:false});
function readCookie(req,name){
 const raw=String(req.headers.cookie||'');
 for(const part of raw.split(';')){const i=part.indexOf('=');if(i>0&&part.slice(0,i).trim()===name)return decodeURIComponent(part.slice(i+1).trim());}
 return '';
}
function writeSessionCookie(res,token,maxAge){
 const secure=(process.env.NODE_ENV==='production'||process.env.RENDER_SERVICE_ID)?' Secure;':'';
 res.setHeader('Set-Cookie',`aurex_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge};${secure}`);
}
function clearSessionCookie(res){
 const secure=(process.env.NODE_ENV==='production'||process.env.RENDER_SERVICE_ID)?' Secure;':'';
 res.setHeader('Set-Cookie',`aurex_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0;${secure}`);
}
function requireEmployeeSession(req,res,next){
 if(['/health','/auth/login','/auth/bootstrap-admin','/auth/logout','/auth/session','/auth/status','/auth/bootstrap-developer'].includes(req.path))return next();
 const run=async()=>{
  const token=readCookie(req,'aurex_session');
  if(!token)return res.status(401).json({error:'Sign in with your employee account to continue.'});
  const hash=crypto.createHash('sha256').update(token).digest('hex');
  const row=await db.prepare(`SELECT s.id AS session_id,s.expires_at,s.csrf_token,u.id,u.email,u.company_id,u.role,u.departments_json
   FROM app_sessions s JOIN app_users u ON u.id=s.user_id WHERE s.token_hash=? AND u.active=1`).get(hash);
  if(!row||Date.parse(row.expires_at)<=Date.now()){
   if(row)await db.prepare('DELETE FROM app_sessions WHERE id=?').run(row.session_id);
   clearSessionCookie(res);return res.status(401).json({error:'Your session expired. Please sign in again.'});
  }
  const departments=Array.isArray(row.departments_json)?row.departments_json:(()=>{try{return JSON.parse(row.departments_json||'[]')}catch{return []}})();
  req.user={id:row.id,email:row.email,company_id:row.company_id,role:row.role,departments,sessionId:row.session_id};
  if(!['GET','HEAD','OPTIONS'].includes(req.method)){
   const suppliedCsrf=String(req.get('x-aurex-csrf')||'');
   if(!constantTimeTextEqual(suppliedCsrf,row.csrf_token))return res.status(403).json({error:'The request security token is missing or expired. Refresh the page and try again.'});
   const origin=req.get('origin');
   if(origin&&origin!==`${req.protocol}://${req.get('host')}`)return res.status(403).json({error:'Cross-origin request blocked.'});
  }
  if(req.path.startsWith('/account/')&&req.path!=='/account/change-password'&&!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator access is required.'});
  if(req.path.startsWith('/backup/')&&!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator access is required.'});
  if(req.path.startsWith('/platform/')&&req.user.role!=='developer')return res.status(403).json({error:'Platform developer access is required.'});
  if(req.path.startsWith('/departments/sales/')&&!['admin','developer'].includes(req.user.role)&&!req.user.departments.includes('sales'))return res.status(403).json({error:'Your account is not authorized for Sales.'});
  if(req.path.startsWith('/departments/workforce/')&&!['admin','developer'].includes(req.user.role)&&!req.user.departments.includes('workforce'))return res.status(403).json({error:'Your account is not authorized for Workforce / HR.'});
  if(/^\/(ledger|finance|banking|tax|bank-statement|company-documents|budgets|fx|autonomy|ai|documents|clients)(\/|$)/.test(req.path)&&req.user.role!=='developer'&&!req.user.departments.includes('finance'))return res.status(403).json({error:'Your account is not authorized for Finance.'});
  if(req.user.role!=='developer'&&req.user.role!=='admin'){
   const featureKey=financeFeatureForRequest(req.path,req.body);
   if(featureKey&&isPostgresMode){
    const permission=await db.prepare('SELECT allowed FROM app_user_feature_permissions WHERE user_id=? AND company_id=? AND feature_key=?').get(req.user.id,req.user.company_id,featureKey);
    if(!hasFinanceFeatureAccess({departments:req.user.departments||[],featureKey,permission}))return res.status(403).json({error:'Your account is not authorized for this Finance feature.'});
   }
  }
  if(req.path.startsWith('/settings/')&&req.user.role!=='developer'&&req.user.role!=='admin'&&!req.user.departments.includes('finance'))return res.status(403).json({error:'Your account is not authorized for company settings.'});
  await db.prepare('UPDATE app_sessions SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?').run(row.session_id);
  next();
 };
 run().catch(next);
}
app.use('/api',requireEmployeeSession);
// Never accept business-data writes against an ephemeral deployment filesystem.
if (process.env.NODE_ENV === 'production' || process.env.RENDER_SERVICE_ID) {
  app.use('/api', (req,res,next) => {
    if (req.path === '/health') return next();
    return requirePersistentTenantData(req,res,next);
  });
}

app.use(express.static(path.join(__dirname,'public'),{dotfiles:'deny',index:false,fallthrough:true}));

const aiLimiter = rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false});
const openai = process.env.OPENAI_API_KEY ? new OpenAI({apiKey:process.env.OPENAI_API_KEY,timeout:30_000,maxRetries:2}) : null;
const autonomyMonitor = startAutonomyMonitor(db,{intervalMs:1000,onError:error=>console.error('AUREX monitoring loop error:',error?.message||error)});
const predictiveAnomalyMonitor = startPredictiveAnomalyMonitor(db,{intervalMs:Number(process.env.AI_ANOMALY_INTERVAL_MS)||300000,onError:error=>console.error('AUREX predictive anomaly scan failed:',error?.message||error)});
const documentWorker = startDocumentWorker(db,openai,{intervalMs:1000,storage:documentStorage,onError:(error,id)=>console.error('AUREX document processing failed:',id,error?.message||error)});
const recurringFinanceScheduler = isPostgresMode ? startRecurringFinanceScheduler(db,{intervalMs:Number(process.env.FINANCE_RECURRING_INTERVAL_MS)||60_000}) : {stop(){}};

const supportLimiter = rateLimit({windowMs:60_000,limit:5,standardHeaders:true,legacyHeaders:false});
const supportMailerReady = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
let supportTransport = null;
if (supportMailerReady) {
  const nodemailer = (await import('nodemailer')).default;
  supportTransport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: {user: process.env.SMTP_USER, pass: process.env.SMTP_PASS}
  });
}
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'vickyhavoc075@gmail.com';
if (isPostgresMode) app.use('/api', createPostgresRouter({db,accessGateEnabled,documentStorage,openai,supportTransport,supportEmail:SUPPORT_EMAIL}));

// Employee account provisioning. Administrator access is enforced by the employee session.
const selfRegistrationEnabled=false;
const emailVerificationEnabled=false; // Email verification requires a separately verified SMTP workflow.
const userManagementLimiter = rateLimit({windowMs:60_000,limit:12,standardHeaders:true,legacyHeaders:false});
const scryptAsync = (password,salt) => new Promise((resolve,reject) => crypto.scrypt(password,salt,64,(err,key)=>err?reject(err):resolve(key)));
async function hashAccountPassword(password,salt=crypto.randomBytes(16).toString('hex')) {
  const hash=await scryptAsync(password,salt);
  return {salt,hash:hash.toString('hex')};
}
function accountManagementRequired(req,res,next) {
  if(req.path.endsWith('/auth/bootstrap-admin')){
    if(process.env.NODE_ENV==='production'&&!accessGateEnabled)return res.status(503).json({error:'Protected preview access must be configured before the first administrator can be created.'});
    return next();
  }
  if(!req.user||!['admin','developer'].includes(req.user.role))return res.status(403).json({error:'Administrator access is required.'});
  next();
}
app.get('/api/auth/status',(req,res)=>res.json({hasUsers:process.env.AUREX_DEMO_MODE==='1'||db.prepare('SELECT COUNT(*) AS count FROM app_users').get().count>0}));
app.post('/api/auth/bootstrap-developer',sessionLimiter,async(req,res)=>{
 try{
  const configured=String(process.env.AUREX_PLATFORM_BOOTSTRAP_SECRET||''),provided=String(req.headers['x-aurex-platform-bootstrap']||'');
  if(configured.length<32||!constantTimeTextEqual(provided,configured))return res.status(403).json({error:'Platform bootstrap is not authorized. Configure the platform bootstrap secret and try again.'});
  if(db.prepare("SELECT COUNT(*) AS count FROM app_users WHERE role='developer'").get().count)return res.status(409).json({error:'A platform developer account already exists.'});
  const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>180)return res.status(400).json({error:'Enter a valid platform email.'});
  if(db.prepare('SELECT 1 FROM app_users WHERE email=?').get(email))return res.status(409).json({error:'That email address already has an AUREX account.'});
  if(password.length<12||password.length>128)return res.status(400).json({error:'Use a password between 12 and 128 characters.'});
  const {salt,hash}=await hashAccountPassword(password),id=crypto.randomUUID();
  db.prepare("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES(?,?,?,?,1,0,'demo-company','developer',?)").run(id,email,hash,salt,JSON.stringify([]));
  res.status(201).json({created:true});
 }catch(error){res.status(500).json({error:'Platform developer account could not be created.'})}
});
app.get('/api/platform/companies',(req,res)=>{
 const rows=db.prepare(`SELECT c.id,c.name,c.base_currency,c.display_currency,c.created_at,
  (SELECT COUNT(*) FROM app_users u WHERE u.company_id=c.id AND u.active=1) AS active_users
  FROM companies c WHERE c.id<>'demo-company' ORDER BY c.created_at DESC`).all();
 res.json({companies:rows});
});
app.post('/api/platform/companies',userManagementLimiter,async(req,res)=>{
 if(process.env.AUREX_DEMO_MODE==='1')return res.status(404).json({error:'Company workspace creation is disabled in prototype demo mode.'});
 try{
  const name=String(req.body?.name||'').trim().slice(0,140),email=String(req.body?.adminEmail||'').trim().toLowerCase(),password=String(req.body?.adminPassword||'');
  if(!name)return res.status(400).json({error:'Enter the company name.'});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>180)return res.status(400).json({error:'Enter a valid company administrator email.'});
  if(password.length<12||password.length>128)return res.status(400).json({error:'The administrator password must be between 12 and 128 characters.'});
  if(db.prepare('SELECT 1 FROM app_users WHERE email=?').get(email))return res.status(409).json({error:'That email address already has an AUREX account.'});
  const companyId=crypto.randomUUID(),userId=crypto.randomUUID(),{salt,hash}=await hashAccountPassword(password);
  const create=db.transaction(()=>{
   db.prepare('INSERT INTO companies(id,name,base_currency) VALUES(?,?,?)').run(companyId,name,'INR');
   const insert=db.prepare('INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES(?,?,?,?,?)');
   for(const account of DEFAULT_CHART_OF_ACCOUNTS)insert.run(companyId,account.code,account.name,account.type,account.normalBalance);
   db.prepare("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES(?,?,?,?,1,0,?,'admin',?)").run(userId,email,hash,salt,companyId,JSON.stringify(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']));
   db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(companyId,req.user.id,'company_workspace_created',companyId,JSON.stringify({name,adminEmail:email}));
  });
  create();res.status(201).json({companyId,name,adminEmail:email});
 }catch(error){res.status(500).json({error:'Company workspace could not be created.'})}
});

app.post('/api/auth/bootstrap-admin',sessionLimiter,accountManagementRequired,async(req,res)=>{
 if(process.env.AUREX_DEMO_MODE==='1')return res.status(404).json({error:'Workspace creation is disabled in prototype demo mode.'});
 try{
  if(db.prepare('SELECT COUNT(*) AS count FROM app_users').get().count)return res.status(409).json({error:'An employee account already exists.'});
  const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>180)return res.status(400).json({error:'Enter a valid administrator email.'});
  if(password.length<12||password.length>128)return res.status(400).json({error:'Use a password between 12 and 128 characters.'});
  const companyName=String(req.body?.companyName||'').trim().slice(0,140);
  if(!companyName)return res.status(400).json({error:'Enter your company name to create its workspace.'});
  const {salt,hash}=await hashAccountPassword(password),id=crypto.randomUUID(),companyId=crypto.randomUUID();
  const createCompany=db.transaction(()=>{
   if(db.prepare('SELECT COUNT(*) AS count FROM app_users').get().count)throw new Error('An administrator account was already created. Sign in instead.');
   db.prepare('INSERT INTO companies(id,name,base_currency) VALUES(?,?,?)').run(companyId,companyName,'INR');
   const insert=db.prepare('INSERT INTO ledger_accounts(company_id,code,name,account_type,normal_balance) VALUES(?,?,?,?,?)');
   for(const account of DEFAULT_CHART_OF_ACCOUNTS)insert.run(companyId,account.code,account.name,account.type,account.normalBalance);
   db.prepare("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES(?,?,?,?,1,0,?,'admin',?)").run(id,email,hash,salt,companyId,JSON.stringify(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']));
   db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(companyId,id,'company_workspace_created',companyId,JSON.stringify({name:companyName,adminEmail:email,initialSetup:true}));
  });
  createCompany();
  res.status(201).json({created:true,companyName});
 }catch(error){res.status(500).json({error:'Administrator account could not be created.'})}
});
app.post('/api/auth/login',sessionLimiter,async(req,res)=>{
 try{
  const email=String(req.body?.email||'').trim().toLowerCase(),password=String(req.body?.password||'');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<12||password.length>128)return res.status(400).json({error:'Enter your registered work email and password.'});
  if(process.env.AUREX_DEMO_MODE==='1'){
   const demoEmail=String(process.env.AUREX_DEMO_LOGIN_EMAIL||'demo@aurex.local').trim().toLowerCase();
   const demoPassword=String(process.env.AUREX_DEMO_LOGIN_PASSWORD||'');
   if(!demoPassword||email!==demoEmail||!constantTimeTextEqual(password,demoPassword))return res.status(401).json({error:'The demo login details are incorrect.'});
   const {salt,hash}=await hashAccountPassword(demoPassword);
   const departments=JSON.stringify(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
   let demoUser=db.prepare('SELECT id FROM app_users WHERE email=?').get(demoEmail);
   if(!demoUser){
    const id=crypto.randomUUID();
    db.prepare("INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES(?,?,?,?,TRUE,TRUE,'demo-company','admin',?)").run(id,demoEmail,hash,salt,departments);
   }else{
    db.prepare("UPDATE app_users SET password_hash=?,password_salt=?,active=1,email_verified=1,company_id='demo-company',role='admin',departments_json=? WHERE id=?").run(hash,salt,departments,demoUser.id);
   }
  }
  const user=db.prepare('SELECT id,email,password_hash,password_salt,active,company_id,role,departments_json FROM app_users WHERE email=?').get(email);
  if(!user||user.active!==1)return res.status(401).json({error:'The email or password is incorrect.'});
  const actual=await scryptAsync(password,user.password_salt),expected=Buffer.from(user.password_hash,'hex');
  if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return res.status(401).json({error:'The email or password is incorrect.'});
  const token=crypto.randomBytes(32).toString('base64url'),csrfToken=crypto.randomBytes(24).toString('base64url'),expires=new Date(Date.now()+SESSION_TTL_MS).toISOString();
  db.prepare('DELETE FROM app_sessions WHERE user_id=? OR expires_at<=?').run(user.id,new Date().toISOString());
  db.prepare('INSERT INTO app_sessions(id,user_id,token_hash,csrf_token,expires_at) VALUES(?,?,?,?,?)').run(crypto.randomUUID(),user.id,crypto.createHash('sha256').update(token).digest('hex'),csrfToken,expires);
  writeSessionCookie(res,token,SESSION_TTL_MS/1000);
  res.json({authenticated:true,user:{id:user.id,email:user.email,companyId:user.company_id,role:user.role,departments:JSON.parse(user.departments_json||'[]')},csrfToken,expiresAt:expires});
 }catch(error){res.status(500).json({error:'Sign-in could not be completed.'})}
});
app.get('/api/auth/session',(req,res)=>{
 const token=readCookie(req,'aurex_session');if(!token)return res.status(401).json({authenticated:false});
 const row=db.prepare(`SELECT s.expires_at,s.csrf_token,u.id,u.email,u.company_id,u.role,u.departments_json FROM app_sessions s JOIN app_users u ON u.id=s.user_id WHERE s.token_hash=? AND u.active=1`).get(crypto.createHash('sha256').update(token).digest('hex'));
 if(!row||Date.parse(row.expires_at)<=Date.now())return res.status(401).json({authenticated:false});
 res.json({authenticated:true,user:{id:row.id,email:row.email,companyId:row.company_id,role:row.role,departments:JSON.parse(row.departments_json||'[]')},csrfToken:row.csrf_token,expiresAt:row.expires_at});
});
app.post('/api/auth/logout',(req,res)=>{
 const token=readCookie(req,'aurex_session');if(token)db.prepare('DELETE FROM app_sessions WHERE token_hash=?').run(crypto.createHash('sha256').update(token).digest('hex'));
 clearSessionCookie(res);res.json({loggedOut:true});
});
app.get('/api/account/config', accountManagementRequired, (_req,res) => {
 res.json({maxActiveUsers:3,selfRegistrationEnabled,emailVerificationEnabled,signInEnabled:true});
});
app.get('/api/account/users', accountManagementRequired, userManagementLimiter, async (req,res) => {
  try {
    const users=await db.prepare('SELECT id,email,active,email_verified,role,departments_json,created_at FROM app_users WHERE company_id=? ORDER BY created_at,id').all(req.user.company_id);
    res.json({activeCount:users.filter(u=>Number(u.active)===1||u.active===true).length,users:users.map(u=>({id:u.id,email:u.email,active:Number(u.active)===1||u.active===true,emailVerified:Number(u.email_verified)===1||u.email_verified===true,role:u.role,departments:Array.isArray(u.departments_json)?u.departments_json:JSON.parse(u.departments_json||'[]'),createdAt:u.created_at}))});
  } catch (err) {
    console.error('BUSINEST employee list failed:',err?.message||err);
    res.status(500).json({error:'Employee accounts could not be loaded. Please retry.'});
  }
});
app.post('/api/account/users', accountManagementRequired, userManagementLimiter, async (req,res) => {
  try {
    const email=String(req.body?.email||'').trim().toLowerCase();
    const password=String(req.body?.password||'');
    const role=String(req.body?.role||'user');
    const departments=Array.isArray(req.body?.departments)?[...new Set(req.body.departments.map(value=>String(value).toLowerCase()))]:['finance'];
    const allowedDepartments=new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
    if(!['admin','user'].includes(role))return res.status(400).json({error:'Choose Admin or User. Developer access is reserved for platform operators.'});
    if(!departments.length||departments.some(value=>!allowedDepartments.has(value)))return res.status(400).json({error:'Select valid department permissions.'});
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>180) return res.status(400).json({error:'Enter a valid company email address.'});
    if (password.length<12 || password.length>128) return res.status(400).json({error:'The account password must be between 12 and 128 characters.'});
    if (await db.prepare('SELECT 1 FROM app_users WHERE lower(email)=lower(?)').get(email)) return res.status(409).json({error:'An account already exists for this email address.'});
    const countRow=await db.prepare('SELECT COUNT(*) AS count FROM app_users WHERE active=1 AND company_id=?').get(req.user.company_id);
    if(Number(countRow?.count||0)>=3)return res.status(409).json({error:'This company already has 3 active employees. Disable an existing employee before adding another.'});
    const {salt,hash}=await hashAccountPassword(password);
    const id=crypto.randomUUID();
    if(isPostgresMode){
      await db.runTransaction(async()=>{
        const current=await db.prepare('SELECT COUNT(*) AS count FROM app_users WHERE active=1 AND company_id=?').get(req.user.company_id);
        if(Number(current?.count||0)>=3)throw new Error('COMPANY_USER_LIMIT');
        await db.prepare('INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES(?,?,?,?,1,0,?,?,?)').run(id,email,hash,salt,req.user.company_id,role,JSON.stringify(departments));
        await db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'employee_created',id,JSON.stringify({email,role,departments}));
      });
    }else{
      db.transaction(()=>{
        const current=db.prepare('SELECT COUNT(*) AS count FROM app_users WHERE active=1 AND company_id=?').get(req.user.company_id);
        if(Number(current?.count||0)>=3)throw new Error('COMPANY_USER_LIMIT');
        db.prepare('INSERT INTO app_users(id,email,password_hash,password_salt,active,email_verified,company_id,role,departments_json) VALUES(?,?,?,?,1,0,?,?,?)').run(id,email,hash,salt,req.user.company_id,role,JSON.stringify(departments));
        db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'employee_created',id,JSON.stringify({email,role,departments}));
      })();
    }
    res.status(201).json({id,email,active:true,emailVerified:false,role,departments,message:'Employee account created and ready to sign in. Email verification is not enabled.'});
  } catch (err) {
    if (String(err?.code||'').startsWith('SQLITE_CONSTRAINT')||String(err?.code||'').startsWith('23505')) return res.status(409).json({error:'An account with that email already exists.'});
    if(err?.message==='COMPANY_USER_LIMIT')return res.status(409).json({error:'This company already has 3 active employees. Disable an existing employee before adding another.'});
    console.error('BUSINEST employee creation failed:',{message:err?.message,code:err?.code});
    res.status(500).json({error:'The user account could not be created. Please retry or contact support if the problem continues.'});
  }
});
app.put('/api/account/users/:id/permissions',accountManagementRequired,userManagementLimiter,(req,res)=>{
 const id=String(req.params.id||'');
 if(id===req.user.id)return res.status(400).json({error:'You cannot change your own administrator permissions.'});
 const role=String(req.body?.role||'user'),departments=Array.isArray(req.body?.departments)?[...new Set(req.body.departments.map(value=>String(value).toLowerCase()))]:[];
 const allowed=new Set(['finance','sales','inventory','workforce','procurement','customer_success','operations','risk','strategy']);
 if(!['admin','user'].includes(role))return res.status(400).json({error:'Choose Admin or User. Developer access is reserved for platform operators.'});
 if(!departments.length||departments.some(value=>!allowed.has(value)))return res.status(400).json({error:'Select valid department permissions.'});
 const update=db.transaction(()=>{const result=db.prepare('UPDATE app_users SET role=?,departments_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=?').run(role,JSON.stringify(departments),id,req.user.company_id);if(result.changes){db.prepare('DELETE FROM app_sessions WHERE user_id=?').run(id);db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'employee_permissions_changed',id,JSON.stringify({role,departments,sessionsRevoked:true}));}return result;});
 const result=update();if(!result.changes)return res.status(404).json({error:'Employee account not found.'});
 res.json({updated:true,role,departments,sessionsRevoked:true});
});
app.post('/api/account/users/:id/disable', accountManagementRequired, userManagementLimiter, (req,res) => {
  if(String(req.params.id||'')===req.user.id)return res.status(400).json({error:'You cannot disable your own account.'});
  const disable=db.transaction(()=>{const result=db.prepare('UPDATE app_users SET active=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=? AND active=1').run(String(req.params.id||''),req.user.company_id);if(result.changes){db.prepare('DELETE FROM app_sessions WHERE user_id=?').run(String(req.params.id||''));db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'employee_disabled',String(req.params.id||''),JSON.stringify({sessionsRevoked:true}));}return result;});
  const result=disable();
  if (!result.changes) return res.status(404).json({error:'Active user account not found.'});
  res.json({disabled:true,message:'Employee access disabled. One company user seat is now available.'});
});
app.post('/api/account/users/:id/enable',accountManagementRequired,userManagementLimiter,(req,res)=>{
 const activeCount=db.prepare('SELECT COUNT(*) AS count FROM app_users WHERE company_id=? AND active=1').get(req.user.company_id).count;
 if(activeCount>=3)return res.status(409).json({error:'This company already has 3 active employees. Disable another employee before reactivating this account.'});
 const enable=db.transaction(()=>{const activeCount=db.prepare('SELECT COUNT(*) AS count FROM app_users WHERE company_id=? AND active=1').get(req.user.company_id).count;if(activeCount>=3)return {changes:0,limit:true};const result=db.prepare('UPDATE app_users SET active=1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=? AND active=0').run(String(req.params.id||''),req.user.company_id);if(result.changes)db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'employee_enabled',String(req.params.id||''),JSON.stringify({seatLimit:3}));return result;});
 const result=enable();if(result.limit)return res.status(409).json({error:'This company already has 3 active employees. Disable another employee before reactivating this account.'});if(!result.changes)return res.status(404).json({error:'Disabled employee account not found.'});
 res.json({enabled:true});
});
app.post('/api/account/change-password', userManagementLimiter, async (req,res) => {
  try {
    const email=String(req.body?.email||'').trim().toLowerCase();
    const currentPassword=String(req.body?.currentPassword||'');
    const newPassword=String(req.body?.newPassword||'');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !currentPassword) return res.status(400).json({error:'Enter the company email and current password.'});
    if (newPassword.length<12 || newPassword.length>128) return res.status(400).json({error:'The new password must be between 12 and 128 characters.'});
    const user=db.prepare('SELECT id,password_hash,password_salt,active,email FROM app_users WHERE id=? AND company_id=?').get(req.user.id,req.user.company_id);
    if (!user || user.active!==1 || user.email.toLowerCase()!==email) return res.status(401).json({error:'The account email or current password is incorrect.'});
    const currentHash=await scryptAsync(currentPassword,user.password_salt);
    const expected=Buffer.from(user.password_hash,'hex');
    if (expected.length!==currentHash.length || !crypto.timingSafeEqual(expected,currentHash)) return res.status(401).json({error:'The account email or current password is incorrect.'});
    const {salt,hash}=await hashAccountPassword(newPassword);
    const updatePassword=db.transaction(()=>{db.prepare('UPDATE app_users SET password_hash=?,password_salt=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(hash,salt,user.id);db.prepare('DELETE FROM app_sessions WHERE user_id=?').run(user.id);db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'employee_password_changed',user.id,JSON.stringify({sessionsRevoked:true}));});
    updatePassword();
    clearSessionCookie(res);
    res.json({updated:true,message:'Password updated. Sign in again with the new password.'});
  } catch {
    res.status(500).json({error:'The password could not be updated.'});
  }
});
app.post('/api/auth/register', accountManagementRequired, (_req,res) => {
  if (!selfRegistrationEnabled) return res.status(403).json({error:'First-time self-registration is currently disabled.'});
  return res.status(501).json({error:'Registration is reserved for a future release and is not available yet.'});
});

app.post('/api/support/tickets', supportLimiter, async (req,res) => {
  try {
    const body = req.body || {};
    const category = String(body.category || '').trim().slice(0,100);
    const issue = String(body.issue || '').trim().slice(0,160);
    const subject = String(body.subject || '').trim().slice(0,140);
    const description = String(body.description || '').trim().slice(0,5000);
    const replyEmail = String(body.replyEmail || '').trim().slice(0,180);
    if (!category || !issue || !subject || !description || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyEmail)) {
      return res.status(400).json({error:'Complete the category, issue, subject, description and a valid reply email.'});
    }
    let screenshotBuffer = null, screenshotName = null, screenshotMime = null;
    if (body.screenshot) {
      screenshotMime = String(body.screenshot.mimeType || '');
      screenshotName = String(body.screenshot.name || 'screenshot').replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,160);
      const encoded = body.screenshot.dataBase64;
      if (!['image/png','image/jpeg','image/webp'].includes(screenshotMime) || typeof encoded !== 'string' || encoded.length > 7*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        return res.status(400).json({error:'Screenshot must be PNG, JPG or WEBP and no larger than 5 MB.'});
      }
      screenshotBuffer = Buffer.from(encoded,'base64');
      if (!screenshotBuffer.length || screenshotBuffer.length > 5*1024*1024) return res.status(413).json({error:'Screenshot must be 5 MB or smaller.'});
      const valid = screenshotMime==='image/png' ? screenshotBuffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : screenshotMime==='image/jpeg' ? screenshotBuffer[0]===0xff && screenshotBuffer[1]===0xd8 && screenshotBuffer[2]===0xff : screenshotBuffer.subarray(0,4).toString('ascii')==='RIFF' && screenshotBuffer.subarray(8,12).toString('ascii')==='WEBP';
      if (!valid) return res.status(415).json({error:'Screenshot content does not match its file type.'});
    }
    const ticketId = 'AUX-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    db.prepare(`INSERT INTO support_tickets(id,category,issue,subject,description,reply_email,screenshot_name,screenshot_mime,screenshot_data,company_id,submitted_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(ticketId,category,issue,subject,description,replyEmail,screenshotName,screenshotMime,screenshotBuffer,req.user.company_id,req.user.id);
    let emailSent = false;
    if (supportTransport) {
      const attachments = screenshotBuffer ? [{filename:screenshotName,content:screenshotBuffer,contentType:screenshotMime}] : [];
      try {
        await supportTransport.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER,
          to: SUPPORT_EMAIL,
          replyTo: replyEmail,
          subject: '[AUREX Support ' + ticketId + '] ' + subject,
          text: 'Ticket: ' + ticketId + '\nCategory: ' + category + '\nIssue: ' + issue + '\nReply email: ' + replyEmail + '\n\n' + description,
          attachments
        });
        emailSent = true;
      } catch (mailError) {
        console.error('AUREX support email delivery failed:',mailError?.message||mailError);
      }
    }
    res.status(201).json({ticketId,emailSent,stored:true});
  } catch (err) {
    console.error('AUREX support ticket error:',err?.message||err);
    res.status(500).json({error:'Support request could not be completed. Please retry.'});
  }
});

const ledgerPostLimiter = rateLimit({windowMs:60_000,limit:40,standardHeaders:true,legacyHeaders:false});
app.post('/api/ledger/post-transaction', ledgerPostLimiter, (req,res) => {
  try {
    const transaction = req.body?.transaction;
    const sourceTypeInput=String(transaction?.type||'');
    if(['sales','purchase','tax'].includes(sourceTypeInput)&&transaction?.status!=='pending')return res.status(400).json({error:'Invoices, supplier bills and tax liabilities must be recorded as pending. Record the actual receipt or payment as a separate verified transaction.'});
    if(!['sales','purchase','tax'].includes(sourceTypeInput)&&transaction?.status!=='completed')return res.status(400).json({error:'Receipts, payments and other completed transactions must be verified and recorded as completed.'});
    const companyId = req.user.company_id;
    const company = db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    const isOpenItem=['sales','purchase','tax'].includes(sourceTypeInput);
    const dueDate=isOpenItem?String(transaction.dueDate||transaction.date||''):null;
    const expectedDate=isOpenItem?String(transaction.expectedDate||transaction.dueDate||transaction.date||''):null;
    const validIsoDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
    if(isOpenItem&&(!validIsoDate(dueDate)||!validIsoDate(expectedDate)||dueDate<String(transaction.date||'')||expectedDate<String(transaction.date||'')))return res.status(400).json({error:'Enter valid due and expected payment dates on or after the invoice date.'});
    if (!company) return res.status(404).json({error:'Company ledger was not found.'});
    const journal = buildTransactionJournal(transaction, company.base_currency);
    const cashOutTypes = ['supplier_advance','supplier_payment','tax_payment','tds_payment','gst_payment','loan_repayment','fixed_asset_purchase','investment_purchase','customer_refund'];
    const needsSourceBalance = cashOutTypes.includes(journal.sourceType) || journal.sourceType === 'cash_transfer' || (journal.sourceType === 'cash_balance_adjustment' && transaction.adjustmentDirection === 'decrease');
    if (needsSourceBalance) {
      const sourceAccount = journal.sourceType === 'cash_transfer' ? String(transaction.fromAccountCode || '') : String(transaction.cashAccountCode || '1000');
      const cashRequiredMinor = journal.lines.filter(line => line.accountCode === sourceAccount).reduce((sum,line) => sum + line.creditMinor,0);
      const available = db.prepare('SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=? AND account_code=?').get(companyId,sourceAccount)?.balance_minor || 0;
      if (available < cashRequiredMinor) return res.status(409).json({error:'The selected cash or bank account does not have sufficient posted ledger balance for the net cash payment. Record and reconcile its opening balance or incoming funds first.'});
    }
    if (journal.sourceType === 'gst_payment') {
      const outputLine = journal.lines.find(line => ['2110','2120','2130','2140'].includes(line.accountCode) && line.debitMinor > 0);
      const inputLine = journal.lines.find(line => ['1400','1410','1420','1430','1440'].includes(line.accountCode) && line.creditMinor > 0);
      const outputAvailable = outputLine ? (db.prepare('SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=? AND account_code=?').get(companyId,outputLine.accountCode)?.balance_minor || 0) : 0;
      if (!outputLine || outputAvailable < outputLine.debitMinor) return res.status(409).json({error:'The GST settlement exceeds the recorded balance in the selected output GST liability account.'});
      if (inputLine) {
        const inputAvailable = db.prepare('SELECT COALESCE(SUM(debit_minor-credit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=? AND account_code=?').get(companyId,inputLine.accountCode)?.balance_minor || 0;
        if (inputAvailable < inputLine.creditMinor) return res.status(409).json({error:'The GST input tax credit applied exceeds the available balance in the selected input GST account.'});
      }
    }
    if (journal.sourceType === 'tds_payment') {
      const tdsRequired = journal.lines.filter(line => line.accountCode === '2150').reduce((sum,line) => sum + line.debitMinor,0);
      const tdsAvailable = db.prepare('SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=? AND account_code=?').get(companyId,'2150')?.balance_minor || 0;
      if (tdsAvailable < tdsRequired) return res.status(409).json({error:'The TDS deposit exceeds the recorded TDS withholding liability. Record the supplier payment with TDS withheld first.'});
    }
    if (journal.sourceType === 'tax_payment') {
      const taxRequired = journal.lines.filter(line => line.accountCode === '2100').reduce((sum,line) => sum + line.debitMinor,0);
      const taxAvailable = db.prepare('SELECT COALESCE(SUM(credit_minor-debit_minor),0) AS balance_minor FROM journal_lines WHERE company_id=? AND account_code=?').get(companyId,'2100')?.balance_minor || 0;
      if (taxAvailable < taxRequired) return res.status(409).json({error:'The tax payment exceeds the recorded general tax liability.'});
    }
    const outputGSTCodes = ['2100','2110','2120','2130','2140'];
    const inputGSTCodes = ['1400','1410','1420','1430','1440'];
    if (['customer_refund','supplier_refund'].includes(journal.sourceType)) {
      if (!journal.externalReference) return res.status(409).json({error:'A refund must reference the original invoice or supplier bill.'});
      const originalType = journal.sourceType === 'customer_refund' ? 'customer_invoice' : 'supplier_bill';
      const original = db.prepare('SELECT journal_entry_id FROM ledger_references WHERE company_id=? AND source_type=? AND party_key=? AND external_reference=?')
        .get(companyId,originalType,journal.counterparty.toLowerCase(),journal.externalReference.toLowerCase());
      if (!original) return res.status(409).json({error:'No original invoice or supplier bill with this party and reference exists in the ledger.'});
      const originalLines = db.prepare('SELECT account_code,debit_minor,credit_minor FROM journal_lines WHERE journal_entry_id=? AND company_id=?').all(original.journal_entry_id,companyId);
      const originalGross = journal.sourceType === 'customer_refund'
        ? originalLines.filter(line=>line.account_code==='1100').reduce((n,line)=>n+line.debit_minor,0)
        : originalLines.filter(line=>line.account_code==='2000').reduce((n,line)=>n+line.credit_minor,0);
      const settledMinor = db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount_minor FROM ledger_settlements WHERE company_id=? AND source_journal_entry_id=?')
        .get(companyId,original.journal_entry_id).amount_minor;
      const cashReceivedOrPaid = journal.sourceType === 'customer_refund'
        ? (db.prepare(`SELECT COALESCE(SUM(l.debit_minor),0) AS amount_minor
            FROM ledger_settlements s JOIN journal_lines l ON l.journal_entry_id=s.settlement_journal_entry_id AND l.company_id=s.company_id
            WHERE s.company_id=? AND s.source_journal_entry_id=? AND s.settlement_type='customer_receipt' AND l.account_code IN ('1000','1010','1020')`).get(companyId,original.journal_entry_id)?.amount_minor || 0)
        : (db.prepare(`SELECT COALESCE(SUM(l.credit_minor),0) AS amount_minor
            FROM ledger_settlements s JOIN journal_lines l ON l.journal_entry_id=s.settlement_journal_entry_id AND l.company_id=s.company_id
            WHERE s.company_id=? AND s.source_journal_entry_id=? AND s.settlement_type='supplier_payment' AND l.account_code IN ('1000','1010','1020')`).get(companyId,original.journal_entry_id)?.amount_minor || 0);
      const prior = db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount_minor,COALESCE(SUM(tax_minor),0) AS tax_minor FROM ledger_movements WHERE company_id=? AND source_type=? AND party_key=? AND external_reference=?')
        .get(companyId,journal.sourceType,journal.counterparty.toLowerCase(),journal.externalReference.toLowerCase());
      const refundGross = journal.totalDebitMinor;
      if (refundGross > originalGross-prior.amount_minor) return res.status(409).json({error:'The refund exceeds the remaining original invoice or bill value.'});
      if (refundGross > cashReceivedOrPaid-prior.amount_minor) return res.status(409).json({error:'The refund exceeds the cash actually received from the customer or the net cash actually paid to the supplier.'});
      const refundTaxLines = journal.lines.filter(line=>journal.sourceType==='customer_refund' ? outputGSTCodes.includes(line.accountCode)&&line.debitMinor>0 : inputGSTCodes.includes(line.accountCode)&&line.creditMinor>0);
      const originalTaxLines = originalLines.filter(line=>journal.sourceType==='customer_refund' ? outputGSTCodes.includes(line.account_code)&&line.credit_minor>0 : inputGSTCodes.includes(line.account_code)&&line.debit_minor>0);
      const originalTaxCodes = new Set(originalTaxLines.map(line=>line.account_code));
      if (refundTaxLines.some(line=>!originalTaxCodes.has(line.accountCode))) return res.status(409).json({error:'The refund GST treatment does not match the original invoice or bill tax accounts.'});
      const originalTaxMinor = originalTaxLines.reduce((n,line)=>n+(journal.sourceType==='customer_refund'?line.credit_minor:line.debit_minor),0);
      const refundTaxMinor = refundTaxLines.reduce((n,line)=>n+(journal.sourceType==='customer_refund'?line.debitMinor:line.creditMinor),0);
      if (refundTaxMinor > originalTaxMinor-prior.tax_minor) return res.status(409).json({error:'The tax reversal exceeds the original tax amount remaining to be refunded.'});
      if (journal.sourceType === 'supplier_refund') {
        const originalPurchaseAccount = originalLines.find(line=>['5100','1200','1500'].includes(line.account_code)&&line.debit_minor>0)?.account_code;
        if (!originalPurchaseAccount || transaction.refundAccountCode !== originalPurchaseAccount) return res.status(409).json({error:'The supplier refund must reverse the same expense, inventory or asset account as the original bill.'});
      }
    }
    if (journal.sourceType === 'loan_repayment') {
      const principalMinor = journal.lines.filter(line=>line.accountCode==='2300'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0);
      const loanMovements = db.prepare('SELECT COALESCE(SUM(CASE WHEN source_type=? THEN amount_minor ELSE -amount_minor END),0) AS principal_minor FROM ledger_movements WHERE company_id=? AND party_key=? AND source_type IN (?,?)')
        .get('loan_received',companyId,journal.counterparty.toLowerCase(),'loan_received','loan_repayment')?.principal_minor || 0;
      if (principalMinor > loanMovements) return res.status(409).json({error:'The loan principal repayment exceeds the amount of principal recorded as received from this lender.'});
    }
    if (journal.externalReference && ['customer_invoice','supplier_bill','tax_liability','supplier_advance','customer_advance'].includes(journal.sourceType)) {
      const duplicateReference = db.prepare('SELECT journal_entry_id FROM ledger_references WHERE company_id=? AND source_type=? AND party_key=? AND external_reference=?')
        .get(companyId,journal.sourceType,journal.counterparty.toLowerCase(),journal.externalReference.toLowerCase());
      if (duplicateReference) return res.status(409).json({error:'An invoice or supplier bill with this reference is already recorded for this party.',journalId:duplicateReference.journal_entry_id});
    }
    const existing = db.prepare('SELECT id,entry_date,currency,source_type,source_id,total_debit_minor FROM journal_entries WHERE company_id=? AND source_type=? AND source_id=?')
      .get(companyId,journal.sourceType,journal.sourceId);
    if (existing) return res.status(409).json({error:'This transaction has already been posted to the ledger.',journalId:existing.id});
    const settlementConfig = {
      customer_receipt: { sourceType:'customer_invoice', accountCode:'1100', side:'debit', settlementSide:'credit' },
      supplier_payment: { sourceType:'supplier_bill', accountCode:'2000', side:'credit', settlementSide:'debit' },
      tax_payment: { sourceType:'tax_liability', accountCode:'2100', side:'credit', settlementSide:'debit' }
    }[journal.sourceType];
    let settlementSource = null;
    let settlementAmountMinor = 0;
    if (settlementConfig) {
      if (!journal.externalReference) return res.status(400).json({error:'Enter the exact original invoice, bill or tax-liability reference. Settlement without a source reference is not permitted.'});
      settlementSource = db.prepare(`SELECT r.journal_entry_id, COALESCE(SUM(l.${settlementConfig.side}_minor),0) AS original_minor
        FROM ledger_references r JOIN journal_lines l ON l.journal_entry_id=r.journal_entry_id AND l.company_id=r.company_id AND l.account_code=?
        WHERE r.company_id=? AND r.source_type=? AND r.party_key=? AND r.external_reference=?
        GROUP BY r.journal_entry_id`).get(settlementConfig.accountCode,companyId,settlementConfig.sourceType,journal.counterparty.toLowerCase(),journal.externalReference.toLowerCase());
      if (!settlementSource) return res.status(409).json({error:'No matching posted original invoice, bill or tax liability was found for this party and reference.'});
      settlementAmountMinor = journal.lines.filter(line=>line.accountCode===settlementConfig.accountCode).reduce((sum,line)=>sum+line[settlementConfig.settlementSide+'Minor'],0);
      const alreadySettled = db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount_minor FROM ledger_settlements WHERE company_id=? AND source_journal_entry_id=?').get(companyId,settlementSource.journal_entry_id).amount_minor;
      if (settlementAmountMinor<=0 || alreadySettled+settlementAmountMinor>settlementSource.original_minor) return res.status(409).json({error:'This settlement exceeds the remaining balance of the referenced original record.'});
    }
    const journalId = crypto.randomUUID();
    const insertEntry = db.prepare(`INSERT INTO journal_entries
      (id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    const insertLine = db.prepare(`INSERT INTO journal_lines
      (journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
      VALUES(?,?,?,?,?,?,?)`);
    const post = db.transaction(() => {
      insertEntry.run(journalId,companyId,journal.date,journal.currency,journal.sourceType,journal.sourceId,journal.description,journal.totalDebitMinor,journal.totalCreditMinor);
      if (journal.externalReference && ['customer_invoice','supplier_bill','tax_liability','supplier_advance','customer_advance'].includes(journal.sourceType)) {
        db.prepare('INSERT INTO ledger_references(company_id,source_type,party_key,external_reference,journal_entry_id,due_date,expected_date) VALUES(?,?,?,?,?,?,?)')
          .run(companyId,journal.sourceType,journal.counterparty.toLowerCase(),journal.externalReference.toLowerCase(),journalId,dueDate,expectedDate);
      }
      journal.lines.forEach((line,index) => insertLine.run(journalId,companyId,index+1,line.accountCode,line.debitMinor,line.creditMinor,line.memo));
      if (['customer_refund','supplier_refund','loan_received','loan_repayment'].includes(journal.sourceType)) {
        const amountMinor = journal.sourceType === 'loan_received'
          ? journal.lines.filter(line=>line.accountCode==='2300'&&line.creditMinor>0).reduce((n,line)=>n+line.creditMinor,0)
          : journal.sourceType === 'loan_repayment'
            ? journal.lines.filter(line=>line.accountCode==='2300'&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0)
            : journal.totalDebitMinor;
        const taxMinor = journal.sourceType === 'customer_refund'
          ? journal.lines.filter(line=>outputGSTCodes.includes(line.accountCode)&&line.debitMinor>0).reduce((n,line)=>n+line.debitMinor,0)
          : journal.sourceType === 'supplier_refund'
            ? journal.lines.filter(line=>inputGSTCodes.includes(line.accountCode)&&line.creditMinor>0).reduce((n,line)=>n+line.creditMinor,0)
            : 0;
        db.prepare('INSERT INTO ledger_movements(id,company_id,source_type,party_key,external_reference,amount_minor,tax_minor,journal_entry_id) VALUES(?,?,?,?,?,?,?,?)')
          .run(crypto.randomUUID(),companyId,journal.sourceType,journal.counterparty.toLowerCase(),journal.externalReference.toLowerCase(),amountMinor,taxMinor,journalId);
      }
      if (settlementSource) {
        const currentSettled = db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount_minor FROM ledger_settlements WHERE company_id=? AND source_journal_entry_id=?').get(companyId,settlementSource.journal_entry_id).amount_minor;
        if (currentSettled + settlementAmountMinor > settlementSource.original_minor) throw new Error('The remaining balance changed before posting. Refresh and retry with the correct amount.');
        db.prepare('INSERT INTO ledger_settlements(company_id,source_journal_entry_id,settlement_journal_entry_id,amount_minor,settlement_type,realized_fx_minor,realized_fx_direction) VALUES(?,?,?,?,?,?,?)')
          .run(companyId,settlementSource.journal_entry_id,journalId,settlementAmountMinor,journal.sourceType,0,journal.transactionCurrency===journal.currency?'none':'legacy_unverified');
      }
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'journal_posted',journalId,JSON.stringify({sourceType:journal.sourceType,sourceId:journal.sourceId,date:journal.date,currency:journal.currency,totalDebitMinor:journal.totalDebitMinor,totalCreditMinor:journal.totalCreditMinor,externalReference:journal.externalReference||''}));
    });
    post();
    res.status(201).json({posted:true,journalId,sourceType:journal.sourceType,sourceId:journal.sourceId,totalDebitMinor:journal.totalDebitMinor,totalCreditMinor:journal.totalCreditMinor,currency:journal.currency});
  } catch (err) {
    if (String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'This journal conflicts with an existing record or account. No duplicate posting was created.',...(process.env.NODE_ENV==='test'?{diagnostic:err.message,code:err.code}: {})});
    res.status(400).json({error:err?.message||'The transaction could not be posted to the ledger.'});
  }
});

const fixedAssetLimiter = rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false});
app.get('/api/ledger/fixed-assets', (req,res) => {
  try {
    const rows=db.prepare(`SELECT a.*,e.description AS acquisition_description FROM fixed_assets a
      JOIN journal_entries e ON e.id=a.acquisition_journal_id AND e.company_id=a.company_id
      WHERE a.company_id=? ORDER BY a.created_at DESC`).all(req.user.company_id);
    res.json({assets:rows});
  } catch(err) { res.status(500).json({error:'Fixed asset register could not be loaded.'}); }
});
app.post('/api/ledger/fixed-assets', fixedAssetLimiter, (req,res) => {
  const companyId=req.user.company_id;
  try {
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    const asset=normalizeFixedAsset(req.body?.asset,company.base_currency);
    const journalId=String(req.body?.acquisitionJournalId||'').trim();
    const journal=db.prepare("SELECT id,entry_date,source_type FROM journal_entries WHERE id=? AND company_id=?").get(journalId,companyId);
    if(!journal || journal.source_type!=='fixed_asset_purchase') return res.status(409).json({error:'Register the asset against a posted fixed-asset acquisition journal.'});
    const fixedAssetDebit=db.prepare("SELECT COALESCE(SUM(debit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=? AND company_id=? AND account_code='1500'").get(journalId,companyId).amount;
    const scale=10**new Intl.NumberFormat('en',{style:'currency',currency:company.base_currency}).resolvedOptions().maximumFractionDigits;
    const costMinor=Math.round((asset.cost+Number.EPSILON)*scale),residualMinor=Math.round((asset.residualValue+Number.EPSILON)*scale);
    if(fixedAssetDebit!==costMinor) return res.status(409).json({error:'Asset cost must exactly match the fixed-asset acquisition journal debit.'});
    if(asset.acquisitionDate!==journal.entry_date) return res.status(400).json({error:'Acquisition date must match the posted acquisition journal date.'});
    const id=crypto.randomUUID();
    const insert=db.transaction(()=>{
      db.prepare(`INSERT INTO fixed_assets(id,company_id,name,reference,cost_minor,residual_minor,useful_life_months,method,acquisition_date,in_service_date,acquisition_journal_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,companyId,asset.name,asset.reference,costMinor,residualMinor,asset.usefulLifeMonths,asset.method,asset.acquisitionDate,asset.inServiceDate,journalId);
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'fixed_asset_registered',id,JSON.stringify({reference:asset.reference,name:asset.name,costMinor,residualMinor,usefulLifeMonths:asset.usefulLifeMonths,acquisitionJournalId:journalId}));
    });
    insert();
    res.status(201).json({registered:true,assetId:id});
  } catch(err) {
    if(String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'Asset reference is already registered or conflicts with the ledger.'});
    res.status(400).json({error:err?.message||'Fixed asset could not be registered.'});
  }
});
app.post('/api/ledger/fixed-assets/:id/depreciate', fixedAssetLimiter, (req,res) => {
  const companyId=req.user.company_id;
  try {
    const assetRow=db.prepare("SELECT * FROM fixed_assets WHERE id=? AND company_id=?").get(String(req.params.id||''),companyId);
    if(!assetRow) return res.status(404).json({error:'Fixed asset was not found.'});
    if(assetRow.status!=='active') return res.status(409).json({error:'Disposed assets cannot be depreciated.'});
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    const scale=10**new Intl.NumberFormat('en',{style:'currency',currency:company.base_currency}).resolvedOptions().maximumFractionDigits;
    const amount=n=>n/scale;
    const throughDate=String(req.body?.throughDate||'');
    if(assetRow.last_depreciation_date && throughDate<=assetRow.last_depreciation_date) return res.status(409).json({error:'Depreciation date must be later than the last posted depreciation date.'});
    const asset={name:assetRow.name,reference:assetRow.reference,cost:amount(assetRow.cost_minor),residualValue:amount(assetRow.residual_minor),usefulLifeMonths:assetRow.useful_life_months,method:assetRow.method,acquisitionDate:assetRow.acquisition_date,inServiceDate:assetRow.in_service_date,currency:company.base_currency};
    const calc=calculateStraightLineDepreciation(asset,{throughDate,accumulatedDepreciation:amount(assetRow.accumulated_depreciation_minor)});
    if(calc.depreciationMinor<=0) return res.status(409).json({error:'No additional depreciation is due for this date; the asset may have reached its residual value or useful life.'});
    const journalId=crypto.randomUUID(),sourceId=assetRow.id+':'+throughDate;
    const description='Depreciation · '+assetRow.name+' · '+assetRow.reference;
    const insert=db.transaction(()=>{
      db.prepare(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(journalId,companyId,throughDate,company.base_currency,'fixed_asset_depreciation',sourceId,description,calc.depreciationMinor,calc.depreciationMinor);
      db.prepare(`INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
        VALUES(?,?,?,?,?,?,?)`).run(journalId,companyId,1,'5300',calc.depreciationMinor,0,'Depreciation expense');
      db.prepare(`INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
        VALUES(?,?,?,?,?,?,?)`).run(journalId,companyId,2,'1590',0,calc.depreciationMinor,'Accumulated depreciation');
      db.prepare('UPDATE fixed_assets SET accumulated_depreciation_minor=?,last_depreciation_date=? WHERE id=? AND company_id=?')
        .run(calc.accumulatedAfterMinor,throughDate,assetRow.id,companyId);
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'fixed_asset_depreciation_posted',journalId,JSON.stringify({assetId:assetRow.id,throughDate,depreciationMinor:calc.depreciationMinor,accumulatedAfterMinor:calc.accumulatedAfterMinor}));
    });
    insert();
    res.status(201).json({posted:true,journalId,depreciationMinor:calc.depreciationMinor,accumulatedDepreciationMinor:calc.accumulatedAfterMinor,remainingDepreciableMinor:calc.remainingDepreciableMinor});
  } catch(err) {
    if(String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'Depreciation journal already exists or conflicts with the ledger.'});
    res.status(400).json({error:err?.message||'Depreciation could not be posted.'});
  }
});

const supplierAdvanceLimiter = rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false});
app.post('/api/ledger/apply-supplier-advance', supplierAdvanceLimiter, (req,res) => {
  const companyId=req.user.company_id;
  try {
    const party=String(req.body?.party||'').trim().toLowerCase();
    const advanceReference=String(req.body?.advanceReference||'').trim().toLowerCase();
    const billReference=String(req.body?.billReference||'').trim().toLowerCase();
    const date=String(req.body?.date||'');
    if(!party||!advanceReference||!billReference) return res.status(400).json({error:'Supplier name, advance reference and supplier bill reference are required.'});
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date) return res.status(400).json({error:'Enter a valid application date.'});
    const amountMinor=toMinorUnits(req.body?.amount,db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId).base_currency);
    const advance=db.prepare("SELECT journal_entry_id FROM ledger_references WHERE company_id=? AND source_type='supplier_advance' AND party_key=? AND external_reference=?").get(companyId,party,advanceReference);
    const bill=db.prepare("SELECT journal_entry_id FROM ledger_references WHERE company_id=? AND source_type='supplier_bill' AND party_key=? AND external_reference=?").get(companyId,party,billReference);
    if(!advance||!bill) return res.status(404).json({error:'The matching supplier advance and supplier bill must both exist for this supplier.'});
    const advanceOriginal=db.prepare("SELECT COALESCE(SUM(debit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=? AND company_id=? AND account_code='1300'").get(advance.journal_entry_id,companyId).amount;
    const advanceApplied=db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_supplier_advance_applications WHERE company_id=? AND advance_journal_entry_id=?').get(companyId,advance.journal_entry_id).amount;
    const billOriginal=db.prepare("SELECT COALESCE(SUM(credit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=? AND company_id=? AND account_code='2000'").get(bill.journal_entry_id,companyId).amount;
    const billSettled=db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_settlements WHERE company_id=? AND source_journal_entry_id=? AND settlement_type='supplier_payment'").get(companyId,bill.journal_entry_id).amount;
    const billAdvanced=db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_supplier_advance_applications WHERE company_id=? AND bill_journal_entry_id=?').get(companyId,bill.journal_entry_id).amount;
    if(amountMinor>advanceOriginal-advanceApplied) return res.status(409).json({error:'Application exceeds the unapplied supplier advance balance.'});
    if(amountMinor>billOriginal-billSettled-billAdvanced) return res.status(409).json({error:'Application exceeds the outstanding supplier bill balance.'});
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    const journalId=crypto.randomUUID(),applicationId=crypto.randomUUID();
    const insert=db.transaction(()=>{
      db.prepare(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(journalId,companyId,date,company.base_currency,'supplier_advance_application',applicationId,'Supplier advance applied · '+party+' · '+advanceReference+' → '+billReference,amountMinor,amountMinor);
      db.prepare(`INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
        VALUES(?,?,?,?,?,?,?)`).run(journalId,companyId,1,'2000',amountMinor,0,'Reduce supplier bill payable');
      db.prepare(`INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
        VALUES(?,?,?,?,?,?,?)`).run(journalId,companyId,2,'1300',0,amountMinor,'Apply supplier advance');
      db.prepare('INSERT INTO ledger_supplier_advance_applications(id,company_id,advance_journal_entry_id,bill_journal_entry_id,application_journal_entry_id,amount_minor) VALUES(?,?,?,?,?,?)')
        .run(applicationId,companyId,advance.journal_entry_id,bill.journal_entry_id,journalId,amountMinor);
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'supplier_advance_applied',journalId,JSON.stringify({supplier:party,advanceReference,billReference,amountMinor,advanceJournalId:advance.journal_entry_id,billJournalId:bill.journal_entry_id}));
    });
    insert();
    res.status(201).json({applied:true,journalId,amountMinor,remainingAdvanceMinor:advanceOriginal-advanceApplied-amountMinor,remainingBillMinor:billOriginal-billSettled-billAdvanced-amountMinor});
  } catch(err) {
    if(String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'Supplier advance application conflicts with an existing ledger record.'});
    res.status(400).json({error:err?.message||'Supplier advance could not be applied.'});
  }
});

const customerAdvanceLimiter = rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false});
app.post('/api/ledger/apply-customer-advance', customerAdvanceLimiter, (req,res) => {
  const companyId=req.user.company_id;
  try {
    const party=String(req.body?.party||'').trim().toLowerCase();
    const advanceReference=String(req.body?.advanceReference||'').trim().toLowerCase();
    const invoiceReference=String(req.body?.invoiceReference||'').trim().toLowerCase();
    const date=String(req.body?.date||'');
    if(!party||!advanceReference||!invoiceReference) return res.status(400).json({error:'Customer name, advance reference and sales invoice reference are required.'});
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date) return res.status(400).json({error:'Enter a valid application date.'});
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    const amountMinor=toMinorUnits(req.body?.amount,company.base_currency);
    const advance=db.prepare("SELECT journal_entry_id FROM ledger_references WHERE company_id=? AND source_type='customer_advance' AND party_key=? AND external_reference=?").get(companyId,party,advanceReference);
    const invoice=db.prepare("SELECT journal_entry_id FROM ledger_references WHERE company_id=? AND source_type='customer_invoice' AND party_key=? AND external_reference=?").get(companyId,party,invoiceReference);
    if(!advance||!invoice) return res.status(404).json({error:'The matching customer advance and sales invoice must both exist for this customer.'});
    const advanceOriginal=db.prepare("SELECT COALESCE(SUM(credit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=? AND company_id=? AND account_code='2200'").get(advance.journal_entry_id,companyId).amount;
    const advanceApplied=db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_customer_advance_applications WHERE company_id=? AND advance_journal_entry_id=?').get(companyId,advance.journal_entry_id).amount;
    const invoiceOriginal=db.prepare("SELECT COALESCE(SUM(debit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=? AND company_id=? AND account_code='1100'").get(invoice.journal_entry_id,companyId).amount;
    const invoiceReceived=db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_settlements WHERE company_id=? AND source_journal_entry_id=? AND settlement_type='customer_receipt'").get(companyId,invoice.journal_entry_id).amount;
    const invoiceAdvanced=db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_customer_advance_applications WHERE company_id=? AND invoice_journal_entry_id=?').get(companyId,invoice.journal_entry_id).amount;
    if(amountMinor>advanceOriginal-advanceApplied) return res.status(409).json({error:'Application exceeds the unapplied customer advance balance.'});
    if(amountMinor>invoiceOriginal-invoiceReceived-invoiceAdvanced) return res.status(409).json({error:'Application exceeds the outstanding sales invoice balance.'});
    const journalId=crypto.randomUUID(),applicationId=crypto.randomUUID();
    const insert=db.transaction(()=>{
      db.prepare(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(journalId,companyId,date,company.base_currency,'customer_advance_application',applicationId,'Customer advance applied · '+party+' · '+advanceReference+' → '+invoiceReference,amountMinor,amountMinor);
      db.prepare(`INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
        VALUES(?,?,?,?,?,?,?)`).run(journalId,companyId,1,'2200',amountMinor,0,'Recognise customer advance against earned invoice');
      db.prepare(`INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo)
        VALUES(?,?,?,?,?,?,?)`).run(journalId,companyId,2,'1100',0,amountMinor,'Reduce customer receivable');
      db.prepare('INSERT INTO ledger_customer_advance_applications(id,company_id,advance_journal_entry_id,invoice_journal_entry_id,application_journal_entry_id,amount_minor) VALUES(?,?,?,?,?,?)')
        .run(applicationId,companyId,advance.journal_entry_id,invoice.journal_entry_id,journalId,amountMinor);
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'customer_advance_applied',journalId,JSON.stringify({customer:party,advanceReference,invoiceReference,amountMinor,advanceJournalId:advance.journal_entry_id,invoiceJournalId:invoice.journal_entry_id}));
    });
    insert();
    res.status(201).json({applied:true,journalId,amountMinor,remainingAdvanceMinor:advanceOriginal-advanceApplied-amountMinor,remainingInvoiceMinor:invoiceOriginal-invoiceReceived-invoiceAdvanced-amountMinor});
  } catch(err) {
    if(String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'Customer advance application conflicts with an existing ledger record.'});
    res.status(400).json({error:err?.message||'Customer advance could not be applied.'});
  }
});

const openingBalanceLimiter = rateLimit({windowMs:60_000,limit:5,standardHeaders:true,legacyHeaders:false});
app.post('/api/ledger/opening-balances', openingBalanceLimiter, (req,res) => {
  const companyId = req.user.company_id;
  try {
    const company = db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    if (!company) return res.status(404).json({error:'Company ledger was not found.'});
    if (db.prepare('SELECT 1 FROM journal_entries WHERE company_id=? LIMIT 1').get(companyId)) {
      return res.status(409).json({error:'Opening balances can only be entered before any other ledger journal. Use a reviewed adjustment journal after bookkeeping has started.'});
    }
    const date = String(req.body?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date) {
      return res.status(400).json({error:'Enter a valid opening balance date in YYYY-MM-DD format.'});
    }
    const input = req.body?.lines;
    if (!Array.isArray(input) || input.length<2 || input.length>100) return res.status(400).json({error:'Enter between 2 and 100 opening balance account lines.'});
    let debitTotal=0,creditTotal=0;
    const seenAccounts=new Set();
    const lines=input.map((line,index)=>{
      const code=String(line?.accountCode||'').trim();
      if(seenAccounts.has(code)) throw new Error('Each account can appear only once in the opening balance entry. Combine its balance into one line.');
      seenAccounts.add(code);
      const account=db.prepare('SELECT code,account_type FROM ledger_accounts WHERE company_id=? AND code=? AND is_active=1').get(companyId,code);
      if(!account) throw new Error('Opening balance line '+(index+1)+' uses an inactive or unknown account.');
      if(['income','expense'].includes(account.account_type)) throw new Error('Opening balances must use balance-sheet accounts, not income or expense accounts.');
      const debit=line?.debit==null||line.debit===''?0:toMinorUnits(line.debit,company.base_currency);
      const credit=line?.credit==null||line.credit===''?0:toMinorUnits(line.credit,company.base_currency);
      if((debit>0)===(credit>0)) throw new Error('Each opening balance line must contain either a debit or a credit amount.');
      debitTotal+=debit; creditTotal+=credit;
      return {accountCode:code,debitMinor:debit,creditMinor:credit,memo:String(line.memo||'Opening balance').slice(0,240)};
    });
    if(debitTotal<=0||debitTotal!==creditTotal) return res.status(400).json({error:'Opening balances must balance exactly. Total debits must equal total credits.'});
    const journalId=crypto.randomUUID();
    const insert=db.transaction(()=>{
      db.prepare(`INSERT INTO journal_entries(id,company_id,entry_date,currency,source_type,source_id,description,total_debit_minor,total_credit_minor)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(journalId,companyId,date,company.base_currency,'opening_balance','opening-'+date,'Verified opening balances',debitTotal,creditTotal);
      const addLine=db.prepare('INSERT INTO journal_lines(journal_entry_id,company_id,line_number,account_code,debit_minor,credit_minor,memo) VALUES(?,?,?,?,?,?,?)');
      lines.forEach((line,index)=>addLine.run(journalId,companyId,index+1,line.accountCode,line.debitMinor,line.creditMinor,line.memo));
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'opening_balances_posted',journalId,JSON.stringify({date,currency:company.base_currency,lineCount:lines.length,totalDebitMinor:debitTotal,totalCreditMinor:creditTotal}));
    });
    insert();
    return res.status(201).json({posted:true,journalId,date,currency:company.base_currency,totalDebitMinor:debitTotal,totalCreditMinor:creditTotal});
  } catch(err) {
    if(String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'Opening balances conflict with an existing ledger record.'});
    return res.status(400).json({error:err?.message||'Opening balances could not be posted.'});
  }
});

const bankReconciliationLimiter = rateLimit({windowMs:60_000,limit:10,standardHeaders:true,legacyHeaders:false});
app.post('/api/ledger/reconcile-bank', bankReconciliationLimiter, (req,res) => {
  const companyId=req.user.company_id;
  try {
    const accountCode=String(req.body?.accountCode||'').trim();
    if(!['1000','1010'].includes(accountCode)) return res.status(400).json({error:'Select a supported cash or bank ledger account.'});
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    const start=String(req.body?.statementStart||''), end=String(req.body?.statementEnd||'');
    const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
    if(!validDate(start)||!validDate(end)||start>end) return res.status(400).json({error:'Enter a valid statement date range.'});
    const statementClosing=toMinorUnits(req.body?.statementClosingBalance,company.base_currency);
    const input=req.body?.matchedEntries;
    if(!Array.isArray(input)||input.length>500) return res.status(400).json({error:'Provide the bank statement transactions matched to ledger entries (maximum 500).'});
    const seen=new Set();
    const matched=input.map((item,index)=>{
      const journalId=String(item?.journalEntryId||'').trim();
      if(!journalId||seen.has(journalId)) throw new Error('Each matched ledger journal must be selected once.');
      seen.add(journalId);
      const row=db.prepare(`SELECT e.id,e.entry_date,e.currency,COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor
        FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
        WHERE e.company_id=? AND e.id=? AND e.source_type<>\'opening_balance\' AND l.account_code=? GROUP BY e.id`).get(companyId,journalId,accountCode);
      if(!row||row.entry_date<start||row.entry_date>end) throw new Error('Matched journal '+(index+1)+' is not a transaction for this account within the statement period.');
      if(row.currency!==company.base_currency) throw new Error('Bank statement and ledger currencies must match.');
      const signed=Number(item.statementAmount);
      if(!Number.isFinite(signed)||signed===0) throw new Error('Each matched statement amount must be a non-zero signed amount (positive deposit, negative withdrawal).');
      const expectedMinor=Math.sign(signed)*toMinorUnits(Math.abs(signed),company.base_currency);
      if(expectedMinor!==row.net_minor) throw new Error('Statement amount does not match the selected ledger transaction for '+journalId+'.');
      if(db.prepare('SELECT 1 FROM bank_reconciliation_lines WHERE company_id=? AND journal_entry_id=?').get(companyId,journalId)) throw new Error('A selected ledger transaction has already been reconciled.');
      return {journalId,amountMinor:expectedMinor};
    });
    const bookClosing=db.prepare('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=? AND l.account_code=? AND e.entry_date<=?')
      .get(companyId,accountCode,end).balance_minor;
    const periodNet=db.prepare('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=? AND l.account_code=? AND e.entry_date BETWEEN ? AND ? AND e.source_type<>\'opening_balance\'')
      .get(companyId,accountCode,start,end).net_minor;
    const matchedNet=matched.reduce((sum,item)=>sum+item.amountMinor,0);
    const outstandingNet=periodNet-matchedNet;
    const adjustedStatement=statementClosing+outstandingNet;
    const difference=adjustedStatement-bookClosing;
    if(difference!==0) return res.status(409).json({error:'The statement does not reconcile. Check unmatched bank statement lines, missing ledger entries, duplicate matches and the closing balance.',bookClosingMinor:bookClosing,adjustedStatementMinor:adjustedStatement,differenceMinor:difference,outstandingBookItems:outstandingNet});
    const reconciliationId=crypto.randomUUID();
    const save=db.transaction(()=>{
      db.prepare(`INSERT INTO bank_reconciliations(id,company_id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status,reconciled_at)
        VALUES(?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`).run(reconciliationId,companyId,accountCode,start,end,statementClosing,bookClosing,difference,'reconciled');
      const insertLine=db.prepare('INSERT INTO bank_reconciliation_lines(reconciliation_id,company_id,journal_entry_id,statement_amount_minor) VALUES(?,?,?,?)');
      matched.forEach(item=>insertLine.run(reconciliationId,companyId,item.journalId,item.amountMinor));
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(companyId,req.user.id,'bank_reconciliation_completed',reconciliationId,JSON.stringify({accountCode,start,end,statementClosingMinor:statementClosing,bookClosingMinor:bookClosing,matchedCount:matched.length,outstandingBookItemsMinor:outstandingNet}));
    });
    save();
    return res.status(201).json({reconciled:true,reconciliationId,accountCode,statementClosingMinor:statementClosing,bookClosingMinor:bookClosing,outstandingBookItemsMinor:outstandingNet,differenceMinor:difference,matchedCount:matched.length});
  } catch(err) {
    if(String(err?.code||'').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({error:'This bank transaction has already been reconciled or the reconciliation conflicts with an existing record.'});
    return res.status(400).json({error:err?.message||'Bank reconciliation could not be completed.'});
  }
});

app.get('/api/bank-statement-imports',requirePersistentTenantData,(req,res)=>{
  try{
    const imports=db.prepare(`SELECT i.*,d.client_name,d.file_name,
      (SELECT COUNT(*) FROM bank_statement_import_lines l WHERE l.import_id=i.id) AS line_count,
      (SELECT COUNT(*) FROM bank_statement_import_lines l WHERE l.import_id=i.id AND l.status='matched') AS matched_count
      FROM bank_statement_imports i JOIN company_documents d ON d.id=i.document_id
      WHERE i.company_id=? ORDER BY i.created_at DESC LIMIT 50`).all(req.user.company_id);
    res.json({imports});
  }catch(error){res.status(500).json({error:'Bank statement imports could not be loaded.'})}
});
app.get('/api/bank-statement-imports/:id',requirePersistentTenantData,(req,res)=>{
  try{
    const item=db.prepare('SELECT * FROM bank_statement_imports WHERE id=? AND company_id=?').get(req.params.id,req.user.company_id);
    if(!item)return res.status(404).json({error:'Bank statement import not found.'});
    const lines=db.prepare('SELECT * FROM bank_statement_import_lines WHERE import_id=? AND company_id=? ORDER BY line_date,id').all(item.id,req.user.company_id);
    res.json({import:item,lines});
  }catch(error){res.status(500).json({error:'Bank statement details could not be loaded.'})}
});
app.post('/api/bank-statement-lines/:id/match',requirePersistentTenantData,(req,res)=>{
  try{
    const line=db.prepare('SELECT * FROM bank_statement_import_lines WHERE id=? AND company_id=?').get(req.params.id,req.user.company_id);
    if(!line)return res.status(404).json({error:'Statement line not found.'});
    if(line.status==='matched')return res.status(409).json({error:'This statement line is already matched.'});
    const accountCode=String(req.body?.accountCode||'1010');
    if(!['1000','1010','1020'].includes(accountCode))return res.status(400).json({error:'Choose a valid cash or bank account.'});
    const journalId=String(req.body?.journalEntryId||'');
    const journal=db.prepare(`SELECT e.id,e.entry_date,e.currency,COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor
      FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id
      WHERE e.id=? AND e.company_id=? AND e.source_type<>\'opening_balance\' AND l.account_code=? GROUP BY e.id`).get(journalId,req.user.company_id,accountCode);
    if(!journal)return res.status(404).json({error:'Selected ledger entry does not affect the chosen bank account.'});
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(req.user.company_id);
    const signed=line.direction==='credit'?line.amount_minor:-line.amount_minor;
    if(journal.currency!==company.base_currency||journal.net_minor!==signed||journal.entry_date!==line.line_date)return res.status(409).json({error:'Date, signed amount or currency does not exactly match. Check the source and ledger; do not force a match.'});
    if(db.prepare('SELECT 1 FROM bank_reconciliation_lines WHERE company_id=? AND journal_entry_id=?').get(req.user.company_id,journalId))return res.status(409).json({error:'This ledger entry has already been reconciled.'});
    const result=db.prepare("UPDATE bank_statement_import_lines SET status='matched',matched_journal_id=? WHERE id=? AND status='pending_review'").run(journalId,line.id);
    if(!result.changes)return res.status(409).json({error:'Statement line changed during review. Refresh and retry.'});
    res.json({matched:true,lineId:line.id,journalEntryId:journalId});
  }catch(error){res.status(400).json({error:error.message||'Statement line could not be matched.'})}
});
app.post('/api/bank-statement-imports/:id/reconcile',bankReconciliationLimiter,requirePersistentTenantData,(req,res)=>{
  try{
    const companyId=req.user.company_id,item=db.prepare('SELECT * FROM bank_statement_imports WHERE id=? AND company_id=?').get(req.params.id,companyId);
    if(!item)return res.status(404).json({error:'Bank statement import not found.'});
    if(item.status==='reconciled')return res.status(409).json({error:'This statement has already been reconciled.'});
    const statementStart=String(req.body?.statementStart||item.statement_start||''),statementEnd=String(req.body?.statementEnd||item.statement_end||'');
    const closingBalanceInput=req.body?.closingBalance??item.closing_balance,closingBalance=Number(closingBalanceInput);
    const validDate=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
    if(!validDate(statementStart)||!validDate(statementEnd)||statementStart>statementEnd||closingBalanceInput===null||closingBalanceInput===undefined||closingBalanceInput===''||!Number.isFinite(closingBalance))return res.status(400).json({error:'Enter and verify valid statement dates and a finite closing balance (zero and overdraft balances are supported).'});
    const accountCode=String(req.body?.accountCode||'1010');
    if(!['1000','1010','1020'].includes(accountCode))return res.status(400).json({error:'Choose a valid bank account.'});
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
    if(item.currency!==company.base_currency)return res.status(409).json({error:'Statement currency differs from accounting currency. No ledger values were changed.'});
    const lines=db.prepare('SELECT * FROM bank_statement_import_lines WHERE import_id=? AND company_id=? ORDER BY line_date').all(item.id,companyId);
    if(!lines.length||lines.some(x=>x.status!=='matched'||!x.matched_journal_id))return res.status(409).json({error:'Every statement line must be matched to a posted ledger entry. Missing transactions are not posted automatically.'});
    const matched=lines.map(line=>({journalId:line.matched_journal_id,amountMinor:line.direction==='credit'?line.amount_minor:-line.amount_minor}));
    if(new Set(matched.map(x=>x.journalId)).size!==matched.length)return res.status(409).json({error:'A ledger entry cannot be matched more than once.'});
    const bookClosing=db.prepare('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS balance_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=? AND l.account_code=? AND e.entry_date<=?').get(companyId,accountCode,statementEnd).balance_minor;
    const periodNet=db.prepare('SELECT COALESCE(SUM(l.debit_minor-l.credit_minor),0) AS net_minor FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id WHERE l.company_id=? AND l.account_code=? AND e.entry_date BETWEEN ? AND ? AND e.source_type<>\'opening_balance\'').get(companyId,accountCode,statementStart,statementEnd).net_minor;
    const matchedNet=matched.reduce((sum,x)=>sum+x.amountMinor,0),outstanding=periodNet-matchedNet;
    const closingMinor=toMinorUnits(closingBalance,company.base_currency),difference=closingMinor+outstanding-bookClosing;
    if(difference!==0)return res.status(409).json({error:'Statement does not reconcile. Check missing ledger items, duplicates and closing balance. No cash or ledger values were changed.',bookClosingMinor:bookClosing,differenceMinor:difference});
    const id=crypto.randomUUID(),save=db.transaction(()=>{
      db.prepare(`INSERT INTO bank_reconciliations(id,company_id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status,reconciled_at) VALUES(?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`).run(id,companyId,accountCode,statementStart,statementEnd,closingMinor,bookClosing,0,'reconciled');
      const insert=db.prepare('INSERT INTO bank_reconciliation_lines(reconciliation_id,company_id,journal_entry_id,statement_amount_minor) VALUES(?,?,?,?)');
      matched.forEach(x=>insert.run(id,companyId,x.journalId,x.amountMinor));
      db.prepare("UPDATE bank_statement_imports SET statement_start=?,statement_end=?,closing_balance=?,status='reconciled',updated_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=? AND status<>'reconciled'").run(statementStart,statementEnd,closingBalance,item.id,companyId);
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(companyId,req.user.id,'bank_statement_reconciled',id,JSON.stringify({importId:item.id,documentId:item.document_id,accountCode,matchedCount:matched.length}));
    });
    save();res.status(201).json({reconciled:true,reconciliationId:id,matchedCount:matched.length,differenceMinor:0});
  }catch(error){if(String(error?.code||'').startsWith('SQLITE_CONSTRAINT'))return res.status(409).json({error:'A ledger entry has already been reconciled or this statement conflicts with an existing reconciliation.'});res.status(400).json({error:error.message||'Statement reconciliation failed.'})}
});
app.get('/api/ledger/audit-events', (req,res) => {
  try {
    const events=db.prepare('SELECT e.id,e.actor_user_id,u.email AS actor_email,e.event_type,e.entity_id,e.details_json,e.created_at FROM ledger_audit_events e LEFT JOIN app_users u ON u.id=e.actor_user_id WHERE e.company_id=? ORDER BY e.id DESC LIMIT 200').all(req.user.company_id);
    res.json({events:events.map(event=>({...event,details:(()=>{try{return JSON.parse(event.details_json)}catch{return {}}})()}))});
  } catch(err) { res.status(500).json({error:'Ledger audit history could not be loaded.'}); }
});

app.get('/api/ledger/reconciliations', (req,res) => {
  try {
    const rows=db.prepare('SELECT id,account_code,statement_start,statement_end,statement_closing_minor,book_closing_minor,difference_minor,status,created_at,reconciled_at FROM bank_reconciliations WHERE company_id=? ORDER BY statement_end DESC,created_at DESC LIMIT 100').all(req.user.company_id);
    res.json({reconciliations:rows});
  } catch(err) { res.status(500).json({error:'Bank reconciliation history could not be loaded.'}); }
});

app.get('/api/ledger/journals', (req,res) => {
  try {
    const headers = db.prepare(`SELECT e.id,e.entry_date,e.currency,e.source_type,e.source_id,e.description,e.total_debit_minor,e.total_credit_minor,e.created_at,
      s.settlement_type,src.source_id AS settled_source_id,src.description AS settled_description,s.amount_minor AS settled_amount_minor
      FROM journal_entries e
      LEFT JOIN ledger_settlements s ON s.settlement_journal_entry_id=e.id AND s.company_id=e.company_id
      LEFT JOIN journal_entries src ON src.id=s.source_journal_entry_id AND src.company_id=e.company_id
      WHERE e.company_id=? ORDER BY e.entry_date DESC,e.created_at DESC LIMIT 100`).all(req.user.company_id);
    const getLines = db.prepare(`SELECT line_number,account_code,debit_minor,credit_minor,memo
      FROM journal_lines WHERE journal_entry_id=? AND company_id=? ORDER BY line_number`);
    res.json({journals:headers.map(header=>({...header,lines:getLines.all(header.id,req.user.company_id)}))});
  } catch (err) {
    res.status(500).json({error:'Ledger history could not be loaded.'});
  }
});

app.get('/api/ledger/trial-balance', (req,res) => {
  try {
    const rows = db.prepare(`SELECT a.code,a.name,a.account_type,a.normal_balance,
      COALESCE(SUM(l.debit_minor),0) AS debit_minor,
      COALESCE(SUM(l.credit_minor),0) AS credit_minor
      FROM ledger_accounts a
      LEFT JOIN journal_lines l ON l.company_id=a.company_id AND l.account_code=a.code
      WHERE a.company_id=? AND a.is_active=1
      GROUP BY a.code,a.name,a.account_type,a.normal_balance
      ORDER BY a.code`).all(req.user.company_id);
    const totalDebits = rows.reduce((sum,row)=>sum+row.debit_minor,0);
    const totalCredits = rows.reduce((sum,row)=>sum+row.credit_minor,0);
    res.json({currency:db.prepare('SELECT base_currency FROM companies WHERE id=?').get(req.user.company_id)?.base_currency||'INR',
      balanced:totalDebits===totalCredits,totalDebits,totalCredits,
      accounts:rows.map(row=>({...row,net_minor:row.debit_minor-row.credit_minor}))});
  } catch (err) {
    res.status(500).json({error:'Trial balance could not be loaded.'});
  }
});

function hasWorkspaceFeature(user,featureKey){
  if(['admin','developer'].includes(user.role))return true;
  const saved=db.prepare('SELECT allowed FROM app_user_feature_permissions WHERE user_id=? AND company_id=? AND feature_key=?').get(user.id,user.company_id,featureKey);
  if(saved)return Number(saved.allowed)===1;
  return (user.departments||[]).includes('finance')&&['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(featureKey);
}
function restrictWorkspaceStateForUser(user,state){
  if(!state||typeof state!=='object'||user.role!=='user')return state;
  const safe={...state};
  if(!hasWorkspaceFeature(user,'finance.intelligence')){
    for(const key of ['cash','buffer','speed','swept','recurringFlows'])delete safe[key];
  }
  if(!hasWorkspaceFeature(user,'finance.banking')){
    for(const key of ['advances','capital','log'])delete safe[key];
    if(Array.isArray(safe.transactions))safe.transactions=safe.transactions.filter(item=>['sales','purchase'].includes(String(item?.type||'')));
  }
  return safe;
}
app.get('/api/finance/workspace-state',(req,res)=>{
  try{
    const row=db.prepare('SELECT state_json,updated_at FROM finance_workspace_state WHERE company_id=?').get(req.user.company_id);
    let state=null;
    if(row?.state_json){try{state=JSON.parse(row.state_json)}catch{}}
    state=restrictWorkspaceStateForUser(req.user,state);
    res.json({state,updatedAt:row?.updated_at||null});
  }catch{res.status(500).json({error:'Finance workspace state could not be loaded.'})}
});
app.put('/api/finance/workspace-state',(req,res)=>{
  try{
    let state=sanitizeFinanceWorkspaceState(req.body?.state);
    if(req.user.role==='user'){
      const existingRow=db.prepare('SELECT state_json FROM finance_workspace_state WHERE company_id=?').get(req.user.company_id);
      let existing={};try{existing=existingRow?.state_json?sanitizeFinanceWorkspaceState(JSON.parse(existingRow.state_json)):{};}catch{}
      if(!hasWorkspaceFeature(req.user,'finance.intelligence')){
        for(const key of ['cash','buffer','speed','swept','recurringFlows'])if(existing[key]!==undefined)state[key]=existing[key];else delete state[key];
      }
      if(!hasWorkspaceFeature(req.user,'finance.banking')){
        for(const key of ['advances','capital','log'])if(existing[key]!==undefined)state[key]=existing[key];else delete state[key];
        const restricted=(existing.transactions||[]).filter(item=>!['sales','purchase'].includes(String(item?.type||'')));
        const permitted=(state.transactions||[]).filter(item=>['sales','purchase'].includes(String(item?.type||'')));
        state.transactions=[...restricted,...permitted].slice(-5000);
      }
    }
    const serialized=JSON.stringify(state);
    if(Buffer.byteLength(serialized,'utf8')>2*1024*1024)return res.status(413).json({error:'Finance workspace state exceeds the 2 MB limit.'});
    db.prepare(`INSERT INTO finance_workspace_state(company_id,state_json,updated_at) VALUES(?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(company_id) DO UPDATE SET state_json=excluded.state_json,updated_at=CURRENT_TIMESTAMP`).run(req.user.company_id,serialized);
    res.json({saved:true,updatedAt:new Date().toISOString()});
  }catch(error){res.status(400).json({error:error.message||'Finance workspace state could not be saved.'})}
});

app.get('/api/finance/reports', (req,res) => {
  try {
    const report=buildLedgerFinancialReport(db,req.user.company_id,{
      from:req.query.from?String(req.query.from):undefined,
      to:req.query.to?String(req.query.to):undefined,
      asOf:req.query.asOf?String(req.query.asOf):undefined
    });
    res.json({source:'server-posted-ledger',report});
  } catch(error) {
    res.status(400).json({error:error.message||'Finance reports could not be generated.'});
  }
});

app.get('/api/finance/forecast-settings',(req,res)=>{
 try{
  const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(req.user.company_id);
  const row=db.prepare('SELECT cash_buffer_minor,collection_speed_days,recurring_flows_json FROM company_finance_preferences WHERE company_id=?').get(req.user.company_id);
  const exponent=new Intl.NumberFormat('en',{style:'currency',currency:company?.base_currency||'INR'}).resolvedOptions().maximumFractionDigits,scale=10**exponent;
  let flows=[];try{flows=JSON.parse(row?.recurring_flows_json||'[]')}catch{}
  res.json({configured:Boolean(row),cashBuffer:Number(row?.cash_buffer_minor||0)/scale,collectionSpeedDays:Number(row?.collection_speed_days||0),recurringFlows:flows.map(flow=>({...flow,amount:Number(flow.amountMinor||0)/scale,amountMinor:undefined}))});
 }catch(error){res.status(500).json({error:'Finance forecast settings could not be loaded.'})}
});
app.put('/api/finance/forecast-settings',(req,res)=>{
 try{
  const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(req.user.company_id);
  if(!company)return res.status(404).json({error:'Company settings were not found.'});
  if(req.body?.recurringFlows!==undefined&&!Array.isArray(req.body.recurringFlows))return res.status(400).json({error:'Recurring cash-flow assumptions must be provided as a list.'});
  const cashBuffer=Number(req.body?.cashBuffer??0),collectionSpeedDays=Number(req.body?.collectionSpeedDays??0),flows=Array.isArray(req.body?.recurringFlows)?req.body.recurringFlows:[];
  if(!Number.isFinite(cashBuffer)||cashBuffer<0||cashBuffer>1e12)return res.status(400).json({error:'Cash buffer must be between 0 and 1,000,000,000,000.'});
  if(!Number.isInteger(collectionSpeedDays)||collectionSpeedDays<0||collectionSpeedDays>60)return res.status(400).json({error:'Collection speed must be a whole number from 0 to 60 days.'});
  if(flows.length>100)return res.status(413).json({error:'A maximum of 100 recurring cash-flow assumptions can be saved.'});
  const safeFlows=flows.map(flow=>{
   const label=String(flow?.label||'').trim().slice(0,100),direction=String(flow?.direction||''),amount=Number(flow?.amount),startDate=String(flow?.startDate||''),intervalDays=Number(flow?.intervalDays);
   if(!label||!['inflow','outflow'].includes(direction)||!Number.isFinite(amount)||amount<=0||amount>1e12||!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||Number.isNaN(Date.parse(startDate+'T00:00:00Z'))||new Date(startDate+'T00:00:00Z').toISOString().slice(0,10)!==startDate||![7,14,30,90,365].includes(intervalDays))throw new Error('Each recurring flow needs a label, direction, positive amount, valid start date and supported interval.');
   return {id:String(flow.id||crypto.randomUUID()).slice(0,80),label,direction,amountMinor:toMinorUnits(amount,company.base_currency),startDate,intervalDays};
  });
  const bufferMinor=cashBuffer===0?0:toMinorUnits(cashBuffer,company.base_currency);
  db.prepare(`INSERT INTO company_finance_preferences(company_id,cash_buffer_minor,collection_speed_days,recurring_flows_json,updated_by)
   VALUES(?,?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET cash_buffer_minor=excluded.cash_buffer_minor,collection_speed_days=excluded.collection_speed_days,recurring_flows_json=excluded.recurring_flows_json,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`)
   .run(req.user.company_id,bufferMinor,collectionSpeedDays,JSON.stringify(safeFlows),req.user.id);
  db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'forecast_settings_updated',req.user.company_id,JSON.stringify({cashBufferMinor:bufferMinor,collectionSpeedDays,recurringFlowCount:safeFlows.length}));
  res.json({saved:true});
 }catch(error){res.status(400).json({error:error.message||'Finance forecast settings could not be saved.'})}
});
app.get('/api/finance/open-items',(req,res)=>{
 try{
  const companyId=req.user.company_id,company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(companyId);
  const queryType=String(req.query.type||'all');
  if(!['all','receivable','payable','tax'].includes(queryType))return res.status(400).json({error:'Choose all, receivable, payable or tax.'});
  const definitions=[
   {kind:'receivable',source:'customer_invoice',account:'1100',settlement:'customer_receipt',advanceTable:'ledger_customer_advance_applications',advanceColumn:'invoice_journal_entry_id',refund:'customer_refund',side:'debit'},
   {kind:'payable',source:'supplier_bill',account:'2000',settlement:'supplier_payment',advanceTable:'ledger_supplier_advance_applications',advanceColumn:'bill_journal_entry_id',refund:'supplier_refund',side:'credit'},
   {kind:'tax',source:'tax_liability',account:'2100',settlement:'tax_payment',advanceTable:null,advanceColumn:null,refund:null,side:'credit'}
  ].filter(item=>queryType==='all'||item.kind===queryType);
  const items=[];
  for(const definition of definitions){
   const rows=db.prepare(`SELECT r.journal_entry_id,r.party_key,r.external_reference,r.due_date,r.expected_date,e.entry_date,e.description,
     COALESCE(SUM(l.${definition.side}_minor),0) AS gross_minor
     FROM ledger_references r JOIN journal_entries e ON e.id=r.journal_entry_id AND e.company_id=r.company_id
     JOIN journal_lines l ON l.journal_entry_id=e.id AND l.company_id=e.company_id AND l.account_code=?
     WHERE r.company_id=? AND r.source_type=? GROUP BY r.journal_entry_id,r.party_key,r.external_reference,r.due_date,r.expected_date,e.entry_date,e.description
     ORDER BY e.entry_date DESC,e.created_at DESC`).all(definition.account,companyId,definition.source);
   for(const row of rows){
    const settled=db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_settlements WHERE company_id=? AND source_journal_entry_id=? AND settlement_type=?').get(companyId,row.journal_entry_id,definition.settlement).amount;
    const advanced=definition.advanceTable?db.prepare(`SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ${definition.advanceTable} WHERE company_id=? AND ${definition.advanceColumn}=?`).get(companyId,row.journal_entry_id).amount:0;
    const refunded=definition.refund?db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM ledger_movements WHERE company_id=? AND source_type=? AND party_key=? AND external_reference=?').get(companyId,definition.refund,row.party_key,row.external_reference).amount:0;
    const gross=Number(row.gross_minor),paid=Number(settled)+Number(advanced)+Number(refunded),balance=Math.max(0,gross-paid);
    items.push({type:definition.kind,journalId:row.journal_entry_id,party:row.party_key,reference:row.external_reference,date:row.entry_date,dueDate:row.due_date||row.entry_date,expectedDate:row.expected_date||row.due_date||row.entry_date,description:row.description,grossMinor:gross,settledMinor:Number(settled),advanceAppliedMinor:Number(advanced),refundedMinor:Number(refunded),balanceMinor:balance,status:balance===0?'paid':paid>0?'part-paid':'open'});
   }
  }
  res.json({currency:company?.base_currency||'INR',items:items.sort((a,b)=>b.date.localeCompare(a.date))});
 }catch(error){res.status(500).json({error:'Outstanding invoices and supplier bills could not be loaded.'})}
});
app.get('/api/finance/dashboard-summary', (req,res) => {
  try {
    const asOf=req.query.asOf?String(req.query.asOf):new Date().toISOString().slice(0,10);
    const report=buildLedgerFinancialReport(db,req.user.company_id,{from:asOf,to:asOf,asOf});
    res.json({
      source:'server-posted-ledger',
      currency:report.currency,
      asOf:report.period.asOf,
      cashBalanceMinor:report.cashPosition.cashMinor,
      receivablesMinor:report.workingCapital.receivablesMinor,
      payablesMinor:report.workingCapital.payablesMinor,
      netProfitMinor:report.profitAndLoss.netProfitMinor,
      balanceSheetDifferenceMinor:report.balanceSheet.balancingDifferenceMinor
    });
  } catch(error) {
    res.status(400).json({error:error.message||'Finance dashboard summary could not be generated.'});
  }
});

function requirePlatformDeveloper(req,res,next){
  if(req.user?.role!=='developer')return res.status(403).json({error:'Only a platform Developer can access database backup controls.'});
  next();
}
const backupLimiter=rateLimit({windowMs:60_000,limit:2,standardHeaders:true,legacyHeaders:false});
app.get('/api/backup/status',requirePlatformDeveloper,(req,res)=>res.json(databaseBackup.getStatus()));
app.post('/api/backup/run',requirePlatformDeveloper,backupLimiter,async(req,res)=>{const status=await databaseBackup.runNow();if(status.lastError)return res.status(503).json({error:status.lastError,status});if(!status.enabled)return res.status(503).json({error:'Configure DB_PATH on persistent storage to enable database backups.',status});res.json({created:true,status})});
app.get('/api/health', (_req,res) => res.json({
  status:'ok',
  aiConfigured:Boolean(openai),
  accessControlConfigured:accessGateEnabled,
  persistentDatabasePathConfigured:Boolean(process.env.DB_PATH),
  backupConfigured:databaseBackup.getStatus().enabled,
  backupLastSuccessAt:databaseBackup.getStatus().lastSuccessAt,
  database:'connected',
  product:'AUREX Finance Intelligence'
}));

app.get('/api/settings/company',(req,res)=>{
 const row=db.prepare('SELECT id,name,base_currency,display_currency FROM companies WHERE id=?').get(req.user.company_id);
 if(!row)return res.status(404).json({error:'Company settings were not found.'});
 res.json({id:row.id,name:row.name,baseCurrency:row.base_currency,displayCurrency:row.display_currency||row.base_currency});
});
app.put('/api/settings/company',accountManagementRequired,(req,res)=>{
 const name=String(req.body?.name||'').trim();
 if(!name||name.length>140)return res.status(400).json({error:'Enter a company name between 1 and 140 characters.'});
 const result=db.prepare('UPDATE companies SET name=? WHERE id=?').run(name,req.user.company_id);
 if(!result.changes)return res.status(404).json({error:'Company settings were not found.'});
 res.json({saved:true,name});
});
app.get('/api/settings/currency',(req,res)=>{
  const row=db.prepare('SELECT base_currency,display_currency FROM companies WHERE id=?').get(req.user.company_id);
  if(!row)return res.status(404).json({error:'Company settings were not found.'});
  res.json({baseCurrency:row.base_currency,displayCurrency:row.display_currency||row.base_currency});
});
app.put('/api/settings/currency',(req,res)=>{
  try{
    const displayCurrency=validateCurrencyCode(req.body?.displayCurrency);
    const result=db.prepare('UPDATE companies SET display_currency=? WHERE id=?').run(displayCurrency,req.user.company_id);
    if(!result.changes)return res.status(404).json({error:'Company settings were not found.'});
    const row=db.prepare('SELECT base_currency,display_currency FROM companies WHERE id=?').get(req.user.company_id);
    res.json({baseCurrency:row.base_currency,displayCurrency:row.display_currency});
  }catch(error){res.status(400).json({error:error.message||'Display currency could not be saved.'})}
});
app.get('/api/fx/rate',async(req,res)=>{
  try{
    const company=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(req.user.company_id);
    if(!company)return res.status(404).json({error:'Company accounting currency was not found.'});
    const quote=validateCurrencyCode(req.query.to||company.base_currency);
    const rate=await fetchFxRate(db,company.base_currency,quote,{date:req.query.date?String(req.query.date):null});
    res.json({...rate,accountingBaseCurrency:company.base_currency});
  }catch(error){
    res.status(503).json({rateAvailable:false,error:'A reliable exchange rate is unavailable. Amounts must remain in the accounting base currency.',detail:String(error?.message||error).slice(0,180)});
  }
});
app.get('/api/autonomy/status',(_req,res)=>res.json({worker:'server-side'}));
app.get('/api/autonomy/insights',(req,res)=>res.json({insights:listAutonomyInsights(db,req.user.company_id)}));
app.get('/api/budgets',(req,res)=>{
  const currency=db.prepare('SELECT base_currency FROM companies WHERE id=?').get(req.user.company_id)?.base_currency||'INR';
  res.json({currency,targets:listBudgetTargets(db,req.user.company_id)});
});
app.post('/api/budgets',(req,res)=>{
  try{
    const target=saveBudgetTarget(db,req.body||{},req.user.company_id);
    res.status(201).json({target});
  }catch(error){res.status(400).json({error:error.message||'Budget target could not be saved.'})}
});

function requireDurableDocumentStorage(_req,res,next){
  if(!accessGateEnabled)return res.status(503).json({error:'Server-side client documents are disabled until AUREX_ACCESS_USERNAME and AUREX_ACCESS_PASSWORD are configured.'});
  if(isPostgresMode){if(!documentStorage)return res.status(503).json({error:'Neon Object Storage is not configured.'});return next();}
  if(!process.env.DB_PATH)return res.status(503).json({error:'Server-side client documents are disabled until DB_PATH points to persistent storage.'});
  next();
}
app.get('/api/clients',(req,res)=>{
 try{
  const rows=db.prepare('SELECT id,name,profile_json,created_at,updated_at FROM company_clients WHERE company_id=? ORDER BY name COLLATE NOCASE').all(req.user.company_id);
  res.json({clients:rows.map(row=>{let profile={};try{profile=JSON.parse(row.profile_json)}catch{}return {...profile,id:row.id,name:row.name,createdAt:row.created_at,updatedAt:row.updated_at}})});
 }catch(error){res.status(500).json({error:'Company client records could not be loaded.'})}
});
app.post('/api/clients/sync',(req,res)=>{
 try{
  const profiles=Array.isArray(req.body?.profiles)?req.body.profiles:[];
  if(profiles.length>1000)return res.status(413).json({error:'A maximum of 1,000 client profiles can be synchronized at once.'});
  const save=db.transaction(()=>{
   const upsert=db.prepare(`INSERT INTO company_clients(id,company_id,name,profile_json) VALUES(?,?,?,?)
    ON CONFLICT(company_id,name) DO UPDATE SET profile_json=excluded.profile_json,updated_at=CURRENT_TIMESTAMP`);
   for(const raw of profiles){
    const profile=raw&&typeof raw==='object'?raw:{},name=String(profile.name||'').trim().slice(0,120);
    if(!name)continue;
    const safe={name,type:String(profile.type||'Client / Supplier').slice(0,80),contact:String(profile.contact||'').slice(0,120),email:String(profile.email||'').slice(0,180),phone:String(profile.phone||'').slice(0,50),website:String(profile.website||'').slice(0,180),industry:String(profile.industry||'').slice(0,120),taxId:String(profile.taxId||'').slice(0,100),address:String(profile.address||'').slice(0,1000),notes:String(profile.notes||'').slice(0,10000),tasks:String(profile.tasks||'').slice(0,5000),activity:Array.isArray(profile.activity)?profile.activity.slice(-200):[]};
    const json=JSON.stringify(safe);if(json.length>25000)throw new Error('A client profile is too large to save.');
    upsert.run(crypto.randomUUID(),req.user.company_id,name,json);
   }
  });
  save();db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)').run(req.user.company_id,req.user.id,'client_profiles_synchronized',req.user.company_id,JSON.stringify({submittedCount:profiles.length}));res.json({saved:profiles.length});
 }catch(error){res.status(400).json({error:error.message||'Client records could not be saved.'})}
});
const documentUploadLimiter=rateLimit({windowMs:60_000,limit:20,standardHeaders:true,legacyHeaders:false});
app.get('/api/company-documents',requireDurableDocumentStorage,(req,res)=>{
  const clientName=String(req.query.clientName||'').trim().slice(0,120);
  if(!clientName)return res.status(400).json({error:'A client name is required.'});
  const rows=db.prepare(`SELECT id,client_name,category,file_name,mime_type,size_bytes,extraction_status,
    extraction_json,extraction_error,created_at,updated_at FROM company_documents
    WHERE company_id=? AND client_name=? ORDER BY created_at DESC`).all(req.user.company_id,clientName);
  res.json({documents:rows.map(row=>({...row,extracted:row.extraction_json?JSON.parse(row.extraction_json):null,extraction_json:undefined}))});
});
app.post('/api/company-documents',documentUploadLimiter,requireDurableDocumentStorage,(req,res)=>{
  try{
    const clientName=String(req.body?.clientName||'').trim().slice(0,120);
    const category=String(req.body?.category||'other').trim().slice(0,60);
    const fileName=String(req.body?.fileName||'').trim().slice(0,180);
    const mimeType=String(req.body?.mimeType||'application/octet-stream').toLowerCase().slice(0,120);
    const encoded=req.body?.dataBase64;
    if(!clientName||!fileName)return res.status(400).json({error:'Client and file names are required.'});
    if(typeof encoded!=='string'||!encoded||encoded.length>21*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return res.status(400).json({error:'Invalid file data or file larger than 15 MB.'});
    const bytes=Buffer.from(encoded,'base64');
    if(!bytes.length||bytes.length>15*1024*1024)return res.status(413).json({error:'File must be 15 MB or smaller.'});
    const supported=new Set(['application/pdf','image/jpeg','image/png','image/webp','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/csv']);
    const signatures={
      'application/pdf':bytes.subarray(0,5).toString('ascii')==='%PDF-',
      'image/jpeg':bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,
      'image/png':bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
      'image/webp':bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'
    };
    if(supported.has(mimeType)&&signatures[mimeType]===false)return res.status(415).json({error:'The file content does not match its declared format.'});
    if(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(mimeType)&&bytes.subarray(0,2).toString()!=='PK')return res.status(415).json({error:'The Office file signature is invalid.'});
    if(mimeType==='text/csv'&&bytes.includes(0))return res.status(415).json({error:'CSV file contains binary data.'});
    const hash=crypto.createHash('sha256').update(bytes).digest('hex');
    const existing=db.prepare('SELECT id,extraction_status FROM company_documents WHERE company_id=? AND client_name=? AND sha256=?').get(req.user.company_id,clientName,hash);
    if(existing)return res.status(200).json({duplicate:true,documentId:existing.id,extractionStatus:existing.extraction_status});
    const id=crypto.randomUUID(),status=supported.has(mimeType)?'queued':'unsupported';
    db.prepare(`INSERT INTO company_documents(id,company_id,client_name,category,file_name,mime_type,size_bytes,sha256,file_data,extraction_status)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,req.user.company_id,clientName,category,fileName,mimeType,bytes.length,hash,bytes,status);
    res.status(201).json({documentId:id,extractionStatus:status,stored:true});
  }catch(error){console.error('AUREX company document upload failed:',error?.message||error);res.status(500).json({error:'The document could not be stored.'})}
});
app.get('/api/company-documents/:id/download',requireDurableDocumentStorage,(req,res)=>{
  const row=db.prepare('SELECT file_name,mime_type,file_data FROM company_documents WHERE id=? AND company_id=?').get(req.params.id,req.user.company_id);
  if(!row)return res.status(404).json({error:'Document not found.'});
  res.setHeader('Content-Type',row.mime_type||'application/octet-stream');
  res.setHeader('Content-Disposition','attachment; filename="'+String(row.file_name).replace(/["\\\\\r\n]/g,'_')+'"');
  res.send(row.file_data);
});
app.delete('/api/company-documents/:id',requireDurableDocumentStorage,(req,res)=>{
  try{
    const result=db.transaction(()=>{
      const doc=db.prepare('SELECT review_status,posted_journal_id FROM company_documents WHERE id=? AND company_id=?').get(req.params.id,req.user.company_id);
      if(!doc)return {status:404,error:'Document not found.'};
      if(doc.review_status!=='rejected'||doc.posted_journal_id)return {status:409,error:'Only rejected documents that have not been posted to the ledger can be deleted.'};
      const deleted=db.prepare("DELETE FROM company_documents WHERE id=? AND company_id=? AND review_status='rejected' AND posted_journal_id IS NULL").run(req.params.id,req.user.company_id);
      if(!deleted.changes)return {status:409,error:'The document changed while deletion was being prepared. Refresh and retry.'};
      db.prepare('INSERT INTO ledger_audit_events(company_id,actor_user_id,event_type,entity_id,details_json) VALUES(?,?,?,?,?)')
        .run(req.user.company_id,req.user.id,'document_deleted',req.params.id,JSON.stringify({reviewStatus:'rejected'}));
      return {deleted:true};
    })();
    if(result.error)return res.status(result.status).json({error:result.error});
    res.json({deleted:true});
  }catch(error){
    if(String(error?.code||'').startsWith('SQLITE_CONSTRAINT'))return res.status(409).json({error:'This document is linked to a bank statement import and cannot be deleted.'});
    res.status(500).json({error:'The document could not be deleted.'});
  }
});
app.post('/api/company-documents/:id/retry',requireDurableDocumentStorage,(req,res)=>{
  const result=db.prepare("UPDATE company_documents SET extraction_status='queued',extraction_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=? AND extraction_status='failed'").run(req.params.id,req.user.company_id);
  if(!result.changes)return res.status(409).json({error:'Only failed document-reading jobs can be retried. Unsupported file formats cannot be retried yet.'});
  res.json({queued:true});
});
app.post('/api/company-documents/:id/mark-reviewed',requireDurableDocumentStorage,(req,res)=>{
  const result=db.prepare("UPDATE company_documents SET extraction_status='reviewed',updated_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=? AND extraction_status IN ('ready_for_review','needs_review')").run(req.params.id,req.user.company_id);
  if(!result.changes)return res.status(409).json({error:'Only completed document extractions can be marked reviewed.'});
  res.json({reviewed:true});
});



const documentLimiter = rateLimit({windowMs:60_000,limit:8,standardHeaders:true,legacyHeaders:false});
app.post('/api/documents/extract', documentLimiter, async (req,res) => {
  const startedAt = Date.now();
  try {
    if (!openai) return res.status(503).json({error:'Document reading is not configured on this preview. The server is missing OPENAI_API_KEY.'});
    const {fileName,mimeType,dataBase64} = req.body || {};
    const allowed = new Set(['application/pdf','image/jpeg','image/png','image/webp']);
    if (!allowed.has(mimeType)) return res.status(415).json({error:'Supported files: PDF, JPG, PNG and WEBP.'});
    if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length > 20*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) return res.status(400).json({error:'Invalid file data or file larger than 15 MB.'});
    const bytes = Buffer.from(dataBase64,'base64');
    if (!bytes.length || bytes.length > 15*1024*1024) return res.status(413).json({error:'File must be 15 MB or smaller.'});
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
      : [{type:'input_image',image_url:dataUrl,detail:'low'}];
    const configuredModel = String(process.env.OPENAI_DOCUMENT_MODEL || '').trim();
    const model = configuredModel || 'gpt-4.1-nano';
    const response = await openai.responses.create({
      model,
      instructions: `Extract business-document fields accurately. Never guess. Return only a JSON object with this shape: {"document_type":"sales_invoice|supplier_bill|receipt|bank_statement|tax_document|purchase_order|credit_note|other","party_name":string|null,"document_number":string|null,"document_date":"YYYY-MM-DD"|null,"due_date":"YYYY-MM-DD"|null,"currency":string|null,"subtotal":number|null,"tax_amount":number|null,"total_amount":number|null,"amount_paid":number|null,"balance_due":number|null,"payment_status":"paid|unpaid|part_paid|unknown","line_items":[{"description":string,"quantity":number|null,"unit_price":number|null,"amount":number|null}],"tax_ids":string[],"notes":string[],"confidence":"high|medium|low","needs_review":string[]}. Use numbers without currency symbols. Use ISO dates only when clear. Missing or uncertain values must be null and explained in needs_review. Do not infer payment status.`,
      input:[{role:'user',content:[{type:'input_text',text:'Read this business document and extract its key fields for user review. Filename: '+String(fileName||'uploaded document').slice(0,180)},...content]}],
      text:{format:{type:'json_object'}},
      max_output_tokens:1400,
      store:false
    },{timeout:35000,maxRetries:0});
    const raw=(response.output_text||'').trim();
    let extracted;
    try { extracted=JSON.parse(raw); } catch { throw new Error('The document reader returned an invalid result. Try a clearer scan or a smaller PDF.'); }
    if (!extracted || typeof extracted !== 'object' || !Array.isArray(extracted.line_items) || !Array.isArray(extracted.needs_review)) throw new Error('The extracted result was incomplete. Try a clearer scan.');
    console.info('AUREX document extraction completed:',{model,durationMs:Date.now()-startedAt,mimeType,bytes:bytes.length});
    res.json({extracted,model,durationMs:Date.now()-startedAt});
  } catch(err) {
    const status = Number(err?.status || err?.statusCode || 0);
    const code = String(err?.code || '');
    const errorType = String(err?.type || '');
    const providerMessage = String(err?.message || '');
    const requestId = err?.request_id || err?.headers?.['x-request-id'] || null;
    console.error('AUREX document extraction failed:',{status,code,errorType,message:providerMessage,requestId,durationMs:Date.now()-startedAt});
    if (err?.message?.startsWith('The document reader returned')) return res.status(422).json({error:err.message});
    if (code==='ETIMEDOUT' || code==='ECONNABORTED' || /timed out/i.test(err?.message||'')) return res.status(504).json({error:'Document reading timed out after 35 seconds. Try a smaller file or a clearer, lower-page-count PDF.'});
    const quotaExhausted = ['insufficient_quota','billing_hard_limit_reached'].includes(code) ||
      ['insufficient_quota','billing_hard_limit_reached'].includes(errorType) ||
      /exceeded your current quota|billing hard limit|insufficient quota|no remaining credits/i.test(providerMessage);
    if (status===401 || status===403) return res.status(503).json({error:'AUREX cannot access the document-reading API. The API key may be invalid or lack permission. Check OPENAI_API_KEY in the preview server settings.'});
    if (status===402 || (status===429 && quotaExhausted)) return res.status(503).json({error:'AUREX document reading is temporarily unavailable because the OpenAI API account has no available credits or has reached its billing limit. Add API credits or increase the API billing limit in the OpenAI Platform, then try again. Your document has not been saved and no financial records were changed.'});
    if (status===429) return res.status(503).json({error:'AUREX document reading is temporarily rate-limited by the AI provider. Wait a minute and try again. Your document has not been saved and no financial records were changed.'});
    if (status===400 || status===404) return res.status(422).json({error:'The document-reading model rejected this file or model setting. Check OPENAI_DOCUMENT_MODEL; use gpt-4.1-nano or leave it unset. Your document has not been saved and no financial records were changed.'});
    if (status>=500) return res.status(502).json({error:'The document-reading service is temporarily unavailable. Please retry shortly.'});
    res.status(500).json({error:'AUREX could not read this file. Check the preview server logs for the extraction error and request ID.'});
  }
});
app.post('/api/ai/ask', aiLimiter, async (req,res) => {
  try {
    if (!openai) return res.status(503).json({error:'AI is not configured. Add OPENAI_API_KEY to your .env file and restart AUREX.'});
    const question = String(req.body?.question || '').trim();
    if (!question || question.length > 1500) return res.status(400).json({error:'Enter a question up to 1,500 characters.'});
    const snapshot = calculateSnapshot(cleanSnapshot(req.body?.snapshot));
    const companyId = req.user.company_id;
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

app.get('/api/ai/history', (req,res) => {
  const rows = db.prepare(`SELECT role,content,created_at FROM ai_conversations
    WHERE company_id=? ORDER BY id DESC LIMIT 50`).all(req.user.company_id).reverse();
  res.json({messages:rows});
});

app.use((req,res,next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return res.sendFile(path.join(__dirname,'public','index.html'));
  }
  next();
});

export const server = app.listen(PORT, () => {
  console.log(`AUREX Finance Intelligence running at http://localhost:${PORT}`);
  console.log(`AI configured: ${Boolean(openai)}`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down Businest server.`);
  const forceExit = setTimeout(() => process.exit(1), 10000);
  forceExit.unref();
  try {
    await Promise.allSettled([
      Promise.resolve(autonomyMonitor.stop()),
      Promise.resolve(documentWorker.stop()),
      Promise.resolve(recurringFinanceScheduler.stop()),
      Promise.resolve(documentStorage?.close()),
      Promise.resolve(databaseBackup.stop())
    ]);
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    if (isPostgresMode) await db.close();
    clearTimeout(forceExit);
    process.exit(0);
  } catch (error) {
    console.error('Businest graceful shutdown failed:', error?.message || error);
    clearTimeout(forceExit);
    process.exit(1);
  }
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
