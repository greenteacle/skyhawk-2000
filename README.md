# Sky Hawk 2000 — Su-33 Flanker-D

Browser flight simulator (Three.js). Optimized for mobile.

## Play (GitHub Pages)

After enabling Pages (Settings → Pages → Branch: `main` / root):

**https://greenteacle.github.io/skyhawk-2000/**

## Setup (one-time)

1. Download `index.html` from this conversation / artifacts.
2. Open repo → **Add file → Upload files** → upload `index.html` to the root.
3. Add an empty file named `.nojekyll` (Settings not required if uploaded).
4. **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)` → Save.**
5. Wait 1–2 minutes, then open the Pages URL.

## Controls

| Input | Action |
|--------|--------|
| Stick / WASD | Pitch & roll (Easy: steer green target) |
| Q / E | Yaw |
| Space / Shift | Throttle |
| G | Gear |
| C | Flaps |
| V / B | Brake |
| X | Easy ↔ Sim |
| R | Reset |
| T | Runway / air spawn |
| M | Mute |
| F | FPS cap |

## Local

```bash
npx serve .
```

Open `http://localhost:3000`.

## Notes

- Three.js is loaded from jsDelivr CDN.
- Terrain streams via Web Worker; quality adapts on low-end phones.
- Unofficial fan simulation.
