"""Prescription doctor/date rules, suppliers master, purchase invoice numbers, receipts log."""
import io
import sqlite3

import pytest
from openpyxl import load_workbook

import db
import ledger
from conftest import opening, raw_insert, receipt_data, sale_data, user
from ledger import LedgerError


# ---------- prescription ----------
def test_doctor_and_rx_date_required(con):
    opening(con, 1, 1, 10)
    s = user(con, "sellerA")
    with pytest.raises(LedgerError, match="اسم الطبيب"):
        ledger.post(con, s, 1, "sale", sale_data(doctor_name=""))
    with pytest.raises(LedgerError, match="تاريخ الروشتة مطلوب"):
        ledger.post(con, s, 1, "sale", sale_data(rx_date=""))
    with pytest.raises(LedgerError, match="غير صحيح"):
        ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-13-40"))
    mid, _ = ledger.post(con, s, 1, "sale", sale_data(doctor_name="د. منى", rx_date="٢٠٢٦-١٢-١٣"))
    m = ledger.get_movement(con, mid)
    assert (m["doctor_name"], m["rx_date"]) == ("د. منى", "2026-12-13")
    # schema backstop
    with pytest.raises(sqlite3.IntegrityError):
        raw_insert(con, type="sale", qty=-1)


def test_rx_date_rules(con):
    opening(con, 1, 1, 50)
    db.set_setting(con, "rx_max_age_days", "5")  # the limit is off by default; switch it on for this test
    s, p = user(con, "sellerA"), user(con, "pharmA")
    with pytest.raises(LedgerError, match="في المستقبل"):
        ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-12-14"))
    # late sale yesterday with a prescription dated today -> after the sale
    with pytest.raises(LedgerError, match="بعد تاريخ البيع"):
        ledger.post(con, s, 1, "sale", sale_data(moved_at="2026-12-12T20:00", rx_date="2026-12-13"))
    ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-12-08"))  # exactly 5 days: allowed
    with pytest.raises(LedgerError, match="الروشتة قديمة: عمرها 6 يوم والحد الأقصى المسموح 5"):
        ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-12-07"))
    # age is measured from the sale's business date, not from today
    ledger.post(con, p, 1, "sale", sale_data(moved_at="2026-12-05T10:00", rx_date="2026-12-01"))
    db.set_setting(con, "rx_max_age_days", "0")  # no limit
    ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-01-01"))
    db.set_setting(con, "rx_max_age_days", "10")
    ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-12-03"))
    with pytest.raises(LedgerError, match="10"):
        ledger.post(con, s, 1, "sale", sale_data(rx_date="2026-12-02"))


def test_sale_screen_doctor_datalist_per_branch(app, login, con):
    opening(con, 1, 1, 10)
    opening(con, 2, 1, 10)
    ledger.post(con, user(con, "sellerA"), 1, "sale", sale_data(doctor_name="د. عادل فرع أ"))
    ledger.post(con, user(con, "sellerB"), 2, "sale", sale_data(doctor_name="د. باسم فرع ب"))
    html = login("sellerA").get("/sale").data.decode()
    assert '<option value="د. عادل فرع أ">' in html and "د. باسم فرع ب" not in html
    assert 'name="doctor_name" required' in html and 'name="rx_date" type="date" required' in html
    db.set_setting(con, "rx_max_age_days", "5")
    r = login("sellerA").post("/sale", sale_data(rx_date="2026-11-01"))
    assert r.status_code == 400 and "الروشتة قديمة" in r.data.decode()


def test_rx_columns_in_report_and_sales_log(app, login, con):
    opening(con, 1, 1, 10)
    ledger.post(con, user(con, "sellerA"), 1, "sale", sale_data(doctor_name="د. هالة", rx_date="2026-12-10"))
    p = login("pharmA")
    html = p.get("/reports?from=2026-12-01").data.decode()
    assert "<th>الطبيب</th><th>تاريخ الروشتة</th>" in html and "د. هالة" in html and "2026-12-10" in html
    rows = [list(r) for r in load_workbook(io.BytesIO(p.get("/reports/export/sales?variant=detailed").data)).active.iter_rows(values_only=True)]
    head = next(r for r in rows if r[0] == "م")
    row = dict(zip(head, next(r for r in rows if r[0] == 1)))
    assert row["الطبيب"] == "د. هالة" and row["تاريخ الروشتة"] == "2026-12-10"


