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

Do not use the default application-directory database for business records on an ephemeral filesystem. Without a persistent disk, database changes can be lost when the service restarts or redeploys. A persistent disk is not automatically created by this repository. Set `BACKUP_DIR=/var/data/backups` to place scheduled local backups in a dedicated directory on the mounted disk. These are not off-site backups.

### Preview access gate

The server supports an HTTP Basic Access gate. Set both of these as private Render environment variables to protect the preview site and API. Production refuses to start unless both are set and the password is at least 24 characters:

```text
AUREX_ACCESS_USERNAME=<choose a private username>
AUREX_ACCESS_PASSWORD=<choose a long unique password>
```

The browser will request these credentials when opening the preview. Leave neither variable unset in a shared hosted environment. This shared gate is an additional perimeter layer; individual employee authentication, roles and company-scoped Finance APIs are handled separately by AUREX. Do not reuse an important personal password.

### Employee authentication and company workspaces

The first-time setup screen creates a company workspace and its first administrator. Subsequent employees sign in with their own email and password. Passwords are stored as salted scrypt hashes. Sessions use random opaque tokens stored as hashes in SQLite and an HttpOnly, SameSite=Strict cookie with a 12-hour expiry.

- Company administrators can provision up to **3 active employee accounts per company**, assign Admin or User roles, select one or more department permissions, list accounts and disable access.
- Developer access is reserved for platform operators and cannot be granted through company user management.
- Finance, ledger, reports, AI, documents, clients, settings and budget endpoints enforce the authenticated company identity and Finance department permission on the server.
- Account management endpoints require an authenticated Admin or Developer session. Employees can change only their own password; changing it revokes existing sessions.
- First-time self-registration and email verification remain disabled. The first administrator is created through the one-time workspace setup flow; in production, keep the preview HTTP Basic Access gate configured as an additional perimeter control.
- Sessions expire after 12 hours. Account recovery, MFA, verified email activation and session-device management are not implemented yet.

This is a significant improvement over the previous demo login, but it still requires independent security review and end-to-end verification before production use with confidential financial records.

### Platform-level tenant provisioning

AUREX platform operators can provision additional company tenants through the Developer role. Set a private `AUREX_PLATFORM_BOOTSTRAP_SECRET` of at least 32 characters in the server environment, then create the first Developer account once using the protected endpoint (include the preview Basic credentials too when that gate is enabled):

```bash
curl -X POST https://YOUR-AUREX-HOST/api/auth/bootstrap-developer \
  -H "Content-Type: application/json" \
  -H "X-AUREX-Platform-Bootstrap: YOUR_PLATFORM_BOOTSTRAP_SECRET" \
  -d '{"email":"platform-admin@yourdomain.com","password":"USE_A_STRONG_12_PLUS_CHARACTER_PASSWORD"}'
```

After signing in as that Developer, use Account → Platform companies to create separate company tenants and their first Admin accounts. Keep the bootstrap secret private and rotate/remove it after Developer provisioning.

### Database backups

When `DB_PATH` is configured, AUREX creates a SQLite snapshot at startup and then every 24 hours. The latest 14 snapshots are retained. By default, backups are stored in a `backups` directory beside the database; set `BACKUP_DIR` to select another directory on persistent storage. Administrators can inspect backup status and trigger a manual snapshot in Settings.

Backups are local files, not off-site disaster recovery. Configure a separate protected backup destination and test restoration before relying on them for production recovery. Do not place backup files on an ephemeral filesystem. To restore, stop the running AUREX service first, then run `DB_PATH=/path/to/aurex.sqlite npm run db:restore -- /path/to/backup.sqlite`. The restore utility checks SQLite integrity and preserves the previous database beside the target before replacing it. Never run a restore while the application is writing to the database.

### Document extraction

Set `OPENAI_API_KEY` using a server-side secret in Render. Optionally set `OPENAI_DOCUMENT_MODEL`; if unset, the server defaults to `gpt-4.1-nano`. OpenAI API billing is separate from a ChatGPT subscription. Extraction will not work while the API project has no available credits or billing capacity.

### Security and data limitations

Employee authentication, department permissions and company-scoped Finance API access are now implemented in the upgrade branch, but they have not yet completed the independent verification and testing phase. The first company workspace is created during administrator onboarding; existing legacy accounts are migrated to the legacy demo-company tenant. Posted journals, cash and open receivable/payable balances, cash-buffer and collection-speed assumptions, recurring cash-flow assumptions, accounting reports, bank statement records, company documents, client profiles, budgets, settings and AI history are stored against the authenticated company ID. Detailed transaction presentation and activity history still include browser-local planning state.

Do not upload confidential or live customer financial records until the new login, tenant boundaries, session revocation, document access and backup/restore paths have been independently tested. A persistent disk and local backups do not replace off-site disaster recovery, encryption-at-rest controls or a formal security review.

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
- Cash, open receivables/payables, cash-buffer and collection-speed assumptions and recurring cash-flow assumptions are company-scoped. Detailed forecast transaction presentation and activity history still include browser-local planning state, while posted journals, financial reports and control balances are stored per authenticated company. Reconciliation detects differences but does not provide automatic bank connectivity or automatic bank-statement matching.
- Tax amounts and TDS withheld are user-entered. The ledger provides basic India-style GST component and TDS withholding/deposit classifications, but it does not calculate statutory rates, determine place of supply, validate registration thresholds/exemptions, calculate TDS sections or thresholds, automatically calculate eligible input credits or statutory cross-utilisation, prepare/file GSTR or TDS returns, or replace a tax professional's review. Country-specific VAT regimes, multi-currency ledger posting and full asset-register depreciation schedules are not implemented.
- Customer invoices and supplier bills remain outstanding until separately settled.
- Receipts and supplier/tax payments require matching open items.
- Configurable recurring cash-flow assumptions are forecast scenarios only; adding one does not execute a payment or receipt.
- Document extraction is review-first; users must confirm before financial records are changed.

## Release gate

Before production use, complete independent verification and end-to-end testing of employee authentication, tenant isolation, role enforcement, document access, ledger posting, backup restoration, persistent storage, and browser workflows for upload, review, posting, settlement and dashboard reconciliation. API and AI billing configuration is a separate operational step.
