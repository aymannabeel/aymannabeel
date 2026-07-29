# Factory Forge

A bright, chunky mobile **idle tycoon**. Machines run themselves, workers carry
goods across the floor, trucks pull up and pay — you tap cash and buy upgrades.

No install, no build step, no dependencies — open `index.html` in a phone
browser and play. Progress saves to `localStorage`, and the factory keeps
earning while you're away.

## The loop

1. Your **Drill** produces ore on its own.
2. A **worker** carries it to the loading dock.
3. A **truck** pulls in, loads up and pays.
4. **Tap the cash** it leaves behind.
5. Tap the **bubble** under a machine to upgrade it — faster, bigger trays.
6. **Build the next machine** in the chain; each one multiplies what a truck pays.
7. Level up, hire workers, and eventually open a whole new factory.

## The chain

Every machine feeds the next, and only the deepest one you own ships to the
dock — so unlocking a tier upgrades your entire business at once. In the
opening factory that runs ⛏️ Drill → 🔥 Furnace → 🔨 Press → ⚙️ Assembler,
turning $8 ore into $850 gadgets.

## Factories

Twelve of them. Moving on retools everything: new machines, new products, a new
palette, and prices an order of magnitude higher. The Factories tab in the shop
shows the whole road ahead.

| # | Factory | Chain | Scale |
| --- | --- | --- | --- |
| # | Factory | Chain | Scale | Rule |
| --- | --- | --- | --- | --- |
| 1 | Iron Works | Ore → Ingot → Plate → Gadget | 1× | — |
| 2 | Copper Mill | Copper → Wire → Coil → Motor | 25× | Rush orders — small, constant |
| 3 | Circuit Lab | Silicon → Wafer → Chip → Computer | 600× | Precision — slow, +50% prices |
| 4 | Polymer Plant | Crude → Resin → Casing → Appliance | 15K× | Bulk contracts |
| 5 | Aero Yard | Alloy → Panel → Engine → Aircraft | 400K× | Heavy tooling |
| 6 | Battery Works | Lithium → Cell → Pack → EV | 10M× | Generous suppliers — 2× crates |
| 7 | Robotics Hall | Servo → Limb → Android → Workforce | 250M× | Automated hauling — +3 carry |
| 8 | Fusion Plant | Deuterium → Coil → Reactor → Powerplant | 6B× | High voltage — 75s boosts |
| 9 | Orbital Works | Fuel → Module → Rocket → Satellite | 150B× | Launch windows — rare, +90% |
| 10 | Lunar Base | Regolith → Brick → Habitat → Colony | 4T× | Low gravity — 70% faster crew |
| 11 | Quantum Lab | Qubit → Core → Mind → Singularity | 100T× | Superposition — 80% faster |
| 12 | Dyson Yard | Panel → Array → Swarm → Dyson Sphere | 2.5Qa× | Stellar demand — +140% prices |

Each factory's rule changes how it plays, not just how much it pays.

A Dyson Sphere sells for 2.1 quintillion. You keep your Blueprints and your
Cash Magnet across a move; machines, upgrades and cash reset.

## Machine levels

Machines level with no cap. Every **10th level doubles** that machine outright —
the upgrade bubble turns gold and reads "2× SPEED" when the next level is a
milestone, and each machine wears a star per doubling earned. Hold a bubble to
buy level after level.

## What you tap

| Thing | What it does |
| --- | --- |
| Cash on the dock | Collects it (or buy the **Cash Magnet** to automate) |
| Green bubble under a machine | Upgrades it — **hold to buy over and over** |
| ×1 / ×10 / MAX button | How many levels each tap buys |
| Gold bubble on an empty pad | Builds the next machine |
| 🎁 Crate on the floor | Opens for a cash bonus or a free 2× boost |
| ⚡ 2× Speed | Doubles the whole factory for 30s, then cools down |
| 🛒 Shop | Hire workers, faster boots, more truck bays, better prices |
| New Factory tab | Prestige: reset for permanent **Blueprints** (+25% income each) |

## The yard

Up to three trucks wait at once, each with its own order and a mood face that
sours as it waits. A truck leaves the moment it is full, or once the goods stop
coming — so bays turn over fast and payouts keep landing. Let one wait too long
with nothing to load and it pulls away annoyed. More bays open as you upgrade
shipping.

Locked pads show the level they need. Levels come from XP, and XP comes from
shipping — so deeper production levels you faster than raw volume.

## Idle

Trucks keep arriving whether or not you're watching, cash piles wait on the
dock, and the oldest pile self-collects so nothing is ever lost. Close the tab
and the night shift pays out when you return, up to 3 hours.

## Deploying

Static site with `index.html` at the root — no build step. On Vercel: import the
repo, Framework Preset **Other**, leave build command and output directory
empty. `vercel.json` sets no-cache headers so redeploys reach players straight
away.

`factory-forge.html` is the same game inlined into one file — run `node build.js`
to regenerate it after changing anything in `js/`.

## Files

```
index.html     shell + HUD markup
style.css      chunky mobile UI, safe-area aware
js/data.js     products, machines, floor layout, upgrade curves
js/core.js     stations, workers, trucks, cash, economy, save/load, offline
js/render.js   canvas renderer, particles, tap targets
js/ui.js       HUD, shop, tutorial, feedback
js/main.js     tap handling and the game loop
build.js       inlines everything into factory-forge.html
```

The simulation is kept free of presentation: `update(dt)` in `core.js` owns
every rule, and fires `Events` that `ui.js` turns into confetti, coins and
banners. A new machine is a row in `STATIONS`, a pad in `PADS`, and a colour.
