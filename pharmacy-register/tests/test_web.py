import base64
import io
import os
import sqlite3
import zipfile

from openpyxl import Workbook, load_workbook

import db
import ledger
from conftest import NID, PHONE, opening, receipt_data, sale_data, user

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 2000
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100


def data_url(b, mime="image/jpeg"):
    return f"data:{mime};base64," + base64.b64encode(b).decode()


def test_csrf_required(app, login, con):
    opening(con, 1, 1, 5)
    c = login("sellerA")
    r = c.c.post("/sale", data=sale_data())
    assert r.status_code == 400
    r = c.c.post("/sale", data=dict(sale_data(), csrf_token="wrong"))
    assert r.status_code == 400
    anon = app.test_client()
    assert anon.post("/login", data={"username": "admin", "password": "secret123"}).status_code == 400
    assert ledger.balance(con, 1, 1) == 5
    r = c.post("/sale", sale_data())
    assert r.status_code == 302 and ledger.balance(con, 1, 1) == 4


def test_login_and_lockout(app, login, con):
    c = login()
    for _ in range(5):
        assert c.post("/login", {"username": "sellerA", "password": "bad"}).status_code == 401
    r = c.post("/login", {"username": "sellerA", "password": "secret123"})
    assert r.status_code == 401 and "إيقاف الدخول مؤقتًا" in r.data.decode()
    actions = [r["action"] for r in con.execute("SELECT action FROM audit_log")]
    assert actions.count("login_failed") == 5 and "login_locked" in actions
    assert login("sellerB")  # other users unaffected


def test_daily_backup_on_first_login(app, login):
    login("sellerA")
    login("pharmA")
    files = os.listdir(app.config["BACKUP_DIR"])
    assert files == ["auto-2026-12-13.sqlite3"]
    snap = sqlite3.connect(os.path.join(app.config["BACKUP_DIR"], files[0]))
    assert snap.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 5


def test_role_access(app, login):
    s = login("sellerA")
    assert s.get("/sale").status_code == 200
    assert s.get("/ops?op=receipt").status_code == 200
    assert s.get("/stock").status_code == 200
    for url in ["/stocktake", "/reports", "/reports/export/sales", "/admin/drugs", "/admin/backup"]:
        assert s.get(url).status_code == 403, url
    assert s.post("/ops", {"op": "disposal", "drug_id": "1", "qty": "1", "notes": "x"}).status_code == 403
    p = login("pharmA")
    assert p.get("/stocktake").status_code == 200 and p.get("/reports").status_code == 200
    assert p.get("/admin/users").status_code == 403
    assert login().get("/sale").status_code == 302  # anonymous -> login


def test_branch_isolation(app, login, con):
    opening(con, 1, 1, 10)
    opening(con, 2, 1, 7)
    mid_b, _ = ledger.post(con, user(con, "sellerB"), 2, "sale", sale_data(customer_name="عميل ب"))
    for uname in ("sellerA", "pharmA"):
        c = login(uname)
        for url in ["/sale?branch=2", "/stock?branch=2", "/stock/item/1?branch=2", "/api/balance?drug_id=1&branch=2",
                    "/api/customer?phone=" + PHONE + "&branch=2", "/ops?branch=2"]:
            assert c.get(url).status_code == 403, (uname, url)
        assert c.post("/sale", sale_data(branch_id="2")).status_code == 403
        assert c.post("/ops", dict(receipt_data(), op="receipt", branch_id="2")).status_code == 403
        page = c.get("/stock").data.decode()
        assert "فرع ب" not in page.split("<main>")[1]
        # API without branch param uses own branch
        assert c.get("/api/balance?drug_id=1").json == {"balance": 10, "text": "10 علبة"}
        # Deliberate exception: identity fields of a customer from another branch, nothing else.
        j = c.get("/api/customer?phone=" + PHONE).json
        assert set(j) == {"found", "customer_name", "customer_phone", "national_id", "governorate", "address"}
        assert j["customer_name"] == "عميل ب"
    p = login("pharmA")
    assert "عميل ب" not in p.get("/reports?from=2026-01-01").data.decode()
    assert p.get("/reports?branch=2").status_code == 403
    p.post(f"/movements/{mid_b}/reverse", {"reason": "محاولة تلاعب"})
    assert ledger.get_movement(con, mid_b)["reversed_by"] is None
    assert ledger.balance(con, 2, 1) == 6 and ledger.balance(con, 1, 1) == 10
    # admin sees both
    a = login("admin")
    assert a.get("/sale?branch=2").status_code == 200
    assert "عميل ب" in a.get("/reports?branch=all&from=2026-01-01").data.decode()


