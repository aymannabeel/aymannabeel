/* ──────────────────────────────────────────────────────────
   Factory Forge — idle tycoon simulation
   ────────────────────────────────────────────────────────── */

const World = {
  stations: [],          // one entry per built pad, indexed by pad
  workers:  [],
  trucks:   [],
  cash:     [],          // uncollected cash piles

  dock: { store: [0, 0, 0, 0], cap: 40 },

  money: 250,
  earned: 0,
  shipped: 0,

  level: 1,
  xp: 0,

  globals: {},           // { hire: 2, boots: 5, ... }
  autocollect: false,

  blueprints: 0,
  prestiges: 0,

  truckTimer: 0,
  lastSeen: 0,           // epoch ms, for offline earnings

  earnAcc: 0, earnTime: 0, rate: 0,   // smoothed $/sec readout
};

/* Events the UI hooks into so the simulation stays presentation-free. */
const Events = { levelUp: null, paid: null, collected: null, built: null, upgraded: null };

/* ── derived numbers ───────────────────────────────────────── */
const gLevel = id => World.globals[id] | 0;
function gEffect(id) {
  const g = GLOBALS.find(g => g.id === id);
  return g && g.effect ? g.effect(gLevel(id)) : 1;
}

const workerCount = () => 1 + gLevel('hire');
const walkSpeed   = () => 2.6 * gEffect('boots');
const priceMult   = () => gEffect('deal') * blueprintBonus(World.blueprints);
const truckMult   = () => gEffect('truck');
const truckGap    = () => Math.max(1.6, 9 / truckMult());
const truckCap    = () => Math.floor(6 * truckMult()) + 4;

const padCenter = p => ({ x: p.x + ST_SIZE / 2, y: p.y + ST_SIZE / 2 });

/* Workers stand beside a station, on the aisle side, so they never cover its
   icon or the upgrade bubble hanging off its bottom edge. */
function approachSpot(pad) {
  const p = PADS[pad];
  const left = p.x < FLOOR_W / 2;
  return { x: left ? p.x + ST_SIZE + 0.42 : p.x - 0.42, y: p.y + ST_SIZE * 0.55 };
}
const dockCenter = () => ({ x: DOCK.x + DOCK.w / 2, y: DOCK.y + DOCK.h / 2 });

const dockTotal = () => World.dock.store.reduce((a, b) => a + b, 0);

/* ── building and upgrading ────────────────────────────────── */
function padUnlocked(i) {
  const p = PADS[i];
  return World.level >= p.level;
}

function canBuild(i) {
  if (World.stations[i]) return 'Already built';
  if (!padUnlocked(i)) return `Needs level ${PADS[i].level}`;
  if (World.money < PADS[i].cost) return `Need ${money(PADS[i].cost)}`;
  return null;
}

function buildStation(i) {
  if (canBuild(i)) return false;
  World.money -= PADS[i].cost;
  World.stations[i] = {
    pad: i, type: PADS[i].type, level: 1,
    in: 0, out: 0, inRes: 0, outRes: 0,
    timer: 0, working: false,
  };
  if (Events.built) Events.built(World.stations[i]);
  return true;
}

function upgradeStation(i) {
  const s = World.stations[i];
  if (!s) return false;
  const cost = stationCost(s.type, s.level);
  if (World.money < cost) return false;
  World.money -= cost;
  s.level++;
  if (Events.upgraded) Events.upgraded(s);
  return true;
}

function buyGlobal(id) {
  const g = GLOBALS.find(g => g.id === id);
  if (!g) return false;
  const n = gLevel(id);
  if (g.max !== undefined && n >= g.max) return false;
  const cost = globalCost(g, n);
  if (World.money < cost) return false;
  World.money -= cost;
  World.globals[id] = n + 1;
  if (id === 'hire') syncWorkers();
  return true;
}

function buyAutocollect() {
  if (World.autocollect) return false;
  if (World.level < AUTOCOLLECT_LEVEL || World.money < AUTOCOLLECT_COST) return false;
  World.money -= AUTOCOLLECT_COST;
  World.autocollect = true;
  return true;
}

/* ── workers ───────────────────────────────────────────────── */
function syncWorkers() {
  const want = workerCount();
  while (World.workers.length < want) {
    World.workers.push({
      x: IDLE_SPOT.x + (Math.random() - 0.5) * 1.4,
      y: IDLE_SPOT.y + (Math.random() - 0.5) * 0.8,
      tx: IDLE_SPOT.x, ty: IDLE_SPOT.y,
      job: null, carry: -1, bob: Math.random() * 6.28, face: 1,
    });
  }
  World.workers.length = want;
}

/* Where a station's output should go: the next tier if one is built,
   otherwise the loading dock. */
function destinationFor(s) {
  const nextType = s.type + 1;
  let best = null, bestD = Infinity;
  const from = padCenter(PADS[s.pad]);
  for (const t of World.stations) {
    if (!t || t.type !== nextType) continue;
    if (t.in + t.inRes >= stationCap(t.level)) continue;
    const c = padCenter(PADS[t.pad]);
    const d = Math.hypot(c.x - from.x, c.y - from.y);
    if (d < bestD) { bestD = d; best = t; }
  }
  if (best) return { kind: 'station', station: best };
  if (dockTotal() < World.dock.cap) return { kind: 'dock' };
  return null;
}

