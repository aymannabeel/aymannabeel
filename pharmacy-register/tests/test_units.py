"""Pack sizes: main unit (box) / sub unit (strip); ledger in sub units."""
import io
import sqlite3

import pytest
from openpyxl import load_workbook

import ledger
from conftest import opening, raw_insert, receipt_data, sale_data, user
from ledger import LedgerError, fmt_qty

LYRICA = 3  # conftest: 3 strips per box, 7 tablets per strip, min stock 1 box


@pytest.mark.parametrize("q,spm,text", [
    (7, 3, "2 علبة + 1 شريط"), (6, 3, "2 علبة"), (1, 3, "1 شريط"), (0, 3, "0 علبة"), (5, 1, "5 علبة"),
    (-4, 3, "-(1 علبة + 1 شريط)"), (-3, 3, "-1 علبة"), (-2, 1, "-2 علبة"),
])
def test_fmt_qty(q, spm, text):
    assert fmt_qty(q, spm, "علبة", "شريط") == text


@pytest.mark.parametrize("q,spm,text,kind", [
    (-5, 3, "عجز 1 علبة + 2 شريط", "short"), (5, 3, "زيادة 1 علبة + 2 شريط", "surplus"),
    (0, 3, "مطابق", "match"), (-2, 1, "عجز 2 علبة", "short"), (3, 3, "زيادة 1 علبة", "surplus"),
])
def test_fmt_diff(q, spm, text, kind):
    assert ledger.fmt_diff(q, spm, "علبة", "شريط") == text
    assert ledger.diff_kind(q) == kind


def test_receipt_and_sales_in_sub_units(con):
    s = user(con, "sellerA")
    mid, bal = ledger.post(con, s, 1, "receipt", receipt_data(drug_id=LYRICA, qty=2, qty_sub="5"))
    m = ledger.get_movement(con, mid)
    assert bal == 6 and (m["qty"], m["entry_main"], m["entry_sub"], m["spm"]) == (6, 2, 0, 3)  # receipt: boxes only
    mid, bal = ledger.post(con, s, 1, "sale", sale_data(drug_id=LYRICA, qty=1, unit="sub"))
    m = ledger.get_movement(con, mid)
    assert bal == 5 and (m["qty"], m["entry_main"], m["entry_sub"], m["unit_sub"]) == (-1, 0, 1, "شريط")
    assert ledger.entered_text(m) == "1 شريط"
    mid, bal = ledger.post(con, s, 1, "sale", sale_data(drug_id=LYRICA, qty=1, unit="main"))
    assert bal == 2 and ledger.entered_text(ledger.get_movement(con, mid)) == "1 علبة"
    with pytest.raises(LedgerError, match=r"\(1 علبة\) أكبر من الرصيد المتاح \(2 شريط\)"):
        ledger.post(con, s, 1, "sale", sale_data(drug_id=LYRICA, qty=1, unit="main"))
    ledger.post(con, s, 1, "sale", sale_data(drug_id=LYRICA, qty="٢", unit="sub"))
    assert ledger.balance(con, 1, LYRICA) == 0
    opening(con, 1, 1, 5)
    with pytest.raises(LedgerError, match="يُصرف بـعلبة فقط"):
        ledger.post(con, s, 1, "sale", sale_data(drug_id=1, qty=1, unit="sub"))
    with pytest.raises(LedgerError, match="الوحدة"):
        ledger.post(con, s, 1, "sale", sale_data(drug_id=1, qty=1, unit="tablet"))


def test_mixed_entry_return_disposal_transfer_reversal(con):
    p, adm = user(con, "pharmA"), user(con, "admin")
    opening(con, 1, LYRICA, 4)  # 12 strips
    mid, bal = ledger.post(con, p, 1, "disposal", {"drug_id": LYRICA, "qty": "", "qty_sub": "1", "notes": "تالف"})
    assert bal == 11 and ledger.entered_text(ledger.get_movement(con, mid)) == "1 شريط"
    mid, bal = ledger.post(con, p, 1, "return", {"drug_id": LYRICA, "qty": "1", "qty_sub": "2", "customer_name": "أحمد"})
    assert bal == 16 and ledger.entered_text(ledger.get_movement(con, mid)) == "1 علبة + 2 شريط"
    with pytest.raises(LedgerError, match="أكبر من صفر"):
        ledger.post(con, p, 1, "disposal", {"drug_id": LYRICA, "qty": "0", "qty_sub": "", "notes": "x"})
    with pytest.raises(LedgerError, match="ليس له وحدة صغرى"):
        ledger.post(con, p, 1, "return", {"drug_id": 1, "qty": "1", "qty_sub": "1", "customer_name": "أحمد"})
    out_id, in_id = ledger.transfer(con, p, 1, 2, LYRICA, "1", "1")
    o, i = ledger.get_movement(con, out_id), ledger.get_movement(con, in_id)
    assert (o["qty"], i["qty"], i["entry_main"], i["entry_sub"]) == (-4, 4, 1, 1)
    assert ledger.balance(con, 1, LYRICA) == 12 and ledger.balance(con, 2, LYRICA) == 4
    ledger.reverse(con, adm, out_id, "خطأ", None)
    rev = con.execute("SELECT * FROM movements WHERE reversal_of=?", (out_id,)).fetchone()
    assert (rev["qty"], rev["entry_main"], rev["entry_sub"], rev["spm"]) == (4, 1, 1, 3)
    assert ledger.balance(con, 1, LYRICA) == 16 and ledger.balance(con, 2, LYRICA) == 0


