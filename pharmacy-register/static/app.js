/* Vanilla JS, no dependencies. Progressive enhancement only: the server validates everything. */
(function () {
  'use strict';
  var ROOT = document.body.dataset.root || '';
  /* UI strings: the Arabic text is the key; English comes from the JSON block base.html renders (empty in Arabic).
     T(text, {name: x}) fills {name} placeholders. */
  var I18N = (function () {
    var e = document.getElementById('i18n');
    try { return e ? JSON.parse(e.textContent) : {}; } catch (x) { return {}; }
  })();
  function T(s, args) {
    var t = I18N[s] || s;
    return args ? t.replace(/\{(\w+)\}/g, function (m, k) { return k in args ? args[k] : m; }) : t;
  }
  /* Unit name for a count: English plural when n != 1 ('2 boxes'); Arabic unchanged (no 'pl:' keys). */
  function UN(w, n) { return (n !== 1 && I18N['pl:' + w]) || w; }
  var AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹';
  function ascii(s) {
    return String(s || '').replace(/[٠-٩]/g, function (d) { return AR.indexOf(d); })
      .replace(/[۰-۹]/g, function (d) { return FA.indexOf(d); });
  }
  function norm(s) {
    return ascii(s).toLowerCase().replace(/[ً-ْـ]/g, '')
      .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  /* Same rules as ledger.fmt_qty in Python: sub-unit integer -> "N علبة + M شريط". */
  function fmtQty(q, spm, main, sub) {
    q = parseInt(q, 10) || 0; spm = Math.max(parseInt(spm, 10) || 1, 1);
    var neg = q < 0; q = Math.abs(q);
    if (spm === 1) return (neg ? '-' : '') + q + ' ' + UN(main, q);
    var b = Math.floor(q / spm), r = q % spm, parts = [];
    if (b) parts.push(b + ' ' + UN(main, b));
    if (r) parts.push(r + ' ' + UN(sub, r));
    var t = parts.join(' + ') || ('0 ' + UN(main, 0));
    return neg ? '-' + (parts.length > 1 ? '(' + t + ')' : t) : t;
  }
  window.fmtQty = fmtQty;
  /* Same rules as ledger.fmt_diff / diff_kind: signed difference as RTL-friendly words. */
  function fmtDiff(q, spm, main, sub) {
    q = parseInt(q, 10) || 0;
    if (q === 0) return T('مطابق');
    var a = { qty: fmtQty(Math.abs(q), spm, main, sub) };
    return q < 0 ? T('عجز {qty}', a) : T('زيادة {qty}', a);
  }
  function diffKind(q) { return q < 0 ? 'short' : (q > 0 ? 'surplus' : 'match'); }
  function num(v) { return parseInt(ascii(v), 10) || 0; }
  /* ---- barcode / item-code scan: mirror of barcodes.parse_scan in Python (keep both in step) ---- */
  var GS = '\x1d', FIXED = { '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
  var VARIABLE = { '10': 1, '21': 1, '22': 1, '30': 1, '37': 1 };
  function cleanScan(raw) {
    var s = ascii(raw).replace(/^[\s\x1c-\x1f]+|[\s\x1c-\x1f]+$/g, '');
    s = s.replace(/^\][A-Za-z][0-9A-Za-z]/, '');
    return s.replace(/[ \t\r\n ‏‎]/g, '');
  }
  function gs1Expiry(v) {
    if (!/^\d{6}$/.test(v || '')) return null;
    var y = 2000 + parseInt(v.slice(0, 2), 10), m = parseInt(v.slice(2, 4), 10), d = parseInt(v.slice(4), 10);
    if (m < 1 || m > 12) return null;
    var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (d === 0) d = last;
    if (d > last) return null;
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return y + '-' + p2(m) + '-' + p2(d);
  }
  function parseGs1(s) {
    var out = {}, i = 0, m;
    if (s.charAt(0) === '(') {
      var re = /\((\d{2,4})\)([^(]*)/g;
      while ((m = re.exec(s))) if (!(m[1] in out)) out[m[1]] = m[2].split(GS).join('');
      return out;
    }
    while (i < s.length) {
      if (s.charAt(i) === GS) { i++; continue; }
      var ai = s.substr(i, 2);
      if (FIXED[ai]) { if (!(ai in out)) out[ai] = s.substr(i + 2, FIXED[ai]); i += 2 + FIXED[ai]; }
      else if (VARIABLE[ai]) {
        var j = s.indexOf(GS, i + 2); if (j < 0) j = s.length;
        if (!(ai in out)) out[ai] = s.slice(i + 2, j); i = j + 1;
      } else break;
    }
    return out;
  }
  function parseScan(raw) {
    var s = cleanScan(raw);
    var r = { text: s.split(GS).join(''), gtin: null, key: null, expiry: null, batch: null };
    var gs1 = /^\(01\)\d{14}/.test(s) || (/^01\d{14}/.test(s) && s.length > 16) || /^01\d{14}$/.test(s);
    if (gs1) {
      var ai = parseGs1(s);
      r.gtin = ai['01'] || null; r.expiry = gs1Expiry(ai['17']); r.batch = ai['10'] || null;
    } else if (/^\d{8,14}$/.test(r.text)) r.gtin = r.text;
    if (r.gtin) r.key = r.gtin.replace(/^0+/, '') || '0';
    return r;
  }
  window.parseScan = parseScan;
  function scanHits(p, intl, bcon) {  /* intl: stored intl keys, bcon: stored B-Connect codes */
    return !!p.text && ((p.key && intl.indexOf(p.key) >= 0) || bcon.indexOf(p.text) >= 0);
  }
  function looksLikeCode(v) { v = cleanScan(v); return v.length >= 4 && /\d/.test(v) && !/\s/.test(ascii(v).trim()); }
  var STOPPED = (function () {
    var e = document.getElementById('stopped-codes');
    try { return e ? JSON.parse(e.textContent) : []; } catch (x) { return []; }
  })();
  function stoppedHit(p) {
    for (var i = 0; i < STOPPED.length; i++) {
      var c = STOPPED[i];
      if ((c.k === 'intl' && p.key && c.c === p.key) || (c.k === 'bconnect' && c.c === p.text)) return c;
    }
    return null;
  }
  var MSG_UNKNOWN = T('الباركود غير مسجل لأي صنف'), MSG_NONAME = T('لا يوجد صنف بهذا الاسم');
  function stoppedMsg(c) { return T('الصنف «{name}» موقوف (غير مفعّل) ولا يمكن اختياره', { name: c.name }); }
  function msgBox(after) {
    var m = after.parentNode.querySelector('.scan-msg');
    if (!m) { m = el('p', 'scan-msg'); m.setAttribute('role', 'alert'); m.hidden = true; after.insertAdjacentElement('afterend', m); }
    return {
      say: function (t) { m.textContent = t; m.hidden = !t; },
      clear: function () { m.textContent = ''; m.hidden = true; }
    };
  }

  function getJSON(url, cb) {
    fetch(ROOT + url, { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j) cb(j); }).catch(function () {});
  }

  /* ---- drug picker (text search + barcode / B-Connect code scan) ---- */
  document.querySelectorAll('[data-picker]').forEach(function (p) {
    var drugs = JSON.parse(p.querySelector('.drugs-data').textContent);
    var search = p.querySelector('.search'), hidden = p.querySelector('input[name=drug_id]');
    var list = p.querySelector('.options'), picked = p.querySelector('.picked'), bal = p.querySelector('[data-balance]');
    var msg = msgBox(search), timer = null;
    function show(d) { bal.textContent = fmtQty(d.balance, d.spm, d.main, d.sub); picked.classList.toggle('zero', d.balance <= 0); }
    function applyUnits(d) {
      var form = p.form || search.form;
      p.dataset.spm = d.spm;
      form.querySelectorAll('[data-name=main]').forEach(function (e) { e.textContent = d.main; });
      form.querySelectorAll('[data-name=sub]').forEach(function (e) { e.textContent = d.sub; });
      var tog = form.querySelector('[data-unit-toggle]');
      if (tog) {
        tog.hidden = d.spm <= 1;
        if (d.spm <= 1) tog.querySelector('input[value=main]').checked = true;
      }
      var sw = form.querySelector('[data-sub-wrap]');
      if (sw) { sw.hidden = d.spm <= 1; if (d.spm <= 1) sw.querySelector('input').value = ''; }
    }
    function choose(d) {
      clearTimeout(timer); msg.clear();
      hidden.value = d.id; p.dataset.balance = d.balance;
      p.querySelector('.pname').textContent = d.name + ' ' + d.strength;
      p.querySelector('.ppack').textContent = d.spm > 1 ? '(' + d.main + ' = ' + d.spm + ' ' + UN(d.sub, d.spm) + ')' : '';
      applyUnits(d);
      show(d); picked.hidden = false; search.hidden = true; list.hidden = true;
      getJSON('/api/balance?drug_id=' + d.id + '&branch=' + p.dataset.branch, function (j) {
        d.balance = j.balance; p.dataset.balance = j.balance; show(d);
      });
      var q = p.form && p.form.querySelector('input[name=qty]');
      if (q) { q.focus(); q.select(); }
    }
    function prefill(sc) {  /* GS1 expiry / batch -> receipt fields, only if empty */
      var f = p.form, done = [];
      [['expiry_date', sc.expiry, T('الصلاحية')], ['batch_no', sc.batch, T('التشغيلة')]].forEach(function (x) {
        var i = f && f.querySelector('[name=' + x[0] + ']');
        if (i && x[1] && !i.value) { i.value = x[1]; done.push(x[2]); }
      });
      if (done.length) {
        var n = f.querySelector('.from-barcode') || el('p', 'hint from-barcode');
        n.textContent = T('تم ملء {fields} من الباركود — راجعها قبل الحفظ.', { fields: done.join(T(' و')) });
        f.querySelector('[name=expiry_date]').closest('.row').insertAdjacentElement('afterend', n);
      }
    }
    function byScan(sc) {
      for (var i = 0; i < drugs.length; i++) if (scanHits(sc, drugs[i].bi, drugs[i].bb)) return drugs[i];
      return null;
    }
    function textMatches() {
      var q = norm(search.value).trim();
      return drugs.filter(function (d) {
        return !q || norm(d.name + ' ' + d.code + ' ' + d.ingredient + ' ' + d.strength).indexOf(q) >= 0;
      });
    }
    function pickScan(v) {  /* returns true if handled as a code (selected or explained) */
      var sc = parseScan(v), d = byScan(sc);
      if (d) { choose(d); prefill(sc); return true; }
      var st = stoppedHit(sc);
      if (st) { msg.say(stoppedMsg(st)); search.focus(); search.select(); return true; }
      return false;
    }
    function render() {
      list.innerHTML = '';
      textMatches().slice(0, 40).forEach(function (d) {
        var b = el('button', 'opt' + (d.balance <= 0 ? ' zero' : ''));
        b.type = 'button';
        var t = el('span', 'n', d.name + ' ' + d.strength);
        t.appendChild(el('small', '', '  ' + d.code + (d.ingredient ? ' · ' + d.ingredient : '')));
        b.appendChild(t);
        b.appendChild(el('span', 'b', fmtQty(d.balance, d.spm, d.main, d.sub)));
        b.addEventListener('click', function () { choose(d); });
        list.appendChild(b);
      });
      if (!list.children.length) list.appendChild(el('div', 'empty', looksLikeCode(search.value) ? MSG_UNKNOWN : MSG_NONAME));
    }
    function enter() {
      clearTimeout(timer);
      var v = search.value;
      if (!v.trim()) return;
      if (pickScan(v)) return;
      var m = textMatches();
      if (m.length === 1) { choose(m[0]); return; }
      if (m.length > 1) { msg.say(T('أكثر من صنف مطابق — اختر من القائمة')); return; }
      msg.say(looksLikeCode(v) ? MSG_UNKNOWN : MSG_NONAME);
      search.focus(); search.select();
    }
    p.form = search.form;
    p.pickCode = function (code) {  /* used by the form guard when a scan lands in another field */
      if (!search.hidden) { search.value = code; render(); enter(); return true; }
      return false;
    };
    p.say = msg.say;
    search.addEventListener('input', function () {
      msg.clear(); render(); clearTimeout(timer);
      /* typed (not scanned+Enter) full code: select after a short pause; short codes need Enter */
      if (cleanScan(search.value).length >= 6) timer = setTimeout(function () {
        var sc = parseScan(search.value);
        if (!search.hidden && byScan(sc)) pickScan(search.value);
      }, 400);
    });
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); enter(); }
    });
    p.querySelector('.change').addEventListener('click', function () {
      hidden.value = ''; picked.hidden = true; search.hidden = false; list.hidden = false;
      search.value = ''; render(); search.focus();
    });
    render();
    var pre = drugs.filter(function (d) { return String(d.id) === hidden.value; })[0];
    if (pre) choose(pre);
    else if (p.hasAttribute('data-autofocus')) search.focus();
  });

  /* ---- some barcode scanners send a control key (F12, Ctrl+Shift+I/J/C, Ctrl+J...) around the code, which
     opens the browser's developer tools or downloads. Swallow those keys on staff pages. ---- */
  if (document.addEventListener) document.addEventListener('keydown', function (e) {
    var k = (e.key || '').toLowerCase();
    var dev = e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && (k === 'i' || k === 'j' || k === 'c'));
    var ctl = e.ctrlKey && !e.shiftKey && !e.altKey && (k === 'j' || k === 'u' || k === 'm');
    if (dev || ctl) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  /* ---- scan guard: Enter never submits from a text field; a scan burst in another field is undone ---- */
  document.querySelectorAll('form[data-scan-guard]').forEach(function (form) {
    var FAST = 35, MIN_BURST = 6;
    function fields() {
      return Array.prototype.filter.call(form.querySelectorAll(
        'input:not([type=hidden]):not([type=file]):not([type=radio]), select, button.primary'),
        function (x) { return !x.disabled && x.offsetParent !== null && true; });
    }
    form.addEventListener('keydown', function (e) {
      var t = e.target;
      if (!t.matches || !t.matches('input, select') || t.classList.contains('search')) return;
      var now = Date.now();
      if (e.key && e.key.length === 1 && t.tagName === 'INPUT') {
        if (!t._last || now - t._last > FAST) { t._before = t.value; t._burst = 0; }
        t._burst = (t._burst || 0) + 1; t._last = now;
        return;
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var scanned = t.tagName === 'INPUT' && t._burst >= MIN_BURST && now - t._last <= 120;
      if (scanned) {
        var before = t._before || '', v = t.value;
        var code = v.indexOf(before) === 0 ? v.slice(before.length) : v;
        t.value = before; t._burst = 0;
        t.dispatchEvent(new Event('input', { bubbles: true }));
        var picker = form.querySelector('[data-picker]');
        if (picker && picker.pickCode && picker.pickCode(code)) return;
        var lab = t.closest('label'), name = lab ? lab.childNodes[0].textContent.trim() : '';
        if (picker && picker.say) picker.say(T('تمت قراءة باركود داخل خانة «{name}» وتم تجاهله. لتغيير الصنف اضغط «تغيير».', { name: name }));
        return;
      }
      var fs = fields(), i = fs.indexOf(t);
      if (i >= 0 && i + 1 < fs.length) fs[i + 1].focus();
    }, true);
  });

  /* ---- qty steppers ---- */
  document.querySelectorAll('[data-step]').forEach(function (b) {
    b.addEventListener('click', function () {
      var i = b.parentNode.querySelector('input'), min = b.dataset.min === undefined ? 1 : parseInt(b.dataset.min, 10);
      i.value = Math.max(min, num(i.value) + parseInt(b.dataset.step, 10));
    });
  });

  /* ---- governorate: remember last choice per device+branch ---- */
  document.querySelectorAll('select[data-remember]').forEach(function (s) {
    var key = 'pharm-' + s.dataset.remember, saved = null;
    try { saved = localStorage.getItem(key); } catch (e) {}
    if (saved) Array.prototype.forEach.call(s.options, function (o) { if (o.value === saved) s.value = saved; });
    s.addEventListener('change', function () { try { localStorage.setItem(key, s.value); } catch (e) {} });
  });

  /* ---- customer lookup by phone or national ID ----
     Server returns identity fields only (any branch), exact match on a complete value.
     A field the seller typed is never overwritten unless they tap «استخدام». */
  var sale = document.querySelector('form[data-sale]');
  if (sale) {
    var box = sale.querySelector('.suggest'), res = { phone: null, nid: null };
    var f = function (n) { return sale.querySelector('[name=' + n + ']'); };
    var KEYS = ['customer_name', 'customer_phone', 'national_id', 'governorate', 'address'];
    ['customer_name', 'governorate', 'address'].forEach(function (n) {
      var i = f(n); if (i) ['input', 'change'].forEach(function (ev) { i.addEventListener(ev, function () { i.dataset.touched = '1'; }); });
    });
    var fill = function (j, force) {
      KEYS.forEach(function (k) {
        var i = f(k); if (!i || !j[k]) return;
        var free = !i.value || (i.tagName === 'SELECT' && !i.dataset.touched);
        if (force || free) i.value = j[k];
      });
    };
    var dg = function (n) { return ascii(f(n).value).replace(/\D/g, ''); };
    var govLabel = function (v) {  /* stored Arabic name -> the select's (translated) label */
      var o = Array.prototype.filter.call(f('governorate').options, function (x) { return x.value === v; })[0];
      return o ? o.textContent : v;
    };
    var line = function (j) { return [j.customer_name, j.customer_phone, j.national_id, j.governorate && govLabel(j.governorate)].filter(Boolean).join(' · '); };
    var useBtn = function (j, label) {
      var b = el('button', 'btn small', label || T('استخدام')); b.type = 'button';
      b.addEventListener('click', function () { fill(j, true); box.hidden = true; });
      return b;
    };
    var render = function () {
      var p = res.phone, n = res.nid;
      box.innerHTML = ''; box.classList.remove('warn');
      if (p && n && p.national_id !== n.national_id) {
        box.classList.add('warn');
        box.appendChild(el('b', 'sg-title', T('هذا الرقم القومي مسجل باسم آخر')));
        [[p, T('المسجل بهذا الموبايل: ')], [n, T('المسجل بهذا الرقم القومي: ')]].forEach(function (x) {
          var row = el('div', 'sg-row'); row.appendChild(el('span', '', x[1] + line(x[0]))); row.appendChild(useBtn(x[0])); box.appendChild(row);
        });
        box.hidden = false; return;
      }
      var j = p || n;
      if (!j) { box.hidden = true; return; }
      var typedPhone = dg('customer_phone'), typedNid = dg('national_id'), name = f('customer_name').value.trim();
      var clash = (typedNid && j.national_id && typedNid !== j.national_id) ||
                  (typedPhone && j.customer_phone && typedPhone !== j.customer_phone);
      if (clash) {
        box.classList.add('warn');
        box.appendChild(el('span', '', T('بيانات عميل سابق تختلف عما كتبته: ') + line(j)));
        box.appendChild(useBtn(j));
      } else {
        var nameEmpty = !name;
        fill(j, false);
        box.appendChild(el('span', '', (nameEmpty ? T('تم ملء بيانات عميل سابق: ') : T('عميل سابق بهذا الرقم: ')) + line(j)));
        if (!nameEmpty && name !== j.customer_name) box.appendChild(useBtn(j));
      }
      box.hidden = false;
    };
    sale.querySelectorAll('[data-lookup]').forEach(function (inp) {
      var kind = inp.dataset.lookup, last = '';
      inp.addEventListener('input', function () {
        var v = ascii(inp.value).replace(/\D/g, '');
        var complete = kind === 'phone' ? (/^01/.test(v) ? v.length === 11 : v.length === 10) : v.length === 14;
        if (!complete) { if (res[kind]) { res[kind] = null; render(); } last = ''; return; }
        if (v === last) return;
        last = v;
        getJSON('/api/customer?' + kind + '=' + v + '&branch=' + sale.dataset.branch, function (j) {
          if (ascii(inp.value).replace(/\D/g, '') !== v) return;  // typed on meanwhile
          res[kind] = j.found ? j : null; render();
        });
      });
    });
  }

  /* ---- prescription photo: compress client-side (max 1400px, JPEG) ---- */
  document.querySelectorAll('input[data-compress]').forEach(function (inp) {
    var form = inp.form, hiddenData = form.querySelector('input[name=rx_data]');
    var prev = form.querySelector('.rx-preview');
    inp.addEventListener('change', function () {
      hiddenData.value = ''; inp.name = 'rx_image'; prev.hidden = true;
      var file = inp.files && inp.files[0];
      if (!file) return;
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(url);
        var attempt = function (maxSide, q) {
          var k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);
          return c.toDataURL('image/jpeg', q);
        };
        var steps = [[1400, 0.6], [1400, 0.45], [1100, 0.45], [900, 0.4], [700, 0.35]], data = '';
        for (var i = 0; i < steps.length; i++) {
          data = attempt(steps[i][0], steps[i][1]);
          if (data.length * 0.75 < 150 * 1024) break;
        }
        hiddenData.value = data;
        inp.removeAttribute('name');  // send only the compressed copy
        prev.querySelector('img').src = data;
        prev.querySelector('span').textContent = T('حجم الصورة بعد الضغط: {kb} KB', { kb: Math.round(data.length * 0.75 / 1024) });
        prev.hidden = false;
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        alert(T('تعذر قراءة الصورة. صوّر الروشتة مرة أخرى.'));
        inp.value = '';
      };
      img.src = url;
    });
  });

  /* ---- stocktake live difference ---- */
  document.querySelectorAll('form[data-stocktake] tr[data-sys]').forEach(function (tr) {
    var cm = tr.querySelector('input[name^=count_main_]'), cs = tr.querySelector('input[name^=count_sub_]');
    var r = tr.querySelector('.reason'), d = tr.querySelector('.diff'), ds = tr.dataset;
    var upd = function () {
      if (ascii(cm.value).trim() === '' && (!cs || ascii(cs.value).trim() === '')) {
        d.textContent = ''; r.required = false; tr.classList.remove('has-diff', 'low'); return;
      }
      var diff = num(cm.value) * parseInt(ds.spm, 10) + (cs ? num(cs.value) : 0) - parseInt(ds.sys, 10);
      d.textContent = '';
      d.appendChild(el('span', 'dq ' + diffKind(diff), fmtDiff(diff, ds.spm, ds.main, ds.sub)));
      r.required = diff !== 0;
      tr.classList.toggle('low', diff < 0);
      tr.classList.toggle('has-diff', diff > 0);
    };
    cm.addEventListener('input', upd); if (cs) cs.addEventListener('input', upd); upd();
  });

  /* ---- table filter (text or barcode); Enter never submits ---- */
  document.querySelectorAll('input[data-filter]').forEach(function (inp) {
    var rows = Array.prototype.slice.call(document.querySelectorAll(inp.dataset.filter + ' tbody tr'));
    var msg = msgBox(inp);
    function codesOf(tr) { return { i: (tr.dataset.bi || '').split(' '), b: (tr.dataset.bb || '').split(' ') }; }
    function apply() {
      msg.clear();
      var sc = parseScan(inp.value), hits = sc.text ? rows.filter(function (tr) {
        var c = codesOf(tr); return scanHits(sc, c.i, c.b);
      }) : [];
      if (hits.length) { rows.forEach(function (tr) { tr.hidden = hits.indexOf(tr) < 0; }); return hits; }
      var q = norm(inp.value).trim();
      rows.forEach(function (tr) { tr.hidden = q && norm(tr.textContent).indexOf(q) < 0; });
      return rows.filter(function (tr) { return !tr.hidden; });
    }
    inp.addEventListener('input', apply);
    inp.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var vis = apply(), v = inp.value;
      if (!v.trim()) return;
      var st = stoppedHit(parseScan(v));
      if (!vis.length && st) { msg.say(stoppedMsg(st)); inp.select(); return; }
      if (!vis.length) {
        msg.say(!looksLikeCode(v) ? MSG_NONAME : inp.hasAttribute('data-intl-only')
          ? T('الباركود غير مسجل كباركود دولي. للبحث بكود بي كونيكت اختر فرعًا أولاً.') : MSG_UNKNOWN);
        inp.select(); return;
      }
      if (vis.length === 1) {
        var f = vis[0].querySelector('input:not([type=hidden])');
        if (f) { f.focus(); f.select(); }
        else { var a = vis[0].querySelector('a'); if (a) a.focus(); }
      }
    });
  });

  document.querySelectorAll('select[data-autosubmit]').forEach(function (s) {
    s.addEventListener('change', function () { s.form.submit(); });
  });

  /* ---- submit guards: confirm, drug chosen, stock, no double submit ---- */
  document.querySelectorAll('form').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      var picker = form.querySelector('[data-picker]');
      if (picker && !picker.querySelector('input[name=drug_id]').value) {
        e.preventDefault(); alert(T('اختر الصنف أولاً')); picker.querySelector('.search').focus(); return;
      }
      var op = form.querySelector('input[name=op]');
      var outgoing = form.hasAttribute('data-sale') || (op && op.value !== 'receipt' && op.value !== 'return');
      var q = form.querySelector('input[name=qty]'), qs = form.querySelector('input[name=qty_sub]');
      if (picker && q) {
        var spm = parseInt(picker.dataset.spm, 10) || 1, unit = form.querySelector('input[name=unit]:checked');
        var want = unit ? num(q.value) * (unit.value === 'main' ? spm : 1) : num(q.value) * spm + (qs ? num(qs.value) : 0);
        if (want <= 0) { e.preventDefault(); alert(T('اكتب الكمية')); q.focus(); return; }
        if (outgoing && want > parseInt(picker.dataset.balance, 10)) {
          e.preventDefault();
          alert(T('الكمية أكبر من الرصيد المتاح ({balance})', { balance: picker.querySelector('[data-balance]').textContent })); return;
        }
      }
      if (form.dataset.confirm && !confirm(form.dataset.confirm)) { e.preventDefault(); return; }
      if (form.hasAttribute('data-once')) {
        form.querySelectorAll('button:not([type=button])').forEach(function (b) {
          b.disabled = true; b.dataset.label = b.textContent; b.textContent = T('جارٍ الحفظ…');
        });
      }
    });
  });
  /* «الخزينة»: live total + difference. Display only: the server recomputes everything. */
  function piastres(v) {  /* '1,250٫5' -> 125050; '' -> 0; invalid -> NaN. Strings, not floats. */
    var s = ascii(v).replace(/٫/g, '.').replace(/[,٬،\s]/g, '');
    if (!s) return 0;
    var m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
    if (!m) return NaN;
    return parseInt(m[1], 10) * 100 + parseInt((m[2] || '0') + '00'.slice((m[2] || '0').length), 10);
  }
  function egp(p) {
    var a = Math.abs(p), r = a % 100;
    return (p < 0 ? '-' : '') + Math.floor(a / 100) + (r ? '.' + (r < 10 ? '0' : '') + r : '');
  }
  document.querySelectorAll('form[data-cash]').forEach(function (form) {
    var tol = parseInt(form.dataset.tolerance, 10) || 0;
    var direct = form.querySelector('[data-cash-direct]'), denoms = form.querySelector('[data-cash-denoms]');
    var dbox = form.querySelector('[data-cash-direct-box]'), dtotal = form.querySelector('[data-direct-total]');
    var totalEl = form.querySelector('[data-cash-total]'), diffEl = form.querySelector('[data-cash-diff]');
    var bcon = form.querySelector('[data-bconnect]'), reason = form.querySelector('[data-cash-reason]');
    var radios = reason.querySelectorAll('input[name=reason_choice]');
    function counted() {
      if (direct.checked) return dtotal.value.trim() ? piastres(dtotal.value) : null;
      var sum = 0, any = false;
      denoms.querySelectorAll('[data-note]').forEach(function (i) {
        var raw = ascii(i.value).trim(), n = /^\d{0,6}$/.test(raw) ? (parseInt(raw, 10) || 0) : NaN;
        var sub = n * parseInt(i.dataset.note, 10) * 100;
        i.parentNode.querySelector('[data-sub]').textContent = n ? egp(sub) : '';
        if (raw) any = true;
        sum += sub;
      });
      var c = form.querySelector('[data-coins]');
      if (c.value.trim()) any = true;
      sum += piastres(c.value);
      return any ? sum : null;
    }
    function update() {
      denoms.hidden = direct.checked; dbox.hidden = !direct.checked;
      dtotal.required = direct.checked;
      var c = counted(), b = bcon.value.trim() ? piastres(bcon.value) : null;
      totalEl.textContent = c === null ? '—' : (isNaN(c) ? T('رقم غير صحيح') : T('{amount} جنيه', { amount: egp(c) }));
      var kind = '', text = '—';
      if (c !== null && b !== null && !isNaN(c) && !isNaN(b)) {
        var d = c - b;
        kind = Math.abs(d) <= tol ? 'match' : (d < 0 ? 'short' : 'surplus');
        var amt = T('{amount} جنيه', { amount: egp(Math.abs(d)) });
        text = kind === 'match' ? T('مطابق') : (kind === 'short' ? T('عجز {qty}', { qty: amt }) : T('زيادة {qty}', { qty: amt }));
        if (kind === 'match' && d) text += ' ' + T('(فرق {amount} داخل الهامش)', { amount: egp(Math.abs(d)) });
      }
      diffEl.textContent = text;
      diffEl.className = 'dq' + (kind ? ' ' + kind : '');
      var need = kind === 'short' || kind === 'surplus';
      reason.hidden = !need;
      radios[0].required = need;
    }
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    update();
  });
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('button[data-label]').forEach(function (b) { b.disabled = false; b.textContent = b.dataset.label; });
  });
})();