def test_sale_flow_and_customer_suggest(app, login, con):
    opening(con, 1, 1, 10)
    c = login("sellerA")
    r = c.post("/sale", sale_data(qty="3", national_id="٢٩٠٠١٠١١٢٣٤٥٦٧", governorate="الجيزة"), follow_redirects=True)
    html = r.data.decode()
    assert "الرصيد الجديد: 7" in html and "أحمد علي" in html
    j = c.get("/api/customer?nid=" + NID).json
    assert j["found"] and j["customer_name"] == "أحمد علي" and j["governorate"] == "الجيزة"
    assert c.get("/api/customer?phone=" + PHONE).json["national_id"] == NID
    r = c.post("/sale", sale_data(qty="20"))
    assert r.status_code == 400 and "أكبر من الرصيد" in r.data.decode()
    assert 'value="20"' in r.data.decode()  # form kept after error
    r = c.post("/sale", sale_data(governorate=""))
    assert r.status_code == 400 and "اختر المحافظة" in r.data.decode()
    r = c.post("/sale", sale_data(national_id="29013011234567"))
    assert r.status_code == 400 and "الرقم القومي" in r.data.decode()
    assert ledger.balance(con, 1, 1) == 7


def test_rx_image_upload_and_isolation(app, login, con):
    opening(con, 1, 1, 10)
    up = app.config["UPLOAD_DIR"]
    a = login("sellerA")
    r = a.post("/sale", sale_data(rx_data=data_url(JPEG)))
    assert r.status_code == 302
    m = con.execute("SELECT * FROM movements WHERE type='sale'").fetchone()
    assert m["rx_image"].endswith(".jpg") and os.path.exists(os.path.join(up, m["rx_image"]))
    r = a.get(f"/rx/{m['id']}")
    assert r.status_code == 200 and r.data == JPEG and r.mimetype == "image/jpeg"
    # raw file upload (no JS) also works, PNG
    r = a.post("/sale", sale_data(rx_image=(io.BytesIO(PNG), "x.png")), content_type="multipart/form-data")
    assert r.status_code == 302
    assert login("sellerB").get(f"/rx/{m['id']}").status_code == 403
    assert login("pharmB").get(f"/rx/{m['id']}").status_code == 403
    assert login("admin").get(f"/rx/{m['id']}").status_code == 200
    assert login().get(f"/rx/{m['id']}").status_code == 302
    before = sorted(os.listdir(up))
    r = a.post("/sale", sale_data(rx_data=data_url(b"GIF89a" + b"\x00" * 50)))
    assert r.status_code == 400 and "JPG أو PNG" in r.data.decode()
    r = a.post("/sale", sale_data(rx_data=data_url(b"\xff\xd8\xff" + b"\x00" * 410 * 1024)))
    assert r.status_code == 400 and "كبير جدًا" in r.data.decode()
    r = a.post("/sale", sale_data(rx_image=(io.BytesIO(b"%PDF-1.4 hello"), "x.pdf")), content_type="multipart/form-data")
    assert r.status_code == 400
    # a sale refused for stock reasons must not leave an orphan image
    r = a.post("/sale", sale_data(qty="99", rx_data=data_url(JPEG)))
    assert r.status_code == 400 and sorted(os.listdir(up)) == before
    assert ledger.balance(con, 1, 1) == 8


def test_image_archive_and_delete(app, login, con):
    opening(con, 1, 1, 10)
    s = login("sellerA")
    s.post("/sale", sale_data(rx_data=data_url(JPEG)))
    mid = con.execute("SELECT id FROM movements WHERE type='sale'").fetchone()[0]
    a = login("admin")
    r = a.post("/admin/images/delete", {"before": "2027-01-01", "confirm": "حذف"}, follow_redirects=True)
    assert "تم حذف 0" in r.data.decode()  # not archived yet -> kept
    r = a.post("/admin/images/archive", {"from": "2026-12-01", "to": "2026-12-31"})
    names = zipfile.ZipFile(io.BytesIO(r.data)).namelist()
    assert names == [f"{mid:06d}_2026-12-13_فرع أ.jpg"]
    assert a.post("/admin/images/delete", {"before": "2027-01-01", "confirm": "نعم"}).status_code == 302
    assert os.listdir(app.config["UPLOAD_DIR"])  # wrong confirmation word: nothing deleted
    a.post("/admin/images/delete", {"before": "2027-01-01", "confirm": "حذف"})
    assert os.listdir(app.config["UPLOAD_DIR"]) == []
    st = con.execute("SELECT * FROM rx_image_status WHERE movement_id=?", (mid,)).fetchone()
    assert st["archived_at"] and st["deleted_at"]
    assert con.execute("SELECT rx_image FROM movements WHERE id=?", (mid,)).fetchone()[0]  # row unchanged
    assert s.get(f"/rx/{mid}").status_code == 404
    assert a.get("/admin/backup").status_code == 200
    acts = [r[0] for r in con.execute("SELECT action FROM audit_log")]
    assert "rx_archive" in acts and "rx_delete" in acts


