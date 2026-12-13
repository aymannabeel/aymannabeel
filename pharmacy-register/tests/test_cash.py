"""«الخزينة»: drawer counts vs B-Connect — roles/isolation, server-side totals, tolerance, reasons,
immutability, voids, report totals, Excel, lazy table creation."""
import datetime as dt
import io
import sqlite3

import pytest
from openpyxl import load_workbook

import cash
import db
from conftest import FIXED_NOW, user
from ledger import LedgerError


def count_data(**kw):
    d = {"shift": "receive", "n200": "5", "n100": "2", "n50": "1", "coins": "3.5", "bconnect": "1253.50"}
    d.update(kw)
    return d


def post_count(client, **kw):
    return client.post("/cash", count_data(**kw))


def rows(con):
    return con.execute("SELECT * FROM cash_counts ORDER BY id").fetchall()


# ---------- parsing / arithmetic ----------
@pytest.mark.parametrize("raw,p", [("0", 0), ("10", 1000), ("35.5", 3550), ("35.50", 3550), ("0.05", 5),
                                   ("1,250.75", 125075), ("١٢٥٠٫٥", 125050), ("٣٥٫٠٥", 3505), (" 7 ", 700)])
def test_parse_money(raw, p):
    assert cash.parse_money(raw, "x") == p


@pytest.mark.parametrize("raw", ["-5", "1.234", "abc", "1.2.3", "5-", "1e3"])
def test_parse_money_rejects(raw):
    with pytest.raises(LedgerError):
        cash.parse_money(raw, "x")


def test_egp_and_wording():
    assert cash.egp(3550) == "35.50" and cash.egp(1000) == "10" and cash.egp(-5) == "-0.05"
    assert cash.diff_text(0, "match") == "مطابق"
    assert cash.diff_text(-3550, "short") == "عجز 35.50 جنيه"
    assert cash.diff_text(1000, "surplus") == "زيادة 10 جنيه"


# ---------- recording ----------
def test_matching_count_with_denominations(login, con):
    r = post_count(login("sellerA"))
    assert r.status_code == 302 and "/cash?done=" in r.headers["Location"]
    c = rows(con)[0]
    assert (c["counted"], c["bconnect"], c["diff"], c["result"]) == (125350, 125350, 0, "match")
    assert c["branch_id"] == 1 and c["created_by"] == user(con, "sellerA")["id"]
    assert c["counted_at"] == FIXED_NOW.strftime(db.FMT) and c["reason"] == ""
    assert '"200": 5' in c["denominations"] and '"coins": 350' in c["denominations"]
    page = login("sellerA").get(r.headers["Location"]).data.decode()
    assert "مطابق" in page and "تم الحفظ" in page


def test_tampered_client_total_ignored(login, con):
    post_count(login("sellerA"), total="999999", counted="999999", n200="1", n100="", n50="", coins="",
               bconnect="200")
    c = rows(con)[0]
    assert c["counted"] == 20000 and c["result"] == "match"


def test_direct_total_and_arabic_digits(login, con):
    post_count(login("sellerA"), direct="1", direct_total="١٠١٠٫٢٥", n200="9", bconnect="1000.25", reason_choice="فكة")
    c = rows(con)[0]
    assert c["counted"] == 101025 and c["denominations"] == "" and c["diff"] == 1000
    assert c["result"] == "surplus" and c["reason"] == "فكة"


def test_nothing_counted_rejected(login, con):
    r = post_count(login("sellerA"), n200="", n100="", n50="", coins="")
    assert r.status_code == 400 and not rows(con)


def test_bconnect_required(login, con):
    r = post_count(login("sellerA"), bconnect="")
    assert r.status_code == 400 and "بي كونيكت" in r.data.decode() and not rows(con)


def test_reason_required_on_difference(login, con):
    s = login("sellerA")
    r = post_count(s, bconnect="1289")
    assert r.status_code == 400 and "اختر السبب" in r.data.decode() and not rows(con)
    r = post_count(s, bconnect="1289", reason_choice="سبب مخترع")
    assert r.status_code == 400 and not rows(con)
    r = post_count(s, bconnect="1289", reason_choice="أخرى")
    assert r.status_code == 400 and not rows(con)
    r = post_count(s, bconnect="1289", reason_choice="غير معروف")
    assert r.status_code == 302
    c = rows(con)[0]
    assert (c["diff"], c["result"], c["reason"]) == (-3550, "short", "غير معروف")
    assert "عجز 35.50 جنيه" in s.get(r.headers["Location"]).data.decode()
    post_count(s, bconnect="1200", reason_choice="أخرى", reason_text="سلفة للعامل")
    assert rows(con)[1]["reason"] == "أخرى — سلفة للعامل"


