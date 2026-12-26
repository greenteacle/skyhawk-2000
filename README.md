# Sky Hawk 2000 — Su-33 Flanker-D

Browser flight simulator optimized for mobile.

## Play

**https://greenteacle.github.io/skyhawk-2000/**

## Structure (faster loading)

```
docs/
  index.html          # thin shell
  assets/style.css    # styles (cached separately)
  assets/game.js      # game logic (loads in parallel with Three.js)
```

Three.js loads from jsDelivr **minified** module (`three.module.min.js`) with `modulepreload`.

## Enable GitHub Pages

1. **Settings → Pages**
2. Source: **Deploy from a branch**
3. Branch: **main**
4. Folder: **/docs**  ← important (not root)
5. Save → wait 1–2 minutes

## Local

```bash
npx serve docs
```

## Controls

| Input | Action |
|--------|--------|
| Stick / WASD | Pitch & roll |
| Q/E | Yaw |
| Space/Shift | Throttle |
| G / C / V | Gear / Flaps / Brake |
| X | Easy ↔ Sim |
| R | Reset |
