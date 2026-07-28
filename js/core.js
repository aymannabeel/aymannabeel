/* ──────────────────────────────────────────────────────────
   Factory Forge — world and simulation
   ────────────────────────────────────────────────────────── */

const MAP_W = 64;
const MAP_H = 64;
const CENTER = { x: 32, y: 32 };

/* East, South, West, North — index is the `dir` stored on a building. */
const DIRS = [
  { x:  1, y:  0 },
  { x:  0, y:  1 },
  { x: -1, y:  0 },
  { x:  0, y: -1 },
];

const ITEM_GAP  = 0.30;   // spacing between items on a belt
const MINER_BUF = 4;      // items a miner holds before it stalls
const PROC_BUF  = 4;      // items a processor holds on each side

const World = {
  ore:     new Uint8Array(MAP_W * MAP_H),   // 0 = barren, else 1..3 richness
  oreBase: new Uint8Array(MAP_W * MAP_H),   // index into BASES
  grid:    new Array(MAP_W * MAP_H).fill(null),
  buildings: [],

  money: 150,
  earned: 0,            // lifetime, drives prestige
  soldCount: 0,

  level: 1,
  xp: 0,

  zone: 0,              // highest unlocked zone index
  unlocked: {},         // { smelter: true, ... }
  upgrades: {},         // { drill: 3, ... }

  blueprints: 0,
  prestiges: 0,

  autoTimer: 0,
  tick: 0,
  seed: 1337,
  start: { x: 32, y: 32 },

  // Smoothed throughput readout.
  producedAcc: 0, rateTime: 0, rate: 0,
};

/* Events the UI hooks into so the simulation stays presentation-free. */
const Events = { levelUp: null, sold: null, produced: null, unlocked: null };

const idx      = (x, y) => y * MAP_W + x;
const inBounds = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
const oreAt    = (x, y) => (inBounds(x, y) ? World.ore[idx(x, y)] : 0);
const baseAt   = (x, y) => (inBounds(x, y) ? World.oreBase[idx(x, y)] : 0);
const at       = (x, y) => (inBounds(x, y) ? World.grid[idx(x, y)] : null);

/* Which zone ring a tile belongs to. */
function zoneOf(x, y) {
  const d = Math.max(Math.abs(x - CENTER.x), Math.abs(y - CENTER.y));
  for (let i = 0; i < ZONES.length; i++) if (d < ZONES[i].radius) return i;
  return ZONES.length - 1;
}
const zoneUnlocked = (x, y) => zoneOf(x, y) <= World.zone;

/* ── upgrade-derived numbers ───────────────────────────────── */
const upLevel = id => World.upgrades[id] | 0;
function upEffect(id) {
  const u = UPGRADES.find(u => u.id === id);
  return u ? u.effect(upLevel(id)) : 1;
}

const minerTime  = () => TYPES.miner.time / upEffect('drill');
const beltSpeed  = b  => TYPES[b.type].speed * upEffect('motor');
const procTime   = t  => TYPES[t].time / upEffect('furnace');
const boxCap     = () => Math.floor(TYPES.box.cap * upEffect('crate'));
const sellMult   = () => upEffect('market') * blueprintBonus(World.blueprints);

/* ── deterministic value noise ─────────────────────────────── */
function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 1013904223) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/* Scatter ore patches, each carrying the material of the ring it sits in. */
function generateOre(seed) {
  World.ore.fill(0);
  World.oreBase.fill(0);
  const centres = [];

  for (let z = 0; z < ZONES.length; z++) {
    const inner = z === 0 ? 0 : ZONES[z - 1].radius;
    const outer = Math.min(ZONES[z].radius, 31);
    const count = z === 0 ? 7 : 12;

    for (let i = 0; i < count; i++) {
      const seedI = seed + z * 977 + i * 31;
      // Walk the ring: pick an angle, then a radius inside this zone's band.
      const ang  = hash2(i, z * 7 + 3, seedI) * Math.PI * 2;
      const band = inner + 2 + hash2(i, z * 11 + 5, seedI) * Math.max(1, outer - inner - 3);
      const cx = Math.round(CENTER.x + Math.cos(ang) * band);
      const cy = Math.round(CENTER.y + Math.sin(ang) * band);
      if (!inBounds(cx, cy) || zoneOf(cx, cy) !== z) continue;

      const r = 2.3 + hash2(i, z * 13 + 9, seedI) * 3.0;
      if (z === 0) centres.push({ cx, cy });

      for (let y = Math.floor(cy - r - 2); y <= cy + r + 2; y++) {
        for (let x = Math.floor(cx - r - 2); x <= cx + r + 2; x++) {
          if (!inBounds(x, y) || zoneOf(x, y) !== z) continue;
          const d = Math.hypot(x - cx, y - cy);
          const wobble = (hash2(x, y, seedI) - 0.5) * 1.9;
          if (d + wobble > r) continue;
          const rich = d < r * 0.45 ? 3 : d < r * 0.78 ? 2 : 1;
          if (rich > World.ore[idx(x, y)]) {
            World.ore[idx(x, y)] = rich;
            World.oreBase[idx(x, y)] = ZONES[z].base;
          }
        }
      }
    }
  }

  // Start on the home-zone patch closest to the middle.
  let best = centres[0] || { cx: CENTER.x, cy: CENTER.y }, bestD = Infinity;
  for (const c of centres) {
    const d = Math.hypot(c.cx - CENTER.x, c.cy - CENTER.y);
    if (d < bestD) { bestD = d; best = c; }
  }
  World.start = { x: best.cx, y: best.cy };
}