def test_rx_age_setting_saved_by_admin(app, login, con):
    a = login("admin")
    a.post("/admin/settings", {"pharmacy_name": "x", "late_window_hours": "24", "rx_max_age_days": "٧",
                               "hosting_reminder_days": "7"})
    assert db.get_setting(con, "rx_max_age_days") == "7"
    assert "أقصى عمر للروشتة بالأيام" in a.get("/admin/settings").data.decode()


# ---------- suppliers master ----------
def test_suppliers_admin(app, login, con):
    a = login("admin")
    a.post("/admin/suppliers", {"name": "فارما أوفر سيز", "phone": "٠١٠٠٠٠٠٠٠٠٠", "notes": "توريد أسبوعي"})
    sid = con.execute("SELECT id FROM suppliers WHERE name='فارما أوفر سيز'").fetchone()[0]
    assert con.execute("SELECT phone FROM suppliers WHERE id=?", (sid,)).fetchone()[0] == "01000000000"
    r = a.post("/admin/suppliers", {"name": "فارما أوفر سيز"}, follow_redirects=True)
    assert "يوجد مورد بنفس الاسم" in r.data.decode()
    a.post("/admin/suppliers", {"id": str(sid), "name": "فارما أوفر سيز", "phone": "", "notes": ""})  # no 'active' -> off
    assert con.execute("SELECT active FROM suppliers WHERE id=?", (sid,)).fetchone()[0] == 0
    assert con.execute("SELECT COUNT(*) FROM suppliers").fetchone()[0] == 3  # never deleted
    acts = [r[0] for r in con.execute("SELECT action FROM audit_log")]
    assert "supplier_create" in acts and "supplier_update" in acts
    assert login("sellerA").get("/admin/suppliers").status_code == 403
    assert login("sellerA").post("/admin/suppliers", {"name": "x"}).status_code == 403
    assert login("pharmA").post("/admin/suppliers", {"id": str(sid), "name": "اسم آخر"}).status_code == 403
    wb = load_workbook(io.BytesIO(a.post("/admin/backup/excel").data))
    assert "suppliers" in wb.sheetnames and any(c.value == "فارما أوفر سيز" for row in wb["suppliers"] for c in row)
    # deactivated supplier is not offered and cannot be used
    assert "فارما أوفر سيز" not in login("sellerA").get("/ops?op=receipt").data.decode()
    with pytest.raises(LedgerError, match="المورد غير موجود أو غير مفعّل"):
        ledger.post(con, user(con, "sellerA"), 1, "receipt", receipt_data(supplier_id=sid))


def test_receipt_screen_without_suppliers(app, login, con):
    con.execute("DELETE FROM suppliers")
    html = login("admin").get("/ops?op=receipt").data.decode()
    assert "لا يوجد موردون مسجلون بعد" in html and "/admin/suppliers" in html
    html = login("sellerA").get("/ops?op=receipt").data.decode()
    assert "اطلب من المدير إضافة الموردين" in html and "/admin/suppliers" not in html


def test_receipt_screen_remembers_last_supplier(app, login, con):
    ledger.post(con, user(con, "sellerA"), 1, "receipt", receipt_data(supplier_id=2))
    html = login("sellerA").get("/ops?op=receipt").data.decode()
    assert '<option value="2" selected>ابن سينا</option>' in html


# ---------- purchase invoice ----------
def test_receipt_requires_supplier_and_invoice(con):
    s = user(con, "sellerA")
    with pytest.raises(LedgerError, match="اختر المورد"):
        ledger.post(con, s, 1, "receipt", receipt_data(supplier_id=""))
    with pytest.raises(LedgerError, match="بي كونيكت"):
        ledger.post(con, s, 1, "receipt", receipt_data(invoice_no="   "))
    with pytest.raises(LedgerError, match="المورد غير موجود"):
        ledger.post(con, s, 1, "receipt", receipt_data(supplier_id=99))
    mid, _ = ledger.post(con, s, 1, "receipt", receipt_data(invoice_no="  ٤٥٦-BC  "))
    m = ledger.get_movement(con, mid)
    assert m["invoice_no"] == "456-BC" and m["supplier_id"] == 1
    with pytest.raises(sqlite3.IntegrityError):  # schema backstop
        raw_insert(con, type="receipt", qty=1)


