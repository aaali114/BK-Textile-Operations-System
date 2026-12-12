# B.K. Textile Operations

A new B.K. Textile-owned web system for coordinating garment orders, department work, material receipts, inspections, and production handoffs.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run migrate` — apply SQL migrations from `lib/db/migrations` (runs automatically in `scripts/post-merge.sh`)
- `pnpm --filter @workspace/db run generate -- --name <change>` — generate a new migration after a schema change (backend only)
- Database changes belong to the backend developer and arrive as reviewed migrations. Replit Agent must not run `push`, `push-force` or `generate`.
- Required env: `DATABASE_URL` — Postgres connection string
- Email intake env: `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASSWORD` (secrets) and `INTAKE_PO_ALLOWLIST` (required: comma-separated PO numbers the intake may store, e.g. `36572`, or `*` for every PO). `INTAKE_START_DATE` (`YYYY-MM-DD`, midnight Pakistan time): mail that reached the mailbox earlier is skipped without being downloaded; **required when the allowlist is `*`**. Optional: `INTAKE_FOLDER` (default `INBOX`), `INTAKE_POLL_MINUTES` (automatic runs; unset = only manual runs).
- `ADMIN_USER_IDS` — **one-time setup only**: while no administrator exists in the database, the first listed user to sign in becomes the administrator. After that the database decides and this setting is ignored.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/bk-textile` — staff-facing web application and interface
- `artifacts/api-server` — authenticated API and operational routes
- `lib/api-spec/openapi.yaml` — API contract source of truth
- `lib/db/src/schema` — PostgreSQL schema
- `lib/api-client-react` and `lib/api-zod` — generated client hooks and request/response validation

## Ownership: who edits what

The owner approved this split: Replit Agent owns the staff-facing UI; Claude (Claude Code, via GitHub pull requests) owns the backend, database, email intake, and document generation. Separate ownership stops the two from overwriting each other's work.

- **UI-owned (Replit Agent):** `artifacts/bk-textile/**` and `artifacts/mockup-sandbox/**`, including UI-only dependencies in the web app's package file.
- **Backend-owned (Claude):** `artifacts/api-server/**`, `lib/db/**` (schema and migrations), `lib/api-spec/openapi.yaml`, the generated `lib/api-zod/**` and `lib/api-client-react/**`, `artifacts/email-intake/**`, `scripts/post-merge.sh`, and document generation. Do not edit these to unblock a UI feature.
- Request missing fields or operations in `docs/ui-api-requests.md` with the screen, the data needed, and an example. Use the generated API client hooks, never handwritten backend requests, and never hand-edit generated files.
- Backend changes arrive as pull requests that the owner merges on GitHub. They already include regenerated client code; running `pnpm --filter @workspace/api-spec run codegen` after a pull should change nothing.
- Until an endpoint exists, keep clearly labelled fictional mocks inside `artifacts/bk-textile/**` only and list them in `docs/ui-api-requests.md`. Mocks never use real data, including PO 36572 (see Data rules).
- **Git workflow for Replit:** run `git pull origin main` before starting work, and commit and `git push origin main` as soon as a task is done, so work never sits only in Replit. Never force push. If a pull conflicts in backend-owned files, keep the backend version and tell the owner; do not discard unrelated local work.
- Change shared root package/config files and `replit.md` only when necessary, and name such changes in the commit message.
- UI plan: `docs/frontend-plan.md`. A plan existing does not mean email extraction, review endpoints, or document generation is delivered.

## Architecture decisions

- Build this as an independent implementation; do not port or replace the existing installation until its source/backend are available and reviewed.
- Use the existing API contract and PostgreSQL database for the new app; authenticate staff through Replit-managed Clerk.

## Users and access

- Sign-in and passwords stay with Clerk. `bk_users` records everyone who signs in (name, email, department, status, role, last sign-in); passwords are never stored by the app.
- New users are **pending** with no access until the administrator or deputy approves them (`PUT /api/admin/users/:id/access`).
- **Roles:** up to **2 administrators and 2 deputies** (enforced in `lib/userAdmin.ts` under a lock). All of them approve users, grant access and have full access themselves. Only administrators change roles. Nobody can change another administrator; an administrator can only step down themselves, and only while another administrator remains. Nobody can change their own access; deputies cannot change administrators or other deputies.
- **Areas** (`dashboard`, `merchandising`, `department_work`, `materials`, `quality`): `none` / `read` / `write` per user. No grant = the area is hidden and its API refuses.
- **Special permissions:** `invoice_override` (invoice counter and per-order override), `commercial_edit` (create orders; edit buyer, PO, value, terms, quantity, dates), `intake_run` (read the mailbox, re-apply emails), `prepare_documents`, `approve_documents`. Deleting and the Bin follow merchandising Write; emptying the Bin is administrators only (see "Deleting: the Bin").
- Department templates (`GET /api/admin/access-templates`) are suggestions only; the administrator applies and adjusts them per person.
- **Enforced on the server:** every API route has a rule in `artifacts/api-server/src/lib/access.ts` (`RULES`); anything without a rule is refused. When adding a route, add its rule. Activity feeds are filtered by what the user may see.
- Every access change is logged in `bk_activity` (entity `user`).

