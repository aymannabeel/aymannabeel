/* Vanilla JS, no dependencies. Progressive enhancement only: the server validates everything. */
(function () {
  'use strict';
  var ROOT = document.body.dataset.root || '';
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
    if (spm === 1) return (neg ? '-' : '') + q + ' ' + main;
    var b = Math.floor(q / spm), r = q % spm, parts = [];
    if (b) parts.push(b + ' ' + main);
    if (r) parts.push(r + ' ' + sub);
    var t = parts.join(' + ') || ('0 ' + main);
    return neg ? '-' + (parts.length > 1 ? '(' + t + ')' : t) : t;
  }
  window.fmtQty = fmtQty;
  function num(v) { return parseInt(ascii(v), 10) || 0; }
  function getJSON(url, cb) {
    fetch(ROOT + url, { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j) cb(j); }).catch(function () {});
  }

  /* ---- drug picker ---- */
  document.querySelectorAll('[data-picker]').forEach(function (p) {
    var drugs = JSON.parse(p.querySelector('.drugs-data').textContent);
    var search = p.querySelector('.search'), hidden = p.querySelector('input[name=drug_id]');
    var list = p.querySelector('.options'), picked = p.querySelector('.picked'), bal = p.querySelector('[data-balance]');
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
      hidden.value = d.id; p.dataset.balance = d.balance;
      p.querySelector('.pname').textContent = d.name + ' ' + d.strength;
      p.querySelector('.ppack').textContent = d.spm > 1 ? '(' + d.main + ' = ' + d.spm + ' ' + d.sub + ')' : '';
      applyUnits(d);
      show(d); picked.hidden = false; search.hidden = true; list.hidden = true;
      getJSON('/api/balance?drug_id=' + d.id + '&branch=' + p.dataset.branch, function (j) {
        d.balance = j.balance; p.dataset.balance = j.balance; show(d);
      });
      var q = p.form && p.form.querySelector('input[name=qty]');
      if (q) { q.focus(); q.select(); }
    }
    function render() {
      var q = norm(search.value).trim();
      list.innerHTML = '';
      drugs.filter(function (d) {
        return !q || norm(d.name + ' ' + d.code + ' ' + d.ingredient + ' ' + d.strength).indexOf(q) >= 0;
      }).slice(0, 40).forEach(function (d) {
        var b = el('button', 'opt' + (d.balance <= 0 ? ' zero' : ''));
        b.type = 'button';
        var t = el('span', 'n', d.name + ' ' + d.strength);
        t.appendChild(el('small', '', '  ' + d.code + (d.ingredient ? ' · ' + d.ingredient : '')));
        b.appendChild(t);
        b.appendChild(el('span', 'b', fmtQty(d.balance, d.spm, d.main, d.sub)));
        b.addEventListener('click', function () { choose(d); });
        list.appendChild(b);
      });
      if (!list.children.length) list.appendChild(el('div', 'empty', 'لا يوجد صنف بهذا الاسم'));
    }
    p.form = search.form;
    search.addEventListener('input', render);
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); var f = list.querySelector('.opt'); if (f) f.click(); }
    });
    p.querySelector('.change').addEventListener('click', function () {
      hidden.value = ''; picked.hidden = true; search.hidden = false; list.hidden = false;
      search.value = ''; render(); search.focus();
    });
    render();
    var pre = drugs.filter(function (d) { return String(d.id) === hidden.value; })[0];
    if (pre) choose(pre);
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

  /* ---- customer lookup by phone or national ID ---- */
  var sale = document.querySelector('form[data-sale]');
  if (sale) {
    var box = sale.querySelector('.suggest');
    var f = function (n) { return sale.querySelector('[name=' + n + ']'); };
    var fill = function (j, force) {
      [['customer_name', j.customer_name], ['customer_phone', j.customer_phone],
       ['national_id', j.national_id], ['governorate', j.governorate]].forEach(function (kv) {
        var i = f(kv[0]);
        if (kv[1] && (force || !i.value)) i.value = kv[1];
      });
    };
    sale.querySelectorAll('[data-lookup]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var v = ascii(inp.value).replace(/\D/g, ''), kind = inp.dataset.lookup;
        if ((kind === 'phone' && v.length !== 11) || (kind === 'nid' && v.length !== 14)) return;
        getJSON('/api/customer?' + kind + '=' + v + '&branch=' + sale.dataset.branch, function (j) {
          if (!j.found) { box.hidden = true; return; }
          var nameEmpty = !f('customer_name').value;
          fill(j, false);
          box.innerHTML = '';
          box.appendChild(el('span', '', (nameEmpty ? 'تم ملء بيانات عميل سابق: ' : 'عميل سابق بهذا الرقم: ') +
            j.customer_name + ' · ' + (j.customer_phone || '') + ' · ' + (j.governorate || '')));
          if (!nameEmpty && f('customer_name').value !== j.customer_name) {
            var b = el('button', 'btn small', 'استخدام');
            b.type = 'button';
            b.addEventListener('click', function () { fill(j, true); box.hidden = true; });
            box.appendChild(b);
          }
          box.hidden = false;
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
        prev.querySelector('span').textContent = 'حجم الصورة بعد الضغط: ' + Math.round(data.length * 0.75 / 1024) + ' KB';
        prev.hidden = false;
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        alert('تعذر قراءة الصورة. صوّر الروشتة مرة أخرى.');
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
        d.textContent = ''; r.required = false; tr.classList.remove('has-diff'); return;
      }
      var diff = num(cm.value) * parseInt(ds.spm, 10) + (cs ? num(cs.value) : 0) - parseInt(ds.sys, 10);
      d.textContent = diff === 0 ? '0' : (diff > 0 ? '+' : '') + fmtQty(diff, ds.spm, ds.main, ds.sub);
      r.required = diff !== 0;
      tr.classList.toggle('has-diff', diff !== 0);
    };
    cm.addEventListener('input', upd); if (cs) cs.addEventListener('input', upd); upd();
  });

  /* ---- table filter ---- */
  document.querySelectorAll('input[data-filter]').forEach(function (inp) {
    var rows = document.querySelectorAll(inp.dataset.filter + ' tbody tr');
    inp.addEventListener('input', function () {
      var q = norm(inp.value).trim();
      rows.forEach(function (tr) { tr.hidden = q && norm(tr.textContent).indexOf(q) < 0; });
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
        e.preventDefault(); alert('اختر الصنف أولاً'); picker.querySelector('.search').focus(); return;
      }
      var op = form.querySelector('input[name=op]');
      var outgoing = form.hasAttribute('data-sale') || (op && op.value !== 'receipt' && op.value !== 'return');
      var q = form.querySelector('input[name=qty]'), qs = form.querySelector('input[name=qty_sub]');
      if (picker && q) {
        var spm = parseInt(picker.dataset.spm, 10) || 1, unit = form.querySelector('input[name=unit]:checked');
        var want = unit ? num(q.value) * (unit.value === 'main' ? spm : 1) : num(q.value) * spm + (qs ? num(qs.value) : 0);
        if (want <= 0) { e.preventDefault(); alert('اكتب الكمية'); q.focus(); return; }
        if (outgoing && want > parseInt(picker.dataset.balance, 10)) {
          e.preventDefault();
          alert('الكمية أكبر من الرصيد المتاح (' + picker.querySelector('[data-balance]').textContent + ')'); return;
        }
      }
      if (form.dataset.confirm && !confirm(form.dataset.confirm)) { e.preventDefault(); return; }
      if (form.hasAttribute('data-once')) {
        form.querySelectorAll('button:not([type=button])').forEach(function (b) {
          b.disabled = true; b.dataset.label = b.textContent; b.textContent = 'جارٍ الحفظ…';
        });
      }
    });
  });
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('button[data-label]').forEach(function (b) { b.disabled = false; b.textContent = b.dataset.label; });
  });
})();
