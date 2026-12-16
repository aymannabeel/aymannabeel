"""«الخزينة»: cash drawer counts compared with the B-Connect drawer balance.

A tracker of counts, NOT a cash ledger: no running balance is computed. Amounts are integer piastres.
Counts are immutable (DB triggers); a correction is a void row (pharmacist/admin, with reason) + a new count.
"""
import datetime as dt
import json
import re

import db
import ledger
from i18n import N_, _
from ledger import LedgerError

# Labels/reasons stay Arabic here (stored reason text, audit, exports); translate where displayed.
SHIFTS = {"receive": N_("استلام وردية"), "handover": N_("تسليم وردية"), "spot": N_("جرد مفاجئ")}
NOTES = (200, 100, 50, 20, 10, 5, 1)           # EGP notes in the denomination helper
REASONS = (N_("غير معروف"), N_("فكة"), N_("مصروف لم يُسجَّل"), N_("خطأ في فاتورة"), N_("أخرى"))
RESULT_LABELS = {"match": N_("مطابق"), "short": N_("عجز"), "surplus": N_("زيادة")}
MAX_PIASTRES = 100_000_000 * 100               # 100 million EGP: anything above is a typo

_SEP = str.maketrans({"٫": ".", "٬": None, ",": None, "،": None, " ": None, " ": None})


def parse_money(raw, label, required=True):
    """'1,250.5' / '١٢٥٠٫٥' -> 125050 piastres. Up to 2 decimals, no sign. None when empty and not required."""
    s = (raw or "").strip().translate(ledger._DIGITS).translate(_SEP)
    if not s:
        if required:
            raise LedgerError(_("{label} مطلوب").format(label=_(label)))
        return None
    m = re.fullmatch(r"(\d{1,9})(?:\.(\d{1,2}))?", s)
    if not m:
        raise LedgerError(_("{label}: اكتب مبلغًا صحيحًا بالجنيه (حتى قرشين بعد العلامة العشرية)").format(label=_(label)))
    p = int(m.group(1)) * 100 + int((m.group(2) or "0").ljust(2, "0"))
    if p > MAX_PIASTRES:
        raise LedgerError(_("{label}: المبلغ كبير جدًا").format(label=_(label)))
    return p


def parse_count(raw, label):
    s = (raw or "").strip().translate(ledger._DIGITS).replace(" ", "")
    if not s:
        return 0
    if not re.fullmatch(r"\d{1,6}", s):
        raise LedgerError(_("عدد أوراق {label}: اكتب رقمًا صحيحًا").format(label=label))
    return int(s)


def egp(p):
    """Piastres -> '1250' / '35.50' (no unit)."""
    p = int(p or 0)
    sign, p = ("-" if p < 0 else ""), abs(p)
    return f"{sign}{p // 100}" + (f".{p % 100:02d}" if p % 100 else "")


def money(p):
    return _("{amount} جنيه").format(amount=egp(p))


def diff_text(diff, result):
    """Same wording as stocktake differences: مطابق / عجز 35.50 جنيه / زيادة 10 جنيه (UI language; audit and
    exports call it under i18n.arabic())."""
    if result == "match":
        return _("مطابق")
    return (_("عجز {qty}") if result == "short" else _("زيادة {qty}")).format(qty=money(abs(diff)))


def reason_label(reason):
    """Stored reason «choice — text» with the choice shown in the UI language (the text as typed)."""
    choice, sep, rest = (reason or "").partition(" — ")
    return (_(choice) if choice in REASONS else choice) + sep + rest


def tolerance(con):
    try:
        return parse_money(db.get_setting(con, "cash_tolerance") or "0", N_("هامش التطابق"), required=False) or 0
    except LedgerError:
        return 0


def classify(diff, tol):
    if abs(diff) <= tol:
        return "match"
    return "short" if diff < 0 else "surplus"


def counted_from_form(form):
    """Server-side total. A total sent by the browser is never trusted: it is recomputed from the
    note counts (+ coins), or taken from the direct-total field when that mode is chosen."""
    if form.get("direct"):
        return parse_money(form.get("direct_total"), N_("الإجمالي المعدود")), ""
    counts = {str(n): parse_count(form.get(f"n{n}"), _("{amount} جنيه").format(amount=n)) for n in NOTES}
    coins = parse_money(form.get("coins"), N_("الفكة / العملات"), required=False) or 0
    if not any(counts.values()) and not coins and not (form.get("coins") or "").strip():
        raise LedgerError(_("أدخل عدد الأوراق لكل فئة (أو اختر «إدخال الإجمالي مباشرة»)"))
    total = sum(n * 100 * c for n, c in ((int(k), v) for k, v in counts.items())) + coins
    if total > MAX_PIASTRES:
        raise LedgerError(_("الإجمالي كبير جدًا"))
    den = {k: v for k, v in counts.items() if v}
    if coins:
        den["coins"] = coins
    return total, json.dumps(den, ensure_ascii=False, sort_keys=True)


