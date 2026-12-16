"""Arabic / English UI language. Arabic is the default and the message id: _(arabic) -> English when the
current request's language is 'en', otherwise the Arabic text unchanged.

Not translated, ever (see REVIEW_BRIEF.md): Excel exports (exports.py runs under arabic()), text written to the
database (audit details, app-generated movement notes, stored reasons) and CLI output.

N_(arabic) only marks a module-level constant for the catalog scan; translate it where it is displayed: _(X).
"""
import contextlib
import contextvars
import functools

from flask import g, has_request_context, request
from markupsafe import Markup, escape

from i18n_en import EN, EN_PLURAL

LANGS = ("ar", "en")
COOKIE = "lang"
COOKIE_MAX_AGE = 365 * 24 * 3600
_forced = contextvars.ContextVar("i18n_forced_arabic", default=0)


def N_(msg):
    """Mark a constant for translation without translating it (it stays Arabic in the code and the database)."""
    return msg


def lang():
    """'ar' or 'en' for the current request; 'ar' outside a request or inside arabic()."""
    if _forced.get() or not has_request_context():
        return "ar"
    return g.get("lang") or cookie_lang()


def cookie_lang():
    v = request.cookies.get(COOKIE, "")
    return v if v in LANGS else "ar"


def _(msg):
    if lang() != "en":
        return msg
    return EN.get(msg) or msg


@contextlib.contextmanager
def arabic():
    """Force Arabic for a block (exports, audit details, anything that is stored or handed to the inspector)."""
    token = _forced.set(_forced.get() + 1)
    try:
        yield
    finally:
        _forced.reset(token)


def arabic_only(fn):
    @functools.wraps(fn)
    def wrapper(*a, **kw):
        with arabic():
            return fn(*a, **kw)
    return wrapper


# Unit names are master data typed by the admin (default علبة / شريط). Only these known words are translated
# for display; anything else the admin typed is shown as stored.
UNIT_WORDS = (N_("علبة"), N_("شريط"), N_("أمبول"), N_("زجاجة"), N_("فيال"), N_("كيس"))


def unit(word, n=1):
    """Display name of a unit word; in English the plural when n != 1 ('2 boxes'). Arabic: unchanged."""
    if word not in UNIT_WORDS:
        return word or ""
    w = _(word)
    if lang() == "en" and n != 1:
        return EN_PLURAL.get(w, w)
    return w


# Strings used by static/app.js (looked up there with T('…'), falling back to the Arabic).
JS_MSGS = (
    N_("مطابق"), N_("عجز {qty}"), N_("زيادة {qty}"),
    N_("الباركود غير مسجل لأي صنف"), N_("الصنف «{name}» موقوف (غير مفعّل) ولا يمكن اختياره"),
    N_("الصلاحية"), N_("التشغيلة"), N_("تم ملء {fields} من الباركود — راجعها قبل الحفظ."), N_(" و"),
    N_("لا يوجد صنف بهذا الاسم"), N_("أكثر من صنف مطابق — اختر من القائمة"),
    N_("تمت قراءة باركود داخل خانة «{name}» وتم تجاهله. لتغيير الصنف اضغط «تغيير»."),
    N_("استخدام"), N_("هذا الرقم القومي مسجل باسم آخر"), N_("المسجل بهذا الموبايل: "),
    N_("المسجل بهذا الرقم القومي: "), N_("بيانات عميل سابق تختلف عما كتبته: "), N_("تم ملء بيانات عميل سابق: "),
    N_("عميل سابق بهذا الرقم: "), N_("حجم الصورة بعد الضغط: {kb} KB"), N_("تعذر قراءة الصورة. صوّر الروشتة مرة أخرى."),
    N_("الباركود غير مسجل كباركود دولي. للبحث بكود بي كونيكت اختر فرعًا أولاً."), N_("اختر الصنف أولاً"),
    N_("اكتب الكمية"), N_("الكمية أكبر من الرصيد المتاح ({balance})"), N_("جارٍ الحفظ…"), N_("رقم غير صحيح"),
    N_("{amount} جنيه"), N_("(فرق {amount} داخل الهامش)"),
)


def js_catalog():
    """{arabic: english} for app.js; empty in Arabic (T() then returns its argument)."""
    if lang() != "en":
        return {}
    out = {m: EN[m] for m in JS_MSGS if EN.get(m)}
    out.update({"pl:" + k: v for k, v in EN_PLURAL.items()})      # app.js: plural unit names (UN())
    return out


def init_app(app):
    """Register before any other before_request hook so error messages raised there are translated too."""

    @app.before_request
    def _resolve_lang():
        g.lang = cookie_lang()

    def jinja_(msg):
        # Escaped Markup: '.format()' on it escapes plain arguments and keeps Markup ones (e.g. <bdi>…</bdi>).
        return escape(_(msg))

    app.jinja_env.globals.update(_=jinja_, unit=unit, unit_words=UNIT_WORDS, Markup=Markup)

    @app.context_processor
    def _i18n_ctx():
        return {"js_i18n": js_catalog()}
