"""Barcodes / B-Connect codes: normalisation (Python + JS parity), uniqueness, per-branch resolve,
admin routes, import, exports, page code isolation, transfer sticker reminder, additive schema."""
import io
import json
import os
import re
import shutil
import sqlite3
import subprocess

import pytest
from openpyxl import load_workbook

import barcodes
import db
import ledger
from conftest import opening, receipt_data, user

EAN = "6221023001230"          # valid EAN-13 (check digit 0)
EAN2 = "4006381333931"         # valid EAN-13
GTIN14 = "0" + EAN
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

VECTORS = [
    (" ٦٢٢١٠٢٣٠٠١٢٣٠ ", dict(text=EAN, gtin=EAN, key=EAN, expiry=None, batch=None)),
    ("]E0" + EAN, dict(text=EAN, gtin=EAN, key=EAN, expiry=None, batch=None)),
    (GTIN14, dict(text=GTIN14, gtin=GTIN14, key=EAN, expiry=None, batch=None)),
    ("]d201" + GTIN14 + "17270331" + "10LOT7\x1d21SER9",
     dict(text="01" + GTIN14 + "1727033110LOT721SER9", gtin=GTIN14, key=EAN, expiry="2027-03-31", batch="LOT7")),
    ("(01)" + GTIN14 + "(17)271100(10)AB12", dict(text="(01)" + GTIN14 + "(17)271100(10)AB12", gtin=GTIN14, key=EAN,
                                                 expiry="2027-11-30", batch="AB12")),
    ("01" + GTIN14 + "17280200" + "10X", dict(text="01" + GTIN14 + "1728020010X", gtin=GTIN14, key=EAN,
                                             expiry="2028-02-29", batch="X")),
    ("01" + GTIN14 + "17271300", dict(text="01" + GTIN14 + "17271300", gtin=GTIN14, key=EAN, expiry=None, batch=None)),
    ("01" + GTIN14, dict(text="01" + GTIN14, gtin=GTIN14, key=EAN, expiry=None, batch=None)),
    (" BC 77-1a ", dict(text="BC77-1a", gtin=None, key=None, expiry=None, batch=None)),
    ("]C1 12345", dict(text="12345", gtin=None, key=None, expiry=None, batch=None)),
    ("00012345678905", dict(text="00012345678905", gtin="00012345678905", key="12345678905", expiry=None, batch=None)),
]


@pytest.mark.parametrize("raw,expected", VECTORS)
def test_parse_scan(raw, expected):
    assert barcodes.parse_scan(raw) == expected


def test_js_parse_scan_matches_python():
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    stub = """
    global.document = {body: {dataset: {}}, querySelectorAll: () => [], querySelector: () => null,
                       getElementById: () => null};
    global.window = {addEventListener() {}};
    """
    src = open(os.path.join(ROOT, "static", "app.js"), encoding="utf-8").read()
    raws = [r for r, _ in VECTORS]
    script = stub + src + f"\nprocess.stdout.write(JSON.stringify({json.dumps(raws)}.map(window.parseScan)));"
    out = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=30, check=True).stdout
    assert json.loads(out) == [e for _, e in VECTORS]


def test_canonical_rules():
    assert barcodes.canonical("intl", GTIN14) == EAN
    assert barcodes.canonical("intl", "(01)" + GTIN14 + "(17)271100") == EAN
    with pytest.raises(ledger.LedgerError, match="رقم التحقق"):
        barcodes.canonical("intl", "6221023001235")
    with pytest.raises(ledger.LedgerError, match="أرقامًا"):
        barcodes.canonical("intl", "ABC123")
    assert barcodes.canonical("bconnect", " ]C1 bc-77 ") == "bc-77"
    assert barcodes.split_codes(f"{EAN}, {EAN2}\n123;٤٥") == [EAN, f" {EAN2}", "123", "٤٥"]


