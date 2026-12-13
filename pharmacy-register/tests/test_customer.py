"""Customer identity lookup across branches: identity fields only, exact match, rate-limited, audited."""
import io

from openpyxl import load_workbook

import ledger
import views
from conftest import NID, PHONE, opening, sale_data, user

KEYS = {"found", "customer_name", "customer_phone", "national_id", "governorate", "address"}
NID2, PHONE2 = "28505051234561", "01198765432"


def _sell(con, username, branch, **kw):
    return ledger.post(con, user(con, username), branch, "sale", sale_data(**kw))[0]


def test_cross_branch_identity_only(app, login, con):
    opening(con, 2, 1, 10)
    _sell(con, "sellerB", 2, customer_name="منى عادل", governorate="الجيزة", address="12 ش النيل",
          doctor_name="د. سري جدا", notes="ملاحظة داخلية")
    a = login("sellerA")
    for q in ("phone=" + PHONE, "nid=" + NID, "phone=" + PHONE + "&branch=1"):
        r = a.get("/api/customer?" + q)
        j = r.json
        assert r.status_code == 200 and set(j) == KEYS, q  # exactly the allowed keys
        assert j == {"found": True, "customer_name": "منى عادل", "customer_phone": PHONE, "national_id": NID,
                     "governorate": "الجيزة", "address": "12 ش النيل"}
        body = r.data.decode()
        for leak in ("فرع ب", "ترامادول", "سري", "2026-", "ملاحظة", '"branch'):
            assert leak not in body, (q, leak)
    # Arabic-Indic digits and spaces are normalised like everywhere else
    assert a.get("/api/customer?phone=٠١٠ ١٢٣٤ ٥٦٧٨").json["found"] is True


def test_exact_match_only_and_most_recent_non_reversed(app, login, con):
    opening(con, 1, 1, 10)
    opening(con, 2, 1, 10)
    _sell(con, "sellerA", 1, customer_name="الاسم القديم")
    last = _sell(con, "sellerB", 2, customer_name="الاسم الأحدث")
    a = login("sellerA")
    assert a.get("/api/customer?phone=" + PHONE).json["customer_name"] == "الاسم الأحدث"
    for partial in ("phone=" + PHONE[:9], "phone=0101234567", "phone=%25", "phone=0101234567_",
                    "nid=" + NID[:13], "nid=" + NID + "1", "phone=", "nid=", "phone=" + PHONE[1:]):
        assert a.get("/api/customer?" + partial).json == {"found": False}, partial
    # The most recent sale is reversed -> the older one is used; reversed-only customer -> nothing.
    ledger.reverse(con, user(con, "admin"), last, "خطأ في الاسم")
    assert a.get("/api/customer?phone=" + PHONE).json["customer_name"] == "الاسم القديم"
    only = _sell(con, "sellerB", 2, customer_phone=PHONE2, national_id=NID2, customer_name="مُلغى")
    ledger.reverse(con, user(con, "admin"), only, "بيع خطأ")
    assert a.get("/api/customer?phone=" + PHONE2).json == {"found": False}
    assert a.get("/api/customer?nid=" + NID2).json == {"found": False}


def test_audit_other_branch_without_clear_value(app, login, con):
    opening(con, 1, 1, 10)
    opening(con, 2, 1, 10)
    _sell(con, "sellerB", 2)
    _sell(con, "sellerA", 1, customer_phone=PHONE2, national_id=NID2)
    a = login("sellerA")
    a.get("/api/customer?phone=" + PHONE2)  # own-branch customer: no audit row
    assert not con.execute("SELECT 1 FROM audit_log WHERE action='customer_lookup_other_branch'").fetchone()
    a.get("/api/customer?phone=" + PHONE)
    a.get("/api/customer?nid=" + NID)
    rows = con.execute("SELECT username, details FROM audit_log WHERE action='customer_lookup_other_branch'"
                       " ORDER BY id").fetchall()
    assert [r["username"] for r in rows] == ["sellerA", "sellerA"]
    assert "موبايل …5678" in rows[0]["details"] and "رقم قومي …4567" in rows[1]["details"]
    assert all("من فرع 1" in r["details"] for r in rows)
    everything = " ".join(str(x) for r in con.execute("SELECT * FROM audit_log") for x in r)
    assert PHONE not in everything and NID not in everything


