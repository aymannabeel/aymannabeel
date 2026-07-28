/* ──────────────────────────────────────────────────────────
   Factory Forge — canvas renderer
   ────────────────────────────────────────────────────────── */

const TILE = 48;                       // world units per tile (== px at zoom 1)

const Cam = { x: 0, y: 0, zoom: 1, minZoom: 0.45, maxZoom: 2.4 };

const canvas = document.getElementById('view');
const ctx    = canvas.getContext('2d');
let   VW = 0, VH = 0;                  // css pixel size of the viewport

const COL = {
  ground:   '#1b222c',
  groundAlt:'#1e2632',
  grid:     'rgba(255,255,255,.035)',
  ore1:     '#3d2c1e',
  ore2:     '#573920',
  ore3:     '#714825',
  oreDot:   '#c17e40',
  steel:    '#3c4757',
  steelHi:  '#55637a',
  steelLo:  '#28303c',
  belt:     '#2e3744',
  beltEdge: '#454f60',
  chev:     '#606d80',
  ore:      '#c07a42',
  oreHi:    '#e8a86a',
  gold:     '#ffc861',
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

/* ── coordinate helpers ────────────────────────────────────── */
const worldToScreenX = wx => (wx - Cam.x) * Cam.zoom + VW / 2;
const worldToScreenY = wy => (wy - Cam.y) * Cam.zoom + VH / 2;
const screenToWorldX = sx => (sx - VW / 2) / Cam.zoom + Cam.x;
const screenToWorldY = sy => (sy - VH / 2) / Cam.zoom + Cam.y;

function screenToTile(sx, sy) {
  return {
    x: Math.floor(screenToWorldX(sx) / TILE),
    y: Math.floor(screenToWorldY(sy) / TILE),
  };
}

function centerOn(tx, ty) {
  Cam.x = (tx + 0.5) * TILE;
  Cam.y = (ty + 0.5) * TILE;
}

function clampCamera() {
  const pad = 6 * TILE;
  Cam.x = Math.max(-pad, Math.min(MAP_W * TILE + pad, Cam.x));
  Cam.y = Math.max(-pad, Math.min(MAP_H * TILE + pad, Cam.y));
  Cam.zoom = Math.max(Cam.minZoom, Math.min(Cam.maxZoom, Cam.zoom));
}

/* ── main draw ─────────────────────────────────────────────── */
function draw(now, ghost) {
  const s = Cam.zoom * TILE;                       // tile size on screen

  ctx.fillStyle = COL.ground;
  ctx.fillRect(0, 0, VW, VH);

  // Visible tile window (+1 ring so partially-visible tiles still draw).
  const x0 = Math.max(0, Math.floor(screenToWorldX(0) / TILE) - 1);
  const y0 = Math.max(0, Math.floor(screenToWorldY(0) / TILE) - 1);
  const x1 = Math.min(MAP_W - 1, Math.floor(screenToWorldX(VW) / TILE) + 1);
  const y1 = Math.min(MAP_H - 1, Math.floor(screenToWorldY(VH) / TILE) + 1);

  drawGround(x0, y0, x1, y1, s);
  if (s > 22) drawGrid(x0, y0, x1, y1, s);
  drawBorder(s);

  // Buildings, painted belts-first so machines sit on top of them.
  for (const b of World.buildings) {
    if (b.type !== 'belt') continue;
    if (b.x < x0 - 1 || b.x > x1 + 1 || b.y < y0 - 1 || b.y > y1 + 1) continue;
    drawBelt(b, s, now);
  }
  for (const b of World.buildings) {
    if (b.type === 'belt') continue;
    if (b.x < x0 - 1 || b.x > x1 + 1 || b.y < y0 - 1 || b.y > y1 + 1) continue;
    if (b.type === 'miner') drawMiner(b, s, now);
    else drawBox(b, s);
  }
  // Ore rides above every belt so it is never hidden by a neighbour.
  for (const b of World.buildings) {
    if (b.type !== 'belt' || !b.items.length) continue;
    if (b.x < x0 - 1 || b.x > x1 + 1 || b.y < y0 - 1 || b.y > y1 + 1) continue;
    drawBeltItems(b, s);
  }

  if (ghost) drawGhost(ghost, s, now);
  drawPops(now);
}

function drawGround(x0, y0, x1, y1, s) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = worldToScreenX(x * TILE);
      const py = worldToScreenY(y * TILE);
      const o  = World.ore[idx(x, y)];

      ctx.fillStyle = o === 3 ? COL.ore3 : o === 2 ? COL.ore2 : o === 1 ? COL.ore1
                    : ((x + y) & 1) ? COL.groundAlt : COL.ground;
      ctx.fillRect(px, py, s + 1, s + 1);

      if (o && s > 16) {
        // Speckle the ore so patches read as a texture, not a flat block.
        ctx.fillStyle = COL.oreDot;
        const dots = o + 1;
        for (let i = 0; i < dots; i++) {
          const hx = hash2(x * 4 + i, y * 4, 99);
          const hy = hash2(x * 4, y * 4 + i, 77);
          const r  = s * (0.035 + hash2(x + i, y, 13) * 0.035);
          ctx.globalAlpha = 0.55;
          ctx.beginPath();
          ctx.arc(px + hx * s, py + hy * s, r, 0, 6.2832);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }
  }
}

