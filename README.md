# Factory Forge

A bright, chunky mobile factory tycoon. Mine → transport → refine → sell → expand.

Four materials, four processing stages, unlockable map zones, levels, an upgrade
shop and prestige — wrapped in a soft cream-and-candy art style.

No install, no build step, no dependencies — open `index.html` in a phone browser
and play. Progress saves to `localStorage`.

## The loop

1. Place a **Miner** on an orange ore patch.
2. It digs iron ore.
3. Drag a **Belt** line from the miner.
4. The belt carries ore into a **Box**.
5. Tap **SELL** to convert stored ore into money.
6. Buy more miners, belts and boxes.
7. Repeat, bigger.

## Controls

| Gesture | Action |
| --- | --- |
| Tap a tool, tap the map | Place that machine |
| Drag with **Belt** selected | Lay a whole belt line; dragging out of a miner auto-aims its output |
| Drag with **Remove** selected | Demolish a line of machines (50% refund) |
| Two fingers | Pan and pinch-zoom, at any time |
| **↻** button | Rotate what you place next |
| **Move** tool | One-finger panning |

Keyboard (desktop): `1`–`5` pick tools, `R` rotates, `Space` sells.

## Balance

| | |
| --- | --- |
| Miner | $60, one ore per 1.1 s, buffers 3 |
| Belt | $3, 1.7 tiles/sec |
| Box | $30, holds 400 |
| Iron ore | $6 each |
| Starting cash | $120 |

Miners stall (drill turns red) when their output is blocked, and belts visibly
back up behind a full box — the bottleneck is always the thing that stopped moving.

## Deploying

The repo is a static site with `index.html` at the root — no build step, no
dependencies, nothing to configure. Any static host serves it as-is.

**Vercel (import the repo — recommended, redeploys on every push):**

1. [vercel.com/new](https://vercel.com/new) → **Import** `aymannabeel/aymannabeel`
2. Framework preset: **Other**. Leave build command and output directory empty.
3. **Deploy**.

`vercel.json` sets no-cache headers on the HTML, CSS and JS so a redeploy reaches
players immediately instead of serving a stale factory.

**Vercel (from a terminal on your own machine):**

```sh
git clone <this repo> && cd aymannabeel
npx vercel --prod
```

**Anywhere else:** copy the repo to any static host, or just open
`factory-forge.html` — it is the entire game inlined into one 50 KB file that
runs from a phone, an email attachment or a USB stick.

## Files

```
index.html     shell + HUD markup
style.css      mobile-first UI, safe-area aware
js/core.js     world generation, buildings, item movement, money, save/load
js/render.js   canvas renderer + camera
js/main.js     touch input, build tools, HUD, game loop
```

The simulation is deliberately separated from rendering and input: `update(dt)`
in `core.js` owns every rule of the factory, so new machine types only need an
entry in `TYPES`, an update branch, and a draw function.

## Roadmap

This is Phase 1 — one resource, deliberately small, built to see whether the
core loop is fun before growing it.

- **Phase 2 — processing:** smelter (ore → ingot), press (ingot → plate),
  assembler (plate + gear → product). Recipes make belt layout a puzzle.
- **Phase 3 — automation:** splitters, mergers, underground belts, fast belts, filters.
- **Phase 4 — upgrades:** machine tiers, bigger storage, better efficiency.
- **Phase 5 — power:** coal generators, solar, batteries; unpowered machines stop.
- **Phase 6 — research:** spend produced items to unlock machines and new areas.
- **Endgame:** electronics → computers → cars → rockets → satellites.
