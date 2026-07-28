/* ──────────────────────────────────────────────────────────
   Factory Forge — input and the game loop
   ────────────────────────────────────────────────────────── */

/* ── build actions ─────────────────────────────────────────── */
function tryPlace(tool, x, y, dir, quiet) {
  if (tool === 'erase') {
    const r = demolish(x, y);
    if (r) {
      beep(180, 0.06, 'sawtooth', 0.05);
      addPop('+' + money(r.refund), x, y, '#9fe8bd');
      burst(x, y, '#7c8aa0', 5, 40);
    }
    return !!r;
  }

  const there = at(x, y);
  const beltish = tool === 'belt' || tool === 'fastbelt';
  const why = isBelt(there) && beltish ? null : canPlace(tool, x, y);
  if (why) {
    // Money and lock problems are always worth saying, even mid-drag.
    if (!quiet || why.startsWith('Need') || why.endsWith('locked')) {
      toast(why, 'bad');
      beep(150, 0.09, 'sawtooth', 0.05);
    }
    return false;
  }

  const b = place(tool, x, y, dir);
  if (!b) return false;
  beep(beltish ? 380 : 300, 0.05, 'square', 0.045);
  buzz(8);
  if (!beltish) burst(x, y, '#8fa4c4', 6, 55);
  return true;
}

/* Step one axis at a time so a fast drag still leaves an unbroken belt line. */
function tilesBetween(a, b) {
  const out = [];
  let x = a.x, y = a.y;
  const dx = Math.abs(b.x - x), sx = x < b.x ? 1 : -1;
  const dy = -Math.abs(b.y - y), sy = y < b.y ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 512; guard++) {
    if (x === b.x && y === b.y) break;
    const e2 = 2 * err;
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

function applyBuild(t) {
  if (UI.tool === 'erase') { tryPlace('erase', t.x, t.y, 0, false); return; }
  // Starting a belt drag on a machine anchors the line there rather than
  // complaining — dragging out of a miner is the natural gesture.
  if (UI.tool === 'belt' || UI.tool === 'fastbelt') {
    const ex = at(t.x, t.y);
    if (ex && !isBelt(ex)) return;
  }
  tryPlace(UI.tool, t.x, t.y, UI.dir, false);
}

/* ── pointer input ─────────────────────────────────────────── */
const pointers = new Map();
let drag = null;
let pan = null;

const avg = (arr, k) => arr.reduce((s, p) => s + p[k], 0) / arr.length;

function startPan() {
  const pts = [...pointers.values()];
  if (!pts.length) return;
  pan = {
    zoom: Cam.zoom,
    dist: pts.length === 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0,
    worldX: screenToWorldX(avg(pts, 'x')),
    worldY: screenToWorldY(avg(pts, 'y')),
  };
}

function movePan() {
  const pts = [...pointers.values()];
  if (!pts.length || !pan) return;
  const cx = avg(pts, 'x'), cy = avg(pts, 'y');

  if (pts.length === 2 && pan.dist > 0) {
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    Cam.zoom = Math.max(Cam.minZoom, Math.min(Cam.maxZoom, pan.zoom * (d / pan.dist)));
  }
  // Keep the world point under the fingers pinned to the fingers.
  Cam.x = pan.worldX - (cx - VW / 2) / Cam.zoom;
  Cam.y = pan.worldY - (cy - VH / 2) / Cam.zoom;
  clampCamera();
}

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  unlockAudio();

  if (pointers.size === 2) { drag = null; startPan(); return; }
  if (pointers.size > 2) return;

  if (UI.tool === 'hand') { startPan(); return; }

  const t = screenToTile(e.clientX, e.clientY);
  drag = { last: t };
  applyBuild(t);
});

canvas.addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) { hoverGhost(e.clientX, e.clientY); return; }
  p.x = e.clientX; p.y = e.clientY;

  if (pan) { movePan(); return; }
  if (!drag) return;

  const t = screenToTile(e.clientX, e.clientY);
  if (t.x === drag.last.x && t.y === drag.last.y) return;

  const beltish = UI.tool === 'belt' || UI.tool === 'fastbelt';
  for (const step of tilesBetween(drag.last, t)) {
    if (beltish) {
      const d = dirBetween(drag.last, step);
      UI.dir = d;
      const prev = at(drag.last.x, drag.last.y);
      if (prev) {
        // Re-aim what we are leaving — including machines, so dragging a belt
        // out of a miner points its output at the new line automatically.
        if (isBelt(prev) || prev.type === 'miner' || PROCESSORS.includes(prev.type)) prev.dir = d;
      } else {
        tryPlace(UI.tool, drag.last.x, drag.last.y, d, true);
      }
      tryPlace(UI.tool, step.x, step.y, d, true);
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

function hoverGhost(sx, sy) {
  if (UI.tool === 'hand') { UI.ghost = null; return; }
  const t = screenToTile(sx, sy);
  const there = at(t.x, t.y);
  let ok;
  if (UI.tool === 'erase') ok = !!there;
  else if ((UI.tool === 'belt' || UI.tool === 'fastbelt') && isBelt(there)) ok = true;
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
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'r') el('btn-rotate').click();
  else if (k === 'escape') closeSheet();
  else if (k === ' ') { e.preventDefault(); el('sell').click(); }
  else if (k >= '1' && k <= '9') {
    const btns = document.querySelectorAll('.tool');
    const b = btns[+k - 1];
    if (b) b.click();
  }
});

document.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 120));

/* ── boot ──────────────────────────────────────────────────── */
resize();
if (loadGame()) {
  tutorialStep = TUTORIAL.length;                  // returning player
} else {
  newGame(1337);
}
initUI();
centerOn(World.start.x, World.start.y);

if (World.buildings.length) {
  let sx = 0, sy = 0;
  for (const b of World.buildings) { sx += b.x; sy += b.y; }
  centerOn(sx / World.buildings.length, sy / World.buildings.length);
}

let last = performance.now();
let saveAcc = 0;
let sheetAcc = 0;

function frame(now) {
  // Clamp dt so a backgrounded tab does not teleport every item at once.
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  update(dt);
  updateParticles(dt);
  draw(now, UI.ghost);
  updateHUD();
  updateTutorial();

  // The shop shows live prices, so refresh it while it is open.
  sheetAcc += dt;
  if (UI.sheet && sheetAcc > 0.5) { sheetAcc = 0; renderSheet(); }

  saveAcc += dt;
  if (saveAcc > 10) { saveAcc = 0; saveGame(); }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener('pagehide', saveGame);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });
