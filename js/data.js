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
  { id:'iron', name:'Iron Works', tagline:'Rock into gadgets', scale:1,
    floorA:'#f6e7c6', floorB:'#efdcb5', outside:'#c9bda2',
    products:[
      {name:'Ore',      color:'#8fa3bd', hi:'#dfe9f5', line:'#4d5f7a'},
      {name:'Ingot',    color:'#f0803a', hi:'#ffc79c', line:'#a34a17'},
      {name:'Plate',    color:'#f5c525', hi:'#ffeaa0', line:'#a37c0a'},
      {name:'Gadget',   color:'#33c8e0', hi:'#b0f2fb', line:'#187e93'}],
    stations:[
      {name:'Drill',     icon:'⛏️', skin:['#a8bcd6','#6d84a5','#41536e']},
      {name:'Furnace',   icon:'🔥', skin:['#ffa268','#ef6b3a','#a83f1c']},
      {name:'Press',     icon:'🔨', skin:['#b0a3f2','#7f6ad8','#54459b']},
      {name:'Assembler', icon:'⚙️', skin:['#68e0b6','#33b389','#1f7a5c']}] },

  { id:'copper', name:'Copper Mill', tagline:'Wire into motors', scale:25, modName:'Rush orders', mod:{ gap:0.6, cap:0.6 },
    floorA:'#f9e3d0', floorB:'#f2d5bd', outside:'#c9a98e',
    products:[
      {name:'Copper',   color:'#e08a52', hi:'#ffc9a3', line:'#a3521f'},
      {name:'Wire',     color:'#f0b45a', hi:'#ffe0ab', line:'#a3721a'},
      {name:'Coil',     color:'#d97b6a', hi:'#ffb8a8', line:'#9c3f2e'},
      {name:'Motor',    color:'#7f9fd8', hi:'#c6d9f7', line:'#3d5c96'}],
    stations:[
      {name:'Pit',      icon:'⛏️', skin:['#e8a878','#c47a45','#8a4a1e']},
      {name:'Drawer',   icon:'🧵', skin:['#ffd08f','#e0a53f','#9c7112']},
      {name:'Winder',   icon:'🌀', skin:['#f0958f','#d1615a','#93332c']},
      {name:'Motorworks',icon:'🔩',skin:['#a8bfe8','#6485c4','#33528f']}] },

  { id:'circuit', name:'Circuit Lab', tagline:'Sand into computers', scale:600, modName:'Precision work', mod:{ speed:0.75, price:1.5 },
    floorA:'#e6f1f7', floorB:'#d7e8f1', outside:'#a9bfcc',
    products:[
      {name:'Silicon',  color:'#9aa7b5', hi:'#e2eaf2', line:'#54616e'},
      {name:'Wafer',    color:'#7fd0a8', hi:'#c8f2df', line:'#33805f'},
      {name:'Chip',     color:'#5fb2f0', hi:'#c2e5ff', line:'#2a6ba3'},
      {name:'Computer', color:'#b98cf0', hi:'#e3d0ff', line:'#6a3fa8'}],
    stations:[
      {name:'Quarry',   icon:'🪨', skin:['#c3cedb','#8b99a8','#5a6673']},
      {name:'Puller',   icon:'💧', skin:['#8fe3bd','#43b98b','#22755a']},
      {name:'Etcher',   icon:'⚡', skin:['#87c9f7','#3f92d4','#215f92']},
      {name:'Bench',    icon:'🖥️', skin:['#cba8f7','#9163d8','#5b3897']}] },

  { id:'polymer', name:'Polymer Plant', tagline:'Crude into appliances', scale:15000, modName:'Bulk contracts', mod:{ cap:1.8, gap:1.3, price:1.15 },
    floorA:'#eaf0e2', floorB:'#dde7d2', outside:'#a8b89b',
    products:[
      {name:'Crude',    color:'#6b6357', hi:'#b8ada0', line:'#3a352d'},
      {name:'Resin',    color:'#e8d06a', hi:'#fff0b0', line:'#9c8418'},
      {name:'Casing',   color:'#7fc98f', hi:'#c8f0d2', line:'#357a45'},
      {name:'Appliance',color:'#6fb8e8', hi:'#c2e6fa', line:'#2c6f9c'}],
    stations:[
      {name:'Derrick',  icon:'🛢️', skin:['#8f877a','#5f584d','#38332b']},
      {name:'Cracker',  icon:'⚗️', skin:['#ffe89a','#dcc040','#9c8412']},
      {name:'Moulder',  icon:'🧊', skin:['#a3e0b0','#5fb875','#2f7a42']},
      {name:'Line',     icon:'🧺', skin:['#9fd6f2','#5aa3cc','#2c6b8f']}] },

  { id:'aero', name:'Aero Yard', tagline:'Alloy into aircraft', scale:400000, modName:'Heavy tooling', mod:{ speed:1.3, cap:1.2 },
    floorA:'#efeaf7', floorB:'#e3ddf1', outside:'#b6aec9',
    products:[
      {name:'Alloy',    color:'#a9b4c4', hi:'#e6ecf5', line:'#5b6675'},
      {name:'Panel',    color:'#f2a06a', hi:'#ffd0ad', line:'#a55b2a'},
      {name:'Engine',   color:'#ef7b7b', hi:'#ffc3c3', line:'#a33c3c'},
      {name:'Aircraft', color:'#6fd0ef', hi:'#c3edfa', line:'#28809c'}],
    stations:[
      {name:'Smelter',  icon:'🏭', skin:['#c4cedd','#8794a6','#57626f']},
      {name:'Shaper',   icon:'🪚', skin:['#ffb587','#e88347','#a3521f']},
      {name:'Turbine',  icon:'🌀', skin:['#ff9d9d','#e35f5f','#9c3232']},
      {name:'Hangar',   icon:'✈️', skin:['#8fdcf5','#43aacd','#22708c']}] },

  { id:'battery', name:'Battery Works', tagline:'Lithium into EVs', scale:10000000, modName:'Generous suppliers', mod:{ crate:2.2, price:1.1 },
    floorA:'#e6f4ee', floorB:'#d7ece3', outside:'#9fc2b3',
    products:[
      {name:'Lithium',  color:'#c8d4d8', hi:'#eef5f7', line:'#6d7a7f'},
      {name:'Cell',     color:'#6fd6b0', hi:'#c2f5e4', line:'#2d8a6b'},
      {name:'Pack',     color:'#5fa8e0', hi:'#c0e2f7', line:'#2a6390'},
      {name:'EV',       color:'#e88fb8', hi:'#ffcde2', line:'#a33f6b'}],
    stations:[
      {name:'Brine',    icon:'🧂', skin:['#dde7ea','#a5b4b9','#6b787d']},
      {name:'Cellworks',icon:'🔋', skin:['#8fe8c8','#4bb894','#22755c']},
      {name:'Packer',   icon:'📦', skin:['#8fc6ea','#4d8fc4','#265b87']},
      {name:'Garage',   icon:'🚗', skin:['#f5aacb','#d1699a','#8f3663']}] },

  { id:'robot', name:'Robotics Hall', tagline:'Servos into a workforce', scale:250000000, modName:'Automated hauling', mod:{ carry:3, speed:1.1 },
    floorA:'#f0eee6', floorB:'#e4e0d5', outside:'#b0aa9a',
    products:[
      {name:'Servo',    color:'#a8a8b5', hi:'#e6e6f0', line:'#5c5c6b'},
      {name:'Limb',     color:'#e0a86a', hi:'#ffd9ab', line:'#96631f'},
      {name:'Android',  color:'#8fd0d8', hi:'#cdeff3', line:'#3c7f88'},
      {name:'Workforce',color:'#c98fe8', hi:'#ecd2f7', line:'#7a3f9c'}],
    stations:[
      {name:'Machining',icon:'🔧', skin:['#c4c4d0','#8f8f9e','#5c5c6b']},
      {name:'Foundry',  icon:'🦾', skin:['#f5c48f','#cc9350','#8a5c1e']},
      {name:'Assembly', icon:'🤖', skin:['#a8e2e8','#5aa8b2','#2f6d75']},
      {name:'Academy',  icon:'🧠', skin:['#dcaaf2','#a865c9','#6b3387']} ] },

  { id:'fusion', name:'Fusion Plant', tagline:'Deuterium into power', scale:6000000000, modName:'High voltage', mod:{ boost:2.5, speed:1.2 },
    floorA:'#e4eef8', floorB:'#d5e3f2', outside:'#9db2c9',
    products:[
      {name:'Deuterium',color:'#8fd8f0', hi:'#cdf0fa', line:'#2f7f9c'},
      {name:'Coil',     color:'#c8a8f0', hi:'#e8d6ff', line:'#6b3fa3'},
      {name:'Reactor',  color:'#f0c86a', hi:'#ffeab0', line:'#a3831a'},
      {name:'Powerplant',color:'#6fe0a8',hi:'#c6f7dd', line:'#2a8f5f'}],
    stations:[
      {name:'Extractor',icon:'💧', skin:['#a8e6f7','#5aaecc','#2c7189']},
      {name:'Magnet',   icon:'🧲', skin:['#dcc2ff','#9d70d8','#5f3d96']},
      {name:'Core',     icon:'☢️', skin:['#ffe0a0','#e0b445','#9c7c12']},
      {name:'Grid',     icon:'🔌', skin:['#96f0c2','#4dbd8a','#227a56']} ] },

  { id:'orbital', name:'Orbital Works', tagline:'Fuel into satellites', scale:150000000000, modName:'Launch windows', mod:{ gap:1.6, cap:1.6, price:1.9 },
    floorA:'#eae6f8', floorB:'#ded8f2', outside:'#a9a2c9',
    products:[
      {name:'Fuel',     color:'#8ee0a8', hi:'#cdf7da', line:'#348a52'},
      {name:'Module',   color:'#f2d06a', hi:'#ffeeb5', line:'#a3841a'},
      {name:'Rocket',   color:'#ef8a6a', hi:'#ffcbb8', line:'#a34728'},
      {name:'Satellite',color:'#8fb5ff', hi:'#d3e2ff', line:'#3a5aa8'}],
    stations:[
      {name:'Refinery', icon:'⛽', skin:['#a8e8bd','#5cba7d','#2f7a4a']},
      {name:'Fabricator',icon:'🧱',skin:['#ffe08f','#e0b53f','#9c7a12']},
      {name:'Silo',     icon:'🚀', skin:['#ffab8f','#e0704a','#9c3f22']},
      {name:'Launchpad',icon:'🛰️', skin:['#a8c6ff','#5f83d8','#2f4a97']} ] },

  { id:'lunar', name:'Lunar Base', tagline:'Regolith into colonies', scale:4000000000000, modName:'Low gravity', mod:{ walk:1.7, carry:1 },
    floorA:'#eeeef2', floorB:'#e2e2e8', outside:'#a8a8b2',
    products:[
      {name:'Regolith', color:'#b5b5bd', hi:'#e8e8ee', line:'#66666f'},
      {name:'Brick',    color:'#d8c0a0', hi:'#f5e6d2', line:'#8a7050'},
      {name:'Habitat',  color:'#8fd8c0', hi:'#cdf2e6', line:'#3a8a72'},
      {name:'Colony',   color:'#a8b8f0', hi:'#dde3ff', line:'#4a5aa8'}],
    stations:[
      {name:'Scooper',  icon:'🌕', skin:['#d0d0d8','#9a9aa5','#63636d']},
      {name:'Kiln',     icon:'🧱', skin:['#eed6b8','#c2a37e','#7f6444']},
      {name:'Dome',     icon:'🏠', skin:['#a8e6d2','#5cb89c','#2f7a63']},
      {name:'Township', icon:'🏙️', skin:['#c2ccf7','#7085d8','#3f4f96']} ] },

  { id:'quantum', name:'Quantum Lab', tagline:'Qubits into minds', scale:100000000000000, modName:'Superposition', mod:{ speed:1.8, cap:1.4, gap:0.8 },
    floorA:'#eee6f8', floorB:'#e2d8f2', outside:'#aa9cc9',
    products:[
      {name:'Qubit',    color:'#a8c0ff', hi:'#dde6ff', line:'#4a5fa8'},
      {name:'Core',     color:'#e0a8f0', hi:'#f7dcff', line:'#8f3fa3'},
      {name:'Mind',     color:'#8ff0d8', hi:'#ccfaf0', line:'#2f9c85'},
      {name:'Singularity',color:'#ffd06a',hi:'#ffeeb5',line:'#a3831a'}],
    stations:[
      {name:'Trap',     icon:'🔮', skin:['#c2d2ff','#7089d8','#3f5296']},
      {name:'Entangler',icon:'✨', skin:['#eec2f7','#b56fd1','#753f8f']},
      {name:'Lattice',  icon:'🧬', skin:['#a8f7e2','#4dc4a8','#22806d']},
      {name:'Ascender', icon:'🌌', skin:['#ffe2a0','#e0bb45','#9c8012']} ] },

  { id:'dyson', name:'Dyson Yard', tagline:'Panels into a star', scale:2500000000000000, modName:'Stellar demand', mod:{ price:2.4, crate:1.5 },
    floorA:'#f7eede', floorB:'#f0e2ca', outside:'#c4ab84',
    products:[
      {name:'Panel',    color:'#ffd66a', hi:'#fff0b5', line:'#a3831a'},
      {name:'Array',    color:'#ffab5a', hi:'#ffd9ab', line:'#a35f14'},
      {name:'Swarm',    color:'#ff8f8f', hi:'#ffcbcb', line:'#a33636'},
      {name:'Dyson Sphere',color:'#ffe9a0',hi:'#fffae0',line:'#a38a1a'}],
    stations:[
      {name:'Foundry',  icon:'🟡', skin:['#ffe2a0','#e0bb45','#9c8012']},
      {name:'Weaver',   icon:'🕸️', skin:['#ffc99a','#e08f4d','#9c5c1e']},
      {name:'Swarmyard',icon:'🐝', skin:['#ffb0b0','#e06868','#9c3535']},
      {name:'Starlift', icon:'☀️', skin:['#fff2c2','#e8cf6a','#a8931f']} ] },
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