def record(con, user, branch_id, form, nonce=None):
    """Validate and insert one count. Returns the new id."""
    shift = form.get("shift") or "receive"
    if shift not in SHIFTS:
        raise LedgerError(_("اختر نوع العدّ"))
    counted, den = counted_from_form(form)
    bconnect = parse_money(form.get("bconnect"), N_("رصيد الخزينة في بي كونيكت"))
    tol = tolerance(con)
    diff = counted - bconnect
    result = classify(diff, tol)
    reason = ""
    if result != "match":
        choice = (form.get("reason_choice") or "").strip()
        text = (form.get("reason_text") or "").strip()[:200]
        if choice not in REASONS:
            raise LedgerError(_("يوجد فرق: اختر السبب (يمكن اختيار «غير معروف»)"))
        if choice == "أخرى" and len(text) < 2:
            raise LedgerError(_("اكتب السبب عند اختيار «أخرى»"))
        reason = choice + (f" — {text}" if text else "")
    received_from = (form.get("received_from") or "").strip()[:80]
    notes = (form.get("notes") or "").strip()[:300]
    with db.immediate(con):
        ledger._claim_nonce(con, nonce)
        ledger._active(con, "branches", branch_id, N_("الفرع"))
        return con.execute(
            """INSERT INTO cash_counts(branch_id, counted_at, created_by, shift, received_from, counted, bconnect,
                                       diff, tolerance, result, denominations, reason, notes)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (branch_id, db.now_s(), user["id"], shift, received_from, counted, bconnect, diff, tol, result,
             den, reason, notes)).lastrowid


def void(con, user, count_id, reason, allowed_branch=None):
    """Mark a count «ملغى» (the count row itself is never touched). allowed_branch None = any (admin)."""
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise LedgerError(_("سبب الإلغاء مطلوب"))
    with db.immediate(con):
        row = con.execute("SELECT * FROM cash_counts WHERE id=?", (count_id,)).fetchone()
        if not row:
            raise LedgerError(_("العدّ غير موجود"))
        if allowed_branch is not None and row["branch_id"] != allowed_branch:
            raise PermissionError
        if con.execute("SELECT 1 FROM cash_voids WHERE count_id=?", (count_id,)).fetchone():
            raise LedgerError(_("هذا العدّ ملغى بالفعل"))
        con.execute("INSERT INTO cash_voids(count_id, voided_at, voided_by, reason) VALUES(?,?,?,?)",
                    (count_id, db.now_s(), user["id"], reason))
    return row


SELECT = """SELECT c.*, u.full_name user_name, b.name branch_name, v.reason void_reason, v.voided_at,
                   vu.full_name voided_by_name
            FROM cash_counts c JOIN users u ON u.id=c.created_by JOIN branches b ON b.id=c.branch_id
            LEFT JOIN cash_voids v ON v.count_id=c.id LEFT JOIN users vu ON vu.id=v.voided_by"""


def get(con, count_id):
    return con.execute(SELECT + " WHERE c.id=?", (count_id,)).fetchone()


def recent(con, branch_id, user=None, limit=10):
    """Last counts of a branch; with user: only that user's counts of the last 24 hours (sellers)."""
    sql, args = SELECT + " WHERE c.branch_id=?", [branch_id]
    if user is not None:
        since = (db.now() - dt.timedelta(hours=24)).strftime(db.FMT)
        sql += " AND c.created_by=? AND c.counted_at>=?"
        args += [user["id"], since]
    return con.execute(sql + " ORDER BY c.id DESC LIMIT ?", (*args, limit)).fetchall()


def query(con, branch_id=None, date_from=None, date_to=None, user_id=None, result=None, show_voided=False):
    sql, args = SELECT + " WHERE 1=1", []
    if branch_id is not None:
        sql += " AND c.branch_id=?"; args.append(branch_id)
    if date_from:
        sql += " AND c.counted_at>=?"; args.append(date_from + " 00:00:00")
    if date_to:
        sql += " AND c.counted_at<=?"; args.append(date_to + " 23:59:59")
    if user_id:
        sql += " AND c.created_by=?"; args.append(user_id)
    if result in RESULT_LABELS:
        sql += " AND c.result=?"; args.append(result)
    if not show_voided:
        sql += " AND v.count_id IS NULL"
    return con.execute(sql + " ORDER BY c.counted_at, c.id", args).fetchall()


def totals(rows):
    """Totals over the non-voided rows (voided rows may be listed but never counted)."""
    live = [r for r in rows if not r["voided_at"]]
    short = [r for r in live if r["result"] == "short"]
    surplus = [r for r in live if r["result"] == "surplus"]
    out = {"n": len(live), "short_n": len(short), "short": -sum(r["diff"] for r in short),
           "surplus_n": len(surplus), "surplus": sum(r["diff"] for r in surplus),
           "net": sum(r["diff"] for r in live), "voided": len(rows) - len(live)}
    per_user = {}
    for r in live:
        u = per_user.setdefault(r["user_name"], {"user": r["user_name"], "n": 0, "short_n": 0, "short": 0,
                                                 "surplus_n": 0, "surplus": 0})
        u["n"] += 1
        if r["result"] == "short":
            u["short_n"] += 1; u["short"] -= r["diff"]
        elif r["result"] == "surplus":
            u["surplus_n"] += 1; u["surplus"] += r["diff"]
    out["users"] = sorted(per_user.values(), key=lambda u: (-u["short"], u["user"]))
    return out


def last_per_branch(con):
    """{branch_id: row} — the latest non-voided count of each branch (admin landing line)."""
    out = {}
    for r in con.execute(SELECT + """ WHERE v.count_id IS NULL AND c.id IN
                                       (SELECT MAX(x.id) FROM cash_counts x
                                        WHERE NOT EXISTS (SELECT 1 FROM cash_voids y WHERE y.count_id=x.id)
                                        GROUP BY x.branch_id)"""):
        out[r["branch_id"]] = r
    return out


def denomination_list(row):
    """[(label, count, piastres)] for display."""
    if not row["denominations"]:
        return []
    d = json.loads(row["denominations"])
    out = [(_("{amount} جنيه").format(amount=n), d[str(n)], n * 100 * d[str(n)]) for n in NOTES if d.get(str(n))]
    if d.get("coins"):
        out.append((_("فكة / عملات"), None, d["coins"]))
    return out
