# Review brief — controlled-drug register

Flask + SQLite app for an Egyptian pharmacy (N branches, Arabic RTL UI). Its sales log is
exported to Excel for the pharmacy inspector, so record integrity matters most. Please focus on the
invariants below. Runtime constraints: free PythonAnywhere (WSGI, no cron/workers, 512 MB disk),
Flask + openpyxl only, no CDN or build step.

## Layout
| File | Role |
|---|---|
| `db.py` | connection (WAL, FK, busy timeout), **schema and triggers**, `immediate()` transaction, settings, audit, Cairo clock (`db.now`) |
| `ledger.py` | **the only code that inserts movements**: validation, balances, sale/receipt/return/disposal/opening (`post`), `transfer`, `reverse`, `stocktake`, queries |
| `storage.py` | SQLite backups (backup API), daily snapshot, prescription images (sniffing, caps, archive/delete), disk usage |
| `barcodes.py` | barcode / B-Connect code normaliser (`parse_scan`, mirrored by `parseScan` in `static/app.js`), storage form (`canonical`), uniqueness (`conflict`/`add_code`), branch-scoped `resolve` |
| `exports.py` | openpyxl exports (inspection + detailed sales log, receipts log, register, stock, stocktake), full dump, drug import + template |
| `i18n.py`, `i18n_en.py` | UI language (Arabic default, English optional): `_()`, `N_()`, `arabic()`/`@arabic_only`, unit names, the app.js string list; `i18n_en.py` is the English catalog (Arabic text is the key) |
| `app.py` | factory, config, secret key, session/user loading, **CSRF**, security headers, `scope_branch()`, CLI `init-db` / `reset-password` |
| `views.py` | routes; every stock/movement read or write is scoped through `scope_branch()` or an explicit branch check |
| `templates/`, `static/` | Jinja templates, hand-written CSS and vanilla JS (client-side only, server re-validates) |
| `tests/` | pytest (186 tests incl. parametrised cases): `test_ledger.py`, `test_web.py`, `test_rx_suppliers.py`, `test_units.py`, `test_barcodes.py`, `test_sales_log.py`, `test_customer.py`, `test_pharm_master.py`, `test_users.py`, `test_cash.py`, `test_i18n.py` |

## Invariants and where each one is enforced
1. **Ledger is append-only.** `movements` triggers `movements_no_update` / `movements_no_delete`
   (`db.py` SCHEMA) RAISE(ABORT). No route issues UPDATE/DELETE on movements. Same for `stocktakes`,
   `stocktake_lines`, `audit_log`. Tests: `test_movements_immutable`, `test_stocktake_adjustments_and_reasons`.
2. **Balance = SUM(qty)**, never stored: `ledger.balance()` / `ledger.balances()`. Test: `test_balance_arithmetic_all_types`.
2b. **Pack sizes / units.** `movements.qty` (and every balance, stocktake qty and import opening) is an integer in
   the drug's SUB unit (strip). Drug master: `main_unit` (default علبة), `sub_unit` (default شريط),
   `sub_per_main` ≥ 1 (1 = no sub unit: ampoules, bottles), `tabs_per_sub` ≥ 1 (informational only: item card
   and exports, never used in arithmetic). `min_stock` is in MAIN units (low when `balance <= min_stock*sub_per_main`).
   Every movement snapshots `spm`, `unit_main`, `unit_sub`, `entry_main`, `entry_sub` (what the user typed).
   Table CHECKs: `abs(qty) = entry_main*spm + entry_sub`, `spm > 1 OR entry_sub = 0`, receipts `entry_sub = 0`.
   Trigger `movements_pack_snapshot` requires `spm` = the drug's current `sub_per_main`; trigger
   `drugs_pack_locked` refuses changing `sub_per_main` once the drug has movements or stocktake lines. The admin
   route (`views.admin_drugs`) and `exports.import_drugs` refuse it first with an Arabic message (deactivate and
   create a new drug); names and `tabs_per_sub` stay editable. Entry parsing is in one place, `ledger.parse_entry`:
   receipt = main units only; sale = quantity + unit toggle (main/sub, sub refused when spm = 1); return/disposal/
   transfer/opening = main + sub. Oversell check is in sub units. Display uses one formatter each side:
   `ledger.fmt_qty` (+ `dfmt`/`mfmt`/`entered_text`) and `fmtQty` in `static/app.js`, output "N علبة + M شريط",
   zero parts omitted, "N علبة" only when spm = 1. Tests: `test_units.py` (all of the above, including direct
   SQL attempts against the CHECKs/triggers).
