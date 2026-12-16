"""Flask app factory, auth, CSRF, branch scoping, CLI (init-db / reset-password)."""
import datetime as dt
import functools
import hmac
import math
import os
import secrets

import click
from flask import Flask, abort, flash, g, redirect, request, session, url_for
from markupsafe import Markup
from werkzeug.security import generate_password_hash

import db
import i18n
from i18n import N_, _

ROOT = os.path.dirname(os.path.abspath(__file__))
ROLE_LABELS = {"seller": N_("بائع"), "pharmacist": N_("صيدلي"), "admin": N_("مدير")}  # translate at display


def _secret_key(instance):
    key = os.environ.get("PHARMACY_SECRET_KEY")
    if key:
        return key
    path = os.path.join(instance, "secret_key")
    if not os.path.exists(path):
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_hex(32))
    with open(path) as f:
        return f.read().strip()


def create_app(test_config=None):
    app = Flask(__name__, instance_path=os.path.join(ROOT, "instance"))
    os.makedirs(app.instance_path, exist_ok=True)
    app.config.update(
        DATABASE=os.environ.get("PHARMACY_DB", os.path.join(app.instance_path, "pharmacy.sqlite3")),
        BACKUP_DIR=os.environ.get("PHARMACY_BACKUP_DIR", os.path.join(ROOT, "backups")),
        UPLOAD_DIR=os.environ.get("PHARMACY_UPLOAD_DIR", os.path.join(ROOT, "uploads")),
        QUOTA_ROOT=os.environ.get("PHARMACY_QUOTA_ROOT", os.path.expanduser("~")),
        SESSION_COOKIE_SECURE=os.environ.get("PHARMACY_INSECURE_COOKIES") != "1",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_NAME="pharmacy_session",
        PERMANENT_SESSION_LIFETIME=dt.timedelta(hours=14),
        MAX_CONTENT_LENGTH=4 * 1024 * 1024,
        DEBUG=False,
    )
    if test_config:
        app.config.update(test_config)
    app.secret_key = app.config.get("SECRET_KEY") or _secret_key(app.instance_path)

    @app.teardown_appcontext
    def _close(_exc):
        con = g.pop("db", None)
        if con is not None:
            con.close()

    i18n.init_app(app)  # first before_request hook: g.lang is set before anything below can raise

    @app.before_request
    def _load_user_and_csrf():
        g.user = None
        uid = session.get("uid")
        if uid:
            u = get_db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
            # A password reset or deactivation invalidates existing sessions.
            if u and hmac.compare_digest(session.get("pwv", ""), u["password_hash"][-16:]):
                if u["active"]:
                    g.user = u
                else:
                    session.clear()
                    flash(_("الحساب موقوف"), "error")
                    return redirect(url_for("main.login"))
            else:
                session.clear()
        if request.method == "POST":
            sent = request.form.get("csrf_token") or request.headers.get("X-CSRF-Token") or ""
            if not sent or not hmac.compare_digest(sent.encode(), session.get("csrf", "").encode()):
                abort(400, _("انتهت صلاحية الصفحة أو الطلب غير صالح. ارجع وأعد المحاولة."))

    @app.after_request
    def _headers(resp):
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "same-origin")
        resp.headers.setdefault("Content-Security-Policy",
                                "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
                                "script-src 'self'; font-src 'self'; frame-ancestors 'none'")
        if request.endpoint != "static":
            resp.headers.setdefault("Cache-Control", "no-store")
        return resp

    @app.context_processor
    def _ctx():
        return {"csrf_field": csrf_field, "ROLE_LABELS": ROLE_LABELS, "nonce": secrets.token_hex(12)}

    import views
    app.register_blueprint(views.bp)

    @app.cli.command("init-db")
    @click.option("--generate-password", is_flag=True, help="Generate and print the admin password.")
    def init_db_cmd(generate_password):
        """Create schema, two branches and the admin user (first run)."""
        con = db.connect(app.config["DATABASE"])
        db.init_schema(con)
        if not con.execute("SELECT 1 FROM branches").fetchone():
            con.execute("INSERT INTO branches(name) VALUES('الفرع الأول'), ('الفرع الثاني')")
            click.echo("Created 2 branches (rename them from the admin screen).")
        if con.execute("SELECT 1 FROM users WHERE role='admin'").fetchone():
            click.echo("Admin already exists; schema is up to date.")
            return
        if generate_password:
            pw = secrets.token_urlsafe(9)
        else:
            pw = click.prompt("Admin password (min 8 chars)", hide_input=True, confirmation_prompt=True)
            if len(pw) < 8:
                raise click.ClickException("Password too short")
        create_user(con, "admin", "مدير النظام", pw, "admin", None)
        click.echo(f"Admin user: admin\nPassword: {pw}" if generate_password else "Admin user 'admin' created.")

    @app.cli.command("reset-password")
    @click.argument("username")
    def reset_password_cmd(username):
        """Set a new random password for a user (e.g. a locked-out admin)."""
        con = db.connect(app.config["DATABASE"])
        pw = secrets.token_urlsafe(9)
        n = con.execute("UPDATE users SET password_hash=?, active=1 WHERE username=?",
                        (generate_password_hash(pw), username)).rowcount
        if not n:
            raise click.ClickException("No such user")
        con.execute("DELETE FROM login_failures WHERE username=?", (username,))
        db.audit(con, None, "password_reset_cli", username)
        click.echo(f"New password for {username}: {pw}")

    return app


