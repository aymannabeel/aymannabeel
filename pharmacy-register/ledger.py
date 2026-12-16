"""Stock ledger: the only code that inserts movements. Balances are always SUM(qty)."""
import datetime as dt
import re

import db
from i18n import N_, _
from i18n import unit as unit_label  # display name of a unit word ("unit" is a local name below)

# Labels stay Arabic here (exports, audit details); translate where displayed: _(TYPE_LABELS[t]).
TYPE_LABELS = {
    "opening": N_("رصيد افتتاحي"), "receipt": N_("وارد"), "sale": N_("بيع"), "return": N_("مرتجع من عميل"),
    "transfer_out": N_("تحويل صادر"), "transfer_in": N_("تحويل وارد"), "adjustment": N_("تسوية جرد"),
    "disposal": N_("إعدام / تالف / منتهي"), "reversal": N_("عكس قيد"),
}
SIGN = {"opening": 1, "receipt": 1, "return": 1, "transfer_in": 1,
        "sale": -1, "transfer_out": -1, "disposal": -1}
LATE_ALLOWED = {"sale", "receipt"}

# Stored as the Arabic name (validation, existing rows, customer lookup); only the label is translated: _(gv).
GOVERNORATES = [
    N_("القاهرة"), N_("الجيزة"), N_("الإسكندرية"), N_("القليوبية"), N_("الشرقية"), N_("الدقهلية"), N_("الغربية"),
    N_("المنوفية"), N_("البحيرة"), N_("كفر الشيخ"), N_("دمياط"), N_("بورسعيد"), N_("الإسماعيلية"), N_("السويس"),
    N_("الفيوم"), N_("بني سويف"), N_("المنيا"), N_("أسيوط"), N_("سوهاج"), N_("قنا"), N_("الأقصر"), N_("أسوان"),
    N_("البحر الأحمر"), N_("الوادي الجديد"), N_("مطروح"), N_("شمال سيناء"), N_("جنوب سيناء"),
]

_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


class LedgerError(Exception):
    """User-facing validation / business-rule error (message already in the UI language)."""


def digits(s):
    """Arabic-Indic -> ASCII digits, drop spaces and dashes."""
    return re.sub(r"[\s\-]", "", (s or "").translate(_DIGITS))


_AR_FOLD = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ة": "ه", "ى": "ي", "ـ": None})


def norm_ar(s):
    """Fold Arabic spelling variants for duplicate checks: hamza/madda alef -> ا, ة -> ه, ى -> ي,
    no tatweel or diacritics, single spaces, case-insensitive Latin."""
    s = re.sub(r"[\u0610-\u061A\u064B-\u065F\u0670]", "", (s or "").translate(_AR_FOLD))
    return re.sub(r"\s+", " ", s).strip().casefold()


def parse_qty(raw, allow_zero=False):
    s = digits(str(raw if raw is not None else ""))
    if not re.fullmatch(r"\d{1,6}", s):
        raise LedgerError(_("الكمية يجب أن تكون رقمًا صحيحًا"))
    q = int(s)
    if q == 0 and not allow_zero:
        raise LedgerError(_("الكمية يجب أن تكون أكبر من صفر"))
    return q


def check_phone(raw, landline_ok=False):
    p = digits(raw)
    if re.fullmatch(r"01[0125]\d{8}", p):
        return p
    if landline_ok and re.fullmatch(r"0\d{7,9}", p):
        return p
    raise LedgerError(_("رقم الموبايل غير صحيح (11 رقم يبدأ بـ 010 أو 011 أو 012 أو 015)")
                      if not landline_ok else _("رقم التليفون غير صحيح"))


def check_national_id(raw):
    n = digits(raw)
    if not re.fullmatch(r"\d{14}", n):
        raise LedgerError(_("الرقم القومي يجب أن يكون 14 رقمًا"))
    if n[0] not in "23":
        raise LedgerError(_("الرقم القومي غير صحيح (أول رقم يجب أن يكون 2 أو 3)"))
    try:
        born = dt.date((1900 if n[0] == "2" else 2000) + int(n[1:3]), int(n[3:5]), int(n[5:7]))
    except ValueError:
        raise LedgerError(_("تاريخ الميلاد داخل الرقم القومي غير صحيح")) from None
    if born > db.now().date():
        raise LedgerError(_("تاريخ الميلاد داخل الرقم القومي في المستقبل"))
    return n