def test_db_guards_for_pack_snapshot(con):
    opening(con, 1, LYRICA, 1)
    with pytest.raises(sqlite3.IntegrityError, match="pack size snapshot"):
        raw_insert(con, drug_id=LYRICA, qty=3, spm=2, entry_main=1, entry_sub=1)
    with pytest.raises(sqlite3.IntegrityError):  # qty must equal entry_main*spm + entry_sub
        raw_insert(con, drug_id=LYRICA, qty=4, spm=3, entry_main=1, entry_sub=0)
    with pytest.raises(sqlite3.IntegrityError):  # no sub entry for a 1-unit drug
        raw_insert(con, drug_id=1, qty=2, spm=1, entry_main=1, entry_sub=1)
    with pytest.raises(sqlite3.IntegrityError, match="pack size locked"):
        con.execute("UPDATE drugs SET sub_per_main=2 WHERE id=?", (LYRICA,))
    con.execute("UPDATE drugs SET trade_name='ليريكا 2', tabs_per_sub=14, sub_unit='شريحة' WHERE id=?", (LYRICA,))
    con.execute("UPDATE drugs SET sub_per_main=4 WHERE id=2")  # no history yet -> allowed
    assert con.execute("SELECT sub_per_main FROM drugs WHERE id=2").fetchone()[0] == 4


def test_admin_cannot_change_pack_after_movements(app, login, con):
    a = login("admin")
    form = {"id": str(LYRICA), "code": "103", "trade_name": "ليريكا", "main_unit": "علبة", "sub_unit": "شريط",
            "sub_per_main": "3", "tabs_per_sub": "14", "min_stock": "2", "active": "1"}
    a.post("/admin/drugs", form)  # no movements yet: anything goes
    assert con.execute("SELECT tabs_per_sub, min_stock FROM drugs WHERE id=?", (LYRICA,)).fetchone()[:] == (14, 2)
    opening(con, 1, LYRICA, 1)
    r = a.post("/admin/drugs", dict(form, sub_per_main="2"), follow_redirects=True)
    assert "لا يمكن تغيير عدد شريط في علبة (3)" in r.data.decode() and "أوقف هذا الصنف" in r.data.decode()
    assert con.execute("SELECT sub_per_main FROM drugs WHERE id=?", (LYRICA,)).fetchone()[0] == 3
    a.post("/admin/drugs", dict(form, trade_name="ليريكا ٧٥", tabs_per_sub="28"))
    assert con.execute("SELECT trade_name, tabs_per_sub FROM drugs WHERE id=?", (LYRICA,)).fetchone()[:] == ("ليريكا ٧٥", 28)
    assert "readonly" in a.get(f"/admin/drugs?edit={LYRICA}").data.decode()
    a.post("/admin/drugs", {"code": "104", "trade_name": "نوبين", "main_unit": "أمبول", "sub_unit": "",
                            "sub_per_main": "1", "tabs_per_sub": "1", "min_stock": "10"})
    assert con.execute("SELECT main_unit, sub_per_main FROM drugs WHERE code='104'").fetchone()[:] == ("أمبول", 1)


def test_stocktake_mixed_units(app, login, con):
    p = user(con, "pharmA")
    opening(con, 1, LYRICA, 2)
    ledger.post(con, p, 1, "sale", sale_data(drug_id=LYRICA, qty=1, unit="sub"))  # 5 strips
    with pytest.raises(LedgerError, match=r"يوجد فرق \(عجز 1 شريط\)"):
        ledger.stocktake(con, p, 1, [(LYRICA, 5, "1", "1", "")])
    st = ledger.stocktake(con, p, 1, [(LYRICA, 5, "1", "1", "شريط تالف")])
    line = con.execute("SELECT * FROM stocktake_lines WHERE stocktake_id=?", (st,)).fetchone()
    assert (line["system_qty"], line["counted_qty"], line["diff"]) == (5, 4, -1)
    adj = con.execute("SELECT * FROM movements WHERE type='adjustment'").fetchone()
    assert (adj["qty"], adj["entry_main"], adj["entry_sub"]) == (-1, 0, 1)
    with pytest.raises(LedgerError, match="غير صحيحة"):
        ledger.stocktake(con, p, 1, [(1, 0, "0", "2", "x")])  # sub count for a 1-unit drug
    c = login("pharmA")
    html = c.get("/stocktake").data.decode()
    assert f'name="count_sub_{LYRICA}"' in html and 'name="count_sub_1"' not in html
    assert "1 علبة + 1 شريط" in html  # system qty in mixed format
    r = c.post("/stocktake", {f"sys_{LYRICA}": "4", f"count_main_{LYRICA}": "1", f"count_sub_{LYRICA}": "",
                              f"reason_{LYRICA}": "عد"})
    assert r.status_code == 302 and ledger.balance(con, 1, LYRICA) == 3
    view = c.get(r.headers["Location"]).data.decode()
    assert "عجز 1 شريط" in view and 'class="dq short"' in view and "-1 شريط" not in view
    rows = [list(x) for x in load_workbook(io.BytesIO(c.get("/reports/export/stocktake").data))
            .active.iter_rows(values_only=True)]
    diffs = [(x[8], x[9]) for x in rows if x and x[5] and "يريكا" in str(x[5])]
    assert ("عجز 1 شريط", -1) in diffs  # words in the text column, the sub-unit column stays a signed number