/* ── buildings ─────────────────────────────────────────────── */
function makeBuilding(type, x, y, dir) {
  const b = { type, x, y, dir: dir | 0 };
  if (type === 'belt' || type === 'fastbelt') b.items = [];
  else if (type === 'miner') { b.buffer = 0; b.timer = 0; b.stalled = false; }
  else if (type === 'box')   { b.store = new Array(16).fill(0); b.total = 0; }
  else if (PROCESSORS.includes(type)) {
    b.inRes = -1; b.inCount = 0; b.outRes = -1; b.outCount = 0;
    b.timer = 0; b.working = false; b.stalled = false;
  }
  return b;
}

const isBelt = b => b && (b.type === 'belt' || b.type === 'fastbelt');
const isUnlocked = type =>
  type === 'miner' || type === 'belt' || type === 'box' || !!World.unlocked[type];

function canPlace(type, x, y) {
  if (!inBounds(x, y)) return 'Outside the map';
  if (!isUnlocked(type)) return `${TYPES[type].name} is locked`;
  if (!zoneUnlocked(x, y)) return `${BASES[ZONES[zoneOf(x, y)].base].zone} is locked`;
  if (TYPES[type].needsOre && !oreAt(x, y)) return 'Miners only work on ore';
  const there = at(x, y);
  if (there && !(isBelt(there) && (type === 'belt' || type === 'fastbelt'))) {
    return 'Something is already here';
  }
  if (World.money < TYPES[type].cost) return `Need ${money(TYPES[type].cost)}`;
  return null;
}

function place(type, x, y, dir) {
  const there = at(x, y);

  // Re-laying the same belt tier over itself just re-aims it, for free.
  if (isBelt(there) && (type === 'belt' || type === 'fastbelt')) {
    if (there.type === type) {
      if (there.dir === dir) return null;
      there.dir = dir;
      return there;
    }
    // Upgrading belt tier: pay the difference in place, keep the cargo.
    if (World.money < TYPES[type].cost) return null;
    World.money -= TYPES[type].cost;
    there.type = type;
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

function demolish(x, y) {
  const b = at(x, y);
  if (!b) return null;

  World.grid[idx(x, y)] = null;
  World.buildings.splice(World.buildings.indexOf(b), 1);

  let refund = Math.floor(TYPES[b.type].cost / 2);
  if (b.type === 'box' && b.total) refund += sellStore(b.store);   // cash out contents
  World.money += refund;
  return { building: b, refund };
}

/* ── item transfer ─────────────────────────────────────────── */
function beltHasRoom(belt) {
  if (!belt.items.length) return true;
  return belt.items[belt.items.length - 1].pos >= ITEM_GAP;
}

/* Push item `res` into whatever occupies (x, y). True if it was accepted. */
function pushInto(x, y, res, fromDir) {
  const t = at(x, y);
  if (!t) return false;

  if (isBelt(t)) {
    if ((t.dir + 2) % 4 === fromDir) return false;      // refuses head-on feeds
    if (!beltHasRoom(t)) return false;
    t.items.push({ res, pos: 0, moved: World.tick });
    return true;
  }

  if (t.type === 'box') {
    if (t.total >= boxCap()) return false;
    t.store[res]++;
    t.total++;
    return true;
  }

  if (PROCESSORS.includes(t.type)) {
    if (itemStage(res) !== TYPES[t.type].stageIn) return false;   // wrong stage
    if (t.inRes !== -1 && t.inRes !== res) return false;          // one material at a time
    if (t.inCount >= PROC_BUF) return false;
    t.inRes = res;
    t.inCount++;
    return true;
  }

  return false;
}

/* ── simulation ────────────────────────────────────────────── */
function update(dt) {
  World.tick++;

  for (const b of World.buildings) {
    if (isBelt(b)) updateBelt(b, beltSpeed(b) * dt);
    else if (b.type === 'miner') updateMiner(b, dt);
    else if (PROCESSORS.includes(b.type)) updateProcessor(b, dt);
  }

  if (World.unlocked.autosell) {
    World.autoTimer += dt;
    if (World.autoTimer >= 2) { World.autoTimer = 0; sellAll(true); }
  }

  World.rateTime += dt;
  if (World.rateTime >= 1) {
    const perMin = (World.producedAcc / World.rateTime) * 60;
    World.rate = World.rate * 0.7 + perMin * 0.3;
    World.producedAcc = 0;
    World.rateTime = 0;
  }
}

function updateBelt(belt, step) {
  const items = belt.items;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.moved === World.tick) continue;        // handed over this frame already
    const limit = i === 0 ? 1 : items[i - 1].pos - ITEM_GAP;
    it.pos = Math.min(it.pos + step, limit);
    if (it.pos < 0) it.pos = 0;
  }

  const lead = items[0];
  if (!lead || lead.pos < 1) return;

  const d = DIRS[belt.dir];
  if (pushInto(belt.x + d.x, belt.y + d.y, lead.res, belt.dir)) items.shift();
}