def parse_date(raw, label):
    s = re.sub(r"\s", "", (raw or "").translate(_DIGITS))
    if not s:
        return None
    if re.fullmatch(r"\d{8}", s):  # compact form; Python 3.10 only parses YYYY-MM-DD
        s = f"{s[:4]}-{s[4:6]}-{s[6:]}"
    try:
        return dt.date.fromisoformat(s).isoformat()
    except ValueError:
        raise LedgerError(_("{label}: تاريخ غير صحيح").format(label=_(label))) from None


def business_time(con, role, raw, allowed=True):
    """Return (moved_at str, is_late). Future refused; sellers limited to the late window."""
    n = db.now()
    raw = " ".join((raw or "").translate(_DIGITS).replace("T", " ").split())  # keep dashes: Python 3.10 needs them
    if not raw:
        return n.strftime(db.FMT), 0
    if not allowed:
        raise LedgerError(_("لا يمكن التسجيل بتاريخ سابق لهذا النوع من الحركات"))
    try:
        t = dt.datetime.fromisoformat(raw).replace(tzinfo=None, microsecond=0)
    except ValueError:
        raise LedgerError(_("تاريخ ووقت التسجيل المتأخر غير صحيح")) from None
    if t > n + dt.timedelta(minutes=2):
        raise LedgerError(_("لا يمكن التسجيل بتاريخ أو وقت في المستقبل"))
    hours = int(db.get_setting(con, "late_window_hours") or 24)
    if role == "seller" and t < n - dt.timedelta(hours=hours):
        raise LedgerError(_("البائع يمكنه التسجيل المتأخر حتى {hours} ساعة فقط. اطلب من الصيدلي تسجيلها").format(hours=hours))
    return t.strftime(db.FMT), int(t < n - dt.timedelta(minutes=10))


# ---------- units ----------
def fmt_qty(q, spm=1, main="علبة", sub="شريط"):
    """Sub-unit integer -> 'N علبة + M شريط' (zero parts omitted; main unit only when spm == 1).
    Known unit words are shown in the UI language (exports run under i18n.arabic())."""
    q, spm = int(q or 0), max(int(spm or 1), 1)
    neg, q = q < 0, abs(q)
    if spm == 1:
        return f"{'-' if neg else ''}{q} {unit_label(main, q)}"
    b, r = divmod(q, spm)
    parts = ([f"{b} {unit_label(main, b)}"] if b else []) + ([f"{r} {unit_label(sub, r)}"] if r else [])
    text = " + ".join(parts) or f"0 {unit_label(main, 0)}"
    return ("-" + (f"({text})" if len(parts) > 1 else text)) if neg else text


def fmt_diff(q, spm=1, main="علبة", sub="شريط"):
    """Signed difference (counted - system) as RTL-friendly words: 'عجز …' / 'زيادة …' / 'مطابق'."""
    q = int(q or 0)
    if q == 0:
        return _("مطابق")
    return (_("عجز {qty}") if q < 0 else _("زيادة {qty}")).format(qty=fmt_qty(abs(q), spm, main, sub))


def diff_kind(q):
    """CSS hook for a difference: 'short' / 'surplus' / 'match'."""
    q = int(q or 0)
    return "short" if q < 0 else "surplus" if q > 0 else "match"


def ddiff(drug, q):
    """fmt_diff with the drug master's pack definition."""
    return fmt_diff(q, drug["sub_per_main"], drug["main_unit"], drug["sub_unit"])


def dfmt(drug, q):
    """Format with the drug master's current pack definition."""
    return fmt_qty(q, drug["sub_per_main"], drug["main_unit"], drug["sub_unit"])


def mfmt(m, q):
    """Format with a movement row's pack snapshot."""
    return fmt_qty(q, m["spm"], m["unit_main"], m["unit_sub"])


def entered_text(m):
    """The quantity exactly as the user typed it, e.g. '1 شريط' or '2 علبة + 1 شريط'."""
    parts = ([f"{m['entry_main']} {unit_label(m['unit_main'], m['entry_main'])}"] if m["entry_main"] else []) + \
            ([f"{m['entry_sub']} {unit_label(m['unit_sub'], m['entry_sub'])}"] if m["entry_sub"] else [])
    return " + ".join(parts) or "0"