function drawGrid(x0, y0, x1, y1, s) {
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

function drawBorder() {
  ctx.strokeStyle = 'rgba(255,200,97,.22)';
  ctx.lineWidth = 2;
  ctx.strokeRect(
    worldToScreenX(0), worldToScreenY(0),
    MAP_W * TILE * Cam.zoom, MAP_H * TILE * Cam.zoom,
  );
}

/* ── belts ─────────────────────────────────────────────────── */
function drawBelt(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);

  ctx.fillStyle = COL.belt;
  ctx.fillRect(px, py, s + 1, s + 1);

  ctx.strokeStyle = COL.beltEdge;
  ctx.lineWidth = Math.max(1, s * 0.045);
  // Rails run along the sides of the travel direction.
  const horiz = b.dir === 0 || b.dir === 2;
  ctx.beginPath();
  if (horiz) {
    ctx.moveTo(px, py + s * 0.14);          ctx.lineTo(px + s, py + s * 0.14);
    ctx.moveTo(px, py + s * 0.86);          ctx.lineTo(px + s, py + s * 0.86);
  } else {
    ctx.moveTo(px + s * 0.14, py);          ctx.lineTo(px + s * 0.14, py + s);
    ctx.moveTo(px + s * 0.86, py);          ctx.lineTo(px + s * 0.86, py + s);
  }
  ctx.stroke();

  if (s < 18) return;

  // Scrolling chevrons show travel direction and speed.
  const d = DIRS[b.dir];
  const scroll = (now * BELT_SPEED * 0.001) % 1;
  ctx.strokeStyle = COL.chev;
  ctx.lineWidth = Math.max(1, s * 0.07);
  ctx.lineCap = 'round';
  for (let k = 0; k < 2; k++) {
    const t = (scroll + k * 0.5) % 1;
    const cx = px + s * 0.5 + d.x * (t - 0.5) * s;
    const cy = py + s * 0.5 + d.y * (t - 0.5) * s;
    const w  = s * 0.17;
    ctx.globalAlpha = 0.35 + 0.35 * Math.sin(t * Math.PI);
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
  const r = s * 0.15;
  for (const it of b.items) {
    // pos 0..1 walks the item from the tile's entry edge to its exit edge.
    const t  = it.pos;
    const cx = worldToScreenX((b.x + 0.5 + d.x * (t - 0.5)) * TILE);
    const cy = worldToScreenY((b.y + 0.5 + d.y * (t - 0.5)) * TILE);
    drawOreChunk(cx, cy, r);
  }
}

function drawOreChunk(cx, cy, r) {
  ctx.fillStyle = COL.ore;
  ctx.beginPath();
  ctx.moveTo(cx - r, cy - r * 0.55);
  ctx.lineTo(cx - r * 0.25, cy - r);
  ctx.lineTo(cx + r,  cy - r * 0.35);
  ctx.lineTo(cx + r * 0.6, cy + r);
  ctx.lineTo(cx - r * 0.7, cy + r * 0.8);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = COL.oreHi;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.55, cy - r * 0.35);
  ctx.lineTo(cx - r * 0.1, cy - r * 0.7);
  ctx.lineTo(cx + r * 0.15, cy - r * 0.15);
  ctx.closePath();
  ctx.fill();
}

/* ── machines ──────────────────────────────────────────────── */
function machineBody(px, py, s, hue) {
  const p = s * 0.07;
  ctx.fillStyle = COL.steelLo;
  ctx.fillRect(px + p * 0.5, py + p * 0.5, s - p, s - p);
  ctx.fillStyle = hue;
  ctx.fillRect(px + p, py + p, s - p * 2.4, s - p * 2.4);
  ctx.fillStyle = COL.steelHi;
  ctx.fillRect(px + p, py + p, s - p * 2.4, s * 0.06);
}