function updateMiner(miner, dt) {
  const time = minerTime();
  miner.timer += dt;
  if (miner.timer >= time && miner.buffer < MINER_BUF) {
    miner.timer = 0;
    miner.buffer++;
  }
  if (miner.timer > time) miner.timer = time;     // hold at "ready"

  miner.stalled = false;
  if (miner.buffer > 0) {
    const res = itemId(baseAt(miner.x, miner.y), 0);
    const d = DIRS[miner.dir];
    if (pushInto(miner.x + d.x, miner.y + d.y, res, miner.dir)) {
      miner.buffer--;
      World.producedAcc++;
      if (Events.produced) Events.produced(miner, res);
    } else if (miner.buffer >= MINER_BUF) {
      miner.stalled = true;
    }
  }
}

function updateProcessor(m, dt) {
  const time = procTime(m.type);
  m.working = false;
  m.stalled = false;

  if (m.inCount > 0 && m.outCount < PROC_BUF) {
    const out = itemId(itemBase(m.inRes), itemStage(m.inRes) + 1);
    // The output buffer holds one material at a time; wait for it to drain
    // before starting a different one, rather than consuming the input now.
    if (m.outRes !== -1 && m.outRes !== out) {
      m.stalled = true;
    } else {
      m.working = true;
      m.timer += dt;
      if (m.timer >= time) {
        m.timer = 0;
        m.inCount--;
        if (m.inCount === 0) m.inRes = -1;
        m.outRes = out;
        m.outCount++;
        World.producedAcc++;
        if (Events.produced) Events.produced(m, out);
      }
    }
  } else if (m.outCount >= PROC_BUF) {
    m.stalled = true;
  }

  if (m.outCount > 0) {
    const d = DIRS[m.dir];
    if (pushInto(m.x + d.x, m.y + d.y, m.outRes, m.dir)) {
      m.outCount--;
      if (m.outCount === 0) m.outRes = -1;
    }
  }
}

/* ── money, xp, levels ─────────────────────────────────────── */
function storedTotal() {
  let n = 0;
  for (const b of World.buildings) if (b.type === 'box') n += b.total;
  return n;
}

/* Raw (pre-multiplier) value of everything in storage — also the XP it grants. */
function storedValue() {
  let v = 0;
  for (const b of World.buildings) {
    if (b.type !== 'box') continue;
    for (let i = 0; i < 16; i++) if (b.store[i]) v += b.store[i] * itemValue(i);
  }
  return v;
}

/* Empties one store and returns the cash it is worth. */
function sellStore(store) {
  let raw = 0, n = 0;
  for (let i = 0; i < 16; i++) {
    if (!store[i]) continue;
    raw += store[i] * itemValue(i);
    n += store[i];
    store[i] = 0;
  }
  if (!raw) return 0;
  World.soldCount += n;
  addXp(raw);
  const cash = Math.floor(raw * sellMult());
  World.earned += cash;
  return cash;
}

function sellAll(quiet) {
  let cash = 0;
  for (const b of World.buildings) {
    if (b.type !== 'box' || !b.total) continue;
    cash += sellStore(b.store);
    b.total = 0;
  }
  if (!cash) return 0;
  World.money += cash;
  if (Events.sold) Events.sold(cash, quiet);
  return cash;
}

