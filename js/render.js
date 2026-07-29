/* ──────────────────────────────────────────────────────────
   Factory Forge — canvas renderer
   Bright, chunky, toy-factory look: rounded blocks, fat
   outlines, soft drop shadows, candy colours.
   ────────────────────────────────────────────────────────── */

const TILE = 48;

const Cam = { x: 0, y: 0, zoom: 1, minZoom: 0.35, maxZoom: 2.6, shake: 0 };

const canvas = document.getElementById('view');
const ctx    = canvas.getContext('2d');
let   VW = 0, VH = 0;

const COL = {
  outside:   '#c9bda2',
  floorA:    '#f6e7c6',
  floorB:    '#efdcb5',
  lockA:     '#b3a68b',
  lockB:     '#aa9d82',
  grid:      'rgba(122,96,60,.10)',
  shadow:    'rgba(88,66,44,.26)',

  /* The belt runs dark so bright cargo reads against it. */
  beltTop:   '#6b7787',
  beltBot:   '#4d5666',
  chev:      '#f2f6fb',
  beltLine:  '#333b48',

  gold:      '#ffc93c',
  goldDark:  '#d99614',
  coral:     '#ff6f59',
  mint:      '#3ecfa0',
  sky:       '#56c8f0',
  ink:       '#4a3826',
  white:     '#ffffff',
};

/* Palette per machine: [top, bottom, outline]. */
const SKIN = {
  miner:     ['#a8bcd6', '#6d84a5', '#41536e'],
  smelter:   ['#ffa268', '#ef6b3a', '#a83f1c'],
  press:     ['#b0a3f2', '#7f6ad8', '#54459b'],
  assembler: ['#68e0b6', '#33b389', '#1f7a5c'],
  box:       ['#e6bd82', '#c08e4e', '#8a5f2c'],
};

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  VW = window.innerWidth;
  VH = window.innerHeight;
  canvas.width  = Math.round(VW * dpr);
  canvas.height = Math.round(VH * dpr);
  canvas.style.width  = VW + 'px';
  canvas.style.height = VH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* Hand-rolled rounded rect — avoids relying on ctx.roundRect on older Safari. */
function rr(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y,     x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x,     y + h, r);
  ctx.arcTo(x,     y + h, x,     y,     r);
  ctx.arcTo(x,     y,     x + w, y,     r);
  ctx.closePath();
}

/* ── camera ────────────────────────────────────────────────── */
let shakeX = 0, shakeY = 0;

const worldToScreenX = wx => (wx - Cam.x) * Cam.zoom + VW / 2 + shakeX;
const worldToScreenY = wy => (wy - Cam.y) * Cam.zoom + VH / 2 + shakeY;
const screenToWorldX = sx => (sx - shakeX - VW / 2) / Cam.zoom + Cam.x;
const screenToWorldY = sy => (sy - shakeY - VH / 2) / Cam.zoom + Cam.y;

const screenToTile = (sx, sy) => ({
  x: Math.floor(screenToWorldX(sx) / TILE),
  y: Math.floor(screenToWorldY(sy) / TILE),
});

function centerOn(tx, ty) {
  Cam.x = (tx + 0.5) * TILE;
  Cam.y = (ty + 0.5) * TILE;
}

function clampCamera() {
  const pad = 8 * TILE;
  Cam.x = Math.max(-pad, Math.min(MAP_W * TILE + pad, Cam.x));
  Cam.y = Math.max(-pad, Math.min(MAP_H * TILE + pad, Cam.y));
  Cam.zoom = Math.max(Cam.minZoom, Math.min(Cam.maxZoom, Cam.zoom));
}

/* ── particles ─────────────────────────────────────────────── */
const MAX_PARTICLES = 260;
const parts = [];

