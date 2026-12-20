# BUSINEST India banking and tax integrations

## What is implemented

### Bank feeds (Setu Account Aggregator)
- Consent-first FIU flow: create a customer consent, redirect the customer to the provider-hosted approval screen, refresh consent status, create a data session only after approval, and fetch completed/partial JSON FI data.
- Imported account transactions are tenant-scoped, deduplicated by provider transaction ID, retain only a masked account number, and are stored as unmatched bank-feed rows.
- Importing bank data never posts a journal entry or changes cash. Existing bank-reconciliation controls remain the approval path.

Required Render environment:
- `SETU_AA_ENV=sandbox` (use `production` only after FIU go-live approval)
- `SETU_AA_BASE_URL` (optional; defaults to Setu sandbox or production FIU host)
- `SETU_AA_ACCESS_TOKEN`
- `SETU_AA_PRODUCT_INSTANCE_ID`

Setu onboarding is not optional. BUSINEST must create an FIU product on Setu Bridge, configure the customer consent experience and notification URL, complete the FIU onboarding / KYC process with Setu and its licensed AA partner, and obtain the correct sandbox or production credentials. Setu's official guide describes consent creation, approval, data sessions and FIU production onboarding. See https://docs.setu.co/data/account-aggregator/quickstart and https://docs.setu.co/data/account-aggregator/api-integration.

The current server expects a valid Setu bearer access token in `SETU_AA_ACCESS_TOKEN`. Token provisioning/rotation must follow the credentials and token lifecycle supplied by Setu for BUSINEST's specific FIU product. Do not paste secrets into the browser or repository.

### GST and TDS preparation
- GST calculator supports intra-state CGST/SGST, inter-state IGST, cess, and validation of place-of-supply classification.
- TDS calculator supports configured section, rate, threshold and prior-FY accumulation; the application deliberately does not hard-code rates or thresholds that can change by law.
- Tenant-scoped tax profile, source-document register, reviewer workflow, GSTR-1 and GSTR-3B draft builders, and quarterly TDS draft summary are available.
- Credit notes and purchase debit notes are netted from the corresponding GST draft totals.
- Draft preparation does not file a return or post accounting entries.

## External filing dependencies

### GST
GSTN taxpayer APIs are normally accessed through a GSTN-authorised GSP. BUSINEST must complete an ASP/GSP agreement and security onboarding, receive partner API credentials, configure the provider's supported UAT environment, and obtain taxpayer-level GSTN authorisation (including OTP/EVC steps where required). The GSP's GSTN-specific payload schema and authentication sequence must be implemented and tested before enabling the submit action.

Quicko publishes a public GSP API collection and ASP onboarding instructions:
- https://www.postman.com/com-quicko/quicko-gsp/collection/mri3z9u/quicko-gsp
- https://help.quicko.com/portal/en/kb/articles/onboarding-as-an-asp-with-quicko-gsp
This is a possible provider, not a selected or contracted BUSINEST partner.

### TDS
TDS return filing is a separate statutory integration from GST GSP filing. Direct API submission requires the appropriate Income Tax e-Return Intermediary (ERI) or a contracted filing partner and taxpayer authorisation. The Income Tax Department publishes ERI API specifications and requires ERI onboarding; this repository currently prepares a quarterly TDS data draft but does not submit Form 24Q/26Q/27Q or generate a validated FVU file.
- https://www.incometax.gov.in/iec/foportal/api-specifications
- https://tinpan.proteantech.in/services/e-return/ereturn-regproc.html

## Routes

Banking:
- `GET /api/banking/status`
- `POST /api/banking/consents`
- `GET /api/banking/consents/:id`
- `POST /api/banking/consents/:id/sessions`
- `GET /api/banking/sessions/:id/fetch`
- `GET /api/banking/transactions`

India tax:
- `GET /api/tax/india/profile`
- `PUT /api/tax/india/profile`
- `POST /api/tax/india/gst/calculate`
- `POST /api/tax/india/tds/calculate`
- `GET /api/tax/india/documents`
- `POST /api/tax/india/documents`
- `POST /api/tax/india/documents/:id/review`
- `POST /api/tax/india/returns/prepare`
- `GET /api/tax/india/returns`
- `POST /api/tax/india/returns/:id/submit` (intentionally disabled until an authorised filing provider is onboarded)

## Go-live checklist
1. Setu FIU sandbox credentials configured and a sandbox customer consent approved.
2. Bank transactions fetched, deduplicated and verified against the sandbox data; no automatic journal posting.
3. Setu FIU production onboarding approved and production credentials installed in Render.
4. Select and contract a GST GSP; complete ASP onboarding, GSTN UAT and taxpayer authorisation.
5. Select an ERI / TDS filing partner or implement the applicable official filing route; complete sandbox validation and production approval.
6. Run accountant-reviewed sample returns and reconciliation tests before enabling any electronic filing action.
