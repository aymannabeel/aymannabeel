"""Database layer: connection, schema (with immutability triggers), settings, audit, time."""
import datetime as dt
import os
import sqlite3
from contextlib import contextmanager

try:
    from zoneinfo import ZoneInfo
    CAIRO = ZoneInfo("Africa/Cairo")
except Exception:  # tzdata missing: fall back to fixed UTC+2
    CAIRO = dt.timezone(dt.timedelta(hours=2))

FMT = "%Y-%m-%d %H:%M:%S"


def now():
    """Server clock in Africa/Cairo, naive, second precision. Tests monkeypatch this."""
    return dt.datetime.now(CAIRO).replace(tzinfo=None, microsecond=0)


def now_s():
    return now().strftime(FMT)


SCHEMA = """
CREATE TABLE IF NOT EXISTS branches(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('seller','pharmacist','admin')),
  branch_id INTEGER REFERENCES branches(id),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  CHECK (role = 'admin' OR branch_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS drugs(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  trade_name TEXT NOT NULL,
  ingredient TEXT NOT NULL DEFAULT '',
  strength TEXT NOT NULL DEFAULT '',
  main_unit TEXT NOT NULL DEFAULT 'علبة',          -- purchases are always in the main unit
  sub_unit TEXT NOT NULL DEFAULT 'شريط',
  sub_per_main INTEGER NOT NULL DEFAULT 1 CHECK(sub_per_main >= 1),  -- 1 = no sub unit (ampoules)
  tabs_per_sub INTEGER NOT NULL DEFAULT 1 CHECK(tabs_per_sub >= 1),  -- informational only
  schedule TEXT NOT NULL DEFAULT '',
  min_stock INTEGER NOT NULL DEFAULT 0,           -- in MAIN units
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS suppliers(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS stocktakes(
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  taken_at TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS movements(
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  drug_id INTEGER NOT NULL REFERENCES drugs(id),
  type TEXT NOT NULL CHECK(type IN ('opening','receipt','sale','return','transfer_out',
                                    'transfer_in','adjustment','disposal','reversal')),
  qty INTEGER NOT NULL CHECK(qty <> 0),    -- signed, in SUB units
  spm INTEGER NOT NULL CHECK(spm >= 1),      -- snapshot of drugs.sub_per_main
  unit_main TEXT NOT NULL,                   -- snapshot of unit names
  unit_sub TEXT NOT NULL DEFAULT '',
  entry_main INTEGER NOT NULL CHECK(entry_main >= 0),   -- what the user typed
  entry_sub INTEGER NOT NULL CHECK(entry_sub >= 0),
  moved_at TEXT NOT NULL,          -- business date-time (Cairo)
  created_at TEXT NOT NULL,        -- real entry time, server clock (Cairo)
  created_by INTEGER NOT NULL REFERENCES users(id),
  is_late INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  reversal_of INTEGER UNIQUE REFERENCES movements(id),
  linked_id INTEGER REFERENCES movements(id),   -- transfer_in -> its transfer_out
  stocktake_id INTEGER REFERENCES stocktakes(id),
  customer_name TEXT, customer_phone TEXT, national_id TEXT, governorate TEXT,
  address TEXT, doctor_name TEXT, rx_date TEXT, rx_image TEXT,
  supplier_id INTEGER REFERENCES suppliers(id), invoice_no TEXT, batch_no TEXT, expiry_date TEXT,
  CHECK (abs(qty) = entry_main * spm + entry_sub),
  CHECK (spm > 1 OR entry_sub = 0),
  CHECK (type <> 'receipt' OR entry_sub = 0),
  CHECK (type <> 'receipt' OR (supplier_id IS NOT NULL AND length(trim(invoice_no)) > 0)),
  CHECK (type <> 'sale' OR (length(trim(doctor_name)) > 0 AND rx_date IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_mov_bd ON movements(branch_id, drug_id);
CREATE INDEX IF NOT EXISTS ix_mov_time ON movements(moved_at);
CREATE INDEX IF NOT EXISTS ix_mov_phone ON movements(customer_phone);
CREATE INDEX IF NOT EXISTS ix_mov_nid ON movements(national_id);
CREATE INDEX IF NOT EXISTS ix_mov_invoice ON movements(invoice_no);

-- Immutability: the ledger can only grow.
CREATE TRIGGER IF NOT EXISTS movements_no_update BEFORE UPDATE ON movements
BEGIN SELECT RAISE(ABORT, 'movements are immutable'); END;
CREATE TRIGGER IF NOT EXISTS movements_no_delete BEFORE DELETE ON movements
BEGIN SELECT RAISE(ABORT, 'movements are immutable'); END;
-- Backstop: no balance may go negative.
CREATE TRIGGER IF NOT EXISTS movements_no_negative BEFORE INSERT ON movements
WHEN NEW.qty < 0 AND (SELECT COALESCE(SUM(qty),0) FROM movements
     WHERE branch_id = NEW.branch_id AND drug_id = NEW.drug_id) + NEW.qty < 0
BEGIN SELECT RAISE(ABORT, 'negative balance'); END;
-- The pack-size snapshot must match the drug master.
CREATE TRIGGER IF NOT EXISTS movements_pack_snapshot BEFORE INSERT ON movements
WHEN NEW.spm IS NOT (SELECT sub_per_main FROM drugs WHERE id = NEW.drug_id)
BEGIN SELECT RAISE(ABORT, 'pack size snapshot mismatch'); END;
-- A reversal must exactly cancel a non-reversal movement of the same branch/drug.
CREATE TRIGGER IF NOT EXISTS movements_reversal_check BEFORE INSERT ON movements
WHEN NEW.reversal_of IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'invalid reversal') WHERE NEW.type <> 'reversal' OR NOT EXISTS(
  SELECT 1 FROM movements o WHERE o.id = NEW.reversal_of AND o.branch_id = NEW.branch_id
  AND o.drug_id = NEW.drug_id AND o.qty = -NEW.qty AND o.type <> 'reversal'); END;

CREATE TABLE IF NOT EXISTS stocktake_lines(
  id INTEGER PRIMARY KEY,
  stocktake_id INTEGER NOT NULL REFERENCES stocktakes(id),
  drug_id INTEGER NOT NULL REFERENCES drugs(id),
  system_qty INTEGER NOT NULL,
  counted_qty INTEGER NOT NULL CHECK(counted_qty >= 0),
  diff INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  movement_id INTEGER REFERENCES movements(id),
  CHECK (diff = 0 OR length(trim(reason)) > 0)
);
-- Pack size is frozen once a drug has any ledger history.
CREATE TRIGGER IF NOT EXISTS drugs_pack_locked BEFORE UPDATE OF sub_per_main ON drugs
WHEN NEW.sub_per_main <> OLD.sub_per_main AND (
  EXISTS(SELECT 1 FROM movements WHERE drug_id = OLD.id) OR
  EXISTS(SELECT 1 FROM stocktake_lines WHERE drug_id = OLD.id))
BEGIN SELECT RAISE(ABORT, 'pack size locked: drug has movements'); END;
CREATE TRIGGER IF NOT EXISTS stocktakes_no_update BEFORE UPDATE ON stocktakes
BEGIN SELECT RAISE(ABORT, 'stocktakes are immutable'); END;
CREATE TRIGGER IF NOT EXISTS stocktakes_no_delete BEFORE DELETE ON stocktakes
BEGIN SELECT RAISE(ABORT, 'stocktakes are immutable'); END;
CREATE TRIGGER IF NOT EXISTS stlines_no_update BEFORE UPDATE ON stocktake_lines
BEGIN SELECT RAISE(ABORT, 'stocktakes are immutable'); END;
CREATE TRIGGER IF NOT EXISTS stlines_no_delete BEFORE DELETE ON stocktake_lines
BEGIN SELECT RAISE(ABORT, 'stocktakes are immutable'); END;

-- Prescription image lifecycle lives outside the immutable movement row.
CREATE TABLE IF NOT EXISTS rx_image_status(
  movement_id INTEGER PRIMARY KEY REFERENCES movements(id),
  archived_at TEXT, archived_by INTEGER REFERENCES users(id),
  deleted_at TEXT, deleted_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  username TEXT,
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  ip TEXT
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;

-- Barcodes / B-Connect item codes (added later; additive so older databases upgrade with init-db).
-- Master data, not ledger: admin may add/remove (audit-logged). code is stored normalised (barcodes.py).
-- 'intl' codes are global (branch_id NULL, unique); 'bconnect' codes belong to one branch (unique per branch,
-- the same value may mean another drug in another branch). A value may never be both kinds.
CREATE TABLE IF NOT EXISTS drug_barcodes(
  id INTEGER PRIMARY KEY,
  drug_id INTEGER NOT NULL REFERENCES drugs(id),
  branch_id INTEGER REFERENCES branches(id),
  code TEXT NOT NULL CHECK(length(code) > 0),
  kind TEXT NOT NULL CHECK(kind IN ('intl','bconnect')),
  created_at TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  CHECK ((kind = 'intl' AND branch_id IS NULL) OR (kind = 'bconnect' AND branch_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_barcodes_intl ON drug_barcodes(code) WHERE kind = 'intl';
CREATE UNIQUE INDEX IF NOT EXISTS ux_barcodes_bconnect ON drug_barcodes(branch_id, code) WHERE kind = 'bconnect';
CREATE INDEX IF NOT EXISTS ix_barcodes_drug ON drug_barcodes(drug_id);
CREATE TRIGGER IF NOT EXISTS barcodes_no_cross_kind BEFORE INSERT ON drug_barcodes
WHEN EXISTS(SELECT 1 FROM drug_barcodes WHERE code = NEW.code AND kind <> NEW.kind)
BEGIN SELECT RAISE(ABORT, 'code already used as the other kind'); END;

CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS login_failures(id INTEGER PRIMARY KEY, username TEXT, ip TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS submissions(nonce TEXT PRIMARY KEY, at TEXT NOT NULL);
"""

DEFAULT_SETTINGS = {
    "pharmacy_name": "الصيدلية",
    "late_window_hours": "24",
    "rx_max_age_days": "0",
    "hosting_reminder_enabled": "1",
    "hosting_expiry_date": "",
    "hosting_reminder_days": "7",
    "last_backup_download": "",
    "last_auto_backup_date": "",
    "cash_tolerance": "0",          # EGP; |counted - B-Connect| <= this counts as مطابق
}


# Tables added after the first release: run by init-db AND ensured at runtime (get_db), so a deployed database
# needs no manual step. Additive only.
# drug_origin: who added a drug from the app's form, from which branch. Drugs from the Excel import have no row.
ADDITIONS = """
CREATE TABLE IF NOT EXISTS user_perms(
  user_id INTEGER NOT NULL REFERENCES users(id),
  perm TEXT NOT NULL,
  granted_by INTEGER REFERENCES users(id),
  granted_at TEXT NOT NULL,
  PRIMARY KEY(user_id, perm)
);
CREATE TABLE IF NOT EXISTS drug_origin(
  drug_id INTEGER PRIMARY KEY REFERENCES drugs(id),
  created_by INTEGER REFERENCES users(id),
  branch_id INTEGER REFERENCES branches(id),
  created_at TEXT NOT NULL
);

-- Cash drawer counts («الخزينة»): a tracker of counts vs. the B-Connect drawer balance, NOT a cash ledger.
-- Amounts in integer piastres. Immutable like movements; a correction is a void row + a new count.
CREATE TABLE IF NOT EXISTS cash_counts(
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  counted_at TEXT NOT NULL,                       -- server time (Cairo)
  created_by INTEGER NOT NULL REFERENCES users(id),
  shift TEXT NOT NULL CHECK(shift IN ('receive', 'handover', 'spot')),
  received_from TEXT NOT NULL DEFAULT '',
  counted INTEGER NOT NULL CHECK(counted >= 0),   -- piastres, recomputed on the server
  bconnect INTEGER NOT NULL CHECK(bconnect >= 0), -- piastres, typed from B-Connect
  diff INTEGER NOT NULL,                          -- counted - bconnect
  tolerance INTEGER NOT NULL DEFAULT 0 CHECK(tolerance >= 0),  -- the setting at the time, piastres
  result TEXT NOT NULL CHECK(result IN ('match', 'short', 'surplus')),
  denominations TEXT NOT NULL DEFAULT '',         -- JSON of note counts + coins, '' = total typed directly
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  CHECK (diff = counted - bconnect),
  CHECK ((result = 'match' AND abs(diff) <= tolerance) OR (result = 'short' AND diff < -tolerance)
         OR (result = 'surplus' AND diff > tolerance)),
  CHECK (result = 'match' OR length(trim(reason)) > 0)
);
CREATE INDEX IF NOT EXISTS ix_cash_branch_time ON cash_counts(branch_id, counted_at);
CREATE TRIGGER IF NOT EXISTS cash_counts_no_update BEFORE UPDATE ON cash_counts
BEGIN SELECT RAISE(ABORT, 'cash counts are immutable'); END;
CREATE TRIGGER IF NOT EXISTS cash_counts_no_delete BEFORE DELETE ON cash_counts
BEGIN SELECT RAISE(ABORT, 'cash counts are immutable'); END;
CREATE TABLE IF NOT EXISTS cash_voids(
  count_id INTEGER PRIMARY KEY REFERENCES cash_counts(id),
  voided_at TEXT NOT NULL,
  voided_by INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3)
);
CREATE TRIGGER IF NOT EXISTS cash_voids_no_update BEFORE UPDATE ON cash_voids
BEGIN SELECT RAISE(ABORT, 'cash voids are immutable'); END;
CREATE TRIGGER IF NOT EXISTS cash_voids_no_delete BEFORE DELETE ON cash_voids
BEGIN SELECT RAISE(ABORT, 'cash voids are immutable'); END;
"""
_ensured = set()


