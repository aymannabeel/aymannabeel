import datetime as dt
import sqlite3

import pytest

import db
import ledger
from conftest import FIXED_NOW, NID, opening, raw_insert, receipt_data, sale_data, user
from ledger import LedgerError


def test_balance_arithmetic_all_types(con):
    adm, ph = user(con, "admin"), user(con, "pharmA")
    opening(con, 1, 1, 100)
    ledger.post(con, ph, 1, "receipt", receipt_data(qty=20))
    ledger.post(con, ph, 1, "sale", sale_data(qty=5))
    ledger.post(con, ph, 1, "return", {"drug_id": 1, "qty": 2, "customer_name": "أحمد"})
    ledger.post(con, ph, 1, "disposal", {"drug_id": 1, "qty": 3, "notes": "منتهي"})
    ledger.transfer(con, adm, 1, 2, 1, "10")
    assert ledger.balance(con, 1, 1) == 100 + 20 - 5 + 2 - 3 - 10
    assert ledger.balance(con, 2, 1) == 10
    ledger.stocktake(con, ph, 1, [(1, 104, "101", "", "كسر")])
    assert ledger.balance(con, 1, 1) == 101
    # balance is literally the sum of the ledger
    assert con.execute("SELECT SUM(qty) FROM movements WHERE branch_id=1 AND drug_id=1").fetchone()[0] == 101


def test_oversell_refused(con):
    opening(con, 1, 1, 3)
    with pytest.raises(LedgerError, match="أكبر من الرصيد"):
        ledger.post(con, user(con, "sellerA"), 1, "sale", sale_data(qty=4))
    assert ledger.balance(con, 1, 1) == 3
    # branch 2 has none even though branch 1 has stock
    with pytest.raises(LedgerError):
        ledger.post(con, user(con, "sellerB"), 2, "sale", sale_data(qty=1))
    # trigger backstop even if application code is bypassed
    with pytest.raises(sqlite3.DatabaseError, match="negative"):
        raw_insert(con, type="adjustment", qty=-4)


def test_movements_immutable(con):
    mid, _ = opening(con, 1, 1, 5)
    with pytest.raises(sqlite3.DatabaseError, match="immutable"):
        con.execute("UPDATE movements SET qty=500 WHERE id=?", (mid,))
    with pytest.raises(sqlite3.DatabaseError, match="immutable"):
        con.execute("DELETE FROM movements WHERE id=?", (mid,))
    db.audit(con, None, "x")
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        con.execute("DELETE FROM audit_log")
    assert ledger.balance(con, 1, 1) == 5


def test_reversal_restores_and_marks(con):
    opening(con, 1, 1, 10)
    ph = user(con, "pharmA")
    mid, bal = ledger.post(con, ph, 1, "sale", sale_data(qty=4))
    assert bal == 6
    with pytest.raises(LedgerError, match="سبب"):
        ledger.reverse(con, ph, mid, "", 1)
    ledger.reverse(con, ph, mid, "خطأ في الكمية", 1)
    assert ledger.balance(con, 1, 1) == 10
    m = ledger.get_movement(con, mid)
    assert m["reversed_by"] and m["qty"] == -4  # original untouched, marked via join
    with pytest.raises(LedgerError, match="من قبل"):
        ledger.reverse(con, ph, mid, "مرة تانية", 1)
    rev_id = m["reversed_by"]
    with pytest.raises(LedgerError, match="عكس قيد عكس"):
        ledger.reverse(con, ph, rev_id, "عكس العكس", 1)
    # other-branch pharmacist cannot see it
    with pytest.raises(LedgerError, match="غير موجودة"):
        ledger.reverse(con, user(con, "pharmB"), mid, "محاولة", 2)
    assert con.execute("SELECT COUNT(*) FROM audit_log WHERE action='reverse'").fetchone()[0] == 1


def test_reversal_cannot_make_negative(con):
    ph = user(con, "pharmA")
    rid, _ = ledger.post(con, ph, 1, "receipt", receipt_data(qty=5))
    ledger.post(con, ph, 1, "sale", sale_data(qty=4))
    with pytest.raises(LedgerError, match="أكبر من الرصيد"):
        ledger.reverse(con, ph, rid, "فاتورة خطأ", 1)


