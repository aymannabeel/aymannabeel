"""All HTTP routes. Every query that touches stock/movements goes through scope_branch()."""
import collections
import datetime as dt
import hashlib
import hmac
import io
import os
import re
import sqlite3
import tempfile
import threading
import time
import urllib.parse

from flask import (Blueprint, abort, current_app, flash, g, jsonify, redirect, render_template,
                   request, send_file, session, url_for)
from werkzeug.security import check_password_hash, generate_password_hash

import barcodes
import cash
import db
import exports
import i18n
import ledger
import storage
from app import (LOCK_WINDOW_MIN, client_ip, create_user, get_db, ip_locked, login_required, scope_branch,
                 user_lock_minutes)
from i18n import N_, _
from ledger import GOVERNORATES, TYPE_LABELS, LedgerError

bp = Blueprint("main", __name__)
STAFF = ("seller", "pharmacist", "admin")
PHARM = ("pharmacist", "admin")
ADMIN = ("admin",)


# ---------- helpers ----------
def branches(active_only=True):
    return get_db().execute("SELECT * FROM branches" + (" WHERE active=1" if active_only else "")
                            + " ORDER BY id").fetchall()


def branch_name(branch_id):
    """Stored/exported form (always Arabic for 'all'): audit details and Excel files. Screens use branch_label."""
    if branch_id is None:
        return "كل الفروع"
    row = get_db().execute("SELECT name FROM branches WHERE id=?", (branch_id,)).fetchone()
    return row["name"] if row else "?"


def branch_label(branch_id):
    """branch_name for display, in the UI language."""
    return _("كل الفروع") if branch_id is None else branch_name(branch_id)


def safe_next(url, default):
    """Same-site relative path only (as the login redirect: '/x' but not '//host'); also refuses '/\\host',
    which browsers treat like '//host', and control characters."""
    url = url or ""
    ok = (url.startswith("/") and not url.startswith("//") and "\\" not in url
          and not any(ord(c) < 32 or ord(c) == 127 for c in url))
    return url if ok else default


def drug_list(branch_id):
    """Active drugs for the picker. Codes: international (global) + B-Connect codes of THIS branch only."""
    bal = ledger.balances(get_db(), branch_id)
    codes = barcodes.codes_by_drug(get_db(), branch_id)
    empty = {"intl": [], "bconnect": []}
    return [dict(id=d["id"], code=d["code"], name=d["trade_name"], ingredient=d["ingredient"],
                 strength=d["strength"], main=i18n.unit(d["main_unit"]), sub=i18n.unit(d["sub_unit"]), spm=d["sub_per_main"],
                 tabs=d["tabs_per_sub"], min=d["min_stock"], balance=bal.get((branch_id, d["id"]), 0),
                 bi=codes.get(d["id"], empty)["intl"], bb=codes.get(d["id"], empty)["bconnect"])
            for d in get_db().execute("SELECT * FROM drugs WHERE active=1 ORDER BY trade_name")]


def date_arg(name):
    try:
        return ledger.parse_date(request.args.get(name, ""), name)
    except LedgerError:
        return None


