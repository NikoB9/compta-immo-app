# Product specification: Compta Immo

## Product goal

A modular, self-hosted PWA for French real-estate owners to track properties, apartments, rental income, expenses and supporting documents, prepare annual tax summaries, and manage construction advances and reimbursements.

## Initial real-estate model

- A property address/building may contain zero or more apartments (units).
- Transactions may apply to the whole building, one unit, or a documented allocation across units.
- The initial deployment profile supports unfurnished residential rental at the real-income regime, while storing year-effective tax profiles separately per unit so later changes do not rewrite historical years.
- Tax status is explicit: draft, needs review, confirmed for a specified annual form, excluded from that export. OCR never confirms tax eligibility.

## Documents and transactions

- Store private originals outside GitHub, with a content hash, upload provenance, access checks and temporary preview access.
- Importing an invoice creates draft metadata; amount/date/vendor extraction is a proposal, always editable and confirmed by a person.
- Preserve exact amounts in integer cents and currencies explicitly.
- Annual CSV import is staged and previewed before an atomic commit. The ledger has two exports, and neither contains document bytes:
  - The readable register is in French (dates, euros, property address, category name, payer, status, document link). It follows the property filter and leaves out excluded entries. It cannot be imported.
  - The re-importable backup keeps the versioned technical format, with every entry of the year. Excluded entries are in it and come back as "to review".
  - Text that a spreadsheet would run as a formula gets a leading apostrophe. Import removes it, so the original label comes back.
- Recording the same invoice twice (same file, or same supplier, number and total) asks for a confirmation and links to the first one. So does recording a payment when a hand-entered or imported expense of the same amount exists for the same property within five days. Deleted invoices do not count. A retry of the same request is never reported as a duplicate.
- Let the owner define workspace-specific income and expense categories, assign them to ledger entries, and record review/exclusion actions in the audit log. These categories do not determine tax deductibility or map to a tax form.

## Invoice OCR, line items, and search

- Extract invoice supplier, invoice date, invoice number, total, tax totals, and every detected product/service line into editable draft fields.
- Keep each line's original description, quantity, unit, unit price, tax rate, and line total where present. Preserve page/source references and OCR confidence so a person can compare each value with the original page and correct it.
- Show all extracted lines in a review table before confirmation. Never silently infer missing quantities, tax rates, or line totals; flag conflicts and arithmetic mismatches.
- Search and filter across invoices and line items by supplier, invoice reference/date, invoice or line amount range, product/service text, property address, apartment, and chantier, subject to workspace/project access rules.
- OCR and search metadata remain private application data. OCR proposals never confirm an invoice, accounting category, or tax eligibility.

## Construction projects

- A project belongs to a building address and may be allocated to units. Invitations are scoped to one or more named projects.
- Track cash advances before invoices, invoices, actual supplier payments, partial payments, refunds/reimbursements, and evidence as distinct records.
- Derive amounts owed in both directions and the remaining unsubstantiated advance from the ledger; do not let users hand-edit computed balances.
- Track an internal-only amount separately from tax/export amounts. Internal-only entries remain in project budgets and are excluded from designated administrative/tax exports. This flag is not a legal tax classification.
- Project exports are ZIPs containing an index, mandate, invoice/advance/reimbursement table and available evidence.

Current implementation: owners can add, replace or detach a movement's payment evidence after entry. Each change is recorded in the audit log; previously attached documents remain preserved in project storage. Guests have read-only access.

Current implementation: the authenticated project ZIP includes a JSON index, French semicolon-separated invoice/movement register, a versioned PDF for each mandate, signature metadata, and integrity-checked evidence. It is limited to 100 evidence files and mandates combined and 100 MiB per archive.

Pot implementation: the debours pot compares what the mandatary paid with the ceiling of the validated mandates. A mandate is validated when both parties signed it, or when the owner confirmed the amount of an imported PDF. Invoices paid by the owner or by a third party count in the project spending, never in the pot. The payer of a supplier payment is always chosen by a person and can be corrected afterwards, with an audit event. A reimbursement settles the debt to the mandatary and does not raise the remaining ceiling.

Pinned project: each account can pin one active project, which then opens first on the projects page.

## Mandates and signatures

- Generate a fresh PDF from a clean, versioned template. Never copy signatures from an already signed example.
- Support an optional user-selected signature appearance (drawn, typed or uploaded) per signer. That image is visual only, not proof by itself.
- Signature evidence must bind signer's verified identity and consent, document digest, version, timestamp, and event log; use a specialist signature provider after legal review of the required level.