3. **No oversell / no negative stock.** `ledger._need_stock()` inside `db.immediate()` (`BEGIN IMMEDIATE`)
   in `post`, `transfer`, `reverse`; backstop trigger `movements_no_negative`. Tests: `test_oversell_refused`,
   `test_concurrent_devices_cannot_oversell` (4 threads/connections racing).
4. **Corrections only by reversal**: `ledger.reverse()` — mandatory reason, pharmacist (own branch) or admin,
   `reversal_of` is UNIQUE (no double reversal), cannot reverse a reversal, cannot reverse into negative,
   trigger `movements_reversal_check` requires exact negation of same branch/drug. "Reversed" status is
   computed by `LEFT JOIN movements r ON r.reversal_of = m.id` (`ledger.MOVEMENT_SELECT`). Transfers are
   reversed as a pair and are admin-only (they touch two branches). Tests: `test_reversal_*`, `test_bad_reversal_blocked_by_trigger`.
5. **Transfers** are a linked pair (`transfer_in.linked_id = transfer_out.id`) written in one transaction;
   total stock conserved. Test: `test_transfer_linked_pair_conserves_stock`.
6. **Late entry**: `ledger.business_time()` — future refused (2-min clock tolerance), sellers limited to
   `late_window_hours` (setting, default 24), only sale/receipt may be back-dated, `is_late` set when more
   than 10 min in the past; `created_at` is always the server clock. Shown in screens (`_macros.html`) and the
   Excel sales log/register. Test: `test_late_entry_window`.
7. **Stocktake**: `ledger.stocktake()` — reason required when diff ≠ 0 (also a CHECK constraint on
   `stocktake_lines`), refuses if any system qty changed since the form was loaded, posts one `adjustment`
   movement per non-zero diff linked by `stocktake_id`.
8. **Sale record**: name, phone (Egyptian mobile `01[0125]xxxxxxxx`, landline only with explicit override),
   national ID (14 digits, century digit 2/3, valid non-future birth date), governorate from the fixed list of 27 —
   `ledger.validate_fields()` / `check_national_id()`. Arabic-Indic digits normalised by `ledger.digits()`.
   Tests: `test_national_id_validation`, `test_sale_required_fields`, `test_sale_flow_and_customer_suggest`.
   Doctor name and prescription date are required (`validate_fields` + a table CHECK on `type='sale'`);
   `ledger.check_rx_date()` refuses a future date, a date after the sale's business date, and a prescription
   older than setting `rx_max_age_days` (default 5, 0 = no limit) measured from the business date.
   Both appear as columns in the on-screen report and the Excel sales log. Doctor-name suggestions are
   per branch. Tests: `test_rx_suppliers.py::test_doctor_and_rx_date_required`, `test_rx_date_rules`, `test_rx_columns_*`.
8b. **Receipts**: `supplier_id` must reference an *active* row of the `suppliers` master; the purchase invoice
   number (B-Connect, typed by hand) is required, Arabic-Indic digits normalised and trimmed. A table CHECK
   enforces both on `type='receipt'`. `ledger._check_receipt()` runs inside the `BEGIN IMMEDIATE` transaction and
   refuses a second non-reversed receipt with the same (branch, drug, supplier, invoice no., case-insensitive),
   naming the existing movement. Suppliers are managed by admin only (`views.admin_suppliers`), never deleted,
   audit-logged, included in the all-tables dump. Receipts log export: `exports.receipts_log`.
   Tests: `test_receipt_requires_supplier_and_invoice`, `test_duplicate_invoice_refused_unless_reversed`,
   `test_suppliers_admin`, `test_receipt_route_and_reports`.