## Documents (cutting programs, packing lists)

- Code: `artifacts/api-server/src/documents/` (compute, render, service). One document per order and type, numbered with the order's BK invoice (no sub-invoices); one section per priced line (finish).
- **Cutting program:** per colour × size, buyer quantity + allowance (default **5%**, always, regardless of PO tolerance), rounded to whole pieces, halves up, in exact integer arithmetic.
- **Packing list:** the cutting totals packed in full cartons of the order's **pieces per carton** (read from the PO's packing method, editable on the order or per draft) plus one part carton per size; carton numbers run on; totals in pieces, dozens and cartons. Verified row-for-row against the owner's PO 36572 workbook.
- **Lifecycle:** draft → in review → approved; "changes requested" sends it back. Drafts download with a DRAFT watermark and are never stored. **Approval** renders the final Excel + PDF, stores them with SHA-256 fingerprints and freezes the data; a database trigger (migration 0010) forbids changing or deleting approved/superseded documents. Corrections are new revisions; approving one supersedes the previous. An approved document whose order data has changed is flagged **out of date**.
- **Who:** `prepare_documents` drafts/edits/submits; `approve_documents` approves or sends back, only as an administrator, deputy or the order's **responsible merchandiser**, and **never** someone who prepared, edited or submitted that document (four-eyes). Viewing follows merchandising access.
- **Layout = the factory's existing formats** (`documents/render.ts`, template version 2): Times New Roman, centred, the same rows, column widths, row heights and borders as the floor sheets (cutting program: thin row lines, medium verticals; packing list: no row lines, vertical dividers only), the floor's size names (2X; SMALL/MEDIUM/LARGE on packing lists). Draft/approval details sit in the print header/footer so the sheet itself is unchanged. Change the layout only together with the owner; approved documents keep the layout they were approved with.
- Letterhead: `/api/admin/company-profile` (administrators/deputies). Email notifications from orders@ need its SMTP settings (next step).

## Deleting: the Bin

