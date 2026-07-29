/* ──────────────────────────────────────────────────────────
   Factory Forge — HUD, shop and feedback
   ────────────────────────────────────────────────────────── */

const el = id => document.getElementById(id);
const UI = { sound: true, sheet: false, tab: 'upgrades' };

/* ── audio ─────────────────────────────────────────────────── */
let actx = null;
function beep(freq, dur = 0.07, type = 'square', gain = 0.05) {
  if (!UI.sound || !freq) return;
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(gain, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
    o.connect(g).connect(actx.destination);
    o.start();
    o.stop(actx.currentTime + dur);
  } catch (e) { /* audio is a nicety, never a blocker */ }
}
function unlockAudio() {
  if (actx) return;
  try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
}
const chime = (notes, step = 65) =>
  notes.forEach((f, i) => setTimeout(() => beep(f, 0.12, 'sine', 0.07), i * step));
const buzz = ms => { if (navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} };

/* ── toast + banner ────────────────────────────────────────── */
let toastTimer = 0;
function toast(msg, kind = '') {
  const t = el('toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 1700);
}

let bannerTimer = 0;
function banner(title, sub) {
  const b = el('banner');
  el('banner-title').textContent = title;
  el('banner-sub').textContent = sub || '';
  b.classList.remove('hidden', 'pop');
  void b.offsetWidth;
  b.classList.add('pop');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => b.classList.add('hidden'), 2600);
}

/* ── HUD ───────────────────────────────────────────────────── */
let lastMoney = -1, lastLevel = -1;

function updateHUD() {
  const m = Math.floor(World.money);
  if (m !== lastMoney) {
    el('money').textContent = money(m);
    if (lastMoney >= 0 && m > lastMoney) {
      const s = el('stat-money');
      s.classList.remove('bump'); void s.offsetWidth; s.classList.add('bump');
    }
    lastMoney = m;
  }

  el('rate').textContent = money(World.rate) + '/s';
  el('shipped').textContent = '📦 ' + fmt(World.shipped);

  if (World.level !== lastLevel) {
    el('level').textContent = World.level;
    lastLevel = World.level;
  }
  const need = xpForLevel(World.level);
  el('xpfill').style.width = Math.min(100, (World.xp / need) * 100) + '%';
  el('xptext').textContent =
    `${venue().name} ${(World.venue | 0) + 1}/${VENUES.length} · ${fmt(World.xp)} / ${fmt(need)} XP`;

  el('badge-shop').classList.toggle('alert', shopHasSomething());
  el('btn-collect').classList.toggle('hidden', World.cash.length < 2 || World.autocollect);

  const boost = el('btn-boost');
  if (World.boost > 0) {
    boost.textContent = `⚡ 2× · ${Math.ceil(World.boost)}s`;
    boost.className = 'boost active';
  } else if (World.boostCd > 0) {
    boost.textContent = `⚡ ${Math.ceil(World.boostCd)}s`;
    boost.className = 'boost cooling';
  } else {
    boost.textContent = '⚡ 2× SPEED';
    boost.className = 'boost';
  }
}

function refreshBuyMode() {
  const b = el('btn-buymode');
  const m = buyMode();
  b.textContent = m === 'max' ? 'MAX' : '×' + m;
  b.classList.toggle('max', m === 'max');
}

function shopHasSomething() {
  for (const g of GLOBALS) {
    const n = gLevel(g.id);
    if (g.max !== undefined && n >= g.max) continue;
    if (World.money >= globalCost(g, n)) return true;
  }
  if (!World.autocollect && World.level >= AUTOCOLLECT_LEVEL && World.money >= autocollectCost()) return true;
  return pendingBlueprints() > 0;
}

/* ── shop ──────────────────────────────────────────────────── */
function openSheet() { UI.sheet = true; el('sheet').classList.remove('hidden'); renderSheet(); }
function closeSheet() { UI.sheet = false; el('sheet').classList.add('hidden'); }

function renderSheet() {
  if (!UI.sheet) return;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.tab === UI.tab);
  const body = el('sheet-body');
  body.innerHTML = UI.tab === 'upgrades' ? upgradesHTML()
                 : UI.tab === 'ladder'   ? ladderHTML()
                 : prestigeHTML();
  for (const btn of body.querySelectorAll('[data-buy]')) {
    btn.addEventListener('click', () => onBuy(btn.dataset.buy, btn.dataset.id));
  }
}