/* Deepest-first, so finished goods clear before raw ones pile up. */
function findJob() {
  for (let type = STATIONS.length - 1; type >= 0; type--) {
    for (const s of World.stations) {
      if (!s || s.type !== type) continue;
      if (s.out - s.outRes <= 0) continue;
      const dest = destinationFor(s);
      if (!dest) continue;
      s.outRes++;
      if (dest.kind === 'station') dest.station.inRes++;
      return { from: s, dest };
    }
  }
  return null;
}

function updateWorker(w, dt) {
  const speed = walkSpeed();

  if (!w.job) {
    w.job = findJob();
    if (!w.job) {
      // Drift back to the aisle so idle workers do not stand in the dock.
      w.tx = IDLE_SPOT.x + (w.idleOff || 0);
      w.ty = IDLE_SPOT.y;
    } else {
      const c = approachSpot(w.job.from.pad);
      w.tx = c.x; w.ty = c.y;
      w.phase = 'pickup';
    }
  }

  const dx = w.tx - w.x, dy = w.ty - w.y;
  const dist = Math.hypot(dx, dy);
  if (dist > 0.02) {
    const step = Math.min(dist, speed * dt);
    w.x += (dx / dist) * step;
    w.y += (dy / dist) * step;
    if (Math.abs(dx) > 0.05) w.face = dx > 0 ? 1 : -1;
    w.bob += dt * 13;
  }
  if (!w.job || dist > 0.12) return;

  if (w.phase === 'pickup') {
    const s = w.job.from;
    s.out--; s.outRes--;
    w.carry = s.type;                     // carrying PRODUCTS[s.type]
    w.phase = 'deliver';
    const d = w.job.dest;
    const c = d.kind === 'station' ? approachSpot(d.station.pad) : dockCenter();
    w.tx = c.x; w.ty = c.y;
  } else if (w.phase === 'deliver') {
    const d = w.job.dest;
    if (d.kind === 'station') { d.station.in++; d.station.inRes--; }
    else World.dock.store[w.carry]++;
    w.carry = -1;
    w.job = null;
    w.phase = null;
  }
}

/* ── stations ──────────────────────────────────────────────── */
function updateStation(s, dt) {
  const cap = stationCap(s.level);
  s.working = false;
  if (s.out >= cap) return;                       // output tray full
  if (s.type > 0 && s.in <= 0) return;            // starved of input

  s.working = true;
  s.timer += dt;
  const t = stationTime(s.type, s.level);
  if (s.timer >= t) {
    s.timer -= t;
    if (s.type > 0) s.in--;
    s.out++;
  }
}

/* ── trucks ────────────────────────────────────────────────── */
function updateTrucks(dt) {
  if (!World.trucks.length) {
    World.truckTimer += dt;
    if (World.truckTimer >= truckGap()) {
      World.truckTimer = 0;
      World.trucks.push({
        x: DOCK.x + DOCK.w / 2, y: FLOOR_H + 2.2,
        state: 'arriving', load: 0, cap: truckCap(), value: 0, wait: 0,
      });
    }
    return;
  }

  for (let i = World.trucks.length - 1; i >= 0; i--) {
    const t = World.trucks[i];
    const parkY = DOCK.y + DOCK.h + 0.35;

    if (t.state === 'arriving') {
      t.y -= 4.2 * dt;
      if (t.y <= parkY) { t.y = parkY; t.state = 'loading'; }
    } else if (t.state === 'loading') {
      t.wait += dt;
      // Pull the most valuable goods on the dock first.
      let moved = 0;
      while (t.load < t.cap && moved < 1) {
        let pick = -1;
        for (let p = PRODUCTS.length - 1; p >= 0; p--) if (World.dock.store[p] > 0) { pick = p; break; }
        if (pick < 0) break;
        World.dock.store[pick]--;
        t.load++;
        t.value += PRODUCTS[pick].value;
        moved++;
      }
      // Leave when full, or after waiting a while with something aboard.
      if (t.load >= t.cap || (t.wait > 6 && t.load > 0)) {
        payOut(t);
        t.state = 'leaving';
      } else if (t.wait > 14 && t.load === 0) {
        t.state = 'leaving';                        // nothing to haul, move along
      }
    } else {
      t.y += 5.2 * dt;
      if (t.y > FLOOR_H + 2.5) World.trucks.splice(i, 1);
    }
  }
}

function payOut(t) {
  const cash = Math.floor(t.value * priceMult());
  if (cash <= 0) return;
  World.shipped += t.load;
  addXp(t.value);
  // Rate tracks money *earned*, not money picked up, so the readout and the
  // offline payout stay honest even while cash is sitting on the dock.
  World.earnAcc += cash;
  dropCash(cash);
  if (Events.paid) Events.paid(cash, t);
}