- "Delete" never removes anything straight away: orders, images/files, emails and documents move to the **Bin** (`archived_at` / `archived_by` / `archive_reason` columns; for emails the link's `match_status = ignored`). They vanish from lists and dashboards and can be **restored**. Code: `artifacts/api-server/src/lib/archive.ts`, routes in `routes/archive.ts`.
- **Who:** anyone with merchandising **Write** deletes and restores. **Approved/superseded documents:** only an **administrator** (role `admin`, not deputies) can delete or restore them. **Emptying the Bin (purge)** is administrators only, and removes the item and its stored files for good.
- **Orders in the Bin** keep their BK invoice number and cannot be changed (no edits, uploads or documents) until restored. A **purged** order takes its lines, files, documents and the emails that belong only to it; its invoice number is **retired, never reused** (the counter never goes back). The activity log keeps the record.
- **Emails:** removing one from an order **rebuilds** the order: data that came only from that email (sizes, colours, lines, trims, fabric) is cleared and the remaining emails are re-applied oldest first. Hand-entered values are kept. Restoring or uploading an email rebuilds the same way. Staff can **add an email by uploading the .eml file** (`POST /api/orders/:id/emails`, up to 25 MB; Outlook `.msg` is not supported yet: forward it to orders@ instead).
- Approved documents stay frozen in the database: the trigger (migrations 0010, 0011) allows only moving them to/from the Bin and approved → superseded; deleting one is refused unless it is already in the Bin.

## Dashboards

- **Data sources** (`artifacts/api-server/src/lib/dashboardSources.ts`): each has an area, allowed visualisations and options, and returns a table (`columns`, `rows`, `labelKey`, `valueKeys`). Users only see and query sources in areas they can read. To add a source, add it there (no other change needed).
- **Saved dashboards** (`bk_dashboards`): up to 10 per user, one default; a 12-column grid of widgets (source, visualisation, options, position). Layouts are validated on save.
- **Templates:** administrators/deputies set one per department, plus `*` for everyone; a user without their own dashboard sees their department's template, else `*`, else the built-in standard layout. Widgets the viewer cannot access are removed from templates; on a user's own dashboard they stay, marked `accessible: false`.

## Data rules

- **Trial:** real data was allowed for one order only, PO 36572 (BK invoice 4040/BK-SAS/2026). **At go-live** (`INTAKE_PO_ALLOWLIST=*` with `INTAKE_START_DATE`), real data is allowed for every PO that reaches `orders@` from the start date.
- **Trial rule (until go-live): real data is allowed for one order only: PO 36572 (BK invoice 4040/BK-SAS/2026).** Its real colourways, size×colour quantities, fabrics, trims, source emails, and attachments may be stored in the database and object storage.
- All other records stay synthetic until the user approves the next order or a wider rollout.
- The buyer list (names and abbreviations) and the invoice counter's starting number are reference data and live in migration `0004`.
- Real order data lives only in the database and object storage. Never commit it to git: no real emails, attachments, PO sheets, seed files, fixtures, or screenshots of them. Test fixtures must be synthetic.
- Do not copy real PO 36572 data into Replit chat prompts, mockups, or `mockup-sandbox`.

## Email intake

- Source mailbox: `orders@bktextile.com`, read over **IMAP** (this replaces the earlier POP plan). Folder: `INBOX` only.
- Server: `mail.bktextile.com`, port `993`, SSL/TLS, normal password.
- Secrets (Replit Secrets only, never in code, chat or logs): `IMAP_HOST=mail.bktextile.com`, `IMAP_PORT=993`, `IMAP_USER=orders@bktextile.com`, `IMAP_PASSWORD`.
- How mail gets there: cPanel filters on BK's two primary mailboxes forward the selected buyer/agent senders' mail to `orders@bktextile.com` automatically. Sender selection happens in cPanel, so the intake does not filter by sender. The same email can arrive twice (once via each primary mailbox); it is stored once, keyed on `Message-ID`.
- The intake is read-only on the mailbox: fetch with `BODY.PEEK` so messages are not marked as read, and never move, flag, or delete messages.
- During the PO 36572 phase, only messages that match PO 36572 are stored. Other messages are skipped and not persisted.
- **The buyer's PO number is the key** for matching, sorting and communication. POs have no fixed format (digits, letters and digits, dashes, any length) and are compared ignoring case, spaces and punctuation. A PO number in the subject decides the order. BK's own invoice reference (e.g. `4040/BK-SAS/2026`) in a reply also matches, and so does a reply in an already-matched thread. A different PO mentioned only in the body (customers often reference older POs for repeat specs) is flagged for review, never auto-linked. Full rules: `docs/po-36572-intake-db-plan.md` → Email matching.
- Many order details sit in attachments (PO sheets, tech packs, trim lists), so attachments are stored and their text extracted for parsing.
- **Several POs in one email:** every Excel attachment and every tab in it is read; each tab with a PO number and a colour/size grid is one PO. Each new allow-listed PO becomes its **own order with its own BK invoice number** (one PO = one invoice, no sub-invoices), even when the subject names only one of them. Existing orders whose PO sheet is attached are linked too (match method `po_sheet`), and each order is updated only from **its own** PO sheet; a trims sheet in the same email applies to all of them. The subject only has to name one PO (or a known BK invoice) for the email to be read.
- **One PO over several files** (e.g. one Excel per style, all with the same PO number) is merged into **one** order: lines and colours are combined, quantities and amounts add up, header details come from the first sheet. Colours are tied to their line by style + description (two styles can share a description).
- **PO sheet layouts:** PO label `PO#`, `PO No`, `PO Number` or `P.O. number`; colour grid headed `Color(s)`, `Body Color` or `Colorway`; grid style column `Style`/`Sty#`. **Buyer:** sender domain, else the sheet's "Buyer", else a buying agent named elsewhere on the sheet (e.g. "Issued by Spartan Sourcing Agency"); in that last case the sheet's "Buyer" (the brand) is stored as the **end customer**. A sheet with no currency leaves the order value empty for staff to enter.
- **Running it:** an admin calls `POST /api/admin/intake/run` with `{"dryRun": true}` to preview, then `{"dryRun": false}` to store and apply. Only envelopes are read for screening; a full message is downloaded only when its subject names an allow-listed PO, a known BK invoice, or it replies to a stored/candidate email. A new allow-listed PO that arrives with its PO sheet creates the order (and its BK invoice) automatically. Code: `artifacts/api-server/src/intake/`.
- **Manual forwards** (old emails sent to `orders@` by hand) are understood from Thunderbird, Gmail, Outlook, Apple Mail and cPanel webmail: the buyer's original subject and date are read from inside the forward, and times without a zone are taken as Pakistan time. Forward with the attachments.
- **Re-apply:** `POST /api/admin/orders/:id/reapply-emails` (admin) re-reads an order's stored emails, corrects their original dates, and applies their sheets again oldest-first. Use it after a date problem or a reader fix. It overwrites staff edits to the same fields (logged) and never changes the BK invoice number.
- Extracted data goes **straight into the order** during the trial (no approval step). Every change is logged in `bk_activity` with old value, new value and source email. **The later email wins**: the PO sheet sets the starting values, and later emails (trims, accessories, hang tags) override them; PO placeholders like "TBA" never overwrite real details.

## Orders and BK invoices

- One order = one buyer PO = one BK invoice. PO numbers are unique per buyer. A revised PO with the same number updates the existing order; a new PO number is always a new order, whatever its style or delivery date. No sub-invoices.
- The BK invoice is assigned automatically when an order is first created: `{number}/BK-{buyer abbreviation}/{year PO received}`, e.g. `4040/BK-SAS/2026`. One sequence across all buyers and years (4051 on 31 Dec → 4052 on 1 Jan). Orders are created through `createOrderWithInvoice()` (api-server `lib/orderCreation.ts`), which resolves the buyer (ID, name or abbreviation), requires a PO, and calls `assignInvoiceNumber()` inside the same transaction, so numbers have no gaps or duplicates.
- **Restricted invoice overrides (admins only):** `PUT /api/admin/invoice-counter` sets the last-used number (never below a number already on an order); `PUT /api/admin/orders/:id/invoice` overwrites one order's number and rebuilds its reference. Both need a reason and are logged in the activity log.
- Orders created before invoice numbering are synthetic and were relabelled `TEST-…` by migration `0005`.
- Buyers and abbreviations: Spartan Apparel Sourcing (SAS), Rainbow Sourcing (RS), Metropolitan Manufacturing INC (MMI), God's Love Overcomes (LIF). Email domains to be added.
- A PO can have several priced lines (style + process), e.g. one style in two finishes at different prices; colours sit under their line.
- Fetches are idempotent: each message is keyed by mailbox + UIDVALIDITY + UID, plus `Message-ID`.

## Product

The business coordinates merchandising, sampling, outsourced yarn/knitting/dyeing, warehouses, cutting, embellishment, stitching, washing, finishing, packing, export, and accounts. The initial slice focuses on orders, department tasks, received material lots, and quality inspections. Expand additional departments in phases after the team reviews the workflows.

## User preferences

- Backend changes arrive as GitHub pull requests for the user to review; Replit stays frontend-only.

## Untrusted email, logs and conflicts

- **Sender check** (`artifacts/api-server/src/intake/sender.ts`): an email changes data automatically only if its From domain is trusted (a buyer's email domains, `INTAKE_TRUSTED_DOMAINS`, or the orders mailbox's own domain) and BK's mail server did not report it as forged. Otherwise: an email about an **existing order** is linked as **needs review** (nothing changes until a merchandiser confirms it on the order); an email that would **create a new order** is **held** in `bk_intake_held` (no order, no invoice number) until someone releases or rejects it (`/api/intake/held`, release needs merchandising Write + `commercial_edit`). Manual .eml uploads and released emails count as checked by a person.
- **Buyers' email domains:** `PUT /api/admin/buyers/:id/domains` (administrators/deputies), logged.
- **Append-only logs:** `bk_activity` and `bk_download_log` reject updates and deletes at the database level (migration 0012); the only allowed change is the database blanking `order_id`/`source_email_id` when that order or email is purged.
- **Download log:** every download/preview of an email attachment, order file or document is recorded (`GET /api/admin/download-log`, administrators/deputies).
- **Risky attachments:** each attachment carries `risk` (`none` / `macro` / `executable`); programs and scripts can't be downloaded (403 `blocked_file_type`); macro-enabled Office files are flagged.
- **Edit conflicts:** `PATCH /api/orders/:id` with `expectedUpdatedAt` (the updatedAt the screen loaded) is refused with 409 `edit_conflict` and the current order if someone saved in between.
- **Checks on every PR** (`.github/workflows/ci.yml`): `replit/*` branches may not touch backend or shared files; generated code must match `openapi.yaml`; typecheck; backend tests (`pnpm --filter @workspace/api-server test`, including "every route has an access rule"); frontend tests; server build; no high-severity vulnerable libraries. A new API route needs a rule in `lib/access.ts` or the test fails.

## Security settings (API server)

Code: `artifacts/api-server/src/lib/security.ts` (headers, origins, rate limits, error replies) and `lib/access.ts` (email gate, two-step rule). Settings are Replit Secrets / environment variables:

| Setting | Value | Effect |
| --- | --- | --- |
| `STAFF_EMAIL_DOMAINS` | `bktextile.com` | Accounts not yet approved must use this domain; others show as disabled and cannot be approved. Approved accounts are untouched. Unset = no gate. |
| `STAFF_EMAIL_EXCEPTIONS` | comma-separated addresses | Individual non-company addresses that may still be approved. |
| `REQUIRE_ADMIN_MFA` | `true` | Administrators and deputies get no access (code `mfa_required`) until their session used two-step verification (Clerk `fva` claim). Turn on only after two-step is enabled in the Auth pane and each admin/deputy has set it up. |
| `INTAKE_TRUSTED_DOMAINS` | e.g. `agent.com` | Extra sender domains whose email may change orders automatically (besides each buyer's email domains, set on the buyer, and the orders mailbox's own domain, which is always trusted for staff forwards). |
| `INTAKE_AUTH_SERVER` | the name BK's mail server writes in `Authentication-Results`, e.g. `mail.bktextile.com` | Only that server's SPF/DKIM/DMARC verdict is believed; a forged "fail" makes the sender untrusted. Unset = authenticity unknown, domain only. |
| `INTAKE_REQUIRE_SENDER_AUTH` | `true` | Also require an SPF/DKIM/DMARC pass from that server. |
| `ALLOWED_ORIGINS` | e.g. `https://app.bktextile.com` | Extra web addresses allowed to call the API cross-origin. Not needed when the screens and API share one address (they do); Replit's own domains are added automatically. |

- **Cross-site protection:** any request that changes data (POST/PUT/PATCH/DELETE) must come from the app's own address or a listed origin (checked from `Origin`/`Referer`), else 403 `cross_site_blocked`. CORS gives cross-origin access only to listed origins.
- **Headers** on every API response: nosniff, no framing, HSTS, no referrer, deny-all CSP. The web app itself is served by Replit as static files; its page headers are set by Replit.
- **Rate limits** (per signed-in user, else per address; in memory, reset on restart): 1000 requests / 5 min overall; uploads 60 / 15 min; mailbox runs and re-apply 20 / 15 min; approvals, purges, user and invoice changes 60 / 15 min. Over the limit: 429 `rate_limited`.
- **Errors:** unexpected errors reply with a plain message; details only in the server log. Unreadable requests get 400, oversized 413.
- **Dependencies:** `pnpm audit --prod` before each release; `.github/dependabot.yml` proposes security updates weekly (review like any PR). Transitive fixes are pinned under `overrides` in `pnpm-workspace.yaml`. Zod is on v4 (Orval `zod.version: 4` in `lib/api-spec/orval.config.ts`; change both together). Known and accepted: `glob` (moderate) inside exceljs → archiver; only matters with `ignore` patterns, which we never pass.

## Gotchas

- `pdfkit` and `exceljs` are bundled as externals (they read their own font/template files at runtime) and are direct dependencies of `@workspace/api-server`.
- `artifacts/api-server/build.mjs` has an `external` list of packages left out of the server bundle. A package listed there must be a direct dependency of `@workspace/api-server`, or the server crashes on start (502 everywhere). After adding a library, build and start `dist/index.mjs` once to check.
- Never run `push` / `push-force` against the database: it holds real PO 36572 data. Schema changes go through `lib/db/migrations`, reviewed in a PR and applied by `migrate` after merge.
- The global JSON body limit is the Express default (100 KB). Only `POST /api/orders/:id/emails` (email upload) skips it and parses its own body up to 36 MB (`app.ts`, `routes/archive.ts`).
- `lib/db/migrations/0000_baseline.sql` is hand-edited to be idempotent (it matches the tables that `push` created before migrations existed). Do not regenerate or edit it.
- DB design for PO 36572 intake: `docs/po-36572-intake-db-plan.md`.

## Frontend requests

UI requests for backend fields and endpoints live in `docs/ui-api-requests.md`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
