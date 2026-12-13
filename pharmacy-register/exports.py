"""Excel (openpyxl): inspection exports, full dump, drug master import + template."""
import io
import re

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

import db
import ledger
from ledger import LedgerError, TYPE_LABELS

BOLD = Font(bold=True)
HEAD_FILL = PatternFill("solid", fgColor="DDEBF7")
THIN = Side(style="thin", color="999999")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


def _title(s):
    return re.sub(r"[\[\]:*?/\\]", " ", s)[:31] or "Sheet"


def new_sheet(wb, title, info, columns):
    """RTL sheet with an info block, a styled+frozen header row. Returns the worksheet."""
    ws = wb.create_sheet()
    ws.title = _title(title)
    ws.sheet_view.rightToLeft = True
    r = 1
    for label, value in info:
        ws.cell(r, 1, label).font = BOLD
        ws.cell(r, 2, value)
        r += 1
    r += 1
    for i, (head, width) in enumerate(columns, 1):
        c = ws.cell(r, i, head)
        c.font, c.fill, c.border = BOLD, HEAD_FILL, BORDER
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(i)].width = width
    ws.freeze_panes = ws.cell(r + 1, 1)
    ws.print_title_rows = f"{r}:{r}"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    return ws


def add_row(ws, values):
    ws.append(values)
    for c in ws[ws.max_row]:
        c.border = BORDER


def info_block(con, title, branch_name, date_from, date_to, user):
    period = f"من {date_from or 'البداية'} إلى {date_to or 'اليوم'}"
    return [("التقرير", title), ("الصيدلية", db.get_setting(con, "pharmacy_name")),
            ("الفرع", branch_name), ("الفترة", period),
            ("وقت التصدير", db.now_s()), ("بواسطة", user["full_name"])]


def book():
    wb = Workbook()
    wb.remove(wb.active)
    return wb


def _txt(v):
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return "" if v is None else str(v).strip()


def save(wb):
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def yes(v):
    return "نعم" if v else ""


def rx_flag(m):
    if not m["rx_image"]:
        return "لا"
    return "نعم (مؤرشفة ومحذوفة من الخادم)" if m["rx_deleted_at"] else "نعم"


def entry_cells(m):
    """(quantity as entered, unit name); a mixed entry goes as text in the first cell."""
    if m["entry_main"] and m["entry_sub"]:
        return ledger.entered_text(m), ""
    if m["entry_sub"]:
        return m["entry_sub"], m["unit_sub"]
    return m["entry_main"], m["unit_main"]


def pack_text(d):
    """'3 شريط/علبة، 10 قرص/شريط' (or '1 علبة' style for no sub unit)."""
    if d["sub_per_main"] == 1:
        return f"بالـ{d['main_unit']} فقط"
    return f"{d['sub_per_main']} {d['sub_unit']}/{d['main_unit']}، {d['tabs_per_sub']} قرص/{d['sub_unit']}"


SUB_COL = ("الكمية بالوحدة الصغرى", 12)


def sales_log(con, user, branch_id, branch_name, date_from, date_to, drug_id=None, q=None):
    wb = book()
    cols = [("م", 6), ("التاريخ", 12), ("الوقت", 9), ("الفرع", 14), ("كود الصنف", 11), ("اسم الصنف", 26),
            ("الكمية", 8), ("الوحدة", 8), SUB_COL, ("اسم العميل", 24), ("التليفون", 14), ("الرقم القومي", 17),
            ("المحافظة", 13), ("العنوان", 24), ("الطبيب", 18), ("تاريخ الروشتة", 13), ("صورة روشتة", 12),
            ("البائع", 18), ("تسجيل متأخر", 11), ("وقت الإدخال الفعلي", 19), ("ملغاة (معكوسة)", 12),
            ("سبب الإلغاء", 24), ("رقم القيد", 9)]
    ws = new_sheet(wb, "سجل المبيعات", info_block(con, "سجل مبيعات أدوية الجدول", branch_name,
                                                 date_from, date_to, user), cols)
    rows = ledger.query_movements(con, branch_id, date_from, date_to, drug_id, "sale", q)
    for i, m in enumerate(rows, 1):
        add_row(ws, [i, m["moved_at"][:10], m["moved_at"][11:16], m["branch_name"], m["code"],
                     f"{m['trade_name']} {m['strength']}".strip(), *entry_cells(m), -m["qty"], m["customer_name"],
                     m["customer_phone"], m["national_id"], m["governorate"], m["address"],
                     m["doctor_name"], m["rx_date"], rx_flag(m), m["user_name"], yes(m["is_late"]),
                     m["created_at"], yes(m["reversed_by"]), m["reversal_reason"], m["id"]])
    add_row(ws, ["", "", "", "", "", "الإجمالي بالوحدة الصغرى (غير الملغى)", "", "",
                 sum(-m["qty"] for m in rows if not m["reversed_by"])])
    return save(wb), len(rows)