def parse_entry(drug, data, mode):
    """Quantity from a form -> (entry_main, entry_sub, total_in_sub_units).
    mode 'main': main units only (receipts). 'unit': qty + unit toggle (sales).
    'mixed': qty (main) + qty_sub (sub), either may be blank (return/disposal/transfer/opening)."""
    spm = drug["sub_per_main"]
    if mode == "main":
        m, s_ = parse_qty(data.get("qty")), 0
    elif mode == "unit":
        q = parse_qty(data.get("qty"))
        unit = data.get("unit") or "main"
        if unit not in ("main", "sub"):
            raise LedgerError(_("اختر الوحدة"))
        if unit == "sub" and spm == 1:
            raise LedgerError(_("هذا الصنف يُصرف بـ{unit} فقط").format(unit=unit_label(drug["main_unit"])))
        m, s_ = (q, 0) if unit == "main" else (0, q)
    else:
        m = parse_qty(data.get("qty") or "0", allow_zero=True)
        s_ = parse_qty(data.get("qty_sub") or "0", allow_zero=True)
        if s_ and spm == 1:
            raise LedgerError(_("هذا الصنف ليس له وحدة صغرى؛ اكتب الكمية بـ{unit}").format(unit=unit_label(drug["main_unit"])))
        if not m and not s_:
            raise LedgerError(_("الكمية يجب أن تكون أكبر من صفر"))
    return m, s_, m * spm + s_


def pack_fields(drug, entry_main, entry_sub):
    return dict(spm=drug["sub_per_main"], unit_main=drug["main_unit"],
                unit_sub=drug["sub_unit"] if drug["sub_per_main"] > 1 else "",
                entry_main=entry_main, entry_sub=entry_sub)


def balance(con, branch_id, drug_id, before=None):
    sql = "SELECT COALESCE(SUM(qty),0) FROM movements WHERE branch_id=? AND drug_id=?"
    args = [branch_id, drug_id]
    if before:
        sql += " AND moved_at < ?"
        args.append(before)
    return con.execute(sql, args).fetchone()[0]


def balances(con, branch_id=None, upto=None):
    """{(branch_id, drug_id): qty}."""
    sql, args = "SELECT branch_id, drug_id, SUM(qty) q FROM movements WHERE 1=1", []
    if branch_id is not None:
        sql += " AND branch_id=?"
        args.append(branch_id)
    if upto:
        sql += " AND moved_at <= ?"
        args.append(upto)
    sql += " GROUP BY branch_id, drug_id"
    return {(r["branch_id"], r["drug_id"]): r["q"] for r in con.execute(sql, args)}


def _claim_nonce(con, nonce):
    if not nonce:
        return
    try:
        con.execute("INSERT INTO submissions(nonce, at) VALUES(?, ?)", (nonce, db.now_s()))
    except Exception:
        raise LedgerError(_("تم تسجيل هذه العملية بالفعل (ضغطة مكررة)")) from None


def _active(con, table, id_, label):
    row = con.execute(f"SELECT * FROM {table} WHERE id=? AND active=1", (id_,)).fetchone()
    if not row:
        raise LedgerError(_("{label} غير موجود أو غير مفعّل").format(label=_(label)))
    return row


COLS = ("branch_id drug_id type qty moved_at created_at created_by is_late notes reversal_of "
        "linked_id stocktake_id customer_name customer_phone national_id governorate address "
        "doctor_name rx_date rx_image supplier_id invoice_no batch_no expiry_date "
        "spm unit_main unit_sub entry_main entry_sub").split()


def _insert(con, **f):
    f.setdefault("created_at", db.now_s())
    f.setdefault("moved_at", f["created_at"])
    f.setdefault("notes", "")
    keys = [k for k in COLS if k in f]
    cur = con.execute(f"INSERT INTO movements({','.join(keys)}) VALUES({','.join('?' * len(keys))})",
                      [f[k] for k in keys])
    return cur.lastrowid


def _need_stock(con, branch_id, drug, qty):
    """qty in sub units."""
    bal = balance(con, branch_id, drug["id"])
    if qty > bal:
        raise LedgerError(_("الكمية المطلوبة ({qty}) أكبر من الرصيد المتاح ({balance})").format(qty=dfmt(drug, qty),
                                                                                    balance=dfmt(drug, bal)))