function spawn(wx, wy, o) {
  if (parts.length >= MAX_PARTICLES) parts.shift();
  parts.push({
    x: wx, y: wy,
    vx: o.vx || 0, vy: o.vy || 0,
    life: 0, max: o.max || 0.6,
    r: o.r || 3,
    color: o.color || '#fff',
    grav: o.grav ?? 0,
    kind: o.kind || 'dot',
    spin: o.spin || 0,
    rot: o.rot || 0,
  });
}

/* Sparks when a machine finishes an item. */
function burst(tx, ty, color, n = 6, speed = 60) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.2832 + Math.random() * 0.7;
    spawn((tx + 0.5) * TILE, (ty + 0.5) * TILE, {
      vx: Math.cos(a) * speed * (0.5 + Math.random()),
      vy: Math.sin(a) * speed * (0.5 + Math.random()) - 20,
      r: 2 + Math.random() * 2.4,
      color, max: 0.4 + Math.random() * 0.35, grav: 190,
    });
  }
}

/* Coins arcing up out of the storage boxes when you cash out. */
function coinBurst(tx, ty, n = 10) {
  for (let i = 0; i < n; i++) {
    spawn((tx + 0.5) * TILE, (ty + 0.5) * TILE, {
      vx: (Math.random() - 0.5) * 150,
      vy: -110 - Math.random() * 130,
      r: 5 + Math.random() * 3,
      kind: 'coin', max: 0.9 + Math.random() * 0.4, grav: 340,
      spin: (Math.random() - 0.5) * 14,
    });
  }
}