Implementation status: mandate drafts, party-specific signing tied to verified Cloudflare Access email, first-signature content lock, canonical-data digest, audit logging, and on-demand PDF generation are available. New mandate drafts use template `mandat-debours-v1.1` and schema version 2, which includes a professional status, company name, and 14-digit SIRET for each professional party; existing version 1 mandates continue to render with template `mandat-debours-v1.0`. The new template is an A4 document with structured party, chantier, terms, signature, and integrity sections; the browser opens this same server-rendered PDF for printing. The owner can save reusable identity, correspondence address, and professional details in a private account profile. New drafts prefill the owner's party fields and the selected building address; copied fields remain editable snapshots. Each party can upload a separate JPEG, PNG, or WebP visual signature when signing; the image is retained separately and is not proof by itself or embedded in the PDF. PDFs are also included in project ZIP exports. The digest in each PDF identifies canonical mandate data, not the rendered PDF bytes. The generated template does not reproduce the supplied example exactly, and the app does not provide a specialist or qualified signature service. Check the template and required assurance level before production use.

Accounting implementation: owners can define workspace-specific income/expense categories, assign them to annual ledger entries, and review, confirm, or exclude those entries with an audit event. Confirmation requires an active category of the matching entry type. Annual rental type and tax-regime profiles can be saved per building or unit and effective year, with explicit audited confirmation. The app does not infer deductibility, and category-to-tax-form mappings remain out of scope until validated.

Invoice accounting: an invoice can be created from the annual accounting screen and optionally linked to a project. Local PDF.js/Tesseract extraction can prefill editable invoice fields and stage recognized text and lines for review, including for invoices with no project. It remains an unpaid invoice until a payment is recorded. Each full or partial payment creates one expense entry on its actual payment date, linked to the invoice PDF and marked for human review. A project-linked invoice also receives a project movement referencing the same payment, avoiding a second count. Invoice creation and payment retries from accounting and project screens use persistent per-attempt keys and request hashes so they return existing records without duplicating documents, ledger entries, or movements. Refunds and credit notes still need a dedicated model and reconciled workflow.

Accounting page: three tabs (entries, invoices, settings). The tab, the year and the property are in the page address, so a reload or a link restores them. Each row has one main action and folds the rest. Rows become cards under 900 px.

Annual totals: income, expenses, balance and the number of entries to review, with the administrative share shown apart, then a breakdown by category and by property. Excluded entries do not count and the page says how many there are. These totals add up ledger entries and never say what is deductible.

Global search: owners search their whole workspace by default and can narrow to one project. Every word must be found, in any field, from the start of a word and without accents. An amount can be searched alone. Owners can search invoice fields, OCR text, recognized line descriptions, filenames, property/project context, and ledger descriptions in a selected workspace. Guests can search only invoices and OCR belonging to an assigned project. Search responses are no-store and document access continues through the authenticated document endpoint. Live owner/guest isolation still needs verification on the migrated database.

## Authentication and authorization

- Site entry is restricted by Cloudflare Access using Google identity and/or email OTP. Verify the Access JWT server-side.
- Application roles are stored and enforced server-side: owner full access, invited project member only assigned project resources.
- The initial owner's email is injected as a secret/configuration value at deployment, never committed to this public repository.

## Storage and integrations

- The public GitHub repository contains source and generic docs only. It never contains real names, emails, addresses, invoices, mandates, signatures, balances, database files, backups, secrets or production logs.
- PostgreSQL and private object storage run on the operator's server infrastructure outside GitHub.
- External storage connectors are provider adapters: OneDrive first (personal, work or school account), Google Drive and configurable SFTP later. Copies are manual by default or daily; conflicts are resolved explicitly; deletes never propagate.

Current implementation: the owner connects OneDrive from Administration with a code typed on Microsoft's site, using the application ID of their own Microsoft registration. The app can reach only its own folder there. It copies, one way, every invoice, payment or movement proof, ledger attachment, signed or imported mandate, and two CSV files per year, a readable ledger and a backup that can be imported back, under `year/property or project`. A document already copied is not sent again and keeps its first name. A file that the owner edits, renames or removes in OneDrive is left alone; an explicit action sends the missing ones again. The yearly ledger file is replaced when the entries change. A copy runs in the server, survives the closing of the page, and resumes after a restart.

## Initial technical choices

- Web/PWA: Next.js App Router and TypeScript, self-hosted as a Node server/container.
- Runtime: Node.js 24 LTS target; local environment may use another currently supported LTS that meets framework requirements.
- Database: PostgreSQL 18 for production, with migrations and integration tests against a real PostgreSQL service.
- Runtime hosting: Docker Compose on a VM/container on Proxmox, reverse proxy and Cloudflare Tunnel/Access; no public database port.
- Authentication proxy: Cloudflare Access; application still enforces its own per-project permissions.
- Offline behavior: cache the static app shell only; never cache private invoice pages, documents or exports.

## Public references

- Next.js installation / supported Node versions: https://nextjs.org/docs/app/getting-started/installation
- Next.js PWA guide: https://nextjs.org/docs/app/guides/progressive-web-apps
- Next.js self-hosting: https://nextjs.org/docs/app/guides/self-hosting
- Node.js release schedule: https://nodejs.org/en/about/previous-releases
- PostgreSQL supported versions: https://www.postgresql.org/support/versioning/
- Cloudflare Access OTP: https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/