def test_uniqueness_and_cross_kind(con):
    a = user(con, "admin")
    barcodes.add_code(con, a, 1, "intl", EAN)
    with pytest.raises(ledger.LedgerError, match="ترامادول"):          # names the drug that has it
        barcodes.add_code(con, a, 2, "intl", GTIN14)                    # same GTIN in 14-digit form
    with pytest.raises(ledger.LedgerError, match="مسجل بالفعل لهذا الصنف"):
        barcodes.add_code(con, a, 1, "intl", EAN)
    # B-Connect: per branch; same value allowed in another branch, even on a different drug
    barcodes.add_code(con, a, 1, "bconnect", "7001", branch_id=1)
    barcodes.add_code(con, a, 2, "bconnect", "7001", branch_id=2)
    with pytest.raises(ledger.LedgerError, match="ترامادول.*فرع أ"):
        barcodes.add_code(con, a, 3, "bconnect", "7001", branch_id=1)
    with pytest.raises(ledger.LedgerError, match="لفرع محدد"):
        barcodes.add_code(con, a, 3, "bconnect", "7002")
    # cross-kind: a B-Connect code equal to an international code (with or without leading zeros) and vice versa
    with pytest.raises(ledger.LedgerError, match="الباركود الدولي"):
        barcodes.add_code(con, a, 3, "bconnect", "0" + EAN, branch_id=2)
    barcodes.add_code(con, a, 3, "bconnect", "00" + EAN2, branch_id=2)
    with pytest.raises(ledger.LedgerError, match="بي كونيكت في فرع ب"):
        barcodes.add_code(con, a, 1, "intl", EAN2)
    # a drug with only B-Connect codes is fully valid
    assert barcodes.resolve(con, "00" + EAN2, 2)["drug"]["id"] == 3
    # DB-level guards (bypassing barcodes.py)
    ins = "INSERT INTO drug_barcodes(drug_id, branch_id, code, kind, created_at) VALUES(?,?,?,?,'x')"
    for args in [(2, None, EAN, "intl"), (3, 1, "7001", "bconnect"), (3, 1, EAN, "bconnect"),
                 (3, 1, "x1", "intl"), (3, None, "x2", "bconnect"), (3, 9, "x3", "bconnect")]:
        with pytest.raises(sqlite3.IntegrityError):
            con.execute(ins, args)


def test_resolve_is_branch_scoped(con):
    a = user(con, "admin")
    barcodes.add_code(con, a, 1, "intl", EAN)
    barcodes.add_code(con, a, 1, "bconnect", "BC-1", branch_id=1)
    barcodes.add_code(con, a, 3, "bconnect", "BC-1", branch_id=2)
    assert barcodes.resolve(con, "BC-1", 1)["drug"]["id"] == 1
    assert barcodes.resolve(con, "BC-1", 2)["drug"]["id"] == 3
    assert barcodes.resolve(con, "BC-1", None) is None                     # all branches: intl only
    for b in (1, 2, None):
        assert barcodes.resolve(con, GTIN14, b)["drug"]["id"] == 1
        assert barcodes.resolve(con, "]E0" + EAN, b)["kind"] == "intl"
    hit = barcodes.resolve(con, "01" + GTIN14 + "17270300" + "10B7", 1)
    assert (hit["drug"]["id"], hit["scan"]["expiry"], hit["scan"]["batch"]) == (1, "2027-03-31", "B7")
    assert barcodes.resolve(con, "nothing", 1) is None