9. **Branch isolation**: `app.scope_branch()` pins non-admins to their own branch and returns 403 for any other
   branch id in query string or form. Object routes check ownership explicitly (`rx_image`, `stocktake_view`,
   stocktake export; `reverse` passes `allowed_branch` into the ledger).
   Test: `test_branch_isolation`, `test_rx_image_upload_and_isolation`, `test_stocktake_and_transfer_routes`.
   **Deliberate exception — customer identity (owner-approved):** `/api/customer` (`views.api_customer` /
   `views.customer_identity`) looks a customer up across ALL branches, but returns only
   `CUSTOMER_KEYS` = name, phone, national ID, governorate, address from the most recent non-reversed sale.
   No branch, date, drug, quantity, doctor or purchase count, and nothing that tells which branch it came from.
   Exact match only on a complete value (phone 10–11 digits, national ID 14 digits), so it cannot browse or
   enumerate. Limited to `LOOKUP_LIMIT` = 30 lookups per user per minute (in-process window; 429 otherwise).
   Hits on another branch's customer are audit-logged (`customer_lookup_other_branch`: user, their branch, key
   type, last 4 digits and a keyed 8-hex hash, never the full value). The sale page ships no customer list; the
   client never overwrites a field the seller typed and shows «هذا الرقم القومي مسجل باسم آخر» when the phone and
   national ID belong to different people. Doctor suggestions stay per-branch. Cross-branch purchase history is
   visible only to the admin in Reports ("all branches").
   Tests: `tests/test_customer.py` (incl. `test_no_other_branch_history_for_staff`).
10. **Prescription images**: client compresses (canvas, ≤1400 px, JPEG ≈0.6) and sends a data URL; server
    (`storage.read_upload`) accepts only JPEG/PNG by magic bytes, ≤400 KB, random file name in non-static
    `uploads/`, written before the sale transaction and removed if the sale fails; `rx_image` is set at insert
    time only. Served only via `/rx/<id>` with branch check. Archive/delete state lives in `rx_image_status`
    (deletion requires prior archive + typed confirmation, audit-logged). Tests: `test_rx_image_*`, `test_image_archive_and_delete`.
11. **Duplicate submission** (double tap on mobile data): per-render nonce claimed in `submissions` inside the
    same transaction (`ledger._claim_nonce`). Test: `test_duplicate_submission_refused`.
12. **Security**: CSRF token per session checked on every POST in `app._load_user_and_csrf`
    (`test_csrf_required`); werkzeug password hashes; lockout after 5 failures/15 min per username and
    30 per IP (`views.login`, `test_login_and_lockout`); password reset/deactivation invalidates sessions
    (`pwv` check); Secure/HttpOnly/SameSite=Lax cookies; CSP without inline scripts; `DEBUG=False`;
    secret key from `PHARMACY_SECRET_KEY` or auto-generated `instance/secret_key` (0600, gitignored);
    no default password (`flask --app app init-db` prompts or prints a generated one once).
13. **Backups**: `storage.backup_to` uses the sqlite3 backup API; daily snapshot on the first successful login
    of the day, keep 14 (`storage.daily_snapshot`); admin downloads (DB, uploads zip, Excel dump); last-download
    age banner. Restore is a manual documented procedure (README).
14. **Audit log**: logins (ok/failed/locked), user/drug/supplier/branch/settings changes, imports, exports, backups,
    reversals, stocktakes, image archive/delete. Append-only by trigger.