def _sheet_rows(data, title=None):
    wb = load_workbook(io.BytesIO(data))
    ws = wb[title] if title else wb.worksheets[0]
    assert ws.sheet_view.rightToLeft
    return ws, [list(r) for r in ws.iter_rows(values_only=True)]


def test_excel_exports(app, login, con):
    ph = user(con, "pharmA")
    opening(con, 1, 1, 20)
    ledger.post(con, ph, 1, "receipt", receipt_data(qty=5, invoice_no="BC-77", batch_no="B1",
                                                    expiry_date="2027-01-10"))
    s1, _ = ledger.post(con, ph, 1, "sale", sale_data(qty=2, doctor_name="د. سامي"), rx_image="abc.jpg")
    s2, _ = ledger.post(con, ph, 1, "sale", sale_data(qty=1, moved_at="2026-12-13T08:00"))
    ledger.reverse(con, ph, s1, "خطأ", 1)
    ledger.stocktake(con, ph, 1, [(1, 24, "23", "", "كسر")])
    opening(con, 2, 2, 4)
    p = login("pharmA")
    r = p.get("/reports/export/sales?from=2026-12-01&to=2026-12-31&variant=detailed&rev=1")
    assert r.status_code == 200
    ws, rows = _sheet_rows(r.data)
    head_i = next(i for i, row in enumerate(rows) if row[0] == "م")
    head = rows[head_i]
    for col in ["اسم الصنف", "الرقم القومي", "المحافظة", "صورة روشتة", "تسجيل متأخر", "ملغاة (معكوسة)"]:
        assert col in head
    data = [dict(zip(head, row)) for row in rows[head_i + 1:] if isinstance(row[0], int)]
    assert len(data) == 2
    assert data[0]["الوقت"] == "08:00" and data[0]["تسجيل متأخر"] == "نعم"  # ordered by business time
    first = data[1]
    assert first["الكمية"] == 2 and first["الرقم القومي"] == NID and first["ملغاة (معكوسة)"] == "نعم"
    assert first["صورة روشتة"] == "نعم" and data[0]["صورة روشتة"] == "لا" and first["الطبيب"] == "د. سامي"
    assert ws.freeze_panes == f"A{head_i + 2}"
    assert first["الوحدة"] == "علبة" and first["الكمية بالوحدة الصغرى"] == 2
    assert rows[-1][8] == 1  # total (sub units) excludes reversed sale

    r = p.get("/reports/export/register?from=2026-12-01&to=2026-12-31&drug_id=1")
    ws, rows = _sheet_rows(r.data)
    assert rows[-1][2] == "رصيد آخر المدة" and rows[-1][8] == ledger.balance(con, 1, 1) == 23
    assert rows[-1][7] == "23 علبة"
    assert any(r[2] == "تسوية جرد" and r[6] == 1 and r[4] == "-1 علبة" for r in rows)

    r = p.get("/reports/export/stock")
    ws, rows = _sheet_rows(r.data)
    assert ["101", "ترامادول"] == rows[next(i for i, x in enumerate(rows) if x[0] == "101")][:2]
    assert "فرع ب" not in str(rows)  # pharmacist export pinned to own branch

    r = p.get("/reports/export/stocktake")
    ws, rows = _sheet_rows(r.data)
    assert any(r[5] == "ترامادول" and r[8] == "عجز 1 علبة" and r[9] == -1 and r[10] == "كسر" for r in rows)

    a = login("admin")
    ws, rows = _sheet_rows(a.get("/reports/export/stock?branch=all").data)
    hdr = next(x for x in rows if x[0] == "كود")
    assert "فرع أ: وحدات كبرى" in hdr and "فرع ب: الإجمالي بالوحدة الصغرى" in hdr and "الإجمالي: وحدات كبرى" in hdr
    wb = load_workbook(io.BytesIO(a.post("/admin/backup/excel").data))
    assert {"movements", "audit_log", "users"} <= set(wb.sheetnames)
    assert "password_hash" not in str([c.value for c in wb["users"][5]])
    assert con.execute("SELECT COUNT(*) FROM audit_log WHERE action='export'").fetchone()[0] == 5


