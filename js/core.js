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

  venue: 0,
  buyMode: 0,            // index into BUY_MODES
  blueprints: 0,
  prestiges: 0,

  crates: [],
  crateTimer: 0,
  boost: 0,              // seconds of 2x remaining
  boostCd: 0,            // seconds until the boost is free again

  truckTimer: 0,
  lastSeen: 0,           // epoch ms, for offline earnings

  earnAcc: 0, earnTime: 0, rate: 0,   // smoothed $/sec readout
};

/* Events the UI hooks into so the simulation stays presentation-free. */
const Events = { levelUp: null, paid: null, lost: null, collected: null,
                 built: null, upgraded: null, milestone: null, crate: null };

/* ── derived numbers ───────────────────────────────────────── */
const gLevel = id => World.globals[id] | 0;
function gEffect(id) {
  const g = GLOBALS.find(g => g.id === id);
  return g && g.effect ? g.effect(gLevel(id)) : 1;
}

const workerCount = () => 1 + gLevel('hire');
const walkSpeed   = () => 2.6 * gEffect('boots') * modWalk();
/* A worker hauls a stack, not a single item — one item per round trip across
   the whole floor is what made the opening drag. */
const carryCap    = () => 2 + Math.floor(gLevel('boots') / 4) + modCarry();
const priceMult   = () => gEffect('deal') * blueprintBonus(World.blueprints) * modPrice();
const truckMult   = () => gEffect('truck');
const truckGap    = () => Math.max(1.0, 4.5 * modGap() / truckMult());
/* Orders stay small on purpose: a truck that fills fast pays often, which is
   what makes the loop feel alive. Upgrades add bays and frequency instead. */
const truckCap    = () => Math.max(2, Math.round(Math.min(10, 3 + Math.floor(gLevel('truck') / 2)) * modCap()));
/* More bays open as the shipping upgrade climbs, so the yard fills up. */
const bayCount    = () => Math.min(BAYS.length, 1 + Math.floor(gLevel('truck') / 3));
const boostMult   = () => (World.boost > 0 ? BOOST_MULT : 1);

const padCenter = p => ({ x: p.x + ST_SIZE / 2, y: p.y + ST_SIZE / 2 });

/* Workers stand beside a station, on the aisle side, so they never cover its
   icon or the upgrade bubble hanging off its bottom edge. */
function approachSpot(pad) {
  const p = PADS[pad];
  const left = p.x < FLOOR_W / 2;
  return { x: left ? p.x + ST_SIZE + 0.42 : p.x - 0.42, y: p.y + ST_SIZE * 0.55 };
}
const dockCenter = () => ({ x: DOCK.x + DOCK.w / 2, y: DOCK.y + DOCK.h / 2 });
const bayCenter = i => ({ x: BAYS[i].x + BAY_W / 2, y: BAYS[i].y + BAY_H / 2 });

const dockTotal = () => World.dock.store.reduce((a, b) => a + b, 0);

/* ── building and upgrading ────────────────────────────────── */
function padUnlocked(i) {
  const p = PADS[i];
  return World.level >= p.level;
}

function canBuild(i) {
  if (World.stations[i]) return 'Already built';
  if (!padUnlocked(i)) return `Needs level ${PADS[i].level}`;
  if (World.money < padCost(i)) return `Need ${money(padCost(i))}`;
  return null;
}

function buildStation(i) {
  if (canBuild(i)) return false;
  World.money -= padCost(i);
  World.stations[i] = {
    pad: i, type: PADS[i].type, level: 1,
    in: 0, out: 0, inRes: 0, outRes: 0,
    timer: 0, working: false,
  };
  if (Events.built) Events.built(World.stations[i]);
  return true;
}

const BUY_MODES = [1, 10, 'max'];
const buyMode = () => BUY_MODES[World.buyMode % BUY_MODES.length];
const cycleBuyMode = () => { World.buyMode = (World.buyMode + 1) % BUY_MODES.length; return buyMode(); };

/* How many levels the current buy mode would purchase, and what that costs. */
function plannedBuy(i) {
  const s = World.stations[i];
  if (!s) return { n: 0, cost: 0 };
  const mode = buyMode();
  const affordable = bulkAffordable(s.type, s.level, World.money);
  const n = mode === 'max' ? affordable : Math.min(mode, affordable);
  return { n, cost: bulkCost(s.type, s.level, n), want: mode === 'max' ? affordable : mode };
}

function upgradeStation(i, count) {
  const s = World.stations[i];
  if (!s) return false;
  const plan = count ? { n: Math.min(count, bulkAffordable(s.type, s.level, World.money)) } : plannedBuy(i);
  const n = plan.n;
  if (n <= 0) return false;

  const cost = bulkCost(s.type, s.level, n);
  const before = s.level;
  World.money -= cost;
  s.level += n;

  // A bulk buy can cross several milestones; report the highest reached.
  if (milestoneCount(s.level) > milestoneCount(before)) {
    if (Events.milestone) Events.milestone(s, n);
  } else if (Events.upgraded) {
    Events.upgraded(s, n);
  }
  return true;
}

