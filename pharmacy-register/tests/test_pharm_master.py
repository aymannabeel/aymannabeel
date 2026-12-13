"""Pharmacists add drugs/suppliers/codes (owner-approved); everything else on master data stays admin-only."""
import datetime as dt

import db
import ledger
from conftest import receipt_data, user

NEW = {"code": "500", "trade_name": "كونكور", "ingredient": "Bisoprolol", "strength": "5mg", "main_unit": "علبة",
       "sub_unit": "شريط", "sub_per_main": "3", "tabs_per_sub": "10", "schedule": "ج", "min_stock": "2"}


def _drug(con, code):
    return con.execute("SELECT * FROM drugs WHERE code=?", (code,)).fetchone()


def _add(c, **kw):
    return c.post("/admin/drugs", dict(NEW, **kw))


def test_pharmacist_adds_drug_with_codes(app, login, con):
    p = login("pharmA")
    html = p.get("/sale").data.decode()
    assert "الأصناف والموردون" in html and "الإدارة</span>" not in html
    r = _add(p)
    d = _drug(con, "500")
    assert r.status_code == 302 and r.headers["Location"].endswith(f"edit={d['id']}#barcodes")
    assert (d["sub_per_main"], d["tabs_per_sub"], d["min_stock"], d["active"]) == (3, 10, 2, 1)
    o = con.execute("SELECT * FROM drug_origin WHERE drug_id=?", (d["id"],)).fetchone()
    assert (o["created_by"], o["branch_id"]) == (user(con, "pharmA")["id"], 1)
    assert ledger.balance(con, 1, d["id"]) == 0 and ledger.balance(con, 2, d["id"]) == 0  # zero until a receipt
    # international barcode (any drug) and own-branch B-Connect
    assert p.post(f"/admin/drugs/{d['id']}/barcodes", {"kind": "intl", "code": "6221234567891"}).status_code == 302
    assert p.post("/admin/drugs/1/barcodes", {"kind": "intl", "code": "6229876543211"}).status_code == 302
    assert p.post(f"/admin/drugs/{d['id']}/barcodes", {"kind": "bconnect", "branch_id": "1", "code": "BC-500"}).status_code == 302
    kinds = {(r["kind"], r["branch_id"]) for r in con.execute("SELECT * FROM drug_barcodes WHERE drug_id=?", (d["id"],))}
    assert kinds == {("intl", None), ("bconnect", 1)}
    # the new drug is sellable/receivable right away
    r = p.post("/ops", dict(receipt_data(drug_id=d["id"], qty=2), op="receipt"))
    assert r.status_code == 302 and ledger.balance(con, 1, d["id"]) == 6
    # audit: who and branch
    det = con.execute("SELECT details FROM audit_log WHERE action='drug_create'").fetchone()[0]
    assert "pharmA" in det and "فرع أ" in det
    assert "فرع أ" in con.execute("SELECT details FROM audit_log WHERE action='barcode_add' ORDER BY id DESC").fetchone()[0]


def test_bconnect_own_branch_only(app, login, con):
    a, p = login("admin"), login("pharmA")
    a.post("/admin/drugs/1/barcodes", {"kind": "bconnect", "branch_id": "2", "code": "B2-CODE"})
    a.post("/admin/drugs/1/barcodes", {"kind": "intl", "code": "6221111111117"})
    other = con.execute("SELECT id FROM drug_barcodes WHERE code='B2-CODE'").fetchone()[0]
    intl = con.execute("SELECT id FROM drug_barcodes WHERE kind='intl'").fetchone()[0]
    assert p.post("/admin/drugs/1/barcodes", {"kind": "bconnect", "branch_id": "2", "code": "X"}).status_code == 403
    assert p.post("/admin/drugs/1/barcodes", {"kind": "bconnect", "code": "X"}).status_code == 403  # no branch
    assert p.post(f"/admin/barcodes/{other}/delete").status_code == 403
    assert p.post(f"/admin/barcodes/{intl}/delete").status_code == 403
    assert p.post("/admin/drugs/1/barcodes", {"kind": "bconnect", "branch_id": "1", "code": "B1-CODE"}).status_code == 302
    own = con.execute("SELECT id FROM drug_barcodes WHERE code='B1-CODE'").fetchone()[0]
    assert p.post(f"/admin/barcodes/{own}/delete").status_code == 302
    assert not con.execute("SELECT 1 FROM drug_barcodes WHERE id=?", (own,)).fetchone()
    assert con.execute("SELECT COUNT(*) FROM drug_barcodes").fetchone()[0] == 2
    # pharmacists don't even see the other branch's code
    page = p.get("/admin/drugs?edit=1").data.decode()
    assert "B2-CODE" not in page and "6221111111117" in page
    assert "B2-CODE" in a.get("/admin/drugs?edit=1").data.decode()


