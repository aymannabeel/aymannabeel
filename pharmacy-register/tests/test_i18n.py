"""Arabic / English switch: catalog completeness, no untranslated template text, English screens free of Arabic,
the /lang route, and the things that must stay Arabic whatever the UI language (exports, audit, stored values)."""
import ast
import glob
import io
import os
import re
import string

import pytest
from openpyxl import load_workbook

import cash
import db
import i18n
import ledger
from conftest import NID, PHONE, opening, sale_data, user
from i18n_en import EN

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARABIC = re.compile(r"[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]")
SWITCH_LABEL = "العربية"            # the switcher's own label, shown in Arabic on purpose
CONFIRM_WORD = "حذف"                # admin backup tab: the word to type is checked as-is (validation unchanged)

TPL_CALL = re.compile(r"""\b_\(\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*\)""")
JS_CALL = re.compile(r"""\bT\(\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")""")


def _py_ids(names=("_", "N_")):
    ids = {}
    for p in glob.glob(os.path.join(ROOT, "*.py")):
        if p.endswith("i18n_en.py"):
            continue
        for n in ast.walk(ast.parse(open(p, encoding="utf-8").read())):
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in names and n.args:
                a = n.args[0]
                if isinstance(a, ast.Constant) and isinstance(a.value, str):
                    ids.setdefault(a.value, os.path.basename(p))
    return ids


def _template_ids():
    ids = {}
    for p in glob.glob(os.path.join(ROOT, "templates", "*.html")):
        for m in TPL_CALL.finditer(open(p, encoding="utf-8").read()):
            ids.setdefault(ast.literal_eval(m.group(1)), os.path.basename(p))
    return ids


def _js_ids():
    src = open(os.path.join(ROOT, "static", "app.js"), encoding="utf-8").read()
    return {ast.literal_eval(m.group(1)): "app.js" for m in JS_CALL.finditer(src)}


def all_ids():
    ids = {}
    for d in (_py_ids(), _template_ids(), _js_ids()):
        for k, v in d.items():
            ids.setdefault(k, v)
    return ids


# ---------- catalog ----------

def test_catalog_complete_and_no_unused_entries():
    ids = all_ids()
    missing = sorted(f"{w}: {s}" for s, w in ids.items() if not (EN.get(s) or "").strip())
    assert not missing, "no English for:\n" + "\n".join(missing)
    unused = sorted(set(EN) - set(ids))
    assert not unused, "catalog entries nobody uses:\n" + "\n".join(unused)


def test_js_strings_are_injected():
    """Every T('…') in app.js must be in i18n.JS_MSGS, or the page never receives its English."""
    missing = sorted(set(_js_ids()) - set(i18n.JS_MSGS))
    assert not missing, missing


def test_english_has_no_arabic_letters():
    bad = {k: v for k, v in EN.items() if ARABIC.search(v)}
    assert not bad, bad


def _fields(s):
    return {f for _, f, _, _ in string.Formatter().parse(s) if f is not None}


def test_placeholders_match():
    bad = {k: v for k, v in EN.items() if _fields(k) != _fields(v)}
    assert not bad, bad


def test_templates_have_no_untranslated_arabic():
    allow = {SWITCH_LABEL}
    problems = []
    for p in sorted(glob.glob(os.path.join(ROOT, "templates", "*.html"))):
        src = open(p, encoding="utf-8").read()
        src = TPL_CALL.sub("", src)
        src = re.sub(r"\{#.*?#\}", "", src, flags=re.S)        # template comments
        for a in allow:
            src = src.replace(a, "")
        for no, line in enumerate(src.splitlines(), 1):
            if ARABIC.search(line):
                problems.append(f"{os.path.basename(p)}:{no}: {line.strip()[:120]}")
    assert not problems, "Arabic outside _():\n" + "\n".join(problems)


# ---------- /lang route, <html dir> ----------

