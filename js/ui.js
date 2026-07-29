/* ──────────────────────────────────────────────────────────
   Factory Forge — HUD and shop panels
   ────────────────────────────────────────────────────────── */

const el = id => document.getElementById(id);

const UI = {
  tool: 'hand',
  dir: 0,
  sound: true,
  ghost: null,
  sheet: null,          // open panel id, or null
  tab: 'machines',
};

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
function chime(notes, step = 70) {
  notes.forEach((f, i) => setTimeout(() => beep(f, 0.12, 'sine', 0.07), i * step));
}
const buzz = ms => { if (navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} };

/* ── toast ─────────────────────────────────────────────────── */
let toastTimer = 0;
function toast(msg, kind = '') {
  const t = el('toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 1700);
}

/* ── banner (level-ups and unlocks) ────────────────────────── */
let bannerTimer = 0;
function banner(title, sub) {
  const b = el('banner');
  el('banner-title').textContent = title;
  el('banner-sub').textContent = sub || '';
  b.classList.remove('hidden');
  b.classList.remove('pop');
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
    refreshAffordability();
  }

  const stored = storedTotal();
  const raw = storedValue();
  el('stored').textContent = fmt(stored);
  el('sell-value').textContent = money(raw * sellMult());
  el('sell').disabled = stored === 0;

  if (World.level !== lastLevel) {
    el('level').textContent = World.level;
    lastLevel = World.level;
  }
  const need = xpForLevel(World.level);
  el('xpfill').style.width = Math.min(100, (World.xp / need) * 100) + '%';
  el('xptext').textContent = `${fmt(World.xp)} / ${fmt(need)} XP`;

  el('rate').textContent = fmt(World.rate) + '/m';
  el('badge-shop').classList.toggle('alert', hasAffordableUpgrade());
}

/* Grey out build tools the player cannot currently afford or has not unlocked. */
function refreshAffordability() {
  for (const btn of document.querySelectorAll('.tool')) {
    const t = btn.dataset.tool;
    if (!TYPES[t]) continue;
    const locked = !isUnlocked(t);
    btn.classList.toggle('locked', locked);
    btn.classList.toggle('broke', !locked && World.money < TYPES[t].cost);
    const pr = btn.querySelector('.pr');
    if (pr) pr.textContent = locked ? 'locked' : money(TYPES[t].cost);
  }
}

function hasAffordableUpgrade() {
  for (const u of UPGRADES) if (World.money >= upgradeCost(u, upLevel(u.id))) return true;
  for (const u of UNLOCKS) {
    if (!World.unlocked[u.id] && World.level >= u.level && World.money >= u.cost) return true;
  }
  const z = ZONES[World.zone + 1];
  if (z && World.level >= z.level && World.money >= z.cost) return true;
  return pendingBlueprints() > 0;
}

/* ── build bar ─────────────────────────────────────────────── */
function buildToolbar() {
  const bar = el('buildbar');
  const tools = [
    { tool: 'hand', icon: '✋', name: 'Move', price: 'pan' },
    { tool: 'miner', icon: TYPES.miner.icon, name: 'Miner' },
    { tool: 'belt', icon: TYPES.belt.icon, name: 'Belt' },
    { tool: 'box', icon: TYPES.box.icon, name: 'Box' },
    { tool: 'smelter', icon: TYPES.smelter.icon, name: 'Smelter' },
    { tool: 'fastbelt', icon: TYPES.fastbelt.icon, name: 'Fast' },
    { tool: 'press', icon: TYPES.press.icon, name: 'Press' },
    { tool: 'assembler', icon: TYPES.assembler.icon, name: 'Assem' },
    { tool: 'erase', icon: '🗑️', name: 'Remove', price: '+50%' },
  ];

  bar.innerHTML = '';
  for (const t of tools) {
    // Hide machines the player has not unlocked yet — the shop reveals them.
    if (TYPES[t.tool] && !isUnlocked(t.tool) && t.tool !== 'miner') continue;
    const b = document.createElement('button');
    b.className = 'tool' + (t.tool === UI.tool ? ' selected' : '');
    b.dataset.tool = t.tool;
    b.innerHTML = `<span class="ico">${t.icon}</span><span class="nm">${t.name}</span>` +
                  `<span class="pr">${t.price || ''}</span>`;
    b.addEventListener('click', () => selectTool(t.tool));
    bar.appendChild(b);
  }
  refreshAffordability();
}

function selectTool(tool) {
  UI.tool = tool;
  for (const btn of document.querySelectorAll('.tool')) {
    btn.classList.toggle('selected', btn.dataset.tool === tool);
  }
  UI.ghost = null;
  beep(520, 0.04, 'triangle', 0.04);
}

/* ── shop ──────────────────────────────────────────────────── */
function openSheet(id) {
  UI.sheet = id;
  el('sheet').classList.remove('hidden');
  renderSheet();
}
function closeSheet() {
  UI.sheet = null;
  el('sheet').classList.add('hidden');
}