def test_admin_only_actions_for_pharmacist_and_seller(app, login, con):
    p, s = login("pharmA"), login("sellerA")
    _add(login("admin"), code="600", trade_name="صنف المدير")
    admin_drug = _drug(con, "600")
    for url in ("/admin", "/admin/users", "/admin/branches", "/admin/settings", "/admin/backup", "/admin/audit",
                "/admin/drugs/template"):
        assert p.get(url).status_code == 403, url
    assert p.post("/admin/drugs/import", {}).status_code == 403
    assert p.post("/admin/users", {"username": "z", "full_name": "z", "password": "pass1234", "role": "seller",
                                   "branch_id": "1"}).status_code == 403
    # editing an existing drug (not theirs / with history) and (de)activating it
    for did in (1, admin_drug["id"]):
        r = p.post("/admin/drugs", dict(NEW, id=str(did), code=f"x{did}", trade_name="تغيير"))
        assert r.status_code == 403, did
    assert _drug(con, "600")["trade_name"] == "صنف المدير" and _drug(con, "101")["trade_name"] == "ترامادول"
    # seller: 403 on every master-data action
    for method, url, data in [("get", "/admin/drugs", None), ("get", "/admin/suppliers", None),
                              ("post", "/admin/drugs", NEW), ("post", "/admin/suppliers", {"name": "س"}),
                              ("post", "/admin/drugs/1/barcodes", {"kind": "intl", "code": "6223333333339"}),
                              ("post", "/admin/drugs/1/barcodes", {"kind": "bconnect", "branch_id": "1", "code": "S"}),
                              ("post", "/admin/barcodes/1/delete", {})]:
        r = s.get(url) if method == "get" else s.post(url, data)
        assert r.status_code == 403, (method, url)
    assert "الأصناف والموردون" not in s.get("/sale").data.decode()


def test_own_drug_edit_window(app, login, con):
    p, pb, a = login("pharmA"), login("pharmB"), login("admin")
    _add(p)
    d = _drug(con, "500")
    page = p.get(f"/admin/drugs?edit={d['id']}").data.decode()
    assert "تعديل صنف" in page and 'name="active"' not in page
    r = p.post("/admin/drugs", dict(NEW, id=str(d["id"]), trade_name="كونكور بلس", sub_per_main="2"))
    assert r.status_code == 302 and (_drug(con, "500")["trade_name"], _drug(con, "500")["sub_per_main"]) == ("كونكور بلس", 2)
    # cannot (de)activate even inside the window
    p.post("/admin/drugs", dict(NEW, id=str(d["id"]), trade_name="كونكور بلس", sub_per_main="2"))
    assert _drug(con, "500")["active"] == 1
    # another pharmacist cannot edit it
    assert pb.post("/admin/drugs", dict(NEW, id=str(d["id"]), trade_name="x")).status_code == 403
    assert "تعديل صنف" not in pb.get(f"/admin/drugs?edit={d['id']}").data.decode()
    # after the first movement (any branch) it is admin-only
    login("pharmB").post("/ops", dict(receipt_data(drug_id=d["id"], qty=1), op="receipt"))
    assert p.post("/admin/drugs", dict(NEW, id=str(d["id"]), trade_name="y", sub_per_main="2")).status_code == 403
    assert "تعديل صنف" not in p.get(f"/admin/drugs?edit={d['id']}").data.decode()
    # admin still can (sub_per_main locked by the existing rule)
    r = a.post("/admin/drugs", dict(NEW, id=str(d["id"]), trade_name="كونكور", sub_per_main="2", active="1"))
    assert r.status_code == 302 and _drug(con, "500")["trade_name"] == "كونكور"
    a.post("/admin/drugs", dict(NEW, id=str(d["id"]), sub_per_main="5", active="1"), follow_redirects=True)
    assert _drug(con, "500")["sub_per_main"] == 2


