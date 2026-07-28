/* ──────────────────────────────────────────────────────────
   Factory Forge — core simulation
   Phase 1: one resource, one miner, belts, storage, money.
   ────────────────────────────────────────────────────────── */

const MAP_W = 64;
const MAP_H = 64;

/* East, South, West, North — index is the `dir` stored on a building. */
const DIRS = [
  { x:  1, y:  0 },
  { x:  0, y:  1 },
  { x: -1, y:  0 },
  { x:  0, y: -1 },
];

const BELT_SPEED   = 1.7;   // tiles per second
const ITEM_GAP     = 0.30;  // minimum spacing between items on a belt
const MINE_TIME    = 1.1;   // seconds per ore
const MINER_BUFFER = 3;     // ore a miner holds before it stalls
const BOX_CAP      = 400;   // ore per storage box
const ORE_PRICE    = 6;

const TYPES = {
  miner: { name: 'Miner',   cost: 60, ore: true,  rot: true  },
  belt:  { name: 'Belt',    cost:  3, ore: false, rot: true  },
  box:   { name: 'Box',     cost: 30, ore: false, rot: false },
};

/* ── deterministic value noise ─────────────────────────────── */
function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 1013904223) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/* ── World ─────────────────────────────────────────────────── */
const World = {
  ore:       new Uint8Array(MAP_W * MAP_H),   // 0 = barren, 1..3 = ore richness
  grid:      new Array(MAP_W * MAP_H).fill(null),
  buildings: [],
  money:     120,
  sold:      0,
  mined:     0,
  minedAt:   0,       // running rate sample
  rate:      0,       // ore per minute, smoothed
  tick:      0,
  seed:      1337,
  start:     { x: 32, y: 32 },
};

const idx      = (x, y) => y * MAP_W + x;
const inBounds = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
const oreAt    = (x, y) => (inBounds(x, y) ? World.ore[idx(x, y)] : 0);
const at       = (x, y) => (inBounds(x, y) ? World.grid[idx(x, y)] : null);

/* Scatter a handful of blobby ore patches across the map. */
function generateOre(seed) {
  World.ore.fill(0);
  const patches = [];
  const count = 16;

  for (let i = 0; i < count; i++) {
    // Ring the patches around the map centre so the start is never barren.
    const ang  = hash2(i, 7, seed) * Math.PI * 2;
    const dist = 5 + hash2(i, 11, seed) * 24;
    const cx   = Math.round(MAP_W / 2 + Math.cos(ang) * dist);
    const cy   = Math.round(MAP_H / 2 + Math.sin(ang) * dist);
    const r    = 2.4 + hash2(i, 23, seed) * 3.2;
    patches.push({ cx, cy, r });

    for (let y = Math.floor(cy - r - 2); y <= cy + r + 2; y++) {
      for (let x = Math.floor(cx - r - 2); x <= cx + r + 2; x++) {
        if (!inBounds(x, y)) continue;
        const d     = Math.hypot(x - cx, y - cy);
        const wobble = (hash2(x, y, seed + i) - 0.5) * 1.9;
        if (d + wobble > r) continue;
        const rich = d < r * 0.45 ? 3 : d < r * 0.78 ? 2 : 1;
        World.ore[idx(x, y)] = Math.max(World.ore[idx(x, y)], rich);
      }
    }
  }

  // Start the camera on the patch nearest the middle.
  let best = patches[0], bestD = Infinity;
  for (const p of patches) {
    const d = Math.hypot(p.cx - MAP_W / 2, p.cy - MAP_H / 2);
    if (d < bestD) { bestD = d; best = p; }
  }
  World.start = { x: best.cx, y: best.cy };
}

/* ── Building lifecycle ────────────────────────────────────── */
function makeBuilding(type, x, y, dir) {
  const b = { type, x, y, dir: dir | 0 };
  if (type === 'belt')  b.items  = [];   // [{ pos, moved }] front-of-belt first
  if (type === 'miner') { b.buffer = 0; b.timer = 0; b.stalled = false; }
  if (type === 'box')   b.count  = 0;
  return b;
}

function canPlace(type, x, y) {
  if (!inBounds(x, y)) return 'Outside the map';
  if (TYPES[type].ore && !oreAt(x, y)) return 'Miners only work on ore';
  const there = at(x, y);
  if (there && !(there.type === 'belt' && type === 'belt')) return 'Something is already here';
  if (World.money < TYPES[type].cost) return `Need $${TYPES[type].cost}`;
  return null;
}

/* Returns the placed building, or null if nothing changed. */
function place(type, x, y, dir) {
  const there = at(x, y);

  // Re-laying a belt over a belt just re-aims it (and is free).
  if (there && there.type === 'belt' && type === 'belt') {
    if (there.dir === dir) return null;
    there.dir = dir;
    return there;
  }

  if (canPlace(type, x, y)) return null;

  const b = makeBuilding(type, x, y, dir);
  World.grid[idx(x, y)] = b;
  World.buildings.push(b);
  World.money -= TYPES[type].cost;
  return b;
}

/* Refund half the cost; stored ore in a box is sold at full price. */
function demolish(x, y) {
  const b = at(x, y);
  if (!b) return null;

  World.grid[idx(x, y)] = null;
  World.buildings.splice(World.buildings.indexOf(b), 1);

  let refund = Math.floor(TYPES[b.type].cost / 2);
  if (b.type === 'box' && b.count) {
    refund += b.count * ORE_PRICE;
    World.sold += b.count;
  }
  World.money += refund;
  return { building: b, refund };
}