def validate_fields(con, mtype, data, moved_at):
    """Type-specific fields from a raw form dict -> clean dict. moved_at = business date-time."""
    g = lambda k: (data.get(k) or "").strip()
    out = {}
    if mtype == "sale":
        if len(g("customer_name")) < 2:
            raise LedgerError(_("اسم العميل مطلوب"))
        if g("governorate") not in GOVERNORATES:
            raise LedgerError(_("اختر المحافظة"))
        if len(g("doctor_name")) < 2:
            raise LedgerError(_("اسم الطبيب مطلوب"))
        rx = parse_date(g("rx_date"), N_("تاريخ الروشتة"))
        if not rx:
            raise LedgerError(_("تاريخ الروشتة مطلوب"))
        out.update(customer_name=g("customer_name"),
                   customer_phone=check_phone(g("customer_phone"), bool(data.get("landline"))),
                   national_id=check_national_id(g("national_id")),
                   governorate=g("governorate"), address=g("address") or None,
                   doctor_name=g("doctor_name"), rx_date=check_rx_date(con, rx, moved_at))
    elif mtype == "receipt":
        sid = digits(str(data.get("supplier_id") or ""))
        if not sid.isdigit():
            raise LedgerError(_("اختر المورد"))
        invoice = g("invoice_no").translate(_DIGITS)
        if not invoice:
            raise LedgerError(_("رقم فاتورة الشراء (بي كونيكت) مطلوب"))
        out.update(supplier_id=int(sid), invoice_no=invoice, batch_no=g("batch_no") or None,
                   expiry_date=parse_date(g("expiry_date"), N_("تاريخ الصلاحية")))
    elif mtype == "return":
        if len(g("customer_name")) < 2:
            raise LedgerError(_("اسم العميل مطلوب للمرتجع"))
        out.update(customer_name=g("customer_name"),
                   customer_phone=digits(g("customer_phone")) or None)
    elif mtype == "disposal" and not g("notes"):
        raise LedgerError(_("سبب الإعدام / التلف مطلوب"))
    return out


def check_rx_date(con, rx, moved_at):
    """Prescription date: not in the future, not after the sale, not older than rx_max_age_days."""
    sale_day = dt.date.fromisoformat(moved_at[:10])
    d = dt.date.fromisoformat(rx)
    if d > db.now().date():
        raise LedgerError(_("تاريخ الروشتة لا يمكن أن يكون في المستقبل"))
    if d > sale_day:
        raise LedgerError(_("تاريخ الروشتة لا يمكن أن يكون بعد تاريخ البيع"))
    max_age = int(db.get_setting(con, "rx_max_age_days") or 0)
    if max_age and (sale_day - d).days > max_age:
        raise LedgerError(_("الروشتة قديمة: عمرها {age} يوم والحد الأقصى المسموح {max} أيام. لا يمكن الصرف عليها")
                          .format(age=(sale_day - d).days, max=max_age))
    return rx


def _check_receipt(con, branch_id, drug_id, f):
    """Active supplier + no duplicate (branch, drug, supplier, invoice) unless the earlier one was reversed."""
    _active(con, "suppliers", f["supplier_id"], N_("المورد"))
    dup = con.execute("""SELECT m.id FROM movements m LEFT JOIN movements r ON r.reversal_of = m.id
                         WHERE m.type='receipt' AND m.branch_id=? AND m.drug_id=? AND m.supplier_id=?
                         AND m.invoice_no = ? COLLATE NOCASE AND r.id IS NULL""",
                      (branch_id, drug_id, f["supplier_id"], f["invoice_no"])).fetchone()
    if dup:
        raise LedgerError(_("هذا الصنف مسجل وارد بالفعل من نفس المورد بنفس رقم الفاتورة {invoice} (حركة رقم {id}). "
                            "إن كان خطأ اعكس الحركة القديمة أولاً").format(invoice=f["invoice_no"], id=dup["id"]))