function renderSheet() {
  if (!UI.sheet) return;
  const body = el('sheet-body');
  for (const t of document.querySelectorAll('.tab')) {
    t.classList.toggle('on', t.dataset.tab === UI.tab);
  }
  body.innerHTML =
    UI.tab === 'machines' ? machinesHTML()
  : UI.tab === 'upgrades' ? upgradesHTML()
  : UI.tab === 'zones'    ? zonesHTML()
  : prestigeHTML();

  for (const btn of body.querySelectorAll('[data-buy]')) {
    btn.addEventListener('click', () => onBuy(btn.dataset.buy, btn.dataset.id));
  }
}

function row(opts) {
  const state = opts.owned ? 'owned' : opts.can ? 'can' : 'cant';
  const action = opts.owned
    ? '<span class="owned-tag">OWNED</span>'
    : `<button class="buy" data-buy="${opts.kind}" data-id="${opts.id}" ${opts.can ? '' : 'disabled'}>${opts.price}</button>`;
  return `
    <div class="row ${state}">
      <div class="row-ico">${opts.icon}</div>
      <div class="row-main">
        <div class="row-name">${opts.name}${opts.tag ? `<span class="lvl">${opts.tag}</span>` : ''}</div>
        <div class="row-desc">${opts.desc}</div>
      </div>
      ${action}
    </div>`;
}

function machinesHTML() {
  let h = '<p class="hint">One-time unlocks. Each one adds a machine to your build bar.</p>';
  for (const u of UNLOCKS) {
    const owned = !!World.unlocked[u.id];
    const gated = World.level < u.level;
    h += row({
      kind: 'unlock', id: u.id, owned,
      can: !owned && !gated && World.money >= u.cost,
      icon: TYPES[u.id] ? TYPES[u.id].icon : '✨',
      name: u.name,
      tag: gated && !owned ? `needs Lv ${u.level}` : '',
      // Only buildable machines have a per-unit price; passive unlocks do not.
      desc: u.desc + (owned || !TYPES[u.id] ? '' : ` · then ${money(TYPES[u.id].cost)} each to build`),
      price: gated ? `Lv ${u.level}` : money(u.cost),
    });
  }
  return h;
}

function upgradesHTML() {
  let h = '<p class="hint">Buy these forever. Costs climb, so does your output.</p>';
  for (const u of UPGRADES) {
    const n = upLevel(u.id);
    const cost = upgradeCost(u, n);
    h += row({
      kind: 'upgrade', id: u.id, owned: false,
      can: World.money >= cost,
      icon: u.icon,
      name: u.name,
      tag: `Lv ${n}`,
      desc: `${u.desc} — now ${u.label(n)}`,
      price: money(cost),
    });
  }
  return h;
}

function zonesHTML() {
  let h = '<p class="hint">Each zone holds a richer material worth far more per item.</p>';
  for (let i = 0; i < ZONES.length; i++) {
    const z = ZONES[i];
    const B = BASES[z.base];
    const owned = i <= World.zone;
    const next = i === World.zone + 1;
    const gated = World.level < z.level;
    h += row({
      kind: 'zone', id: String(i), owned,
      can: next && !gated && World.money >= z.cost,
      icon: owned ? '🗺️' : '🔒',
      name: B.zone,
      tag: !owned && gated ? `needs Lv ${z.level}` : '',
      desc: `${B.name} ore — ${money(BASES[z.base].v)} raw, up to ${money(BASES[z.base].v * 30)} as a component`,
      price: next ? (gated ? `Lv ${z.level}` : money(z.cost)) : 'locked',
    });
  }
  return h;
}

function prestigeHTML() {
  const gain = pendingBlueprints();
  const pct = Math.round((blueprintBonus(World.blueprints) - 1) * 100);
  return `
    <p class="hint">Rebuild from scratch and keep permanent Blueprints. Everything else resets.</p>
    <div class="prestige">
      <div class="bp-count">${World.blueprints}</div>
      <div class="bp-label">Blueprints · +${pct}% income</div>
      <div class="bp-stats">
        <div><span>${money(World.earned)}</span><small>earned this run</small></div>
        <div><span>${World.prestiges}</span><small>rebuilds</small></div>
      </div>
      ${gain > 0
        ? `<button class="wide primary" data-buy="prestige" data-id="go">Rebuild for +${gain} Blueprint${gain > 1 ? 's' : ''}</button>`
        : `<button class="wide" disabled>Earn ${money(PRESTIGE_AT * Math.pow(World.blueprints + 1, 2))} total to rebuild</button>`}
    </div>`;
}