15. **Barcodes / B-Connect codes** (master data, not ledger). New table `drug_barcodes` only — the schema change is
    additive (`CREATE TABLE/INDEX/TRIGGER IF NOT EXISTS`), so a database from the previous commit upgrades by re-running
    `flask --app app init-db` (verified against a DB built with `git archive HEAD` code; `test_schema_upgrade_is_additive`).
    Kinds: `intl` (branch_id NULL, stored as GTIN digits with leading zeros stripped so EAN-13 == its GTIN-14 form,
    mod-10 check digit validated on entry) and `bconnect` (branch_id required, exact normalised string, may contain
    letters; each branch has its own codes and the same value may be another drug elsewhere). Uniqueness: partial
    unique indexes `ux_barcodes_intl(code) WHERE kind='intl'`, `ux_barcodes_bconnect(branch_id, code) WHERE
    kind='bconnect'`, trigger `barcodes_no_cross_kind` (exact value used as the other kind) and `barcodes.conflict()`
    (also catches a numeric B-Connect code equal to an intl code modulo leading zeros) with Arabic messages naming the
    owning drug. Admin-only add/remove (`views.admin_barcode_add` / `admin_barcode_delete`), audit-logged; import
    columns «الباركود الدولي» + «كود بي كونيكت - <branch>» (re-import adds missing codes only; a conflict rolls the
    whole file back). **Branch scoping**: `barcodes.resolve(con, raw, branch_id)` checks intl codes, then that branch's
    B-Connect codes only (branch None = intl only); `views.drug_list` / stock / stocktake pages embed only intl codes +
    the current branch's B-Connect codes (`test_api_and_page_code_isolation`). `/api/barcode` mirrors the client lookup.
    Normalisation (trim, Arabic-Indic digits, symbology id `]xx`, spaces, GS1 AI 01/17/10 with day-00 rule) exists once
    in Python and once in JS; `test_js_parse_scan_matches_python` runs app.js under node on the same vectors.
    Client behaviour (progressive enhancement only): Enter in the drug search never submits; exact code → select + focus
    quantity; unknown → «الباركود غير مسجل لأي صنف»; inactive drug → "stopped" message; forms marked `data-scan-guard`
    turn Enter into "next field" and undo a fast keystroke burst (≥6 keys < 35 ms apart, then Enter) that lands in
    another field. Transfer-out flashes a reminder when the source branch's B-Connect sticker is not valid at the destination.
16. **Inspection sales log** (`exports.sales_inspection`): one branch per file (refused for "all branches"; the reports
    screen offers one button per branch), customer sales only on sheet 1 with the fixed column list; national ID and
    phone written as text cells (`number_format '@'`); sorted by business time; A4 landscape, fit to width, repeated
    header row, footer count. Sheet «تحويلات إلى الفروع» (transfer-outs of that branch, omitted when none) and
    «الإجمالي» per drug: customer sales / transfers / total issued (entered boxes, entered strips, total in sub units).
    The detailed variant is the previous export. Receipts log is also one branch per file and includes transfer-ins as
    وارد with supplier «تحويل من <branch>» and a نوع column. **Reversed rows**: reports checkbox `rev=1` (default off);
    off = `query_movements(hide_reversed=True)` drops reversed movements and the reversal rows (screen list, both sales
    variants, receipts log); it is a display/export filter only — item card and drug register always show everything.
    Export audit entries record kind, variant and whether reversed rows were included. Tests: `test_sales_log.py`.
17. **Pharmacists manage new drugs and suppliers** (owner-approved). Routes `/admin/drugs`, `/admin/drugs/<id>/barcodes`,
    `/admin/barcodes/<id>/delete`, `/admin/suppliers` accept pharmacist + admin; every other `/admin/*` route stays
    admin-only. Each action is checked in the view (403), not by hiding buttons:
    pharmacist may ADD a drug (all master fields), ADD an international barcode to any drug, add/remove a B-Connect code
    only where `branch_id == g.user.branch_id`, ADD a supplier, change a supplier's phone/notes (name change or
    (re)activation → 403). Editing an existing drug is admin-only, except a drug the pharmacist added themselves
    (`drug_origin.created_by`) while it has no movement or stocktake line in any branch (`views._pharm_editable_ids`);
    the pharmacist's edit never changes `active`; the `sub_per_main` lock rule is unchanged. Import/template, opening
    balances, users, branches, settings, backup, audit stay admin-only. Pharmacists only see their own branch's
    B-Connect codes on these screens.
    Guardrails: an active drug with the same trade name + strength (Arabic-normalised, `ledger.norm_ar`) shows a warning
    with the existing drug and needs the `confirm_dup` checkbox; a supplier whose name equals another after
    normalisation (أإآٱ→ا, ة→ه, ى→ي, no tatweel/diacritics, collapsed spaces, casefold) is refused, also on rename.
    New table `drug_origin(drug_id, created_by, branch_id, created_at)` — additive: in `db.ADDITIONS`, run by `init-db`
    and ensured once per process from `get_db`, so the live database needs no manual step. Drugs from the Excel import
    have no origin row. Admin list shows «أضافه: name — branch» and a filter `recent=1` (last 30 days). Audit details
    carry «بواسطة name (username) — branch» for drug/supplier/barcode changes. Tests: `tests/test_pharm_master.py`.
