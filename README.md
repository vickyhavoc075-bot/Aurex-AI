# AUREX Finance Intelligence

AUREX is an approval-first finance intelligence prototype. It is not yet production-ready for confidential or regulated financial records.

## Preview deployment

- Preview branch: `aurex-upgrade`
- Production branch: `main` (do not merge preview changes until release review).
- Build/runtime: Node.js 22.12.x.
- Start command: `npm start`.
- Test command: `npm test`.

## Required Render configuration

### Persistent database

The server uses SQLite and supports the `DB_PATH` environment variable. On Render, attach a persistent disk to the preview service and mount it at `/var/data`, then set:

```text
DB_PATH=/var/data/aurex.sqlite
```

Do not use the default application-directory database for business records on an ephemeral filesystem. Without a persistent disk, database changes can be lost when the service restarts or redeploys. A persistent disk is not automatically created by this repository.

### Preview access gate

The server supports an HTTP Basic Access gate. Set both of these as private Render environment variables to protect the preview site and API. Production refuses to start unless both are set and the password is at least 24 characters:

```text
AUREX_ACCESS_USERNAME=<choose a private username>
AUREX_ACCESS_PASSWORD=<choose a long unique password>
```

The browser will request these credentials when opening the preview. Leave neither variable unset in a shared preview. This is a single shared preview gate, not employee accounts, role permissions, or tenant isolation. Do not reuse an important personal password.

### Finance user provisioning (preview only)

The account dropdown includes User management and Change password. User management is protected by the preview HTTP Basic Access gate and supports up to **3 active Finance user records**. An administrator can add a company email and password, list accounts, and disable an account to free a seat. Passwords are stored as salted scrypt hashes, never as plain text.

- Configure both `AUREX_ACCESS_USERNAME` and `AUREX_ACCESS_PASSWORD` before using these management endpoints.
- First-time self-registration is disabled.
- Email verification is disabled and no verification email is sent.
- The employee sign-in/session flow is not enabled. These are provisioned credential records only; they do not yet create separate authenticated user sessions, roles, or company-data isolation.
- The three-user cap applies to active records in the server database. Use the persistent Render disk described above so the registry survives redeploys.

Do not treat this as production-grade multi-user security. A future release must add verified email activation, authenticated sessions, role/permission checks, tenant isolation, account recovery, and end-to-end security tests before user sign-in is enabled.

### Document extraction

Set `OPENAI_API_KEY` using a server-side secret in Render. Optionally set `OPENAI_DOCUMENT_MODEL`; if unset, the server defaults to `gpt-4.1-nano`. OpenAI API billing is separate from a ChatGPT subscription. Extraction will not work while the API project has no available credits or billing capacity.

### Security limitations

The current preview still uses a demo company identity for ledger API routes and a browser-only demo employee entry screen. It does not yet provide real user authentication, role permissions, or tenant isolation. Do not upload confidential or live customer financial records. A persistent disk alone does not solve these security limitations.

## Finance prototype scope

The preview includes configurable recurring forecast assumptions (7, 14, 30, 90 or 365-day intervals) and a shared HTTP Basic Access gate when both access environment variables are configured.

- Double-entry journal validation, account-level posting, duplicate transaction IDs and duplicate invoice-reference checks.
- Supported mapped transactions: customer invoices, supplier bills, customer receipts, supplier payments, tax liabilities and payments, customer advances, customer refunds, investor funding, owner capital, loan receipts and repayments (principal plus interest), other income, fixed-asset purchases and disposals, supplier refunds, investments / fixed deposits, cash-to-bank transfers, and reason-coded cash adjustments.
- Supplier refunds must reference a settled original supplier bill and reverse the original expense / inventory / asset account and applicable recoverable input tax.
- Asset disposals require original asset cost and accumulated depreciation; user-entered output tax is posted separately before gain or loss is calculated.
- Cash receipts and payments can be assigned to the cash control, current bank or cash-in-hand account. Transfers require two distinct cash/bank accounts and are rejected if the posted source-account balance is insufficient.
- Loan repayments split principal reduction from interest expense; only the principal portion reduces the recorded loan liability.
- The ledger panel compares dashboard cash, receivables, supplier payables and separately recorded general tax liabilities with server-posted control balances. It also displays ledger-only GST output/input and TDS receivable/payable balances; those are not represented as statutory return reconciliations.
- GST postings support manually entered tax amounts classified as intra-state CGST/SGST, inter-state IGST or an unclassified GST control. Customer credit notes reverse output GST; supplier refunds reverse recoverable input GST. The user remains responsible for the correct place-of-supply classification, rate, eligibility and source-document review. GST liability settlement can apply a user-entered amount from one selected input-tax-credit account against one selected output-liability account; the system validates both ledger balances but does not automate statutory cross-utilisation ordering or return reconciliation.
- TDS workflows support a user-entered withholding amount on customer receipts (TDS receivable) and supplier payments (TDS payable), plus a separate TDS deposit transaction that cannot exceed the recorded TDS payable balance. The settlement amount represents the gross invoice amount; cash movement is net of TDS. The TDS section can be recorded as a reference, but no section-specific rate, threshold, exemption or due-date calculation is performed automatically.
- Forecasts use deterministic daily cash movements, expected receipt/payment dates, recurring cash-flow assumptions and integer currency minor units; unsupported statistical confidence bands are not presented.
- Dashboard balances remain browser-local demo state while journals are server-side; reconciliation detects differences but does not provide authenticated company isolation or automatic bank-statement reconciliation.
- Tax amounts and TDS withheld are user-entered. The ledger provides basic India-style GST component and TDS withholding/deposit classifications, but it does not calculate statutory rates, determine place of supply, validate registration thresholds/exemptions, calculate TDS sections or thresholds, automatically calculate eligible input credits or statutory cross-utilisation, prepare/file GSTR or TDS returns, or replace a tax professional's review. Country-specific VAT regimes, multi-currency ledger posting and full asset-register depreciation schedules are not implemented.
- Customer invoices and supplier bills remain outstanding until separately settled.
- Receipts and supplier/tax payments require matching open items.
- Configurable recurring cash-flow assumptions are forecast scenarios only; adding one does not execute a payment or receipt.
- Document extraction is review-first; users must confirm before financial records are changed.

## Release gate

Before production use, complete authenticated user and company isolation, server-side document storage with access controls, persistent database configuration, backup/restore testing, API billing, and browser end-to-end testing of upload, confirmation, posting, settlement and dashboard reconciliation.
