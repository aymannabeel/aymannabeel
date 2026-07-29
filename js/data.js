/* ──────────────────────────────────────────────────────────
   Factory Forge — content tables
   An idle tycoon: stations produce, workers carry, trucks pay.
   ────────────────────────────────────────────────────────── */

/* ── Venues ────────────────────────────────────────────────── */
/* Each prestige moves the whole operation to a new themed factory with its
   own products, machines and palette — the long-run progression. */

const BASE_VALUES = [8, 38, 175, 850];       // per stage, before the venue scale
const ST_TIME     = [1.9, 2.8, 3.2, 3.6];   // the first machine is quick, to open fast
const ST_UPBASE   = [90, 700, 18000, 420000];

const VENUES = [
  {
    id: 'iron', name: 'Iron Works', tagline: 'Rock into gadgets', scale: 1,
    floorA: '#f6e7c6', floorB: '#efdcb5', outside: '#c9bda2',
    products: [
      { name: 'Ore',      color: '#8fa3bd', hi: '#dfe9f5', line: '#4d5f7a' },
      { name: 'Ingot',    color: '#f0803a', hi: '#ffc79c', line: '#a34a17' },
      { name: 'Plate',    color: '#f5c525', hi: '#ffeaa0', line: '#a37c0a' },
      { name: 'Gadget',   color: '#33c8e0', hi: '#b0f2fb', line: '#187e93' },
    ],
    stations: [
      { name: 'Drill',     icon: '⛏️', skin: ['#a8bcd6', '#6d84a5', '#41536e'] },
      { name: 'Furnace',   icon: '🔥', skin: ['#ffa268', '#ef6b3a', '#a83f1c'] },
      { name: 'Press',     icon: '🔨', skin: ['#b0a3f2', '#7f6ad8', '#54459b'] },
      { name: 'Assembler', icon: '⚙️', skin: ['#68e0b6', '#33b389', '#1f7a5c'] },
    ],
  },
  {
    id: 'circuit', name: 'Circuit Lab', tagline: 'Sand into computers', scale: 30,
    floorA: '#e6f1f7', floorB: '#d7e8f1', outside: '#a9bfcc',
    products: [
      { name: 'Silicon',  color: '#9aa7b5', hi: '#e2eaf2', line: '#54616e' },
      { name: 'Wafer',    color: '#7fd0a8', hi: '#c8f2df', line: '#33805f' },
      { name: 'Chip',     color: '#5fb2f0', hi: '#c2e5ff', line: '#2a6ba3' },
      { name: 'Computer', color: '#b98cf0', hi: '#e3d0ff', line: '#6a3fa8' },
    ],
    stations: [
      { name: 'Quarry',  icon: '🪨', skin: ['#c3cedb', '#8b99a8', '#5a6673'] },
      { name: 'Puller',  icon: '💧', skin: ['#8fe3bd', '#43b98b', '#22755a'] },
      { name: 'Etcher',  icon: '⚡', skin: ['#87c9f7', '#3f92d4', '#215f92'] },
      { name: 'Bench',   icon: '🖥️', skin: ['#cba8f7', '#9163d8', '#5b3897'] },
    ],
  },
  {
    id: 'aero', name: 'Aero Yard', tagline: 'Alloy into aircraft', scale: 900,
    floorA: '#efeaf7', floorB: '#e3ddf1', outside: '#b6aec9',
    products: [
      { name: 'Alloy',    color: '#a9b4c4', hi: '#e6ecf5', line: '#5b6675' },
      { name: 'Panel',    color: '#f2a06a', hi: '#ffd0ad', line: '#a55b2a' },
      { name: 'Engine',   color: '#ef7b7b', hi: '#ffc3c3', line: '#a33c3c' },
      { name: 'Aircraft', color: '#6fd0ef', hi: '#c3edfa', line: '#28809c' },
    ],
    stations: [
      { name: 'Smelter', icon: '🏭', skin: ['#c4cedd', '#8794a6', '#57626f'] },
      { name: 'Shaper',  icon: '🪚', skin: ['#ffb587', '#e88347', '#a3521f'] },
      { name: 'Turbine', icon: '🌀', skin: ['#ff9d9d', '#e35f5f', '#9c3232'] },
      { name: 'Hangar',  icon: '✈️', skin: ['#8fdcf5', '#43aacd', '#22708c'] },
    ],
  },
  {
    id: 'orbital', name: 'Orbital Works', tagline: 'Fuel into satellites', scale: 40000,
    floorA: '#eae6f8', floorB: '#ded8f2', outside: '#a9a2c9',
    products: [
      { name: 'Fuel',      color: '#8ee0a8', hi: '#cdf7da', line: '#348a52' },
      { name: 'Module',    color: '#f2d06a', hi: '#ffeeb5', line: '#a3841a' },
      { name: 'Rocket',    color: '#ef8a6a', hi: '#ffcbb8', line: '#a34728' },
      { name: 'Satellite', color: '#8fb5ff', hi: '#d3e2ff', line: '#3a5aa8' },
    ],
    stations: [
      { name: 'Refinery',   icon: '⛽', skin: ['#a8e8bd', '#5cba7d', '#2f7a4a'] },
      { name: 'Fabricator', icon: '🧱', skin: ['#ffe08f', '#e0b53f', '#9c7a12'] },
      { name: 'Silo',       icon: '🚀', skin: ['#ffab8f', '#e0704a', '#9c3f22'] },
      { name: 'Launchpad',  icon: '🛰️', skin: ['#a8c6ff', '#5f83d8', '#2f4a97'] },
    ],
  },
];

