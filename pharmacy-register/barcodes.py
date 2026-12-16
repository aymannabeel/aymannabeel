"""Barcodes / item codes: one normaliser (mirrored by parseScan in static/app.js), lookup and admin helpers.

Kinds:
  'intl'     – international barcode (EAN-13 / EAN-8 / UPC / GTIN-14). Stored as digits with leading zeros
               stripped, so EAN-13 and its GTIN-14 form (leading 0) are the same code.
  'bconnect' – the drug's internal item code in the B-Connect system of ONE branch (also printed as a 1D sticker
               on boxes without an international barcode). Each branch has its own codes; the same value may
               mean a different drug in another branch. Stored as the normalised string, matched exactly
               (may contain letters). A drug may have only B-Connect codes.
Uniqueness: intl codes globally; bconnect codes per branch; and a value is never both kinds (so a scan is never
ambiguous). Enforced by partial unique indexes + a trigger (db.py) and by add_code() with Arabic messages.
Lookups are always branch-scoped: resolve(con, raw, branch_id).
"""
import calendar
import re

import db
from i18n import N_, _
from ledger import LedgerError

IMPORT_INTL = "الباركود الدولي"
IMPORT_BCONNECT = "كود بي كونيكت - "   # + branch name
KINDS = {"intl": N_("الباركود الدولي"), "bconnect": N_("كود/باركود بي كونيكت")}  # Arabic: audit; _() to display
GS = "\x1d"
_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
_SYMBOLOGY = re.compile(r"^\][A-Za-z][0-9A-Za-z]")
# fixed-length AIs we may meet before/after the ones we use (value length)
_FIXED = {"01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6, "20": 2}
_VARIABLE = {"10", "21", "22", "30", "37"}


def clean(raw):
    """trim, Arabic/Persian digits -> ASCII, strip a leading symbology identifier (]d2, ]C1, ]E0 ...),
    drop spaces (the GS separator is kept for GS1 parsing)."""
    s = str(raw or "").translate(_DIGITS).strip()
    s = _SYMBOLOGY.sub("", s)
    return re.sub(r"[ \t\r\n ‏‎]", "", s)


def gs1_expiry(yymmdd):
    """GS1 AI 17: YYMMDD, day 00 = last day of the month. Returns ISO date or None."""
    if not re.fullmatch(r"\d{6}", yymmdd or ""):
        return None
    y, m, d = 2000 + int(yymmdd[:2]), int(yymmdd[2:4]), int(yymmdd[4:])
    if not 1 <= m <= 12:
        return None
    last = calendar.monthrange(y, m)[1]
    if d == 0:
        d = last
    if d > last:
        return None
    return f"{y:04d}-{m:02d}-{d:02d}"


def _parse_gs1(s):
    """Element string -> {ai: value}. Accepts '(01)...(17)...' and raw '01...17...10...<GS>21...'."""
    out = {}
    if s.startswith("("):
        for ai, val in re.findall(r"\((\d{2,4})\)([^(]*)", s):
            out.setdefault(ai, val.replace(GS, ""))
        return out
    i = 0
    while i < len(s):
        if s[i] == GS:
            i += 1
            continue
        ai = s[i:i + 2]
        if ai in _FIXED:
            out.setdefault(ai, s[i + 2:i + 2 + _FIXED[ai]])
            i += 2 + _FIXED[ai]
        elif ai in _VARIABLE:
            j = s.find(GS, i + 2)
            j = len(s) if j < 0 else j
            out.setdefault(ai, s[i + 2:j])
            i = j + 1
        else:
            break  # unknown AI: ignore the rest
    return out


def parse_scan(raw):
    """Return dict(text, gtin, key, expiry, batch).
    text  – normalised scan (what a B-Connect code is matched against);
    gtin  – GTIN digits if this is a GS1 string or a plain 8–14 digit number;
    key   – gtin with leading zeros stripped (what an international barcode is matched against)."""
    s = clean(raw)
    res = {"text": s.replace(GS, ""), "gtin": None, "key": None, "expiry": None, "batch": None}
    is_gs1 = bool(re.match(r"^\(01\)\d{14}", s) or re.match(r"^01\d{14}", s) and len(s) > 16 or
                  re.fullmatch(r"01\d{14}", s))
    if is_gs1:
        ai = _parse_gs1(s)
        res["gtin"] = ai.get("01")
        res["expiry"] = gs1_expiry(ai.get("17"))
        res["batch"] = ai.get("10") or None
    elif re.fullmatch(r"\d{8,14}", res["text"]):
        res["gtin"] = res["text"]
    if res["gtin"]:
        res["key"] = res["gtin"].lstrip("0") or "0"
    return res


def check_digit_ok(digits):
    """GS1 mod-10 check digit (EAN-8/UPC-A/EAN-13/GTIN-14)."""
    if not re.fullmatch(r"\d{8}|\d{12,14}", digits):
        return False
    body, check = digits[:-1], int(digits[-1])
    total = sum(int(c) * (3 if i % 2 == 0 else 1) for i, c in enumerate(reversed(body)))
    return (10 - total % 10) % 10 == check


def canonical(kind, raw):
    """Normalise a code for storage; raises LedgerError with an Arabic message."""
    if kind not in KINDS:
        raise LedgerError(_("نوع الكود غير معروف"))
    p = parse_scan(raw)
    if kind == "intl":
        if not p["gtin"]:
            raise LedgerError(_("الباركود الدولي يجب أن يكون أرقامًا (8 أو 12 أو 13 أو 14 رقمًا)"))
        if not check_digit_ok(p["gtin"]):
            raise LedgerError(_("الباركود {code} غير صحيح (رقم التحقق الأخير لا يطابق). امسحه مرة أخرى.").format(code=p["gtin"]))
        return p["key"]
    code = p["text"]
    if not code or len(code) > 40:
        raise LedgerError(_("اكتب كود/باركود بي كونيكت (حتى 40 حرفًا)"))
    return code


def split_codes(cell):
    """Excel cell with several codes separated by comma / Arabic comma / semicolon / newline."""
    if cell is None:
        return []
    if isinstance(cell, float) and cell.is_integer():
        cell = int(cell)
    return [c for c in re.split(r"[,\n،;]+", str(cell)) if c.strip()]


_OWNER = """SELECT b.id bid, b.kind, b.code, b.branch_id, d.id, d.code dcode, d.trade_name, br.name branch_name
            FROM drug_barcodes b JOIN drugs d ON d.id=b.drug_id LEFT JOIN branches br ON br.id=b.branch_id """


def _same_number(a, b):
    return a.isdigit() and b.isdigit() and (a.lstrip("0") or "0") == (b.lstrip("0") or "0")


def conflict(con, kind, code, branch_id=None):
    """Existing code that would make `code` ambiguous, or None."""
    if kind == "intl":
        row = con.execute(_OWNER + "WHERE b.kind='intl' AND b.code=?", (code,)).fetchone()
        if row:
            return row
        for r in con.execute(_OWNER + "WHERE b.kind='bconnect' AND b.code GLOB '[0-9]*'"):
            if _same_number(r["code"], code):
                return r
        return None
    row = con.execute(_OWNER + "WHERE b.kind='bconnect' AND b.branch_id=? AND b.code=?", (branch_id, code)).fetchone()
    if row:
        return row
    if code.isdigit():
        return con.execute(_OWNER + "WHERE b.kind='intl' AND b.code=?", (code.lstrip("0") or "0",)).fetchone()
    return None


def _describe(r):
    if r["kind"] == "bconnect":
        return _("الصنف {name} (كود {code}) كـ{kind} في {branch}").format(
            name=r["trade_name"], code=r["dcode"], kind=_(KINDS[r["kind"]]), branch=r["branch_name"])
    return _("الصنف {name} (كود {code}) كـ{kind}").format(name=r["trade_name"], code=r["dcode"], kind=_(KINDS[r["kind"]]))


def add_code(con, user, drug_id, kind, raw, branch_id=None, audit_ip=None, quiet_if_same=False, note=""):
    """Insert one code. Returns the stored code, or None if this drug already has it and quiet_if_same."""
    code = canonical(kind, raw)
    if kind == "intl":
        branch_id = None
    elif not branch_id or not con.execute("SELECT 1 FROM branches WHERE id=?", (branch_id,)).fetchone():
        raise LedgerError(_("كود بي كونيكت يجب أن يُسجل لفرع محدد"))
    other = conflict(con, kind, code, branch_id)
    if other:
        same = other["id"] == drug_id and other["kind"] == kind and other["branch_id"] == branch_id
        if same and quiet_if_same:
            return None
        if same:
            raise LedgerError(_("الكود {code} مسجل بالفعل لهذا الصنف").format(code=code))
        raise LedgerError(_("الكود {code} مسجل بالفعل: {owner}").format(code=code, owner=_describe(other)))
    con.execute("""INSERT INTO drug_barcodes(drug_id, branch_id, code, kind, created_at, created_by)
                   VALUES(?,?,?,?,?,?)""", (drug_id, branch_id, code, kind, db.now_s(), user["id"] if user else None))
    bname = con.execute("SELECT name FROM branches WHERE id=?", (branch_id,)).fetchone() if branch_id else None
    db.audit(con, user, "barcode_add", f"صنف #{drug_id} {KINDS[kind]} {code}" + (f" فرع {bname[0]}" if bname else "")
             + note, audit_ip)
    return code


def remove_code(con, user, barcode_id, audit_ip=None, note=""):
    row = con.execute("SELECT * FROM drug_barcodes WHERE id=?", (barcode_id,)).fetchone()
    if not row:
        raise LedgerError(_("الكود غير موجود"))
    con.execute("DELETE FROM drug_barcodes WHERE id=?", (barcode_id,))
    db.audit(con, user, "barcode_remove", f"صنف #{row['drug_id']} {KINDS[row['kind']]} {row['code']}"
             + (f" فرع #{row['branch_id']}" if row["branch_id"] else "") + note, audit_ip)
    return row


def resolve(con, raw, branch_id):
    """Scan -> dict(drug, scan, kind) or None. International codes first, then B-Connect codes of THAT branch
    only (branch_id None = international only). Includes inactive drugs: caller decides what to say."""
    p = parse_scan(raw)
    if not p["text"]:
        return None
    if p["key"]:
        row = con.execute("""SELECT d.* FROM drug_barcodes b JOIN drugs d ON d.id=b.drug_id
                             WHERE b.kind='intl' AND b.code=?""", (p["key"],)).fetchone()
        if row:
            return {"drug": row, "scan": p, "kind": "intl"}
    if branch_id is not None:
        row = con.execute("""SELECT d.* FROM drug_barcodes b JOIN drugs d ON d.id=b.drug_id
                             WHERE b.kind='bconnect' AND b.branch_id=? AND b.code=?""", (branch_id, p["text"])).fetchone()
        if row:
            return {"drug": row, "scan": p, "kind": "bconnect"}
    return None


def codes_by_drug(con, branch_id=None, all_branches=False):
    """{drug_id: {'intl': [...], 'bconnect': [...] (that branch), 'bc_by_branch': {branch_id: [...]}}}.
    bconnect is only filled for the given branch; bc_by_branch only when all_branches=True (admin exports)."""
    out = {}
    for r in con.execute("SELECT drug_id, kind, code, branch_id FROM drug_barcodes ORDER BY id"):
        e = out.setdefault(r["drug_id"], {"intl": [], "bconnect": [], "bc_by_branch": {}})
        if r["kind"] == "intl":
            e["intl"].append(r["code"])
            continue
        if branch_id is not None and r["branch_id"] == branch_id:
            e["bconnect"].append(r["code"])
        if all_branches:
            e["bc_by_branch"].setdefault(r["branch_id"], []).append(r["code"])
    return out


def joined(codes):
    return "، ".join(codes or [])


def stopped_codes(con, branch_id):
    """Codes of inactive drugs for the client-side 'drug is stopped' message (that branch's B-Connect only)."""
    return [{"k": r["kind"], "c": r["code"], "name": r["trade_name"]} for r in con.execute(
        """SELECT b.kind, b.code, d.trade_name FROM drug_barcodes b JOIN drugs d ON d.id=b.drug_id
           WHERE d.active=0 AND (b.kind='intl' OR b.branch_id IS ?)""", (branch_id,))]