def test_api_and_page_code_isolation(app, login, con):
    a = user(con, "admin")
    barcodes.add_code(con, a, 1, "bconnect", "SA-1", branch_id=1)
    barcodes.add_code(con, a, 3, "bconnect", "SB-2", branch_id=2)
    barcodes.add_code(con, a, 1, "intl", EAN)
    s = login("sellerA")
    assert s.get("/api/barcode?code=SA-1").json["drug_id"] == 1
    r = s.get("/api/barcode?code=SB-2").json            # branch B's code scanned in branch A
    assert not r["found"] and r["msg"] == "الباركود غير مسجل لأي صنف"
    assert s.get("/api/barcode?code=SB-2&branch=2").status_code == 403
    assert s.get(f"/api/barcode?code={GTIN14}").json["drug_id"] == 1
    for url in ("/sale", "/ops?op=receipt", "/stock"):
        html = s.get(url).data.decode()
        assert "SA-1" in html and EAN in html and "SB-2" not in html, url
    html = login("pharmB").get("/stocktake").data.decode()
    assert "SB-2" in html and "SA-1" not in html
    adm = login("admin")
    assert adm.get("/api/barcode?code=SB-2&branch=2").json["drug_id"] == 3
    r = adm.get("/api/barcode?code=SB-2&branch=all").json
    assert not r["found"] and r["intl_only"]
    html = adm.get("/stock?branch=all").data.decode()
    assert "SA-1" not in html and "SB-2" not in html and "للبحث بكود بي كونيكت اختر فرعًا" in html
    html = adm.get("/sale?branch=2").data.decode()
    assert "SB-2" in html and "SA-1" not in html


def test_inactive_drug_scan_says_stopped(app, login, con):
    a = user(con, "admin")
    barcodes.add_code(con, a, 2, "intl", EAN2)
    barcodes.add_code(con, a, 2, "bconnect", "OLD-2", branch_id=2)
    con.execute("UPDATE drugs SET active=0 WHERE id=2")
    s = login("sellerA")
    r = s.get(f"/api/barcode?code={EAN2}").json
    assert r["stopped"] and "موقوف" in r["msg"]
    html = s.get("/sale").data.decode()
    stopped = json.loads(re.search(r'id="stopped-codes">(.*?)</script>', html).group(1))
    assert stopped == [{"k": "intl", "c": EAN2, "name": "بريجابالين"}]   # branch B's code not sent to branch A


def test_admin_barcode_routes(app, login, con):
    adm = login("admin")
    r = adm.post("/admin/drugs/3/barcodes", {"kind": "intl", "code": "]E0" + GTIN14}, follow_redirects=True)
    assert "تمت إضافة الباركود الدولي: " + EAN in r.data.decode()
    r = adm.post("/admin/drugs/3/barcodes", {"kind": "bconnect", "branch_id": "1", "code": "L-75"},
                 follow_redirects=True)
    assert "كود/باركود بي كونيكت: L-75" in r.data.decode()
    r = adm.post("/admin/drugs/1/barcodes", {"kind": "intl", "code": EAN}, follow_redirects=True)
    assert "مسجل بالفعل: الصنف ليريكا" in r.data.decode()
    r = adm.post("/admin/drugs/1/barcodes", {"kind": "bconnect", "branch_id": "1", "code": EAN},
                 follow_redirects=True)
    assert "مسجل بالفعل: الصنف ليريكا" in r.data.decode()
    page = adm.get("/admin/drugs?edit=3").data.decode()
    assert 'id="barcodes"' in page and "L-75" in page and "كود/باركود بي كونيكت — فرع ب" in page
    bid = con.execute("SELECT id FROM drug_barcodes WHERE code='L-75'").fetchone()[0]
    adm.post(f"/admin/barcodes/{bid}/delete")
    assert not con.execute("SELECT 1 FROM drug_barcodes WHERE code='L-75'").fetchone()
    acts = [r[0] for r in con.execute("SELECT action FROM audit_log WHERE action LIKE 'barcode_%' ORDER BY id")]
    assert acts == ["barcode_add", "barcode_add", "barcode_remove"]
    # pharmacists: international codes yes, other branches' B-Connect no (full matrix in test_pharm_master.py)
    assert login("sellerA").post("/admin/drugs/3/barcodes", {"kind": "intl", "code": EAN2}).status_code == 403
    assert login("pharmA").post("/admin/drugs/3/barcodes",
                                {"kind": "bconnect", "branch_id": "2", "code": "X-1"}).status_code == 403
    # new drug -> redirected to its barcode section
    r = adm.post("/admin/drugs", {"code": "900", "trade_name": "جديد"})
    assert r.headers["Location"].endswith("#barcodes") and "edit=" in r.headers["Location"]