def get_db():
    if "db" not in g:
        from flask import current_app
        g.db = db.connect(current_app.config["DATABASE"])
        db.ensure_additions(g.db, current_app.config["DATABASE"])
    return g.db


def create_user(con, username, full_name, password, role, branch_id):
    return con.execute("""INSERT INTO users(username, full_name, password_hash, role, branch_id, created_at)
                          VALUES(?,?,?,?,?,?)""", (username.strip(), full_name.strip(),
                                                   generate_password_hash(password), role,
                                                   None if role == "admin" else branch_id, db.now_s())).lastrowid


# Login lockout: one shared definition for the login route and the users screen.
LOCK_USER_FAILS = 5     # failed attempts per username ...
LOCK_IP_FAILS = 30      # ... or per IP address ...
LOCK_WINDOW_MIN = 15    # ... inside this many minutes


def lock_since():
    return (db.now() - dt.timedelta(minutes=LOCK_WINDOW_MIN)).strftime(db.FMT)


def user_lock_minutes(con, username):
    """Minutes until the username-based lockout lifts (0 = not locked)."""
    ats = [r[0] for r in con.execute("SELECT at FROM login_failures WHERE username=? COLLATE NOCASE AND at>=? "
                                     "ORDER BY at", (username, lock_since()))]
    if len(ats) < LOCK_USER_FAILS:
        return 0
    # Locked until enough of the oldest failures leave the window to bring the count below the threshold.
    frees_at = dt.datetime.strptime(ats[len(ats) - LOCK_USER_FAILS], db.FMT) + dt.timedelta(minutes=LOCK_WINDOW_MIN)
    return max(1, math.ceil((frees_at - db.now()).total_seconds() / 60))


def ip_locked(con, ip):
    return con.execute("SELECT COUNT(*) FROM login_failures WHERE ip=? AND at>=?",
                       (ip, lock_since())).fetchone()[0] >= LOCK_IP_FAILS


def csrf_token():
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(32)
    return session["csrf"]


def csrf_field():
    return Markup(f'<input type="hidden" name="csrf_token" value="{csrf_token()}">')


def login_required(*roles):
    def deco(fn):
        @functools.wraps(fn)
        def wrapper(*a, **kw):
            if not g.user:
                return redirect(url_for("main.login", next=request.full_path))
            if roles and g.user["role"] not in roles:
                abort(403)
            return fn(*a, **kw)
        return wrapper
    return deco


def scope_branch(requested=None, allow_all=False):
    """Branch isolation. Non-admins are pinned to their own branch; a different id is tampering (403).
    Admin: the requested branch, None ('all') if allowed, else the first active branch."""
    u = g.user
    requested = (str(requested).strip() if requested is not None else "")
    if u["role"] != "admin":
        if requested not in ("", "all", str(u["branch_id"])):
            abort(403)
        return u["branch_id"]
    if requested in ("", "all"):
        if allow_all:
            return None
        row = get_db().execute("SELECT id FROM branches WHERE active=1 ORDER BY id LIMIT 1").fetchone()
        if not row:
            abort(400, _("لا توجد فروع مفعّلة"))
        return row["id"]
    if not requested.isdigit() or not get_db().execute("SELECT 1 FROM branches WHERE id=?", (requested,)).fetchone():
        abort(404)
    return int(requested)


def client_ip():
    return request.headers.get("X-Real-IP") or request.remote_addr