def test_tolerance_setting(login, con):
    a = login("admin")
    a.post("/admin/settings", {"pharmacy_name": "ص", "late_window_hours": "24", "cash_tolerance": "٢٫٥"})
    assert db.get_setting(con, "cash_tolerance") == "2.50"
    s = login("sellerA")
    assert post_count(s, bconnect="1255.85").status_code == 302          # diff -2.35 -> match
    c = rows(con)[0]
    assert (c["diff"], c["result"], c["tolerance"]) == (-235, "match", 250)
    assert post_count(s, bconnect="1256.01").status_code == 400          # -2.51 -> needs reason
    post_count(s, bconnect="1256.01", reason_choice="غير معروف")
    assert rows(con)[1]["result"] == "short"
    r = a.post("/admin/settings", {"pharmacy_name": "ص", "late_window_hours": "24", "cash_tolerance": "-1"})
    assert db.get_setting(con, "cash_tolerance") == "2.50"


def test_default_tolerance_zero(con):
    assert db.get_setting(con, "cash_tolerance") == "0" and cash.tolerance(con) == 0
    assert cash.classify(-1, 0) == "short" and cash.classify(1, 0) == "surplus" and cash.classify(0, 0) == "match"


def test_double_submit(login, con):
    s = login("sellerA")
    assert post_count(s, nonce="n-1").status_code == 302
    r = post_count(s, nonce="n-1")
    assert r.status_code == 400 and "مكررة" in r.data.decode()
    assert len(rows(con)) == 1


def test_shift_and_received_from(login, con):
    s = login("sellerA")
    page = s.get("/cash").data.decode()
    assert "pharmA الاسم" in page and "pharmB الاسم" not in page          # datalist: own branch users only
    post_count(s, shift="handover", received_from="pharmA الاسم")
    assert rows(con)[0]["shift"] == "handover" and rows(con)[0]["received_from"] == "pharmA الاسم"
    assert post_count(s, shift="bogus").status_code == 400


# ---------- roles / isolation ----------
def test_seller_pinned_to_own_branch(login, con):
    s = login("sellerA")
    assert s.post("/cash", count_data(branch_id="2")).status_code == 403
    assert s.get("/cash?branch=2").status_code == 403
    assert not rows(con)


def test_admin_picks_branch(login, con):
    a = login("admin")
    r = a.post("/cash", count_data(branch_id="2"))
    assert r.status_code == 302 and "branch=2" in r.headers["Location"]
    assert rows(con)[0]["branch_id"] == 2
    assert "تم الحفظ" in a.get(r.headers["Location"]).data.decode()


def test_seller_sees_only_own_last_24h(login, con, monkeypatch):
    sa, pa = login("sellerA"), login("pharmA")
    monkeypatch.setattr(db, "now", lambda: FIXED_NOW - dt.timedelta(hours=30))
    post_count(sa, notes="قديم-للبائع")
    monkeypatch.setattr(db, "now", lambda: FIXED_NOW)
    post_count(sa, notes="حديث-للبائع")
    post_count(pa, notes="عدّ-الصيدلي")
    post_count(login("sellerB"), notes="فرع-ب")
    page = sa.get("/cash").data.decode()
    assert "حديث-للبائع" in page and "قديم-للبائع" not in page and "عدّ-الصيدلي" not in page and "فرع-ب" not in page
    assert "إلغاء هذا العدّ" not in page
    page = pa.get("/cash").data.decode()
    assert "حديث-للبائع" in page and "قديم-للبائع" in page and "عدّ-الصيدلي" in page and "فرع-ب" not in page
    # a seller cannot open the result card of somebody else's count
    pid = rows(con)[2]["id"]
    assert "تم الحفظ" not in sa.get(f"/cash?done={pid}").data.decode()


def test_recent_limited_to_ten(login, con):
    p = login("pharmA")
    for i in range(12):
        post_count(p, notes=f"عدد-{i:02d}-")
    page = p.get("/cash").data.decode()
    assert "عدد-11-" in page and "عدد-02-" in page and "عدد-01-" not in page


