/* ──────────────────────────────────────────────────────────
   Factory Forge — content tables
   Everything the player can unlock, build, upgrade or sell.
   ────────────────────────────────────────────────────────── */

/* Four materials, each richer than the last. A zone is gated behind the
   previous one, so the map itself is the progression track. */
/* `ground` paints the floor of a deposit, `rock` the boulders sitting on it,
   `color`/`hi`/`line` draw the item once it is on a belt. */
const BASES = [
  { id: 'iron',     name: 'Iron',     zone: 'Iron Basin',
    ground: '#b9c6d8', rock: '#7d90ab', color: '#8fa3bd', hi: '#dfe9f5', line: '#4d5f7a', v: 6   },
  { id: 'copper',   name: 'Copper',   zone: 'Copper Ridge',
    ground: '#f5b98d', rock: '#e07a3c', color: '#f0803a', hi: '#ffc79c', line: '#a34a17', v: 24  },
  { id: 'gold',     name: 'Gold',     zone: 'Gold Flats',
    ground: '#f7dd93', rock: '#e8b81f', color: '#f5c525', hi: '#ffeaa0', line: '#a37c0a', v: 95  },
  { id: 'titanium', name: 'Titanium', zone: 'Titanium Rift',
    ground: '#a7e6f2', rock: '#39bfd8', color: '#33c8e0', hi: '#b0f2fb', line: '#187e93', v: 420 },
];

/* Each stage is one machine deeper into the production line and worth
   dramatically more, which is what makes long belt chains pay off. */
const STAGES = [
  { id: 'ore',   name: 'Ore',       mult: 1,  machine: 'miner'     },
  { id: 'ingot', name: 'Ingot',     mult: 4,  machine: 'smelter'   },
  { id: 'plate', name: 'Plate',     mult: 11, machine: 'press'     },
  { id: 'comp',  name: 'Component', mult: 30, machine: 'assembler' },
];

/* An item is a single integer: base * 4 + stage. Cheap to store and to save. */
const itemId    = (base, stage) => base * 4 + stage;
const itemBase  = id => id >> 2;
const itemStage = id => id & 3;
const itemName  = id => `${BASES[itemBase(id)].name} ${STAGES[itemStage(id)].name}`;
const itemValue = id => Math.round(BASES[itemBase(id)].v * STAGES[itemStage(id)].mult);

/* ── Machines ──────────────────────────────────────────────── */
const TYPES = {
  miner:     { name: 'Miner',     cost: 65,      rot: true,  needsOre: true, time: 1.15, stageIn: -1, icon: '⛏️' },
  belt:      { name: 'Belt',      cost: 5,       rot: true,  speed: 1.8,                              icon: '➡️' },
  fastbelt:  { name: 'Fast Belt', cost: 70,      rot: true,  speed: 4.4,                              icon: '⚡' },
  box:       { name: 'Box',       cost: 45,      rot: false, cap: 200,                                icon: '📦' },
  smelter:   { name: 'Smelter',   cost: 450,     rot: true,  time: 2.0,      stageIn: 0,              icon: '🔥' },
  press:     { name: 'Press',     cost: 6000,    rot: true,  time: 2.4,      stageIn: 1,              icon: '🔨' },
  assembler: { name: 'Assembler', cost: 90000,   rot: true,  time: 3.0,      stageIn: 2,              icon: '⚙️' },
};

/* Machines that transform one item into the next stage of the same material. */
const PROCESSORS = ['smelter', 'press', 'assembler'];

/* ── Zones ─────────────────────────────────────────────────── */
/* Concentric rings measured by Chebyshev distance from the map centre, so the
   factory grows outward from where the player starts. */
const ZONES = [
  { base: 0, radius: 10, cost: 0,        level: 1  },
  { base: 1, radius: 17, cost: 4000,     level: 4  },
  { base: 2, radius: 24, cost: 250000,   level: 9  },
  { base: 3, radius: 99, cost: 9000000,  level: 15 },
];

/* ── One-off unlocks (the tycoon "buy pad" list) ───────────── */
const UNLOCKS = [
  { id: 'smelter',   name: 'Smelter',      desc: 'Ore → Ingot. Worth 4× as much.',        cost: 900,      level: 2  },
  { id: 'fastbelt',  name: 'Fast Belt',    desc: 'Moves items 2.4× faster.',              cost: 9000,     level: 5  },
  { id: 'press',     name: 'Press',        desc: 'Ingot → Plate. Worth 11× the ore.',     cost: 40000,    level: 7  },
  { id: 'autosell',  name: 'Auto-Seller',  desc: 'Sells everything in storage, forever.', cost: 300000,   level: 10 },
  { id: 'assembler', name: 'Assembler',    desc: 'Plate → Component. Worth 30× the ore.', cost: 1500000,  level: 12 },
];

/* ── Repeatable upgrades ───────────────────────────────────── */
/* value(n) is the effect at level n; cost(n) is the price of the NEXT level. */
const UPGRADES = [
  { id: 'drill',   name: 'Drill Speed',   icon: '⛏️', desc: 'Miners work faster',
    base: 300,   growth: 1.55, effect: n => 1 + n * 0.15, label: n => `+${Math.round(n * 15)}% mining` },
  { id: 'motor',   name: 'Belt Motors',   icon: '➡️', desc: 'Belts move quicker',
    base: 500,   growth: 1.6,  effect: n => 1 + n * 0.12, label: n => `+${Math.round(n * 12)}% belt speed` },
  { id: 'furnace', name: 'Heat Coils',    icon: '🔥', desc: 'Processing machines run faster',
    base: 1200,  growth: 1.6,  effect: n => 1 + n * 0.15, label: n => `+${Math.round(n * 15)}% processing` },
  { id: 'market',  name: 'Market Deals',  icon: '💰', desc: 'Everything sells for more',
    base: 2500,  growth: 1.75, effect: n => 1 + n * 0.10, label: n => `+${Math.round(n * 10)}% sell price` },
  { id: 'crate',   name: 'Crate Lining',  icon: '📦', desc: 'Boxes hold more',
    base: 400,   growth: 1.5,  effect: n => 1 + n * 0.5,  label: n => `+${Math.round(n * 50)}% storage` },
];

const upgradeCost = (u, n) => Math.floor(u.base * Math.pow(u.growth, n));

/* ── Levels ────────────────────────────────────────────────── */
/* XP is the raw (pre-multiplier) value of everything sold, so deeper
   production lines level you faster than volume alone. */
const xpForLevel = n => Math.floor(90 * Math.pow(1.44, n - 1));

/* ── Prestige ──────────────────────────────────────────────── */
const PRESTIGE_AT = 500000;                 // lifetime earnings needed
const blueprintsFor = earned => Math.floor(Math.sqrt(earned / PRESTIGE_AT));
const blueprintBonus = bp => 1 + bp * 0.2;  // +20% income per blueprint

/* ── Formatting ────────────────────────────────────────────── */
const SUFFIX = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi'];

function fmt(n) {
  n = Math.floor(n);
  if (n < 1000) return String(n);
  let i = 0;
  while (n >= 1000 && i < SUFFIX.length - 1) { n /= 1000; i++; }
  return (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : Math.floor(n)) + SUFFIX[i];
}
const money = n => '$' + fmt(n);
