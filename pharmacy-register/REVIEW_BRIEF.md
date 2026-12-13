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
| `tests/` | pytest (36 tests) |

## Invariants and where each one is enforced
1. **Ledger is append-only.** `movements` triggers `movements_no_update` / `movements_no_delete`
   (`db.py` SCHEMA) RAISE(ABORT). No route issues UPDATE/DELETE on movements. Same for `stocktakes`,
   `stocktake_lines`, `audit_log`. Tests: `test_movements_immutable`, `test_stocktake_adjustments_and_reasons`.
2. **Balance = SUM(qty)**, never stored: `ledger.balance()` / `ledger.balances()`. Test: `test_balance_arithmetic_all_types`.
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
14. **Audit log**: logins (ok/failed/locked), user/drug/branch/settings changes, imports, exports, backups,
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
- No self-service password change for staff; the admin sets passwords.