def test_seller_forbidden_on_report_export_void(login, con):
    post_count(login("sellerA"))
    s = login("sellerA")
    assert s.get("/cash/report").status_code == 403
    assert s.get("/cash/report/export").status_code == 403
    assert s.post("/cash/1/void", {"reason": "خطأ في العد"}).status_code == 403
    assert "تقرير الخزينة" not in s.get("/cash").data.decode()
    assert not con.execute("SELECT * FROM cash_voids").fetchall()


def test_pharmacist_other_branch_forbidden(login, con):
    post_count(login("sellerA"), notes="سري-أ")
    pb = login("pharmB")
    assert pb.post("/cash/1/void", {"reason": "خطأ في العد"}).status_code == 403
    assert pb.get("/cash/report?branch=1").status_code == 403
    assert pb.get("/cash/report/export?branch=1").status_code == 403
    assert "سري-أ" not in pb.get("/cash/report").data.decode()
    assert "سري-أ" not in pb.get("/cash/report?branch=all").data.decode()        # pinned to own branch
    assert "سري-أ" not in pb.get("/cash").data.decode()
    assert not con.execute("SELECT * FROM cash_voids").fetchall()


def test_nav_for_all_roles(login):
    for u in ("sellerA", "pharmA", "admin"):
        assert "الخزينة" in login(u).get("/sale").data.decode()


# ---------- immutability / void ----------
def test_db_triggers_block_update_delete(login, con):
    post_count(login("sellerA"))
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("UPDATE cash_counts SET counted=0")
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("DELETE FROM cash_counts")
    cash.void(con, user(con, "pharmA"), 1, "خطأ في العد", 1)
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("UPDATE cash_voids SET reason='x'")
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("DELETE FROM cash_voids")


def test_db_checks(con):
    base = dict(branch_id=1, counted_at="2026-12-13 10:00:00", created_by=1, shift="receive", received_from="",
                counted=100, bconnect=100, diff=0, tolerance=0, result="match", denominations="", reason="", notes="")

    def ins(**kw):
        r = dict(base, **kw)
        con.execute(f"INSERT INTO cash_counts({','.join(r)}) VALUES({','.join('?' * len(r))})", list(r.values()))
    ins()
    for bad in (dict(diff=5), dict(result="short"), dict(counted=0, diff=-100, result="short"),
                dict(shift="x"), dict(counted=-1, diff=-101, result="short", reason="r")):
        with pytest.raises(sqlite3.IntegrityError):
            ins(**bad)


def test_void_flow(login, con):
    sa, pa = login("sellerA"), login("pharmA")
    post_count(sa, bconnect="1289", reason_choice="غير معروف", notes="خطأ")
    assert pa.post("/cash/1/void", {"reason": "أخطأ في عدّ ورق المية"}).status_code == 403   # manager only
    assert "إلغاء هذا العدّ" not in pa.get("/cash").data.decode()
    ad = login("admin")
    r = ad.post("/cash/1/void", {"reason": "x", "back": "/cash"})
    assert r.status_code == 302 and not con.execute("SELECT * FROM cash_voids").fetchall()
    r = ad.post("/cash/1/void", {"reason": "أخطأ في عدّ ورق المية", "back": "/cash"})
    assert r.status_code == 302
    v = con.execute("SELECT * FROM cash_voids").fetchone()
    assert v["voided_by"] == user(con, "admin")["id"] and v["reason"] == "أخطأ في عدّ ورق المية"
    assert rows(con)[0]["result"] == "short"                                   # the count itself untouched
    with pytest.raises(LedgerError):
        cash.void(con, user(con, "pharmA"), 1, "مرة تانية", 1)
    post_count(sa)                                                              # the corrected count
    page = pa.get("/cash").data.decode()
    assert "ملغى" in page and "أخطأ في عدّ ورق المية" in page
    a = con.execute("SELECT action, details FROM audit_log WHERE action LIKE 'cash%' ORDER BY id").fetchall()
    assert [x["action"] for x in a] == ["cash_count", "cash_void", "cash_count"]
    # admin can void in any branch
    post_count(login("sellerB"))
    assert login("admin").post("/cash/3/void", {"reason": "تجربة"}).status_code == 302


# ---------- report ----------
def _seed(login, monkeypatch):
    sa, pa, sb = login("sellerA"), login("pharmA"), login("sellerB")
    monkeypatch.setattr(db, "now", lambda: FIXED_NOW - dt.timedelta(days=1))
    post_count(sa)                                                     # match
    post_count(sa, bconnect="1289", reason_choice="غير معروف")         # short 35.50
    monkeypatch.setattr(db, "now", lambda: FIXED_NOW)
    post_count(pa, bconnect="1243.50", reason_choice="فكة")            # surplus 10
    post_count(sa, bconnect="1263.50", reason_choice="غير معروف")      # short 10 -> voided below
    post_count(sb, bconnect="1000", reason_choice="غير معروف")         # branch 2, surplus 253.50
    login("admin").post("/cash/4/void", {"reason": "عدّ خاطئ"})