/* Per-factory rules. Each key defaults to neutral, and values above 1 always
   mean "more of that thing" so the tables read the same way everywhere. */
const vmod = () => venue().mod || {};
const modSpeed = () => vmod().speed || 1;   // machine speed
const modWalk  = () => vmod().walk  || 1;   // worker speed
const modCarry = () => vmod().carry || 0;   // extra items per trip
const modGap   = () => vmod().gap   || 1;   // time between trucks
const modCap   = () => vmod().cap   || 1;   // order size
const modPrice = () => vmod().price || 1;   // what goods sell for
const modCrate = () => vmod().crate || 1;   // crate frequency
const modBoost = () => vmod().boost || 1;   // boost duration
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

const COST_GROWTH = 1.19;
const stationCost = (type, level) => Math.floor(STATIONS[type].upBase * Math.pow(COST_GROWTH, level - 1));

/* Costs are geometric, so bulk buys use the closed form rather than looping —
   at MAX with quintillions of cash a loop would run for ever. */
function bulkCost(type, level, n) {
  if (n <= 0) return 0;
  const first = STATIONS[type].upBase * Math.pow(COST_GROWTH, level - 1);
  return Math.floor(first * (Math.pow(COST_GROWTH, n) - 1) / (COST_GROWTH - 1));
}

