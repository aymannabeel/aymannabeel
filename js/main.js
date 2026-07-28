/* ──────────────────────────────────────────────────────────
   Factory Forge — input, HUD and the game loop
   ────────────────────────────────────────────────────────── */

const UI = {
  tool: 'hand',
  dir: 0,
  sound: true,
  ghost: null,
};

const el = id => document.getElementById(id);
const $money  = el('money');
const $stored = el('stored');
const $sellV  = el('sell-value');
const $sell   = el('sell');
const $toast  = el('toast');

/* ── tiny WebAudio blips ───────────────────────────────────── */
let actx = null;
function beep(freq, dur = 0.07, type = 'square', gain = 0.05) {
  if (!UI.sound) return;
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
const buzz = ms => { if (navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} };

/* ── toast ─────────────────────────────────────────────────── */
let toastTimer = 0;
function toast(msg, kind = '') {
  $toast.textContent = msg;
  $toast.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $toast.className = ''; }, 1600);
}

/* ── objectives (a 4-beat tutorial, then it gets out of the way) ── */
const OBJECTIVES = [
  { text: 'Tap <b>Miner</b>, then tap an <b>orange ore</b> tile.',
    done: () => World.buildings.some(b => b.type === 'miner') },
  { text: 'Place a <b>Box</b> a few tiles away from the miner.',
    done: () => World.buildings.some(b => b.type === 'box') },
  { text: 'Drag <b>Belt</b> from the miner into the box.',
    done: () => storedOre() > 0 },
  { text: 'Tap <b>SELL</b> to turn ore into money.',
    done: () => World.sold > 0 },
];
let objStep = 0;

function updateObjective() {
  const box = el('objective');
  if (objStep >= OBJECTIVES.length) { box.classList.add('hidden'); return; }
  while (objStep < OBJECTIVES.length && OBJECTIVES[objStep].done()) {
    objStep++;
    if (objStep < OBJECTIVES.length) beep(880, 0.09, 'sine', 0.06);
  }
  if (objStep >= OBJECTIVES.length) {
    box.classList.add('hidden');
    toast('Factory online — now scale it up!', 'good');
    return;
  }
  box.classList.remove('hidden');
  el('obj-step').textContent = `${objStep + 1}/${OBJECTIVES.length}`;
  el('obj-text').innerHTML = OBJECTIVES[objStep].text;
}

/* ── HUD ───────────────────────────────────────────────────── */
let lastMoney = -1;
function updateHUD() {
  const money = Math.floor(World.money);
  if (money !== lastMoney) {
    $money.textContent = '$' + money.toLocaleString();
    if (lastMoney >= 0 && money > lastMoney) {
      el('stat-money').classList.remove('bump');
      void el('stat-money').offsetWidth;          // restart the animation
      el('stat-money').classList.add('bump');
    }
    lastMoney = money;
    // Grey out anything the player can no longer afford.
    for (const btn of document.querySelectorAll('.tool')) {
      const t = btn.dataset.tool;
      if (!TYPES[t]) continue;
      btn.classList.toggle('broke', money < TYPES[t].cost);
    }
  }

  const ore = storedOre();
  $stored.textContent = ore.toLocaleString();
  $sellV.textContent = '$' + (ore * ORE_PRICE).toLocaleString();
  $sell.disabled = ore === 0;
}

/* ── tool selection ────────────────────────────────────────── */
function selectTool(tool) {
  UI.tool = tool;
  for (const btn of document.querySelectorAll('.tool')) {
    btn.classList.toggle('selected', btn.dataset.tool === tool);
  }
  UI.ghost = null;
  beep(520, 0.04, 'triangle', 0.04);
}

for (const btn of document.querySelectorAll('.tool')) {
  btn.addEventListener('click', () => selectTool(btn.dataset.tool));
}
for (const span of document.querySelectorAll('[data-cost]')) {
  span.textContent = '$' + TYPES[span.dataset.cost].cost;
}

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

el('btn-menu').addEventListener('click', () => {
  el('s-built').textContent = countMachines();
  el('s-sold').textContent  = World.sold.toLocaleString();
  el('s-rate').textContent  = Math.round(World.rate);
  el('sheet').classList.remove('hidden');
});
el('btn-close').addEventListener('click', () => el('sheet').classList.add('hidden'));
el('btn-reset').addEventListener('click', () => {
  if (!confirm('Demolish the whole factory and start a new map?')) return;
  newGame();
  objStep = 0;
  centerOn(World.start.x, World.start.y);
  Cam.zoom = 1;
  el('sheet').classList.add('hidden');
  saveGame();
  toast('New map generated');
});

