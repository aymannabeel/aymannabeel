import datetime as dt
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import db  # noqa: E402
from app import create_app, create_user  # noqa: E402

FIXED_NOW = dt.datetime(2026, 12, 13, 12, 0, 0)
NID = "29001011234567"   # born 1990-01-01
PHONE = "01012345678"


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    monkeypatch.setattr(db, "now", lambda: FIXED_NOW)


@pytest.fixture
def app(tmp_path):
    app = create_app({
        "TESTING": True, "SECRET_KEY": "test", "SESSION_COOKIE_SECURE": False,
        "DATABASE": str(tmp_path / "t.sqlite3"), "BACKUP_DIR": str(tmp_path / "backups"),
        "UPLOAD_DIR": str(tmp_path / "uploads"), "QUOTA_ROOT": str(tmp_path),
    })
    con = db.connect(app.config["DATABASE"])
    db.init_schema(con)
    con.execute("INSERT INTO branches(id, name) VALUES(1, 'فرع أ'), (2, 'فرع ب')")
    for u, role, b in [("admin", "admin", None), ("pharmA", "pharmacist", 1), ("sellerA", "seller", 1),
                       ("pharmB", "pharmacist", 2), ("sellerB", "seller", 2)]:
        create_user(con, u, u + " الاسم", "secret123", role, b)
    con.execute("INSERT INTO drugs(id, code, trade_name, strength, unit, min_stock) VALUES"
                "(1, '101', 'ترامادول', '50mg', 'شريط', 5), (2, '102', 'بريجابالين', '150mg', 'علبة', 2)")
    con.execute("INSERT INTO suppliers(id, name) VALUES(1, 'المتحدة'), (2, 'ابن سينا')")
    con.close()
    return app


@pytest.fixture
def con(app):
    c = db.connect(app.config["DATABASE"])
    yield c
    c.close()


def user(con, username):
    return con.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()


def sale_data(drug_id=1, qty=1, **kw):
    d = dict(drug_id=str(drug_id), qty=str(qty), customer_name="أحمد علي", customer_phone=PHONE,
             national_id=NID, governorate="القاهرة", doctor_name="د. سامي", rx_date="2026-12-12")
    d.update(kw)
    return d


def receipt_data(drug_id=1, qty=5, supplier_id=1, invoice_no=None, **kw):
    d = dict(drug_id=str(drug_id), qty=str(qty), supplier_id=str(supplier_id),
             invoice_no=invoice_no or f"INV-{next(_inv)}")
    d.update(kw)
    return d


_inv = iter(range(1000, 10**6))


def opening(con, branch_id, drug_id, qty):
    import ledger
    return ledger.post(con, user(con, "admin"), branch_id, "opening", {"drug_id": drug_id, "qty": qty})


class Client:
    """Test client wrapper that logs in and adds the CSRF token to POSTs."""

    def __init__(self, app, username=None):
        self.c = app.test_client()
        if username:
            r = self.post("/login", {"username": username, "password": "secret123"})
            assert r.status_code == 302, r.data.decode()

    def token(self):
        self.c.get("/login")
        with self.c.session_transaction() as s:
            return s["csrf"]

    def get(self, url, **kw):
        return self.c.get(url, **kw)

    def post(self, url, data=None, **kw):
        data = dict(data or {})
        data.setdefault("csrf_token", self.token())
        return self.c.post(url, data=data, **kw)


@pytest.fixture
def login(app):
    return lambda username=None: Client(app, username)
