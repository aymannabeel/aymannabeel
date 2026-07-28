/* ──────────────────────────────────────────────────────────
   Factory Forge — canvas renderer
   ────────────────────────────────────────────────────────── */

const TILE = 48;

const Cam = { x: 0, y: 0, zoom: 1, minZoom: 0.35, maxZoom: 2.6, shake: 0 };

const canvas = document.getElementById('view');
const ctx    = canvas.getContext('2d');
let   VW = 0, VH = 0;

const COL = {
  void:     '#070a10',
  ground:   '#111823',
  groundAlt:'#141c28',
  grid:     'rgba(140,180,255,.05)',
  steel:    '#39455a',
  steelHi:  '#5c6c88',
  steelLo:  '#222b3a',
  belt:     '#232c3a',
  beltEdge: '#3c4859',
  chev:     '#66809e',
  crate:    '#4a3d2b',
  amber:    '#ffc861',
  cyan:     '#4ce0ff',
  bad:      '#ff6b6b',
  good:     '#52d98a',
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
const MAX_PARTICLES = 220;
const parts = [];

function spawn(wx, wy, opts) {
  if (parts.length >= MAX_PARTICLES) parts.shift();
  parts.push({
    x: wx, y: wy,
    vx: opts.vx || 0, vy: opts.vy || 0,
    life: 0, max: opts.max || 0.6,
    r: opts.r || 3,
    color: opts.color || '#fff',
    grav: opts.grav ?? 0,
    fade: opts.fade ?? true,
  });
}

/* A short burst of sparks — used when a machine finishes an item. */
function burst(tx, ty, color, n = 6, speed = 60) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.2832 + Math.random() * 0.7;
    spawn((tx + 0.5) * TILE, (ty + 0.5) * TILE, {
      vx: Math.cos(a) * speed * (0.5 + Math.random()),
      vy: Math.sin(a) * speed * (0.5 + Math.random()) - 20,
      r: 1.6 + Math.random() * 2,
      color, max: 0.4 + Math.random() * 0.35, grav: 150,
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
    ctx.globalAlpha = p.fade ? 1 - t * t : 1;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(worldToScreenX(p.x), worldToScreenY(p.y), p.r * Cam.zoom, 0, 6.2832);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ── floating text ─────────────────────────────────────────── */
const pops = [];
function addPop(text, tx, ty, color, big) {
  pops.push({
    text, x: (tx + 0.5) * TILE, y: (ty + 0.4) * TILE,
    born: performance.now(), color: color || COL.amber, big: !!big,
  });
  if (pops.length > 24) pops.shift();
}

function drawPops(now) {
  ctx.textAlign = 'center';
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i];
    const life = p.big ? 1600 : 1100;
    const t = (now - p.born) / life;
    if (t >= 1) { pops.splice(i, 1); continue; }
    const size = (p.big ? 26 : 15) * Math.max(0.85, Math.min(1.5, Cam.zoom));
    ctx.globalAlpha = 1 - t * t;
    ctx.font = `800 ${Math.round(size)}px system-ui, sans-serif`;
    ctx.lineWidth = size * 0.24;
    ctx.strokeStyle = 'rgba(0,0,0,.65)';
    ctx.lineJoin = 'round';
    const sx = worldToScreenX(p.x), sy = worldToScreenY(p.y) - t * (p.big ? 70 : 42);
    ctx.strokeText(p.text, sx, sy);
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, sx, sy);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'start';
}

/* ── main draw ─────────────────────────────────────────────── */
function draw(now, ghost) {
  const s = Cam.zoom * TILE;

  ctx.fillStyle = COL.void;
  ctx.fillRect(0, 0, VW, VH);

  const x0 = Math.max(0, Math.floor(screenToWorldX(0) / TILE) - 1);
  const y0 = Math.max(0, Math.floor(screenToWorldY(0) / TILE) - 1);
  const x1 = Math.min(MAP_W - 1, Math.floor(screenToWorldX(VW) / TILE) + 1);
  const y1 = Math.min(MAP_H - 1, Math.floor(screenToWorldY(VH) / TILE) + 1);

  drawGround(x0, y0, x1, y1, s, now);
  if (s > 24) drawGrid(x0, y0, x1, y1, s);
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
  drawVignette();
}

const cull = (b, x0, y0, x1, y1) => b.x < x0 - 1 || b.x > x1 + 1 || b.y < y0 - 1 || b.y > y1 + 1;

function drawGround(x0, y0, x1, y1, s, now) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = worldToScreenX(x * TILE);
      const py = worldToScreenY(y * TILE);
      const z = zoneOf(x, y);
      const locked = z > World.zone;
      const o = World.ore[idx(x, y)];

      if (locked) {
        ctx.fillStyle = ((x + y) & 1) ? '#0a0e15' : '#0c1119';
        ctx.fillRect(px, py, s + 1, s + 1);
        continue;
      }

      if (o) {
        const B = BASES[World.oreBase[idx(x, y)]];
        // Ore must read instantly — it is the one thing the player is hunting
        // for — so the tint is strong and scales with richness.
        ctx.fillStyle = COL.ground;
        ctx.fillRect(px, py, s + 1, s + 1);
        ctx.fillStyle = B.dust;
        ctx.globalAlpha = o === 3 ? 0.82 : o === 2 ? 0.62 : 0.42;
        ctx.fillRect(px, py, s + 1, s + 1);
        ctx.globalAlpha = 1;

        if (s > 16) {
          // Speckle so a patch reads as ore-bearing rock, not a flat colour.
          ctx.fillStyle = B.color;
          for (let i = 0; i < o + 1; i++) {
            const hx = hash2(x * 4 + i, y * 4, 99);
            const hy = hash2(x * 4, y * 4 + i, 77);
            const r  = s * (0.035 + hash2(x + i, y, 13) * 0.04);
            ctx.globalAlpha = 0.6;
            ctx.beginPath();
            ctx.arc(px + hx * s, py + hy * s, r, 0, 6.2832);
            ctx.fill();
          }
          // A slow glint keeps rich patches alive without costing much.
          if (o === 3 && s > 22) {
            const g = 0.12 + 0.12 * Math.sin(now * 0.002 + x * 0.7 + y * 1.1);
            ctx.globalAlpha = g;
            ctx.fillStyle = B.hi;
            ctx.fillRect(px, py, s + 1, s + 1);
          }
          ctx.globalAlpha = 1;
        }
      } else {
        ctx.fillStyle = ((x + y) & 1) ? COL.groundAlt : COL.ground;
        ctx.fillRect(px, py, s + 1, s + 1);
      }
    }
  }
}

