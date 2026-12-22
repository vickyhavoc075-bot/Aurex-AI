# BUSINEST Migration Centre

## Available in the first release
The Migration Centre is available to company administrators and platform developers from the workspace after sign-in. It accepts CSV exports from spreadsheets and legacy systems. Choose a source label, choose a destination record type, map source columns to BUSINEST fields, and stage the file for review.

Supported destination types:
- Sales leads
- Sales accounts / customers
- HR employee records

## Review and import safety
- CSV files are limited to 2 MB, 5,000 data rows and 60 columns.
- Rows are parsed deterministically and checked for required fields, email formats, supported statuses, date formats, field lengths and duplicate rows.
- A staged batch is tenant-scoped and retained with row-level validation results.
- Nothing is written to the operational tables until an administrator explicitly approves the batch.
- Existing records are skipped; they are never silently overwritten.
- Imports are transactional and recorded in the company audit trail.
- An administrator can cancel a batch awaiting review.

## Deliberately excluded from this first release
Finance journals, opening balances, invoices and bills, bank statements, payroll runs, statutory liabilities, employee documents and binary attachments are not imported by this CSV workflow. These require source-to-ledger reconciliation, evidence checks, file transfer validation or statutory review. They must use a separate controlled migration workflow before live customer data is cut over.

## Connector roadmap
Direct API connections for Tally, Zoho Books, QuickBooks, Zoho CRM and Salesforce, native XLSX ingestion, HRMS/payroll-specific adapters, historical attachment transfer, incremental synchronization and cutover reconciliation are planned follow-on capabilities. Selecting one of these source labels in this first release identifies the origin only; it does not connect to that provider's API.
