# Beamline

An 8-bit lane-hopping space shooter built in React, inspired by the classic 1980s beam-riding shooters (Activision's *Beamrider*, 1984). All art, sound and code are original.

**Play:** https://ckatselas.github.io/beamline/

Runs in any modern browser. On iPhone it installs to the Home Screen and works offline.

![Enemies](docs/enemies.png)

## Play on iPhone (offline)

1. Open https://ckatselas.github.io/beamline/ in **Safari**.
2. Tap Share, then **Add to Home Screen**.
3. Launch it once from the icon while online. After that it works in flight mode.

If there's no sound, check the ring/silent switch: iOS mutes web audio in silent mode.

## How to play

Five beams run from the horizon down to your ship. Hop between them, shoot **15 saucers** to clear a sector, then torpedo the **Sentinel** mothership as it crosses the horizon for a big bonus.

| Control | Touch | Keyboard |
|---|---|---|
| Move between beams | ◀ ▶ | ← → or A D |
| Laser (hold to auto-fire) | FIRE | Space or Z |
| Torpedo (3 per sector) | TORP | ↑ or X/W |
| Pause | ❚❚ | P or Esc |

Lasers stop saucers and a few other enemies. Torpedoes destroy anything, and they're the only thing that can hurt the Sentinel. A new enemy type joins every other sector, up to sector 16.

## Enemies

| Sector | Enemy | Movement | Beat it with |
|---|---|---|---|
| 1 | Saucer | Hovers partway down the screen, slides between beams, fires down its beam, sometimes dives at you | Laser or torpedo |
| 1 | Life orb | Drifts down a beam | Fly into it for +1 life. Shooting it turns it into a deadly shard |
| 1 | Sentinel | Crosses the horizon after the 15th saucer, dropping rocks | Torpedo only |
| 2 | Sentinel escort pod | Weaves under the Sentinel and blocks torpedoes (2 pods from sector 8) | Torpedo |
| 2 | Rock | Falls straight down one beam | Dodge or torpedo |
| 4 | Bonus ship | Crosses the screen, harmless | Laser for bonus points |
| 6 | Blocker | Slides along a high row toward your beam, then dives straight down it | Move away or torpedo |
| 8 | Bouncer | Bounces up and down the screen while crossing the beams | Dodge or torpedo |
| 10 | Charger | Drops down your beam and sits on your row, blocking it | Laser knocks it back, torpedo kills it |
| 12 | Tracker | Steps toward your beam as it comes down, then stops following near the bottom | Sidestep or torpedo |
| 14 | Zig bomb | Zig-zags down toward your beam | Laser or torpedo |
| 16 | Magnetic mine | Drifts down and slides sideways toward you | Dodge or torpedo |

Enemies move about 9% faster each sector.

## Build

```bash
npm install
npm run build   # bundles src/ into dist/ and copies it to docs/
```

`build.mjs` bundles React and the game into a single self-contained `index.html` with no external requests. It also writes `sw.js`, the service worker that caches the page for offline play, and a web app manifest.

GitHub Pages serves the `docs/` folder.

## Layout

```
src/main.jsx    game engine, renderer, SID-style sound synth, React UI
src/style.css   layout and controls
build.mjs       esbuild bundling into one HTML file + service worker + manifest
docs/           built game served by GitHub Pages
```