def post(con, user, branch_id, mtype, data, nonce=None, rx_image=None):
    """Record a single-branch movement (sale, receipt, return, disposal, opening).
    Returns (movement_id, new_balance)."""
    if mtype not in SIGN or mtype.startswith("transfer"):
        raise LedgerError(_("نوع حركة غير صحيح"))
    mode = {"sale": "unit", "receipt": "main"}.get(mtype, "mixed")
    if mode != "mixed":
        parse_qty(data.get("qty"))  # fail fast on a bad number
    moved_at, is_late = business_time(con, user["role"], data.get("moved_at"), mtype in LATE_ALLOWED)
    fields = validate_fields(con, mtype, data, moved_at)
    drug_id = int(digits(str(data.get("drug_id") or "0")) or 0)
    with db.immediate(con):
        _claim_nonce(con, nonce)
        _active(con, "branches", branch_id, N_("الفرع"))
        drug = _active(con, "drugs", drug_id, N_("الصنف"))
        em, es, qty = parse_entry(drug, data, mode)
        if mtype == "receipt":
            _check_receipt(con, branch_id, drug_id, fields)
        if SIGN[mtype] < 0:
            _need_stock(con, branch_id, drug, qty)
        mid = _insert(con, branch_id=branch_id, drug_id=drug_id, type=mtype, qty=SIGN[mtype] * qty,
                      moved_at=moved_at, is_late=is_late, created_by=user["id"],
                      notes=(data.get("notes") or "").strip(),
                      rx_image=rx_image if mtype == "sale" else None, **fields, **pack_fields(drug, em, es))
        return mid, balance(con, branch_id, drug_id)


def transfer(con, user, from_branch, to_branch, drug_id, qty_main="", qty_sub="", notes="", nonce=None):
    """Quantity in main + sub units. Writes a linked out/in pair in one transaction."""
    if int(from_branch) == int(to_branch):
        raise LedgerError(_("اختر فرعًا مختلفًا للتحويل"))
    with db.immediate(con):
        _claim_nonce(con, nonce)
        src = _active(con, "branches", from_branch, N_("الفرع"))
        dst = _active(con, "branches", to_branch, N_("الفرع المحوَّل إليه"))
        drug = _active(con, "drugs", drug_id, N_("الصنف"))
        em, es, qty = parse_entry(drug, {"qty": qty_main, "qty_sub": qty_sub}, "mixed")
        _need_stock(con, src["id"], drug, qty)
        t, pack = db.now_s(), pack_fields(drug, em, es)
        out_id = _insert(con, branch_id=src["id"], drug_id=drug_id, type="transfer_out", qty=-qty,
                         created_at=t, created_by=user["id"], notes=f"إلى {dst['name']}. {notes}".strip(), **pack)
        in_id = _insert(con, branch_id=dst["id"], drug_id=drug_id, type="transfer_in", qty=qty,
                        created_at=t, created_by=user["id"], linked_id=out_id,
                        notes=f"من {src['name']}. {notes}".strip(), **pack)
        return out_id, in_id


def get_movement(con, mid):
    return con.execute("""SELECT m.*, r.id AS reversed_by FROM movements m
                          LEFT JOIN movements r ON r.reversal_of = m.id WHERE m.id=?""", (mid,)).fetchone()


def reverse(con, user, mid, reason, allowed_branch=None):
    """Post compensating movement(s). allowed_branch=None means any branch (admin).
    Transfers are reversed as a pair, which touches two branches, so admin only."""
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise LedgerError(_("سبب العكس مطلوب"))
    with db.immediate(con):
        m = get_movement(con, mid)
        if not m or (allowed_branch is not None and m["branch_id"] != allowed_branch):
            raise LedgerError(_("الحركة غير موجودة"))
        if m["type"] == "reversal":
            raise LedgerError(_("لا يمكن عكس قيد عكس"))
        if m["reversed_by"]:
            raise LedgerError(_("هذه الحركة تم عكسها من قبل"))
        legs = [m]
        if m["type"] in ("transfer_out", "transfer_in"):
            if allowed_branch is not None:
                raise LedgerError(_("عكس التحويلات بين الفروع للمدير فقط"))
            other = con.execute("SELECT * FROM movements WHERE id=? OR linked_id=?",
                                (m["linked_id"] or 0, m["id"])).fetchone()
            legs.append(other)
        ids = []
        for leg in legs:
            drug = con.execute("SELECT * FROM drugs WHERE id=?", (leg["drug_id"],)).fetchone()
            if leg["qty"] > 0:
                _need_stock(con, leg["branch_id"], drug, leg["qty"])
            ids.append(_insert(con, branch_id=leg["branch_id"], drug_id=leg["drug_id"], type="reversal",
                               qty=-leg["qty"], created_by=user["id"], reversal_of=leg["id"], notes=reason,
                               spm=leg["spm"], unit_main=leg["unit_main"], unit_sub=leg["unit_sub"],
                               entry_main=leg["entry_main"], entry_sub=leg["entry_sub"]))
        db.audit(con, user, "reverse", f"عكس الحركة #{mid} ({TYPE_LABELS[m['type']]}): {reason}")
        return ids