def receipts_log(con, user, branch_id, branch_name, date_from, date_to, drug_id=None, supplier_id=None,
                 invoice=None):
    wb = book()
    cols = [("م", 6), ("التاريخ", 12), ("الوقت", 8), ("الفرع", 14), ("كود الصنف", 11), ("اسم الصنف", 26),
            ("الكمية", 8), ("الوحدة", 8), SUB_COL, ("المورد", 22), ("رقم فاتورة الشراء (بي كونيكت)", 20),
            ("رقم التشغيلة", 14), ("تاريخ الصلاحية", 13), ("استلم بواسطة", 18), ("تسجيل متأخر", 11),
            ("وقت الإدخال الفعلي", 19), ("ملغاة (معكوسة)", 12), ("سبب الإلغاء", 24), ("رقم القيد", 9)]
    ws = new_sheet(wb, "سجل الوارد", info_block(con, "سجل الوارد", branch_name, date_from, date_to, user), cols)
    rows = ledger.query_movements(con, branch_id, date_from, date_to, drug_id, "receipt",
                                  supplier_id=supplier_id, invoice=invoice)
    for i, m in enumerate(rows, 1):
        add_row(ws, [i, m["moved_at"][:10], m["moved_at"][11:16], m["branch_name"], m["code"],
                     f"{m['trade_name']} {m['strength']}".strip(), *entry_cells(m), m["qty"], m["supplier"],
                     m["invoice_no"], m["batch_no"], m["expiry_date"], m["user_name"], yes(m["is_late"]),
                     m["created_at"], yes(m["reversed_by"]), m["reversal_reason"], m["id"]])
    add_row(ws, ["", "", "", "", "", "الإجمالي بالوحدة الصغرى (غير الملغى)", "", "",
                 sum(m["qty"] for m in rows if not m["reversed_by"])])
    return save(wb), len(rows)


def ref_text(m):
    if m["type"] in ("sale", "return"):
        doc = f" — الطبيب {m['doctor_name']} روشتة {m['rx_date']}" if m["doctor_name"] else ""
        return f"{m['customer_name'] or ''} {m['customer_phone'] or ''}".strip() + doc
    if m["type"] == "receipt":
        return f"{m['supplier'] or ''} فاتورة {m['invoice_no'] or '-'} تشغيلة {m['batch_no'] or '-'}"
    return m["notes"]


def drug_register(con, user, branch_id, branch_name, date_from, date_to, drug_id=None):
    wb = book()
    drugs = con.execute("SELECT * FROM drugs WHERE (? IS NULL OR id=?) ORDER BY code",
                        (drug_id, drug_id)).fetchall()
    cols = [("التاريخ", 12), ("الوقت", 8), ("نوع الحركة", 18), ("البيان", 34), ("الكمية كما أُدخلت", 16),
            ("وارد (وحدة صغرى)", 10), ("منصرف (وحدة صغرى)", 10), ("الرصيد", 18), ("الرصيد بالوحدة الصغرى", 12),
            ("المستخدم", 18), ("متأخر", 7), ("ملغاة", 7), ("رقم القيد", 9)]
    for d in drugs:
        opening, rows, closing = ledger.item_card(con, branch_id, d["id"], date_from, date_to)
        if not rows and not opening and not drug_id:
            continue
        info = info_block(con, f"دفتر صنف: {d['trade_name']} {d['strength']} ({d['code']})",
                          branch_name, date_from, date_to, user) + [("العبوة", pack_text(d))]
        ws = new_sheet(wb, f"{d['code']} {d['trade_name']}", info, cols)
        add_row(ws, ["", "", "رصيد أول المدة", "", "", "", "", ledger.dfmt(d, opening), opening])
        for m, run in rows:
            label = TYPE_LABELS[m["type"]] + (f" ← {TYPE_LABELS[m['orig_type']]} #{m['reversal_of']}"
                                              if m["reversal_of"] else "")
            add_row(ws, [m["moved_at"][:10], m["moved_at"][11:16], label, ref_text(m),
                         ("+" if m["qty"] > 0 else "-") + ledger.entered_text(m),
                         m["qty"] if m["qty"] > 0 else "", -m["qty"] if m["qty"] < 0 else "",
                         ledger.dfmt(d, run), run, m["user_name"], yes(m["is_late"]), yes(m["reversed_by"]), m["id"]])
        add_row(ws, ["", "", "رصيد آخر المدة", "", "", sum(m["qty"] for m, _ in rows if m["qty"] > 0),
                     -sum(m["qty"] for m, _ in rows if m["qty"] < 0), ledger.dfmt(d, closing), closing])
    if not wb.sheetnames:
        new_sheet(wb, "لا توجد حركات", info_block(con, "دفتر الأصناف", branch_name, date_from, date_to, user),
                  [("لا توجد حركات في الفترة", 30)])
    return save(wb)