def test_import_codes(app, login, con):
    adm = login("admin")
    wb = load_workbook(io.BytesIO(adm.get("/admin/drugs/template").data))
    ws = wb.active
    heads = [c.value for c in ws[1]]
    ws.delete_rows(2, 2)
    row = {h: "" for h in heads}
    row.update({"الكود": "301", "الاسم التجاري": "ليريكا جديد", "الباركود الدولي": f"{EAN}, {EAN2}",
                "كود بي كونيكت - فرع أ": "A-301", "كود بي كونيكت - فرع ب": "B-1\nB-2"})
    ws.append([row[h] for h in heads])
    row2 = {h: "" for h in heads}
    row2.update({"الكود": "302", "الاسم التجاري": "أمبول", "كود بي كونيكت - فرع ب": "A-301"})  # same value, other branch
    ws.append([row2[h] for h in heads])
    buf = io.BytesIO(); wb.save(buf)
    up = lambda b: adm.post("/admin/drugs/import", {"file": (io.BytesIO(b), "d.xlsx")},
                            content_type="multipart/form-data", follow_redirects=True).data.decode()
    assert "أكواد جديدة 6" in up(buf.getvalue())
    d = con.execute("SELECT id FROM drugs WHERE code='301'").fetchone()[0]
    got = {(r["kind"], r["branch_id"], r["code"]) for r in con.execute("SELECT * FROM drug_barcodes WHERE drug_id=?", (d,))}
    assert got == {("intl", None, EAN), ("intl", None, EAN2), ("bconnect", 1, "A-301"), ("bconnect", 2, "B-1"),
                   ("bconnect", 2, "B-2")}
    assert "أكواد جديدة 0" in up(buf.getvalue())                       # re-import never duplicates
    assert con.execute("SELECT COUNT(*) FROM drug_barcodes").fetchone()[0] == 6
    # a conflicting code rolls back the whole file
    ws.cell(3, heads.index("الباركود الدولي") + 1).value = EAN
    ws.cell(3, 2).value = "اسم لن يُحفظ"
    buf2 = io.BytesIO(); wb.save(buf2)
    html = up(buf2.getvalue())
    assert "سطر 3 (302)" in html and "مسجل بالفعل: الصنف ليريكا جديد" in html
    assert con.execute("SELECT trade_name FROM drugs WHERE code='302'").fetchone()[0] == "أمبول"
    # an invalid barcode is reported with its line
    ws.cell(3, heads.index("الباركود الدولي") + 1).value = "6221023001235"
    buf3 = io.BytesIO(); wb.save(buf3)
    assert "سطر 3: الباركود 6221023001235 غير صحيح" in up(buf3.getvalue())
    # an older template without the code columns still imports
    old = load_workbook(io.BytesIO(adm.get("/admin/drugs/template").data))
    old.active.delete_cols(11, len(heads))
    old.active.delete_rows(2, 2)
    old.active.append(["401", "قديم", "", "", "علبة", "", 1, 1, "", 0])
    buf4 = io.BytesIO(); old.save(buf4)
    assert "أصناف جديدة 1" in up(buf4.getvalue())