def stocktake(con, user, branch_id, lines, notes="", nonce=None):
    """lines: [(drug_id, expected_system_qty_in_sub, counted_main_raw, counted_sub_raw, reason)].
    Both counted fields blank = not counted. Posts one adjustment movement per non-zero difference."""
    clean, errors = [], []
    drugs = {r["id"]: r for r in con.execute("SELECT * FROM drugs")}
    for drug_id, expected, main_raw, sub_raw, reason in lines:
        d = drugs.get(drug_id)
        if d is None or (not digits(main_raw) and not digits(sub_raw)):
            continue
        try:
            cm = parse_qty(main_raw or "0", allow_zero=True)
            cs = parse_qty(sub_raw or "0", allow_zero=True)
            if cs and d["sub_per_main"] == 1:
                raise LedgerError("")
        except LedgerError:
            errors.append(_("{name}: الكمية المعدودة غير صحيحة").format(name=d["trade_name"]))
            continue
        counted = cm * d["sub_per_main"] + cs
        if counted != int(expected) and not (reason or "").strip():
            errors.append(_("{name}: يوجد فرق ({diff}) ويجب كتابة السبب").format(name=d["trade_name"],
                                                                             diff=ddiff(d, counted - int(expected))))
        clean.append((d, int(expected), counted, (reason or "").strip()))
    if errors:
        raise LedgerError(" — ".join(errors))
    if not clean:
        raise LedgerError(_("لم يتم إدخال أي كمية معدودة"))
    with db.immediate(con):
        _claim_nonce(con, nonce)
        _active(con, "branches", branch_id, N_("الفرع"))
        changed = [d["trade_name"] for d, exp, _c, _r in clean if balance(con, branch_id, d["id"]) != exp]
        if changed:
            raise LedgerError(_("تغيّر رصيد بعض الأصناف أثناء الجرد (تم بيع أو استلام): {names}. راجع الكميات وأعد الحفظ.")
                              .format(names=_("، ").join(changed)))
        t = db.now_s()
        st_id = con.execute("INSERT INTO stocktakes(branch_id, taken_at, created_by, notes) VALUES(?,?,?,?)",
                            (branch_id, t, user["id"], notes.strip())).lastrowid
        for d, system, counted, reason in clean:
            diff = counted - system
            mid = None
            if diff:
                em, es = divmod(abs(diff), d["sub_per_main"])
                mid = _insert(con, branch_id=branch_id, drug_id=d["id"], type="adjustment", qty=diff,
                              created_at=t, created_by=user["id"], stocktake_id=st_id,
                              notes=f"جرد #{st_id}: {reason}", **pack_fields(d, em, es))
            con.execute("""INSERT INTO stocktake_lines(stocktake_id, drug_id, system_qty, counted_qty,
                           diff, reason, movement_id) VALUES(?,?,?,?,?,?,?)""",
                        (st_id, d["id"], system, counted, diff, reason, mid))
        db.audit(con, user, "stocktake", f"جرد #{st_id} فرع {branch_id}، {len(clean)} صنف")
        return st_id


MOVEMENT_SELECT = """
SELECT m.*, d.code, d.trade_name, d.strength, d.tabs_per_sub, b.name AS branch_name,
       u.full_name AS user_name, r.id AS reversed_by, r.notes AS reversal_reason,
       o.type AS orig_type, s.archived_at AS rx_archived_at, s.deleted_at AS rx_deleted_at,
       sp.name AS supplier, tb.name AS other_branch
FROM movements m
JOIN drugs d ON d.id = m.drug_id
JOIN branches b ON b.id = m.branch_id
JOIN users u ON u.id = m.created_by
LEFT JOIN movements r ON r.reversal_of = m.id
LEFT JOIN movements o ON o.id = m.reversal_of
LEFT JOIN rx_image_status s ON s.movement_id = m.id
LEFT JOIN suppliers sp ON sp.id = m.supplier_id
LEFT JOIN movements tl ON (m.type = 'transfer_in' AND tl.id = m.linked_id)
                       OR (m.type = 'transfer_out' AND tl.linked_id = m.id AND tl.type = 'transfer_in')
LEFT JOIN branches tb ON tb.id = tl.branch_id
"""


