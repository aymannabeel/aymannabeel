/* ──────────────────────────────────────────────────────────
   Factory Forge — content tables
   An idle tycoon: stations produce, workers carry, trucks pay.
   ────────────────────────────────────────────────────────── */

/* The production chain. Each station turns the previous product into the
   next one, and every step is worth far more than the one before it. */
const PRODUCTS = [
  { id: 'ore',    name: 'Ore',    value: 8,   color: '#8fa3bd', hi: '#dfe9f5', line: '#4d5f7a' },
  { id: 'ingot',  name: 'Ingot',  value: 38,  color: '#f0803a', hi: '#ffc79c', line: '#a34a17' },
  { id: 'plate',  name: 'Plate',  value: 175, color: '#f5c525', hi: '#ffeaa0', line: '#a37c0a' },
  { id: 'gadget', name: 'Gadget', value: 850, color: '#33c8e0', hi: '#b0f2fb', line: '#187e93' },
];

/* A station of type k makes PRODUCTS[k] and eats PRODUCTS[k-1]. */
const STATIONS = [
  { id: 'drill',     name: 'Drill',     icon: '⛏️', time: 2.4, upBase: 90,     skin: ['#a8bcd6', '#6d84a5', '#41536e'] },
  { id: 'furnace',   name: 'Furnace',   icon: '🔥', time: 2.8, upBase: 700,    skin: ['#ffa268', '#ef6b3a', '#a83f1c'] },
  { id: 'press',     name: 'Press',     icon: '🔨', time: 3.2, upBase: 18000,  skin: ['#b0a3f2', '#7f6ad8', '#54459b'] },
  { id: 'assembler', name: 'Assembler', icon: '⚙️', time: 3.6, upBase: 420000, skin: ['#68e0b6', '#33b389', '#1f7a5c'] },
];

/* ── Floor layout ──────────────────────────────────────────── */
/* Measured in tiles. The whole floor is scaled to fit the phone screen, so
   there is no camera to manage — everything is always visible. */
const FLOOR_W = 8;
const FLOOR_H = 14.1;
const ST_SIZE = 2.2;

/* Two columns with a walking aisle between them, dock across the bottom. */
const PADS = [
  { type: 0, x: 0.55, y: 0.35, cost: 0,        level: 1  },
  { type: 1, x: 0.55, y: 2.95, cost: 350,      level: 2  },
  { type: 0, x: 5.25, y: 0.35, cost: 3500,     level: 3  },
  { type: 2, x: 0.55, y: 5.55, cost: 20000,    level: 5  },
  { type: 1, x: 5.25, y: 2.95, cost: 90000,    level: 7  },
  { type: 3, x: 0.55, y: 8.15, cost: 500000,   level: 9  },
  { type: 2, x: 5.25, y: 5.55, cost: 4000000,  level: 12 },
  { type: 3, x: 5.25, y: 8.15, cost: 40000000, level: 15 },
];

/* A loading platform across the bottom, with a yard of truck bays below it so
   waiting customers are always visible. */
const DOCK = { x: 0.4, y: 10.85, w: 7.2, h: 1.0 };
const BAYS = [
  { x: 0.45, y: 12.15 },
  { x: 2.95, y: 12.15 },
  { x: 5.45, y: 12.15 },
];
const BAY_W = 2.1, BAY_H = 1.5;
const IDLE_SPOT = { x: 4.0, y: 9.9 };

/* Trucks wait this long before giving up and pulling away. */
const PATIENCE = 32;

/* Gift crates drop on the floor and are opened with a tap. */
const CRATE_EVERY = 70;
const CRATE_MAX = 2;

/* Free speed boost, on a cooldown. */
const BOOST_TIME = 30;
const BOOST_COOLDOWN = 120;
const BOOST_MULT = 2;

/* ── Global upgrades ───────────────────────────────────────── */
const GLOBALS = [
  { id: 'hire',  name: 'Hire Worker',  icon: '🧑‍🏭', base: 900,  growth: 3.1, max: 5,
    desc: 'Another pair of hands on the floor',
    label: n => `${n + 1} worker${n ? 's' : ''}` },
  { id: 'boots', name: 'Fast Boots',   icon: '👟', base: 500,  growth: 1.65,
    desc: 'Workers move quicker',
    effect: n => 1 + n * 0.16, label: n => `+${Math.round(n * 16)}% walk speed` },
  { id: 'truck', name: 'Bigger Trucks', icon: '🚚', base: 1800, growth: 1.8,
    desc: 'Trucks arrive sooner and haul more',
    effect: n => 1 + n * 0.2,  label: n => `+${Math.round(n * 20)}% shipping` },
  { id: 'deal',  name: 'Better Deals', icon: '🤝', base: 4000, growth: 1.95,
    desc: 'Everything sells for more',
    effect: n => 1 + n * 0.12, label: n => `+${Math.round(n * 12)}% prices` },
];

const globalCost = (g, n) => Math.floor(g.base * Math.pow(g.growth, n));

const AUTOCOLLECT_COST = 30000;
const AUTOCOLLECT_LEVEL = 6;

/* Station upgrades follow a classic idle curve — always affordable soon. */
const stationCost = (type, level) => Math.floor(STATIONS[type].upBase * Math.pow(1.19, level - 1));
const stationTime = (type, level) => STATIONS[type].time / (1 + (level - 1) * 0.09);
const stationCap  = level => 3 + Math.floor((level - 1) / 4);

/* ── Levels ────────────────────────────────────────────────── */
const xpForLevel = n => Math.floor(140 * Math.pow(1.52, n - 1));

/* ── Prestige ──────────────────────────────────────────────── */
const PRESTIGE_AT = 750000;
const blueprintsFor = earned => Math.floor(Math.sqrt(earned / PRESTIGE_AT));
const blueprintBonus = bp => 1 + bp * 0.25;

/* ── Idle ──────────────────────────────────────────────────── */
const OFFLINE_CAP_HOURS = 3;
const OFFLINE_RATE = 0.5;          // fraction of live earnings paid while away

/* ── Formatting ────────────────────────────────────────────── */
const SUFFIX = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx'];

function fmt(n) {
  n = Math.floor(n);
  if (n < 1000) return String(n);
  let i = 0;
  while (n >= 1000 && i < SUFFIX.length - 1) { n /= 1000; i++; }
  return (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : Math.floor(n)) + SUFFIX[i];
}
const money = n => '$' + fmt(n);
