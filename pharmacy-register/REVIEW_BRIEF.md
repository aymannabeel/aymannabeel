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
| `exports.py` | openpyxl exports, full dump, drug import + template |
| `app.py` | factory, config, secret key, session/user loading, **CSRF**, security headers, `scope_branch()`, CLI `init-db` / `reset-password` |
| `views.py` | routes; every stock/movement read or write is scoped through `scope_branch()` or an explicit branch check |
| `templates/`, `static/` | Jinja templates, hand-written CSS and vanilla JS (client-side only, server re-validates) |
| `tests/` | pytest (62 tests incl. parametrised cases): `test_ledger.py`, `test_web.py`, `test_rx_suppliers.py`, `test_units.py` |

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
   stocktake export; `reverse` passes `allowed_branch` into the ledger). Customer auto-suggest is branch-scoped.
   Test: `test_branch_isolation`, `test_rx_image_upload_and_isolation`, `test_stocktake_and_transfer_routes`.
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