def add_month(d):
    y, m = (d.year + (d.month // 12), d.month % 12 + 1)
    for day in (d.day, 30, 29, 28):
        try:
            return dt.date(y, m, day)
        except ValueError:
            continue


def audit(action, details=""):
    """details must be built in Arabic (records never depend on the UI language): use i18n.arabic() around any
    helper that formats for display (cash.diff_text, ledger.fmt_qty …) before calling this."""
    db.audit(get_db(), g.user, action, details, client_ip())


def note_text(m):
    """A movement's notes for display. App-generated notes are stored in Arabic (records never depend on the UI
    language); in English their known prefixes are shown translated: «إلى X.» / «من X.» (transfers, ledger.transfer)
    and «جرد #N: » (stocktake adjustments). Anything else is shown as stored."""
    n = m["notes"] or ""
    if i18n.lang() != "en":
        return n
    ob = m["other_branch"]
    for typ, prefix, msg in (("transfer_out", f"إلى {ob}.", N_("إلى {branch}.")),
                             ("transfer_in", f"من {ob}.", N_("من {branch}."))):
        if m["type"] == typ and ob and n.startswith(prefix):
            return _(msg).format(branch=ob) + n[len(prefix):]
    prefix = f"جرد #{m['stocktake_id']}: "
    if m["type"] == "adjustment" and m["stocktake_id"] and n.startswith(prefix):
        return _("جرد #{id}: {reason}").format(id=m["stocktake_id"], reason=n[len(prefix):])
    return n


@bp.app_context_processor
def banners():
    out = {"TYPE_LABELS": TYPE_LABELS, "banners": [], "dfmt": ledger.dfmt, "mfmt": ledger.mfmt, "note_text": note_text,
           "entered": ledger.entered_text, "fmt_qty": ledger.fmt_qty,
           "ddiff": ledger.ddiff, "diff_kind": ledger.diff_kind,
           "stopped_codes": lambda branch_id: barcodes.stopped_codes(get_db(), branch_id),
           "BC_KINDS": barcodes.KINDS}
    u = g.get("user")
    if not u:
        return out
    out["pharmacy_name"] = db.get_setting(get_db(), "pharmacy_name")
    out["user_branch"] = branch_label(u["branch_id"])
    if u["role"] == "seller":
        return out
    con, today = get_db(), db.now().date()
    exp = db.get_setting(con, "hosting_expiry_date")
    if db.get_setting(con, "hosting_reminder_enabled") == "1" and exp:
        try:
            left = (dt.date.fromisoformat(exp) - today).days
            if left <= int(db.get_setting(con, "hosting_reminder_days") or 7):
                out["hosting_left"], out["hosting_exp"] = left, exp
        except ValueError:
            pass
    if u["role"] == "admin":
        last = db.get_setting(con, "last_backup_download")
        out["backup_days"] = (today - dt.date.fromisoformat(last[:10])).days if last else None
    return out


@bp.app_errorhandler(400)
@bp.app_errorhandler(403)
@bp.app_errorhandler(404)
@bp.app_errorhandler(413)
def error(e):
    msgs = {403: _("غير مسموح لك بهذه العملية"), 404: _("الصفحة أو العنصر غير موجود"),
            413: _("الملف المرفوع كبير جدًا")}
    desc = str(e.description or "")
    # Our own abort(code, message) (already in the UI language) vs werkzeug's default English description.
    defaults = {c.__dict__.get("description") for c in type(e).__mro__}
    own = bool(desc) and desc not in defaults
    msg = desc if own else msgs.get(e.code, _("طلب غير صالح"))
    return render_template("error.html", code=e.code, msg=msg), e.code


# ---------- auth ----------
@bp.route("/login", methods=["GET", "POST"])
def login():
    error = None
    if request.method == "POST":
        con, ip = get_db(), client_ip()
        username = (request.form.get("username") or "").strip()
        if user_lock_minutes(con, username) or ip_locked(con, ip):
            db.audit(con, None, "login_locked", username, ip)
            error = _("تم إيقاف الدخول مؤقتًا بسبب محاولات خاطئة متكررة. حاول بعد {n} دقيقة.").format(n=LOCK_WINDOW_MIN)
        else:
            u = con.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
            ok = bool(u) and check_password_hash(u["password_hash"], request.form.get("password") or "")
            if ok and not u["active"]:
                # Only revealed with the correct password, so it cannot be used to probe usernames.
                db.audit(con, None, "login_inactive", username, ip)
                return render_template("login.html", error=_("الحساب موقوف، راجع المدير")), 403
            if ok:
                con.execute("DELETE FROM login_failures WHERE username=? COLLATE NOCASE", (username,))
                session.clear()
                session.permanent = True
                session.update(uid=u["id"], pwv=u["password_hash"][-16:])
                db.audit(con, u, "login_ok", "", ip)
                try:
                    path = storage.daily_snapshot(con, current_app.config["BACKUP_DIR"])
                    if path:
                        db.audit(con, u, "auto_backup", os.path.basename(path), ip)
                except Exception as exc:  # never block login on backup trouble
                    db.audit(con, u, "auto_backup_failed", str(exc), ip)
                return redirect(safe_next(request.args.get("next"), url_for("main.home")))
            con.execute("INSERT INTO login_failures(username, ip, at) VALUES(?,?,?)", (username, ip, db.now_s()))
            db.audit(con, None, "login_failed", username, ip)
            error = _("اسم المستخدم أو كلمة المرور غير صحيحة")
    return render_template("login.html", error=error), (401 if error else 200)


@bp.route("/lang/<code>")
def set_lang(code):
    """Switch the UI language (cookie). Works logged out; only a same-site relative 'next' is followed."""
    code = code if code in i18n.LANGS else "ar"
    resp = redirect(safe_next(request.args.get("next"), url_for("main.home")))
    resp.set_cookie(i18n.COOKIE, code, max_age=i18n.COOKIE_MAX_AGE, samesite="Lax", httponly=True,
                    secure=current_app.config["SESSION_COOKIE_SECURE"])
    return resp


@bp.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return redirect(url_for("main.login"))


@bp.route("/")
@login_required()
def home():
    return redirect(url_for("main.stock" if g.user["role"] == "admin" else "main.sale"))


# ---------- sale ----------
@bp.route("/sale", methods=["GET", "POST"])
@login_required(*STAFF)
def sale():
    con = get_db()
    src = request.form if request.method == "POST" else request.args
    branch_id = scope_branch(src.get("branch_id") or src.get("branch"))
    form, error = {}, None
    if request.method == "POST":
        form, fname = request.form, None
        try:
            data = storage.read_upload(request.files.get("rx_image"), request.form.get("rx_data", ""))
            if data:
                fname = storage.save_image(current_app.config["UPLOAD_DIR"], data)
            mid, bal = ledger.post(con, g.user, branch_id, "sale", request.form,
                                   request.form.get("nonce"), rx_image=fname)
            m = ledger.get_movement(con, mid)
            d = con.execute("SELECT * FROM drugs WHERE id=?", (m["drug_id"],)).fetchone()
            flash(_("تم تسجيل البيع رقم {id}: {qty} {drug}. الرصيد الجديد: {balance}").format(
                id=mid, qty=ledger.entered_text(m), drug=d["trade_name"], balance=ledger.dfmt(d, bal)), "ok")
            return redirect(url_for("main.sale", branch=branch_id if g.user["role"] == "admin" else None))
        except BaseException as exc:
            if fname:
                os.remove(os.path.join(current_app.config["UPLOAD_DIR"], fname))
            if not isinstance(exc, LedgerError):
                raise
            error = str(exc)
    today = db.now().date().isoformat()
    sales = [m for m in ledger.query_movements(con, branch_id, today_activity=today, mtype="sale")][::-1]
    last_gov = con.execute("SELECT governorate FROM movements WHERE branch_id=? AND type='sale' "
                           "AND governorate IS NOT NULL ORDER BY id DESC LIMIT 1", (branch_id,)).fetchone()
    doctors = [r[0] for r in con.execute(
        """SELECT doctor_name FROM movements WHERE branch_id=? AND type='sale' AND doctor_name IS NOT NULL
           GROUP BY doctor_name ORDER BY MAX(id) DESC LIMIT 300""", (branch_id,))]
    return render_template("sale.html", drugs=drug_list(branch_id), branch_id=branch_id, doctors=doctors,
                           rx_max_age=db.get_setting(con, "rx_max_age_days"), today=db.now().date().isoformat(),
                           branch_name=branch_label(branch_id), branches=branches(), sales=sales, form=form,
                           error=error, governorates=GOVERNORATES,
                           last_gov=last_gov["governorate"] if last_gov else "",
                           late_hours=db.get_setting(con, "late_window_hours")), (400 if error else 200)


@bp.route("/api/balance")
@login_required(*STAFF)
def api_balance():
    branch_id = scope_branch(request.args.get("branch"))
    drug = get_db().execute("SELECT * FROM drugs WHERE id=?", (request.args.get("drug_id", type=int),)).fetchone()
    if not drug:
        abort(404)
    bal = ledger.balance(get_db(), branch_id, drug["id"])
    return jsonify(balance=bal, text=ledger.dfmt(drug, bal))


@bp.route("/api/barcode")
@login_required(*STAFF)
def api_barcode():
    """Server-side resolve of a scan (same rules as the page): international, then this branch's B-Connect."""
    branch_id = scope_branch(request.args.get("branch"), allow_all=True)
    hit = barcodes.resolve(get_db(), request.args.get("code", ""), branch_id)
    if not hit:
        return jsonify(found=False, msg=_("الباركود غير مسجل لأي صنف"),
                       intl_only=branch_id is None)
    d = hit["drug"]
    if not d["active"]:
        return jsonify(found=False, stopped=True, msg=_("الصنف «{name}» موقوف (غير مفعّل)").format(name=d["trade_name"]))
    return jsonify(found=True, drug_id=d["id"], name=d["trade_name"], kind=hit["kind"],
                   expiry=hit["scan"]["expiry"], batch=hit["scan"]["batch"])


# ---------- customer identity lookup (deliberate, narrow exception to branch isolation) ----------
# Returns ONLY these identity fields, from the most recent non-reversed sale in ANY branch.
# Never: branch, dates, drugs, quantities, doctor, purchase counts. Exact match only (no prefix search).
CUSTOMER_KEYS = ("customer_name", "customer_phone", "national_id", "governorate", "address")
LOOKUP_LIMIT, LOOKUP_WINDOW_S = 30, 60      # per user
_lookups, _lookups_lock = {}, threading.Lock()


def _lookup_allowed(user_id):
    """In-process sliding window (one web worker on the host). False = over the limit."""
    now = time.monotonic()
    with _lookups_lock:
        q = _lookups.setdefault(user_id, collections.deque())
        while q and now - q[0] > LOOKUP_WINDOW_S:
            q.popleft()
        if len(q) >= LOOKUP_LIMIT:
            return False
        q.append(now)
        return True


def customer_identity(con, phone=None, nid=None):
    """(identity dict, source branch_id) or (None, None). phone: 10-11 digits, nid: 14 digits, exact."""
    if nid is not None:
        col, val = "national_id", nid
        if not re.fullmatch(r"\d{14}", val):
            return None, None
    else:
        col, val = "customer_phone", phone or ""
        if not re.fullmatch(r"\d{10,11}", val):
            return None, None
    r = con.execute(f"""SELECT m.branch_id, {", ".join("m." + k for k in CUSTOMER_KEYS)} FROM movements m
                        WHERE m.type='sale' AND m.{col}=?
                          AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.reversal_of=m.id)
                        ORDER BY m.id DESC LIMIT 1""", (val,)).fetchone()
    if not r:
        return None, None
    return {k: r[k] or "" for k in CUSTOMER_KEYS}, r["branch_id"]


@bp.route("/api/customer")
@login_required(*STAFF)
def api_customer():
    branch_id = scope_branch(request.args.get("branch"))
    if not _lookup_allowed(g.user["id"]):
        return jsonify(found=False, limited=True), 429
    has_nid = request.args.get("nid") is not None
    phone, nid = ledger.digits(request.args.get("phone")), ledger.digits(request.args.get("nid"))
    con = get_db()
    ident, src = customer_identity(con, nid=nid) if has_nid else customer_identity(con, phone=phone)
    if not ident:
        return jsonify(found=False)
    if src != branch_id:
        val = nid if has_nid else phone
        # Keyed hash: lets an admin match repeated lookups of one value without storing the value itself.
        h = hmac.new(str(current_app.secret_key).encode(), val.encode(), hashlib.sha256).hexdigest()[:8]
        audit("customer_lookup_other_branch",
              f"{'رقم قومي' if has_nid else 'موبايل'} …{val[-4:]} #{h} من فرع {branch_id}")
    return jsonify(found=True, **ident)


@bp.route("/rx/<int:mid>")
@login_required(*STAFF)
def rx_image(mid):
    m = get_db().execute("SELECT branch_id, rx_image FROM movements WHERE id=?", (mid,)).fetchone()
    if not m or not m["rx_image"]:
        abort(404)
    if g.user["role"] != "admin" and m["branch_id"] != g.user["branch_id"]:
        abort(403)
    p = storage.image_path(current_app.config["UPLOAD_DIR"], m["rx_image"])
    if not p:
        abort(404)
    return send_file(p, mimetype="image/png" if p.endswith(".png") else "image/jpeg", max_age=0)


# ---------- receipt / return / disposal / transfer ----------
OPS = {"receipt": STAFF, "return": PHARM, "disposal": PHARM, "transfer": PHARM}


@bp.route("/ops", methods=["GET", "POST"])
@login_required(*STAFF)
def ops():
    con = get_db()
    src = request.form if request.method == "POST" else request.args
    branch_id = scope_branch(src.get("branch_id") or src.get("branch"))
    op = src.get("op", "receipt")
    if op not in OPS or g.user["role"] not in OPS[op]:
        op = "receipt" if request.method == "GET" else abort(403)
    error, form = None, {}
    if request.method == "POST":
        form = request.form
        try:
            if op == "transfer":
                to = int(ledger.digits(form.get("to_branch")) or 0)
                mid, _in = ledger.transfer(con, g.user, branch_id, to, int(form.get("drug_id") or 0),
                                         form.get("qty"), form.get("qty_sub"), notes=form.get("notes", ""),
                                         nonce=form.get("nonce"))
            else:
                mid, _bal = ledger.post(con, g.user, branch_id, op, form, form.get("nonce"))
            m = ledger.get_movement(con, mid)
            d = con.execute("SELECT * FROM drugs WHERE id=?", (m["drug_id"],)).fetchone()
            bal = ledger.balance(con, branch_id, d["id"])
            args = dict(type=_(TYPE_LABELS["transfer_out" if op == "transfer" else op]), id=mid,
                        qty=ledger.entered_text(m), drug=d["trade_name"], balance=ledger.dfmt(d, bal))
            if op == "transfer":
                flash(_("تم تسجيل {type} رقم {id} إلى {branch}: {qty} {drug}. الرصيد الجديد: {balance}").format(
                    branch=branch_label(to), **args), "ok")
            else:
                flash(_("تم تسجيل {type} رقم {id}: {qty} {drug}. الرصيد الجديد: {balance}").format(**args), "ok")
            if op == "transfer":
                note = sticker_reminder(con, d, branch_id, to)
                if note:
                    flash(note, "warn")
            return redirect(url_for("main.ops", op=op, branch=branch_id if g.user["role"] == "admin" else None))
        except (LedgerError, ValueError) as exc:
            error = str(exc) if isinstance(exc, LedgerError) else _("بيانات غير صحيحة")
    suppliers = con.execute("SELECT id, name FROM suppliers WHERE active=1 ORDER BY name").fetchall()
    last_sup = con.execute("SELECT supplier_id FROM movements WHERE branch_id=? AND type='receipt' "
                           "ORDER BY id DESC LIMIT 1", (branch_id,)).fetchone()
    recent = ledger.query_movements(con, branch_id, limit=15,
                                    mtype={"transfer": "transfer_out"}.get(op, op))[::-1]
    return render_template("ops.html", op=op, ops=[o for o in OPS if g.user["role"] in OPS[o]],
                           drugs=drug_list(branch_id), branch_id=branch_id, branch_name=branch_label(branch_id),
                           branches=branches(), form=form, error=error, recent=recent, suppliers=suppliers,
                           last_supplier=str(last_sup[0]) if last_sup else "",
                           late_hours=db.get_setting(con, "late_window_hours")), (400 if error else 200)


def sticker_reminder(con, drug, src, dst):
    """B-Connect codes are per branch: warn when the source sticker is not valid at the destination."""
    c = barcodes.codes_by_drug(con, all_branches=True).get(drug["id"], {}).get("bc_by_branch", {})
    a, b = c.get(src, []), c.get(dst, [])
    if not a or set(a) == set(b):
        return None
    args = dict(codes=barcodes.joined(a), src=branch_label(src), dst=branch_label(dst), dst_codes=barcodes.joined(b))
    if b:
        return _("تنبيه: ملصق بي كونيكت على العلب ({codes}) خاص بـ{src}؛ يجب استبداله عند الاستلام في {dst}. "
                 "كوده في {dst}: {dst_codes}.").format(**args)
    return _("تنبيه: ملصق بي كونيكت على العلب ({codes}) خاص بـ{src}؛ يجب استبداله عند الاستلام في {dst}. "
             "ولا يوجد كود بي كونيكت لهذا الصنف في {dst} بعد — يسجله المدير من شاشة الأصناف.").format(**args)


# ---------- stock ----------
@bp.route("/stock")
@login_required(*STAFF)
def stock():
    con = get_db()
    branch_id = scope_branch(request.args.get("branch"), allow_all=True)
    shown = branches() if branch_id is None else [con.execute("SELECT * FROM branches WHERE id=?",
                                                              (branch_id,)).fetchone()]
    bal = ledger.balances(con, branch_id)
    rows = []
    codes = barcodes.codes_by_drug(con, branch_id)
    for d in con.execute("SELECT * FROM drugs WHERE active=1 ORDER BY trade_name"):
        qs = [bal.get((b["id"], d["id"]), 0) for b in shown]
        rows.append((d, qs, [q <= d["min_stock"] * d["sub_per_main"] for q in qs], codes.get(d["id"], {})))
    return render_template("stock.html", rows=rows, shown=shown, branch_id=branch_id, branches=branches(),
                           expiring=ledger.expiring(con, branch_id), today=db.now().date().isoformat(),
                           cash_last=cash.last_per_branch(con) if g.user["role"] == "admin" else None, cash_mod=cash)


@bp.route("/stock/item/<int:drug_id>")
@login_required(*STAFF)
def item_card(drug_id):
    con = get_db()
    branch_id = scope_branch(request.args.get("branch"))
    drug = con.execute("SELECT * FROM drugs WHERE id=?", (drug_id,)).fetchone() or abort(404)
    f, t = date_arg("from"), date_arg("to")
    opening, rows, closing = ledger.item_card(con, branch_id, drug_id, f, t)
    codes = barcodes.codes_by_drug(con, branch_id).get(drug_id, {})
    current = ledger.balance(con, branch_id, drug_id)
    return render_template("item_card.html", drug=drug, codes=codes, opening=opening, rows=rows, closing=closing,
                           current=current,
                           branch_id=branch_id, branch_name=branch_label(branch_id), branches=branches(),
                           date_from=f, date_to=t)


@bp.route("/movements/<int:mid>/reverse", methods=["POST"])
@login_required(*PHARM)
def reverse(mid):
    con = get_db()
    allowed = None if g.user["role"] == "admin" else g.user["branch_id"]
    try:
        ledger.reverse(con, g.user, mid, request.form.get("reason"), allowed)
        flash(_("تم عكس الحركة رقم {id}").format(id=mid), "ok")
    except LedgerError as exc:
        flash(str(exc), "error")
    back = request.form.get("back", "")
    return redirect(back if back.startswith("/") and not back.startswith("//") else url_for("main.reports"))


# ---------- stocktake ----------
@bp.route("/stocktake", methods=["GET", "POST"])
@login_required(*PHARM)
def stocktake():
    con = get_db()
    src = request.form if request.method == "POST" else request.args
    branch_id = scope_branch(src.get("branch_id") or src.get("branch"))
    error = None
    if request.method == "POST":
        ids = [int(k[4:]) for k in request.form if k.startswith("sys_") and k[4:].isdigit()]
        lines = [(i, request.form.get(f"sys_{i}", "0"), request.form.get(f"count_main_{i}", ""),
                  request.form.get(f"count_sub_{i}", ""), request.form.get(f"reason_{i}", "")) for i in ids]
        try:
            st = ledger.stocktake(con, g.user, branch_id, lines, request.form.get("notes", ""),
                                  request.form.get("nonce"))
            flash(_("تم حفظ الجرد رقم {id} وترحيل التسويات").format(id=st), "ok")
            return redirect(url_for("main.stocktake_view", st_id=st))
        except LedgerError as exc:
            error = str(exc)
    return render_template("stocktake.html", drugs=drug_list(branch_id), branch_id=branch_id,
                           branch_name=branch_label(branch_id), branches=branches(), error=error,
                           form=request.form if error else {}), (400 if error else 200)


@bp.route("/stocktakes")
@login_required(*PHARM)
def stocktakes():
    branch_id = scope_branch(request.args.get("branch"), allow_all=True)
    rows = get_db().execute("""SELECT s.*, b.name bname, u.full_name, COUNT(l.id) n,
                               SUM(l.diff <> 0) ndiff FROM stocktakes s JOIN branches b ON b.id=s.branch_id
                               JOIN users u ON u.id=s.created_by LEFT JOIN stocktake_lines l ON l.stocktake_id=s.id
                               WHERE (? IS NULL OR s.branch_id=?) GROUP BY s.id ORDER BY s.id DESC LIMIT 200""",
                            (branch_id, branch_id)).fetchall()
    return render_template("stocktakes.html", rows=rows, branch_id=branch_id, branches=branches())


@bp.route("/stocktakes/<int:st_id>")
@login_required(*PHARM)
def stocktake_view(st_id):
    con = get_db()
    st = con.execute("""SELECT s.*, b.name bname, u.full_name FROM stocktakes s JOIN branches b ON b.id=s.branch_id
                        JOIN users u ON u.id=s.created_by WHERE s.id=?""", (st_id,)).fetchone() or abort(404)
    if g.user["role"] != "admin" and st["branch_id"] != g.user["branch_id"]:
        abort(403)
    lines = con.execute("""SELECT l.*, d.code, d.trade_name, d.sub_per_main, d.main_unit, d.sub_unit FROM stocktake_lines l JOIN drugs d ON d.id=l.drug_id
                           WHERE l.stocktake_id=? ORDER BY d.trade_name""", (st_id,)).fetchall()
    return render_template("stocktake_view.html", st=st, lines=lines)


# ---------- reports ----------
def report_filters():
    return dict(branch_id=scope_branch(request.args.get("branch"), allow_all=True),
                date_from=date_arg("from"), date_to=date_arg("to"),
                drug_id=request.args.get("drug_id", type=int) or None,
                mtype=request.args.get("type") if request.args.get("type") in TYPE_LABELS else None,
                q=(request.args.get("q") or "").strip() or None,
                supplier_id=request.args.get("supplier_id", type=int) or None,
                invoice=(request.args.get("invoice") or "").strip() or None,
                show_reversed=request.args.get("rev") == "1")


@bp.route("/reports")
@login_required(*PHARM)
def reports():
    f = report_filters()
    if not request.args:  # default: this month
        f["date_from"] = db.now().date().replace(day=1).isoformat()
    q = dict(f)
    q["hide_reversed"] = not q.pop("show_reversed")
    rows = ledger.query_movements(get_db(), limit=500, **q)
    drugs = get_db().execute("SELECT id, code, trade_name FROM drugs ORDER BY trade_name").fetchall()
    suppliers = get_db().execute("SELECT id, name, active FROM suppliers ORDER BY name").fetchall()
    return render_template("reports.html", rows=rows, f=f, drugs=drugs, suppliers=suppliers,
                           branches=branches(False))


@bp.route("/reports/export/<kind>")
@login_required(*PHARM)
def export(kind):
    con, f = get_db(), report_filters()
    bname = branch_name(f["branch_id"])
    stamp = db.now().strftime("%Y%m%d-%H%M")
    hide = not f["show_reversed"]
    variant = ""
    period = (f["date_from"] or "البداية", f["date_to"] or db.now().date().isoformat())
    if kind in ("sales", "receipts") and f["branch_id"] is None and (
            kind == "receipts" or request.args.get("variant", "inspection") != "detailed"):
        flash(_("هذا السجل يُصدَّر لفرع واحد في كل ملف. اختر الفرع (أو استخدم زر الفرع المطلوب)."), "error")
        return redirect(url_for("main.reports", **request.args))
    if kind == "sales":
        variant = "detailed" if request.args.get("variant") == "detailed" else "inspection"
        if variant == "inspection":
            data, n = exports.sales_inspection(con, g.user, f["branch_id"], bname, f["date_from"], f["date_to"],
                                               f["drug_id"], f["q"], hide_reversed=hide)
            name = exports.safe_filename("سجل_بيع", bname, *period)
            ascii_name = f"sales-log-branch{f['branch_id']}_{period[0] if f['date_from'] else 'start'}_{period[1]}.xlsx"
        else:
            data, n = exports.sales_log(con, g.user, f["branch_id"], bname, f["date_from"], f["date_to"],
                                        f["drug_id"], f["q"], hide_reversed=hide)
            name = f"sales-log-detailed-{stamp}.xlsx"
    elif kind == "receipts":
        data, n = exports.receipts_log(con, g.user, f["branch_id"], bname, f["date_from"], f["date_to"],
                                       f["drug_id"], f["supplier_id"], f["invoice"], hide_reversed=hide)
        name = exports.safe_filename("سجل_وارد", bname, *period)
        ascii_name = f"receipts-log-branch{f['branch_id']}_{period[0] if f['date_from'] else 'start'}_{period[1]}.xlsx"
    elif kind == "register":
        if f["branch_id"] is None:
            flash(_("اختر فرعًا لتصدير دفتر الأصناف"), "error")
            return redirect(url_for("main.reports", **request.args))
        data = exports.drug_register(con, g.user, f["branch_id"], bname, f["date_from"], f["date_to"], f["drug_id"])
        name = f"drug-register-{stamp}.xlsx"
    elif kind == "stock":
        shown = branches() if f["branch_id"] is None else [
            con.execute("SELECT * FROM branches WHERE id=?", (f["branch_id"],)).fetchone()]
        data = exports.stock_summary(con, g.user, shown, f["date_to"])
        name = f"stock-summary-{stamp}.xlsx"
    elif kind == "stocktake":
        st_id = request.args.get("stocktake_id", type=int)
        if st_id:
            st = con.execute("SELECT branch_id FROM stocktakes WHERE id=?", (st_id,)).fetchone() or abort(404)
            if g.user["role"] != "admin" and st["branch_id"] != g.user["branch_id"]:
                abort(403)
        data = exports.stocktake_report(con, g.user, f["branch_id"], bname, f["date_from"], f["date_to"], st_id)
        name = f"stocktake-{st_id or stamp}.xlsx"
    else:
        abort(404)
    rev_note = ("" if kind not in ("sales", "receipts") else
                f" القيود_الملغاة={'مضمنة' if f['show_reversed'] else 'مستبعدة'}")
    audit("export", f"{kind}{' نسخة=' + variant if variant else ''} فرع={bname} من={f['date_from']} "
                    f"إلى={f['date_to']}{rev_note}")
    resp = send_file(io.BytesIO(data), as_attachment=True, download_name=name,
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    if not name.isascii():  # readable ASCII fallback for old clients; the Arabic name goes in filename*
        resp.headers["Content-Disposition"] = (f'attachment; filename="{ascii_name}"; '
                                               f"filename*=UTF-8''{urllib.parse.quote(name)}")
    return resp


# ---------- cash drawer counts («الخزينة») ----------
def _cash_users(con, branch_id):
    return [r[0] for r in con.execute("SELECT full_name FROM users WHERE active=1 AND branch_id=? ORDER BY full_name",
                                      (branch_id,))]


@bp.route("/cash", methods=["GET", "POST"])
@login_required(*STAFF)
def cash_screen():
    con = get_db()
    src = request.form if request.method == "POST" else request.args
    branch_id = scope_branch(src.get("branch_id") or src.get("branch"))
    form, error = {}, None
    if request.method == "POST":
        form = request.form
        try:
            cid = cash.record(con, g.user, branch_id, request.form, request.form.get("nonce"))
            row = cash.get(con, cid)
            with i18n.arabic():  # the audit record never depends on the UI language
                details = (f"#{cid} فرع={branch_name(branch_id)} {cash.SHIFTS[row['shift']]} "
                           f"معدود={cash.egp(row['counted'])} بي_كونيكت={cash.egp(row['bconnect'])} "
                           f"{cash.diff_text(row['diff'], row['result'])}")
            audit("cash_count", details)
            flash(_("تم حفظ عدّ الخزينة رقم {id}: {result}").format(id=cid, result=cash.diff_text(row["diff"], row["result"])),
                  "ok" if row["result"] == "match" else "warn")
            return redirect(url_for("main.cash_screen", done=cid,
                                    branch=branch_id if g.user["role"] == "admin" else None))
        except LedgerError as exc:
            error = str(exc)
    done = None
    if request.args.get("done", type=int):
        done = cash.get(con, request.args.get("done", type=int))
        # only the count just saved by this user, in this branch
        if not done or done["branch_id"] != branch_id or done["created_by"] != g.user["id"]:
            done = None
    can_void = can_void_cash(con, g.user)
    seller = g.user["role"] == "seller" and not can_void  # a seller trusted to void sees the branch list
    rows = cash.recent(con, branch_id, user=g.user if seller else None, limit=10 if not seller else 50)
    return render_template("cash.html", branch_id=branch_id, branch_name=branch_label(branch_id), branches=branches(),
                           form=form, error=error, done=done, rows=rows, seller=seller, cash=cash, can_void=can_void,
                           users=_cash_users(con, branch_id), tol=cash.tolerance(con)), (400 if error else 200)


def _set_cash_void(con, uid, on):
    """Grant / withdraw the «إلغاء عدّ الخزينة» permission; returns True when it changed (for the audit log)."""
    had = bool(con.execute("SELECT 1 FROM user_perms WHERE user_id=? AND perm='cash_void'", (uid,)).fetchone())
    if on and not had:
        con.execute("INSERT INTO user_perms(user_id, perm, granted_by, granted_at) VALUES(?, 'cash_void', ?, ?)",
                    (uid, g.user["id"], db.now_s()))
    elif had and not on:
        con.execute("DELETE FROM user_perms WHERE user_id=? AND perm='cash_void'", (uid,))
    if on != had:
        audit("user_perm", f"#{uid} إلغاء_عدّ_الخزينة={'مسموح' if on else 'ممنوع'}")
    return on != had


def can_void_cash(con, user):
    """Voiding a cash count: the admin, plus any user the admin granted it to on the users screen."""
    return user["role"] == "admin" or bool(con.execute(
        "SELECT 1 FROM user_perms WHERE user_id=? AND perm='cash_void'", (user["id"],)).fetchone())


@bp.route("/cash/<int:cid>/void", methods=["POST"])
@login_required()
def cash_void(cid):
    con = get_db()
    if not can_void_cash(con, g.user):
        abort(403)
    allowed = None if g.user["role"] == "admin" else g.user["branch_id"]
    target = cash.get(con, cid)
    if target and g.user["role"] != "admin" and target["created_by"] == g.user["id"]:
        flash(_("لا يمكنك إلغاء عدّ سجّلته بنفسك. اطلب من المدير أو من زميل له صلاحية الإلغاء."), "error")
        return redirect(url_for("main.cash_screen"))
    try:
        row = cash.void(con, g.user, cid, request.form.get("reason"), allowed)
        audit("cash_void", f"#{cid} فرع={branch_name(row['branch_id'])} سبب={request.form.get('reason', '').strip()}")
        flash(_("تم إلغاء عدّ الخزينة رقم {id}. سجّل العدّ الصحيح الآن.").format(id=cid), "ok")
    except PermissionError:
        abort(403)
    except LedgerError as exc:
        flash(str(exc), "error")
    back = request.form.get("back", "")
    return redirect(back if back.startswith("/") and not back.startswith("//") else url_for("main.cash_screen"))


def cash_filters():
    return dict(branch_id=scope_branch(request.args.get("branch"), allow_all=True),
                date_from=date_arg("from"), date_to=date_arg("to"),
                user_id=request.args.get("user_id", type=int) or None,
                result=request.args.get("result") if request.args.get("result") in cash.RESULT_LABELS else None,
                show_voided=request.args.get("voided") == "1")


@bp.route("/cash/report")
@login_required(*PHARM)
def cash_report():
    con, f = get_db(), cash_filters()
    if not any(k in request.args for k in ("from", "to")):  # default: this month
        f["date_from"] = db.now().date().replace(day=1).isoformat()
    rows = cash.query(con, **f)
    users_sql = "SELECT id, full_name FROM users" + (" WHERE branch_id=?" if f["branch_id"] is not None else "")
    users = con.execute(users_sql + " ORDER BY full_name", (f["branch_id"],) if f["branch_id"] is not None else ()).fetchall()
    return render_template("cash_report.html", rows=rows, t=cash.totals(rows), f=f, users=users,
                           branches=branches(False), cash=cash, bname=branch_label(f["branch_id"]))


@bp.route("/cash/report/export")
@login_required(*PHARM)
def cash_export():
    con, f = get_db(), cash_filters()
    bname = branch_name(f["branch_id"])
    rows = cash.query(con, **f)
    data = exports.cash_report(con, g.user, rows, cash.totals(rows), bname, f["date_from"], f["date_to"],
                               f["show_voided"])
    audit("export", f"cash فرع={bname} من={f['date_from']} إلى={f['date_to']} "
                    f"العدّات_الملغاة={'مضمنة' if f['show_voided'] else 'مستبعدة'}")
    name = f"cash-{'all' if f['branch_id'] is None else 'branch' + str(f['branch_id'])}-{db.now().strftime('%Y%m%d-%H%M')}.xlsx"
    return send_file(io.BytesIO(data), as_attachment=True, download_name=name,
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@bp.route("/hosting/renewed", methods=["POST"])
@login_required(*PHARM)
def hosting_renewed():
    con = get_db()
    new = add_month(db.now().date()).isoformat()
    db.set_setting(con, "hosting_expiry_date", new)
    audit("hosting_renewed", f"تاريخ الانتهاء الجديد {new}")
    flash(_("تم. موعد التجديد القادم: {date}").format(date=f"\u2066{new}\u2069"), "ok")
    return redirect(request.referrer if (request.referrer or "").startswith(request.host_url) else url_for("main.home"))


# ---------- admin ----------
@bp.route("/admin")
@login_required(*ADMIN)
def admin():
    return redirect(url_for("main.admin_drugs"))


def admin_page(section, **kw):
    return render_template("admin.html", section=section, branches=branches(False), **kw)


# ---------- drugs & suppliers master data ----------
# Admin: everything. Pharmacist (owner-approved): add drugs, add international barcodes to any drug, add/remove
# THEIR OWN branch's B-Connect codes, add suppliers, edit a supplier's phone/notes, and edit a drug they added
# themselves while it has no movements anywhere. Every rule is checked here per action (403), not by hiding buttons.
def _is_admin():
    return g.user["role"] == "admin"


def _who():
    """Audit suffix: who and from which branch."""
    return f" — بواسطة {g.user['full_name']} ({g.user['username']}) — {branch_name(g.user['branch_id'])}"


def _pharm_editable_ids(con):
    """Drugs this pharmacist added that still have no movement / stocktake line in any branch."""
    return {r[0] for r in con.execute(
        """SELECT o.drug_id FROM drug_origin o WHERE o.created_by=?
           AND NOT EXISTS (SELECT 1 FROM movements m WHERE m.drug_id=o.drug_id)
           AND NOT EXISTS (SELECT 1 FROM stocktake_lines l WHERE l.drug_id=o.drug_id)""", (g.user["id"],))}


def _can_edit_drug(con, drug_id):
    return _is_admin() or drug_id in _pharm_editable_ids(con)


def _drug_dups(con, trade_name, strength, exclude_id=None):
    n, st = ledger.norm_ar(trade_name), ledger.norm_ar(strength)
    return [d for d in con.execute("SELECT * FROM drugs WHERE active=1 ORDER BY id")
            if d["id"] != exclude_id and ledger.norm_ar(d["trade_name"]) == n and ledger.norm_ar(d["strength"]) == st]


def _supplier_dup(con, name, exclude_id=None):
    n = ledger.norm_ar(name)
    return next((sp for sp in con.execute("SELECT * FROM suppliers ORDER BY id")
                 if sp["id"] != exclude_id and ledger.norm_ar(sp["name"]) == n), None)


def _drugs_page(con, draft=None, dups=None):
    admin = _is_admin()
    own = None if admin else g.user["branch_id"]
    edit = con.execute("SELECT * FROM drugs WHERE id=?", (request.args.get("edit", type=int),)).fetchone()
    editable = None if admin else _pharm_editable_ids(con)
    can_edit = bool(edit) and (admin or edit["id"] in editable)
    edit_codes = [c for c in con.execute("SELECT * FROM drug_barcodes WHERE drug_id=? ORDER BY kind DESC, branch_id, id",
                                         (edit["id"],))
                  if admin or c["kind"] == "intl" or c["branch_id"] == own] if edit else []
    recent = admin and request.args.get("recent") == "1"
    sql = """SELECT d.*, u.full_name added_by, ob.name added_branch, o.created_at added_at, o.branch_id origin_branch
             FROM drugs d LEFT JOIN drug_origin o ON o.drug_id=d.id LEFT JOIN users u ON u.id=o.created_by
             LEFT JOIN branches ob ON ob.id=o.branch_id"""
    args = []
    if recent:
        sql += " WHERE o.created_at >= ?"
        args.append((db.now() - dt.timedelta(days=30)).strftime(db.FMT))
    drugs = con.execute(sql + " ORDER BY " + ("o.created_at DESC, " if recent else "") + "d.active DESC, d.trade_name",
                        args).fetchall()
    return admin_page("drugs", drugs=drugs, edit=edit, can_edit=can_edit, editable=editable,
                      edit_locked=bool(edit) and exports.has_history(con, edit["id"]), edit_codes=edit_codes,
                      codes=barcodes.codes_by_drug(con, branch_id=own, all_branches=admin),
                      code_branches=branches(False) if admin else [b for b in branches(False) if b["id"] == own],
                      draft=draft, dups=dups, recent=recent,
                      # new-drug form: the stored default units are Arabic; in English leave the boxes empty
                      # (the server fills the same Arabic defaults) and show the translated word as a placeholder
                      new_units=("علبة", "شريط") if i18n.lang() == "ar" else ("", ""))


def _next_drug_code(con):
    """Next free drug number: one above the highest all-digit code (letters in old codes are ignored)."""
    nums = [int(r[0]) for r in con.execute("SELECT code FROM drugs") if str(r[0]).isdigit() and len(str(r[0])) < 10]
    n = max(nums, default=0) + 1
    while con.execute("SELECT 1 FROM drugs WHERE code=?", (str(n),)).fetchone():
        n += 1
    return str(n)


@bp.route("/admin/drugs", methods=["GET", "POST"])
@login_required(*PHARM)
def admin_drugs():
    con = get_db()
    if request.method == "POST":
        fm = request.form
        keys = ("code", "trade_name", "ingredient", "strength", "main_unit", "sub_unit", "schedule")
        v = {k: fm.get(k, "").strip() for k in keys}
        v["main_unit"], v["sub_unit"] = v["main_unit"] or "علبة", v["sub_unit"] or "شريط"  # stored: Arabic
        if fm.get("id"):
            old = con.execute("SELECT * FROM drugs WHERE id=?", (fm.get("id", type=int),)).fetchone() or abort(404)
            if not _can_edit_drug(con, old["id"]):
                abort(403)
        try:
            v["min_stock"] = ledger.parse_qty(fm.get("min_stock") or "0", True)
            v["sub_per_main"] = ledger.parse_qty(fm.get("sub_per_main") or "1")
            v["tabs_per_sub"] = ledger.parse_qty(fm.get("tabs_per_sub") or "1")
            if not v["trade_name"]:
                raise LedgerError(_("الاسم التجاري مطلوب"))
            if not v["code"]:  # blank number: keep the old one on edit, otherwise take the next free number
                v["code"] = old["code"] if fm.get("id") else _next_drug_code(con)
            cols = list(v)
            if fm.get("id"):
                if old["sub_per_main"] != v["sub_per_main"] and exports.has_history(con, old["id"]):
                    raise LedgerError(_(
                        "لا يمكن تغيير عدد {sub} في {main} ({n}) لأن الصنف له حركات مسجلة. "
                        "أوقف هذا الصنف وأنشئ صنفًا جديدًا بكود جديد بالعبوة الصحيحة.").format(
                        sub=i18n.unit(old["sub_unit"], 2), main=i18n.unit(old["main_unit"]), n=old["sub_per_main"]))
                # Only the admin (de)activates; a pharmacist's typo fix keeps the current state.
                v["active"] = (1 if fm.get("active") else 0) if _is_admin() else old["active"]
                con.execute(f"UPDATE drugs SET {', '.join(c + '=?' for c in v)} WHERE id=?",
                            (*v.values(), old["id"]))
                audit("drug_update", f"#{old['id']} " + "، ".join(f"{k}={x}" for k, x in v.items()) + _who())
            else:
                dups = _drug_dups(con, v["trade_name"], v["strength"])
                if dups and not fm.get("confirm_dup"):
                    return _drugs_page(con, draft=v, dups=dups)
                with db.immediate(con):
                    new_id = con.execute(f"INSERT INTO drugs({', '.join(cols)}) VALUES({', '.join('?' * len(cols))})",
                                         tuple(v.values())).lastrowid
                    con.execute("INSERT INTO drug_origin(drug_id, created_by, branch_id, created_at) VALUES(?,?,?,?)",
                                (new_id, g.user["id"], g.user["branch_id"], db.now_s()))
                    audit("drug_create", f"#{new_id} " + "، ".join(f"{k}={x}" for k, x in v.items())
                          + (" (رغم وجود صنف بنفس الاسم والتركيز)" if dups else "") + _who())
                flash(_("تم حفظ الصنف (رصيده صفر في كل الفروع حتى يُسجَّل وارد). "
                        "أضف الباركود الدولي و/أو كود بي كونيكت بالأسفل."), "ok")
                return redirect(url_for("main.admin_drugs", edit=new_id) + "#barcodes")
            flash(_("تم حفظ الصنف"), "ok")
        except LedgerError as exc:
            flash(str(exc), "error")
        except sqlite3.IntegrityError:
            flash(_("الكود مستخدم لصنف آخر"), "error")
        return redirect(url_for("main.admin_drugs"))
    return _drugs_page(con)


@bp.route("/admin/drugs/<int:drug_id>/barcodes", methods=["POST"])
@login_required(*PHARM)
def admin_barcode_add(drug_id):
    con = get_db()
    con.execute("SELECT 1 FROM drugs WHERE id=?", (drug_id,)).fetchone() or abort(404)
    kind = request.form.get("kind")
    branch_id = request.form.get("branch_id", type=int)
    if kind not in barcodes.KINDS:
        abort(400)
    if not _is_admin() and kind == "bconnect" and branch_id != g.user["branch_id"]:
        abort(403)  # pharmacists: B-Connect codes of their own branch only
    try:
        with db.immediate(con):
            code = barcodes.add_code(con, g.user, drug_id, kind, request.form.get("code", ""),
                                     branch_id=branch_id, audit_ip=client_ip(), note=_who())
        flash(_("تمت إضافة {kind}: {code}").format(kind=_(barcodes.KINDS[kind]), code=code), "ok")
    except LedgerError as exc:
        flash(str(exc), "error")
    except sqlite3.IntegrityError:
        flash(_("الكود مسجل بالفعل لصنف آخر"), "error")
    return redirect(url_for("main.admin_drugs", edit=drug_id) + "#barcodes")


@bp.route("/admin/barcodes/<int:barcode_id>/delete", methods=["POST"])
@login_required(*PHARM)
def admin_barcode_delete(barcode_id):
    con = get_db()
    row = con.execute("SELECT * FROM drug_barcodes WHERE id=?", (barcode_id,)).fetchone()
    if row and not _is_admin() and not (row["kind"] == "bconnect" and row["branch_id"] == g.user["branch_id"]):
        abort(403)  # international codes and other branches' codes: admin only
    try:
        with db.immediate(con):
            row = barcodes.remove_code(con, g.user, barcode_id, client_ip(), note=_who())
        flash(_("تم حذف الكود {code}").format(code=row["code"]), "ok")
        return redirect(url_for("main.admin_drugs", edit=row["drug_id"]) + "#barcodes")
    except LedgerError as exc:
        flash(str(exc), "error")
        return redirect(url_for("main.admin_drugs"))


@bp.route("/admin/drugs/template")
@login_required(*ADMIN)
def admin_drug_template():
    return send_file(io.BytesIO(exports.import_template(get_db())), as_attachment=True,
                     download_name="drugs-import-template.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@bp.route("/admin/drugs/import", methods=["POST"])
@login_required(*ADMIN)
def admin_drug_import():
    f = request.files.get("file")
    try:
        if not f or not f.filename.lower().endswith(".xlsx"):
            raise LedgerError(_("اختر ملف .xlsx"))
        flash(_("تم الاستيراد: {summary}").format(summary=exports.import_drugs(get_db(), g.user, f.read())), "ok")
    except LedgerError as exc:
        flash(str(exc), "error")
    return redirect(url_for("main.admin_drugs"))


@bp.route("/admin/users", methods=["GET", "POST"])
@login_required(*ADMIN)
def admin_users():
    con = get_db()
    if request.method == "POST":
        fm = request.form
        role = fm.get("role")
        bid = int(fm.get("branch_id") or 0) or None
        try:
            if role not in ("seller", "pharmacist", "admin"):
                raise LedgerError(_("اختر الدور"))
            if role != "admin" and not (bid and con.execute("SELECT 1 FROM branches WHERE id=?", (bid,)).fetchone()):
                raise LedgerError(_("اختر الفرع"))
            if not fm.get("full_name", "").strip():
                raise LedgerError(_("الاسم مطلوب"))
            if fm.get("id"):
                uid = int(fm["id"])
                active = 1 if fm.get("active") else 0
                cur = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone() or abort(404)
                if not active or role != "admin":
                    if cur["id"] == g.user["id"] or (cur["role"] == "admin" and cur["active"]):
                        _check_can_stop(con, cur)
                con.execute("UPDATE users SET full_name=?, role=?, branch_id=?, active=? WHERE id=?",
                            (fm["full_name"].strip(), role, None if role == "admin" else bid, active, uid))
                _set_cash_void(con, uid, role != "admin" and bool(fm.get("perm_cash_void")))
                audit("user_update", f"#{uid} دور={role} فرع={bid} نشط={active}")
            else:
                if len(fm.get("password", "")) < 6 or not fm.get("username", "").strip():
                    raise LedgerError(_("اسم المستخدم مطلوب وكلمة المرور 6 أحرف على الأقل"))
                try:
                    new_uid = create_user(con, fm["username"], fm["full_name"], fm["password"], role, bid)
                except Exception:
                    raise LedgerError(_("اسم المستخدم موجود بالفعل")) from None
                _set_cash_void(con, new_uid, role != "admin" and bool(fm.get("perm_cash_void")))
                audit("user_create", f"{fm['username']} دور={role} فرع={bid}")
            flash(_("تم الحفظ"), "ok")
        except LedgerError as exc:
            flash(str(exc), "error")
        return redirect(url_for("main.admin_users"))
    users = con.execute("""SELECT u.*, b.name bname FROM users u LEFT JOIN branches b ON b.id=u.branch_id
                           ORDER BY u.active DESC, u.role, u.username""").fetchall()
    locks = {u["id"]: user_lock_minutes(con, u["username"]) for u in users}
    edit = con.execute("SELECT * FROM users WHERE id=?", (request.args.get("edit", type=int),)).fetchone()
    voiders = {r[0] for r in con.execute("SELECT user_id FROM user_perms WHERE perm='cash_void'")}
    return admin_page("users", users=users, edit=edit, locks=locks, voiders=voiders)


def _check_can_stop(con, u):
    """Refuse to stop (or demote) yourself or the last active admin."""
    if u["id"] == g.user["id"]:
        raise LedgerError(_("لا يمكنك إيقاف حسابك أو تغيير دورك"))
    if u["role"] == "admin" and u["active"] and con.execute(
            "SELECT COUNT(*) FROM users WHERE role='admin' AND active=1").fetchone()[0] <= 1:
        raise LedgerError(_("لا يمكن إيقاف آخر مدير نشط"))


@bp.route("/admin/users/<int:uid>/active", methods=["POST"])
@login_required(*ADMIN)
def admin_user_active(uid):
    con = get_db()
    try:
        with db.immediate(con):
            u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone() or abort(404)
            new = 0 if u["active"] else 1
            if not new:
                _check_can_stop(con, u)
            con.execute("UPDATE users SET active=? WHERE id=?", (new, uid))
            audit("user_stop" if not new else "user_start", u["username"])
        flash((_("تم إيقاف حساب {user}") if not new else _("تم تشغيل حساب {user}")).format(user=u["username"]), "ok")
    except LedgerError as exc:
        flash(str(exc), "error")
    return redirect(url_for("main.admin_users"))


@bp.route("/admin/users/<int:uid>/unlock", methods=["POST"])
@login_required(*ADMIN)
def admin_user_unlock(uid):
    con = get_db()
    u = con.execute("SELECT username FROM users WHERE id=?", (uid,)).fetchone() or abort(404)
    # Every failure row recorded with this username, which also removes its share of the per-IP count.
    n = con.execute("DELETE FROM login_failures WHERE username=? COLLATE NOCASE", (u["username"],)).rowcount
    audit("user_unlock", f"{u['username']} ({n} محاولة)")
    flash(_("تم فك الحظر عن {user}").format(user=u["username"]), "ok")
    return redirect(url_for("main.admin_users"))


@bp.route("/admin/users/<int:uid>/password", methods=["POST"])
@login_required(*ADMIN)
def admin_user_password(uid):
    pw = request.form.get("password", "")
    if len(pw) < 6:
        flash(_("كلمة المرور 6 أحرف على الأقل"), "error")
    else:
        con = get_db()
        u = con.execute("SELECT username FROM users WHERE id=?", (uid,)).fetchone() or abort(404)
        con.execute("UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(pw), uid))
        con.execute("DELETE FROM login_failures WHERE username=?", (u["username"],))
        audit("password_reset", u["username"])
        flash(_("تم تغيير كلمة مرور {user}").format(user=u["username"]), "ok")
        if uid == g.user["id"]:
            session["pwv"] = con.execute("SELECT password_hash FROM users WHERE id=?", (uid,)).fetchone()[0][-16:]
    return redirect(url_for("main.admin_users"))


@bp.route("/admin/suppliers", methods=["GET", "POST"])
@login_required(*PHARM)
def admin_suppliers():
    con = get_db()
    if request.method == "POST":
        fm = request.form
        name, phone, notes = (fm.get(k, "").strip() for k in ("name", "phone", "notes"))
        phone = ledger.digits(phone)
        old = None
        if fm.get("id"):
            old = con.execute("SELECT * FROM suppliers WHERE id=?", (fm.get("id", type=int),)).fetchone() or abort(404)
            if not _is_admin():
                if name != old["name"]:
                    abort(403)  # renaming: admin only
                if "active" in fm and (1 if fm.get("active") else 0) != old["active"]:
                    abort(403)  # (de)activating: admin only; without the field the state is kept
        try:
            if not name:
                raise LedgerError(_("اسم المورد مطلوب"))
            dup = _supplier_dup(con, name, old["id"] if old else None)
            if dup:
                raise LedgerError((_("يوجد مورد بنفس الاسم: «{name}»") if dup["active"] else
                                   _("يوجد مورد بنفس الاسم: «{name}» (موقوف)")).format(name=dup["name"]))
            try:
                if old:
                    active = (1 if fm.get("active") else 0) if _is_admin() else old["active"]
                    con.execute("UPDATE suppliers SET name=?, phone=?, notes=?, active=? WHERE id=?",
                                (name, phone, notes, active, old["id"]))
                    audit("supplier_update", f"#{old['id']} {name} تليفون={phone} نشط={active}" + _who())
                else:
                    con.execute("INSERT INTO suppliers(name, phone, notes) VALUES(?,?,?)", (name, phone, notes))
                    audit("supplier_create", name + _who())
            except sqlite3.IntegrityError:
                raise LedgerError(_("يوجد مورد بنفس الاسم")) from None
            flash(_("تم حفظ المورد"), "ok")
        except LedgerError as exc:
            flash(str(exc), "error")
        return redirect(url_for("main.admin_suppliers"))
    edit = con.execute("SELECT * FROM suppliers WHERE id=?", (request.args.get("edit", type=int),)).fetchone()
    rows = con.execute("""SELECT s.*, COUNT(m.id) n FROM suppliers s LEFT JOIN movements m ON m.supplier_id=s.id
                          GROUP BY s.id ORDER BY s.active DESC, s.name""").fetchall()
    return admin_page("suppliers", suppliers=rows, edit=edit)


@bp.route("/admin/branches", methods=["GET", "POST"])
@login_required(*ADMIN)
def admin_branches():
    con = get_db()
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        try:
            if not name:
                raise LedgerError(_("اسم الفرع مطلوب"))
            if request.form.get("id"):
                con.execute("UPDATE branches SET name=?, active=? WHERE id=?",
                            (name, 1 if request.form.get("active") else 0, int(request.form["id"])))
                audit("branch_update", f"#{request.form['id']} {name} نشط={1 if request.form.get('active') else 0}")
            else:
                con.execute("INSERT INTO branches(name) VALUES(?)", (name,))
                audit("branch_create", name)
            flash(_("تم الحفظ"), "ok")
        except LedgerError as exc:
            flash(str(exc), "error")
        except Exception:
            flash(_("اسم الفرع مستخدم"), "error")
        return redirect(url_for("main.admin_branches"))
    return admin_page("branches")


SETTING_KEYS = ("cash_tolerance", "pharmacy_name", "late_window_hours", "rx_max_age_days", "hosting_reminder_enabled", "hosting_expiry_date",
                "hosting_reminder_days")


@bp.route("/admin/settings", methods=["GET", "POST"])
@login_required(*ADMIN)
def admin_settings():
    con = get_db()
    if request.method == "POST":
        fm = request.form
        try:
            vals = {"pharmacy_name": fm.get("pharmacy_name", "").strip() or "الصيدلية",
                    "late_window_hours": str(ledger.parse_qty(fm.get("late_window_hours"), True)),
                    "rx_max_age_days": str(ledger.parse_qty(fm.get("rx_max_age_days") or "0", True)),
                    "hosting_reminder_enabled": "1" if fm.get("hosting_reminder_enabled") else "0",
                    "hosting_expiry_date": ledger.parse_date(fm.get("hosting_expiry_date"), N_("تاريخ الانتهاء")) or "",
                    "hosting_reminder_days": str(ledger.parse_qty(fm.get("hosting_reminder_days") or "7", True)),
                    "cash_tolerance": cash.egp(cash.parse_money(fm.get("cash_tolerance") or "0",
                                                                N_("هامش التطابق بالجنيه")))}
            for k, v in vals.items():
                db.set_setting(con, k, v)
            audit("settings", "، ".join(f"{k}={v}" for k, v in vals.items()))
            flash(_("تم حفظ الإعدادات"), "ok")
        except LedgerError as exc:
            flash(str(exc), "error")
        return redirect(url_for("main.admin_settings"))
    return admin_page("settings", s={k: db.get_setting(con, k) for k in SETTING_KEYS})


@bp.route("/admin/audit")
@login_required(*ADMIN)
def admin_audit():
    q = (request.args.get("q") or "").strip()
    rows = get_db().execute("""SELECT * FROM audit_log WHERE ? = '' OR action LIKE ? OR details LIKE ?
                               OR username LIKE ? ORDER BY id DESC LIMIT 500""",
                            (q, f"%{q}%", f"%{q}%", f"%{q}%")).fetchall()
    return admin_page("audit", rows=rows, q=q)


@bp.route("/admin/backup")
@login_required(*ADMIN)
def admin_backup():
    cfg, con = current_app.config, get_db()
    used = storage.dir_size(cfg["QUOTA_ROOT"])
    imgs = con.execute("""SELECT COUNT(*) n, SUM(s.archived_at IS NULL) unarchived FROM movements m
                          LEFT JOIN rx_image_status s ON s.movement_id=m.id
                          WHERE m.rx_image IS NOT NULL AND s.deleted_at IS NULL""").fetchone()
    autos = sorted(os.listdir(cfg["BACKUP_DIR"]))[::-1] if os.path.isdir(cfg["BACKUP_DIR"]) else []
    return admin_page("backup", confirm_word=CONFIRM_DELETE, uploads=storage.dir_size(cfg["UPLOAD_DIR"]), used=used,
                      quota=storage.QUOTA_BYTES, pct=round(100 * used / storage.QUOTA_BYTES, 1),
                      dbsize=os.path.getsize(cfg["DATABASE"]), imgs=imgs, autos=autos,
                      last=db.get_setting(con, "last_backup_download"))


@bp.route("/admin/backup/db", methods=["POST"])
@login_required(*ADMIN)
def admin_backup_db():
    con = get_db()
    fd, tmp = tempfile.mkstemp(suffix=".sqlite3")
    os.close(fd)
    storage.backup_to(con, tmp)
    with open(tmp, "rb") as fh:
        data = fh.read()
    os.remove(tmp)
    db.set_setting(con, "last_backup_download", db.now_s())
    audit("backup_download", f"{len(data)} bytes")
    return send_file(io.BytesIO(data), as_attachment=True, mimetype="application/octet-stream",
                     download_name=f"pharmacy-backup-{db.now().strftime('%Y-%m-%d_%H%M')}.sqlite3")


@bp.route("/admin/backup/excel", methods=["POST"])
@login_required(*ADMIN)
def admin_backup_excel():
    data = exports.full_dump(get_db(), g.user)
    audit("backup_excel")
    return send_file(io.BytesIO(data), as_attachment=True,
                     download_name=f"pharmacy-all-tables-{db.now().strftime('%Y-%m-%d_%H%M')}.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@bp.route("/admin/backup/images", methods=["POST"])
@login_required(*ADMIN)
def admin_backup_images():
    data = storage.uploads_zip(current_app.config["UPLOAD_DIR"])
    audit("backup_images", f"{len(data)} bytes")
    return send_file(io.BytesIO(data), as_attachment=True, mimetype="application/zip",
                     download_name=f"pharmacy-uploads-{db.now().strftime('%Y-%m-%d_%H%M')}.zip")


@bp.route("/admin/images/archive", methods=["POST"])
@login_required(*ADMIN)
def admin_images_archive():
    con = get_db()
    f = lambda k: ledger.parse_date(request.form.get(k), N_("التاريخ"))
    try:
        with db.immediate(con):
            data, n = storage.archive_zip(con, g.user, current_app.config["UPLOAD_DIR"], f("from"), f("to"))
    except LedgerError as exc:
        flash(str(exc), "error")
        return redirect(url_for("main.admin_backup"))
    return send_file(io.BytesIO(data), as_attachment=True, mimetype="application/zip",
                     download_name=f"rx-images-{f('from') or 'all'}-{f('to') or db.now().date().isoformat()}.zip")


CONFIRM_DELETE = "حذف"  # the word typed to confirm deleting images (the same in both UI languages)


@bp.route("/admin/images/delete", methods=["POST"])
@login_required(*ADMIN)
def admin_images_delete():
    con = get_db()
    try:
        before = ledger.parse_date(request.form.get("before"), N_("التاريخ"))
        if not before:
            raise LedgerError(_("اختر التاريخ"))
        if request.form.get("confirm", "").strip() != CONFIRM_DELETE:
            raise LedgerError(_("للتأكيد اكتب كلمة: {word}").format(word=CONFIRM_DELETE))
        with db.immediate(con):
            n, skipped = storage.delete_archived_before(con, g.user, current_app.config["UPLOAD_DIR"], before)
        flash((_("تم حذف {n} صورة مؤرشفة، وتم تخطي {skipped} صورة لم تُؤرشف بعد") if skipped else
               _("تم حذف {n} صورة مؤرشفة")).format(n=n, skipped=skipped), "ok")
    except LedgerError as exc:
        flash(str(exc), "error")
    return redirect(url_for("main.admin_backup"))