def test_lang_route_sets_cookie_and_redirects(login):
    c = login()
    r = c.get("/lang/en?next=/login")
    assert r.status_code == 302 and r.headers["Location"].endswith("/login")
    cookie = r.headers["Set-Cookie"]
    assert cookie.startswith("lang=en") and "HttpOnly" in cookie and "SameSite=Lax" in cookie and "Max-Age=31536000" in cookie
    html = c.get("/login").data.decode()
    assert '<html lang="en" dir="ltr">' in html and SWITCH_LABEL in html


def test_lang_route_unknown_code_falls_back_to_arabic(login):
    c = login()
    r = c.get("/lang/xx")
    assert r.headers["Set-Cookie"].startswith("lang=ar")
    assert '<html lang="ar" dir="rtl">' in c.get("/login").data.decode()


@pytest.mark.parametrize("nxt", ["https://evil.example/", "//evil.example", "/\\evil.example", "http:/x", "javascript:alert(1)"])
def test_lang_route_never_redirects_off_site(login, nxt):
    r = login().get("/lang/en", query_string={"next": nxt})
    assert r.status_code == 302
    loc = r.headers["Location"]
    assert "evil" not in loc and loc in ("/", "http://localhost/")


def test_lang_cookie_bad_value_is_arabic(login):
    c = login()
    c.c.set_cookie("lang", "fr")
    assert '<html lang="ar" dir="rtl">' in c.get("/login").data.decode()


def test_html_dir_default_rtl_and_ltr_in_english(login):
    s = login("sellerA")
    assert '<html lang="ar" dir="rtl">' in s.get("/sale").data.decode()
    s.c.set_cookie("lang", "en")
    html = s.get("/sale").data.decode()
    assert '<html lang="en" dir="ltr">' in html and "New sale" in html


def test_switcher_shown_logged_in_and_on_login(login):
    assert 'href="/lang/en?next=' in login().get("/login").data.decode()
    assert 'href="/lang/en?next=' in login("sellerA").get("/sale").data.decode()


# ---------- English screens contain no Arabic (Latin data) ----------

@pytest.fixture
def latin(app, con):
    """The conftest seed renamed to Latin, plus one of each kind of activity."""
    con.execute("UPDATE branches SET name = CASE id WHEN 1 THEN 'Branch A' ELSE 'Branch B' END")
    con.execute("UPDATE users SET full_name = username || ' Name'")
    con.execute("UPDATE drugs SET trade_name = 'Drug' || code")
    con.execute("UPDATE suppliers SET name = 'Supplier' || id")
    db.set_setting(con, "pharmacy_name", "Test Pharmacy")
    adm, ph, se = user(con, "admin"), user(con, "pharmA"), user(con, "sellerA")
    for d, q in ((1, 20), (2, 5), (3, 9)):
        ledger.post(con, adm, 1, "opening", {"drug_id": d, "qty": q})
    ledger.post(con, ph, 1, "receipt", dict(drug_id="3", qty="2", supplier_id="1", invoice_no="INV1", batch_no="B1",
                                            expiry_date="2027-01-15"))
    sale = dict(sale_data(3, 2, unit="sub"), customer_name="John Smith", doctor_name="Dr Who", governorate="الجيزة")
    mid, _b = ledger.post(con, se, 1, "sale", sale)
    ledger.post(con, se, 1, "sale", dict(sale, qty="1", unit="main", moved_at="2026-12-13 08:00"))
    ledger.post(con, ph, 1, "return", dict(drug_id="1", qty="1", customer_name="Jane Doe"))
    ledger.reverse(con, ph, mid, "typing error")
    ledger.transfer(con, adm, 1, 2, 1, "2", "", notes="note")
    st = ledger.stocktake(con, ph, 1, [(1, ledger.balance(con, 1, 1), "16", "", "broken")], "")
    cash.record(con, se, 1, {"shift": "receive", "n200": "3", "bconnect": "650", "reason_choice": "فكة",
                             "reason_text": "x"})
    cash.record(con, se, 1, {"shift": "handover", "n100": "1", "bconnect": "100"})
    return {"stocktake": st}


