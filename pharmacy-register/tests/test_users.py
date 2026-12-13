"""Admin → users: status chips, stop/start, unlock, stopped-session handling, role legend."""
import datetime as dt

import app as app_mod
import db
from conftest import user


def _fail(c, username, n, password="bad"):
    for _ in range(n):
        assert c.post("/login", {"username": username, "password": password}).status_code == 401


def test_lock_helper_shared_with_login(app, login, con):
    anon = login()
    _fail(anon, "sellerA", app_mod.LOCK_USER_FAILS - 1)
    assert app_mod.user_lock_minutes(con, "sellerA") == 0
    _fail(anon, "SELLERA", 1)  # same username, other case
    assert app_mod.user_lock_minutes(con, "sellerA") == app_mod.LOCK_WINDOW_MIN
    # The oldest failure leaving the window lifts the lock (count drops below the threshold).
    old = (db.now() - dt.timedelta(minutes=app_mod.LOCK_WINDOW_MIN - 4)).strftime(db.FMT)
    con.execute("UPDATE login_failures SET at=? WHERE id=(SELECT MIN(id) FROM login_failures)", (old,))
    assert app_mod.user_lock_minutes(con, "sellerA") == 4


def test_status_chips_and_unlock(app, login, con):
    a = login("admin")
    anon = login()
    _fail(anon, "sellerA", app_mod.LOCK_USER_FAILS)
    con.execute("UPDATE users SET active=0 WHERE username='sellerB'")
    html = a.get("/admin/users").data.decode()
    assert f"محظور مؤقتًا — يتبقى {app_mod.LOCK_WINDOW_MIN} دقيقة" in html
    assert '<span class="ustat off">موقوف</span>' in html and '<span class="ustat on">نشط</span>' in html
    sa = user(con, "sellerA")
    assert f"/admin/users/{sa['id']}/unlock" in html
    assert f"/admin/users/{user(con, 'pharmA')['id']}/unlock" not in html  # only shown when locked
    # Role legend, matching the README table
    assert "بائع</b>بيع ووارد في فرعه فقط" in html and "<b>مدير</b>كل الفروع" in html
    # Unlock: CSRF required, then the person logs in with the same password.
    assert a.c.post(f"/admin/users/{sa['id']}/unlock").status_code == 400
    assert login().post("/login", {"username": "sellerA", "password": "secret123"}).status_code == 401
    r = a.post(f"/admin/users/{sa['id']}/unlock")
    assert r.status_code == 302
    assert con.execute("SELECT COUNT(*) FROM login_failures WHERE username='sellerA'").fetchone()[0] == 0
    assert login("sellerA")
    assert con.execute("SELECT 1 FROM audit_log WHERE action='user_unlock' AND details LIKE 'sellerA%'").fetchone()
    # Non-admins cannot use the actions
    assert login("pharmA").post(f"/admin/users/{sa['id']}/unlock").status_code == 403


def test_unlock_clears_ip_failures_of_that_username(app, login, con):
    anon, adm = login(), login("admin")  # admin logged in before the IP got blocked
    con.executemany("INSERT INTO login_failures(username, ip, at) VALUES(?,?,?)",
                    [("sellerA", "127.0.0.1", db.now_s())] * app_mod.LOCK_IP_FAILS)
    assert app_mod.ip_locked(con, "127.0.0.1")
    r = anon.post("/login", {"username": "pharmA", "password": "secret123"})
    assert r.status_code == 401  # whole IP blocked
    adm.post(f"/admin/users/{user(con, 'sellerA')['id']}/unlock")
    assert not app_mod.ip_locked(con, "127.0.0.1")
    assert login("sellerA")


def test_stop_start_and_guards(app, login, con):
    a = login("admin")
    sa, me = user(con, "sellerA"), user(con, "admin")
    seller = login("sellerA")
    assert seller.get("/sale").status_code == 200
    r = a.post(f"/admin/users/{sa['id']}/active")
    assert r.status_code == 302 and user(con, "sellerA")["active"] == 0
    # The stopped user's very next request ends the session and lands on the login page with a message.
    r = seller.get("/sale")
    assert r.status_code == 302 and "/login" in r.headers["Location"]
    page = seller.get(r.headers["Location"]).data.decode()
    assert "الحساب موقوف" in page
    assert seller.get("/sale").status_code == 302  # session really gone
    # A POST from the stopped session is redirected too, not executed.
    seller2 = login("sellerB")
    a.post(f"/admin/users/{user(con, 'sellerB')['id']}/active")
    r = seller2.c.post("/sale", data={"csrf_token": "x"})
    assert r.status_code == 302 and "/login" in r.headers["Location"]
    # Login of a stopped user: special message only with the correct password.
    anon = login()
    r = anon.post("/login", {"username": "sellerA", "password": "secret123"})
    assert r.status_code == 403 and "الحساب موقوف، راجع المدير" in r.data.decode()
    r = anon.post("/login", {"username": "sellerA", "password": "wrong"})
    assert r.status_code == 401 and "موقوف" not in r.data.decode() and "غير صحيحة" in r.data.decode()
    r = anon.post("/login", {"username": "nobody", "password": "wrong"})
    assert "غير صحيحة" in r.data.decode()
    # Start again
    a.post(f"/admin/users/{sa['id']}/active")
    assert user(con, "sellerA")["active"] == 1 and login("sellerA")
    acts = [r[0] for r in con.execute("SELECT action FROM audit_log WHERE action IN ('user_stop','user_start')")]
    assert acts == ["user_stop", "user_stop", "user_start"]
    # Cannot stop yourself (no button either), nor the last active admin.
    html = a.get("/admin/users").data.decode()
    assert f"/admin/users/{me['id']}/active" not in html
    r = a.post(f"/admin/users/{me['id']}/active", follow_redirects=True)
    assert "لا يمكنك إيقاف حسابك" in r.data.decode() and user(con, "admin")["active"] == 1
    a.post("/admin/users", {"username": "admin2", "full_name": "مدير 2", "password": "pass1234", "role": "admin"})
    a2 = login()
    assert a2.post("/login", {"username": "admin2", "password": "pass1234"}).status_code == 302
    r = a2.post(f"/admin/users/{me['id']}/active")
    assert user(con, "admin")["active"] == 0  # another active admin remains: allowed
    # Last active admin: the guard refuses even when the acting admin is someone else
    # (only reachable via the edit form/role change race, so checked on the shared helper).
    import views
    from flask import g
    with app.test_request_context():
        g.user = user(con, "admin")  # now stopped; admin2 is the only active admin
        try:
            views._check_can_stop(con, user(con, "admin2"))
            raise AssertionError("expected refusal")
        except views.LedgerError as exc:
            assert "آخر مدير نشط" in str(exc)
