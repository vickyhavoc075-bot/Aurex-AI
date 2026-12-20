-- Bank Account Aggregator and India indirect-tax foundations.
CREATE TABLE IF NOT EXISTS bank_aa_consents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'setu',
  provider_consent_id text NOT NULL,
  consent_url text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  data_from timestamptz NOT NULL,
  data_to timestamptz NOT NULL,
  last_status_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id, provider, provider_consent_id),
  UNIQUE(id,company_id)
);
CREATE INDEX IF NOT EXISTS idx_bank_aa_consents_company ON bank_aa_consents(company_id,created_at DESC);

CREATE TABLE IF NOT EXISTS bank_aa_data_sessions (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  consent_id text NOT NULL,
  provider_session_id text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,provider_session_id),
  FOREIGN KEY(consent_id,company_id) REFERENCES bank_aa_consents(id,company_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bank_feed_transactions (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  provider text NOT NULL,
  provider_transaction_id text NOT NULL,
  account_mask text,
  transaction_date date NOT NULL,
  description text NOT NULL DEFAULT '',
  amount_minor bigint NOT NULL,
  direction text NOT NULL CHECK(direction IN ('credit','debit')),
  currency text NOT NULL DEFAULT 'INR',
  reference text,
  raw_hash text NOT NULL,
  status text NOT NULL DEFAULT 'unmatched' CHECK(status IN ('unmatched','matched','ignored')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,provider,provider_transaction_id)
);
CREATE INDEX IF NOT EXISTS idx_bank_feed_company_date ON bank_feed_transactions(company_id,transaction_date DESC);

CREATE TABLE IF NOT EXISTS india_tax_profiles (
  company_id text PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  gstin text,
  legal_name text,
  state_code text,
  gst_registration_type text NOT NULL DEFAULT 'regular',
  filing_frequency text NOT NULL DEFAULT 'monthly',
  tds_tan text,
  gsp_provider text,
  gsp_configured boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS india_tax_documents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_type text NOT NULL CHECK(document_type IN ('sales_invoice','sales_credit_note','purchase_invoice','purchase_debit_note','tds_deduction','tds_deposit')),
  document_date date NOT NULL,
  counterparty_name text NOT NULL,
  counterparty_gstin text,
  document_number text NOT NULL,
  place_of_supply_state text,
  supply_type text NOT NULL DEFAULT 'intra_state' CHECK(supply_type IN ('intra_state','inter_state','export','exempt','nil_rated')),
  taxable_minor bigint NOT NULL DEFAULT 0 CHECK(taxable_minor>=0),
  cgst_minor bigint NOT NULL DEFAULT 0 CHECK(cgst_minor>=0),
  sgst_minor bigint NOT NULL DEFAULT 0 CHECK(sgst_minor>=0),
  igst_minor bigint NOT NULL DEFAULT 0 CHECK(igst_minor>=0),
  cess_minor bigint NOT NULL DEFAULT 0 CHECK(cess_minor>=0),
  tds_section text,
  tds_rate numeric(9,6),
  tds_base_minor bigint,
  tds_minor bigint,
  financial_year text,
  tax_period text,
  source_journal_id text,
  review_status text NOT NULL DEFAULT 'draft' CHECK(review_status IN ('draft','reviewed','included_in_return','filed')),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,document_type,document_number)
);
CREATE INDEX IF NOT EXISTS idx_india_tax_docs_company_period ON india_tax_documents(company_id,tax_period,document_type);

CREATE TABLE IF NOT EXISTS india_tax_return_drafts (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  return_type text NOT NULL CHECK(return_type IN ('GSTR1','GSTR3B','TDS')),
  tax_period text NOT NULL,
  payload_json jsonb NOT NULL,
  validation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','validated','submitted','filed','rejected')),
  provider_reference text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,return_type,tax_period)
);