/* Always feed the machine that is furthest behind. Spending on whatever is
   cheapest would pour levels into the drill while the assembler it feeds
   stays at level 1 — a faster drill is worthless if the next machine chokes. */
function upgradeAll() {
  let bought = 0;
  for (let guard = 0; guard < 400; guard++) {
    let best = -1, bestLevel = Infinity, bestCost = Infinity;
    for (let i = 0; i < World.stations.length; i++) {
      const st = World.stations[i];
      if (!st) continue;
      const c = stationCost(st.type, st.level);
      if (c > World.money) continue;
      if (st.level < bestLevel || (st.level === bestLevel && c < bestCost)) {
        bestLevel = st.level; bestCost = c; best = i;
      }
    }
    if (best < 0) break;
    if (!upgradeStation(best, 1)) break;
    bought++;
  }
  return bought;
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
  if (World.level < AUTOCOLLECT_LEVEL || World.money < autocollectCost()) return false;
  World.money -= autocollectCost();
  World.autocollect = true;
  return true;
}

/* ── workers ───────────────────────────────────────────────── */
function syncWorkers() {
  const want = workerCount();
  while (World.workers.length < want) {
    World.workers.push({
      x: IDLE_SPOT.x, y: IDLE_SPOT.y,
      tx: IDLE_SPOT.x, ty: IDLE_SPOT.y,
      job: null, carry: -1, carryN: 0, bob: Math.random() * 6.28, face: 1,
      idleOff: 0, off: 0,
    });
  }
  World.workers.length = want;
  // Fan the crew out so they never pile up on one spot, idle or working.
  World.workers.forEach((w, i) => {
    w.idleOff = (i - (want - 1) / 2) * 0.62;
    w.off = (i - (want - 1) / 2) * 0.3;
  });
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
  const cap = carryCap();
  for (let type = STATIONS.length - 1; type >= 0; type--) {
    for (const s of World.stations) {
      if (!s || s.type !== type) continue;
      const available = s.out - s.outRes;
      if (available <= 0) continue;
      const dest = destinationFor(s);
      if (!dest) continue;
      const room = dest.kind === 'station'
        ? stationCap(dest.station.level) - (dest.station.in + dest.station.inRes)
        : World.dock.cap - dockTotal();
      const take = Math.min(cap, available, room);
      if (take <= 0) continue;
      s.outRes += take;
      if (dest.kind === 'station') dest.station.inRes += take;
      return { from: s, dest, take };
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
      w.tx = c.x + w.off; w.ty = c.y + w.off;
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
    const n = w.job.take;
    s.out -= n; s.outRes -= n;
    w.carry = s.type;                     // carrying PRODUCTS[s.type]
    w.carryN = n;
    w.phase = 'deliver';
    const d = w.job.dest;
    const c = d.kind === 'station' ? approachSpot(d.station.pad) : dockCenter();
    w.tx = c.x + w.off * (d.kind === 'station' ? 1 : 3.4);
    w.ty = c.y + (d.kind === 'station' ? w.off : 0);
  } else if (w.phase === 'deliver') {
    const d = w.job.dest;
    const n = w.carryN;
    if (d.kind === 'station') { d.station.in += n; d.station.inRes -= n; }
    else World.dock.store[w.carry] += n;
    w.carry = -1;
    w.carryN = 0;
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
/* Every open bay holds its own customer, so the yard shows a queue of
   people waiting on you rather than one lonely vehicle. */
function updateTrucks(dt) {
  const bays = bayCount();

  World.truckTimer += dt;
  if (World.truckTimer >= truckGap()) {
    const free = World.trucks.length < bays
      ? BAYS.findIndex((_, i) => i < bays && !World.trucks.some(t => t.bay === i))
      : -1;
    if (free >= 0) {
      World.truckTimer = 0;
      const c = bayCenter(free);
      World.trucks.push({
        bay: free, x: c.x, y: FLOOR_H + 2.2,
        state: 'arriving', load: 0, cap: truckCap(), value: 0,
        patience: PATIENCE, mood: 1, idle: 0,
      });
    }
  }

  for (let i = World.trucks.length - 1; i >= 0; i--) {
    const t = World.trucks[i];
    const parkY = bayCenter(t.bay).y;

    if (t.state === 'arriving') {
      t.y -= 5.5 * dt;
      if (t.y <= parkY) { t.y = parkY; t.state = 'loading'; }
    } else if (t.state === 'loading') {
      t.patience -= dt;
      t.mood = Math.max(0, t.patience / PATIENCE);

      // Pull the most valuable goods off the dock first.
      let moved = 0;
      while (t.load < t.cap && moved < 2) {
        let pick = -1;
        for (let p = PRODUCTS.length - 1; p >= 0; p--) if (World.dock.store[p] > 0) { pick = p; break; }
        if (pick < 0) break;
        World.dock.store[pick]--;
        t.load++;
        t.value += PRODUCTS[pick].value;
        moved++;
      }
      t.idle = moved ? 0 : t.idle + dt;

      if (t.load >= t.cap) { payOut(t); t.state = 'leaving'; }
      else if (t.load > 0 && t.idle > 4.5) {
        // Nothing more is coming right now — take the partial load and pay,
        // rather than blocking the bay while the queue backs up.
        payOut(t);
        t.state = 'leaving';
      } else if (t.patience <= 0) {
        if (t.load > 0) payOut(t);
        else if (Events.lost) Events.lost(t);
        t.state = 'leaving';
      }
    } else {
      t.y += 6.5 * dt;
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
  dropCash(cash, t.x, t.y);
  if (Events.paid) Events.paid(cash, t);
}

/* ── gift crates ───────────────────────────────────────────── */
function updateCrates(dt) {
  World.crateTimer += dt;
  if (World.crateTimer >= CRATE_EVERY / modCrate() && World.crates.length < CRATE_MAX) {
    World.crateTimer = 0;
    // Drop it in the walking aisle, where nothing else is drawn.
    World.crates.push({
      x: 3.1 + Math.random() * 1.8,
      y: 1.2 + Math.random() * 8.0,
      pop: 0,
    });
  }
  for (const c of World.crates) c.pop = Math.min(1, c.pop + dt * 4);
}

/* Opening one either pays a minute of income or starts a free boost. */
function openCrate(i) {
  const c = World.crates[i];
  if (!c) return null;
  World.crates.splice(i, 1);

  const cashReward = Math.max(120, Math.floor(World.rate * 60));
  const giveBoost = World.boost <= 0 && Math.random() < 0.45;
  if (giveBoost) {
    World.boost = boostTime();
    if (Events.crate) Events.crate(c, { boost: boostTime() });
    return { boost: boostTime() };
  }
  World.money += cashReward;
  World.earned += cashReward;
  if (Events.crate) Events.crate(c, { cash: cashReward });
  return { cash: cashReward };
}

/* ── boost ─────────────────────────────────────────────────── */
const boostTime = () => BOOST_TIME * modBoost();

function startBoost() {
  if (World.boostCd > 0 || World.boost > 0) return false;
  World.boost = boostTime();
  World.boostCd = BOOST_COOLDOWN;
  return true;
}

/* ── cash piles ────────────────────────────────────────────── */
function dropCash(amount, atX, atY) {
  const c = dockCenter();
  World.cash.push({
    amount,
    x: atX ?? (c.x + (Math.random() - 0.5) * DOCK.w * 0.7),
    y: (atY ?? c.y) - 0.55,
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
  if (World.boost > 0) World.boost = Math.max(0, World.boost - dt);
  if (World.boostCd > 0) World.boostCd = Math.max(0, World.boostCd - dt);

  // The boost speeds up the factory itself; timers and effects stay real-time.
  const fdt = dt * boostMult();
  for (const s of World.stations) if (s) updateStation(s, fdt);
  for (const w of World.workers) updateWorker(w, fdt);
  updateTrucks(fdt);
  updateCrates(dt);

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
  const auto = World.autocollect;              // a convenience, not progress
  const to = Math.min((World.venue | 0) + 1, VENUES.length - 1);
  newGame(to);
  World.blueprints = bp;
  World.prestiges = pr;
  World.autocollect = auto;
  return gain;
}

/* ── offline earnings ──────────────────────────────────────── */
/* Reports what the night shift made without banking it — the UI shows the
   summary and the player taps to collect. */
function offlineReport() {
  if (!World.lastSeen) return null;
  const away = (Date.now() - World.lastSeen) / 1000;
  const secs = Math.min(away, OFFLINE_CAP_HOURS * 3600);
  if (away < 60 || World.rate <= 0) return null;
  const cash = Math.floor(World.rate * secs * OFFLINE_RATE);
  if (cash <= 0) return null;
  return { cash, away, secs, capped: away > OFFLINE_CAP_HOURS * 3600 };
}

function claimOffline(report) {
  if (!report || !report.cash) return 0;
  World.money += report.cash;
  World.earned += report.cash;
  return report.cash;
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
      venue: World.venue, buyMode: World.buyMode, bp: World.blueprints, pr: World.prestiges,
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

  newGame(d.venue | 0);
  World.money = d.money ?? 250;
  World.earned = d.earned || 0;
  World.shipped = d.shipped || 0;
  World.level = Math.max(1, d.level || 1);
  World.xp = d.xp || 0;
  World.globals = d.globals || {};
  World.autocollect = !!d.auto;
  World.buyMode = d.buyMode | 0;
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

function newGame(venueIndex) {
  World.venue = Math.min(Math.max(0, venueIndex | 0), VENUES.length - 1);
  applyVenue(World.venue);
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
  World.crates.length = 0;
  World.crateTimer = 0;
  World.boost = 0;
  World.boostCd = 0;
  World.rate = 0;
  World.earnAcc = 0;
  World.earnTime = 0;
  buildStation(0);                      // the first drill is free
  World.money = 250;
  // A truck is already parked and waiting, so the very first thing you see is
  // a customer to serve rather than an empty yard.
  const c0 = bayCenter(0);
  World.trucks.push({
    bay: 0, x: c0.x, y: c0.y, state: 'loading',
    load: 0, cap: truckCap(), value: 0, patience: PATIENCE, mood: 1, idle: 0,
  });
  syncWorkers();
}