def test_report_totals_and_filters(login, con, monkeypatch):
    _seed(login, monkeypatch)
    rs = cash.query(con, branch_id=1)
    t = cash.totals(rs)
    assert (t["n"], t["short_n"], t["short"], t["surplus_n"], t["surplus"], t["net"]) == (3, 1, 3550, 1, 1000, -2550)
    assert {u["user"]: (u["n"], u["short"], u["surplus"]) for u in t["users"]} == {
        "sellerA الاسم": (2, 3550, 0), "pharmA الاسم": (1, 0, 1000)}
    t2 = cash.totals(cash.query(con, branch_id=1, show_voided=True))
    assert t2["n"] == 3 and t2["voided"] == 1 and t2["short"] == 3550           # voided never counted
    assert len(cash.query(con, branch_id=1, result="short")) == 1
    assert len(cash.query(con, branch_id=1, user_id=user(con, "pharmA")["id"])) == 1
    assert len(cash.query(con, branch_id=1, date_from="2026-12-13", date_to="2026-12-13")) == 1
    assert len(cash.query(con)) == 4
    page = login("pharmA").get("/cash/report?from=2026-12-01&to=2026-12-31").data.decode()
    assert "35.50" in page and "عدّ خاطئ" not in page and "زيادة 253.50" not in page
    page = login("pharmA").get("/cash/report?from=2026-12-01&voided=1").data.decode()
    assert "عدّ خاطئ" in page
    page = login("admin").get("/cash/report?branch=all&from=2026-12-01").data.decode()
    assert "زيادة 253.50" in page and "35.50" in page
    # default period (no from/to) = this month
    assert "35.50" in login("pharmA").get("/cash/report").data.decode()


def test_report_dates_keep_dashes(login, con, monkeypatch):
    _seed(login, monkeypatch)
    page = login("pharmA").get("/cash/report?from=2026-12-13&to=2026-12-13").data.decode()
    assert 'value="2026-12-13"' in page and "35.50" not in page


def test_excel_export(login, con, monkeypatch):
    _seed(login, monkeypatch)
    r = login("pharmA").get("/cash/report/export?from=2026-12-01&to=2026-12-31")
    assert r.status_code == 200 and "cash-branch1" in r.headers["Content-Disposition"]
    wb = load_workbook(io.BytesIO(r.data))
    ws = wb["تقرير الخزينة"]
    assert ws.sheet_view.rightToLeft
    vals = [[c.value for c in row] for row in ws.iter_rows()]
    head = next(i for i, v in enumerate(vals) if v[0] == "رقم")
    assert ws.cell(head + 1, 1).fill.fgColor.rgb.endswith("DBEAFE")
    data = [v for v in vals[head + 1:] if isinstance(v[0], int)]
    assert len(data) == 3 and all(v[3] == "فرع أ" for v in data)
    short = next(v for v in data if v[10].startswith("عجز"))
    assert (short[7], short[8], short[9], short[10]) == (1253.5, 1289, -35.5, "عجز 35.50 جنيه")
    assert ws.cell(head + 2, 8).number_format == "#,##0.00"
    totals = {v[8]: v[9] for v in vals if v[8] and isinstance(v[9], (int, float)) and v[0] is None}
    assert totals["عدد العدّات"] == 3 and totals["إجمالي العجز (1 عدّ)"] == 35.5
    assert totals["إجمالي الزيادة (1 عدّ)"] == 10 and totals["الصافي (زيادة − عجز)"] == -25.5
    assert ("الفترة", "من 2026-12-01 إلى 2026-12-31") in [(v[0], v[1]) for v in vals]
    u = [[c.value for c in row] for row in wb["ملخص المستخدمين"].iter_rows()]
    assert ["sellerA الاسم", 2, 1, 35.5, 0, 0] in u
    a = con.execute("SELECT details FROM audit_log WHERE action='export' ORDER BY id DESC").fetchone()
    assert a["details"].startswith("cash ")
    # with voided: flagged but not in totals
    wb = load_workbook(io.BytesIO(login("pharmA").get("/cash/report/export?from=2026-12-01&voided=1").data))
    vals = [[c.value for c in row] for row in wb["تقرير الخزينة"].iter_rows()]
    assert any(v[13] == "نعم" and v[14] == "عدّ خاطئ" for v in vals)
    # admin: all branches in one file only when picked
    r = login("admin").get("/cash/report/export?branch=all&from=2026-12-01")
    assert "cash-all" in r.headers["Content-Disposition"]
    names = {v[3] for v in [[c.value for c in row] for row in load_workbook(io.BytesIO(r.data))["تقرير الخزينة"].iter_rows()]
             if isinstance(v[0], int)}
    assert names == {"فرع أ", "فرع ب"}