def test_backup_download(app, login, con, tmp_path):
    a = login("admin")
    assert "لم يتم تنزيل أي نسخة" in a.get("/stock").data.decode()
    r = a.post("/admin/backup/db")
    assert r.status_code == 200 and "pharmacy-backup-2026-12-13" in r.headers["Content-Disposition"]
    p = tmp_path / "b.sqlite3"
    p.write_bytes(r.data)
    assert sqlite3.connect(p).execute("SELECT COUNT(*) FROM drugs").fetchone()[0] == 3
    assert db.get_setting(con, "last_backup_download").startswith("2026-12-13")
    assert "آخر نسخة احتياطية تم تنزيلها منذ 0 يوم" in a.get("/stock").data.decode()


def test_hosting_reminder(app, login, con):
    db.set_setting(con, "hosting_expiry_date", "2026-12-17")
    p = login("pharmA")
    assert "الاستضافة تنتهي خلال 4 يوم" in p.get("/sale").data.decode()
    assert "الاستضافة" not in login("sellerA").get("/sale").data.decode()
    p.post("/hosting/renewed")
    assert db.get_setting(con, "hosting_expiry_date") == "2027-01-13"
    assert "الاستضافة تنتهي" not in p.get("/sale").data.decode()
    db.set_setting(con, "hosting_expiry_date", "2026-12-14")
    db.set_setting(con, "hosting_reminder_enabled", "0")
    assert "الاستضافة تنتهي" not in p.get("/sale").data.decode()


def test_drug_import(app, login, con):
    a = login("admin")
    wb = load_workbook(io.BytesIO(a.get("/admin/drugs/template").data))
    ws = wb.active
    heads = [c.value for c in ws[1]]
    assert heads[4:8] == ["الوحدة الكبرى", "الوحدة الصغرى", "عدد الوحدات الصغرى في الكبرى",
                          "عدد الأقراص في الوحدة الصغرى"]
    assert heads[10:] == ["الباركود الدولي",
                          "رصيد افتتاحي بالوحدة الكبرى - فرع أ", "رصيد افتتاحي بالوحدة الصغرى - فرع أ", "كود بي كونيكت - فرع أ",
                          "رصيد افتتاحي بالوحدة الكبرى - فرع ب", "رصيد افتتاحي بالوحدة الصغرى - فرع ب", "كود بي كونيكت - فرع ب"]
    ws.delete_rows(2, 2)
    ws.append(["201", "كلونازيبام", "Clonazepam", "2mg", "علبة", "شريط", 3, 10, "جدول 2", 3, "", 5, 1, "", 0, 0, ""])
    ws.append([102, "بريجابالين معدل", "Pregabalin", "150mg", "أمبول", "", 1, 1, "", 2, "", 0, 0, "", 9, 0, ""])
    buf = io.BytesIO()
    wb.save(buf)
    r = a.post("/admin/drugs/import", {"file": (io.BytesIO(buf.getvalue()), "d.xlsx")},
               content_type="multipart/form-data", follow_redirects=True)
    assert "أصناف جديدة 1، محدّثة 1، أرصدة افتتاحية 2" in r.data.decode()
    d = con.execute("SELECT * FROM drugs WHERE code='201'").fetchone()
    assert (d["main_unit"], d["sub_unit"], d["sub_per_main"], d["tabs_per_sub"], d["min_stock"]) == ("علبة", "شريط", 3, 10, 3)
    assert ledger.balance(con, 1, d["id"]) == 5 * 3 + 1 and ledger.balance(con, 2, 2) == 9
    op = con.execute("SELECT * FROM movements WHERE drug_id=? AND type='opening'", (d["id"],)).fetchone()
    assert (op["entry_main"], op["entry_sub"], op["spm"]) == (5, 1, 3)
    assert con.execute("SELECT trade_name, main_unit FROM drugs WHERE code='102'").fetchone()[:] == ("بريجابالين معدل", "أمبول")
    # re-import does not double the opening balance
    a.post("/admin/drugs/import", {"file": (io.BytesIO(buf.getvalue()), "d.xlsx")}, content_type="multipart/form-data")
    assert ledger.balance(con, 1, d["id"]) == 16
    # changing the pack size of a drug with movements is refused, whole file rolled back
    ws.cell(2, 7).value = 2
    ws.cell(2, 2).value = "اسم جديد"
    buf3 = io.BytesIO()
    wb.save(buf3)
    r = a.post("/admin/drugs/import", {"file": (io.BytesIO(buf3.getvalue()), "d.xlsx")},
               content_type="multipart/form-data", follow_redirects=True)
    assert "أوقف الصنف وأنشئ صنفًا جديدًا" in r.data.decode()
    assert con.execute("SELECT trade_name, sub_per_main FROM drugs WHERE code='201'").fetchone()[:] == ("كلونازيبام", 3)
    # a sub-unit opening for a drug without sub unit is refused
    ws.cell(2, 7).value = 3
    ws.cell(3, 16).value = 2
    buf4 = io.BytesIO()
    wb.save(buf4)
    r = a.post("/admin/drugs/import", {"file": (io.BytesIO(buf4.getvalue()), "d.xlsx")},
               content_type="multipart/form-data", follow_redirects=True)
    assert "ليس له وحدة صغرى" in r.data.decode()
    bad = Workbook()
    bad.active.append(["x", "y"])
    buf2 = io.BytesIO()
    bad.save(buf2)
    r = a.post("/admin/drugs/import", {"file": (io.BytesIO(buf2.getvalue()), "d.xlsx")},
               content_type="multipart/form-data", follow_redirects=True)
    assert "لا تطابق القالب" in r.data.decode()