def test_screens_show_mixed_units(app, login, con):
    s = login("sellerA")
    s.post("/ops", dict(receipt_data(drug_id=LYRICA, qty=2), op="receipt"))
    r = s.post("/sale", sale_data(drug_id=LYRICA, qty=1, unit="sub"), follow_redirects=True)
    html = r.data.decode()
    assert "تم تسجيل البيع رقم" in html and "1 شريط ليريكا" in html and "الرصيد الجديد: 1 علبة + 2 شريط" in html
    assert 'name="unit" value="sub"' in html and '"spm": 3' in html
    assert s.get(f"/api/balance?drug_id={LYRICA}").json["text"] == "1 علبة + 2 شريط"
    s.post("/sale", sale_data(drug_id=LYRICA, qty=1, unit="main"))
    stock = s.get("/stock").data.decode()
    assert "2 شريط" in stock and "علبة = 3 شريط" in stock and "شريط = 7 قرص" in stock
    row = stock[stock.index("ليريكا"):]
    assert 'qty-link low' in row[:1500]  # 2 strips <= 1 box (3 strips) -> low
    card = s.get(f"/stock/item/{LYRICA}").data.decode()
    plus, minus = '<bdi class="sgn">+</bdi>', '<bdi class="sgn">−</bdi>'  # sign isolated for RTL
    assert plus + "2 علبة" in card and minus + "1 شريط" in card and minus + "1 علبة" in card
    assert "1 علبة + 2 شريط" in card and 'class="item-sum"' in card and "الرصيد الحالي" in card
    assert 'data-label="الرصيد بعد الحركة"' in card and "mv-cards" in card
    r = s.post("/sale", sale_data(drug_id=LYRICA, qty=1, unit="main"))
    assert r.status_code == 400 and "(1 علبة) أكبر من الرصيد المتاح (2 شريط)" in r.data.decode()


def test_exports_units(app, login, con):
    p = user(con, "pharmA")
    ledger.post(con, p, 1, "receipt", receipt_data(drug_id=LYRICA, qty=2))
    ledger.post(con, p, 1, "sale", sale_data(drug_id=LYRICA, qty=1, unit="sub"))
    ledger.post(con, p, 1, "sale", sale_data(drug_id=LYRICA, qty=1, unit="main"))
    c = login("pharmA")
    rows = [list(r) for r in load_workbook(io.BytesIO(c.get("/reports/export/sales?variant=detailed").data)).active.iter_rows(values_only=True)]
    head = next(r for r in rows if r[0] == "م")
    body = [dict(zip(head, r)) for r in rows if isinstance(r[0], int)]
    assert [(b["الكمية"], b["الوحدة"], b["الكمية بالوحدة الصغرى"]) for b in body] == [(1, "شريط", 1), (1, "علبة", 3)]
    assert rows[-1][8] == 4
    rows = [list(r) for r in load_workbook(io.BytesIO(c.get("/reports/export/receipts").data)).active.iter_rows(values_only=True)]
    head = next(r for r in rows if r[0] == "م")
    b = dict(zip(head, next(r for r in rows if r[0] == 1)))
    assert (b["الكمية"], b["الوحدة"], b["الكمية بالوحدة الصغرى"]) == (2, "علبة", 6)
    ws = load_workbook(io.BytesIO(c.get(f"/reports/export/register?drug_id={LYRICA}").data)).active
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    assert any(r[0] == "العبوة" and r[1] == "3 شريط/علبة، 7 قرص/شريط" for r in rows)
    last = rows[-1]
    assert last[2] == "رصيد آخر المدة" and last[7] == "2 شريط" and last[8] == 2 and last[5] == 6 and last[6] == 4
    assert any(r[4] == "-1 شريط" and r[7] == "1 علبة + 2 شريط" and r[8] == 5 for r in rows)
    rows = [list(r) for r in load_workbook(io.BytesIO(c.get("/reports/export/stock").data)).active.iter_rows(values_only=True)]
    head = next(r for r in rows if r[0] == "كود")
    row = dict(zip(head, next(r for r in rows if r[0] == "103")))
    assert (row["وحدة صغرى في الكبرى"], row["أقراص في الوحدة الصغرى"], row["فرع أ: وحدات كبرى"],
            row["فرع أ: وحدات صغرى فرط"], row["فرع أ: الإجمالي بالوحدة الصغرى"], row["الحالة"]) == (3, 7, 0, 2, 2, "أقل من الحد")