function row(o) {
  const action = o.owned
    ? '<span class="owned-tag">OWNED</span>'
    : `<button class="buy" data-buy="${o.kind}" data-id="${o.id}" ${o.can ? '' : 'disabled'}>${o.price}</button>`;
  return `<div class="row ${o.owned ? 'owned' : o.can ? 'can' : 'cant'}">
      <div class="row-ico">${o.icon}</div>
      <div class="row-main">
        <div class="row-name">${o.name}${o.tag ? `<span class="lvl">${o.tag}</span>` : ''}</div>
        <div class="row-desc">${o.desc}</div>
      </div>${action}</div>`;
}

function upgradesHTML() {
  const affordable = World.stations.some(st => st && World.money >= stationCost(st.type, st.level));
  let h = `<button class="upgrade-all" data-buy="all" data-id="all" ${affordable ? '' : 'disabled'}>` +
          `⬆️ Upgrade every machine</button>`;
  h += '<p class="hint">Or tap a bubble on the floor — hold to keep buying, and use the ×1 / ×10 / MAX button to set how much each tap buys. Every ' +
       MILESTONE_EVERY + 'th level doubles a machine outright.</p>';
  for (const g of GLOBALS) {
    const n = gLevel(g.id);
    const maxed = g.max !== undefined && n >= g.max;
    const cost = globalCost(g, n);
    h += row({
      kind: 'global', id: g.id, owned: maxed,
      can: !maxed && World.money >= cost,
      icon: g.icon, name: g.name,
      tag: g.label ? g.label(n) : `Lv ${n}`,
      desc: g.desc,
      price: money(cost),
    });
  }
  const gated = World.level < AUTOCOLLECT_LEVEL;
  h += row({
    kind: 'auto', id: 'auto', owned: World.autocollect,
    can: !World.autocollect && !gated && World.money >= autocollectCost(),
    icon: '🧲', name: 'Cash Magnet',
    tag: gated && !World.autocollect ? `needs Lv ${AUTOCOLLECT_LEVEL}` : '',
    desc: 'Collects every payout for you, forever',
    price: gated ? `Lv ${AUTOCOLLECT_LEVEL}` : money(autocollectCost()),
  });
  return h;
}

/* The whole road ahead, so the run has a visible horizon. */
function ladderHTML() {
  const here = World.venue | 0;
  let h = `<p class="hint">Factory ${here + 1} of ${VENUES.length}. Each move retools everything and multiplies what your goods are worth.</p>`;
  VENUES.forEach((v, i) => {
    const state = i < here ? 'done' : i === here ? 'here' : 'ahead';
    const mark = i < here ? '✓' : i === here ? '▶' : '🔒';
    h += `<div class="lad ${state}">
        <div class="lad-mark">${mark}</div>
        <div class="lad-main">
          <div class="lad-name">${v.name}<span class="lad-mult">×${fmt(v.scale)}</span></div>
          <div class="lad-chain">${v.products.map(p => p.name).join(' → ')}</div>
          ${v.modName ? `<span class="lad-mod">${v.modName}</span>` : ''}
        </div>
      </div>`;
  });
  return h;
}

function prestigeHTML() {
  const gain = pendingBlueprints();
  const pct = Math.round((blueprintBonus(World.blueprints) - 1) * 100);
  const need = prestigeAt() * Math.pow(World.blueprints + 1, 2);
  const nxt = nextVenue();
  const last = atLastVenue();

  const preview = last
    ? `<p class="hint">You have reached the final factory, all ${VENUES.length} of them. Rebuilding <b>${venue().name}</b> still banks Blueprints.</p>`
    : `<div class="venue-next">
         <div class="venue-name">${nxt.name}</div>
         <div class="venue-tag">${nxt.tagline}</div>
         <div class="venue-chain">${nxt.products.map(p => p.name).join(' → ')}</div>
         <div class="venue-mult">Everything is worth <b>${fmt(nxt.scale / venue().scale)}×</b> more</div>
         ${nxt.modName ? `<span class="lad-mod">${nxt.modName}</span>` : ''}
       </div>`;

  return `<p class="hint">Move the whole operation to a new factory. You keep permanent Blueprints and your Cash Magnet; machines, upgrades and cash reset.</p>
    ${preview}
    <div class="prestige">
      <div class="bp-count">${World.blueprints}</div>
      <div class="bp-label">Blueprints · +${pct}% income</div>
      <div class="bp-stats">
        <div><span>${money(World.earned)}</span><small>earned here</small></div>
        <div><span>${fmt(World.shipped)}</span><small>items shipped</small></div>
        <div><span>${World.prestiges}</span><small>moves</small></div>
      </div>
      ${gain > 0
        ? `<button class="wide primary" data-buy="prestige" data-id="go">${last ? 'Rebuild' : 'Move to ' + nxt.name} · +${gain} Blueprint${gain > 1 ? 's' : ''}</button>`
        : `<button class="wide" disabled>Earn ${money(need)} here to move on</button>`}
    </div>`;
}