$sell.addEventListener('click', () => {
  const earned = sellAll();
  if (!earned) return;
  beep(720, 0.09, 'sine', 0.07);
  setTimeout(() => beep(960, 0.11, 'sine', 0.07), 70);
  buzz(20);
  addPop('+$' + earned, screenToWorldX(VW / 2) / TILE, screenToWorldY(VH * 0.32) / TILE);
  toast(`Sold for $${earned.toLocaleString()}`, 'good');
  saveGame();
});

/* ── build / erase actions ─────────────────────────────────── */
function tryPlace(tool, x, y, dir, quiet) {
  if (tool === 'erase') {
    const r = demolish(x, y);
    if (r) { beep(180, 0.06, 'sawtooth', 0.05); addPop('+$' + r.refund, x, y, '#9fe8bd'); }
    return !!r;
  }

  const existing = at(x, y);
  const why = existing && existing.type === 'belt' && tool === 'belt' ? null : canPlace(tool, x, y);
  if (why) {
    // "Can't afford it" is always worth saying, even mid-drag.
    if (!quiet || why[0] === 'N') { toast(why, 'bad'); beep(150, 0.09, 'sawtooth', 0.05); }
    return false;
  }

  const b = place(tool, x, y, dir);
  if (!b) return false;
  beep(tool === 'belt' ? 380 : 300, 0.05, 'square', 0.045);
  buzz(8);
  return true;
}

/* Bresenham-ish walk so a fast drag still leaves an unbroken belt line. */
function tilesBetween(a, b) {
  const out = [];
  let x = a.x, y = a.y;
  const dx = Math.abs(b.x - x), sx = x < b.x ? 1 : -1;
  const dy = -Math.abs(b.y - y), sy = y < b.y ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 512; guard++) {
    if (x === b.x && y === b.y) break;
    const e2 = 2 * err;
    // Step one axis at a time — diagonal jumps would break the belt chain.
    if (e2 >= dy && x !== b.x) { err += dy; x += sx; }
    else if (e2 <= dx && y !== b.y) { err += dx; y += sy; }
    else break;
    out.push({ x, y });
  }
  return out;
}

const dirBetween = (from, to) => {
  if (to.x > from.x) return 0;
  if (to.y > from.y) return 1;
  if (to.x < from.x) return 2;
  return 3;
};

/* ── pointer input ─────────────────────────────────────────── */
const pointers = new Map();
let drag = null;          // active build drag
let pan  = null;          // active pan/pinch gesture

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!actx) beep(0, 0.001);                  // unlock audio on first touch

  if (pointers.size === 2) {
    drag = null;                              // second finger cancels a build drag
    startPan();
    return;
  }
  if (pointers.size > 2) return;

  if (UI.tool === 'hand') { startPan(); return; }

  const t = screenToTile(e.clientX, e.clientY);
  drag = { last: t, placed: 0, moved: false };
  applyBuild(t, true);
});