/* PRODUCTS and STATIONS are filled in from the active venue. They are mutated
   in place so every existing reference keeps pointing at the live tables. */
const PRODUCTS = [];
const STATIONS = [];

function applyVenue(i) {
  const v = VENUES[Math.min(i | 0, VENUES.length - 1)];
  PRODUCTS.length = 0;
  v.products.forEach((p, k) => PRODUCTS.push({ ...p, value: Math.round(BASE_VALUES[k] * v.scale) }));
  STATIONS.length = 0;
  v.stations.forEach((st, k) => STATIONS.push({ ...st, time: ST_TIME[k], upBase: Math.round(ST_UPBASE[k] * v.scale) }));
  return v;
}

const venue = () => VENUES[Math.min(World.venue | 0, VENUES.length - 1)];
const venueScale = () => venue().scale;
const nextVenue = () => VENUES[Math.min((World.venue | 0) + 1, VENUES.length - 1)];
const atLastVenue = () => (World.venue | 0) >= VENUES.length - 1;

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
    desc: 'Workers move quicker, and carry one more every 4 levels',
    effect: n => 1 + n * 0.16,
    label: n => `+${Math.round(n * 16)}% speed · carries ${2 + Math.floor(n / 4)}` },
  { id: 'truck', name: 'Bigger Trucks', icon: '🚚', base: 1800, growth: 1.8,
    desc: 'Trucks arrive sooner and haul more',
    effect: n => 1 + n * 0.2,  label: n => `+${Math.round(n * 20)}% shipping` },
  { id: 'deal',  name: 'Better Deals', icon: '🤝', base: 4000, growth: 1.95,
    desc: 'Everything sells for more',
    effect: n => 1 + n * 0.12, label: n => `+${Math.round(n * 12)}% prices` },
];

const globalCost = (g, n) => Math.floor(g.base * Math.pow(g.growth, n) * venueScale());

const AUTOCOLLECT_BASE = 30000;
const autocollectCost = () => Math.floor(AUTOCOLLECT_BASE * venueScale());
const AUTOCOLLECT_LEVEL = 6;

/* Station upgrades follow a classic idle curve — always affordable soon. */
/* Every 10th level is a milestone that doubles the machine outright, so there
   is always a target worth saving for instead of a flat trickle. */
const MILESTONE_EVERY = 10;
const milestoneMult = level => Math.pow(2, Math.floor(level / MILESTONE_EVERY));
const milestoneCount = level => Math.floor(level / MILESTONE_EVERY);
const isMilestone = level => level > 0 && level % MILESTONE_EVERY === 0;
const toMilestone = level => MILESTONE_EVERY - (level % MILESTONE_EVERY);

const stationCost = (type, level) => Math.floor(STATIONS[type].upBase * Math.pow(1.19, level - 1));
const padCost = i => Math.round(PADS[i].cost * venueScale());
const stationTime = (type, level) =>
  STATIONS[type].time / ((1 + (level - 1) * 0.09) * milestoneMult(level));
const stationCap  = level => 3 + Math.floor((level - 1) / 4);

/* ── Levels ────────────────────────────────────────────────── */
const xpForLevel = n => Math.floor(45 * Math.pow(1.5, n - 1));

/* ── Prestige ──────────────────────────────────────────────── */
const PRESTIGE_AT = 750000;
const prestigeAt = () => PRESTIGE_AT * venueScale();
const blueprintsFor = earned => Math.floor(Math.sqrt(earned / prestigeAt()));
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