function drawMiner(b, s, now) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  machineBody(px, py, s, COL.steel);

  const cx = px + s / 2, cy = py + s / 2;

  // Drill head: spins while producing, freezes red when output is blocked.
  const spin = b.stalled ? 0 : now * 0.004;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(spin);
  ctx.fillStyle = b.stalled ? '#7a4040' : '#8d6a3f';
  for (let i = 0; i < 3; i++) {
    ctx.rotate(2.094);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(s * 0.26, -s * 0.09);
    ctx.lineTo(s * 0.26, s * 0.09);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  ctx.fillStyle = b.stalled ? COL.bad : COL.gold;
  ctx.beginPath();
  ctx.arc(cx, cy, s * 0.1, 0, 6.2832);
  ctx.fill();

  drawOutputNub(b, px, py, s);

  // Buffer pips along the bottom edge.
  if (s > 26) {
    for (let i = 0; i < MINER_BUFFER; i++) {
      ctx.fillStyle = i < b.buffer ? COL.ore : 'rgba(255,255,255,.12)';
      ctx.fillRect(px + s * (0.22 + i * 0.2), py + s * 0.82, s * 0.13, s * 0.07);
    }
  }
}

function drawOutputNub(b, px, py, s) {
  const d = DIRS[b.dir];
  const w = s * 0.3, t = s * 0.13;
  ctx.fillStyle = COL.gold;
  ctx.globalAlpha = 0.85;
  if (d.x) {
    ctx.fillRect(d.x > 0 ? px + s - t : px, py + (s - w) / 2, t, w);
  } else {
    ctx.fillRect(px + (s - w) / 2, d.y > 0 ? py + s - t : py, w, t);
  }
  ctx.globalAlpha = 1;
}

function drawBox(b, s) {
  const px = worldToScreenX(b.x * TILE);
  const py = worldToScreenY(b.y * TILE);
  machineBody(px, py, s, '#4a3a28');

  const p = s * 0.16;
  const full = Math.min(1, b.count / BOX_CAP);

  // Contents fill the crate from the bottom up.
  ctx.fillStyle = '#2a2118';
  ctx.fillRect(px + p, py + p, s - p * 2, s - p * 2);
  if (full > 0) {
    const h = (s - p * 2) * full;
    ctx.fillStyle = COL.ore;
    ctx.fillRect(px + p, py + s - p - h, s - p * 2, h);
  }
  ctx.strokeStyle = '#6b5535';
  ctx.lineWidth = Math.max(1, s * 0.05);
  ctx.strokeRect(px + p, py + p, s - p * 2, s - p * 2);

  if (s > 26) {
    ctx.fillStyle = b.count >= BOX_CAP ? COL.bad : '#fff';
    ctx.font = `700 ${Math.round(s * 0.24)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(b.count), px + s / 2, py + s / 2);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  }
}

/* ── placement ghost ───────────────────────────────────────── */
function drawGhost(g, s, now) {
  const px = worldToScreenX(g.x * TILE);
  const py = worldToScreenY(g.y * TILE);
  const pulse = 0.5 + 0.22 * Math.sin(now * 0.006);

  ctx.globalAlpha = pulse;
  ctx.fillStyle   = g.ok ? 'rgba(82,217,138,.35)' : 'rgba(255,107,107,.32)';
  ctx.fillRect(px, py, s, s);
  ctx.strokeStyle = g.ok ? COL.good : COL.bad;
  ctx.lineWidth = Math.max(2, s * 0.05);
  ctx.strokeRect(px + 1, py + 1, s - 2, s - 2);
  ctx.globalAlpha = 1;

  if (g.tool === 'erase' || !g.ok) return;

  // Arrow showing which way the placed machine will face.
  if (TYPES[g.tool] && TYPES[g.tool].rot) {
    const d = DIRS[g.dir];
    const cx = px + s / 2, cy = py + s / 2, r = s * 0.3;
    ctx.strokeStyle = '#fff';
    ctx.globalAlpha = 0.8;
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
}

/* ── floating "+$" popups ──────────────────────────────────── */
const pops = [];

function addPop(text, tx, ty, color) {
  pops.push({ text, x: (tx + 0.5) * TILE, y: (ty + 0.4) * TILE, born: performance.now(), color });
}

function drawPops(now) {
  ctx.textAlign = 'center';
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i];
    const t = (now - p.born) / 1100;
    if (t >= 1) { pops.splice(i, 1); continue; }
    ctx.globalAlpha = 1 - t * t;
    ctx.fillStyle = p.color || COL.gold;
    ctx.font = `800 ${Math.round(15 * Math.max(0.8, Cam.zoom))}px system-ui, sans-serif`;
    ctx.fillText(p.text, worldToScreenX(p.x), worldToScreenY(p.y) - t * 42);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'start';
}