function onBuy(kind, id) {
  let ok = false;
  if (kind === 'unlock') {
    ok = buyUnlock(id);
    if (ok) buildToolbar();
  } else if (kind === 'upgrade') {
    ok = buyUpgrade(id);
    if (ok) toast(`${UPGRADES.find(u => u.id === id).name} → Lv ${upLevel(id)}`, 'good');
  } else if (kind === 'zone') {
    ok = buyZone();
  } else if (kind === 'prestige') {
    const gain = prestige();
    if (gain) {
      ok = true;
      buildToolbar();
      centerOn(World.start.x, World.start.y);
      banner('FACTORY REBUILT', `+${gain} Blueprint${gain > 1 ? 's' : ''}`);
      Cam.shake = 22;
    }
  }

  if (ok) {
    beep(660, 0.09, 'sine', 0.07);
    setTimeout(() => beep(880, 0.11, 'sine', 0.07), 70);
    buzz(18);
    lastMoney = -1;                 // force the HUD to repaint prices
    renderSheet();
    saveGame();
  } else {
    beep(150, 0.09, 'sawtooth', 0.05);
  }
}

/* ── wiring ────────────────────────────────────────────────── */
function initUI() {
  buildToolbar();

  el('sell').addEventListener('click', () => {
    const cash = sellAll();
    if (!cash) return;
    Cam.shake = 6;
  });

  el('btn-rotate').addEventListener('click', e => {
    UI.dir = (UI.dir + 1) % 4;
    e.currentTarget.classList.remove('spin');
    void e.currentTarget.offsetWidth;
    e.currentTarget.classList.add('spin');
    beep(440, 0.04, 'triangle', 0.04);
    toast(['Facing →', 'Facing ↓', 'Facing ←', 'Facing ↑'][UI.dir]);
  });

  el('btn-sound').addEventListener('click', e => {
    UI.sound = !UI.sound;
    e.currentTarget.classList.toggle('off', !UI.sound);
    if (UI.sound) beep(660, 0.06);
  });

  el('btn-shop').addEventListener('click', () => { UI.tab = 'machines'; openSheet('shop'); });
  el('sheet-close').addEventListener('click', closeSheet);
  el('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

  for (const t of document.querySelectorAll('.tab')) {
    t.addEventListener('click', () => { UI.tab = t.dataset.tab; renderSheet(); beep(500, 0.03, 'triangle', 0.03); });
  }

  el('btn-reset').addEventListener('click', () => {
    if (!confirm('Wipe everything, including Blueprints, and start a brand new map?')) return;
    World.blueprints = 0;
    World.prestiges = 0;
    newGame();
    tutorialStep = 0;
    buildToolbar();
    centerOn(World.start.x, World.start.y);
    Cam.zoom = 1;
    closeSheet();
    saveGame();
    toast('New map generated');
  });

  /* Simulation events drive all the juice. */
  Events.levelUp = lvl => {
    banner(`LEVEL ${lvl}`, levelReward(lvl));
    Cam.shake = 16;
    chime([660, 880, 1170]);
    buzz([12, 40, 18]);
    const cx = screenToWorldX(VW / 2) / TILE, cy = screenToWorldY(VH * 0.4) / TILE;
    confetti(cx, cy, 30);
    setTimeout(() => confetti(cx, cy, 20), 160);
  };

  Events.sold = (cash, quiet) => {
    if (!quiet) {
      chime([720, 960], 60);
      buzz(20);
      toast(`Sold for ${money(cash)}`, 'good');
      // Coins fly out of the boxes that actually emptied.
      for (const b of World.buildings) {
        if (b.type === 'box') coinBurst(b.x, b.y, 6);
      }
    }
    addPop('+' + money(cash),
      screenToWorldX(VW / 2) / TILE,
      screenToWorldY(VH * 0.34) / TILE, COL.gold, !quiet);
  };

  Events.produced = (b, res) => {
    // Sparks only for processed goods; miners fire too often to be worth it.
    if (itemStage(res) > 0) burst(b.x, b.y, BASES[itemBase(res)].hi, 4, 45);
  };

  Events.unlocked = u => {
    banner('UNLOCKED', u.name);
    Cam.shake = 12;
    chime([520, 700, 940]);
  };
}

function levelReward(lvl) {
  const z = ZONES.find(z => z.level === lvl);
  if (z) return `${BASES[z.base].zone} available in the shop`;
  const u = UNLOCKS.find(u => u.level === lvl);
  if (u) return `${u.name} available in the shop`;
  return 'Keep building';
}

/* ── tutorial ──────────────────────────────────────────────── */
const TUTORIAL = [
  { text: 'Tap <b>Miner</b>, then tap a glowing <b>ore</b> tile.',
    done: () => World.buildings.some(b => b.type === 'miner') },
  { text: 'Place a <b>Box</b> a few tiles from the miner.',
    done: () => World.buildings.some(b => b.type === 'box') },
  { text: 'Drag <b>Belt</b> from the miner into the box.',
    done: () => storedTotal() > 0 },
  { text: 'Tap <b>SELL</b> to turn ore into cash and XP.',
    done: () => World.soldCount > 0 },
  { text: 'Open the <b>Shop</b> 🛒 — upgrades make everything faster.',
    done: () => UPGRADES.some(u => upLevel(u.id) > 0) },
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
    toast('You are on your own now. Build big.', 'good');
    return;
  }
  box.classList.remove('hidden');
  el('obj-step').textContent = `${tutorialStep + 1}/${TUTORIAL.length}`;
  el('obj-text').innerHTML = TUTORIAL[tutorialStep].text;
}