def ensure_additions(con, path):
    """Create tables added after the first release (idempotent, once per process per database)."""
    if path not in _ensured:
        con.executescript(ADDITIONS)
        _ensured.add(path)


def connect(path):
    con = sqlite3.connect(path, timeout=30, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.execute("PRAGMA busy_timeout = 30000")
    mode = os.environ.get("PHARMACY_JOURNAL_MODE", "WAL")
    con.execute(f"PRAGMA journal_mode = {'DELETE' if mode.upper() == 'DELETE' else 'WAL'}")
    return con


def init_schema(con):
    con.executescript(SCHEMA)
    con.executescript(ADDITIONS)
    for k, v in DEFAULT_SETTINGS.items():
        con.execute("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", (k, v))


@contextmanager
def immediate(con):
    """Write transaction that takes the RESERVED lock up front (no lost updates / oversell)."""
    con.execute("BEGIN IMMEDIATE")
    try:
        yield con
    except BaseException:
        con.execute("ROLLBACK")
        raise
    else:
        con.execute("COMMIT")


def get_setting(con, key):
    row = con.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else DEFAULT_SETTINGS.get(key, "")


def set_setting(con, key, value):
    con.execute("INSERT INTO settings(key, value) VALUES(?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, str(value)))


def audit(con, user, action, details="", ip=None):
    con.execute("INSERT INTO audit_log(at, user_id, username, action, details, ip) VALUES(?,?,?,?,?,?)",
                (now_s(), user["id"] if user else None, user["username"] if user else None,
                 action, details, ip))