def test_exports_and_item_card_show_codes(app, login, con):
    a, p = user(con, "admin"), user(con, "pharmA")
    barcodes.add_code(con, a, 1, "intl", EAN)
    barcodes.add_code(con, a, 1, "bconnect", "A-101", branch_id=1)
    barcodes.add_code(con, a, 1, "bconnect", "B-101", branch_id=2)
    ledger.post(con, p, 1, "receipt", receipt_data(drug_id=1, qty=2))
    ledger.post(con, user(con, "pharmB"), 2, "receipt", receipt_data(drug_id=1, qty=1))
    adm = login("admin")
    col, got = "كود/باركود بي كونيكت (لفرع السطر)", []
    for br in (1, 2):
        rows = [list(r) for r in load_workbook(io.BytesIO(adm.get(f"/reports/export/receipts?branch={br}").data))
                .active.iter_rows(values_only=True)]
        head = next(r for r in rows if r[0] == "م")
        got += [(b["الفرع"], b[col]) for b in (dict(zip(head, r)) for r in rows if isinstance(r[0], int))]
    assert got == [("فرع أ", "A-101"), ("فرع ب", "B-101")]
    rows = [list(r) for r in load_workbook(io.BytesIO(adm.get("/reports/export/stock?branch=all").data))
            .active.iter_rows(values_only=True)]
    head = next(r for r in rows if r[0] == "كود")
    row = dict(zip(head, next(r for r in rows if r[0] == "101")))
    assert (row["الباركود الدولي"], row["كود/باركود بي كونيكت - فرع أ"], row["كود/باركود بي كونيكت - فرع ب"]) == \
        (EAN, "A-101", "B-101")
    rows = [list(r) for r in load_workbook(io.BytesIO(login("pharmA").get("/reports/export/register?drug_id=1").data))
            .active.iter_rows(values_only=True)]
    assert ["الباركود الدولي", EAN] in [r[:2] for r in rows]
    assert ["كود/باركود بي كونيكت (فرع أ)", "A-101"] in [r[:2] for r in rows]
    html = login("pharmB").get("/stock/item/1").data.decode()
    assert EAN in html and "B-101" in html and "A-101" not in html
    wb = load_workbook(io.BytesIO(adm.post("/admin/backup/excel").data))
    assert "drug_barcodes" in wb.sheetnames and wb["drug_barcodes"].max_row >= 7


def test_transfer_sticker_reminder(app, login, con):
    a = user(con, "admin")
    opening(con, 1, 1, 10)
    opening(con, 1, 2, 10)
    barcodes.add_code(con, a, 1, "bconnect", "A-101", branch_id=1)
    barcodes.add_code(con, a, 1, "bconnect", "B-101", branch_id=2)
    adm = login("admin")
    r = adm.post("/ops", {"op": "transfer", "branch_id": "1", "to_branch": "2", "drug_id": "1", "qty": "1"},
                 follow_redirects=True).data.decode()
    assert "ملصق بي كونيكت على العلب (A-101) خاص بـفرع أ" in r and "كوده في فرع ب: B-101" in r
    barcodes.add_code(con, a, 2, "bconnect", "A-102", branch_id=1)
    r = adm.post("/ops", {"op": "transfer", "branch_id": "1", "to_branch": "2", "drug_id": "2", "qty": "1"},
                 follow_redirects=True).data.decode()
    assert "لا يوجد كود بي كونيكت لهذا الصنف في فرع ب" in r
    r = adm.post("/ops", {"op": "transfer", "branch_id": "2", "to_branch": "1", "drug_id": "2", "qty": "1"},
                 follow_redirects=True).data.decode()
    assert "ملصق بي كونيكت" not in r     # no code at the source: nothing to replace


def test_schema_upgrade_is_additive(tmp_path):
    """A database without drug_barcodes (older version) gains it on init_schema; nothing else changes."""
    path = str(tmp_path / "old.sqlite3")
    con = db.connect(path)
    db.init_schema(con)
    con.executescript("DROP TRIGGER barcodes_no_cross_kind; DROP TABLE drug_barcodes;")
    con.execute("INSERT INTO branches(name) VALUES('x')")
    before = {r[0]: r[1] for r in con.execute("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE '%barcodes%'")}
    db.init_schema(con)
    after = {r[0]: r[1] for r in con.execute("SELECT name, sql FROM sqlite_master")}
    assert {k: v for k, v in after.items() if "barcodes" not in k} == before
    assert {"drug_barcodes", "ux_barcodes_intl", "ux_barcodes_bconnect", "barcodes_no_cross_kind"} <= set(after)
    assert con.execute("SELECT name FROM branches").fetchone()[0] == "x"