const CONFETTI = ['#ffc93c', '#ff6f59', '#3ecfa0', '#56c8f0', '#9b7fe8', '#ffffff'];
function confetti(tx, ty, n = 26) {
  for (let i = 0; i < n; i++) {
    spawn((tx + 0.5) * TILE, (ty + 0.5) * TILE, {
      vx: (Math.random() - 0.5) * 300,
      vy: -150 - Math.random() * 190,
      r: 4 + Math.random() * 3.5,
      color: CONFETTI[i % CONFETTI.length],
      kind: 'confetti', max: 1.2 + Math.random() * 0.6, grav: 300,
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
    const x = worldToScreenX(p.x), y = worldToScreenY(p.y);
    const r = p.r * Cam.zoom;
    ctx.globalAlpha = t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1;

    if (p.kind === 'coin') {
      // Squash on the spin axis so the coin reads as a spinning disc.
      const sq = Math.abs(Math.cos(p.rot));
      ctx.fillStyle = COL.goldDark;
      ctx.beginPath();
      ctx.ellipse(x, y, Math.max(1, r * sq), r, 0, 0, 6.2832);
      ctx.fill();
      ctx.fillStyle = COL.gold;
      ctx.beginPath();
      ctx.ellipse(x, y, Math.max(0.6, r * sq * 0.68), r * 0.68, 0, 0, 6.2832);
      ctx.fill();
    } else if (p.kind === 'confetti') {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-r, -r * 0.55, r * 2, r * 1.1);
      ctx.restore();
    } else {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 6.2832);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/* ── floating text ─────────────────────────────────────────── */
const pops = [];
function addPop(text, tx, ty, color, big) {
  pops.push({
    text, x: (tx + 0.5) * TILE, y: (ty + 0.4) * TILE,
    born: performance.now(), color: color || COL.gold, big: !!big,
  });
  if (pops.length > 24) pops.shift();
}

function drawPops(now) {
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i];
    const life = p.big ? 1600 : 1100;
    const t = (now - p.born) / life;
    if (t >= 1) { pops.splice(i, 1); continue; }
    // Overshoot then settle, so cash feels like it lands.
    const scale = t < 0.18 ? 0.6 + (t / 0.18) * 0.55 : 1.15 - Math.min(1, (t - 0.18) / 0.2) * 0.15;
    const size = (p.big ? 28 : 16) * Math.max(0.85, Math.min(1.5, Cam.zoom)) * scale;
    ctx.globalAlpha = t > 0.6 ? 1 - (t - 0.6) / 0.4 : 1;
    ctx.font = `900 ${Math.round(size)}px ${FONT}`;
    const sx = worldToScreenX(p.x), sy = worldToScreenY(p.y) - t * (p.big ? 72 : 44);
    ctx.lineWidth = size * 0.3;
    ctx.strokeStyle = '#fff';
    ctx.strokeText(p.text, sx, sy);
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, sx, sy);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'start';
}

const FONT = 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif';

/* ── main draw ─────────────────────────────────────────────── */
function draw(now, ghost) {
  const s = Cam.zoom * TILE;

  ctx.fillStyle = COL.outside;
  ctx.fillRect(0, 0, VW, VH);

  const x0 = Math.max(0, Math.floor(screenToWorldX(0) / TILE) - 1);
  const y0 = Math.max(0, Math.floor(screenToWorldY(0) / TILE) - 1);
  const x1 = Math.min(MAP_W - 1, Math.floor(screenToWorldX(VW) / TILE) + 1);
  const y1 = Math.min(MAP_H - 1, Math.floor(screenToWorldY(VH) / TILE) + 1);

  drawGround(x0, y0, x1, y1, s, now);
  drawZoneEdges(s, now);

  for (const b of World.buildings) {
    if (!isBelt(b) || cull(b, x0, y0, x1, y1)) continue;
    drawBelt(b, s, now);
  }
  for (const b of World.buildings) {
    if (isBelt(b) || cull(b, x0, y0, x1, y1)) continue;
    if (b.type === 'miner') drawMiner(b, s, now);
    else if (b.type === 'box') drawBox(b, s, now);
    else drawProcessor(b, s, now);
  }
  for (const b of World.buildings) {
    if (!isBelt(b) || !b.items.length || cull(b, x0, y0, x1, y1)) continue;
    drawBeltItems(b, s);
  }

  drawParticles();
  if (ghost) drawGhost(ghost, s, now);
  drawPops(now);
}

const cull = (b, x0, y0, x1, y1) => b.x < x0 - 1 || b.x > x1 + 1 || b.y < y0 - 1 || b.y > y1 + 1;

function drawGround(x0, y0, x1, y1, s, now) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = worldToScreenX(x * TILE);
      const py = worldToScreenY(y * TILE);
      const checker = (x + y) & 1;
      const locked = zoneOf(x, y) > World.zone;
      const o = World.ore[idx(x, y)];

      if (locked) {
        ctx.fillStyle = checker ? COL.lockA : COL.lockB;
        ctx.fillRect(px, py, s + 1, s + 1);
        continue;
      }

      if (o) {
        const B = BASES[World.oreBase[idx(x, y)]];
        ctx.fillStyle = B.ground;
        ctx.fillRect(px, py, s + 1, s + 1);
        if (checker) {
          ctx.fillStyle = 'rgba(0,0,0,.05)';
          ctx.fillRect(px, py, s + 1, s + 1);
        }
        if (s > 15) drawRocks(px, py, s, o, B, x, y, now);
      } else {
        ctx.fillStyle = checker ? COL.floorA : COL.floorB;
        ctx.fillRect(px, py, s + 1, s + 1);
      }
    }
  }

  if (s > 26) {
    ctx.strokeStyle = COL.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = x0; x <= x1 + 1; x++) {
      const px = Math.round(worldToScreenX(x * TILE)) + 0.5;
      ctx.moveTo(px, worldToScreenY(y0 * TILE));
      ctx.lineTo(px, worldToScreenY((y1 + 1) * TILE));
    }
    for (let y = y0; y <= y1 + 1; y++) {
      const py = Math.round(worldToScreenY(y * TILE)) + 0.5;
      ctx.moveTo(worldToScreenX(x0 * TILE), py);
      ctx.lineTo(worldToScreenX((x1 + 1) * TILE), py);
    }
    ctx.stroke();
  }
}