def stock_summary(con, user, branches, upto_date=None):
    """branches: list of branch rows (one or all). Per branch: boxes, loose strips, total strips."""
    wb = book()
    upto = (upto_date + " 23:59:59") if upto_date else None
    bal = ledger.balances(con, upto=upto)
    groups = list(branches) + ([{"id": None, "name": "الإجمالي"}] if len(branches) > 1 else [])
    cols = [("كود", 9), ("الصنف", 24), ("المادة الفعالة", 18), ("التركيز", 10), ("الوحدة الكبرى", 9),
            ("الوحدة الصغرى", 9), ("وحدة صغرى في الكبرى", 10), ("أقراص في الوحدة الصغرى", 10)]
    for gr in groups:
        cols += [(f"{gr['name']}: وحدات كبرى", 11), (f"{gr['name']}: وحدات صغرى فرط", 11),
                 (f"{gr['name']}: الإجمالي بالوحدة الصغرى", 13)]
    cols += [("حد الطلب (وحدة كبرى)", 10), ("الحالة", 12)]
    name = branches[0]["name"] if len(branches) == 1 else "كل الفروع"
    ws = new_sheet(wb, "ملخص الأرصدة", info_block(con, f"ملخص الأرصدة حتى {upto_date or 'الآن'}", name,
                                                 None, upto_date, user), cols)
    for d in con.execute("SELECT * FROM drugs ORDER BY active DESC, code"):
        spm = d["sub_per_main"]
        qs = [bal.get((b["id"], d["id"]), 0) for b in branches]
        cells = []
        for q in qs + ([sum(qs)] if len(branches) > 1 else []):
            boxes, loose = divmod(q, spm)
            cells += [boxes, loose if spm > 1 else "", q]
        low = any(q <= d["min_stock"] * spm for q in qs)
        add_row(ws, [d["code"], d["trade_name"], d["ingredient"], d["strength"], d["main_unit"],
                     d["sub_unit"] if spm > 1 else "", spm, d["tabs_per_sub"] if spm > 1 else "", *cells,
                     d["min_stock"], "غير مفعّل" if not d["active"] else ("أقل من الحد" if low else "")])
    return save(wb)


def stocktake_report(con, user, branch_id, branch_name, date_from=None, date_to=None, stocktake_id=None):
    wb = book()
    cols = [("رقم الجرد", 9), ("التاريخ", 17), ("الفرع", 14), ("بواسطة", 18), ("كود", 9), ("الصنف", 26),
            ("رصيد النظام", 16), ("المعدود", 16), ("الفرق", 16), ("الفرق بالوحدة الصغرى", 11), ("السبب", 30)]
    ws = new_sheet(wb, "تقرير الجرد", info_block(con, "تقرير الجرد", branch_name, date_from, date_to, user), cols)
    sql = """SELECT s.id, s.taken_at, b.name bname, u.full_name, d.code, d.trade_name, l.system_qty,
                    l.counted_qty, l.diff, l.reason, d.sub_per_main, d.main_unit, d.sub_unit
             FROM stocktake_lines l JOIN stocktakes s ON s.id=l.stocktake_id JOIN branches b ON b.id=s.branch_id
             JOIN users u ON u.id=s.created_by JOIN drugs d ON d.id=l.drug_id WHERE 1=1"""
    args = []
    if branch_id is not None:
        sql += " AND s.branch_id=?"; args.append(branch_id)
    if stocktake_id:
        sql += " AND s.id=?"; args.append(stocktake_id)
    if date_from:
        sql += " AND s.taken_at >= ?"; args.append(date_from + " 00:00:00")
    if date_to:
        sql += " AND s.taken_at <= ?"; args.append(date_to + " 23:59:59")
    for r in con.execute(sql + " ORDER BY s.id, d.code", args):
        add_row(ws, [*list(r)[:6], ledger.dfmt(r, r["system_qty"]), ledger.dfmt(r, r["counted_qty"]),
                     ledger.dfmt(r, r["diff"]), r["diff"], r["reason"]])
    return save(wb)