def test_stocktake_and_transfer_routes(app, login, con):
    opening(con, 1, 1, 10)
    p = login("pharmA")
    r = p.post("/stocktake", {"count_main_1": "9", "sys_1": "10", "reason_1": ""})
    assert r.status_code == 400 and "السبب" in r.data.decode()
    r = p.post("/stocktake", {"count_main_1": "9", "sys_1": "10", "reason_1": "كسر", "count_main_2": "", "sys_2": "0"})
    assert r.status_code == 302 and ledger.balance(con, 1, 1) == 9
    st_id = int(r.headers["Location"].rsplit("/", 1)[1])
    assert login("pharmB").get(f"/stocktakes/{st_id}").status_code == 403
    assert login("pharmB").get(f"/reports/export/stocktake?stocktake_id={st_id}").status_code == 403
    r = p.post("/ops", {"op": "transfer", "drug_id": "1", "qty": "4", "to_branch": "2"})
    assert r.status_code == 302 and ledger.balance(con, 2, 1) == 4 and ledger.balance(con, 1, 1) == 5


def test_admin_user_management(app, login, con):
    a = login("admin")
    a.post("/admin/users", {"username": "newS", "full_name": "بائع جديد", "password": "pass1234",
                            "role": "seller", "branch_id": "2"})
    u = user(con, "newS")
    assert u["branch_id"] == 2
    c = app.test_client()
    c.get("/login")
    with c.session_transaction() as s:
        tok = s["csrf"]
    assert c.post("/login", data={"username": "newS", "password": "pass1234", "csrf_token": tok}).status_code == 302
    assert c.get("/sale").status_code == 200
    a.post(f"/admin/users/{u['id']}/password", {"password": "other999"})
    assert c.get("/sale").status_code == 302  # old session invalidated by password reset
    r = a.post("/admin/users", {"username": "x", "full_name": "x", "password": "pass1234", "role": "seller"},
               follow_redirects=True)
    assert "اختر الفرع" in r.data.decode()


def test_uploads_backup_zip(app, login, con):
    opening(con, 1, 1, 5)
    login("sellerA").post("/sale", sale_data(rx_data=data_url(JPEG)))
    name = con.execute("SELECT rx_image FROM movements WHERE type='sale'").fetchone()[0]
    r = login("admin").post("/admin/backup/images")
    z = zipfile.ZipFile(io.BytesIO(r.data))
    assert z.namelist() == [name] and z.read(name) == JPEG
    assert con.execute("SELECT COUNT(*) FROM rx_image_status").fetchone()[0] == 0  # not marked archived