/* An irregular hexagon — perfect circles read as bubbles, not rock. */
function rockPath(cx, cy, r, sx, sy) {
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * 6.2832 + hash2(sx, sy + k, 5) * 0.35;
    const rad = r * (0.74 + hash2(sx + k, sy, 31) * 0.46);
    const x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad;
    if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

/* Chunky boulders sitting on the deposit — richer tiles get more of them. */
function drawRocks(px, py, s, rich, B, x, y, now) {
  const n = rich;                      // 1 boulder on thin ore, 3 on the richest
  ctx.lineWidth = Math.max(1, s * 0.04);
  ctx.strokeStyle = B.line;
  ctx.lineJoin = 'round';
  for (let i = 0; i < n; i++) {
    const hx = 0.22 + hash2(x * 5 + i, y * 5, 99) * 0.56;
    const hy = 0.22 + hash2(x * 5, y * 5 + i, 77) * 0.56;
    const r  = s * (0.085 + hash2(x + i, y, 13) * 0.055);
    const cx = px + hx * s, cy = py + hy * s;
    const sx = x * 7 + i, sy = y * 7 + i;

    ctx.fillStyle = COL.shadow;
    rockPath(cx + r * 0.14, cy + r * 0.28, r, sx, sy);
    ctx.fill();

    ctx.fillStyle = B.rock;
    rockPath(cx, cy, r, sx, sy);
    ctx.fill();
    ctx.stroke();

    // A flat facet catching the light, rather than a round gloss dot.
    ctx.fillStyle = 'rgba(255,255,255,.45)';
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.52, cy - r * 0.2);
    ctx.lineTo(cx - r * 0.1, cy - r * 0.62);
    ctx.lineTo(cx + r * 0.3, cy - r * 0.24);
    ctx.lineTo(cx - r * 0.2, cy - r * 0.02);
    ctx.closePath();
    ctx.fill();
  }
  // A gentle twinkle marks the richest tiles without being noisy.
  if (rich === 3 && s > 24) {
    const tw = 0.5 + 0.5 * Math.sin(now * 0.003 + x * 1.3 + y * 0.7);
    ctx.globalAlpha = tw * 0.5;
    ctx.fillStyle = '#fff';
    const cx = px + s * 0.72, cy = py + s * 0.26, r = s * 0.055;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 2);
    ctx.quadraticCurveTo(cx, cy, cx + r * 2, cy);
    ctx.quadraticCurveTo(cx, cy, cx, cy + r * 2);
    ctx.quadraticCurveTo(cx, cy, cx - r * 2, cy);
    ctx.quadraticCurveTo(cx, cy, cx, cy - r * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

/* Dashed ring around the next zone to buy, with its price on a tag. */
function drawZoneEdges(s, now) {
  for (let z = 0; z < ZONES.length - 1; z++) {
    const next = z + 1;
    if (next < World.zone + 1) continue;
    const isFrontier = next === World.zone + 1;
    const r = ZONES[z].radius;
    const x = worldToScreenX((CENTER.x - r) * TILE);
    const y = worldToScreenY((CENTER.y - r) * TILE);
    const w = r * 2 * TILE * Cam.zoom;

    ctx.save();
    ctx.strokeStyle = isFrontier ? COL.gold : 'rgba(120,104,78,.45)';
    ctx.lineWidth = isFrontier ? 5 : 2.5;
    ctx.lineCap = 'round';
    ctx.setLineDash([16, 13]);
    ctx.lineDashOffset = isFrontier ? -now * 0.022 : 0;
    ctx.strokeRect(x, y, w, w);
    ctx.restore();

    if (isFrontier && s > 12) {
      const zn = ZONES[next];
      const label = `🔒 ${BASES[zn.base].zone}  ${money(zn.cost)}  ·  Lv ${zn.level}`;
      const fs = Math.round(13 * Math.max(1, Cam.zoom));
      ctx.font = `900 ${fs}px ${FONT}`;
      ctx.textAlign = 'center';
      const tx = x + w / 2, ty = y - 12 * Cam.zoom;
      const pad = 13 * Cam.zoom;
      const tw = ctx.measureText(label).width;
      const h = 26 * Cam.zoom;

      ctx.fillStyle = COL.shadow;
      rr(tx - tw / 2 - pad, ty - h * 0.62 + 4, tw + pad * 2, h, h / 2); ctx.fill();
      ctx.fillStyle = '#fffaf0';
      rr(tx - tw / 2 - pad, ty - h * 0.62, tw + pad * 2, h, h / 2); ctx.fill();
      ctx.strokeStyle = COL.gold;
      ctx.lineWidth = 3;
      rr(tx - tw / 2 - pad, ty - h * 0.62, tw + pad * 2, h, h / 2); ctx.stroke();
      ctx.fillStyle = COL.ink;
      ctx.textBaseline = 'middle';
      ctx.fillText(label, tx, ty + h * 0.13);
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'start';
    }
  }
}

/* ── belts ─────────────────────────────────────────────────── */
function drawBelt(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  const fast = b.type === 'fastbelt';
  const horiz = b.dir === 0 || b.dir === 2;
  const inset = s * 0.06;

  ctx.fillStyle = COL.shadow;
  ctx.fillRect(px, py + inset * 1.4, s + 1, s + 1);

  const g = ctx.createLinearGradient(0, py, 0, py + s);
  g.addColorStop(0, fast ? '#8fd8ef' : COL.beltTop);
  g.addColorStop(1, fast ? '#4aa9c8' : COL.beltBot);
  ctx.fillStyle = g;
  ctx.fillRect(px, py, s + 1, s + 1);

  // Rails along the sides of travel.
  ctx.fillStyle = fast ? '#2b7f9c' : COL.beltLine;
  if (horiz) {
    ctx.fillRect(px, py, s + 1, s * 0.1);
    ctx.fillRect(px, py + s * 0.9, s + 1, s * 0.1);
  } else {
    ctx.fillRect(px, py, s * 0.1, s + 1);
    ctx.fillRect(px + s * 0.9, py, s * 0.1, s + 1);
  }

  if (s < 17) return;

  const d = DIRS[b.dir];
  const speed = TYPES[b.type].speed * upEffect('motor');
  const scroll = (now * speed * 0.0006) % 1;
  ctx.strokeStyle = COL.chev;
  ctx.lineWidth = Math.max(1.5, s * 0.085);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let k = 0; k < 2; k++) {
    const t = (scroll + k * 0.5) % 1;
    const cx = px + s * 0.5 + d.x * (t - 0.5) * s;
    const cy = py + s * 0.5 + d.y * (t - 0.5) * s;
    const w  = s * 0.16;
    ctx.globalAlpha = 0.4 + 0.5 * Math.sin(t * Math.PI);
    ctx.beginPath();
    if (horiz) {
      ctx.moveTo(cx - d.x * w, cy - w);
      ctx.lineTo(cx + d.x * w, cy);
      ctx.lineTo(cx - d.x * w, cy + w);
    } else {
      ctx.moveTo(cx - w, cy - d.y * w);
      ctx.lineTo(cx,     cy + d.y * w);
      ctx.lineTo(cx + w, cy - d.y * w);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.lineCap = 'butt';
}

function drawBeltItems(b, s) {
  const d = DIRS[b.dir];
  for (const it of b.items) {
    const cx = worldToScreenX((b.x + 0.5 + d.x * (it.pos - 0.5)) * TILE);
    const cy = worldToScreenY((b.y + 0.5 + d.y * (it.pos - 0.5)) * TILE);
    drawItem(cx, cy, s * 0.19, it.res);
  }
}

/* Each stage has its own silhouette so a belt is readable at a glance. */
function drawItem(cx, cy, r, res) {
  const B = BASES[itemBase(res)];
  const stage = itemStage(res);

  ctx.fillStyle = COL.shadow;
  ctx.beginPath();
  ctx.ellipse(cx, cy + r * 0.85, r * 0.95, r * 0.4, 0, 0, 6.2832);
  ctx.fill();

  ctx.fillStyle = B.color;
  ctx.strokeStyle = B.line;
  ctx.lineWidth = Math.max(1.2, r * 0.24);
  ctx.lineJoin = 'round';

  if (stage === 0) {
    ctx.beginPath();
    ctx.moveTo(cx - r, cy - r * 0.42);
    ctx.lineTo(cx - r * 0.25, cy - r);
    ctx.lineTo(cx + r * 0.95, cy - r * 0.3);
    ctx.lineTo(cx + r * 0.6, cy + r * 0.85);
    ctx.lineTo(cx - r * 0.7, cy + r * 0.7);
    ctx.closePath();
  } else if (stage === 1) {
    ctx.beginPath();
    ctx.moveTo(cx - r, cy + r * 0.55);
    ctx.lineTo(cx - r * 0.62, cy - r * 0.55);
    ctx.lineTo(cx + r, cy - r * 0.55);
    ctx.lineTo(cx + r * 0.62, cy + r * 0.55);
    ctx.closePath();
  } else if (stage === 2) {
    rr(cx - r, cy - r * 0.5, r * 2, r, r * 0.3);
  } else {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * 6.2832;
      ctx.lineTo(cx + Math.cos(a) * r * 1.05, cy + Math.sin(a) * r * 1.05);
    }
    ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();

  if (stage === 3) {
    ctx.fillStyle = B.line;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.34, 0, 6.2832);
    ctx.fill();
    return;
  }
  ctx.fillStyle = B.hi;
  ctx.globalAlpha = 0.9;
  rr(cx - r * 0.5, cy - r * 0.42, r * 0.7, r * 0.22, r * 0.11);
  ctx.fill();
  ctx.globalAlpha = 1;
}

/* ── machines ──────────────────────────────────────────────── */
/* Fat rounded block with a drop shadow, thick outline and gloss. */
function chunkBody(px, py, s, skin, glowColor) {
  const m = s * 0.05;
  const x = px + m, y = py + m, w = s - m * 2, h = s - m * 2;
  const rad = s * 0.24;

  ctx.fillStyle = COL.shadow;
  rr(x + s * 0.02, y + s * 0.08, w, h, rad); ctx.fill();

  if (glowColor) {
    ctx.save();
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = s * 0.4;
    ctx.fillStyle = glowColor;
    rr(x, y, w, h, rad); ctx.fill();
    ctx.restore();
  }

  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, skin[0]);
  g.addColorStop(1, skin[1]);
  ctx.fillStyle = g;
  rr(x, y, w, h, rad); ctx.fill();

  ctx.strokeStyle = skin[2];
  ctx.lineWidth = Math.max(1.5, s * 0.055);
  rr(x, y, w, h, rad); ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,.35)';
  rr(x + w * 0.14, y + h * 0.09, w * 0.72, h * 0.2, rad * 0.5); ctx.fill();
}