/* ── Item transfer helpers ─────────────────────────────────── */

/* A belt has room at its tail if its last item has cleared the gap. */
function beltHasRoom(belt) {
  if (!belt.items.length) return true;
  return belt.items[belt.items.length - 1].pos >= ITEM_GAP;
}

/* Push one ore into whatever sits at (x, y). True if it was accepted. */
function pushInto(x, y, fromDir) {
  const t = at(x, y);
  if (!t) return false;

  if (t.type === 'belt') {
    // Belts refuse items shoved in against their own direction.
    if ((t.dir + 2) % 4 === fromDir) return false;
    if (!beltHasRoom(t)) return false;
    t.items.push({ pos: 0, moved: World.tick });
    return true;
  }

  if (t.type === 'box') {
    if (t.count >= BOX_CAP) return false;
    t.count++;
    return true;
  }

  return false;
}

/* ── Simulation step ───────────────────────────────────────── */
function update(dt) {
  World.tick++;
  const step = BELT_SPEED * dt;

  for (const b of World.buildings) {
    if (b.type === 'belt') updateBelt(b, step);
    else if (b.type === 'miner') updateMiner(b, dt);
  }

  // Smooth the throughput readout (ore/min) over ~4 seconds.
  World.minedAt += dt;
  if (World.minedAt >= 1) {
    const perMin = (World.mined / World.minedAt) * 60;
    World.rate = World.rate * 0.75 + perMin * 0.25;
    World.mined = 0;
    World.minedAt = 0;
  }
}

function updateBelt(belt, step) {
  const items = belt.items;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.moved === World.tick) continue;          // just handed over this frame
    // The lead item may reach the end of the tile; the rest queue behind it.
    const limit = i === 0 ? 1 : items[i - 1].pos - ITEM_GAP;
    it.pos = Math.min(it.pos + step, limit);
    if (it.pos < 0) it.pos = 0;
  }

  // Hand the lead item to the next building.
  const lead = items[0];
  if (!lead || lead.pos < 1) return;

  const d = DIRS[belt.dir];
  // pushInto() stamps the receiving item with the current tick, so it will not
  // advance a second time this frame no matter what order the belts update in.
  if (pushInto(belt.x + d.x, belt.y + d.y, belt.dir)) items.shift();
}

function updateMiner(miner, dt) {
  miner.timer += dt;
  if (miner.timer >= MINE_TIME && miner.buffer < MINER_BUFFER) {
    miner.timer = 0;
    miner.buffer++;
  }
  if (miner.timer > MINE_TIME) miner.timer = MINE_TIME;   // hold at "ready"

  miner.stalled = false;
  if (miner.buffer > 0) {
    const d = DIRS[miner.dir];
    if (pushInto(miner.x + d.x, miner.y + d.y, miner.dir)) {
      miner.buffer--;
      World.mined++;
    } else if (miner.buffer >= MINER_BUFFER) {
      miner.stalled = true;
    }
  }
}

/* ── Money ─────────────────────────────────────────────────── */
function storedOre() {
  let n = 0;
  for (const b of World.buildings) if (b.type === 'box') n += b.count;
  return n;
}

function sellAll() {
  const n = storedOre();
  if (!n) return 0;
  for (const b of World.buildings) if (b.type === 'box') b.count = 0;
  const earned = n * ORE_PRICE;
  World.money += earned;
  World.sold  += n;
  return earned;
}

function countMachines() {
  let n = 0;
  for (const b of World.buildings) if (b.type !== 'belt') n++;
  return n;
}

/* ── Save / load ───────────────────────────────────────────── */
const SAVE_KEY = 'factory-forge-v1';
const SAVE_CODE = { miner: 'm', belt: 'c', box: 'x' };
const SAVE_TYPE = { m: 'miner', c: 'belt', x: 'box' };

function saveGame() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      seed:  World.seed,
      money: World.money,
      sold:  World.sold,
      b: World.buildings.map(b => [
        SAVE_CODE[b.type], b.x, b.y, b.dir, b.type === 'box' ? b.count : 0,
      ]),
    }));
  } catch (e) { /* private mode / quota — not worth interrupting play */ }
}

function loadGame() {
  let data;
  try { data = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (e) { data = null; }
  if (!data || !Array.isArray(data.b)) return false;

  World.seed = data.seed || 1337;
  generateOre(World.seed);
  World.grid.fill(null);
  World.buildings.length = 0;
  World.money = data.money ?? 120;
  World.sold  = data.sold ?? 0;

  for (const [t, x, y, dir, count] of data.b) {
    const type = SAVE_TYPE[t];
    if (!type || !inBounds(x, y) || at(x, y)) continue;
    const bld = makeBuilding(type, x, y, dir);
    if (type === 'box') bld.count = Math.min(count | 0, BOX_CAP);
    World.grid[idx(x, y)] = bld;
    World.buildings.push(bld);
  }
  return true;
}

function newGame(seed) {
  World.seed = seed ?? ((Math.random() * 1e9) | 0);
  generateOre(World.seed);
  World.grid.fill(null);
  World.buildings.length = 0;
  World.money = 120;
  World.sold  = 0;
  World.mined = 0;
  World.rate  = 0;
}