def test_bad_reversal_blocked_by_trigger(con):
    mid, _ = opening(con, 1, 1, 5)
    with pytest.raises(sqlite3.DatabaseError, match="invalid reversal"):
        raw_insert(con, type="reversal", qty=-3, reversal_of=mid)


def test_stocktake_adjustments_and_reasons(con):
    ph = user(con, "pharmA")
    opening(con, 1, 1, 10)
    opening(con, 1, 2, 4)
    with pytest.raises(LedgerError, match="السبب"):
        ledger.stocktake(con, ph, 1, [(1, 10, "8", "", "")])
    with pytest.raises(LedgerError, match="تغيّر رصيد"):
        ledger.stocktake(con, ph, 1, [(1, 9, "8", "", "x")])  # stale system qty
    st = ledger.stocktake(con, ph, 1, [(1, 10, "8", "", "كسر"), (2, 4, "4", "", ""), (2, 4, "", "", "")])
    assert ledger.balance(con, 1, 1) == 8 and ledger.balance(con, 1, 2) == 4
    lines = con.execute("SELECT * FROM stocktake_lines WHERE stocktake_id=? ORDER BY drug_id", (st,)).fetchall()
    assert [(l["system_qty"], l["counted_qty"], l["diff"]) for l in lines] == [(10, 8, -2), (4, 4, 0)]
    adj = con.execute("SELECT * FROM movements WHERE type='adjustment'").fetchall()
    assert len(adj) == 1 and adj[0]["qty"] == -2 and adj[0]["stocktake_id"] == st
    ledger.stocktake(con, ph, 1, [(1, 8, "١٢", "", "زيادة وُجدت")])  # Arabic digits
    assert ledger.balance(con, 1, 1) == 12
    with pytest.raises(sqlite3.DatabaseError):
        con.execute("UPDATE stocktake_lines SET counted_qty=0")