def _visible_arabic(html):
    html = re.sub(r'<script type="application/json".*?</script>', "", html, flags=re.S)
    html = re.sub(r'\svalue="[^"]*"', "", html)              # stored values (governorate, reasons, units) stay Arabic
    html = re.sub(r'\sdata-[a-z-]+="[^"]*"', "", html)
    html = html.replace(f'lang="ar" hreflang="ar">{SWITCH_LABEL}<', "")
    html = html.replace(f'<b lang="ar">{CONFIRM_WORD}</b>', "")
    return sorted({ln.strip()[:160] for ln in html.splitlines() if ARABIC.search(ln)})


SCREENS = {
    "admin": ["/stock", "/stock?branch=all", "/sale", "/ops", "/ops?op=return", "/ops?op=transfer", "/ops?op=disposal",
              "/stock/item/3?branch=1", "/stock/item/1?branch=1", "/stocktake", "/stocktakes", "/stocktakes/{stocktake}",
              "/reports", "/reports?rev=1&branch=all", "/cash", "/cash/report", "/cash/report?branch=all&voided=1",
              "/admin/drugs", "/admin/drugs?edit=3", "/admin/users", "/admin/users?edit=2", "/admin/suppliers",
              "/admin/suppliers?edit=1", "/admin/branches", "/admin/settings", "/admin/backup", "/admin/audit?q=nomatch",
              "/no-such-page", "/stocktakes/999"],
    "pharmA": ["/sale", "/ops", "/stock", "/stocktake", "/reports", "/cash", "/cash/report", "/admin/drugs"],
    "sellerA": ["/sale", "/ops", "/stock", "/cash", "/stock/item/3", "/reports"],
}


@pytest.mark.parametrize("who", list(SCREENS))
def test_english_screens_have_no_arabic(latin, login, who):
    c = login(who)
    c.c.set_cookie("lang", "en")
    problems = {}
    for url in SCREENS[who]:
        url = url.format(**latin)
        r = c.get(url)
        assert r.status_code in (200, 403, 404), (url, r.status_code)
        found = _visible_arabic(r.data.decode())
        if found:
            problems[url] = found
    assert not problems, problems


def test_english_login_and_errors_have_no_arabic(latin, login):
    c = login()
    c.c.set_cookie("lang", "en")
    assert not _visible_arabic(c.get("/login").data.decode())
    r = c.post("/login", {"username": "admin", "password": "wrong"})
    html = r.data.decode()
    assert "flash" in html and not _visible_arabic(html)
    assert not _visible_arabic(c.get("/no-such-page").data.decode())


def test_english_validation_error_flash(latin, login):
    s = login("sellerA")
    s.c.set_cookie("lang", "en")
    r = s.post("/sale", dict(sale_data(1, 1, customer_name="John Smith", doctor_name="Dr Who"), national_id="123"),
               follow_redirects=True)
    html = r.data.decode()
    assert 'class="flash error"' in html and "National ID" in html
    assert not _visible_arabic(html), _visible_arabic(html)


def test_english_cash_shows_translated_reason_and_money(latin, login):
    a = login("admin")
    a.c.set_cookie("lang", "en")
    html = a.get("/cash/report?branch=1").data.decode()
    assert "Change (small cash)" in html and "EGP" in html


# ---------- things that stay Arabic in English mode ----------

def test_exports_stay_arabic_in_english(latin, login):
    a = login("admin")
    a.c.set_cookie("lang", "en")
    for url in ("/reports/export/sales?branch=1", "/reports/export/stock?branch=all", "/cash/report/export?branch=1"):
        r = a.get(url)
        assert r.status_code == 200, url
        wb = load_workbook(io.BytesIO(r.data))
        text = " ".join(str(v) for ws in wb for row in ws.iter_rows(max_row=12, values_only=True) for v in row if v)
        assert ARABIC.search(text), url
        assert not any(w in text for w in ("Branch:", "Drug name", "Quantity", "Shortage", "Surplus")), url