def full_dump(con, user):
    wb = book()
    tables = ["branches", "users", "drugs", "suppliers", "movements", "stocktakes", "stocktake_lines",
              "rx_image_status", "settings", "audit_log"]
    for t in tables:
        cur = con.execute(f"SELECT * FROM {t} ORDER BY 1")
        names = [c[0] for c in cur.description if c[0] != "password_hash"]
        ws = new_sheet(wb, t, [("الجدول", t), ("وقت التصدير", db.now_s()), ("بواسطة", user["full_name"])],
                       [(n, 16) for n in names])
        for r in cur:
            ws.append([r[n] for n in names])
    return save(wb)


# ---------- drug master import ----------
IMPORT_COLS = ["الكود", "الاسم التجاري", "المادة الفعالة", "التركيز", "الوحدة الكبرى", "الوحدة الصغرى",
               "عدد الوحدات الصغرى في الكبرى", "عدد الأقراص في الوحدة الصغرى", "الجدول/التصنيف",
               "حد الطلب (بالوحدة الكبرى)"]
OPEN_MAIN, OPEN_SUB = "رصيد افتتاحي بالوحدة الكبرى - ", "رصيد افتتاحي بالوحدة الصغرى - "


def import_template(con):
    wb = Workbook()
    ws = wb.active
    ws.title = "الأصناف"
    ws.sheet_view.rightToLeft = True
    branches = con.execute("SELECT name FROM branches WHERE active=1 ORDER BY id").fetchall()
    heads = IMPORT_COLS + [p + b["name"] for b in branches for p in (OPEN_MAIN, OPEN_SUB)]
    ws.append(heads)
    ws.append(["101", "مثال: ترامادول", "Tramadol", "50mg", "علبة", "شريط", 3, 10, "جدول 1", 5]
              + [0] * (2 * len(branches)))
    ws.append(["102", "مثال: أمبول", "Nalbuphine", "20mg", "أمبول", "", 1, 1, "جدول 1", 10]
              + [0] * (2 * len(branches)))
    for i, h in enumerate(heads, 1):
        ws.cell(1, i).font, ws.cell(1, i).fill = BOLD, HEAD_FILL
        ws.cell(1, i).alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[get_column_letter(i)].width = 16
    ws.row_dimensions[1].height = 48
    ws.freeze_panes = "A2"
    return save(wb)