function addXp(n) {
  World.xp += n;
  let need = xpForLevel(World.level);
  while (World.xp >= need) {
    World.xp -= need;
    World.level++;
    if (Events.levelUp) Events.levelUp(World.level);
    need = xpForLevel(World.level);
  }
}

/* ── shop actions ──────────────────────────────────────────── */
function buyUnlock(id) {
  const u = UNLOCKS.find(u => u.id === id);
  if (!u || World.unlocked[id]) return false;
  if (World.level < u.level || World.money < u.cost) return false;
  World.money -= u.cost;
  World.unlocked[id] = true;
  if (Events.unlocked) Events.unlocked(u);
  return true;
}

function buyUpgrade(id) {
  const u = UPGRADES.find(u => u.id === id);
  if (!u) return false;
  const cost = upgradeCost(u, upLevel(id));
  if (World.money < cost) return false;
  World.money -= cost;
  World.upgrades[id] = upLevel(id) + 1;
  return true;
}

function buyZone() {
  const next = World.zone + 1;
  if (next >= ZONES.length) return false;
  const z = ZONES[next];
  if (World.level < z.level || World.money < z.cost) return false;
  World.money -= z.cost;
  World.zone = next;
  if (Events.unlocked) Events.unlocked({ name: BASES[z.base].zone });
  return true;
}

const pendingBlueprints = () => Math.max(0, blueprintsFor(World.earned) - World.blueprints);

function prestige() {
  const gain = pendingBlueprints();
  if (gain <= 0) return 0;
  const bp = World.blueprints + gain;
  const seed = World.seed;
  const prestiges = World.prestiges + 1;
  newGame(seed);
  World.blueprints = bp;
  World.prestiges = prestiges;
  return gain;
}

function countMachines() {
  let n = 0;
  for (const b of World.buildings) if (!isBelt(b)) n++;
  return n;
}

/* ── save / load ───────────────────────────────────────────── */
const SAVE_KEY = 'factory-forge-v2';
const SAVE_CODE = { miner: 0, belt: 1, fastbelt: 2, box: 3, smelter: 4, press: 5, assembler: 6 };
const SAVE_TYPE = Object.keys(SAVE_CODE);

function saveGame() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      v: 2,
      seed: World.seed,
      money: World.money, earned: World.earned, sold: World.soldCount,
      level: World.level, xp: World.xp,
      zone: World.zone, unlocked: World.unlocked, upgrades: World.upgrades,
      bp: World.blueprints, pr: World.prestiges,
      b: World.buildings.map(b => [
        SAVE_CODE[b.type], b.x, b.y, b.dir,
        b.type === 'box' ? b.store : 0,
      ]),
    }));
  } catch (e) { /* private mode or quota — never interrupt play for this */ }
}

function loadGame() {
  let d;
  try { d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (e) { d = null; }
  if (!d || d.v !== 2 || !Array.isArray(d.b)) return false;

  newGame(d.seed || 1337);
  World.money = d.money ?? 150;
  World.earned = d.earned || 0;
  World.soldCount = d.sold || 0;
  World.level = Math.max(1, d.level || 1);
  World.xp = d.xp || 0;
  World.zone = Math.min(ZONES.length - 1, d.zone || 0);
  World.unlocked = d.unlocked || {};
  World.upgrades = d.upgrades || {};
  World.blueprints = d.bp || 0;
  World.prestiges = d.pr || 0;

  for (const [code, x, y, dir, store] of d.b) {
    const type = SAVE_TYPE[code];
    if (!type || !inBounds(x, y) || at(x, y)) continue;
    const b = makeBuilding(type, x, y, dir);
    if (type === 'box' && Array.isArray(store)) {
      for (let i = 0; i < 16; i++) b.store[i] = store[i] | 0;
      b.total = b.store.reduce((a, c) => a + c, 0);
    }
    World.grid[idx(x, y)] = b;
    World.buildings.push(b);
  }
  return true;
}

function newGame(seed) {
  World.seed = seed ?? ((Math.random() * 1e9) | 0);
  generateOre(World.seed);
  World.grid.fill(null);
  World.buildings.length = 0;
  World.money = 150;
  World.earned = 0;
  World.soldCount = 0;
  World.level = 1;
  World.xp = 0;
  World.zone = 0;
  World.unlocked = {};
  World.upgrades = {};
  World.autoTimer = 0;
  World.producedAcc = 0;
  World.rate = 0;
}