def _late(con, username, hours, mtype="sale"):
    t = (FIXED_NOW - dt.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M")
    data = sale_data(moved_at=t, rx_date=t[:10]) if mtype == "sale" else receipt_data(qty=1, moved_at=t)
    return ledger.post(con, user(con, username), 1, mtype, data)


def test_late_entry_window(con):
    opening(con, 1, 1, 50)
    mid, _ = _late(con, "sellerA", 23)
    m = ledger.get_movement(con, mid)
    assert m["is_late"] == 1 and m["created_at"] == FIXED_NOW.strftime(db.FMT) and m["moved_at"] < m["created_at"]
    with pytest.raises(LedgerError, match="24 ساعة"):
        _late(con, "sellerA", 25)
    with pytest.raises(LedgerError, match="24 ساعة"):
        _late(con, "sellerA", 25, "receipt")
    assert ledger.get_movement(con, _late(con, "pharmA", 72)[0])["is_late"] == 1
    assert ledger.get_movement(con, _late(con, "admin", 24 * 30)[0])["is_late"] == 1
    with pytest.raises(LedgerError, match="المستقبل"):
        _late(con, "admin", -1)
    assert ledger.get_movement(con, _late(con, "sellerA", 0.05)[0])["is_late"] == 0  # 3 minutes ago
    db.set_setting(con, "late_window_hours", "48")
    assert _late(con, "sellerA", 47)
    with pytest.raises(LedgerError, match="لا يمكن التسجيل بتاريخ سابق"):
        ledger.post(con, user(con, "pharmA"), 1, "disposal",
                    {"drug_id": 1, "qty": 1, "notes": "x", "moved_at": "2026-12-12T10:00"})


def test_transfer_linked_pair_conserves_stock(con):
    adm, ph = user(con, "admin"), user(con, "pharmA")
    opening(con, 1, 1, 30)
    out_id, in_id = ledger.transfer(con, ph, 1, 2, 1, "12")
    o, i = ledger.get_movement(con, out_id), ledger.get_movement(con, in_id)
    assert (o["type"], o["qty"], o["branch_id"]) == ("transfer_out", -12, 1)
    assert (i["type"], i["qty"], i["branch_id"], i["linked_id"]) == ("transfer_in", 12, 2, out_id)
    total = lambda: ledger.balance(con, 1, 1) + ledger.balance(con, 2, 1)
    assert total() == 30
    with pytest.raises(LedgerError):
        ledger.transfer(con, ph, 1, 2, 1, "19")
    with pytest.raises(LedgerError):
        ledger.transfer(con, ph, 1, 1, 1, "1")
    with pytest.raises(LedgerError, match="للمدير"):
        ledger.reverse(con, ph, out_id, "خطأ", 1)
    ledger.reverse(con, adm, in_id, "تحويل خطأ", None)  # reverses both legs
    assert ledger.balance(con, 1, 1) == 30 and ledger.balance(con, 2, 1) == 0
    assert ledger.get_movement(con, out_id)["reversed_by"] and ledger.get_movement(con, in_id)["reversed_by"]


@pytest.mark.parametrize("nid,ok", [
    (NID, True), ("30502281234567", True), ("٢٩٠٠١٠١١٢٣٤٥٦٧", True),
    ("2900101123456", False), ("19001011234567", False), ("29013011234567", False),
    ("29002301234567", False), ("33001011234567", False), ("2900101123456a", False),
])
def test_national_id_validation(nid, ok):
    if ok:
        assert len(ledger.check_national_id(nid)) == 14
    else:
        with pytest.raises(LedgerError):
            ledger.check_national_id(nid)


def test_sale_required_fields(con):
    opening(con, 1, 1, 10)
    s = user(con, "sellerA")
    for bad in [dict(national_id=""), dict(governorate=""), dict(governorate="باريس"),
                dict(customer_name=""), dict(customer_phone="0223456789"), dict(customer_phone="")]:
        with pytest.raises(LedgerError):
            ledger.post(con, s, 1, "sale", sale_data(**bad))
    mid, _ = ledger.post(con, s, 1, "sale", sale_data(customer_phone="0223456789", landline="1"))
    mid2, _ = ledger.post(con, s, 1, "sale", sale_data(customer_phone="٠١١٢٣٤٥٦٧٨٩", qty="٢"))
    m = ledger.get_movement(con, mid2)
    assert m["customer_phone"] == "01123456789" and m["qty"] == -2 and m["governorate"] == "القاهرة"
    assert ledger.balance(con, 1, 1) == 7


def test_duplicate_submission_refused(con):
    opening(con, 1, 1, 10)
    s = user(con, "sellerA")
    ledger.post(con, s, 1, "sale", sale_data(), nonce="abc")
    with pytest.raises(LedgerError, match="بالفعل"):
        ledger.post(con, s, 1, "sale", sale_data(), nonce="abc")
    assert ledger.balance(con, 1, 1) == 9


def test_concurrent_devices_cannot_oversell(app, con):
    """Two devices (separate connections/threads) race for the last 5 units."""
    import threading
    opening(con, 1, 1, 5)
    results = []

    def sell():
        c = db.connect(app.config["DATABASE"])
        try:
            ledger.post(c, user(c, "sellerA"), 1, "sale", sale_data(qty=3))
            results.append("ok")
        except LedgerError:
            results.append("refused")
        finally:
            c.close()

    threads = [threading.Thread(target=sell) for _ in range(4)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results) == ["ok", "refused", "refused", "refused"]
    assert ledger.balance(con, 1, 1) == 2


def test_dates_keep_dashes_for_python310():
    """Python 3.10's fromisoformat only accepts YYYY-MM-DD; inputs must not lose their dashes."""
    assert ledger.parse_date("2027-01-13", "x") == "2027-01-13"
    assert ledger.parse_date("٢٠٢٧-٠١-١٣", "x") == "2027-01-13"
    assert ledger.parse_date("20270113", "x") == "2027-01-13"
    assert ledger.parse_date(" ", "x") is None