def query_movements(con, branch_id=None, date_from=None, date_to=None, drug_id=None, mtype=None,
                    q=None, limit=None, today_activity=None, supplier_id=None, invoice=None, hide_reversed=False):
    """mtype: one type or a tuple of types. hide_reversed: display/export filter only — drops movements that
    were later reversed AND the reversal rows themselves, so lists and totals show net real activity."""
    sql, args = MOVEMENT_SELECT + " WHERE 1=1", []
    if hide_reversed:
        sql += (" AND m.type <> 'reversal' AND NOT EXISTS (SELECT 1 FROM movements rr WHERE rr.reversal_of = m.id)")
    if branch_id is not None:
        sql += " AND m.branch_id = ?"; args.append(branch_id)
    if date_from:
        sql += " AND m.moved_at >= ?"; args.append(date_from + " 00:00:00")
    if date_to:
        sql += " AND m.moved_at <= ?"; args.append(date_to + " 23:59:59")
    if today_activity:  # business date today OR entered today
        sql += " AND (substr(m.moved_at,1,10) = ? OR substr(m.created_at,1,10) = ?)"
        args += [today_activity, today_activity]
    if drug_id:
        sql += " AND m.drug_id = ?"; args.append(drug_id)
    if mtype:
        types = (mtype,) if isinstance(mtype, str) else tuple(mtype)
        sql += f" AND m.type IN ({','.join('?' * len(types))})"; args += list(types)
    if supplier_id:
        sql += " AND m.supplier_id = ?"; args.append(supplier_id)
    if invoice:
        sql += " AND m.invoice_no LIKE ?"; args.append(f"%{invoice.strip().translate(_DIGITS)}%")
    if q:
        sql += " AND (m.customer_name LIKE ? OR m.customer_phone LIKE ? OR m.national_id LIKE ?)"
        args += [f"%{q}%", f"%{digits(q)}%", f"%{digits(q)}%"]
    if limit:  # newest `limit` rows, shown oldest-first
        sql = (f"SELECT * FROM ({sql} ORDER BY m.moved_at DESC, m.id DESC LIMIT {int(limit)}) "
               "ORDER BY moved_at, id")
    else:
        sql += " ORDER BY m.moved_at, m.id"
    return con.execute(sql, args).fetchall()


def item_card(con, branch_id, drug_id, date_from=None, date_to=None):
    """(opening balance before period, rows with running balance, closing)."""
    opening = balance(con, branch_id, drug_id, before=(date_from + " 00:00:00") if date_from else None) \
        if date_from else 0
    rows, run = [], opening
    for m in query_movements(con, branch_id, date_from, date_to, drug_id):
        run += m["qty"]
        rows.append((m, run))
    return opening, rows, run


def expiring(con, branch_id=None, days=90):
    """Receipt batches expiring within `days` (or already expired) where the branch still has stock."""
    limit = (db.now().date() + dt.timedelta(days=days)).isoformat()
    sql = """SELECT m.branch_id, b.name branch_name, d.trade_name, d.code, m.batch_no, m.expiry_date,
                    m.qty, (SELECT SUM(qty) FROM movements x WHERE x.branch_id=m.branch_id
                            AND x.drug_id=m.drug_id) AS stock
             FROM movements m JOIN drugs d ON d.id=m.drug_id JOIN branches b ON b.id=m.branch_id
             LEFT JOIN movements r ON r.reversal_of = m.id
             WHERE m.type='receipt' AND r.id IS NULL AND m.expiry_date IS NOT NULL AND m.expiry_date <= ?"""
    args = [limit]
    if branch_id is not None:
        sql += " AND m.branch_id=?"; args.append(branch_id)
    return [r for r in con.execute(sql + " ORDER BY m.expiry_date", args) if (r["stock"] or 0) > 0]