def test_audit_and_stored_values_stay_arabic_in_english(app, login, con):
    opening(con, 1, 1, 10)
    s = login("sellerA")
    s.c.set_cookie("lang", "en")
    r = s.post("/sale", sale_data(1, 1, governorate="الجيزة"))
    assert r.status_code == 302
    row = con.execute("SELECT governorate FROM movements WHERE type='sale' ORDER BY id DESC").fetchone()
    assert row["governorate"] == "الجيزة"
    a = login("admin")
    a.c.set_cookie("lang", "en")
    r = a.post("/admin/branches", {"id": "2", "name": "Branch B2", "active": "1"})
    assert r.status_code == 302
    det = con.execute("SELECT details FROM audit_log WHERE action='branch_update' ORDER BY id DESC").fetchone()
    assert "نشط=1" in det["details"]
    r = a.post("/ops", {"op": "transfer", "branch_id": "1", "to_branch": "2", "drug_id": "1", "qty": "1"})
    assert r.status_code == 302
    out_note = con.execute("SELECT notes FROM movements WHERE type='transfer_out' ORDER BY id DESC").fetchone()
    assert out_note["notes"].startswith("إلى ")
    html = a.get("/stock/item/1?branch=1").data.decode()
    assert "To Branch B2" in html or "to Branch B2" in html


def test_cash_count_audit_stays_arabic_in_english(app, login, con):
    s = login("sellerA")
    s.c.set_cookie("lang", "en")
    r = s.post("/cash", {"shift": "receive", "n200": "3", "bconnect": "650", "reason_choice": "فكة"})
    assert r.status_code == 302
    c = con.execute("SELECT reason FROM cash_counts ORDER BY id DESC").fetchone()
    assert c["reason"] == "فكة"
    det = con.execute("SELECT details FROM audit_log WHERE action = 'cash_count' ORDER BY id DESC").fetchone()
    assert det is not None and ARABIC.search(det["details"]) and "Shortage" not in det["details"]


def test_forced_arabic_inside_request(app):
    with app.test_request_context("/", headers={"Cookie": "lang=en"}):
        from flask import g
        g.lang = "en"
        assert i18n._("مطابق") == "Matched"
        with i18n.arabic():
            assert i18n._("مطابق") == "مطابق"
        assert i18n._("نص غير موجود في القاموس") == "نص غير موجود في القاموس"
    assert i18n._("مطابق") == "مطابق"                     # outside a request


def test_phone_and_national_id_render_ltr(latin, login):
    a = login("admin")
    a.c.set_cookie("lang", "en")
    html = a.get("/stock/item/3?branch=1").data.decode()
    assert f'<bdi dir="ltr">{NID}</bdi>' in html and f'dir="ltr">{PHONE}</bdi>' in html


def test_unit_plurals(app):
    from i18n_en import EN_PLURAL
    assert {EN[w] for w in i18n.UNIT_WORDS} == set(EN_PLURAL)
    with app.test_request_context("/"):
        from flask import g
        g.lang = "en"
        assert ledger.fmt_qty(7, 3, "علبة", "شريط") == "2 boxes + 1 strip"
        assert ledger.fmt_qty(1, 1, "علبة", "") == "1 box"
        assert ledger.fmt_qty(2, 1, "قزازة", "") == "2 قزازة"        # unknown (admin-typed) word: as stored
        assert i18n.js_catalog()["pl:strip"] == "strips"
        g.lang = "ar"
        assert ledger.fmt_qty(7, 3, "علبة", "شريط") == "2 علبة + 1 شريط"
        assert i18n.js_catalog() == {}


def test_login_does_not_follow_backslash_next(login):
    """'/\\host' is read as '//host' by browsers: the login redirect must refuse it like the language switch."""
    for bad in ("/\\evil.example", "//evil.example", "https://evil.example/"):
        r = login().post("/login?next=" + bad, {"username": "admin", "password": "secret123"})
        assert r.status_code == 302 and "evil" not in r.headers["Location"], bad
    r = login().post("/login?next=/cash", {"username": "admin", "password": "secret123"})
    assert r.headers["Location"].endswith("/cash")