canvas.addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) { hoverGhost(e.clientX, e.clientY); return; }
  p.x = e.clientX; p.y = e.clientY;

  if (pan) { movePan(); return; }
  if (!drag) return;

  const t = screenToTile(e.clientX, e.clientY);
  if (t.x === drag.last.x && t.y === drag.last.y) return;
  drag.moved = true;

  for (const step of tilesBetween(drag.last, t)) {
    if (UI.tool === 'belt') {
      // Aim the tile we are leaving at the tile we are entering, then extend.
      const d = dirBetween(drag.last, step);
      UI.dir = d;
      const prev = at(drag.last.x, drag.last.y);
      if (prev) {
        // Re-aim whatever we are leaving — including a miner, so dragging a
        // belt out of one automatically points its output at the new line.
        if (prev.type === 'belt' || prev.type === 'miner') prev.dir = d;
      } else {
        tryPlace('belt', drag.last.x, drag.last.y, d, true);
      }
      tryPlace('belt', step.x, step.y, d, true);
    } else if (UI.tool === 'erase') {
      tryPlace('erase', step.x, step.y, 0, true);
    }
    drag.last = step;
  }
  hoverGhost(e.clientX, e.clientY);
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pan = null;
  if (pointers.size === 1 && UI.tool === 'hand') startPan();
  if (pointers.size === 0) {
    if (drag) saveGame();
    drag = null;
    UI.ghost = null;
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', e => { if (!pointers.has(e.pointerId)) UI.ghost = null; });

function applyBuild(t, quiet) {
  if (UI.tool === 'erase') { tryPlace('erase', t.x, t.y, 0, quiet); return; }
  // Starting a belt drag on a machine anchors the line there instead of
  // complaining — dragging out of a miner is the natural gesture.
  if (UI.tool === 'belt') {
    const ex = at(t.x, t.y);
    if (ex && ex.type !== 'belt') return;
  }
  tryPlace(UI.tool, t.x, t.y, UI.dir, false);
}

function startPan() {
  const pts = [...pointers.values()];
  pan = {
    camX: Cam.x, camY: Cam.y, zoom: Cam.zoom,
    cx: avg(pts, 'x'), cy: avg(pts, 'y'),
    dist: pts.length === 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0,
    worldX: screenToWorldX(avg(pts, 'x')),
    worldY: screenToWorldY(avg(pts, 'y')),
  };
}

function movePan() {
  const pts = [...pointers.values()];
  if (!pts.length) return;
  const cx = avg(pts, 'x'), cy = avg(pts, 'y');

  if (pts.length === 2 && pan.dist > 0) {
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    Cam.zoom = Math.max(Cam.minZoom, Math.min(Cam.maxZoom, pan.zoom * (d / pan.dist)));
  }
  // Keep the world point that was under the fingers pinned to the fingers.
  Cam.x = pan.worldX - (cx - VW / 2) / Cam.zoom;
  Cam.y = pan.worldY - (cy - VH / 2) / Cam.zoom;
  clampCamera();
}

const avg = (arr, k) => arr.reduce((s, p) => s + p[k], 0) / arr.length;

function hoverGhost(sx, sy) {
  if (UI.tool === 'hand') { UI.ghost = null; return; }
  const t = screenToTile(sx, sy);
  const existing = at(t.x, t.y);
  let ok;
  if (UI.tool === 'erase') ok = !!existing;
  else if (UI.tool === 'belt' && existing && existing.type === 'belt') ok = true;
  else ok = !canPlace(UI.tool, t.x, t.y);
  UI.ghost = { x: t.x, y: t.y, ok, tool: UI.tool, dir: UI.dir };
}

/* Desktop conveniences — harmless on phones. */
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const wx = screenToWorldX(e.clientX), wy = screenToWorldY(e.clientY);
  Cam.zoom *= e.deltaY < 0 ? 1.12 : 1 / 1.12;
  clampCamera();
  Cam.x = wx - (e.clientX - VW / 2) / Cam.zoom;
  Cam.y = wy - (e.clientY - VH / 2) / Cam.zoom;
  clampCamera();
}, { passive: false });

window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'r') el('btn-rotate').click();
  else if (k === '1') selectTool('hand');
  else if (k === '2') selectTool('miner');
  else if (k === '3') selectTool('belt');
  else if (k === '4') selectTool('box');
  else if (k === '5') selectTool('erase');
  else if (k === ' ') { e.preventDefault(); $sell.click(); }
});

document.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 120));

/* ── boot & loop ───────────────────────────────────────────── */
resize();
if (!loadGame()) {
  newGame(1337);
} else {
  objStep = OBJECTIVES.length;                 // returning player: no tutorial
}
centerOn(World.start.x, World.start.y);
if (World.buildings.length) {
  // Returning player — frame whatever they built last.
  let sx = 0, sy = 0;
  for (const b of World.buildings) { sx += b.x; sy += b.y; }
  centerOn(sx / World.buildings.length, sy / World.buildings.length);
}

let last = performance.now();
let saveAcc = 0;

function frame(now) {
  // Clamp dt so a backgrounded tab does not teleport every item at once.
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  update(dt);
  draw(now, UI.ghost);
  updateHUD();
  updateObjective();

  saveAcc += dt;
  if (saveAcc > 10) { saveAcc = 0; saveGame(); }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener('pagehide', saveGame);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });
