/* ──────────────────────────────────────────────────────────
   Factory Forge — canvas renderer
   Bright, chunky, toy-factory look. The whole floor is scaled
   to fit the screen, so there is no camera to drive.
   ────────────────────────────────────────────────────────── */

const U = 48;                       // pixels per floor tile at zoom 1
const FONT = 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif';

const Cam = { zoom: 1, ox: 0, oy: 0, shake: 0 };

const canvas = document.getElementById('view');
const ctx    = canvas.getContext('2d');
let   VW = 0, VH = 0;

const COL = {
  outside:  '#c9bda2',
  floorA:   '#f6e7c6',
  floorB:   '#efdcb5',
  wall:     '#e2cfa8',
  shadow:   'rgba(88,66,44,.26)',
  pad:      '#e6d3ae',
  padLine:  '#c9ae7f',
  dock:     '#8d9aa8',
  dockDark: '#6d7a89',
  gold:     '#ffc93c',
  goldDark: '#d99614',
  coral:    '#ff6f59',
  mint:     '#3ecfa0',
  mintDark: '#26a37b',
  sky:      '#56c8f0',
  ink:      '#4a3826',
  cream:    '#fffaf0',
};

/* Tap targets rebuilt every frame, in screen space. */
const HIT = [];

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  VW = window.innerWidth;
  VH = window.innerHeight;
  canvas.width  = Math.round(VW * dpr);
  canvas.height = Math.round(VH * dpr);
  canvas.style.width  = VW + 'px';
  canvas.style.height = VH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  fitFloor();
}

/* Scale the floor into the gap between the HUD and the bottom bar. */
function fitFloor() {
  const top = 112, bottom = 82;
  const availH = Math.max(120, VH - top - bottom);
  Cam.zoom = Math.min(VW / (FLOOR_W * U), availH / (FLOOR_H * U));
  Cam.ox = (VW - FLOOR_W * U * Cam.zoom) / 2;
  Cam.oy = top + (availH - FLOOR_H * U * Cam.zoom) / 2;
}

let shakeX = 0, shakeY = 0;
const sx = wx => Cam.ox + wx * U * Cam.zoom + shakeX;
const sy = wy => Cam.oy + wy * U * Cam.zoom + shakeY;
const ss = w  => w * U * Cam.zoom;

/* Hand-rolled rounded rect — avoids relying on ctx.roundRect on older Safari. */
function rr(x, y, w, h, r) {
  r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y,     x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x,     y + h, r);
  ctx.arcTo(x,     y + h, x,     y,     r);
  ctx.arcTo(x,     y,     x + w, y,     r);
  ctx.closePath();
}

/* ── particles ─────────────────────────────────────────────── */
const MAX_PARTICLES = 260;
const parts = [];

function spawn(wx, wy, o) {
  if (parts.length >= MAX_PARTICLES) parts.shift();
  parts.push({
    x: wx, y: wy, vx: o.vx || 0, vy: o.vy || 0,
    life: 0, max: o.max || 0.6, r: o.r || 3,
    color: o.color || '#fff', grav: o.grav ?? 0,
    kind: o.kind || 'dot', spin: o.spin || 0, rot: o.rot || 0,
  });
}

function burst(wx, wy, color, n = 6, speed = 1.3) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.2832 + Math.random() * 0.7;
    spawn(wx, wy, {
      vx: Math.cos(a) * speed * (0.5 + Math.random()),
      vy: Math.sin(a) * speed * (0.5 + Math.random()) - 0.5,
      r: 2 + Math.random() * 2.2, color,
      max: 0.4 + Math.random() * 0.3, grav: 4.5,
    });
  }
}

function coinBurst(wx, wy, n = 8) {
  for (let i = 0; i < n; i++) {
    spawn(wx, wy, {
      vx: (Math.random() - 0.5) * 3.2,
      vy: -2.4 - Math.random() * 2.6,
      r: 5 + Math.random() * 3, kind: 'coin',
      max: 0.85 + Math.random() * 0.35, grav: 8,
      spin: (Math.random() - 0.5) * 14,
    });
  }
}

const CONFETTI = ['#ffc93c', '#ff6f59', '#3ecfa0', '#56c8f0', '#9b7fe8', '#ffffff'];
function confetti(wx, wy, n = 26) {
  for (let i = 0; i < n; i++) {
    spawn(wx, wy, {
      vx: (Math.random() - 0.5) * 6.5,
      vy: -3.2 - Math.random() * 4,
      r: 4 + Math.random() * 3.5, color: CONFETTI[i % CONFETTI.length],
      kind: 'confetti', max: 1.2 + Math.random() * 0.6, grav: 7,
      spin: (Math.random() - 0.5) * 18,
    });
  }
}

function updateParticles(dt) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.life += dt;
    if (p.life >= p.max) { parts.splice(i, 1); continue; }
    p.vy += p.grav * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rot += p.spin * dt;
  }
  if (Cam.shake > 0) {
    Cam.shake = Math.max(0, Cam.shake - dt * 26);
    shakeX = (Math.random() - 0.5) * Cam.shake;
    shakeY = (Math.random() - 0.5) * Cam.shake;
  } else { shakeX = shakeY = 0; }
}

function drawParticles() {
  for (const p of parts) {
    const t = p.life / p.max;
    const x = sx(p.x), y = sy(p.y), r = p.r * Cam.zoom;
    ctx.globalAlpha = t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1;
    if (p.kind === 'coin') {
      const sq = Math.abs(Math.cos(p.rot));
      ctx.fillStyle = COL.goldDark;
      ctx.beginPath(); ctx.ellipse(x, y, Math.max(1, r * sq), r, 0, 0, 6.2832); ctx.fill();
      ctx.fillStyle = COL.gold;
      ctx.beginPath(); ctx.ellipse(x, y, Math.max(.6, r * sq * .68), r * .68, 0, 0, 6.2832); ctx.fill();
    } else if (p.kind === 'confetti') {
      ctx.save(); ctx.translate(x, y); ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-r, -r * 0.55, r * 2, r * 1.1);
      ctx.restore();
    } else {
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/* ── floating text ─────────────────────────────────────────── */
const pops = [];
function addPop(text, wx, wy, color, big) {
  pops.push({ text, x: wx, y: wy, born: performance.now(), color: color || COL.gold, big: !!big });
  if (pops.length > 22) pops.shift();
}

function drawPops(now) {
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i];
    const life = p.big ? 1500 : 1000;
    const t = (now - p.born) / life;
    if (t >= 1) { pops.splice(i, 1); continue; }
    const scale = t < 0.18 ? 0.6 + (t / 0.18) * 0.55 : 1.15 - Math.min(1, (t - 0.18) / 0.2) * 0.15;
    const size = (p.big ? 26 : 15) * Math.max(0.9, Cam.zoom) * scale;
    ctx.globalAlpha = t > 0.6 ? 1 - (t - 0.6) / 0.4 : 1;
    ctx.font = `900 ${Math.round(size)}px ${FONT}`;
    const px = sx(p.x), py = sy(p.y) - t * (p.big ? 62 : 40);
    ctx.lineWidth = size * 0.3;
    ctx.strokeStyle = '#fff';
    ctx.strokeText(p.text, px, py);
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, px, py);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'start';
}

/* ── main draw ─────────────────────────────────────────────── */
function draw(now) {
  HIT.length = 0;

  const V = venue();
  ctx.fillStyle = V.outside;
  ctx.fillRect(0, 0, VW, VH);

  drawFloor(now);
  drawBays();
  drawDock();

  for (const t of World.trucks) drawTruck(t);

  // Pads first, then stations, so bubbles never sit under a neighbour.
  for (let i = 0; i < PADS.length; i++) if (!World.stations[i]) drawEmptyPad(i, now);
  for (let i = 0; i < PADS.length; i++) if (World.stations[i]) drawStation(World.stations[i], now);

  for (const w of World.workers) drawWorker(w, now);

  drawCrates(now);
  drawCash(now);
  for (let i = 0; i < PADS.length; i++) {
    if (World.stations[i]) drawUpgradeBubble(World.stations[i], now);
    else if (padUnlocked(i)) drawBuildBubble(i, now);
  }

  drawParticles();
  drawPops(now);
}

function drawFloor(now) {
  const x = sx(0), y = sy(0), w = ss(FLOOR_W), h = ss(FLOOR_H);

  const V = venue();
  ctx.fillStyle = COL.shadow;
  rr(x, y + 8, w, h, ss(0.35)); ctx.fill();
  ctx.fillStyle = V.floorA;
  rr(x, y, w, h, ss(0.35)); ctx.fill();

  ctx.save();
  rr(x, y, w, h, ss(0.35)); ctx.clip();
  const t = ss(1);
  ctx.fillStyle = V.floorB;
  for (let gy = 0; gy < FLOOR_H + 1; gy++) {
    for (let gx = 0; gx < FLOOR_W + 1; gx++) {
      if ((gx + gy) & 1) ctx.fillRect(x + gx * t, y + gy * t, t + 1, t + 1);
    }
  }
  ctx.restore();

  ctx.strokeStyle = '#fff';
  ctx.lineWidth = Math.max(3, ss(0.07));
  rr(x, y, w, h, ss(0.35)); ctx.stroke();
  void now;
}

/* ── dock and truck yard ──────────────────────────────────── */
function drawDock() {
  const x = sx(DOCK.x), y = sy(DOCK.y), w = ss(DOCK.w), h = ss(DOCK.h);

  ctx.fillStyle = COL.shadow;
  rr(x, y + ss(0.09), w, h, ss(0.2)); ctx.fill();

  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, COL.dock);
  g.addColorStop(1, COL.dockDark);
  ctx.fillStyle = g;
  rr(x, y, w, h, ss(0.2)); ctx.fill();
  ctx.strokeStyle = '#4d5866';
  ctx.lineWidth = Math.max(2, ss(0.055));
  rr(x, y, w, h, ss(0.2)); ctx.stroke();

  // Hazard stripes along the loading edge.
  ctx.save();
  rr(x, y, w, h, ss(0.2)); ctx.clip();
  ctx.fillStyle = COL.gold;
  const sw = ss(0.24);
  for (let i = -2; i < w / sw + 2; i++) {
    ctx.beginPath();
    ctx.moveTo(x + i * sw * 2, y + h);
    ctx.lineTo(x + i * sw * 2 + sw, y + h);
    ctx.lineTo(x + i * sw * 2 + sw - ss(0.26), y + h - ss(0.26));
    ctx.lineTo(x + i * sw * 2 - ss(0.26), y + h - ss(0.26));
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();

  // Goods waiting to be loaded, laid along the platform.
  const total = dockTotal();
  if (total > 0) {
    let best = 0;
    for (let p = PRODUCTS.length - 1; p >= 0; p--) if (World.dock.store[p]) { best = p; break; }
    const n = Math.min(12, total);
    const cw = ss(0.4);
    for (let i = 0; i < n; i++) {
      drawProduct(x + ss(0.4) + i * cw * 1.15, y + h * 0.42, cw * 0.42, best);
    }
  }
}