function drawGrid(x0, y0, x1, y1) {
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

/* Neon ring around the frontier, with the price of the next zone on it. */
function drawZoneEdges(s, now) {
  for (let z = 0; z < ZONES.length - 1; z++) {
    const r = ZONES[z].radius;
    const x = worldToScreenX((CENTER.x - r) * TILE);
    const y = worldToScreenY((CENTER.y - r) * TILE);
    const w = r * 2 * TILE * Cam.zoom;
    const next = z + 1;
    const isFrontier = next === World.zone + 1;
    if (next < World.zone + 1) continue;                 // already owned

    ctx.save();
    ctx.strokeStyle = isFrontier ? COL.amber : 'rgba(120,140,170,.35)';
    ctx.lineWidth = isFrontier ? 3 : 1.5;
    ctx.setLineDash([14, 10]);
    ctx.lineDashOffset = isFrontier ? -now * 0.02 : 0;
    ctx.globalAlpha = isFrontier ? 0.55 + 0.2 * Math.sin(now * 0.004) : 0.4;
    ctx.strokeRect(x, y, w, w);
    ctx.restore();

    if (isFrontier && s > 12) {
      const zn = ZONES[next];
      const label = `🔒 ${BASES[zn.base].zone} · ${money(zn.cost)} · Lv ${zn.level}`;
      ctx.font = `700 ${Math.round(13 * Math.max(1, Cam.zoom))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      const tx = x + w / 2, ty = y - 10 * Cam.zoom;
      const pad = 10 * Cam.zoom;
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(8,11,17,.9)';
      ctx.beginPath();
      ctx.roundRect(tx - tw / 2 - pad, ty - 15 * Cam.zoom, tw + pad * 2, 22 * Cam.zoom, 999);
      ctx.fill();
      ctx.strokeStyle = COL.amber;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = COL.amber;
      ctx.fillText(label, tx, ty);
      ctx.textAlign = 'start';
    }
  }
}

/* ── belts ─────────────────────────────────────────────────── */
function drawBelt(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  const fast = b.type === 'fastbelt';

  ctx.fillStyle = COL.belt;
  ctx.fillRect(px, py, s + 1, s + 1);

  const horiz = b.dir === 0 || b.dir === 2;
  ctx.strokeStyle = fast ? 'rgba(76,224,255,.55)' : COL.beltEdge;
  ctx.lineWidth = Math.max(1, s * 0.05);
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(px, py + s * 0.14); ctx.lineTo(px + s, py + s * 0.14);
    ctx.moveTo(px, py + s * 0.86); ctx.lineTo(px + s, py + s * 0.86);
  } else {
    ctx.moveTo(px + s * 0.14, py); ctx.lineTo(px + s * 0.14, py + s);
    ctx.moveTo(px + s * 0.86, py); ctx.lineTo(px + s * 0.86, py + s);
  }
  ctx.stroke();

  if (s < 18) return;

  const d = DIRS[b.dir];
  const speed = TYPES[b.type].speed * upEffect('motor');
  const scroll = (now * speed * 0.0006) % 1;
  ctx.strokeStyle = fast ? COL.cyan : COL.chev;
  ctx.lineWidth = Math.max(1, s * 0.07);
  ctx.lineCap = 'round';
  for (let k = 0; k < 2; k++) {
    const t = (scroll + k * 0.5) % 1;
    const cx = px + s * 0.5 + d.x * (t - 0.5) * s;
    const cy = py + s * 0.5 + d.y * (t - 0.5) * s;
    const w  = s * 0.17;
    ctx.globalAlpha = (fast ? 0.5 : 0.32) + 0.35 * Math.sin(t * Math.PI);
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
    drawItem(cx, cy, s * 0.17, it.res);
  }
}

/* Each processing stage gets its own silhouette so a belt is readable at a glance. */
function drawItem(cx, cy, r, res) {
  const B = BASES[itemBase(res)];
  const stage = itemStage(res);

  // A faint halo lifts items off the belt without smearing into a grey blob.
  if (r > 4) {
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = B.hi;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.35, 0, 6.2832);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = B.color;
  if (stage === 0) {                       // rough chunk
    ctx.beginPath();
    ctx.moveTo(cx - r, cy - r * 0.5);
    ctx.lineTo(cx - r * 0.2, cy - r);
    ctx.lineTo(cx + r, cy - r * 0.3);
    ctx.lineTo(cx + r * 0.6, cy + r);
    ctx.lineTo(cx - r * 0.7, cy + r * 0.8);
    ctx.closePath();
    ctx.fill();
  } else if (stage === 1) {                // ingot
    ctx.beginPath();
    ctx.moveTo(cx - r, cy + r * 0.6);
    ctx.lineTo(cx - r * 0.6, cy - r * 0.6);
    ctx.lineTo(cx + r, cy - r * 0.6);
    ctx.lineTo(cx + r * 0.6, cy + r * 0.6);
    ctx.closePath();
    ctx.fill();
  } else if (stage === 2) {                // flat plate
    ctx.fillRect(cx - r, cy - r * 0.55, r * 2, r * 1.1);
  } else {                                 // component / gear
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * 6.2832;
      ctx.lineTo(cx + Math.cos(a) * r * 1.1, cy + Math.sin(a) * r * 1.1);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#0b0f16';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.38, 0, 6.2832);
    ctx.fill();
    return;
  }

  ctx.fillStyle = B.hi;
  ctx.globalAlpha = 0.8;
  ctx.fillRect(cx - r * 0.6, cy - r * 0.45, r * 0.8, r * 0.2);
  ctx.globalAlpha = 1;
}

/* ── machines ──────────────────────────────────────────────── */
function machineBody(px, py, s, hue, glow) {
  const p = s * 0.06;
  if (glow) {
    ctx.shadowColor = glow;
    ctx.shadowBlur = s * 0.35;
  }
  ctx.fillStyle = COL.steelLo;
  ctx.fillRect(px + p * 0.5, py + p * 0.5, s - p, s - p);
  ctx.shadowBlur = 0;

  const g = ctx.createLinearGradient(px, py, px, py + s);
  g.addColorStop(0, COL.steelHi);
  g.addColorStop(0.35, hue);
  g.addColorStop(1, COL.steelLo);
  ctx.fillStyle = g;
  ctx.fillRect(px + p, py + p, s - p * 2.2, s - p * 2.2);
}

function statusLamp(px, py, s, ok) {
  ctx.fillStyle = ok ? COL.good : COL.bad;
  ctx.shadowColor = ok ? COL.good : COL.bad;
  ctx.shadowBlur = s * 0.25;
  ctx.beginPath();
  ctx.arc(px + s * 0.83, py + s * 0.17, s * 0.055, 0, 6.2832);
  ctx.fill();
  ctx.shadowBlur = 0;
}

function outputNub(b, px, py, s) {
  const d = DIRS[b.dir];
  const w = s * 0.32, t = s * 0.12;
  ctx.fillStyle = COL.amber;
  ctx.globalAlpha = 0.9;
  if (d.x) ctx.fillRect(d.x > 0 ? px + s - t : px, py + (s - w) / 2, t, w);
  else     ctx.fillRect(px + (s - w) / 2, d.y > 0 ? py + s - t : py, w, t);
  ctx.globalAlpha = 1;
}

function drawMiner(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  const B = BASES[baseAt(b.x, b.y)];
  machineBody(px, py, s, COL.steel, b.stalled ? null : B.color);

  const cx = px + s / 2, cy = py + s / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(b.stalled ? 0 : now * 0.005);
  ctx.fillStyle = b.stalled ? '#7a4040' : B.color;
  for (let i = 0; i < 3; i++) {
    ctx.rotate(2.094);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(s * 0.27, -s * 0.09);
    ctx.lineTo(s * 0.27, s * 0.09);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  ctx.fillStyle = b.stalled ? COL.bad : B.hi;
  ctx.beginPath();
  ctx.arc(cx, cy, s * 0.1, 0, 6.2832);
  ctx.fill();

  outputNub(b, px, py, s);
  if (s > 26) {
    statusLamp(px, py, s, !b.stalled);
    bufferPips(px, py, s, b.buffer, MINER_BUF, B.color);
  }
}

function drawProcessor(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  const hot = b.type === 'smelter' ? '#c4562a' : b.type === 'press' ? '#3f5170' : '#3a6152';
  const lit = b.working;
  machineBody(px, py, s, hot, lit ? (b.type === 'smelter' ? '#ff8a3d' : COL.cyan) : null);

  const cx = px + s / 2, cy = py + s / 2;

  if (b.type === 'smelter') {
    // Furnace mouth brightens with the work cycle.
    const heat = lit ? 0.45 + 0.45 * Math.abs(Math.sin(now * 0.006)) : 0.12;
    ctx.globalAlpha = heat;
    ctx.fillStyle = '#ff9040';
    ctx.fillRect(px + s * 0.26, py + s * 0.42, s * 0.48, s * 0.3);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#1a1008';
    ctx.lineWidth = Math.max(1, s * 0.04);
    ctx.strokeRect(px + s * 0.26, py + s * 0.42, s * 0.48, s * 0.3);
  } else if (b.type === 'press') {
    // Ram slides down through the cycle.
    const t = lit ? (b.timer / procTime(b.type)) : 0;
    const drop = Math.sin(t * Math.PI) * s * 0.16;
    ctx.fillStyle = '#8fa4c4';
    ctx.fillRect(px + s * 0.28, py + s * 0.22 + drop, s * 0.44, s * 0.2);
    ctx.fillStyle = '#20293a';
    ctx.fillRect(px + s * 0.24, py + s * 0.66, s * 0.52, s * 0.1);
  } else {
    // Assembler: two counter-rotating gears.
    for (let i = 0; i < 2; i++) {
      ctx.save();
      ctx.translate(cx + (i ? s * 0.15 : -s * 0.15), cy + (i ? s * 0.08 : -s * 0.06));
      ctx.rotate((lit ? now * 0.004 : 0) * (i ? -1 : 1));
      ctx.fillStyle = i ? '#7fd7b6' : '#9fb6d8';
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * 6.2832;
        const rr = s * (k % 2 ? 0.1 : 0.15);
        ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  outputNub(b, px, py, s);
  if (s > 26) {
    statusLamp(px, py, s, !b.stalled);
    bufferPips(px, py, s, b.outCount, PROC_BUF,
      b.outRes >= 0 ? BASES[itemBase(b.outRes)].color : '#6b7688');
  }
}

function bufferPips(px, py, s, n, max, color) {
  for (let i = 0; i < max; i++) {
    ctx.fillStyle = i < n ? color : 'rgba(255,255,255,.1)';
    ctx.fillRect(px + s * (0.16 + i * 0.17), py + s * 0.84, s * 0.11, s * 0.06);
  }
}

function drawBox(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  machineBody(px, py, s, COL.crate);
  const p = s * 0.15;
  const cap = boxCap();

  ctx.fillStyle = '#1b2130';
  ctx.fillRect(px + p, py + p, s - p * 2, s - p * 2);

  // Contents stack up in bands, one per material held.
  let y = py + s - p;
  const h = (s - p * 2);
  for (let i = 15; i >= 0; i--) {
    if (!b.store[i]) continue;
    const band = h * (b.store[i] / cap);
    ctx.fillStyle = BASES[itemBase(i)].color;
    ctx.fillRect(px + p, y - band, s - p * 2, band);
    y -= band;
  }

  ctx.strokeStyle = b.total >= cap ? COL.bad : '#5b6a86';
  ctx.lineWidth = Math.max(1, s * 0.05);
  ctx.strokeRect(px + p, py + p, s - p * 2, s - p * 2);

  if (b.total >= cap) {
    ctx.globalAlpha = 0.25 + 0.25 * Math.sin(now * 0.008);
    ctx.fillStyle = COL.bad;
    ctx.fillRect(px + p, py + p, s - p * 2, s - p * 2);
    ctx.globalAlpha = 1;
  }

  if (s > 26) {
    ctx.fillStyle = '#fff';
    ctx.font = `800 ${Math.round(s * 0.23)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = s * 0.06;
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.lineJoin = 'round';
    ctx.strokeText(fmt(b.total), px + s / 2, py + s / 2);
    ctx.fillText(fmt(b.total), px + s / 2, py + s / 2);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  }
}

/* ── ghost ─────────────────────────────────────────────────── */
function drawGhost(g, s, now) {
  const px = worldToScreenX(g.x * TILE);
  const py = worldToScreenY(g.y * TILE);
  const pulse = 0.45 + 0.2 * Math.sin(now * 0.006);

  ctx.globalAlpha = pulse;
  ctx.fillStyle = g.ok ? 'rgba(82,217,138,.35)' : 'rgba(255,107,107,.3)';
  ctx.fillRect(px, py, s, s);
  ctx.strokeStyle = g.ok ? COL.good : COL.bad;
  ctx.lineWidth = Math.max(2, s * 0.05);
  ctx.strokeRect(px + 1, py + 1, s - 2, s - 2);
  ctx.globalAlpha = 1;

  if (g.tool === 'erase' || !g.ok || !TYPES[g.tool] || !TYPES[g.tool].rot) return;

  const d = DIRS[g.dir];
  const cx = px + s / 2, cy = py + s / 2, r = s * 0.3;
  ctx.strokeStyle = '#fff';
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = Math.max(2, s * 0.07);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - d.x * r, cy - d.y * r);
  ctx.lineTo(cx + d.x * r, cy + d.y * r);
  ctx.moveTo(cx + d.x * r, cy + d.y * r);
  ctx.lineTo(cx + d.x * r * 0.35 - d.y * r * 0.4, cy + d.y * r * 0.35 + d.x * r * 0.4);
  ctx.moveTo(cx + d.x * r, cy + d.y * r);
  ctx.lineTo(cx + d.x * r * 0.35 + d.y * r * 0.4, cy + d.y * r * 0.35 - d.x * r * 0.4);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineCap = 'butt';
}

/* Darkened corners keep attention on the middle of the factory. */
let vignette = null, vignetteFor = '';
function drawVignette() {
  const key = VW + 'x' + VH;
  if (vignetteFor !== key) {
    vignette = ctx.createRadialGradient(VW / 2, VH / 2, Math.min(VW, VH) * 0.35,
                                        VW / 2, VH / 2, Math.max(VW, VH) * 0.78);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,.5)');
    vignetteFor = key;
  }
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, VW, VH);
}
