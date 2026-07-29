/* ──────────────────────────────────────────────────────────
   Factory Forge — input and the game loop
   ────────────────────────────────────────────────────────── */

/* Everything you touch is a bubble, a crate or a cash pile, hit-tested in
   screen space against the list the renderer rebuilds each frame. */
function tapAt(px, py) {
  // Later entries are drawn on top, so search backwards.
  for (let i = HIT.length - 1; i >= 0; i--) {
    const h = HIT[i];
    if (px < h.x || px > h.x + h.w || py < h.y || py > h.y + h.h) continue;

    if (h.kind === 'cash') {
      const c = World.cash[h.ref];
      if (c) collectCash(h.ref);
      return true;
    }
    if (h.kind === 'crate') {
      const r = openCrate(h.ref);
      if (r) return true;
    }
    if (h.kind === 'upgrade') {
      if (!upgradeStation(h.ref)) { beep(150, 0.08, 'sawtooth', 0.05); Cam.shake = 4; return true; }
      // Holding the bubble keeps buying, which is how these games are played.
      held = { kind: 'upgrade', ref: h.ref, wait: 0.42 };
      saveGame();
      return true;
    }
    if (h.kind === 'build') {
      const why = canBuild(h.ref);
      if (why) { toast(why, 'bad'); beep(150, 0.08, 'sawtooth', 0.05); }
      else { buildStation(h.ref); saveGame(); }
      return true;
    }
  }
  return false;
}

/* Press-and-hold repeat-buy, accelerating the longer you hold. */
let held = null;

function updateHold(dt) {
  if (!held) return;
  held.wait -= dt;
  if (held.wait > 0) return;
  if (upgradeStation(held.ref)) {
    held.wait = Math.max(0.07, (held.wait0 = (held.wait0 || 0.42) * 0.78));
  } else {
    held = null;                       // ran out of cash — stop quietly
  }
}

canvas.addEventListener('pointerdown', e => {
  unlockAudio();
  tapAt(e.clientX, e.clientY);
});
const endHold = () => { if (held) { held = null; saveGame(); } };
canvas.addEventListener('pointerup', endHold);
canvas.addEventListener('pointercancel', endHold);
canvas.addEventListener('pointerleave', endHold);
canvas.addEventListener('pointermove', e => {
  // Sliding off the bubble stops the repeat.
  if (!held) return;
  const still = HIT.some(h => h.kind === 'upgrade' && h.ref === held.ref &&
    e.clientX >= h.x && e.clientX <= h.x + h.w && e.clientY >= h.y && e.clientY <= h.y + h.h);
  if (!still) endHold();
});

window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'escape') closeSheet();
  else if (k === 'c') el('btn-collect').click();
  else if (k === 's') el('btn-shop').click();
  else if (k === 'b') el('btn-boost').click();
});

document.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 120));

/* ── boot ──────────────────────────────────────────────────── */
resize();
if (loadGame()) {
  tutorialStep = TUTORIAL.length;
  const offline = claimOffline();
  if (offline > 0) {
    setTimeout(() => {
      banner('WELCOME BACK', `The night shift earned ${money(offline)}`);
      chime([520, 700, 940]);
    }, 400);
  }
} else {
  newGame();
}
initUI();

let last = performance.now();
let saveAcc = 0, sheetAcc = 0;

function frame(now) {
  // Clamp dt so a backgrounded tab does not fast-forward the whole factory.
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  updateHold(dt);
  update(dt);
  updateParticles(dt);
  draw(now);
  updateHUD();
  updateTutorial();

  // The shop shows live prices, so refresh it while it is open.
  sheetAcc += dt;
  if (UI.sheet && sheetAcc > 0.4) { sheetAcc = 0; renderSheet(); }

  saveAcc += dt;
  if (saveAcc > 8) { saveAcc = 0; saveGame(); }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener('pagehide', saveGame);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });
