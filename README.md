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
    game.js           # simulator and terrain generation
```

The published page uses the `/docs` folder on `main`. The root `index.html` is a small redirect to that canonical app, preventing the old duplicated simulator from being served accidentally. Keep the JavaScript at
`docs/assets/game.js`; the page preloads and imports that exact path.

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
| Stick / WASD | Pitch and roll |
| Q / E | Yaw |
| Space / Shift | Throttle |
| G / C / V | Gear / flaps / brake |
| X | Easy / simulation mode |
| R | Reset |
