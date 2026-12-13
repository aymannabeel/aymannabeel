"""Inspection sales log (one branch, sales only, print-ready), reversed-row filter, transfers in the receipts log."""
import io
import urllib.parse

from openpyxl import load_workbook

import ledger
from conftest import NID, PHONE, opening, receipt_data, sale_data, user

COLS = ["م", "التاريخ", "الوقت", "اسم الصنف", "الكمية", "الوحدة", "اسم العميل", "الرقم القومي", "رقم الموبايل",
        "المحافظة", "اسم الطبيب", "تاريخ الروشتة", "البائع"]


def _setup(con):
    pa, pb, adm = user(con, "pharmA"), user(con, "pharmB"), user(con, "admin")
    opening(con, 1, 1, 20)
    opening(con, 2, 1, 20)
    ledger.post(con, pa, 1, "receipt", receipt_data(drug_id=3, qty=3))
    s_late, _ = ledger.post(con, pa, 1, "sale", sale_data(qty=2, moved_at="2026-12-13T08:00"))
    s_rev, _ = ledger.post(con, pa, 1, "sale", sale_data(qty=1, national_id="30001011234567",
                                                         customer_phone="01001234567"))
    ledger.post(con, pa, 1, "sale", sale_data(drug_id=3, qty=1, unit="sub"))
    ledger.post(con, pa, 1, "sale", sale_data(drug_id=3, qty=1, unit="main"))
    ledger.reverse(con, pa, s_rev, "خطأ في الكمية", 1)
    ledger.post(con, pb, 2, "sale", sale_data(qty=4, customer_name="عميل فرع ب"))
    ledger.post(con, pa, 1, "return", {"drug_id": "1", "qty": "1", "customer_name": "مرتجع"})
    ledger.post(con, pa, 1, "disposal", {"drug_id": "1", "qty": "1", "notes": "كسر"})
    ledger.transfer(con, adm, 1, 2, 1, "3")
    return s_rev


def _book(resp):
    assert resp.status_code == 200, resp.data[:300]
    return load_workbook(io.BytesIO(resp.data))


def _table(ws, first="م"):
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    hi = next(i for i, r in enumerate(rows) if r[0] == first)
    return rows, hi, rows[hi], [r for r in rows[hi + 1:] if isinstance(r[0], int)]