def test_duplicate_drug_warning_needs_confirm(app, login, con):
    p = login("pharmA")
    n = con.execute("SELECT COUNT(*) FROM drugs").fetchone()[0]
    r = _add(p, code="501", trade_name="  ترامادول ", strength="50MG")  # same as drug 101 after normalising
    html = r.data.decode()
    assert r.status_code == 200 and "يوجد صنف مفعّل بنفس الاسم التجاري والتركيز" in html and "كود 101" in html
    assert 'name="confirm_dup"' in html and 'value="501"' in html  # the typed values are kept
    assert con.execute("SELECT COUNT(*) FROM drugs").fetchone()[0] == n
    r = _add(p, code="501", trade_name="ترامادول", strength="50mg", confirm_dup="1")
    assert r.status_code == 302 and _drug(con, "501")
    assert "رغم وجود صنف" in con.execute("SELECT details FROM audit_log WHERE action='drug_create'").fetchone()[0]
    # other strength, or the existing one deactivated -> no warning
    assert _add(p, code="502", trade_name="ترامادول", strength="100mg").status_code == 302


def test_suppliers_pharmacist_and_normalised_duplicates(app, login, con):
    p, a = login("pharmA"), login("admin")
    assert p.post("/admin/suppliers", {"name": "الشركة الجديدة للأدوية", "phone": "0225551234"}).status_code == 302
    sp = con.execute("SELECT * FROM suppliers WHERE name='الشركة الجديدة للأدوية'").fetchone()
    assert sp and sp["active"] == 1
    assert "pharmA" in con.execute("SELECT details FROM audit_log WHERE action='supplier_create'").fetchone()[0]
    # Arabic-normalised duplicates are refused (fixtures have 'المتحدة' and 'ابن سينا')
    for name in ("المتحده", " إبن   سينا ", "ابن سـينا", "الشركه الجديده للادويه", "المُتحدة"):
        r = p.post("/admin/suppliers", {"name": name}, follow_redirects=True)
        assert "يوجد مورد بنفس الاسم" in r.data.decode(), name
    assert con.execute("SELECT COUNT(*) FROM suppliers").fetchone()[0] == 3
    # phone/notes edit allowed; rename and (re)activation are admin-only
    r = p.post("/admin/suppliers", {"id": str(sp["id"]), "name": sp["name"], "phone": "0225559999", "notes": "مندوب"})
    assert r.status_code == 302
    row = con.execute("SELECT * FROM suppliers WHERE id=?", (sp["id"],)).fetchone()
    assert (row["phone"], row["notes"], row["active"]) == ("0225559999", "مندوب", 1)  # no active field -> kept
    assert p.post("/admin/suppliers", {"id": str(sp["id"]), "name": "اسم جديد"}).status_code == 403
    a.post("/admin/suppliers", {"id": str(sp["id"]), "name": sp["name"]})  # admin deactivates
    assert p.post("/admin/suppliers", {"id": str(sp["id"]), "name": sp["name"], "active": "1"}).status_code == 403
    assert con.execute("SELECT active FROM suppliers WHERE id=?", (sp["id"],)).fetchone()[0] == 0
    page = p.get(f"/admin/suppliers?edit={sp['id']}").data.decode()
    assert "readonly" in page and 'name="active"' not in page
    # admin rename to a normalised duplicate is refused too
    r = a.post("/admin/suppliers", {"id": str(sp["id"]), "name": "المتحده", "active": "1"}, follow_redirects=True)
    assert "يوجد مورد بنفس الاسم" in r.data.decode()


def test_admin_review_list(app, login, con):
    p, a = login("pharmA"), login("admin")
    _add(p)
    _add(p, code="503", trade_name="قديم مضاف")
    old = (db.now() - dt.timedelta(days=40)).strftime(db.FMT)
    con.execute("UPDATE drug_origin SET created_at=? WHERE drug_id=?", (old, _drug(con, "503")["id"]))
    html = a.get("/admin/drugs").data.decode()
    assert "أضافه: pharmA الاسم — فرع أ" in html and "أضيفت حديثًا (آخر 30 يوم)" in html
    recent = a.get("/admin/drugs?recent=1").data.decode().split("<tbody>")[1]
    assert "كونكور" in recent and "قديم مضاف" not in recent and "ترامادول" not in recent
    # pharmacists see the list (read-only) but not the review tools
    ph = p.get("/admin/drugs").data.decode()
    assert "ترامادول" in ph and "أضافه:" not in ph and "أضيفت حديثًا" not in ph and "استيراد من Excel" not in ph


def test_drug_origin_table_is_ensured_at_runtime(app, login, con):
    """A database created before this feature gets the table from get_db without running init-db."""
    con.execute("DROP TABLE drug_origin")
    db._ensured.clear()
    assert login("pharmA").get("/admin/drugs").status_code == 200
    assert con.execute("SELECT name FROM sqlite_master WHERE name='drug_origin'").fetchone()
    db.init_schema(con)  # and init-db stays safe to re-run