def test_duplicate_invoice_refused_unless_reversed(con):
    s, p = user(con, "sellerA"), user(con, "pharmA")
    first, _ = ledger.post(con, s, 1, "receipt", receipt_data(invoice_no="7788"))
    with pytest.raises(LedgerError, match=f"حركة رقم {first}"):
        ledger.post(con, s, 1, "receipt", receipt_data(invoice_no="٧٧٨٨", qty=9))
    # different drug, supplier or branch on the same invoice number are fine
    ledger.post(con, s, 1, "receipt", receipt_data(drug_id=2, invoice_no="7788"))
    ledger.post(con, s, 1, "receipt", receipt_data(supplier_id=2, invoice_no="7788"))
    ledger.post(con, user(con, "sellerB"), 2, "receipt", receipt_data(invoice_no="7788"))
    ledger.reverse(con, p, first, "كمية خطأ", 1)
    ledger.post(con, s, 1, "receipt", receipt_data(invoice_no="7788", qty=4))
    assert ledger.balance(con, 1, 1) == 5 + 4  # supplier-2 receipt + re-entered one


def test_receipt_route_and_reports(app, login, con):
    s = login("sellerA")
    r = s.post("/ops", dict(receipt_data(qty=12, invoice_no="BC-9001", batch_no="L1", expiry_date="2027-05-01"),
                            op="receipt"))
    assert r.status_code == 302
    r = s.post("/ops", dict(receipt_data(qty=1, invoice_no="BC-9001"), op="receipt"))
    assert r.status_code == 400 and "حركة رقم" in r.data.decode()
    ledger.post(con, user(con, "sellerA"), 1, "receipt", receipt_data(supplier_id=2, invoice_no="X-1"))
    ledger.post(con, user(con, "sellerB"), 2, "receipt", receipt_data(invoice_no="BC-9001-B"))
    p = login("pharmA")
    html = p.get("/reports?invoice=9001").data.decode()
    assert "BC-9001" in html and "X-1" not in html and "BC-9001-B" not in html  # own branch only
    html = p.get("/reports?supplier_id=2").data.decode()
    assert "X-1" in html and "BC-9001" not in html
    assert "المتحدة" in p.get("/stock/item/1").data.decode()  # supplier name on item card
    reg = [list(r) for r in load_workbook(io.BytesIO(p.get("/reports/export/register?drug_id=1").data)).active.iter_rows(values_only=True)]
    assert any(r[3] and "المتحدة" in r[3] and "BC-9001" in r[3] for r in reg)

    data = p.get("/reports/export/receipts?supplier_id=1").data
    ws = load_workbook(io.BytesIO(data)).active
    assert ws.sheet_view.rightToLeft
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    head = next(r for r in rows if r[0] == "م")
    for col in ["م", "التاريخ", "كود الصنف", "اسم الصنف", "الكمية", "المورد", "رقم فاتورة الشراء (بي كونيكت)",
                "رقم التشغيلة", "تاريخ الصلاحية", "استلم بواسطة", "تسجيل متأخر", "ملغاة (معكوسة)"]:
        assert col in head
    body = [dict(zip(head, r)) for r in rows if isinstance(r[0], int)]
    assert len(body) == 1
    b = body[0]
    assert (b["المورد"], b["رقم فاتورة الشراء (بي كونيكت)"], b["الكمية"], b["رقم التشغيلة"], b["تاريخ الصلاحية"]) == \
        ("المتحدة", "BC-9001", 12, "L1", "2027-05-01")
    assert login("sellerA").get("/reports/export/receipts").status_code == 403


def test_rx_age_open_by_default(con):
    opening(con, 1, 1, 10)
    assert db.get_setting(con, "rx_max_age_days") == "0"
    ledger.post(con, user(con, "sellerA"), 1, "sale", sale_data(rx_date="2025-01-01"))  # very old: accepted


def test_drug_number_generated_when_blank(login, con):
    top = max(int(r[0]) for r in con.execute("SELECT code FROM drugs") if r[0].isdigit())
    c = login("admin")
    for name in ("صنف تلقائي أ", "صنف تلقائي ب"):
        assert c.post("/admin/drugs", {"trade_name": name, "sub_per_main": "1", "tabs_per_sub": "1"}).status_code == 302
    codes = [r[0] for r in con.execute("SELECT code FROM drugs WHERE trade_name LIKE 'صنف تلقائي%' ORDER BY id")]
    assert codes == [str(top + 1), str(top + 2)]