function drawBays() {
  for (let i = 0; i < BAYS.length; i++) {
    const open = i < bayCount();
    const b = BAYS[i];
    const x = sx(b.x), y = sy(b.y), w = ss(BAY_W), h = ss(BAY_H);
    ctx.save();
    ctx.setLineDash([ss(0.18), ss(0.14)]);
    ctx.strokeStyle = open ? 'rgba(90,70,45,.45)' : 'rgba(90,70,45,.25)';
    ctx.lineWidth = Math.max(2, ss(0.05));
    ctx.globalAlpha = open ? 0.8 : 0.4;
    rr(x, y, w, h, ss(0.2)); ctx.stroke();
    ctx.restore();
    if (!open) {
      ctx.font = `900 ${Math.round(10 * Math.max(1, Cam.zoom))}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = COL.ink;
      ctx.globalAlpha = 0.4;
      ctx.fillText('🔒 BAY', x + w / 2, y + h / 2 + ss(0.08));
      ctx.globalAlpha = 1;
      ctx.textAlign = 'start';
    }
  }
}

function drawTruck(t) {
  const w = ss(BAY_W * 0.94), h = ss(BAY_H * 0.86);
  const x = sx(t.x) - w / 2, y = sy(t.y) - h / 2;

  ctx.fillStyle = COL.shadow;
  rr(x, y + ss(0.1), w, h, ss(0.18)); ctx.fill();

  ctx.fillStyle = '#e8e2d6';
  rr(x, y, w * 0.64, h, ss(0.16)); ctx.fill();
  ctx.strokeStyle = '#9aa0a8'; ctx.lineWidth = Math.max(2, ss(0.045));
  rr(x, y, w * 0.64, h, ss(0.16)); ctx.stroke();

  ctx.fillStyle = COL.coral;
  rr(x + w * 0.62, y + h * 0.06, w * 0.38, h * 0.88, ss(0.16)); ctx.fill();
  ctx.strokeStyle = '#c2452f';
  rr(x + w * 0.62, y + h * 0.06, w * 0.38, h * 0.88, ss(0.16)); ctx.stroke();
  ctx.fillStyle = '#bfe6f5';
  rr(x + w * 0.7, y + h * 0.18, w * 0.22, h * 0.3, ss(0.07)); ctx.fill();

  if (t.state !== 'loading') return;

  // Load meter.
  const pct = Math.min(1, t.load / t.cap);
  const bw = w * 0.52, bh = ss(0.15);
  const bx = x + w * 0.06, by = y + h - bh - ss(0.1);
  ctx.fillStyle = 'rgba(0,0,0,.2)';
  rr(bx, by, bw, bh, bh / 2); ctx.fill();
  if (pct > 0) {
    ctx.fillStyle = COL.mint;
    rr(bx, by, Math.max(bh, bw * pct), bh, bh / 2); ctx.fill();
  }
  ctx.fillStyle = '#fff';
  ctx.font = `900 ${Math.round(ss(0.26))}px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(`${t.load}/${t.cap}`, bx + bw / 2, by + bh / 2 + ss(0.01));

  // A patience face above the cab, so a waiting customer is obvious.
  const mood = t.mood;
  const fx = x + w * 0.81, fy = y - ss(0.22);
  const fr = ss(0.26);
  ctx.fillStyle = mood > 0.5 ? COL.mint : mood > 0.22 ? COL.gold : COL.coral;
  ctx.beginPath(); ctx.arc(fx, fy, fr, 0, 6.2832); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1.5, fr * 0.22); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = `900 ${Math.round(fr * 1.15)}px ${FONT}`;
  ctx.fillText(mood > 0.5 ? '🙂' : mood > 0.22 ? '😐' : '😠', fx, fy + fr * 0.06);
  ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
}

/* ── gift crates ───────────────────────────────────────────── */
function drawCrates(now) {
  for (let i = 0; i < World.crates.length; i++) {
    const c = World.crates[i];
    const s = ss(0.9) * (0.5 + 0.5 * c.pop);
    const bob = Math.sin(now * 0.004 + i * 2) * ss(0.06);
    const x = sx(c.x), y = sy(c.y) + bob;

    ctx.fillStyle = COL.shadow;
    ctx.beginPath(); ctx.ellipse(x, y + s * 0.55, s * 0.45, s * 0.16, 0, 0, 6.2832); ctx.fill();

    ctx.fillStyle = '#d79a4e';
    rr(x - s / 2, y - s / 2, s, s, s * 0.16); ctx.fill();
    ctx.strokeStyle = '#8a5f2c'; ctx.lineWidth = Math.max(2, s * 0.08);
    rr(x - s / 2, y - s / 2, s, s, s * 0.16); ctx.stroke();

    ctx.fillStyle = COL.coral;                       // ribbon
    ctx.fillRect(x - s * 0.09, y - s / 2, s * 0.18, s);
    ctx.fillRect(x - s / 2, y - s * 0.09, s, s * 0.18);

    ctx.fillStyle = '#fff';
    ctx.font = `900 ${Math.round(s * 0.4)}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', x, y + s * 0.02);
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';

    const pad = ss(0.3);
    HIT.push({ kind: 'crate', ref: i, x: x - s / 2 - pad, y: y - s / 2 - pad,
               w: s + pad * 2, h: s + pad * 2, affordable: true });
  }
}

/* ── pads and stations ─────────────────────────────────────── */
function drawEmptyPad(i, now) {
  const p = PADS[i];
  const x = sx(p.x), y = sy(p.y), s = ss(ST_SIZE);
  const open = padUnlocked(i);

  ctx.save();
  ctx.setLineDash([ss(0.22), ss(0.16)]);
  ctx.strokeStyle = open ? COL.goldDark : COL.padLine;
  ctx.lineWidth = Math.max(2, ss(0.06));
  ctx.globalAlpha = open ? 0.9 : 0.55;
  rr(x, y, s, s, ss(0.3)); ctx.stroke();
  ctx.restore();

  ctx.globalAlpha = open ? 0.5 : 0.3;
  ctx.fillStyle = COL.pad;
  rr(x, y, s, s, ss(0.3)); ctx.fill();
  ctx.globalAlpha = 1;

  ctx.font = `${Math.round(s * 0.3)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.globalAlpha = open ? 0.85 : 0.4;
  ctx.fillText(open ? STATIONS[p.type].icon : '🔒', x + s / 2, y + s * 0.52);
  ctx.globalAlpha = 1;

  if (!open) {
    ctx.font = `900 ${Math.round(11 * Math.max(1, Cam.zoom))}px ${FONT}`;
    ctx.fillStyle = COL.ink;
    ctx.globalAlpha = 0.6;
    ctx.fillText(`LEVEL ${p.level}`, x + s / 2, y + s * 0.78);
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = 'start';
  void now;
}

function drawStation(st, now) {
  const p = PADS[st.pad];
  const x = sx(p.x), y = sy(p.y), s = ss(ST_SIZE);
  const skin = STATIONS[st.type].skin;
  const m = s * 0.04;

  ctx.fillStyle = COL.shadow;
  rr(x + m, y + m + s * 0.07, s - m * 2, s - m * 2, s * 0.24); ctx.fill();

  const g = ctx.createLinearGradient(0, y, 0, y + s);
  g.addColorStop(0, skin[0]);
  g.addColorStop(1, skin[1]);
  ctx.fillStyle = g;
  rr(x + m, y + m, s - m * 2, s - m * 2, s * 0.24); ctx.fill();
  ctx.strokeStyle = skin[2];
  ctx.lineWidth = Math.max(2, s * 0.045);
  rr(x + m, y + m, s - m * 2, s - m * 2, s * 0.24); ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,.32)';
  rr(x + s * 0.16, y + s * 0.1, s * 0.68, s * 0.18, s * 0.09); ctx.fill();

  // Icon, nudged by a working bob so the floor feels alive.
  const bob = st.working ? Math.sin(now * 0.008 + st.pad) * s * 0.03 : 0;
  ctx.font = `${Math.round(s * 0.34)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(STATIONS[st.type].icon, x + s / 2, y + s * 0.46 + bob);

  // Progress ring under the icon.
  const t = st.working ? (st.timer / stationTime(st.type, st.level)) : 0;
  const bw = s * 0.62, bh = s * 0.1;
  const bx = x + (s - bw) / 2, by = y + s * 0.63;
  ctx.fillStyle = 'rgba(0,0,0,.22)';
  rr(bx, by, bw, bh, bh / 2); ctx.fill();
  if (t > 0) {
    ctx.fillStyle = COL.mint;
    rr(bx, by, Math.max(bh, bw * Math.min(1, t)), bh, bh / 2); ctx.fill();
  }

  // Output tray: what is waiting to be picked up.
  const cap = stationCap(st.level);
  const pw = s * 0.1, gap = s * 0.035;
  const total = cap * pw + (cap - 1) * gap;
  let px2 = x + (s - total) / 2;
  for (let i = 0; i < cap; i++) {
    ctx.fillStyle = i < st.out ? PRODUCTS[st.type].color : 'rgba(0,0,0,.16)';
    rr(px2, y + s * 0.79, pw, s * 0.075, s * 0.03); ctx.fill();
    px2 += pw + gap;
  }

  // Input badge for anything that consumes a part.
  if (st.type > 0) {
    const r = s * 0.13;
    const ix = x + s * 0.17, iy = y + s * 0.2;
    ctx.fillStyle = st.in > 0 ? '#fff' : 'rgba(255,255,255,.45)';
    ctx.beginPath(); ctx.arc(ix, iy, r, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = skin[2]; ctx.lineWidth = Math.max(1.2, s * 0.028); ctx.stroke();
    ctx.fillStyle = st.in > 0 ? COL.ink : '#b9ab93';
    ctx.font = `900 ${Math.round(s * 0.16)}px ${FONT}`;
    ctx.fillText(String(st.in), ix, iy + s * 0.005);
  }

  // Level chip.
  ctx.fillStyle = COL.cream;
  const lw = s * 0.34, lh = s * 0.19;
  rr(x + s - lw - s * 0.11, y + s * 0.1, lw, lh, lh / 2); ctx.fill();
  ctx.strokeStyle = skin[2]; ctx.lineWidth = Math.max(1.2, s * 0.025);
  rr(x + s - lw - s * 0.11, y + s * 0.1, lw, lh, lh / 2); ctx.stroke();
  ctx.fillStyle = COL.ink;
  ctx.font = `900 ${Math.round(s * 0.13)}px ${FONT}`;
  ctx.fillText('Lv ' + st.level, x + s - lw / 2 - s * 0.11, y + s * 0.2);

  // A star per doubling earned, so the machine wears its history.
  const stars = milestoneCount(st.level);
  if (stars > 0) {
    ctx.font = `${Math.round(s * 0.15)}px ${FONT}`;
    const shown = Math.min(stars, 4);
    for (let i = 0; i < shown; i++) {
      ctx.fillText('★', x + s * 0.2 + i * s * 0.14, y + s * 0.72);
    }
    if (stars > 4) {
      ctx.fillStyle = COL.ink;
      ctx.font = `900 ${Math.round(s * 0.13)}px ${FONT}`;
      ctx.fillText('+' + (stars - 4), x + s * 0.2 + 4 * s * 0.14, y + s * 0.72);
    }
  }

  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
}

/* ── bubbles (the main thing you tap) ──────────────────────── */
/* `cy` is the bubble's centre. Bubbles sit on their own station's bottom
   edge, inside the gap between rows, so they never reach into a neighbour. */
function bubble(cx, cy, label, sub, affordable, kind, ref, accent) {
  const h = Math.max(30, ss(0.62));
  ctx.font = `900 ${Math.round(h * 0.42)}px ${FONT}`;
  const tw = ctx.measureText(label).width;
  const w = Math.max(h * 2.1, tw + h * 1.15);
  const x = cx - w / 2, y = cy - h / 2;

  ctx.fillStyle = COL.shadow;
  rr(x, y + 4, w, h, h / 2); ctx.fill();
  ctx.fillStyle = affordable ? (accent || COL.mint) : '#cbbfa8';
  rr(x, y, w, h, h / 2); ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = Math.max(2, h * 0.08);
  rr(x, y, w, h, h / 2); ctx.stroke();

  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, y + h * (sub ? 0.42 : 0.52));
  if (sub) {
    ctx.font = `900 ${Math.round(h * 0.26)}px ${FONT}`;
    ctx.globalAlpha = 0.85;
    ctx.fillText(sub, cx, y + h * 0.76);
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';

  // Generous tap target — fingers are bigger than the art.
  HIT.push({ kind, ref, x: x - 6, y: y - 6, w: w + 12, h: h + 12, affordable });
}

function drawUpgradeBubble(st, now) {
  const p = PADS[st.pad];
  const plan = plannedBuy(st.pad);
  const can = plan.n > 0;
  // When nothing is affordable, still show what one level would cost.
  const n = can ? plan.n : 1;
  const cost = can ? plan.cost : stationCost(st.type, st.level);
  const target = st.level + n;
  const star = milestoneCount(target) > milestoneCount(st.level);
  const sub = n > 1 ? `×${n} → LV ${target}` : (star ? '★ 2× SPEED' : 'LV ' + target);
  const lift = can ? Math.sin(now * 0.005 + st.pad) * 2 : 0;
  bubble(sx(p.x + ST_SIZE / 2), sy(p.y + ST_SIZE) + lift,
    money(cost), sub, can, 'upgrade', st.pad, star ? COL.gold : null);
}

function drawBuildBubble(i, now) {
  const p = PADS[i];
  const can = World.money >= padCost(i);
  const lift = can ? Math.sin(now * 0.005 + i) * 2 : 0;
  bubble(sx(p.x + ST_SIZE / 2), sy(p.y + ST_SIZE) + lift,
    money(padCost(i)), 'BUILD ' + STATIONS[p.type].name.toUpperCase(), can, 'build', i, COL.gold);
}

/* ── cash piles ────────────────────────────────────────────── */
function drawCash(now) {
  for (let i = 0; i < World.cash.length; i++) {
    const c = World.cash[i];
    const r = ss(0.34) * (0.6 + 0.4 * c.pop);
    const bobY = Math.sin(now * 0.005 + i) * 3;
    const x = sx(c.x), y = sy(c.y) + bobY;

    ctx.fillStyle = COL.shadow;
    ctx.beginPath(); ctx.ellipse(x, y + r * 0.9, r * 0.85, r * 0.32, 0, 0, 6.2832); ctx.fill();

    // A little stack of notes with a coin on top.
    ctx.fillStyle = '#6fcf97';
    rr(x - r * 0.9, y - r * 0.15, r * 1.8, r * 0.75, r * 0.2); ctx.fill();
    ctx.strokeStyle = '#3f9e6b'; ctx.lineWidth = Math.max(1.5, r * 0.14);
    rr(x - r * 0.9, y - r * 0.15, r * 1.8, r * 0.75, r * 0.2); ctx.stroke();

    ctx.fillStyle = COL.gold;
    ctx.beginPath(); ctx.arc(x, y - r * 0.35, r * 0.55, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = COL.goldDark; ctx.lineWidth = Math.max(1.5, r * 0.14);
    ctx.stroke();
    ctx.fillStyle = '#8a6208';
    ctx.font = `900 ${Math.round(r * 0.6)}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$', x, y - r * 0.33);
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';

    const pad = ss(0.28);
    HIT.push({ kind: 'cash', ref: i, x: x - r - pad, y: y - r - pad, w: (r + pad) * 2, h: (r + pad) * 2, affordable: true });
  }
}

/* ── workers ───────────────────────────────────────────────── */
function drawWorker(w, now) {
  const x = sx(w.x), y = sy(w.y);
  const s = ss(0.78);
  const moving = w.job !== null;
  const bob = moving ? Math.abs(Math.sin(w.bob)) * s * 0.09 : Math.sin(now * 0.003) * s * 0.03;

  ctx.fillStyle = COL.shadow;
  ctx.beginPath(); ctx.ellipse(x, y + s * 0.42, s * 0.36, s * 0.14, 0, 0, 6.2832); ctx.fill();

  // Legs
  ctx.strokeStyle = '#3f4a5c';
  ctx.lineWidth = Math.max(2, s * 0.13);
  ctx.lineCap = 'round';
  const swing = moving ? Math.sin(w.bob) * s * 0.16 : 0;
  ctx.beginPath();
  ctx.moveTo(x - s * 0.12, y + s * 0.16 - bob);
  ctx.lineTo(x - s * 0.12 + swing, y + s * 0.38);
  ctx.moveTo(x + s * 0.12, y + s * 0.16 - bob);
  ctx.lineTo(x + s * 0.12 - swing, y + s * 0.38);
  ctx.stroke();

  // Body
  ctx.fillStyle = '#4a8fd6';
  rr(x - s * 0.28, y - s * 0.18 - bob, s * 0.56, s * 0.42, s * 0.16); ctx.fill();
  ctx.strokeStyle = '#2e639c'; ctx.lineWidth = Math.max(1.5, s * 0.07);
  rr(x - s * 0.28, y - s * 0.18 - bob, s * 0.56, s * 0.42, s * 0.16); ctx.stroke();

  // Head + hard hat
  const hy = y - s * 0.42 - bob;
  ctx.fillStyle = '#ffd9b0';
  ctx.beginPath(); ctx.arc(x, hy, s * 0.24, 0, 6.2832); ctx.fill();
  ctx.strokeStyle = '#d9a878'; ctx.lineWidth = Math.max(1.4, s * 0.06); ctx.stroke();
  ctx.fillStyle = COL.gold;
  ctx.beginPath();
  ctx.arc(x, hy - s * 0.03, s * 0.26, Math.PI, 0);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = COL.gold;
  rr(x - s * 0.32, hy - s * 0.06, s * 0.64, s * 0.1, s * 0.05); ctx.fill();
  ctx.strokeStyle = COL.goldDark; ctx.lineWidth = Math.max(1.2, s * 0.05);
  ctx.beginPath();
  ctx.arc(x, hy - s * 0.03, s * 0.26, Math.PI, 0);
  ctx.stroke();

  // Eyes look the way they walk.
  ctx.fillStyle = '#3a3226';
  ctx.beginPath(); ctx.arc(x + w.face * s * 0.07 - s * 0.05, hy + s * 0.06, s * 0.035, 0, 6.2832); ctx.fill();
  ctx.beginPath(); ctx.arc(x + w.face * s * 0.07 + s * 0.06, hy + s * 0.06, s * 0.035, 0, 6.2832); ctx.fill();

  if (w.carry >= 0) {
    // Stack what they are hauling, so a loaded worker reads at a glance.
    for (let i = 0; i < Math.min(w.carryN, 4); i++) {
      drawProduct(x, y - s * 0.85 - bob - i * s * 0.22, s * 0.26, w.carry);
    }
  }
  ctx.lineCap = 'butt';
}

/* ── products ──────────────────────────────────────────────── */
function drawProduct(cx, cy, r, id) {
  const P = PRODUCTS[id];
  ctx.fillStyle = COL.shadow;
  ctx.beginPath(); ctx.ellipse(cx, cy + r * 0.9, r * 0.9, r * 0.35, 0, 0, 6.2832); ctx.fill();

  ctx.fillStyle = P.color;
  ctx.strokeStyle = P.line;
  ctx.lineWidth = Math.max(1.2, r * 0.26);
  ctx.lineJoin = 'round';

  if (id === 0) {
    ctx.beginPath();
    ctx.moveTo(cx - r, cy - r * 0.4);
    ctx.lineTo(cx - r * 0.25, cy - r);
    ctx.lineTo(cx + r * 0.95, cy - r * 0.3);
    ctx.lineTo(cx + r * 0.6, cy + r * 0.85);
    ctx.lineTo(cx - r * 0.7, cy + r * 0.7);
    ctx.closePath();
  } else if (id === 1) {
    ctx.beginPath();
    ctx.moveTo(cx - r, cy + r * 0.55);
    ctx.lineTo(cx - r * 0.62, cy - r * 0.55);
    ctx.lineTo(cx + r, cy - r * 0.55);
    ctx.lineTo(cx + r * 0.62, cy + r * 0.55);
    ctx.closePath();
  } else if (id === 2) {
    rr(cx - r, cy - r * 0.5, r * 2, r, r * 0.3);
  } else {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * 6.2832;
      ctx.lineTo(cx + Math.cos(a) * r * 1.05, cy + Math.sin(a) * r * 1.05);
    }
    ctx.closePath();
  }
  ctx.fill(); ctx.stroke();

  if (id === 3) {
    ctx.fillStyle = P.line;
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.34, 0, 6.2832); ctx.fill();
    return;
  }
  ctx.fillStyle = P.hi;
  ctx.globalAlpha = 0.9;
  rr(cx - r * 0.5, cy - r * 0.42, r * 0.7, r * 0.22, r * 0.11);
  ctx.fill();
  ctx.globalAlpha = 1;
}