def test_admin_stock_shows_last_count(login, con, monkeypatch):
    _seed(login, monkeypatch)
    page = login("admin").get("/stock").data.decode()
    assert "آخر عدّ للخزينة" in page and "زيادة 10 جنيه" in page and "زيادة 253.50 جنيه" in page
    assert "آخر عدّ للخزينة" not in login("pharmA").get("/stock").data.decode()
    last = cash.last_per_branch(con)
    assert last[1]["id"] == 3 and last[2]["id"] == 5                   # #4 is voided -> skipped


# ---------- schema ----------
def test_lazy_creation_on_existing_db(app, login):
    c = db.connect(app.config["DATABASE"])
    c.executescript("DROP TABLE cash_voids; DROP TABLE cash_counts;")
    c.close()
    db._ensured.clear()
    s = login("sellerA")
    assert s.get("/cash").status_code == 200
    assert post_count(s).status_code == 302
    c = db.connect(app.config["DATABASE"])
    assert c.execute("SELECT COUNT(*) FROM cash_counts").fetchone()[0] == 1
    db.init_schema(c)                                                   # re-running init-db is safe
    assert c.execute("SELECT COUNT(*) FROM cash_counts").fetchone()[0] == 1
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("DELETE FROM cash_counts")
    c.close()


def test_full_dump_includes_cash(login, con):
    post_count(login("sellerA"))
    r = login("admin").post("/admin/backup/excel")
    wb = load_workbook(io.BytesIO(r.data))
    assert "cash_counts" in wb.sheetnames and "cash_voids" in wb.sheetnames


def test_void_permission_granted_per_user(login, con):
    """Voiding is admin-only unless the admin grants it to a user on the users screen."""
    sa, pa, ad = login("sellerA"), login("pharmA"), login("admin")
    post_count(sa)                                    # 1: branch 1 by sellerA
    post_count(pa)                                    # 2: branch 1 by pharmA
    post_count(login("sellerB"))                      # 3: branch 2
    pid = user(con, "pharmA")["id"]
    assert pa.post("/cash/1/void", {"reason": "عدّ خاطئ"}).status_code == 403
    # only the admin can grant it
    assert pa.post("/admin/users", {"id": pid, "full_name": "ص", "role": "pharmacist", "branch_id": "1",
                                    "active": "1", "perm_cash_void": "1"}).status_code == 403
    r = ad.post("/admin/users", {"id": pid, "full_name": "صيدلي أ", "role": "pharmacist", "branch_id": "1",
                                 "active": "1", "perm_cash_void": "1"})
    assert r.status_code == 302 and "+ إلغاء عدّ الخزينة" in ad.get("/admin/users").data.decode()
    assert "إلغاء هذا العدّ" in pa.get("/cash").data.decode()
    assert pa.post("/cash/3/void", {"reason": "فرع آخر"}).status_code == 403          # own branch only
    pa.post("/cash/2/void", {"reason": "عدّي أنا"})                                    # own count: refused
    assert not con.execute("SELECT * FROM cash_voids").fetchall()
    assert pa.post("/cash/1/void", {"reason": "عدّ خاطئ"}).status_code == 302
    assert con.execute("SELECT voided_by FROM cash_voids WHERE count_id=1").fetchone()[0] == pid
    assert sa.post("/cash/2/void", {"reason": "عدّ خاطئ"}).status_code == 403          # others still refused
    # withdrawing it takes effect at once and is audited
    ad.post("/admin/users", {"id": pid, "full_name": "صيدلي أ", "role": "pharmacist", "branch_id": "1", "active": "1"})
    post_count(sa)
    assert pa.post("/cash/4/void", {"reason": "عدّ خاطئ"}).status_code == 403
    acts = [r[0] for r in con.execute("SELECT details FROM audit_log WHERE action='user_perm' ORDER BY id")]
    assert len(acts) == 2 and "مسموح" in acts[0] and "ممنوع" in acts[1]