def import_drugs(con, user, data):
    """Upsert drugs by code; optional opening balance per branch in main + sub units (only if that
    branch/drug has no movements yet). All-or-nothing. Returns a summary string."""
    try:
        ws = load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[0]
    except Exception:
        raise LedgerError("الملف ليس ملف Excel صالح (.xlsx)") from None
    rows = list(ws.iter_rows(values_only=True))
    if not rows or [str(h or "").strip() for h in rows[0][:len(IMPORT_COLS)]] != IMPORT_COLS:
        raise LedgerError("أعمدة الملف لا تطابق القالب. نزّل القالب الجديد واستخدمه.")
    branches = {b["name"]: b["id"] for b in con.execute("SELECT id, name FROM branches")}
    open_cols = {}  # column index -> (branch_id, 'main'|'sub')
    for i, h in enumerate(rows[0]):
        h = str(h or "").strip()
        for prefix, kind in ((OPEN_MAIN, "main"), (OPEN_SUB, "sub")):
            if h.startswith(prefix):
                name = h[len(prefix):]
                if name not in branches:
                    raise LedgerError(f"عمود لفرع غير موجود: {name}")
                open_cols[i] = (branches[name], kind)
    errors, items = [], []
    for n, r in enumerate(rows[1:], 2):
        r = list(r) + [None] * (len(rows[0]) - len(r))
        code, name = _txt(r[0]), _txt(r[1])
        if not code and not name:
            continue
        if not code or not name:
            errors.append(f"سطر {n}: الكود والاسم مطلوبان")
            continue
        try:
            spm = ledger.parse_qty(_txt(r[6]) or "1")
            tabs = ledger.parse_qty(_txt(r[7]) or "1")
            min_stock = ledger.parse_qty(_txt(r[9]) or "0", True)
            opening = {}
            for i, (b, kind) in open_cols.items():
                opening.setdefault(b, {"main": 0, "sub": 0})[kind] = ledger.parse_qty(_txt(r[i]) or "0", True)
        except LedgerError:
            errors.append(f"سطر {n}: الأعداد (العبوة / حد الطلب / الرصيد الافتتاحي) يجب أن تكون أرقامًا صحيحة")
            continue
        if spm == 1 and any(o["sub"] for o in opening.values()):
            errors.append(f"سطر {n}: الصنف ليس له وحدة صغرى ولا يصح رصيد افتتاحي بالوحدة الصغرى")
            continue
        main_u, sub_u = _txt(r[4]) or "علبة", _txt(r[5]) or "شريط"
        items.append((code, name, _txt(r[2]), _txt(r[3]), main_u, sub_u, spm, tabs, _txt(r[8]), min_stock, opening))
    if errors:
        raise LedgerError(" — ".join(errors[:15]))
    added = updated = openings = skipped = 0
    with db.immediate(con):
        for code, name, ingr, strength, main_u, sub_u, spm, tabs, sched, min_stock, opening in items:
            row = con.execute("SELECT * FROM drugs WHERE code=?", (code,)).fetchone()
            if row:
                if row["sub_per_main"] != spm and has_history(con, row["id"]):
                    raise LedgerError(f"الصنف {code} {row['trade_name']} له حركات ولا يمكن تغيير عدد "
                                      f"{row['sub_unit']} في {row['main_unit']} ({row['sub_per_main']} ← {spm}). "
                                      "أوقف الصنف وأنشئ صنفًا جديدًا بكود مختلف.")
                con.execute("""UPDATE drugs SET trade_name=?, ingredient=?, strength=?, main_unit=?, sub_unit=?,
                               sub_per_main=?, tabs_per_sub=?, schedule=?, min_stock=? WHERE id=?""",
                            (name, ingr, strength, main_u, sub_u, spm, tabs, sched, min_stock, row["id"]))
                did, updated = row["id"], updated + 1
            else:
                did = con.execute("""INSERT INTO drugs(code, trade_name, ingredient, strength, main_unit, sub_unit,
                                     sub_per_main, tabs_per_sub, schedule, min_stock) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                                  (code, name, ingr, strength, main_u, sub_u, spm, tabs, sched, min_stock)).lastrowid
                added += 1
            drug = con.execute("SELECT * FROM drugs WHERE id=?", (did,)).fetchone()
            for b, o in opening.items():
                if not (o["main"] or o["sub"]):
                    continue
                if con.execute("SELECT 1 FROM movements WHERE branch_id=? AND drug_id=? LIMIT 1", (b, did)).fetchone():
                    skipped += 1
                    continue
                ledger._insert(con, branch_id=b, drug_id=did, type="opening", qty=o["main"] * spm + o["sub"],
                               created_by=user["id"], notes="رصيد افتتاحي من ملف الاستيراد",
                               **ledger.pack_fields(drug, o["main"], o["sub"]))
                openings += 1
        summary = f"أصناف جديدة {added}، محدّثة {updated}، أرصدة افتتاحية {openings}" + \
                  (f"، تم تجاهل {skipped} رصيد افتتاحي لأصناف لها حركات بالفعل" if skipped else "")
        db.audit(con, user, "drug_import", summary)
    return summary


def has_history(con, drug_id):
    return bool(con.execute("SELECT 1 FROM movements WHERE drug_id=? UNION ALL "
                            "SELECT 1 FROM stocktake_lines WHERE drug_id=? LIMIT 1", (drug_id, drug_id)).fetchone())