function onBuy(kind, id) {
  let ok = false;
  if (kind === 'global') {
    ok = buyGlobal(id);
    if (ok) toast(`${GLOBALS.find(g => g.id === id).name} improved`, 'good');
  } else if (kind === 'auto') {
    ok = buyAutocollect();
    if (ok) toast('Cash Magnet installed', 'good');
  } else if (kind === 'all') {
    const n = upgradeAll();
    ok = n > 0;
    if (ok) toast(`Bought ${n} upgrade${n > 1 ? 's' : ''}`, 'good');
  } else if (kind === 'prestige') {
    const gain = prestige();
    if (gain) {
      ok = true;
      const v = venue();
      banner(v.name.toUpperCase(), v.modName ? `${v.modName} · +${gain} Blueprint${gain > 1 ? 's' : ''}`
                                             : `${v.tagline} · +${gain} Blueprint${gain > 1 ? 's' : ''}`);
      Cam.shake = 22;
      confetti(FLOOR_W / 2, FLOOR_H / 2, 34);
    }
  }
  if (ok) {
    chime([660, 880]);
    buzz(16);
    lastMoney = -1;
    renderSheet();
    saveGame();
  } else {
    beep(150, 0.09, 'sawtooth', 0.05);
  }
}

/* ── wiring ────────────────────────────────────────────────── */
function initUI() {
  el('btn-buymode').addEventListener('click', () => {
    cycleBuyMode();
    refreshBuyMode();
    beep(520, 0.04, 'triangle', 0.04);
    saveGame();
  });
  refreshBuyMode();

  el('btn-shop').addEventListener('click', () => { UI.tab = 'upgrades'; openSheet(); });
  el('sheet-close').addEventListener('click', closeSheet);
  el('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
  for (const t of document.querySelectorAll('.tab')) {
    t.addEventListener('click', () => { UI.tab = t.dataset.tab; renderSheet(); beep(500, 0.03, 'triangle', 0.03); });
  }

  el('btn-sound').addEventListener('click', e => {
    UI.sound = !UI.sound;
    e.currentTarget.classList.toggle('off', !UI.sound);
    if (UI.sound) beep(660, 0.06);
  });

  el('btn-boost').addEventListener('click', () => {
    if (!startBoost()) { beep(150, 0.08, 'sawtooth', 0.05); return; }
    banner('2× SPEED', `${BOOST_TIME} seconds of overtime`);
    chime([620, 830, 1100]);
    buzz(20);
    confetti(FLOOR_W / 2, FLOOR_H * 0.5, 18);
  });

  el('btn-collect').addEventListener('click', () => {
    const c = dockCenter();
    const total = collectAllCash();
    if (!total) return;
    addPop('+' + money(total), c.x, c.y - 0.6, COL.mint, true);
  });

  el('btn-reset').addEventListener('click', () => {
    if (!confirm('Wipe everything, including Blueprints, and start over?')) return;
    World.blueprints = 0;
    World.prestiges = 0;
    newGame();
    tutorialStep = 0;
    closeSheet();
    saveGame();
    toast('Fresh factory');
  });

  /* Simulation events drive all the feedback. */
  Events.levelUp = lvl => {
    banner(`LEVEL ${lvl}`, levelReward(lvl));
    Cam.shake = 15;
    chime([660, 880, 1170]);
    buzz([12, 40, 18]);
    confetti(FLOOR_W / 2, FLOOR_H * 0.45, 30);
  };

  Events.paid = (cash, truck) => {
    beep(560, 0.06, 'sine', 0.05);
    coinBurst(truck.x, truck.y - 0.6, 5);
  };

  Events.lost = truck => {
    // A customer left empty-handed — worth noticing, not worth punishing.
    beep(210, 0.12, 'sawtooth', 0.04);
    addPop('😠', truck.x, truck.y - 0.7, COL.coral);
  };

  Events.crate = (crate, reward) => {
    confetti(crate.x, crate.y, 22);
    chime([700, 940, 1250]);
    buzz([10, 30, 14]);
    if (reward.cash) {
      coinBurst(crate.x, crate.y, 10);
      addPop('+' + money(reward.cash), crate.x, crate.y - 0.3, COL.mintDark, true);
    } else {
      addPop('2× SPEED!', crate.x, crate.y - 0.3, COL.sky, true);
    }
  };

  Events.collected = c => {
    chime([740, 990], 55);
    buzz(12);
    coinBurst(c.x, c.y, 6);
    addPop('+' + money(c.amount), c.x, c.y - 0.3, COL.mintDark);
  };

  Events.built = st => {
    banner('BUILT', STATIONS[st.type].name);
    Cam.shake = 12;
    chime([520, 700, 940]);
    const p = PADS[st.pad];
    confetti(p.x + ST_SIZE / 2, p.y + ST_SIZE / 2, 18);
  };

  Events.milestone = (st, n) => {
    // A doubling deserves more than the usual blip.
    const p = PADS[st.pad];
    banner('2× ' + STATIONS[st.type].name.toUpperCase(), `Level ${st.level} milestone`);
    Cam.shake = 14;
    chime([700, 940, 1250]);
    buzz([12, 40, 18]);
    confetti(p.x + ST_SIZE / 2, p.y + ST_SIZE / 2, 20);
    addPop(n > 1 ? `★ ×${n} LEVELS` : '★ 2× SPEED', p.x + ST_SIZE / 2, p.y, COL.gold, true);
  };

  Events.upgraded = (st, n) => {
    beep(720, 0.06, 'square', 0.045);
    buzz(8);
    const p = PADS[st.pad];
    burst(p.x + ST_SIZE / 2, p.y + ST_SIZE / 2, STATIONS[st.type].skin[0], 6, 1.6);
    addPop(n > 1 ? `+${n} → Lv ${st.level}` : 'Lv ' + st.level, p.x + ST_SIZE / 2, p.y, COL.mintDark);
  };
}

function levelReward(lvl) {
  const pad = PADS.findIndex(p => p.level === lvl);
  if (pad >= 0) return `${STATIONS[PADS[pad].type].name} pad unlocked`;
  if (lvl === AUTOCOLLECT_LEVEL) return 'Cash Magnet available in the shop';
  return 'Keep shipping';
}

/* ── welcome-back report ───────────────────────────────────── */
function showOffline(report) {
  const box = el('offline');
  const mins = Math.floor(report.away / 60);
  const h = Math.floor(mins / 60), m = mins % 60;
  el('offline-time').textContent = h ? `Away for ${h}h ${m}m` : `Away for ${m}m`;
  el('offline-cash').textContent = money(report.cash);
  el('offline-sub').textContent = report.capped
    ? `Earnings cap out after ${OFFLINE_CAP_HOURS} hours`
    : `Your crew kept shipping at ${money(World.rate)}/s`;
  box.classList.remove('hidden');

  el('offline-claim').onclick = () => {
    const got = claimOffline(report);
    box.classList.add('hidden');
    if (got) {
      chime([620, 830, 1100]);
      buzz(20);
      coinBurst(FLOOR_W / 2, FLOOR_H * 0.5, 16);
      addPop('+' + money(got), FLOOR_W / 2, FLOOR_H * 0.42, COL.gold, true);
      saveGame();
    }
  };
}

/* ── tutorial ──────────────────────────────────────────────── */
const TUTORIAL = [
  { text: 'Your <b>Drill</b> is running. Wait for a truck to load up.',
    done: () => World.earned > 0 || World.cash.length > 0 },
  { text: 'Tap the <b>cash</b> on the dock to collect it.',
    done: () => World.earned > 0 },
  { text: 'Tap the green <b>bubble</b> over the Drill to upgrade it.',
    done: () => World.stations.some(s => s && s.level > 1) },
  { text: 'Build a <b>Furnace</b> — it turns ore into far pricier ingots.',
    done: () => World.stations.some(s => s && s.type === 1) },
  { text: 'Open the <b>Shop</b> 🛒 and hire a second worker.',
    done: () => gLevel('hire') > 0 },
  { text: 'Hold an upgrade bubble to buy it over and over.',
    done: () => World.stations.some(s => s && s.level >= 5) },
];
let tutorialStep = 0;

function updateTutorial() {
  const box = el('objective');
  if (tutorialStep >= TUTORIAL.length) { box.classList.add('hidden'); return; }
  while (tutorialStep < TUTORIAL.length && TUTORIAL[tutorialStep].done()) {
    tutorialStep++;
    if (tutorialStep < TUTORIAL.length) beep(880, 0.09, 'sine', 0.06);
  }
  if (tutorialStep >= TUTORIAL.length) {
    box.classList.add('hidden');
    toast('The factory is yours. Make it huge.', 'good');
    return;
  }
  box.classList.remove('hidden');
  el('obj-step').textContent = `${tutorialStep + 1}/${TUTORIAL.length}`;
  el('obj-text').innerHTML = TUTORIAL[tutorialStep].text;
}