18. **«الخزينة» — cash drawer counts** (`cash.py`, routes `/cash`, `/cash/<id>/void`, `/cash/report`,
    `/cash/report/export`). A tracker of counts vs the hand-typed B-Connect drawer balance; NOT a cash ledger (no running
    balance). Tables `cash_counts` and `cash_voids` are additive (`db.ADDITIONS`, created by init-db and lazily by
    `get_db`), both with no-UPDATE/no-DELETE triggers; CHECKs enforce `diff = counted - bconnect`, a result consistent with
    the stored tolerance, and a reason on every non-match. Amounts are integer piastres (`cash.parse_money`: Arabic-Indic
    digits, ٫ decimal, ≤ 2 decimals, no sign). The counted total is always recomputed server-side from the note counts
    (+ coins) or the explicit direct-total field; any total sent by the browser is ignored. Tolerance = setting
    `cash_tolerance` (EGP, default 0), copied onto each row. Reason must be one of `cash.REASONS` («غير معروف» allowed);
    «أخرى» needs text. Insert under `BEGIN IMMEDIATE` with the per-render nonce. Isolation: `scope_branch` everywhere;
    sellers record for their own branch and only see their own counts of the last 24 h (no report/export/void → 403);
    a pharmacist reports only their branch (voiding is admin-only → 403) (other branch → 403); admin any/all. Voids: admin, or a user the admin granted `cash_void` in `user_perms` (own branch only, never a count they recorded themselves), with a
    reason ≥ 3 chars; the count row is untouched; voided rows are hidden from the report by default and never enter
    totals. Excel export in house style, audit-logged (`export cash ...`); `cash_count` / `cash_void` audited.
    Admin stock screen shows the last non-voided count per branch. Included in the all-tables dump; the SQLite backup
    copies the whole file. Tests: `tests/test_cash.py`.

## UI language (Arabic / English)
Presentation-layer only: no schema, validation or stored-value change; Arabic stays the default and renders as before.
- **Mechanism.** `i18n._(arabic)` returns the English from `i18n_en.EN` when the request's language is `en`, else the
  Arabic unchanged (the Arabic text is the message id; a missing entry falls back to Arabic). The language comes from
  the `lang` cookie (`ar`|`en`, anything else = `ar`), resolved into `g.lang` by the first `before_request` hook.
  Outside a request, and inside `with i18n.arabic():` / `@i18n.arabic_only`, `_()` always returns Arabic.
  Module constants (role/movement-type/shift/reason labels, governorates, unit words) are marked `N_()` and translated
  where displayed, never at import. No gettext/Babel, no new dependency.
- **Route.** `GET /lang/<code>` sets the cookie (1 year, `SameSite=Lax`, `HttpOnly`, `Secure` exactly when the session
  cookie is) and redirects to `next` only if it is a same-site path (`views.safe_next`: starts with one `/`, no `//`,
  no backslash, no control characters), else home. Works logged out. The switch is a small pill next to «خروج» in the
  header, and top corner of the login page; it shows «English» in Arabic and «العربية» in English.
- **Templates** use the Jinja global `_()` (returns escaped Markup, so `.format()` escapes plain data and keeps
  `<bdi>` Markup arguments). Sentences with data use named placeholders. `<html lang dir>` follows the language.
- **JS.** `base.html` renders `{arabic: english}` for the strings in `i18n.JS_MSGS` as `<script type="application/json"
  id="i18n">` (data, not script, so the CSP is unchanged; `{}` in Arabic). `app.js` `T(text, args)` falls back to the
  Arabic. Plural unit names for English (`2 boxes`) come in the same block as `pl:<word>` keys (`i18n_en.EN_PLURAL`).
- **CSS.** Direction-specific rules were switched to logical properties (`text-align: start`, `margin-inline-end`,
  `border-start-start-radius` …); the Arabic placeholder override on the barcode field is scoped to `html[dir=rtl]`.