def test_rate_limit(app, login, con):
    a, b = login("sellerA"), login("sellerB")
    for _ in range(views.LOOKUP_LIMIT):
        assert a.get("/api/customer?phone=" + PHONE).status_code == 200
    r = a.get("/api/customer?phone=" + PHONE)
    assert r.status_code == 429 and r.json["found"] is False
    assert b.get("/api/customer?phone=" + PHONE).status_code == 200  # per user


def test_unauthenticated_and_roles(app, login, con):
    r = login().get("/api/customer?phone=" + PHONE)
    assert r.status_code == 302 and "/login" in r.headers["Location"]


def test_mismatch_data_is_both_available(app, login, con):
    """Phone belongs to one person, national ID to another: each lookup returns its own person
    (the page shows «هذا الرقم القومي مسجل باسم آخر» and fills nothing)."""
    opening(con, 1, 1, 10)
    opening(con, 2, 1, 10)
    _sell(con, "sellerA", 1, customer_name="أحمد", customer_phone=PHONE, national_id=NID)
    _sell(con, "sellerB", 2, customer_name="سعاد", customer_phone=PHONE2, national_id=NID2)
    a = login("sellerA")
    by_phone, by_nid = a.get("/api/customer?phone=" + PHONE).json, a.get("/api/customer?nid=" + NID2).json
    assert (by_phone["customer_name"], by_phone["national_id"]) == ("أحمد", NID)
    assert (by_nid["customer_name"], by_nid["national_id"]) == ("سعاد", NID2)
    js = open(app.static_folder + "/app.js", encoding="utf-8").read()
    assert "هذا الرقم القومي مسجل باسم آخر" in js and "p.national_id !== n.national_id" in js
    # no customer list is shipped to the sale page
    page = a.get("/sale").data.decode()
    assert "سعاد" not in page and PHONE2 not in page and NID2 not in page


def test_no_other_branch_history_for_staff(app, login, con):
    """Only identity crosses branches; sales rows, dates and drugs of another branch stay invisible."""
    opening(con, 2, 3, 2)
    mid = _sell(con, "sellerB", 2, drug_id=3, customer_name="عميلة الفرع ب", doctor_name="د. خاص")
    for uname in ("sellerA", "pharmA"):
        c = login(uname)
        j = c.get("/api/customer?phone=" + PHONE).json
        assert set(j) == KEYS and "ليريكا" not in str(j)
        for url in ("/reports?q=" + PHONE, "/reports?q=" + NID + "&branch=all", "/reports?branch=2",
                    "/reports/export/sales?branch=2", "/reports/export/sales?variant=detailed&q=" + PHONE,
                    "/stock/item/3?branch=2", "/stock/item/3", "/sale", "/ops?op=return",
                    f"/rx/{mid}", "/api/customer?phone=" + PHONE + "&branch=2"):
            r = c.get(url)
            body = r.data.decode("utf-8", "replace")
            assert r.status_code in (200, 302, 403, 404), (uname, url, r.status_code)
            if r.status_code == 200 and not url.startswith("/api/customer?phone=" + PHONE + "&"):
                assert "عميلة الفرع ب" not in body and "د. خاص" not in body, (uname, url)
            if url.startswith("/reports/export") and r.status_code == 200:
                cells = str([list(x) for ws in load_workbook(io.BytesIO(r.data)) for x in ws.iter_rows(values_only=True)])
                assert "عميلة الفرع ب" not in cells and "د. خاص" not in cells, (uname, url)
    # Admin: cross-branch purchase history stays available in reports
    assert "عميلة الفرع ب" in login("admin").get("/reports?branch=all&q=" + PHONE).data.decode()