const BULK_LIMIT = 500;                  // one purchase never buys more than this

function bulkAffordable(type, level, cash) {
  const first = STATIONS[type].upBase * Math.pow(COST_GROWTH, level - 1);
  if (cash < first) return 0;
  const n = Math.log(1 + (cash * (COST_GROWTH - 1)) / first) / Math.log(COST_GROWTH);
  let k = Math.min(BULK_LIMIT, Math.floor(n));
  // Guard the edges of the floating-point maths in both directions.
  while (k > 0 && bulkCost(type, level, k) > cash) k--;
  while (k < BULK_LIMIT && bulkCost(type, level, k + 1) <= cash) k++;
  return k;
}
const padCost = i => Math.round(PADS[i].cost * venueScale());
const stationTime = (type, level) =>
  STATIONS[type].time / ((1 + (level - 1) * 0.09) * milestoneMult(level) * modSpeed());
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
const SUFFIX = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc', 'No', 'Dc', 'Ud'];

function fmt(n) {
  n = Math.floor(n);
  if (n < 1000) return String(n);
  let i = 0;
  while (n >= 1000 && i < SUFFIX.length - 1) { n /= 1000; i++; }
  return (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : Math.floor(n)) + SUFFIX[i];
}
const money = n => '$' + fmt(n);