def test_inspection_variant_columns_text_cells_and_print(app, login, con):
    _setup(con)
    r = login("pharmA").get("/reports/export/sales?from=2026-12-01&to=2026-12-31")
    cd = r.headers["Content-Disposition"]
    assert "filename*=UTF-8''" in cd
    assert 'filename="sales-log-branch1_2026-12-01_2026-12-31.xlsx"' in cd
    assert urllib.parse.unquote(cd.split("filename*=UTF-8''")[1]) == "سجل_بيع_فرع_أ_2026-12-01_2026-12-31.xlsx"
    wb = _book(r)
    assert wb.sheetnames == ["سجل البيع", "تحويلات إلى الفروع", "الإجمالي"]
    ws = wb["سجل البيع"]
    rows, hi, head, body = _table(ws)
    assert head == COLS
    assert ["الفرع", "فرع أ"] in [x[:2] for x in rows[:hi]]
    # sales only, branch A only, reversed sale omitted, ordered by business time, numbered 1..n
    assert [b[0] for b in body] == [1, 2, 3]
    assert body[0][2] == "08:00" and body[0][4] == 2 and body[0][5] == "علبة"
    assert [(b[3], b[4], b[5]) for b in body[1:]] == [("ليريكا 75mg", 1, "شريط"), ("ليريكا 75mg", 1, "علبة")]
    assert all(b[6] == "أحمد علي" for b in body)            # no return / transfer / other-branch rows
    nid_cell, phone_cell = ws.cell(hi + 2, 8), ws.cell(hi + 2, 9)
    assert (nid_cell.value, phone_cell.value) == (NID, PHONE)
    assert nid_cell.data_type == "s" and phone_cell.data_type == "s" and nid_cell.number_format == "@"
    assert rows[-1][0] == "عدد عمليات البيع: 3"
    assert ws.sheet_view.rightToLeft and ws.freeze_panes == f"A{hi + 2}"
    assert ws.page_setup.orientation == "landscape" and int(ws.page_setup.paperSize) == int(ws.PAPERSIZE_A4)
    assert ws.page_setup.fitToWidth == 1 and ws.sheet_properties.pageSetUpPr.fitToPage
    assert ws.print_title_rows == f"${hi + 1}:${hi + 1}"
    assert ws.cell(hi + 2, 1).border.left.style == "thin"
    # transfers sheet: that branch's transfer-outs only
    trows, thi, thead, tbody = _table(wb["تحويلات إلى الفروع"])
    assert thead == ["م", "التاريخ", "الوقت", "اسم الصنف", "الكمية", "الوحدة", "الفرع المستلم", "المسؤول"]
    assert [b[3:] for b in tbody] == [["ترامادول 50mg", 3, "علبة", "فرع ب", "admin الاسم"]]
    assert trows[-1][0] == "عدد التحويلات: 1"
    # totals: customer sales, transfers to branches, total issued (boxes / strips / total in sub units)
    _, _, head, _ = _table(wb["الإجمالي"], "اسم الصنف")
    assert head[1:4] == ["مبيعات للعملاء: علب", "مبيعات للعملاء: شرائط", "مبيعات للعملاء: الإجمالي بالوحدة الصغرى"]
    assert head[7] == "إجمالي المنصرف: علب" and len(head) == 10
    tot = {r[0]: r[1:] for r in [list(x) for x in wb["الإجمالي"].iter_rows(values_only=True)] if r[0] in
           ("ترامادول 50mg", "ليريكا 75mg")}
    assert tot == {"ترامادول 50mg": [2, None, 2, 3, None, 3, 5, None, 5], "ليريكا 75mg": [1, 1, 4, 0, 0, 0, 1, 1, 4]}
    # reconciliation for Lyrica (no opening in branch A): receipts log − total issued = balance
    rec = _book(login("pharmA").get("/reports/export/receipts?drug_id=3")).active
    _, _, rh, rb = _table(rec)
    received = sum(dict(zip(rh, r))["الكمية بالوحدة الصغرى"] for r in rb)
    assert received - tot["ليريكا 75mg"][8] == ledger.balance(con, 1, 3) == 5


def test_reversed_rows_toggle(app, login, con):
    _setup(con)
    p = login("pharmA")
    ws = _book(p.get("/reports/export/sales?rev=1"))["سجل البيع"]
    rows, hi, head, body = _table(ws)
    assert head == COLS + ["الإلغاء"]
    assert len(body) == 4 and [b[-1] for b in body].count("ملغاة: خطأ في الكمية") == 1
    rev_row = next(b for b in body if b[-1])
    assert rev_row[7] == "30001011234567" and rev_row[8] == "01001234567"
    assert rows[-1][0].startswith("عدد عمليات البيع: 3 (بالإضافة إلى 1 عملية ملغاة")
    tot = [list(x) for x in _book(p.get("/reports/export/sales?rev=1"))["الإجمالي"].iter_rows(values_only=True)]
    assert ["ترامادول 50mg", 2, None, 2, 3, None, 3, 5, None, 5] in tot   # totals stay net in both cases
    # detailed variant follows the same switch
    _, _, dh, db_ = _table(_book(p.get("/reports/export/sales?variant=detailed"))["سجل المبيعات"])
    assert len(db_) == 3 and "رقم القيد" in dh
    _, _, _, db2 = _table(_book(p.get("/reports/export/sales?variant=detailed&rev=1"))["سجل المبيعات"])
    assert len(db2) == 4
    # on-screen list
    html = p.get("/reports?type=sale&from=2026-12-01").data.decode()
    assert "خطأ في الكمية" not in html and "<td>عكس قيد" not in html
    html = p.get("/reports?from=2026-12-01&rev=1").data.decode()
    assert "خطأ في الكمية" in html and 'name="rev" value="1" checked' in html
    # the item card always shows everything
    assert "خطأ في الكمية" in p.get("/stock/item/1").data.decode()
    details = [r[0] for r in con.execute("SELECT details FROM audit_log WHERE action='export' ORDER BY id")]
    assert "sales نسخة=inspection فرع=فرع أ" in details[0] and "القيود_الملغاة=مضمنة" in details[0]
    assert "نسخة=detailed" in details[2] and "القيود_الملغاة=مستبعدة" in details[2]