/* ── cash piles ────────────────────────────────────────────── */
function dropCash(amount) {
  const c = dockCenter();
  World.cash.push({
    amount,
    x: c.x + (Math.random() - 0.5) * DOCK.w * 0.7,
    y: c.y + (Math.random() - 0.5) * DOCK.h * 0.4,
    age: 0, pop: 0,
  });
  // Never punish the player for not tapping — the oldest pile self-collects.
  while (World.cash.length > 8) collectCash(0);
}

function collectCash(i) {
  const c = World.cash[i];
  if (!c) return 0;
  World.cash.splice(i, 1);
  World.money += c.amount;
  World.earned += c.amount;
  if (Events.collected) Events.collected(c);
  return c.amount;
}

function collectAllCash() {
  let total = 0;
  while (World.cash.length) total += collectCash(0);
  return total;
}

/* ── xp ────────────────────────────────────────────────────── */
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

/* ── main step ─────────────────────────────────────────────── */
function update(dt) {
  for (const s of World.stations) if (s) updateStation(s, dt);
  for (const w of World.workers) updateWorker(w, dt);
  updateTrucks(dt);

  for (let i = World.cash.length - 1; i >= 0; i--) {
    const c = World.cash[i];
    c.age += dt;
    c.pop = Math.min(1, c.pop + dt * 5);
    if (World.autocollect && c.age > 1.2) collectCash(i);
  }

  World.earnTime += dt;
  if (World.earnTime >= 1) {
    World.rate = World.rate * 0.7 + (World.earnAcc / World.earnTime) * 0.3;
    World.earnAcc = 0;
    World.earnTime = 0;
  }
}

/* ── prestige ──────────────────────────────────────────────── */
const pendingBlueprints = () => Math.max(0, blueprintsFor(World.earned) - World.blueprints);

function prestige() {
  const gain = pendingBlueprints();
  if (gain <= 0) return 0;
  const bp = World.blueprints + gain;
  const pr = World.prestiges + 1;
  newGame();
  World.blueprints = bp;
  World.prestiges = pr;
  return gain;
}

/* ── offline earnings ──────────────────────────────────────── */
function claimOffline() {
  if (!World.lastSeen) return 0;
  const secs = Math.min((Date.now() - World.lastSeen) / 1000, OFFLINE_CAP_HOURS * 3600);
  if (secs < 60 || World.rate <= 0) return 0;
  const cash = Math.floor(World.rate * secs * OFFLINE_RATE);
  if (cash <= 0) return 0;
  World.money += cash;
  World.earned += cash;
  return cash;
}

/* ── save / load ───────────────────────────────────────────── */
const SAVE_KEY = 'factory-forge-v3';

function saveGame() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      v: 3,
      money: World.money, earned: World.earned, shipped: World.shipped,
      level: World.level, xp: World.xp,
      globals: World.globals, auto: World.autocollect,
      bp: World.blueprints, pr: World.prestiges,
      rate: World.rate,
      dock: World.dock.store,
      seen: Date.now(),
      st: World.stations.map(s => (s ? [s.pad, s.level, s.in, s.out] : null)),
    }));
  } catch (e) { /* private mode or quota — never interrupt play for this */ }
}

function loadGame() {
  let d;
  try { d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (e) { d = null; }
  if (!d || d.v !== 3) return false;

  newGame();
  World.money = d.money ?? 250;
  World.earned = d.earned || 0;
  World.shipped = d.shipped || 0;
  World.level = Math.max(1, d.level || 1);
  World.xp = d.xp || 0;
  World.globals = d.globals || {};
  World.autocollect = !!d.auto;
  World.blueprints = d.bp || 0;
  World.prestiges = d.pr || 0;
  World.rate = d.rate || 0;
  World.lastSeen = d.seen || 0;
  if (Array.isArray(d.dock)) for (let i = 0; i < 4; i++) World.dock.store[i] = d.dock[i] | 0;

  World.stations = new Array(PADS.length).fill(null);
  for (const entry of d.st || []) {
    if (!entry) continue;
    const [pad, level, inC, outC] = entry;
    if (pad == null || !PADS[pad]) continue;
    World.stations[pad] = {
      pad, type: PADS[pad].type, level: Math.max(1, level | 0),
      in: inC | 0, out: outC | 0, inRes: 0, outRes: 0,
      timer: 0, working: false,
    };
  }
  syncWorkers();
  return true;
}

function newGame() {
  World.stations = new Array(PADS.length).fill(null);
  World.workers.length = 0;
  World.trucks.length = 0;
  World.cash.length = 0;
  World.dock.store = [0, 0, 0, 0];
  World.money = 250;
  World.earned = 0;
  World.shipped = 0;
  World.level = 1;
  World.xp = 0;
  World.globals = {};
  World.autocollect = false;
  World.truckTimer = 0;
  World.rate = 0;
  World.earnAcc = 0;
  World.earnTime = 0;
  buildStation(0);                      // the first drill is free
  World.money = 250;
  syncWorkers();
}