function statusLamp(px, py, s, ok) {
  const cx = px + s * 0.82, cy = py + s * 0.19, r = s * 0.075;
  ctx.fillStyle = ok ? COL.mint : COL.coral;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.2832); ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = Math.max(1, s * 0.03);
  ctx.stroke();
}

function outputNub(b, px, py, s) {
  const d = DIRS[b.dir];
  const w = s * 0.34, t = s * 0.11;
  ctx.fillStyle = COL.gold;
  ctx.strokeStyle = COL.goldDark;
  ctx.lineWidth = Math.max(1, s * 0.028);
  if (d.x) rr(d.x > 0 ? px + s - t * 1.4 : px + t * 0.4, py + (s - w) / 2, t, w, t * 0.4);
  else     rr(px + (s - w) / 2, d.y > 0 ? py + s - t * 1.4 : py + t * 0.4, w, t, t * 0.4);
  ctx.fill(); ctx.stroke();
}

function bufferPips(px, py, s, n, max, color) {
  const w = s * 0.115, gap = s * 0.035;
  const total = max * w + (max - 1) * gap;
  let x = px + (s - total) / 2;
  for (let i = 0; i < max; i++) {
    ctx.fillStyle = i < n ? color : 'rgba(0,0,0,.2)';
    rr(x, py + s * 0.82, w, s * 0.07, s * 0.03); ctx.fill();
    x += w + gap;
  }
}

function drawMiner(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  const B = BASES[baseAt(b.x, b.y)];
  chunkBody(px, py, s, SKIN.miner);

  const cx = px + s / 2, cy = py + s * 0.52;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(b.stalled ? 0 : now * 0.005);
  // White blades read against the steel body; the hub takes the material
  // colour so you can tell what a miner is digging at a glance.
  ctx.fillStyle = b.stalled ? '#ffd9d2' : '#ffffff';
  ctx.strokeStyle = b.stalled ? '#a8442f' : SKIN.miner[2];
  ctx.lineWidth = Math.max(1.2, s * 0.04);
  ctx.lineJoin = 'round';
  for (let i = 0; i < 3; i++) {
    ctx.rotate(2.094);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(s * 0.26, -s * 0.1);
    ctx.lineTo(s * 0.26, s * 0.1);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();

  ctx.fillStyle = b.stalled ? COL.coral : B.rock;
  ctx.strokeStyle = b.stalled ? '#a8442f' : B.line;
  ctx.lineWidth = Math.max(1.2, s * 0.04);
  ctx.beginPath(); ctx.arc(cx, cy, s * 0.11, 0, 6.2832);
  ctx.fill(); ctx.stroke();

  outputNub(b, px, py, s);
  if (s > 26) {
    statusLamp(px, py, s, !b.stalled);
    bufferPips(px, py, s, b.buffer, MINER_BUF, B.rock);
  }
}

function drawProcessor(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  const skin = SKIN[b.type];
  chunkBody(px, py, s, skin, b.working ? skin[0] : null);

  const cx = px + s / 2, cy = py + s * 0.54;

  if (b.type === 'smelter') {
    const heat = b.working ? 0.6 + 0.4 * Math.abs(Math.sin(now * 0.007)) : 0.25;
    ctx.fillStyle = '#5c2a10';
    rr(px + s * 0.26, py + s * 0.44, s * 0.48, s * 0.28, s * 0.09); ctx.fill();
    ctx.globalAlpha = heat;
    ctx.fillStyle = '#ffd97a';
    rr(px + s * 0.3, py + s * 0.48, s * 0.4, s * 0.2, s * 0.07); ctx.fill();
    ctx.globalAlpha = 1;
  } else if (b.type === 'press') {
    const t = b.working ? (b.timer / procTime(b.type)) : 0;
    const drop = Math.sin(t * Math.PI) * s * 0.14;
    ctx.fillStyle = '#3b2f66';
    rr(px + s * 0.24, py + s * 0.66, s * 0.52, s * 0.1, s * 0.04); ctx.fill();
    ctx.fillStyle = '#e8e2ff';
    ctx.strokeStyle = skin[2];
    ctx.lineWidth = Math.max(1.2, s * 0.035);
    rr(px + s * 0.29, py + s * 0.26 + drop, s * 0.42, s * 0.22, s * 0.06);
    ctx.fill(); ctx.stroke();
  } else {
    for (let i = 0; i < 2; i++) {
      ctx.save();
      ctx.translate(cx + (i ? s * 0.14 : -s * 0.14), cy + (i ? s * 0.07 : -s * 0.07));
      ctx.rotate((b.working ? now * 0.004 : 0) * (i ? -1 : 1));
      ctx.fillStyle = i ? '#d7fff0' : '#a8f0d6';
      ctx.strokeStyle = skin[2];
      ctx.lineWidth = Math.max(1.2, s * 0.032);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * 6.2832;
        const rad = s * (k % 2 ? 0.09 : 0.15);
        ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }
  }

  outputNub(b, px, py, s);
  if (s > 26) {
    statusLamp(px, py, s, !b.stalled);
    bufferPips(px, py, s, b.outCount, PROC_BUF,
      b.outRes >= 0 ? BASES[itemBase(b.outRes)].rock : 'rgba(255,255,255,.45)');
  }
}

function drawBox(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  chunkBody(px, py, s, SKIN.box);

  const p = s * 0.17;
  const cap = boxCap();
  const inner = s - p * 2;

  ctx.save();
  rr(px + p, py + p, inner, inner, s * 0.1);
  ctx.clip();
  ctx.fillStyle = '#7a5228';
  ctx.fillRect(px + p, py + p, inner, inner);

  // Contents stack from the bottom, one band per material held.
  let yb = py + p + inner;
  for (let i = 15; i >= 0; i--) {
    if (!b.store[i]) continue;
    const band = inner * Math.min(1, b.store[i] / cap);
    ctx.fillStyle = BASES[itemBase(i)].rock;
    ctx.fillRect(px + p, yb - band, inner, band);
    yb -= band;
  }
  ctx.restore();

  ctx.strokeStyle = b.total >= cap ? COL.coral : SKIN.box[2];
  ctx.lineWidth = Math.max(1.4, s * 0.045);
  rr(px + p, py + p, inner, inner, s * 0.1); ctx.stroke();

  if (b.total >= cap) {
    ctx.globalAlpha = 0.3 + 0.3 * Math.sin(now * 0.008);
    ctx.fillStyle = COL.coral;
    rr(px + p, py + p, inner, inner, s * 0.1); ctx.fill();
    ctx.globalAlpha = 1;
  }

  if (s > 26) {
    const label = fmt(b.total);
    ctx.font = `900 ${Math.round(s * 0.26)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s * 0.09;
    ctx.strokeStyle = '#fff';
    ctx.strokeText(label, px + s / 2, py + s / 2);
    ctx.fillStyle = COL.ink;
    ctx.fillText(label, px + s / 2, py + s / 2);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  }
}

/* ── ghost ─────────────────────────────────────────────────── */
function drawGhost(g, s, now) {
  const px = worldToScreenX(g.x * TILE);
  const py = worldToScreenY(g.y * TILE);
  const pulse = 0.55 + 0.2 * Math.sin(now * 0.006);
  const m = s * 0.05;

  ctx.globalAlpha = pulse;
  ctx.fillStyle = g.ok ? 'rgba(62,207,160,.4)' : 'rgba(255,111,89,.38)';
  rr(px + m, py + m, s - m * 2, s - m * 2, s * 0.24); ctx.fill();
  ctx.strokeStyle = g.ok ? '#26a37b' : '#d8442e';
  ctx.lineWidth = Math.max(2.5, s * 0.06);
  rr(px + m, py + m, s - m * 2, s - m * 2, s * 0.24); ctx.stroke();
  ctx.globalAlpha = 1;

  if (g.tool === 'erase' || !g.ok || !TYPES[g.tool] || !TYPES[g.tool].rot) return;

  const d = DIRS[g.dir];
  const cx = px + s / 2, cy = py + s / 2, r = s * 0.28;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = Math.max(2.5, s * 0.08);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - d.x * r, cy - d.y * r);
  ctx.lineTo(cx + d.x * r, cy + d.y * r);
  ctx.moveTo(cx + d.x * r, cy + d.y * r);
  ctx.lineTo(cx + d.x * r * 0.35 - d.y * r * 0.42, cy + d.y * r * 0.35 + d.x * r * 0.42);
  ctx.moveTo(cx + d.x * r, cy + d.y * r);
  ctx.lineTo(cx + d.x * r * 0.35 + d.y * r * 0.42, cy + d.y * r * 0.35 - d.x * r * 0.42);
  ctx.stroke();
  ctx.lineCap = 'butt';
}