def test_one_branch_per_file(app, login, con):
    _setup(con)
    adm = login("admin")
    for url in ("/reports/export/sales?branch=all", "/reports/export/sales", "/reports/export/receipts?branch=all"):
        r = adm.get(url, follow_redirects=True)
        assert "فرع واحد في كل ملف" in r.data.decode(), url
    page = adm.get("/reports?branch=all").data.decode()
    assert "نسخة التفتيش — فرع أ" in page and "نسخة التفتيش — فرع ب" in page
    _, _, _, body = _table(_book(adm.get("/reports/export/sales?branch=2"))["سجل البيع"])
    assert [b[6] for b in body] == ["عميل فرع ب"]
    assert _book(adm.get("/reports/export/sales?branch=all&variant=detailed"))   # detailed may span branches


def test_transfers_in_receipts_log_not_in_sales(app, login, con):
    _setup(con)
    ws = _book(login("pharmB").get("/reports/export/receipts")).active
    _, _, head, body = _table(ws)
    rows = [dict(zip(head, b)) for b in body]
    assert [(r["النوع"], r["المورد"], r["رقم فاتورة الشراء (بي كونيكت)"], r["الكمية"]) for r in rows] == \
        [("تحويل وارد", "تحويل من فرع أ", None, 3)]
    _, _, head, body = _table(_book(login("pharmA").get("/reports/export/receipts")).active)
    assert [dict(zip(head, b))["النوع"] for b in body] == ["شراء"]      # transfer-out is not a receipt
    for who in ("pharmA", "pharmB"):
        for v in ("inspection", "detailed"):
            wb = _book(login(who).get(f"/reports/export/sales?variant={v}&rev=1"))
            text = str([list(r) for r in wb.active.iter_rows(values_only=True)])
            assert "تحويل" not in text
    reg = [list(r) for r in _book(login("pharmA").get("/reports/export/register?drug_id=1")).active
           .iter_rows(values_only=True)]
    assert any(r[2] == "تحويل إلى فرع ب" for r in reg)
    assert "تحويل إلى فرع ب" in login("pharmA").get("/stock/item/1").data.decode()


def test_transfer_sheet_absent_and_reversed_transfers(app, login, con):
    _setup(con)
    assert _book(login("pharmB").get("/reports/export/sales")).sheetnames == ["سجل البيع", "الإجمالي"]
    out, _ = ledger.transfer(con, user(con, "admin"), 1, 2, 3, "1", "1")
    ledger.reverse(con, user(con, "admin"), out, "تحويل بالخطأ")
    p = login("pharmA")
    _, _, _, body = _table(_book(p.get("/reports/export/sales"))["تحويلات إلى الفروع"])
    assert len(body) == 1                                             # reversed transfer hidden by default
    wb = _book(p.get("/reports/export/sales?rev=1"))
    _, _, head, body = _table(wb["تحويلات إلى الفروع"])
    assert head[-1] == "الإلغاء" and len(body) == 2
    assert [b[-1] for b in body] == [None, "ملغاة: تحويل بالخطأ"] and body[1][4] == "1 علبة + 1 شريط"
    tot = {r[0]: r[1:] for r in [list(x) for x in wb["الإجمالي"].iter_rows(values_only=True)] if r[0] == "ليريكا 75mg"}
    assert tot["ليريكا 75mg"][3:6] == [0, 0, 0]                        # reversed transfer not counted
    # receiving branch: reversed transfer-in hidden by default
    _, _, rh, rb = _table(_book(login("pharmB").get("/reports/export/receipts")).active)
    assert len(rb) == 1
    _, _, rh, rb = _table(_book(login("pharmB").get("/reports/export/receipts?rev=1")).active)
    assert len(rb) == 2