- **Deliberately stays Arabic in English mode:** every Excel export, the full dump, the import template and the drug
  import (all of `exports.py` runs under `arabic_only`, including its error/summary messages); text written to the
  database: audit-log details, app-generated movement notes (transfer «إلى/من الفرع», stocktake «جرد #N»; these are
  *displayed* translated via `views.note_text` when they match the generated pattern), stored cash reasons and the
  governorate (option values stay Arabic; only labels are translated); user-typed data (names, notes, reasons, custom
  unit words, the default pharmacy name «الصيدلية» until the admin changes it); the CLI; the confirmation word «حذف» on
  the backup tab (the check compares that exact word).
- **Tests** (`tests/test_i18n.py`): catalog completeness and no unused entries (static scan of `_()`/`N_()` in Python,
  `_()` in templates, `T()` in app.js); no Arabic literal in templates outside `_()` (allowlist: «العربية»); identical
  `{placeholder}` sets; every main screen for each role rendered in English with Latin seed data contains no Arabic
  outside `value=`/`data-` attributes; `/lang` cookie, fallback and open-redirect cases; exports, audit details, stored
  governorate and cash reason stay Arabic with `lang=en`; `dir` is `rtl`/`ltr`.

## Known limitations / things worth a second look
- Balance checks use the *current* total, not the balance at the (back-dated) business time, so the running
  balance on the item card can dip below zero historically for late entries. Deliberate (simpler, never lets the
  real stock go negative).
- WAL on PythonAnywhere's network filesystem: should be fine for a single web worker, but `PHARMACY_JOURNAL_MODE=DELETE`
  is available as a fallback.
- Login IP throttle trusts `X-Real-IP` (set by PythonAnywhere's front end); the per-username lockout does not depend on it.
- Drug master rows (not movements) are editable by admin (audited); editing a drug's code/name changes how
  historic rows are labelled in later exports.
- The duplicate-invoice rule is per drug: the same B-Connect invoice legitimately covers several drugs.
  It is not enforced by a UNIQUE index (reversed receipts must be re-enterable), only inside the write transaction.
- Prescription age uses calendar days between `rx_date` and the sale's business date.
- The client-side oversell alert on the sale screen (`app.js` submit guard, computed in sub units) was not
  exercised in the browser: HTML5 `required` customer fields stop the submit first in a blank form. The
  server-side refusal is covered by tests.
- The schema changed in the units round with no migration: a database from the earlier version must be
  recreated (README gives the commands). `CREATE TABLE IF NOT EXISTS` would otherwise silently keep the old tables.
- Reversal and stocktake adjustment rows carry the drug's (locked) `spm`; stocktake adjustments store
  `divmod(|diff|, spm)` as their entry fields.
- No self-service password change for staff; the admin sets passwords.
- Barcode scan detection in other fields is timing-based (keyboard-wedge scanners type ~1–10 ms per key). A very fast
  human typist or a slow scanner could be misclassified; the fallback is harmless (Enter only moves to the next field).
  Phone soft keyboards often report `key === "Unidentified"`, so the burst detection simply does not trigger there.
- Typed (not scanned) codes are auto-selected after a 400 ms pause only when they are 6+ characters; shorter B-Connect
  codes need Enter. A B-Connect code that is a prefix of another (e.g. `123` and `1234`) is fine with Enter, but a pause
  after typing `123456` would select it before `1234567` is complete.
- GS1 parsing (expiry/batch prefill on the receipt screen) is unit-tested only; the owner's scanner is 1D-only, so it is
  not exercised in the browser and not advertised in the README. Keyboard-wedge scanners usually drop the GS separator,
  so a variable-length batch (AI 10) followed by another AI would be read too long.
- B-Connect codes are matched case-sensitively (exact string, as the brief says).
- The inspection filename is Arabic: sent as RFC 5987 `filename*` with an ASCII fallback (`sales-log-branch<N>_...`).
  Headless Chromium in a container without a UTF-8 locale falls back to "download"; with `LANG=C.UTF-8` the Arabic
  name is kept. Not checked on a real phone/desktop browser.
