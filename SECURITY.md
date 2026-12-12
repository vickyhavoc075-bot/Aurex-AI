# AUREX prototype security notes

## Private preview access

The preview server uses HTTP Basic Authentication as a temporary prototype gate. Before deploying this branch, configure these Render environment variables:

- `AUREX_ACCESS_USERNAME`: a private username.
- `AUREX_ACCESS_PASSWORD`: a unique random password with at least 24 characters.

In production, if either value is missing, or the password is shorter than 24 characters, the server refuses to start. Development and automated tests may run without the shared gate; partial credentials are always rejected. Do not put real credentials in Git, source code, screenshots, chat messages, or the `.env.example` file. Use the hosting provider's private environment-variable settings.

Render should serve the site over HTTPS. Production-mode requests arriving without HTTPS are redirected before authentication. Browsers will show a native username/password prompt. To sign out, close the browser session and clear saved credentials for the site; HTTP Basic Authentication does not provide a polished application logout flow.

## Controls added

- Authentication gate applies before static website files and all API routes, including health and AI history.
- Failed authentication attempts are rate-limited.
- Constant-time comparison is used for supplied credentials.
- Requests are marked no-store and noindex.
- Helmet security headers and a restrictive baseline Content Security Policy are enabled. Inline scripts remain allowed because the current prototype uses inline JavaScript; this is a known limitation.
- Cross-origin state-changing requests with a mismatched Origin header are rejected.
- JSON request body size is limited.
- OCR uploads are restricted by declared MIME type, 15 MB size and server-checked file signatures.
- Static dotfiles are denied.

## Important limitations — not ready for confidential company data

This is a temporary access gate, not production identity management. It does not provide individual user accounts, MFA, role-based permissions, account recovery, session revocation, or per-company tenant isolation.

Company profiles and dashboard financial records remain in browser localStorage/IndexedDB. Client documents uploaded through `/api/company-documents` are stored in the server-side SQLite `company_documents` table only when the shared preview access gate and `DB_PATH` are configured; those records still use the shared `demo-company` identity and are not protected by individual user or tenant authorization. A separate `/api/documents/extract` request is sent for extraction and is not persisted by that endpoint. AUREX does not currently provide application-level encryption for either local browser data or stored document blobs. Anyone with access to an already-unlocked browser profile or the shared preview credentials may be able to view relevant data. Do not use real confidential financial, tax, employee, customer or supplier records yet.

The OCR endpoint forwards uploaded content to the configured OpenAI API for extraction. Review the provider's data handling terms and use only test documents until the complete data-protection design is approved.

Before production: implement proper account authentication (prefer a managed identity provider), MFA, server-side authorization on every resource, tenant-scoped database records, encrypted server-side file storage, audit logs, backups, dependency scanning, automated security tests, and an independent penetration test. Rotate any credentials or API keys that may have been exposed.
