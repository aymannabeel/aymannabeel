"""Files on disk: SQLite backups, prescription images, disk usage."""
import base64
import binascii
import glob
import io
import os
import secrets
import sqlite3
import zipfile

import db
from i18n import _
from ledger import LedgerError

KEEP_DAILY = 14
MAX_IMAGE_BYTES = 400 * 1024
QUOTA_BYTES = 512 * 1024 * 1024


# ---------- backups ----------
def backup_to(con, path):
    """Consistent copy using the sqlite3 online backup API."""
    dst = sqlite3.connect(path)
    try:
        con.backup(dst)
    finally:
        dst.close()


def daily_snapshot(con, backup_dir):
    """Called on each successful login; snapshots once per Cairo day, keeps the last 14."""
    today = db.now().date().isoformat()
    if db.get_setting(con, "last_auto_backup_date") == today:
        return None
    os.makedirs(backup_dir, exist_ok=True)
    path = os.path.join(backup_dir, f"auto-{today}.sqlite3")
    backup_to(con, path)
    db.set_setting(con, "last_auto_backup_date", today)
    for old in sorted(glob.glob(os.path.join(backup_dir, "auto-*.sqlite3")))[:-KEEP_DAILY]:
        os.remove(old)
    return path


# ---------- prescription images ----------
def sniff(data):
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    return None


def read_upload(file_storage=None, data_url=""):
    """Bytes of the prescription image from either the raw file field or the client-compressed
    data URL. Returns None when no image was given."""
    data = b""
    if data_url:
        try:
            data = base64.b64decode(data_url.split(",", 1)[-1], validate=True)
        except (binascii.Error, ValueError):
            raise LedgerError(_("صورة الروشتة غير صالحة")) from None
    elif file_storage is not None and file_storage.filename:
        data = file_storage.read(MAX_IMAGE_BYTES + 1)
    if not data:
        return None
    if len(data) > MAX_IMAGE_BYTES:
        raise LedgerError(_("حجم صورة الروشتة كبير جدًا (الحد 400 كيلوبايت)"))
    if not sniff(data):
        raise LedgerError(_("صورة الروشتة يجب أن تكون JPG أو PNG"))
    return data


def save_image(upload_dir, data):
    os.makedirs(upload_dir, exist_ok=True)
    name = f"{secrets.token_hex(16)}.{sniff(data)}"
    with open(os.path.join(upload_dir, name), "wb") as f:
        f.write(data)
    return name


def image_path(upload_dir, name):
    if not name or "/" in name or "\\" in name or name.startswith("."):
        return None
    p = os.path.join(upload_dir, name)
    return p if os.path.isfile(p) else None


def _image_rows(con, date_from=None, date_to=None, before=None):
    sql = """SELECT m.id, m.moved_at, m.rx_image, b.name branch_name, s.deleted_at FROM movements m
             JOIN branches b ON b.id = m.branch_id LEFT JOIN rx_image_status s ON s.movement_id = m.id
             WHERE m.rx_image IS NOT NULL AND s.deleted_at IS NULL"""
    args = []
    if date_from:
        sql += " AND m.moved_at >= ?"; args.append(date_from + " 00:00:00")
    if date_to:
        sql += " AND m.moved_at <= ?"; args.append(date_to + " 23:59:59")
    if before:
        sql += " AND m.moved_at < ?"; args.append(before + " 00:00:00")
    return con.execute(sql + " ORDER BY m.id", args).fetchall()


def archive_zip(con, user, upload_dir, date_from=None, date_to=None):
    """Zip of images (named by sale serial/date/branch); marks them archived. Returns (bytes, count)."""
    buf, n = io.BytesIO(), 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for r in _image_rows(con, date_from, date_to):
            p = image_path(upload_dir, r["rx_image"])
            if not p:
                continue
            ext = r["rx_image"].rsplit(".", 1)[-1]
            z.write(p, f"{r['id']:06d}_{r['moved_at'][:10]}_{r['branch_name']}.{ext}")
            n += 1
            con.execute("""INSERT INTO rx_image_status(movement_id, archived_at, archived_by) VALUES(?,?,?)
                           ON CONFLICT(movement_id) DO UPDATE SET archived_at=excluded.archived_at,
                           archived_by=excluded.archived_by""", (r["id"], db.now_s(), user["id"]))
    db.audit(con, user, "rx_archive", f"أرشفة {n} صورة روشتة ({date_from or '...'} → {date_to or '...'})")
    return buf.getvalue(), n


def uploads_zip(upload_dir):
    """Raw copy of the uploads folder (stored file names) for disaster recovery: unzip into uploads/."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        if os.path.isdir(upload_dir):
            for name in sorted(os.listdir(upload_dir)):
                if name.endswith((".jpg", ".png")):
                    z.write(os.path.join(upload_dir, name), name)
    return buf.getvalue()


def delete_archived_before(con, user, upload_dir, before):
    """Delete image files older than `before` that were already archived. The sale row keeps
    rx_image (so 'had image' stays visible) and rx_image_status records the deletion."""
    deleted = skipped = 0
    for r in _image_rows(con, before=before):
        st = con.execute("SELECT archived_at FROM rx_image_status WHERE movement_id=?", (r["id"],)).fetchone()
        if not st or not st["archived_at"]:
            skipped += 1
            continue
        p = image_path(upload_dir, r["rx_image"])
        if p:
            os.remove(p)
        con.execute("UPDATE rx_image_status SET deleted_at=?, deleted_by=? WHERE movement_id=?",
                    (db.now_s(), user["id"], r["id"]))
        deleted += 1
    db.audit(con, user, "rx_delete", f"حذف {deleted} صورة روشتة مؤرشفة قبل {before} (تم تخطي {skipped} غير مؤرشفة)")
    return deleted, skipped


def dir_size(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total
