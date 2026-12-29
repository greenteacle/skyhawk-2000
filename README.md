# Sky Hawk 2000 — Su-33 Flanker-D

A browser-based Su-33 flight simulator with adaptive rendering and streamed procedural terrain.

## Play

https://greenteacle.github.io/skyhawk-2000/

## Source layout

```
docs/
  index.html          # GitHub Pages entry point and startup error fallback
  assets/
    style.css         # cached interface styles
    game.js           # app lifecycle, rendering loop, and orchestration
    config.js         # aircraft constants, geometry, inertia, and utilities
    atmosphere.js     # atmospheric model
    world.js          # terrain, airports, and world state
    scenery.js        # procedural scenery
    aircraft-model.js # Su-33 visual model and effects
    audio.js          # sound and engine audio
    input.js          # keyboard, touch, and control mapping
    physics.js        # forces, moments, stall model, and flight controls
    camera.js         # chase and cockpit camera behavior
    hud.js            # flight instruments and HUD rendering
```

The published page uses the `/docs` folder on `main`. The root `index.html` is a small redirect to that canonical app, preventing the old duplicated simulator from being served accidentally. Keep all simulator modules in `docs/assets/`; `docs/assets/game.js` is the entry module imported by the page.

Three.js is loaded as a pinned ES module from jsDelivr. A network connection is
required on first load.

## GitHub Pages

1. Open **Settings → Pages**.
2. Select **Deploy from a branch**.
3. Select branch **main** and folder **/docs**.
4. Save and wait for the Pages deployment to finish.

## Local preview

Serve the `docs` directory over HTTP (ES modules and workers do not work reliably
when opening the HTML file directly):

```bash
npx serve docs
```

## Performance notes

- Terrain generation runs in a Web Worker when supported, with a budgeted
  main-thread fallback.
- Terrain is generated around the aircraft and streamed as it moves.
- Device pixel ratio, terrain LOD, object density, and worker concurrency adapt
  to touch devices and lower-powered hardware.
- The startup indicator reaches 100% only after the required nearby terrain is
  ready. If the playable scene must be shown before that, it reports 90% and
  identifies background streaming instead of claiming the world is complete.

## Controls

| Input | Action |
| --- | --- |
| W / S | Pitch up / down |
| A / D | Turn and bank assist (EASY) / roll (SIM) |
| Touch stick | Pitch and turn / roll according to mode |
| Q / E | Yaw |
| Space / Shift | Throttle |
| G / C / V | Gear / flaps / brake |
| X | Toggle EASY / SIM flight controls |
| R | Reset |

## Flight-model baseline

- Approximate fighter inertia tensor: pitch **285,000**, yaw **380,000**, roll **75,000** (model units).
- Stall entry is tracked with hysteresis and flap deployment bonus. The current tunable thresholds are centralized in `STALL_CONFIG` in `docs/assets/physics.js` (EASY 30°, SIM 25°, 4° hysteresis, +4.5° at full flap deployment).
- These are simulator tuning values, not measured Su-33 flight-test data. See [docs/flight-model.md](docs/flight-model.md) before calibrating.
