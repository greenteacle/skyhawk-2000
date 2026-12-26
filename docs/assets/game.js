import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';

// CDN import finished — show that progress immediately
try {
  const _p = document.getElementById('loadPercent');
  const _s = document.getElementById('loadStage');
  const _f = document.getElementById('loadFill');
  if (_p) _p.textContent = '5%';
  if (_s) _s.textContent = 'Three.js ready — building scene...';
  if (_f) _f.style.width = '5%';
} catch (_) {}

const loaderEl = document.getElementById('loader');
const loadStageEl = document.getElementById('loadStage');
const loadFillEl = document.getElementById('loadFill');
const loadPercentEl = document.getElementById('loadPercent');
const loadDetailEl = document.getElementById('loadDetail');
const menuEl = document.getElementById('mainMenu');
const menuLoadEl = document.getElementById('menuLoadStatus');
let startupProgress = 5, startupStartedAt = performance.now(), startupComplete = false;
function setStartupProgress(percent, stage, detail) {
  startupProgress = Math.max(startupProgress, Math.min(100, percent));
  if (loadFillEl) loadFillEl.style.width = `${startupProgress}%`;
  if (loadPercentEl) loadPercentEl.textContent = `${Math.round(startupProgress)}%`;
  if (loadStageEl && stage) loadStageEl.textContent = stage;
  if (loadDetailEl && detail) loadDetailEl.textContent = detail;
}
function finishStartup(streaming = false) {
  if (startupComplete) return;
  startupComplete = true;
  // 100% is reserved for the nearby world being ready. If the fallback
  // timeout is reached, the simulator is playable but scenery is still streaming.
  setStartupProgress(
    streaming ? 90 : 100,
    streaming ? 'Playable — world still streaming' : 'World ready',
    streaming ? 'BACKGROUND STREAMING' : 'READY'
  );
  menuLoadEl.textContent = streaming ? 'WORLD STREAMING…' : `READY · #${worldSeed}`;
  window.setTimeout(() => loaderEl.classList.add('done'), 180);
}

// Error guard so loader never freezes silently
window.addEventListener('error', ev => {
  if (loaderEl && !startupComplete) {
    if (loadStageEl) loadStageEl.textContent = 'Initialization error';
    if (loadDetailEl) loadDetailEl.textContent = 'ERROR';
    const hint = loaderEl.querySelector('.loadHint');
    if (hint) hint.textContent = String(ev.message || 'A startup resource failed to load.');
  }
});

// ============================================================
//  CONSTANTS & CONFIG (Tuned for fast instant loading!)
// ============================================================
const GRAV = 9.80665;
const RHO0 = 1.225;
const R_AIR = 287.05287;
const GAMMA_AIR = 1.4;
const SEA_LEVEL = 0;
const MAX_ALT = 15000;
const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;

const IS_TOUCH = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
// Adaptive device tier for low/mid Android vs desktop
const HW_CORES = Math.max(1, navigator.hardwareConcurrency || 2);
const IS_LOW_END = IS_TOUCH && (HW_CORES <= 4 || ((window.devicePixelRatio || 1) <= 1.5 && Math.min(window.innerWidth, window.innerHeight) < 420));
const IS_MID_MOBILE = IS_TOUCH && !IS_LOW_END;

const CHUNK_SIZE = 520;
// Smaller streaming radius on mobile = far fewer chunks & faster first paint
const VIEW_RADIUS = IS_LOW_END ? 1.6 : (IS_TOUCH ? 2.0 : 3.8);
const VIEW_RADIUS_SQ = (VIEW_RADIUS + 0.45) * (VIEW_RADIUS + 0.45);
const PROP_MAX_LOD = 1;
// Lower segment counts = major vertex reduction on phones
const LOD_SEGS = IS_LOW_END ? [10, 5, 3] : (IS_TOUCH ? [12, 6, 3] : [20, 10, 5]);
const MAX_POOL_PER_LOD = IS_LOW_END ? 12 : 20;
const SKIRT_DEPTH = 48;
const MAX_TREES_PER_CHUNK = IS_LOW_END ? 6 : (IS_TOUCH ? 10 : 26);
const MAX_BLD_PER_CHUNK = IS_LOW_END ? 2 : (IS_TOUCH ? 3 : 9);
const MAX_SYNC_CHUNKS_PER_FRAME = 1;
// Cap concurrent worker jobs so weak devices never queue
const MAX_WORKER_INFLIGHT = IS_LOW_END ? 1 : (IS_TOUCH ? 2 : 4);

const OCEAN_SIZE = 7200;
const OCEAN_TILE_SNAP = 100;

const RUNWAY_LEN = 1420;
const RUNWAY_WID = 54;
const RUNWAY_Y_OFF = 0.06;
const WHEEL_DROP = 2.02;

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const wrapAngle = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const chunkKey = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

// Game mode: 'menu' | 'playing'
let gameState = 'menu';

// ============================================================
//  ISA ATMOSPHERE
// ============================================================
function atmosphere(alt) {
  const h = clamp(alt, -100, 20000);
  let T, P;
  if (h <= 11000) { T = 288.15 - 0.0065 * h; P = 101325 * Math.pow(T / 288.15, 5.255877); }
  else { T = 216.65; P = 22632.1 * Math.exp(-GRAV * (h - 11000) / (R_AIR * T)); }
  return { T, P, rho: P / (R_AIR * T), a: Math.sqrt(GAMMA_AIR * R_AIR * T) };
}

// ============================================================
//  RENDERER / DRS / FPS CAP
// ============================================================
const renderer = new THREE.WebGLRenderer({
  antialias: !IS_TOUCH && !IS_LOW_END,
  alpha: false,
  depth: true,
  stencil: false,
  powerPreference: 'default',
  failIfMajorPerformanceCaveat: false,
  precision: 'mediump'
});
renderer.setClearColor(0x0a1c2e, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.autoClear = true;
renderer.shadowMap.enabled = !IS_TOUCH;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// Cap DPR hard on mobile to protect fill-rate and memory
const MAX_DPR = Math.min(window.devicePixelRatio || 1, IS_LOW_END ? 1.1 : (IS_TOUCH ? 1.25 : 2));
const MIN_DPR = IS_LOW_END ? 0.55 : 0.65;
let currentDpr = MAX_DPR;
renderer.setPixelRatio(currentDpr);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.sortObjects = true;
// Keep the WebGL surface in a predictable full-screen layer on mobile browsers.
// The game UI is rendered above it using explicit z-index values.
Object.assign(renderer.domElement.style, {
  position: 'fixed',
  inset: '0',
  display: 'block',
  width: '100vw',
  height: '100vh',
  zIndex: '1',
  pointerEvents: 'none',
  outline: 'none'
});
renderer.domElement.setAttribute('aria-label', 'Sky Hawk 2000 3D flight scene');
document.body.insertBefore(renderer.domElement, document.body.firstChild);

let renderFailure = null;
let renderStatusEl = null;
function reportRenderFailure(error, source = 'RENDERER') {
  if (renderFailure) return;
  renderFailure = error instanceof Error ? error : new Error(String(error));
  console.error('[Sky Hawk renderer]', source, renderFailure);
  if (!renderStatusEl) {
    renderStatusEl = document.createElement('div');
    renderStatusEl.id = 'renderStatus';
    renderStatusEl.setAttribute('role', 'alert');
    Object.assign(renderStatusEl.style, {
      position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
      zIndex: '40', width: 'min(90vw, 440px)', padding: '16px',
      border: '1px solid rgba(255,120,100,.7)', borderRadius: '12px',
      background: 'rgba(8,15,24,.94)', color: '#ffe3dc',
      font: '12px/1.55 monospace', whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere', textAlign: 'left', pointerEvents: 'none'
    });
    document.body.appendChild(renderStatusEl);
  }
  renderStatusEl.textContent = '3D RENDER ERROR\\n' + source + '\\n' +
    (renderFailure.message || String(renderFailure)) +
    '\\n\\nWebGL: ' + (renderer.getContext() ? 'context created' : 'unavailable') +
    '\\nRenderer: Three.js r160';
}
renderer.domElement.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  reportRenderFailure(new Error('The browser lost the WebGL context. Try reloading or reducing other open tabs.'), 'WEBGL CONTEXT LOST');
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  renderFailure = null;
  if (renderStatusEl) renderStatusEl.remove();
  renderStatusEl = null;
  console.info('[Sky Hawk renderer] WebGL context restored');
});

const FPS_CAPS = [0, 60, 30];
let fpsCapIdx = 0, fpsCap = FPS_CAPS[0];
const btnFpsEl = document.getElementById('btnFps');
function cycleFpsCap() {
  fpsCapIdx = (fpsCapIdx + 1) % FPS_CAPS.length;
  fpsCap = FPS_CAPS[fpsCapIdx];
  btnFpsEl.textContent = fpsCap === 0 ? 'FPS: AUTO' : `FPS: ${fpsCap}`;
  markHudDirty();
}
btnFpsEl.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); cycleFpsCap(); });

const scene = new THREE.Scene();
const SKY_LOW = new THREE.Color(0x9ec8e6);
const SKY_HIGH = new THREE.Color(0x162b58);
const fogColor = SKY_LOW.clone();
const fogNear = CHUNK_SIZE * Math.max(1.1, VIEW_RADIUS - 2.0);
const fogFar = CHUNK_SIZE * (VIEW_RADIUS - 0.08);
scene.fog = new THREE.Fog(fogColor, fogNear, fogFar);

const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.4, fogFar + 3000);

const SUN_DIR = new THREE.Vector3(0.55, 0.72, -0.42).normalize();
const sun = new THREE.DirectionalLight(0xfff6dc, 2.0);
sun.position.copy(SUN_DIR).multiplyScalar(260);
sun.castShadow = !IS_TOUCH;
if (!IS_TOUCH) {
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 10; sun.shadow.camera.far = 900;
  sun.shadow.camera.left = -260; sun.shadow.camera.right = 260;
  sun.shadow.camera.top = 260; sun.shadow.camera.bottom = -260;
  sun.shadow.bias = -0.00018; sun.shadow.normalBias = 0.025;
}
scene.add(sun);
scene.add(new THREE.HemisphereLight(0xb8dcf8, 0x3b4a38, 0.88));

let skyDome, skyUniforms;
{
  skyUniforms = { uHighAlt: { value: 0 }, uSunDir: { value: SUN_DIR.clone() } };
  skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(fogFar + 2000, 14, 10),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms, side: THREE.BackSide, fog: false, depthTest: true, depthWrite: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float uHighAlt; uniform vec3 uSunDir; varying vec3 vDir;
        void main(){
          float h = clamp(vDir.y, -1.0, 1.0);
          vec3 col = h >= 0.0
            ? mix(vec3(0.62, 0.79, 0.90), vec3(0.08, 0.25, 0.56), pow(h, 0.62))
            : mix(vec3(0.62, 0.79, 0.90), vec3(0.10, 0.30, 0.45), clamp(-h * 3.0, 0.0, 1.0));
          vec3 hiCol = h >= 0.0
            ? mix(vec3(0.32, 0.54, 0.78), vec3(0.02, 0.04, 0.14), pow(h, 0.42))
            : vec3(0.055, 0.165, 0.25);
          col = mix(col, hiCol, uHighAlt);
          float sd = max(dot(normalize(vDir), uSunDir), 0.0);
          col += vec3(1.0, 0.95, 0.80) * pow(sd, 320.0) * 1.4;
          col += vec3(1.0, 0.88, 0.65) * pow(sd, 24.0) * 0.18;
          gl_FragColor = vec4(col, 1.0);
        }
      `
    })
  );
  skyDome.renderOrder = 5; skyDome.frustumCulled = false;
  scene.add(skyDome);
}

// ============================================================
//  ULTRA-FAST INTEGER HASH NOISE & DETERMINISTIC AIRPORTS
// ============================================================
let worldSeed = 0;
let seedParams = { ox1: 0, oz1: 0, ox2: 0, oz2: 0, ox3: 0, oz3: 0 };
let airports = [];

// 5x faster than Math.sin hash! Identical in main thread & Web Worker!
function hash2(x, y) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, octaves) {
  let s = 0, a = 0.5, f = 1, norm = 0;
  for (let i = 0; i < octaves; i++) { s += a * noise2(x * f, y * f); norm += a; f *= 2.03; a *= 0.5; }
  return s / norm;
}
function rawHeightAt(x, z, sp) {
  const cont = fbm(x * 0.00042 + sp.ox1, z * 0.00042 + sp.oz1, 3);
  const hills = fbm(x * 0.0016 + sp.ox2, z * 0.0016 + sp.oz2, 2);
  const rRaw = fbm(x * 0.00095 + sp.ox3, z * 0.00095 + sp.oz3, 2);
  const ridge = 1 - Math.abs(rRaw * 2 - 1);
  const elev = cont - 0.45;
  if (elev < 0) return elev * 150 + (hills - 0.5) * 14;
  const landFactor = Math.min(1, elev * 3.5);
  const mountainMask = Math.max(0, (elev - 0.14) * 3.2);
  return elev * 360 + landFactor * (hills - 0.35) * 115 + mountainMask * mountainMask * ridge * 240;
}
function flattenForAirports(x, z, h, apts) {
  for (let i = 0; i < apts.length; i++) {
    const a = apts[i], dx = Math.abs(x - a.x), dz = Math.abs(z - a.z);
    if (dx > a.halfW + 320 || dz > a.halfL + 360) continue;
    const ox = Math.max(0, dx - (a.halfW + 55)), oz = Math.max(0, dz - (a.halfL + 95));
    const d = Math.hypot(ox, oz);
    if (d < 240) { const t = d / 240, b = 1 - t * t * (3 - 2 * t); h = h * (1 - b) + a.elev * b; }
  }
  return h;
}
function heightAtWithSeed(x, z, sp, apts) { return flattenForAirports(x, z, rawHeightAt(x, z, sp), apts); }
function heightAt(x, z) { return heightAtWithSeed(x, z, seedParams, airports); }

const _normTmp = new THREE.Vector3();
function terrainNormal(x, z, out = _normTmp) {
  const e = 1.6;
  return out.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
}
function isOnRunway(x, z) {
  for (let i = 0; i < airports.length; i++) {
    const a = airports[i];
    if (Math.abs(x - a.x) <= a.halfW && Math.abs(z - a.z) <= a.halfL) return a;
  }
  return null;
}

function pickWorldSeed(seed) {
  worldSeed = (seed === undefined) ? Math.floor(Math.random() * 90000 + 10000) : seed;
  let s = worldSeed >>> 0;
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  seedParams = {
    ox1: (next() - 0.5) * 900, oz1: (next() - 0.5) * 900,
    ox2: (next() - 0.5) * 900, oz2: (next() - 0.5) * 900,
    ox3: (next() - 0.5) * 900, oz3: (next() - 0.5) * 900,
  };
  const makeApt = (name, x, z) => ({
    name, x, z,
    elev: Math.max(10, Math.min(95, Math.round(rawHeightAt(x, z, seedParams) + 4))),
    halfW: RUNWAY_WID * 0.5, halfL: RUNWAY_LEN * 0.5
  });
  airports = [
    makeApt('MAIN', 0, 0),
    makeApt('NORTH', 1200 + Math.round((next() - 0.5) * 1400), 4200 + Math.round((next() - 0.5) * 600)),
    makeApt('EAST', -3600 + Math.round((next() - 0.5) * 700), -1800 + Math.round((next() - 0.5) * 1400)),
  ];
}
pickWorldSeed();

function colorForHeight(h, out) {
  if (h < -28)      { out[0] = 0.05; out[1] = 0.19; out[2] = 0.32; }
  else if (h < -2)  { out[0] = 0.14; out[1] = 0.42; out[2] = 0.48; }
  else if (h < 6)   { out[0] = 0.80; out[1] = 0.74; out[2] = 0.54; }
  else if (h < 45)  { out[0] = 0.28; out[1] = 0.52; out[2] = 0.23; }
  else if (h < 130) { out[0] = 0.19; out[1] = 0.41; out[2] = 0.19; }
  else if (h < 215) { out[0] = 0.44; out[1] = 0.42; out[2] = 0.27; }
  else if (h < 295) { out[0] = 0.50; out[1] = 0.46; out[2] = 0.42; }
  else { const t = Math.min(1, (h - 295) / 80); out[0] = 0.74 + t * 0.22; out[1] = 0.76 + t * 0.20; out[2] = 0.80 + t * 0.18; }
}
function makeChunkRng(cx, cz, seed) {
  let s = (Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263) ^ Math.imul(seed, 1442695041)) >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function insideAirportClearZone(x, z, apts) {
  for (let i = 0; i < apts.length; i++) {
    const a = apts[i];
    if (Math.abs(x - a.x) < a.halfW + 135 && Math.abs(z - a.z) < a.halfL + 260) return true;
  }
  return false;
}
function chunkOverlapsAirport(cx, cz, apts) {
  const minX = cx * CHUNK_SIZE - CHUNK_SIZE * 0.5, maxX = minX + CHUNK_SIZE;
  const minZ = cz * CHUNK_SIZE - CHUNK_SIZE * 0.5, maxZ = minZ + CHUNK_SIZE;
  for (let i = 0; i < apts.length; i++) {
    const a = apts[i];
    if (maxX >= a.x - a.halfW - 180 && minX <= a.x + a.halfW + 180 &&
        maxZ >= a.z - a.halfL - 220 && minZ <= a.z + a.halfL + 220) return true;
  }
  return false;
}

function buildChunkDataSync(cx, cz, lod, sp, seed, apts) {
  const segs = LOD_SEGS[lod], M = segs + 3;
  const worldX = cx * CHUNK_SIZE, worldZ = cz * CHUNK_SIZE;
  const posArr = new Float32Array(M * M * 3), colArr = new Float32Array(M * M * 3), col = [0, 0, 0];
  let minY = Infinity, maxY = -Infinity, k = 0;
  for (let iz = 0; iz < M; iz++) {
    const czi = clamp(iz - 1, 0, segs), lz = (czi / segs - 0.5) * CHUNK_SIZE, zSk = (iz === 0 || iz === M - 1);
    for (let ix = 0; ix < M; ix++) {
      const cxi = clamp(ix - 1, 0, segs), lx = (cxi / segs - 0.5) * CHUNK_SIZE, sk = zSk || (ix === 0 || ix === M - 1);
      const wx = worldX + lx, wz = worldZ + lz, h = heightAtWithSeed(wx, wz, sp, apts);
      if (!sk) { if (h < minY) minY = h; if (h > maxY) maxY = h; }
      posArr[k] = lx; posArr[k + 1] = sk ? Math.min(h, SEA_LEVEL) - SKIRT_DEPTH : h; posArr[k + 2] = lz;
      colorForHeight(h, col);
      if (insideAirportClearZone(wx, wz, apts)) { col[0] = 0.24; col[1] = 0.43; col[2] = 0.20; }
      colArr[k] = col[0]; colArr[k + 1] = col[1]; colArr[k + 2] = col[2];
      k += 3;
    }
  }
  let treeArr = null, treeCount = 0, bldArr = null, bldCount = 0;
  if (lod <= PROP_MAX_LOD && maxY > 8) {
    const rng = makeChunkRng(cx, cz, seed);
    treeArr = new Float32Array(MAX_TREES_PER_CHUNK * 6);
    for (let i = 0; i < MAX_TREES_PER_CHUNK * 2 && treeCount < MAX_TREES_PER_CHUNK; i++) {
      const lx = (rng() - 0.5) * (CHUNK_SIZE - 16), lz = (rng() - 0.5) * (CHUNK_SIZE - 16);
      const wx = worldX + lx, wz = worldZ + lz;
      if (insideAirportClearZone(wx, wz, apts)) continue;
      const h = heightAtWithSeed(wx, wz, sp, apts);
      if (h > 10 && h < 195) {
        const s = 0.75 + rng() * 0.9, o = treeCount * 6;
        treeArr[o] = lx; treeArr[o + 1] = h - 0.4; treeArr[o + 2] = lz;
        treeArr[o + 3] = s; treeArr[o + 4] = s * (0.8 + rng() * 0.65); treeArr[o + 5] = rng() * Math.PI * 2;
        treeCount++;
      }
    }
    if (fbm(cx * 0.45 + sp.ox1, cz * 0.45 + sp.oz1, 2) > 0.46) {
      bldArr = new Float32Array(MAX_BLD_PER_CHUNK * 7);
      for (let i = 0; i < MAX_BLD_PER_CHUNK * 2 && bldCount < MAX_BLD_PER_CHUNK; i++) {
        const lx = (rng() - 0.5) * (CHUNK_SIZE - 30), lz = (rng() - 0.5) * (CHUNK_SIZE - 30);
        const wx = worldX + lx, wz = worldZ + lz;
        if (insideAirportClearZone(wx, wz, apts)) continue;
        const h = heightAtWithSeed(wx, wz, sp, apts);
        if (h > 7 && h < 85 && Math.abs(heightAtWithSeed(wx + 12, wz, sp, apts) - h) <= 5.5) {
          const w = 10 + rng() * 14, bh = 12 + rng() * 34, o = bldCount * 7;
          bldArr[o] = lx; bldArr[o + 1] = h - 1.5; bldArr[o + 2] = lz;
          bldArr[o + 3] = w; bldArr[o + 4] = bh; bldArr[o + 5] = w * (0.7 + rng() * 0.6);
          bldArr[o + 6] = Math.floor(rng() * 4) * (Math.PI / 2);
          bldCount++;
        }
      }
    }
  }
  return { cx, cz, lod, posArr, colArr, minY, maxY, treeArr, treeCount, bldArr, bldCount };
}

// ============================================================
//  WEB WORKER (Matches bitwise hash2 noise 100%!)
// ============================================================
let terrainWorker = null, workerEnabled = true, genEpoch = 1;
const inFlightKeys = new Set();

function createTerrainWorker() {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined') { workerEnabled = false; return null; }
  const src = `
    let sp={ox1:0,oz1:0,ox2:0,oz2:0,ox3:0,oz3:0}, seed=1, cfg=null, apts=[];
    const clamp=(v,a,b)=>v<a?a:v>b?b:v;
    function hash2(x,y){
      let h=(Math.imul(x,374761393)+Math.imul(y,668265263))|0;
      h=Math.imul(h^(h>>>13),1274126177)|0;
      return ((h^(h>>>16))>>>0)/4294967296;
    }
    function noise2(x,y){
      const xi=Math.floor(x),yi=Math.floor(y),xf=x-xi,yf=y-yi;
      const u=xf*xf*(3-2*xf),v=yf*yf*(3-2*yf);
      const a=hash2(xi,yi),b=hash2(xi+1,yi),c=hash2(xi,yi+1),d=hash2(xi+1,yi+1);
      return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v;
    }
    function fbm(x,y,oct){let s=0,a=0.5,f=1,n=0;for(let i=0;i<oct;i++){s+=a*noise2(x*f,y*f);n+=a;f*=2.03;a*=0.5;}return s/n;}
    function rawHeight(x,z){
      const cont=fbm(x*0.00042+sp.ox1,z*0.00042+sp.oz1,3);
      const hills=fbm(x*0.0016+sp.ox2,z*0.0016+sp.oz2,2);
      const rRaw=fbm(x*0.00095+sp.ox3,z*0.00095+sp.oz3,2);
      const ridge=1-Math.abs(rRaw*2-1), elev=cont-0.45;
      if(elev<0) return elev*150+(hills-0.5)*14;
      const lf=Math.min(1,elev*3.5), mm=Math.max(0,(elev-0.14)*3.2);
      return elev*360+lf*(hills-0.35)*115+mm*mm*ridge*240;
    }
    function flatten(x,z,h){
      for(let i=0;i<apts.length;i++){
        const a=apts[i],dx=Math.abs(x-a.x),dz=Math.abs(z-a.z);
        if(dx>a.halfW+320||dz>a.halfL+360) continue;
        const ox=Math.max(0,dx-(a.halfW+55)),oz=Math.max(0,dz-(a.halfL+95)),d=Math.hypot(ox,oz);
        if(d<240){const t=d/240,b=1-t*t*(3-2*t);h=h*(1-b)+a.elev*b;}
      }
      return h;
    }
    function heightAt(x,z){return flatten(x,z,rawHeight(x,z));}
    function inAptClear(x,z){for(let i=0;i<apts.length;i++){const a=apts[i];if(Math.abs(x-a.x)<a.halfW+135&&Math.abs(z-a.z)<a.halfL+260)return true;}return false;}
    function colAt(h,out){
      if(h<-28){out[0]=0.05;out[1]=0.19;out[2]=0.32;}
      else if(h<-2){out[0]=0.14;out[1]=0.42;out[2]=0.48;}
      else if(h<6){out[0]=0.80;out[1]=0.74;out[2]=0.54;}
      else if(h<45){out[0]=0.28;out[1]=0.52;out[2]=0.23;}
      else if(h<130){out[0]=0.19;out[1]=0.41;out[2]=0.19;}
      else if(h<215){out[0]=0.44;out[1]=0.42;out[2]=0.27;}
      else if(h<295){out[0]=0.50;out[1]=0.46;out[2]=0.42;}
      else{const t=Math.min(1,(h-295)/80);out[0]=0.74+t*0.22;out[1]=0.76+t*0.20;out[2]=0.80+t*0.18;}
    }
    function makeRng(cx,cz){
      let s=(Math.imul(cx,374761393)^Math.imul(cz,668265263)^Math.imul(seed,1442695041))>>>0;
      return ()=>{s=(s+0x6D2B79F5)>>>0;let t=Math.imul(s^(s>>>15),1|s);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};
    }
    self.onmessage=e=>{
      const m=e.data;
      if(m.type==='init'){cfg=m.cfg;sp=m.sp;seed=m.seed;apts=m.apts;return;}
      if(m.type==='seed'){sp=m.sp;seed=m.seed;apts=m.apts;return;}
      if(m.type==='gen'){
        const {cx,cz,lod,epoch,key}=m,segs=cfg.lodSegs[lod],M=segs+3,CS=cfg.chunkSize,wx0=cx*CS,wz0=cz*CS;
        const posArr=new Float32Array(M*M*3),colArr=new Float32Array(M*M*3),col=[0,0,0];
        let minY=Infinity,maxY=-Infinity,k=0;
        for(let iz=0;iz<M;iz++){
          const czi=clamp(iz-1,0,segs),lz=(czi/segs-0.5)*CS,zSk=(iz===0||iz===M-1);
          for(let ix=0;ix<M;ix++){
            const cxi=clamp(ix-1,0,segs),lx=(cxi/segs-0.5)*CS,sk=zSk||(ix===0||ix===M-1);
            const wx=wx0+lx,wz=wz0+lz,h=heightAt(wx,wz);
            if(!sk){if(h<minY)minY=h;if(h>maxY)maxY=h;}
            posArr[k]=lx;posArr[k+1]=sk?Math.min(h,cfg.seaLevel)-cfg.skirtDepth:h;posArr[k+2]=lz;
            colAt(h,col);if(inAptClear(wx,wz)){col[0]=0.24;col[1]=0.43;col[2]=0.20;}
            colArr[k]=col[0];colArr[k+1]=col[1];colArr[k+2]=col[2];k+=3;
          }
        }
        let treeArr=null,treeCount=0,bldArr=null,bldCount=0;
        if(lod<=cfg.propMaxLod&&maxY>8){
          const rng=makeRng(cx,cz);
          treeArr=new Float32Array(cfg.maxTrees*6);
          for(let i=0;i<cfg.maxTrees*2&&treeCount<cfg.maxTrees;i++){
            const lx=(rng()-0.5)*(CS-16),lz=(rng()-0.5)*(CS-16),wx=wx0+lx,wz=wz0+lz;
            if(inAptClear(wx,wz)) continue;
            const h=heightAt(wx,wz);
            if(h>10&&h<195){
              const s=0.75+rng()*0.9,o=treeCount*6;
              treeArr[o]=lx;treeArr[o+1]=h-0.4;treeArr[o+2]=lz;
              treeArr[o+3]=s;treeArr[o+4]=s*(0.8+rng()*0.65);treeArr[o+5]=rng()*Math.PI*2;treeCount++;
            }
          }
          if(fbm(cx*0.45+sp.ox1,cz*0.45+sp.oz1,2)>0.46){
            bldArr=new Float32Array(cfg.maxBlds*7);
            for(let i=0;i<cfg.maxBlds*2&&bldCount<cfg.maxBlds;i++){
              const lx=(rng()-0.5)*(CS-30),lz=(rng()-0.5)*(CS-30),wx=wx0+lx,wz=wz0+lz;
              if(inAptClear(wx,wz)) continue;
              const h=heightAt(wx,wz);
              if(h>7&&h<85&&Math.abs(heightAt(wx+12,wz)-h)<=5.5){
                const w=10+rng()*14,bh=12+rng()*34,o=bldCount*7;
                bldArr[o]=lx;bldArr[o+1]=h-1.5;bldArr[o+2]=lz;
                bldArr[o+3]=w;bldArr[o+4]=bh;bldArr[o+5]=w*(0.7+rng()*0.6);
                bldArr[o+6]=Math.floor(rng()*4)*(Math.PI/2);bldCount++;
              }
            }
          }
        }
        const xfer=[posArr.buffer,colArr.buffer];
        if(treeArr) xfer.push(treeArr.buffer);
        if(bldArr) xfer.push(bldArr.buffer);
        self.postMessage({epoch,key,cx,cz,lod,posArr,colArr,minY,maxY,treeArr,treeCount,bldArr,bldCount},xfer);
      }
    };
  `;
  try {
    const workerUrl = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
    const w = new Worker(workerUrl);
    let workerUrlReleased = false;
    const releaseWorkerUrl = () => {
      if (workerUrlReleased) return;
      workerUrlReleased = true;
      URL.revokeObjectURL(workerUrl);
    };
    w.postMessage({
      type: 'init', sp: seedParams, seed: worldSeed, apts: airports,
      cfg: {
        lodSegs: LOD_SEGS, chunkSize: CHUNK_SIZE, seaLevel: SEA_LEVEL,
        skirtDepth: SKIRT_DEPTH, maxTrees: MAX_TREES_PER_CHUNK,
        maxBlds: MAX_BLD_PER_CHUNK, propMaxLod: PROP_MAX_LOD
      }
    });
    w.onmessage = e => {
      releaseWorkerUrl();
      onWorkerChunk(e.data);
    };
    const disableWorker = (reason) => {
      releaseWorkerUrl();
      console.error('[Sky Hawk terrain worker]', reason || 'Worker failed; switching to main-thread terrain generation.');
      try { w.terminate(); } catch (_) {}
      if (terrainWorker === w) terrainWorker = null;
      workerEnabled = false;
      inFlightKeys.clear();
      lastCenterCX = 999999;
      lastCenterCZ = 999999;
    };
    w.onerror = event => disableWorker(event && (event.message || event.type));
    w.onmessageerror = () => disableWorker('Worker message could not be decoded.');
    workerEnabled = true;
    return w;
  } catch (_) { workerEnabled = false; return null; }
}
// Worker is created LAZILY after first paint — Blob+Worker at parse time blocks low-end phones.
function ensureTerrainWorker() {
  if (terrainWorker || workerEnabled === false) return terrainWorker;
  terrainWorker = createTerrainWorker();
  return terrainWorker;
}

// ============================================================
//  SHARED TERRAIN & AIRPORTS
// ============================================================
const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.96, metalness: 0.0 });
const treeGeo = new THREE.ConeGeometry(2.6, 10.5, 6); treeGeo.translate(0, 5.25, 0);
const treeMat = new THREE.MeshStandardMaterial({ color: 0x315f35, flatShading: true, roughness: 1.0 });
const bldGeo = new THREE.BoxGeometry(1, 1, 1); bldGeo.translate(0, 0.5, 0);
const bldMat = new THREE.MeshStandardMaterial({ color: 0x929eae, flatShading: true, roughness: 0.88 });

const sharedIndices = LOD_SEGS.map(segs => {
  const M = segs + 3, idx = [];
  for (let iz = 0; iz < M - 1; iz++) for (let ix = 0; ix < M - 1; ix++) {
    const a = iz * M + ix, b = a + 1, c = a + M, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return new THREE.BufferAttribute(new Uint16Array(idx), 1);
});

function makeRunwayTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 1024;
  const g = c.getContext('2d');
  g.fillStyle = '#2d3136'; g.fillRect(0, 0, 256, 1024);
  for (let i = 0; i < 2400; i++) {
    const v = 36 + Math.floor(Math.random() * 24);
    g.fillStyle = `rgb(${v},${v+2},${v+5})`;
    g.fillRect(Math.random() * 256, Math.random() * 1024, 2, 2);
  }
  g.fillStyle = '#e8ecf0'; g.fillRect(10, 0, 6, 1024); g.fillRect(240, 0, 6, 1024);
  for (const ty of [18, 948]) for (let i = 0; i < 6; i++) { if (i !== 3) g.fillRect(30 + i * 34, ty, 20, 56); }
  for (let y = 115; y < 900; y += 56) g.fillRect(124, y, 8, 30);
  g.fillStyle = 'rgba(235,240,245,0.85)';
  for (const ty of [135, 865]) { g.fillRect(58, ty, 32, 24); g.fillRect(166, ty, 32, 24); }
  g.fillStyle = 'rgba(12,14,16,0.38)'; g.fillRect(100, 120, 18, 780); g.fillRect(138, 120, 18, 780);
  g.save(); g.fillStyle = '#eef2f5'; g.font = 'bold 42px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('18', 128, 90); g.translate(128, 932); g.rotate(Math.PI); g.fillText('36', 0, 0); g.restore();
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; return tex;
}

const runwayMat = new THREE.MeshLambertMaterial({ map: makeRunwayTexture(), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const rwStripGeo = new THREE.PlaneGeometry(RUNWAY_WID, RUNWAY_LEN); rwStripGeo.rotateX(-Math.PI / 2);
const aptApronGeo = new THREE.PlaneGeometry(82, 190); aptApronGeo.rotateX(-Math.PI / 2);
const aptApronMat = new THREE.MeshLambertMaterial({ color: 0x3a4046 });
const aptBulbGeo = new THREE.SphereGeometry(0.9, 6, 5);
const aptEdgeMat = new THREE.MeshBasicMaterial({ color: 0xffe4a0 });
const aptGreenMat = new THREE.MeshBasicMaterial({ color: 0x33ff66 });
const aptRedMat = new THREE.MeshBasicMaterial({ color: 0xff3333 });
const aptTwrGeo = new THREE.BoxGeometry(10, 32, 10);
const aptCabGeo = new THREE.BoxGeometry(15, 7, 15);
const aptRoofGeo = new THREE.BoxGeometry(17, 2, 17);
const aptHngGeo = new THREE.BoxGeometry(36, 16, 56);
const aptTwrMat = new THREE.MeshLambertMaterial({ color: 0xd8dfe6, flatShading: true });
const aptHngMat = new THREE.MeshLambertMaterial({ color: 0x5c6d7e, flatShading: true });
const aptGlassMat = new THREE.MeshBasicMaterial({ color: 0x76e4ff });

const airportGroup = new THREE.Group();
scene.add(airportGroup);
const papiSets = [];

function rebuildAirportVisuals() {
  for (const ps of papiSets) for (const m of ps.mats) m.dispose();
  papiSets.length = 0;
  while (airportGroup.children.length > 0) airportGroup.remove(airportGroup.children[0]);

  const dm = new THREE.Object3D();
  for (const a of airports) {
    const g = new THREE.Group();
    g.position.set(a.x, a.elev + RUNWAY_Y_OFF, a.z);
    g.add(new THREE.Mesh(rwStripGeo, runwayMat));
    const apron = new THREE.Mesh(aptApronGeo, aptApronMat);
    apron.position.set(-a.halfW - 41, -0.02, 0); g.add(apron);

    const edges = new THREE.InstancedMesh(aptBulbGeo, aptEdgeMat, 34);
    let idx = 0;
    for (let i = 0; i < 17; i++) {
      const z = -a.halfL + 40 + i * ((RUNWAY_LEN - 80) / 16);
      dm.position.set(-a.halfW - 2.2, 0.65, z); dm.updateMatrix(); edges.setMatrixAt(idx++, dm.matrix);
      dm.position.set(a.halfW + 2.2, 0.65, z);  dm.updateMatrix(); edges.setMatrixAt(idx++, dm.matrix);
    }
    edges.instanceMatrix.needsUpdate = true; g.add(edges);

    const threshS = new THREE.InstancedMesh(aptBulbGeo, aptGreenMat, 6);
    const threshN = new THREE.InstancedMesh(aptBulbGeo, aptRedMat, 6);
    for (let i = 0; i < 6; i++) {
      const x = -a.halfW + 6 + i * ((RUNWAY_WID - 12) / 5);
      dm.position.set(x, 0.7, -a.halfL - 2); dm.updateMatrix(); threshS.setMatrixAt(i, dm.matrix);
      dm.position.set(x, 0.7, a.halfL + 2);  dm.updateMatrix(); threshN.setMatrixAt(i, dm.matrix);
    }
    threshS.instanceMatrix.needsUpdate = true; threshN.instanceMatrix.needsUpdate = true;
    g.add(threshS); g.add(threshN);

    const tower = new THREE.Mesh(aptTwrGeo, aptTwrMat); tower.position.set(-a.halfW - 68, 16, -40); g.add(tower);
    const cab = new THREE.Mesh(aptCabGeo, aptGlassMat); cab.position.set(-a.halfW - 68, 34, -40); g.add(cab);
    const roof = new THREE.Mesh(aptRoofGeo, aptHngMat); roof.position.set(-a.halfW - 68, 38.5, -40); g.add(roof);
    const hangar = new THREE.Mesh(aptHngGeo, aptHngMat); hangar.position.set(-a.halfW - 66, 8, 52); g.add(hangar);

    const papiMats = [];
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const m = new THREE.Mesh(aptBulbGeo, mat);
      m.position.set(a.halfW + 10 + i * 5.2, 1.4, -a.halfL + 210);
      m.scale.setScalar(1.35); g.add(m); papiMats.push(mat);
    }
    papiSets.push({ apt: a, mats: papiMats });
    airportGroup.add(g);
  }
}
// Airport visuals deferred until after first interactive frame (see startSimulation)

// ============================================================
//  OCEAN & CLOUDS (deferred construction — variables only here)
// ============================================================
let oceanUniforms, oceanMesh;
let cloudMesh; const cloudData = [];
let sceneryReady = false;
function buildOceanAndClouds() {
if (sceneryReady) return;
{
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'); g.fillStyle = '#1b6ca0'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 32; i++) {
    const x = Math.random() * 128, y = Math.random() * 128, r = 8 + Math.random() * 18, al = 0.08 + Math.random() * 0.1;
    for (const ox of [-128,0,128]) for (const oy of [-128,0,128]) {
      const px = x + ox, py = y + oy;
      if (px + r < 0 || px - r > 128 || py + r < 0 || py - r > 128) continue;
      const gr = g.createRadialGradient(px, py, 1, px, py, r);
      gr.addColorStop(0, i % 2 === 0 ? `rgba(210,245,255,${al})` : `rgba(6,44,86,${al * 1.2})`);
      gr.addColorStop(1, 'rgba(27,108,160,0)');
      g.fillStyle = gr; g.beginPath(); g.ellipse(px, py, r, r * 0.45, 0, 0, Math.PI * 2); g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace;
  oceanUniforms = {
    uTime: { value: 0 }, uTex: { value: tex }, uSunDir: { value: SUN_DIR.clone() },
    uFogColor: { value: fogColor.clone() }, uFogNear: { value: fogNear }, uFogFar: { value: fogFar },
  };
  const oceanGeo = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, 1, 1); oceanGeo.rotateX(-Math.PI / 2);
  oceanMesh = new THREE.Mesh(oceanGeo, new THREE.ShaderMaterial({
    uniforms: oceanUniforms, transparent: true, depthWrite: false,
    vertexShader: `varying vec3 vWorldPos; varying float vFogDepth; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vWorldPos = wp.xyz; vec4 mv = viewMatrix * wp; vFogDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `
      uniform float uTime; uniform sampler2D uTex; uniform vec3 uSunDir; uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
      varying vec3 vWorldPos; varying float vFogDepth;
      void main(){
        vec2 uv1 = vWorldPos.xz * 0.011 + vec2(uTime * 0.032, uTime * 0.018);
        vec2 uv2 = vWorldPos.xz * 0.019 - vec2(uTime * 0.021, -uTime * 0.014);
        vec3 t1 = texture2D(uTex, uv1).rgb; vec3 t2 = texture2D(uTex, uv2).rgb;
        float wave = sin(vWorldPos.x * 0.045 + uTime * 1.4) * cos(vWorldPos.z * 0.038 + uTime * 1.1);
        vec3 N = normalize(vec3(wave * 0.06, 1.0, (t1.b - t2.b) * 0.16));
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 deepCol = mix(vec3(0.06, 0.28, 0.48), ((t1 + t2) * 0.5) * vec3(0.45, 0.85, 1.1), 0.55);
        vec3 col = mix(deepCol, uFogColor * 0.96, fresnel * 0.62);
        vec3 H = normalize(uSunDir + V);
        col += vec3(1.0, 0.96, 0.85) * pow(max(dot(N, H), 0.0), 96.0) * 0.72;
        gl_FragColor = vec4(mix(col, uFogColor, smoothstep(uFogNear, uFogFar, vFogDepth)), mix(0.76, 0.94, fresnel));
      }
    `
  }));
  oceanMesh.position.y = SEA_LEVEL; oceanMesh.renderOrder = 10; oceanMesh.frustumCulled = false;
  scene.add(oceanMesh);
}

const CLOUD_COUNT = IS_LOW_END ? 12 : (IS_TOUCH ? 18 : 34);
const CLOUD_RANGE = CHUNK_SIZE * Math.max(1.2, VIEW_RADIUS - 0.25);
{
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  for (const [x,y,r] of [[64,70,30],[40,75,22],[88,75,22],[52,55,20],[76,55,20],[64,45,18]]) {
    const gr = g.createRadialGradient(x,y,2,x,y,r);
    gr.addColorStop(0,'rgba(255,255,255,0.92)'); gr.addColorStop(1,'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x,y,r,0,Math.PI*2); g.fill();
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  cloudMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1), new THREE.ShaderMaterial({
    uniforms: { uTex: { value: tex }, uFogNear: { value: fogNear * 0.85 }, uFogFar: { value: CLOUD_RANGE * 1.15 } },
    transparent: true, depthWrite: false,
    vertexShader: `
      uniform float uFogNear; uniform float uFogFar; varying vec2 vUv; varying float vAlpha;
      void main(){
        vUv = uv;
        vec3 center = (instanceMatrix * vec4(0.0,0.0,0.0,1.0)).xyz;
        vec3 mvC = (viewMatrix * vec4(center, 1.0)).xyz;
        mvC.xy += position.xy * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
        vAlpha = 1.0 - smoothstep(uFogNear, uFogFar, -mvC.z);
        gl_Position = projectionMatrix * vec4(mvC, 1.0);
      }
    `,
    fragmentShader: `uniform sampler2D uTex; varying vec2 vUv; varying float vAlpha; void main(){ vec4 t = texture2D(uTex, vUv); float a = t.a * 0.80 * vAlpha; if (a < 0.015) discard; gl_FragColor = vec4(t.rgb, a); }`
  }), CLOUD_COUNT);
  cloudMesh.renderOrder = 11; cloudMesh.frustumCulled = false;
  const d = new THREE.Object3D();
  for (let i = 0; i < CLOUD_COUNT; i++) {
    const cd = { x: (Math.random()-0.5)*CLOUD_RANGE*2, y: 600+Math.random()*1350, z: (Math.random()-0.5)*CLOUD_RANGE*2, w: 170+Math.random()*240, h: 95+Math.random()*125 };
    cloudData.push(cd); d.position.set(cd.x, cd.y, cd.z); d.scale.set(cd.w, cd.h, 1); d.updateMatrix(); cloudMesh.setMatrixAt(i, d.matrix);
  }
  cloudMesh.instanceMatrix.needsUpdate = true; scene.add(cloudMesh);
}
} // end buildOceanAndClouds
sceneryReady = Boolean(oceanMesh && cloudMesh);

function updateClouds(acX, acZ, dt, windX, windZ) {
  if (!cloudMesh || !sceneryReady) return;
  const span = CLOUD_RANGE * 2, arr = cloudMesh.instanceMatrix.array;
  for (let i = 0; i < CLOUD_COUNT; i++) {
    const cd = cloudData[i];
    cd.x += windX * dt * 0.35; cd.z += windZ * dt * 0.35;
    while (cd.x - acX > CLOUD_RANGE) cd.x -= span;
    while (cd.x - acX < -CLOUD_RANGE) cd.x += span;
    while (cd.z - acZ > CLOUD_RANGE) cd.z -= span;
    while (cd.z - acZ < -CLOUD_RANGE) cd.z += span;
    const o = i * 16; arr[o+12] = cd.x; arr[o+13] = cd.y; arr[o+14] = cd.z;
  }
  cloudMesh.instanceMatrix.needsUpdate = true;
}

// ============================================================
//  CHUNK POOLING, LOD & NON-BLOCKING STREAMING
// ============================================================
const activeChunks = new Map(), chunkPool = [], terrainPools = LOD_SEGS.map(() => []), propPool = [];
const _dummy = new THREE.Object3D();

function acquireChunkMesh(lod) {
  if (terrainPools[lod].length > 0) return terrainPools[lod].pop();
  const M = LOD_SEGS[lod] + 3, geo = new THREE.BufferGeometry();
  geo.setIndex(sharedIndices[lod]);
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(M * M * 3), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(M * M * 3), 3));
  const mesh = new THREE.Mesh(geo, terrainMat); mesh.frustumCulled = true; mesh.renderOrder = 0; return mesh;
}
function acquirePropPair() {
  if (propPool.length > 0) return propPool.pop();
  const trees = new THREE.InstancedMesh(treeGeo, treeMat, MAX_TREES_PER_CHUNK);
  const blds = new THREE.InstancedMesh(bldGeo, bldMat, MAX_BLD_PER_CHUNK);
  trees.frustumCulled = blds.frustumCulled = true;
  trees.boundingSphere = new THREE.Sphere(new THREE.Vector3(), CHUNK_SIZE);
  blds.boundingSphere = new THREE.Sphere(new THREE.Vector3(), CHUNK_SIZE);
  return { trees, blds };
}
function acquireChunkObj() {
  return chunkPool.length > 0 ? chunkPool.pop() :
    { group: new THREE.Group(), mesh: null, props: null, lod: 0, cx: 0, cz: 0, worldSphere: new THREE.Sphere() };
}
function applyChunkData(data) {
  const { cx, cz, lod, posArr, colArr, minY, maxY, treeArr, treeCount, bldArr, bldCount } = data;
  const key = chunkKey(cx, cz), existing = activeChunks.get(key);
  if (existing) { if (existing.lod === lod) return; releaseChunk(existing); activeChunks.delete(key); }
  const chunk = acquireChunkObj(), worldX = cx * CHUNK_SIZE, worldZ = cz * CHUNK_SIZE, mesh = acquireChunkMesh(lod);
  mesh.geometry.attributes.position.array.set(posArr);
  mesh.geometry.attributes.color.array.set(colArr);
  mesh.geometry.attributes.position.needsUpdate = true;
  mesh.geometry.attributes.color.needsUpdate = true;
  mesh.geometry.computeBoundingSphere();
  chunk.group.position.set(worldX, 0, worldZ); chunk.group.add(mesh);
  chunk.mesh = mesh; chunk.lod = lod; chunk.cx = cx; chunk.cz = cz;
  if (lod <= PROP_MAX_LOD && (treeCount > 0 || bldCount > 0)) {
    const props = acquirePropPair();
    for (let i = 0; i < treeCount; i++) {
      const o = i * 6;
      _dummy.position.set(treeArr[o], treeArr[o+1], treeArr[o+2]);
      _dummy.scale.set(treeArr[o+3], treeArr[o+4], treeArr[o+3]);
      _dummy.rotation.set(0, treeArr[o+5], 0);
      _dummy.updateMatrix(); props.trees.setMatrixAt(i, _dummy.matrix);
    }
    props.trees.count = treeCount; props.trees.visible = treeCount > 0;
    if (treeCount > 0) props.trees.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < bldCount; i++) {
      const o = i * 7;
      _dummy.position.set(bldArr[o], bldArr[o+1], bldArr[o+2]);
      _dummy.scale.set(bldArr[o+3], bldArr[o+4], bldArr[o+5]);
      _dummy.rotation.set(0, bldArr[o+6], 0);
      _dummy.updateMatrix(); props.blds.setMatrixAt(i, _dummy.matrix);
    }
    props.blds.count = bldCount; props.blds.visible = bldCount > 0;
    if (bldCount > 0) props.blds.instanceMatrix.needsUpdate = true;
    const midY = (Math.max(SEA_LEVEL, minY) + maxY + 45) * 0.5, propR = Math.hypot(CHUNK_SIZE * 0.5, maxY + 45 - midY);
    props.trees.boundingSphere.center.set(0, midY, 0); props.trees.boundingSphere.radius = propR;
    props.blds.boundingSphere.center.set(0, midY, 0); props.blds.boundingSphere.radius = propR;
    chunk.group.add(props.trees); chunk.group.add(props.blds); chunk.props = props;
  } else chunk.props = null;
  const effMin = Math.min(minY, SEA_LEVEL), effMax = Math.max(maxY + 48, SEA_LEVEL + 5);
  chunk.worldSphere.center.set(worldX, (effMin + effMax) * 0.5, worldZ);
  chunk.worldSphere.radius = Math.hypot(CHUNK_SIZE * 0.72, (effMax - effMin) * 0.5);
  scene.add(chunk.group); activeChunks.set(key, chunk); totalLoadedChunks = activeChunks.size;
}
function releaseChunk(chunk) {
  scene.remove(chunk.group);
  if (chunk.mesh) {
    chunk.group.remove(chunk.mesh);
    if (terrainPools[chunk.lod].length < MAX_POOL_PER_LOD) terrainPools[chunk.lod].push(chunk.mesh);
    else chunk.mesh.geometry.dispose();
    chunk.mesh = null;
  }
  if (chunk.props) {
    chunk.group.remove(chunk.props.trees); chunk.group.remove(chunk.props.blds);
    if (propPool.length < MAX_POOL_PER_LOD) propPool.push(chunk.props);
    chunk.props = null;
  }
  if (chunkPool.length < 120) chunkPool.push(chunk);
}

let lastCenterCX = 999999, lastCenterCZ = 999999, pendingQueue = [], totalLoadedChunks = 0, visibleChunks = 0, targetChunkCount = 1;
function onWorkerChunk(msg) {
  if (msg.epoch !== genEpoch) return;
  inFlightKeys.delete(msg.key);
  if ((msg.cx - lastCenterCX) ** 2 + (msg.cz - lastCenterCZ) ** 2 > VIEW_RADIUS_SQ) return;
  applyChunkData(msg);
}
function desiredLod(distChunks, cx, cz) {
  if (chunkOverlapsAirport(cx, cz, airports)) return 0;
  return distChunks <= 1 ? 0 : distChunks <= 2 ? 1 : 2;
}
function rebuildChunkQueue(acX, acZ) {
  const pcx = Math.round(acX / CHUNK_SIZE), pcz = Math.round(acZ / CHUNK_SIZE);
  if (pcx === lastCenterCX && pcz === lastCenterCZ) return;
  lastCenterCX = pcx; lastCenterCZ = pcz;
  for (const [key, ch] of activeChunks) {
    if ((ch.cx - pcx) ** 2 + (ch.cz - pcz) ** 2 > VIEW_RADIUS_SQ) { releaseChunk(ch); activeChunks.delete(key); }
  }
  pendingQueue.length = 0;
  let tot = 0;
  for (let dz = -VIEW_RADIUS; dz <= VIEW_RADIUS; dz++) for (let dx = -VIEW_RADIUS; dx <= VIEW_RADIUS; dx++) {
    if (dx * dx + dz * dz > VIEW_RADIUS_SQ) continue;
    tot++;
    const cx = pcx + dx, cz = pcz + dz, lod = desiredLod(Math.max(Math.abs(dx), Math.abs(dz)), cx, cz);
    const key = chunkKey(cx, cz), ex = activeChunks.get(key);
    if ((!ex || ex.lod !== lod) && !inFlightKeys.has(key)) pendingQueue.push({ cx, cz, lod, distSq: dx * dx + dz * dz, key });
  }
  targetChunkCount = tot;
  pendingQueue.sort((a, b) => a.distSq - b.distSq);
}
function processChunkQueue(syncForceCount = 0) {
  if (syncForceCount > 0) {
    let done = 0;
    while (done < syncForceCount && pendingQueue.length > 0) {
      const j = pendingQueue.shift();
      applyChunkData(buildChunkDataSync(j.cx, j.cz, j.lod, seedParams, worldSeed, airports)); done++;
    }
    return;
  }
  ensureTerrainWorker();
  if (workerEnabled && terrainWorker) {
    while (pendingQueue.length > 0 && inFlightKeys.size < MAX_WORKER_INFLIGHT) {
      const j = pendingQueue.shift();
      if ((j.cx - lastCenterCX) ** 2 + (j.cz - lastCenterCZ) ** 2 > VIEW_RADIUS_SQ) continue;
      const ex = activeChunks.get(j.key); if (ex && ex.lod === j.lod) continue;
      inFlightKeys.add(j.key);
      terrainWorker.postMessage({ type: 'gen', epoch: genEpoch, key: j.key, cx: j.cx, cz: j.cz, lod: j.lod });
    }
  } else {
    // Main-thread fallback: strict per-frame budget to avoid freezes
    const limit = IS_LOW_END ? 1 : MAX_SYNC_CHUNKS_PER_FRAME;
    let done = 0;
    while (done < limit && pendingQueue.length > 0) {
      const j = pendingQueue.shift();
      if ((j.cx - lastCenterCX) ** 2 + (j.cz - lastCenterCZ) ** 2 > VIEW_RADIUS_SQ) continue;
      const ex = activeChunks.get(j.key); if (ex && ex.lod === j.lod) continue;
      applyChunkData(buildChunkDataSync(j.cx, j.cz, j.lod, seedParams, worldSeed, airports)); done++;
    }
  }
}
function clearAllChunks() {
  genEpoch++; inFlightKeys.clear();
  for (const ch of activeChunks.values()) releaseChunk(ch);
  activeChunks.clear(); pendingQueue.length = 0; lastCenterCX = 999999; lastCenterCZ = 999999; totalLoadedChunks = 0;
}
const _frustum = new THREE.Frustum(), _projScreenMat = new THREE.Matrix4();
function cullChunksToFrustum() {
  camera.updateMatrixWorld();
  _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _frustum.setFromProjectionMatrix(_projScreenMat);
  let vis = 0;
  for (const ch of activeChunks.values()) { const v = _frustum.intersectsSphere(ch.worldSphere); ch.group.visible = v; if (v) vis++; }
  visibleChunks = vis;
}

// ============================================================
//  SUKHOI Su-33 FLANKER-D MODEL
// ============================================================
function mergeNonIndexed(geoms) {
  const conv = geoms.map(g => g.index ? g.toNonIndexed() : g);
  let total = 0; for (const g of conv) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3); let off = 0;
  for (const g of conv) { pos.set(g.attributes.position.array, off); off += g.attributes.position.array.length; g.dispose(); }
  const m = new THREE.BufferGeometry(); m.setAttribute('position', new THREE.BufferAttribute(pos, 3)); m.computeVertexNormals(); return m;
}
function extrudeFlat(shape, thickness, yOff) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  g.rotateX(Math.PI / 2); g.translate(0, yOff, 0); return g;
}

const aircraftGroup = new THREE.Group();
scene.add(aircraftGroup);
const matHull  = new THREE.MeshStandardMaterial({ color: 0x829caf, metalness: 0.42, roughness: 0.48 });
const matCamo  = new THREE.MeshStandardMaterial({ color: 0x405f78, metalness: 0.34, roughness: 0.56 });
const matTrim  = new THREE.MeshStandardMaterial({ color: 0xd9e3eb, metalness: 0.52, roughness: 0.38 });
const matDark  = new THREE.MeshStandardMaterial({ color: 0x202a35, metalness: 0.58, roughness: 0.5 });
const matGlass = new THREE.MeshPhysicalMaterial({ color: 0x5bb8dc, metalness: 0.18, roughness: 0.12, transparent: true, opacity: 0.58, clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide, depthWrite: false });
const matTire  = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.94 });

{
  const spine = new THREE.BoxGeometry(1.15, 0.72, 7.6); spine.translate(0, 0.34, 1.0);
  const foreBody = new THREE.CylinderGeometry(0.46, 0.62, 3.2, 8); foreBody.rotateX(Math.PI / 2); foreBody.translate(0, 0.16, 4.9);
  const boomL = new THREE.BoxGeometry(1.15, 0.78, 7.6); boomL.translate(1.26, -0.08, -1.65);
  const boomR = new THREE.BoxGeometry(1.15, 0.78, 7.6); boomR.translate(-1.26, -0.08, -1.65);
  const sting = new THREE.ConeGeometry(0.36, 3.4, 8); sting.rotateX(-Math.PI / 2); sting.translate(0, 0.08, -5.65);
  const stingBase = new THREE.BoxGeometry(0.86, 0.48, 3.2); stingBase.translate(0, 0.08, -3.2);

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0.85, 3.8); wingShape.lineTo(1.75, 2.0); wingShape.lineTo(7.15, -1.75);
  wingShape.lineTo(7.15, -3.05); wingShape.lineTo(1.75, -2.55); wingShape.lineTo(-1.75, -2.55);
  wingShape.lineTo(-7.15, -3.05); wingShape.lineTo(-7.15, -1.75); wingShape.lineTo(-1.75, 2.0);
  wingShape.lineTo(-0.85, 3.8); wingShape.closePath();

  const canLShape = new THREE.Shape();
  canLShape.moveTo(0.88, 4.45); canLShape.lineTo(2.45, 2.95); canLShape.lineTo(2.45, 2.35); canLShape.lineTo(0.88, 2.75); canLShape.closePath();
  const canRShape = new THREE.Shape();
  canRShape.moveTo(-0.88, 4.45); canRShape.lineTo(-2.45, 2.95); canRShape.lineTo(-2.45, 2.35); canRShape.lineTo(-0.88, 2.75); canRShape.closePath();

  const stLShape = new THREE.Shape();
  stLShape.moveTo(1.55, -3.6); stLShape.lineTo(4.6, -5.6); stLShape.lineTo(4.6, -6.55); stLShape.lineTo(1.55, -5.55); stLShape.closePath();
  const stRShape = new THREE.Shape();
  stRShape.moveTo(-1.55, -3.6); stRShape.lineTo(-4.6, -5.6); stRShape.lineTo(-4.6, -6.55); stRShape.lineTo(-1.55, -5.55); stRShape.closePath();

  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([
    spine, foreBody, boomL, boomR, sting, stingBase,
    extrudeFlat(wingShape, 0.22, 0.18),
    extrudeFlat(canLShape, 0.12, 0.22), extrudeFlat(canRShape, 0.12, 0.22),
    extrudeFlat(stLShape, 0.14, 0.06), extrudeFlat(stRShape, 0.14, 0.06)
  ]), matHull));

  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0); finShape.lineTo(2.75, 0); finShape.lineTo(3.15, 2.65); finShape.lineTo(1.35, 2.65); finShape.closePath();
  const finL = new THREE.ExtrudeGeometry(finShape, { depth: 0.16, bevelEnabled: false }); finL.rotateY(Math.PI / 2); finL.translate(1.48, 0.26, -2.55);
  const finR = new THREE.ExtrudeGeometry(finShape, { depth: 0.16, bevelEnabled: false }); finR.rotateY(Math.PI / 2); finR.translate(-1.64, 0.26, -2.55);
  const camoWL = new THREE.Shape(); camoWL.moveTo(2.5, 0.8); camoWL.lineTo(5.6, -0.8); camoWL.lineTo(5.6, -2.1); camoWL.lineTo(2.5, -1.6); camoWL.closePath();
  const camoWR = new THREE.Shape(); camoWR.moveTo(-2.5, 0.8); camoWR.lineTo(-5.6, -0.8); camoWR.lineTo(-5.6, -2.1); camoWR.lineTo(-2.5, -1.6); camoWR.closePath();
  const camoSpine = new THREE.BoxGeometry(0.95, 0.25, 3.6); camoSpine.translate(0, 0.64, -0.6);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([finL, finR, extrudeFlat(camoWL, 0.24, 0.19), extrudeFlat(camoWR, 0.24, 0.19), camoSpine]), matCamo));

  const radome = new THREE.ConeGeometry(0.46, 3.1, 10); radome.rotateX(Math.PI / 2); radome.translate(0, 0.08, 7.95);
  const finTipL = new THREE.BoxGeometry(0.18, 0.36, 1.85); finTipL.translate(1.56, 2.95, -4.82);
  const finTipR = new THREE.BoxGeometry(0.18, 0.36, 1.85); finTipR.translate(-1.56, 2.95, -4.82);
  const pitot = new THREE.CylinderGeometry(0.02, 0.04, 0.9, 5); pitot.rotateX(Math.PI / 2); pitot.translate(0, 0.08, 9.75);
  const belly = new THREE.BoxGeometry(1.4, 0.22, 6.2); belly.translate(0, -0.45, 0.8);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([radome, finTipL, finTipR, pitot, belly]), matTrim));

  const intL = new THREE.BoxGeometry(1.02, 0.72, 2.9); intL.translate(1.22, -0.42, 2.45);
  const intR = new THREE.BoxGeometry(1.02, 0.72, 2.9); intR.translate(-1.22, -0.42, 2.45);
  const nozL = new THREE.CylinderGeometry(0.48, 0.42, 1.5, 12); nozL.rotateX(Math.PI / 2); nozL.translate(1.26, -0.08, -5.85);
  const nozR = new THREE.CylinderGeometry(0.48, 0.42, 1.5, 12); nozR.rotateX(Math.PI / 2); nozR.translate(-1.26, -0.08, -5.85);
  const railL = new THREE.CylinderGeometry(0.11, 0.11, 2.4, 6); railL.rotateX(Math.PI / 2); railL.translate(7.24, 0.08, -2.35);
  const railR = new THREE.CylinderGeometry(0.11, 0.11, 2.4, 6); railR.rotateX(Math.PI / 2); railR.translate(-7.24, 0.08, -2.35);
  const pylL = new THREE.BoxGeometry(0.16, 0.28, 1.9); pylL.translate(4.1, -0.18, -1.65);
  const pylR = new THREE.BoxGeometry(0.16, 0.28, 1.9); pylR.translate(-4.1, -0.18, -1.65);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([intL, intR, nozL, nozR, railL, railR, pylL, pylR]), matDark));

  const cock = new THREE.Mesh(new THREE.SphereGeometry(0.54, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), matGlass);
  cock.position.set(0, 0.56, 3.65); cock.scale.set(0.92, 0.78, 2.75); aircraftGroup.add(cock);

  const coaming = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.055, 6, 18, Math.PI), matDark);
  coaming.rotation.x = Math.PI / 2; coaming.position.set(0, 0.69, 3.75); coaming.scale.set(1, 1, 2.7); aircraftGroup.add(coaming);
  const navRed = new THREE.Mesh(new THREE.SphereGeometry(0.105, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3344 }));
  const navGreen = new THREE.Mesh(new THREE.SphereGeometry(0.105, 8, 6), new THREE.MeshBasicMaterial({ color: 0x42ff9a }));
  navRed.position.set(7.05, 0.14, -2.55); navGreen.position.set(-7.05, 0.14, -2.55);
  aircraftGroup.add(navRed, navGreen);
  const tailLight = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xeaf7ff }));
  tailLight.position.set(0, 0.2, -7.15); aircraftGroup.add(tailLight);
}

const airbrakePivot = new THREE.Group(); airbrakePivot.position.set(0, 0.77, 0.55);
const abFlap = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.09, 2.05), matCamo); abFlap.position.set(0, 0, -1.02);
airbrakePivot.add(abFlap); aircraftGroup.add(airbrakePivot);

aircraftGroup.traverse(obj => {
  if (obj.isMesh || obj.isInstancedMesh) { obj.castShadow = !IS_TOUCH; obj.receiveShadow = !IS_TOUCH; }
});
const gearGroup = new THREE.Group(); aircraftGroup.add(gearGroup);
{
  const struts = [], wheels = [];
  const noseLeg = new THREE.CylinderGeometry(0.085, 0.085, 1.65, 6); noseLeg.translate(0, -0.9, 4.15); struts.push(noseLeg);
  const nW1 = new THREE.CylinderGeometry(0.32, 0.32, 0.16, 10); nW1.rotateZ(Math.PI / 2); nW1.translate(0.22, -1.7, 4.15); wheels.push(nW1);
  const nW2 = new THREE.CylinderGeometry(0.32, 0.32, 0.16, 10); nW2.rotateZ(Math.PI / 2); nW2.translate(-0.22, -1.7, 4.15); wheels.push(nW2);
  for (const gx of [2.15, -2.15]) {
    const leg = new THREE.CylinderGeometry(0.10, 0.09, 1.65, 6); leg.translate(gx, -0.82, -0.55); struts.push(leg);
    const w = new THREE.CylinderGeometry(0.42, 0.42, 0.28, 10); w.rotateZ(Math.PI / 2); w.translate(gx, -1.60, -0.55); wheels.push(w);
  }
  gearGroup.add(new THREE.Mesh(mergeNonIndexed(struts), matDark));
  gearGroup.add(new THREE.Mesh(mergeNonIndexed(wheels), matTire));
}

// Twin Afterburner Plumes (Fixed UV direction: len = vUv.y)
const abUniforms = { uTime: { value: 0 }, uPower: { value: 0 }, uAB: { value: 0 } };
const abMat = new THREE.ShaderMaterial({
  uniforms: abUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform float uTime; uniform float uPower; uniform float uAB; varying vec2 vUv;
    void main(){
      float len = vUv.y;
      float flicker = 0.86 + 0.14 * sin(uTime * 72.0 + len * 20.0);
      float diamonds = pow(max(0.0, cos(len * 24.0 - uTime * 30.0)), 4.0) * uAB;
      vec3 dryCol = vec3(1.0, 0.56, 0.14);
      vec3 abCore = mix(vec3(0.75, 0.90, 1.0), vec3(0.38, 0.68, 1.0), smoothstep(0.0, 0.35, len));
      vec3 abCol  = mix(abCore, vec3(1.0, 0.55, 0.16), smoothstep(0.22, 0.95, len));
      vec3 col = mix(dryCol, abCol, uAB) * (1.0 + diamonds * 1.15);
      float alpha = pow(max(0.0, 1.0 - len), 1.35) * uPower * flicker * (0.48 + 0.52 * uAB);
      if (alpha < 0.02) discard;
      gl_FragColor = vec4(col, alpha);
    }
  `
});
const abConeGeo = new THREE.ConeGeometry(0.42, 4.4, 12, 1, true); abConeGeo.rotateX(-Math.PI / 2); abConeGeo.translate(0, 0, -2.2);
const abPlumeL = new THREE.Mesh(abConeGeo, abMat); abPlumeL.position.set(1.26, -0.08, -6.5); aircraftGroup.add(abPlumeL);
const abPlumeR = new THREE.Mesh(abConeGeo, abMat); abPlumeR.position.set(-1.26, -0.08, -6.5); aircraftGroup.add(abPlumeR);

// Prandtl-Glauert Vapor Cone
const vaporUniforms = { uTime: { value: 0 }, uAlpha: { value: 0 } };
const vaporGeo = new THREE.ConeGeometry(7.2, 8.8, 22, 1, true); vaporGeo.rotateX(Math.PI / 2);
const vaporCone = new THREE.Mesh(vaporGeo, new THREE.ShaderMaterial({
  uniforms: vaporUniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  vertexShader: `varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos; void main(){ vUv = uv; vNormalV = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewPos = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `
    uniform float uTime; uniform float uAlpha; varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos;
    void main(){
      float fres = 1.0 - abs(dot(normalize(vNormalV), normalize(vViewPos)));
      float edgeFade = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.35, vUv.y);
      float noise = 0.72 + 0.28 * sin(vUv.x * 28.0 + uTime * 22.0) * cos(vUv.y * 16.0 - uTime * 18.0);
      float a = pow(fres, 0.65) * edgeFade * noise * uAlpha;
      if (a < 0.015) discard;
      gl_FragColor = vec4(0.92, 0.96, 1.0, a * 0.78);
    }
  `
}));
vaporCone.position.set(0, 0.1, -1.8); vaporCone.visible = false; aircraftGroup.add(vaporCone);

// Sonic Boom Shockwave Rings
const shockRings = [];
{
  const rg = new THREE.RingGeometry(2.6, 4.0, 32);
  for (let i = 0; i < 3; i++) {
    const rm = new THREE.MeshBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(rg, rm); mesh.visible = false; scene.add(mesh);
    shockRings.push({ mesh, mat: rm, age: 99, active: false });
  }
}
function spawnShockRing(pos, quat) {
  const sr = shockRings.find(r => !r.active) || shockRings[0];
  sr.active = true; sr.age = 0; sr.mesh.position.copy(pos); sr.mesh.quaternion.copy(quat); sr.mesh.scale.setScalar(1); sr.mesh.visible = true;
}

// Wingtip Trails
const TRAIL_PTS = 44;
function createTrail() {
  const geo = new THREE.BufferGeometry(); const pos = new Float32Array(TRAIL_PTS * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0xf4f9ff, transparent: true, opacity: 0.45, depthWrite: false });
  const line = new THREE.Line(geo, mat); line.frustumCulled = false; scene.add(line);
  return { line, geo, mat, pos, filled: 0 };
}
const trailL = createTrail(), trailR = createTrail();
function resetTrails(pos) {
  for (const t of [trailL, trailR]) {
    for (let i = 0; i < TRAIL_PTS; i++) { t.pos[i*3] = pos.x; t.pos[i*3+1] = pos.y; t.pos[i*3+2] = pos.z; }
    t.filled = 0; t.geo.attributes.position.needsUpdate = true; t.line.visible = false;
  }
}
const _tipL = new THREE.Vector3(), _tipR = new THREE.Vector3(); let trailTimer = 0;
function updateTrails(dt, emit, intensity) {
  trailTimer += dt; if (trailTimer < 0.03) return; trailTimer = 0;
  if (!emit) {
    trailL.mat.opacity *= 0.85; trailR.mat.opacity *= 0.85;
    if (trailL.mat.opacity < 0.03) { trailL.line.visible = trailR.line.visible = false; trailL.filled = trailR.filled = 0; }
    return;
  }
  _tipL.set(7.24, 0.08, -3.55).applyQuaternion(ac.renderQuat).add(ac.renderPos);
  _tipR.set(-7.24, 0.08, -3.55).applyQuaternion(ac.renderQuat).add(ac.renderPos);
  for (const [t, p] of [[trailL, _tipL], [trailR, _tipR]]) {
    if (t.filled === 0) { for (let i = 0; i < TRAIL_PTS; i++) { t.pos[i*3] = p.x; t.pos[i*3+1] = p.y; t.pos[i*3+2] = p.z; } t.filled = 1; }
    else { t.pos.copyWithin(3, 0, (TRAIL_PTS - 1) * 3); t.pos[0] = p.x; t.pos[1] = p.y; t.pos[2] = p.z; }
    t.mat.opacity = Math.min(0.68, intensity); t.line.visible = true; t.geo.attributes.position.needsUpdate = true;
  }
}

// Smoke Puff Pool
const SMOKE_COUNT = 32;
const smokeData = Array.from({ length: SMOKE_COUNT }, () => ({ active: false, age: 0, life: 1, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s: 1 }));
const smokeMesh = new THREE.InstancedMesh(
  new THREE.SphereGeometry(0.9, 6, 5),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.65, depthWrite: false }),
  SMOKE_COUNT
);
smokeMesh.frustumCulled = false; smokeMesh.visible = false;
{
  const w = new THREE.Color(0xffffff);
  for (let i = 0; i < SMOKE_COUNT; i++) {
    smokeMesh.setColorAt(i, w);
    _dummy.position.set(0, -9999, 0); _dummy.scale.setScalar(0.001); _dummy.updateMatrix();
    smokeMesh.setMatrixAt(i, _dummy.matrix);
  }
  smokeMesh.instanceColor.needsUpdate = true; smokeMesh.instanceMatrix.needsUpdate = true;
}
scene.add(smokeMesh);
const _smokeColWhite = new THREE.Color(0xf2f6fa), _smokeColDark = new THREE.Color(0x2a2a2e);
let smokeCursor = 0, smokeWasActive = false;
function spawnSmoke(x, y, z, scale = 1.4, dark = false) {
  const idx = smokeCursor; smokeCursor = (smokeCursor + 1) % SMOKE_COUNT;
  const s = smokeData[idx];
  s.active = true; s.age = 0; s.life = dark ? 2.2 : 0.85;
  s.x = x; s.y = y; s.z = z; s.vx = (Math.random()-0.5)*4; s.vy = 1.2+Math.random()*2.5; s.vz = (Math.random()-0.5)*4; s.s = scale;
  smokeMesh.setColorAt(idx, dark ? _smokeColDark : _smokeColWhite); smokeMesh.instanceColor.needsUpdate = true;
}
function updateSmoke(dt) {
  let any = false;
  for (let i = 0; i < SMOKE_COUNT; i++) {
    const s = smokeData[i]; if (!s.active) continue;
    s.age += dt;
    if (s.age >= s.life) {
      s.active = false; _dummy.position.set(0, -9999, 0); _dummy.scale.setScalar(0.001);
      _dummy.updateMatrix(); smokeMesh.setMatrixAt(i, _dummy.matrix);
    } else {
      any = true; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      const t = s.age / s.life;
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.scale.setScalar(Math.max(0.01, s.s * (0.7 + t * 2.5) * (1 - t * 0.45)));
      _dummy.updateMatrix(); smokeMesh.setMatrixAt(i, _dummy.matrix);
    }
  }
  smokeMesh.visible = any;
  if (any || smokeWasActive) smokeMesh.instanceMatrix.needsUpdate = true;
  smokeWasActive = any;
}

// ============================================================
//  WEB AUDIO ENGINE
// ============================================================
const audio = { ctx: null, enabled: true, unlocked: false, master: null, engOsc: null, engGain: null, roarGain: null, roarFilter: null, windGain: null, windFilter: null, warnTimer: 0, noiseBuf: null };
function initAudio() {
  if (audio.unlocked) { if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume().catch(() => {}); return; }
  try {
    const ACtx = window.AudioContext || window.webkitAudioContext; if (!ACtx) return;
    const ctx = new ACtx(); audio.ctx = ctx;
    const master = ctx.createGain(); master.gain.value = audio.enabled ? 0.52 : 0; master.connect(ctx.destination); audio.master = master;
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    audio.noiseBuf = buf;

    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 120;
    const oscF = ctx.createBiquadFilter(); oscF.type = 'lowpass'; oscF.frequency.value = 600;
    const oscG = ctx.createGain(); oscG.gain.value = 0;
    osc.connect(oscF); oscF.connect(oscG); oscG.connect(master); osc.start();
    audio.engOsc = osc; audio.engGain = oscG;

    const roar = ctx.createBufferSource(); roar.buffer = buf; roar.loop = true;
    const roarF = ctx.createBiquadFilter(); roarF.type = 'lowpass'; roarF.frequency.value = 260;
    const roarG = ctx.createGain(); roarG.gain.value = 0;
    roar.connect(roarF); roarF.connect(roarG); roarG.connect(master); roar.start();
    audio.roarFilter = roarF; audio.roarGain = roarG;

    const wind = ctx.createBufferSource(); wind.buffer = buf; wind.loop = true;
    const windF = ctx.createBiquadFilter(); windF.type = 'bandpass'; windF.frequency.value = 500; windF.Q.value = 1.2;
    const windG = ctx.createGain(); windG.gain.value = 0;
    wind.connect(windF); windF.connect(windG); windG.connect(master); wind.start();
    audio.windFilter = windF; audio.windGain = windG;
    audio.unlocked = true;
  } catch (_) {}
}
function playSonicBoom() {
  if (!audio.unlocked || !audio.enabled || !audio.ctx) return;
  const ctx = audio.ctx, now = ctx.currentTime;
  for (const off of [0, 0.14]) {
    const t = now + off;
    const osc = ctx.createOscillator(); osc.type = 'triangle';
    osc.frequency.setValueAtTime(118, t); osc.frequency.exponentialRampToValueAtTime(24, t + 0.44);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.001, t);
    og.gain.linearRampToValueAtTime(off === 0 ? 0.95 : 0.65, t + 0.012); og.gain.exponentialRampToValueAtTime(0.001, t + 0.56);
    osc.connect(og); og.connect(audio.master); osc.start(t); osc.stop(t + 0.6);
    const n = ctx.createBufferSource(); n.buffer = audio.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(1100, t); f.frequency.exponentialRampToValueAtTime(90, t + 0.48);
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(off === 0 ? 0.85 : 0.55, t + 0.01); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
    n.connect(f); f.connect(ng); ng.connect(audio.master); n.start(t); n.stop(t + 0.55);
  }
}
function playBeep(freq = 880, dur = 0.08, vol = 0.14, type = 'sine') {
  if (!audio.unlocked || !audio.enabled || !audio.ctx) return;
  const ctx = audio.ctx, t = ctx.currentTime, o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(audio.master); o.start(t); o.stop(t + dur + 0.02);
}
function playTouchdown(hard = false) {
  if (!audio.unlocked || !audio.enabled || !audio.ctx) return;
  const ctx = audio.ctx, t = ctx.currentTime, n = ctx.createBufferSource(); n.buffer = audio.noiseBuf;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = hard ? 280 : 1850; f.Q.value = hard ? 0.8 : 4.0;
  const g = ctx.createGain(); g.gain.setValueAtTime(hard ? 0.7 : 0.28, t); g.gain.exponentialRampToValueAtTime(0.001, t + (hard ? 0.45 : 0.22));
  n.connect(f); f.connect(g); g.connect(audio.master); n.start(t); n.stop(t + 0.5);
}
function updateAudio(dt) {
  if (!audio.unlocked || !audio.ctx) return;
  const t = audio.ctx.currentTime;
  const on = audio.enabled && !paused && gameState === 'playing';
  audio.master.gain.setTargetAtTime(on ? 0.52 : 0, t, 0.05);
  if (!on) return;
  const ab = ac.throttle > 0.8 ? (ac.throttle - 0.8) / 0.2 : 0, sup = ac.mach > 1.03 ? 0.45 : 1;
  audio.engOsc.frequency.setTargetAtTime(95 + ac.throttle * 310 + ab * 75, t, 0.06);
  audio.engGain.gain.setTargetAtTime(ac.crashed ? 0 : (0.04 + ac.throttle * 0.11) * sup, t, 0.06);
  audio.roarFilter.frequency.setTargetAtTime((220 + ac.throttle * 430 + ab * 540) * (ac.mach > 1.03 ? 0.55 : 1), t, 0.06);
  audio.roarGain.gain.setTargetAtTime(ac.crashed ? 0 : (0.08 + ac.throttle * 0.28 + ab * 0.34) * sup, t, 0.06);
  const wl = clamp(ac.airspeed / 360, 0, 1);
  audio.windFilter.frequency.setTargetAtTime(360 + wl * 1400 - ac.airbrakeDeploy * 240, t, 0.06);
  audio.windGain.gain.setTargetAtTime(ac.crashed ? 0 : (wl * 0.20 + ac.airbrakeDeploy * wl * 0.14 + ac.buffet * 0.12), t, 0.05);
  audio.warnTimer -= dt;
  if (!ac.crashed && audio.warnTimer <= 0) {
    if (ac.stall && !ac.onGround) { playBeep(760, 0.08, 0.16, 'square'); audio.warnTimer = 0.24; }
    else if (ac.lowAlt && !ac.onGround && ac.vsiFpm < -950) { playBeep(520, 0.12, 0.2, 'sawtooth'); audio.warnTimer = 0.42; }
  }
}

// ============================================================
//  SCRATCH VECTORS & AIRCRAFT STATE
// ============================================================
const _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _left = new THREE.Vector3();
const _vRel = new THREE.Vector3(), _vBody = new THREE.Vector3(), _invQ = new THREE.Quaternion();
const _vDir = new THREE.Vector3(), _liftDir = new THREE.Vector3(), _force = new THREE.Vector3(), _accel = new THREE.Vector3();
const _axis = new THREE.Vector3(), _dq = new THREE.Quaternion(), _tmp = new THREE.Vector3();
const _wWorld = new THREE.Vector3(), _wLocal = new THREE.Vector3(), _gNorm = new THREE.Vector3();
const _fLocal = new THREE.Vector3(), _torque = new THREE.Vector3(), _wind = new THREE.Vector3();
const _tgtDir = new THREE.Vector3(), _tBody = new THREE.Vector3();

const ac = {
  pos: new THREE.Vector3(), prevPos: new THREE.Vector3(), renderPos: new THREE.Vector3(),
  vel: new THREE.Vector3(),
  quat: new THREE.Quaternion(), prevQuat: new THREE.Quaternion(), renderQuat: new THREE.Quaternion(),
  angVel: new THREE.Vector3(),
  throttle: 0.0,
  // Approximate Su-33 operating configuration; public dimensions, not classified flight-test data.
  mass: 22000, wingArea: 67.8, chord: 4.6,
  maxDryThrust: 149000, maxABThrust: 245000, engineSpool: 0,
  elevator: 0, aileron: 0, rudder: 0,
  gear: true, gearDeploy: 1, flapsIdx: 0, flapsDeploy: 0,
  airbrake: false, airbrakeDeploy: 0, brakeHold: false,
  easyMode: true,
  stall: false, lowAlt: false, overWater: false, onGround: false, prevOnGround: false, onRunway: false,
  crashed: false,
  alpha: 0, beta: 0, airspeed: 0, mach: 0, gForce: 1, vsiFpm: 0, agl: 0,
  soundBroken: false, shake: 0, buffet: 0, spawnMode: 'rwy', spawnGrace: 0, smokeTimer: 0,
};
const AIRFRAME_GEOMETRY = Object.freeze({ span: 14.7, length: 21.9, height: 5.9 });
const AIRFRAME_INERTIA = Object.freeze({
  pitch: ac.mass * (AIRFRAME_GEOMETRY.length ** 2 + AIRFRAME_GEOMETRY.height ** 2) / 12,
  yaw: ac.mass * (AIRFRAME_GEOMETRY.length ** 2 + AIRFRAME_GEOMETRY.span ** 2) / 12,
  roll: ac.mass * (AIRFRAME_GEOMETRY.span ** 2 + AIRFRAME_GEOMETRY.height ** 2) / 12
});
const director = { heading: 0, pitch: 0 };
const cameraLook = { yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0, pointers: new Map(), mouseLook: false, lastX: 0, lastY: 0 };
const _camFrame = new THREE.Quaternion(), _camOffset = new THREE.Quaternion(), _camEuler = new THREE.Euler(0, 0, 0, 'YXZ');

function syncDirectorToAircraft() {
  const f = _tmp.set(0, 0, 1).applyQuaternion(ac.quat);
  director.heading = Math.atan2(-f.x, f.z);
  director.pitch = Math.asin(clamp(f.y, -1, 1));
}

let bannerTimer = 0;
const bannerEl = document.getElementById('banner');
function showBanner(title, sub = '', cls = '', dur = 3.2) {
  if (gameState !== 'playing') return;
  bannerEl.className = 'show ' + cls;
  bannerEl.innerHTML = title + (sub ? `<small>${sub}</small>` : '');
  bannerTimer = dur;
}
bannerEl.addEventListener('pointerdown', e => { if (ac.crashed) { e.preventDefault(); e.stopPropagation(); resetAircraft(); } });

// ============================================================
//  MAIN MENU LOGIC & UI SYNC
// ============================================================
const hudCanvas = document.getElementById('hud'), hudCtx = hudCanvas.getContext('2d');
const panelCanvas = document.createElement('canvas'), panelCtx = panelCanvas.getContext('2d');
const gOverlayEl = document.getElementById('gOverlay');
const topActionsEl = document.getElementById('topActions');
const desktopCtrlEl = document.getElementById('desktopControls');
const hintEl = document.getElementById('controls-hint');
const touchEl = document.getElementById('touch');

function syncMenuButtons() {
  document.getElementById('menuRwy').classList.toggle('active', ac.spawnMode === 'rwy');
  document.getElementById('menuAir').classList.toggle('active', ac.spawnMode === 'air');
  document.getElementById('menuEasy').classList.toggle('active', ac.easyMode);
  const ms = document.getElementById('menuSim');
  ms.classList.toggle('active', !ac.easyMode);
  ms.classList.toggle('sim', !ac.easyMode);
}

function setGameplayUI(show) {
  hudCanvas.style.display = show ? 'block' : 'none';
  topActionsEl.style.display = show ? 'grid' : 'none';
  if (IS_TOUCH) {
    touchEl.style.display = show ? 'block' : 'none';
    hintEl.style.display = 'none';
    desktopCtrlEl.style.display = 'none';
  } else {
    touchEl.style.display = 'none';
    hintEl.style.display = show ? 'block' : 'none';
    desktopCtrlEl.style.display = show ? 'flex' : 'none';
  }
}

function enterPlay() {
  initAudio();
  gameState = 'playing';
  menuEl.classList.add('hidden');
  setGameplayUI(true);
  resetAircraft(false);
  playBeep(660, 0.08, 0.1);
}

function openMenu() {
  gameState = 'menu';
  bannerEl.className = ''; bannerTimer = 0;
  gOverlayEl.style.opacity = '0';
  setGameplayUI(false);
  // Park Su-33 cleanly on runway for live 3D showcase!
  const apt = airports[0];
  ac.pos.set(apt.x, apt.elev + WHEEL_DROP - 0.16, apt.z - apt.halfL + 85);
  ac.prevPos.copy(ac.pos); ac.renderPos.copy(ac.pos);
  ac.quat.identity(); ac.prevQuat.identity(); ac.renderQuat.identity();
  ac.vel.set(0, 0, 0); ac.angVel.set(0, 0, 0);
  ac.gear = true; ac.gearDeploy = 1; ac.flapsIdx = 1; ac.flapsDeploy = 0.5;
  ac.throttle = 0.15; ac.crashed = false;
  resetTrails(ac.pos);
  syncMenuButtons();
  menuEl.classList.remove('hidden');
}

document.getElementById('menuRwy').addEventListener('pointerdown', e => { e.preventDefault(); ac.spawnMode = 'rwy'; syncMenuButtons(); });
document.getElementById('menuAir').addEventListener('pointerdown', e => { e.preventDefault(); ac.spawnMode = 'air'; syncMenuButtons(); });
document.getElementById('menuEasy').addEventListener('pointerdown', e => { e.preventDefault(); ac.easyMode = true; syncMenuButtons(); });
document.getElementById('menuSim').addEventListener('pointerdown', e => { e.preventDefault(); ac.easyMode = false; syncMenuButtons(); });
document.getElementById('btnPlay').addEventListener('pointerdown', e => { e.preventDefault(); enterPlay(); });
document.getElementById('btnMenuMap').addEventListener('pointerdown', e => { e.preventDefault(); generateNewWorld(true); });
document.getElementById('btnMenu').addEventListener('pointerdown', e => { e.preventDefault(); openMenu(); });

const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
const _snapFwd = new THREE.Vector3(), _snapUp = new THREE.Vector3();
function snapCamera() {
  const portrait = window.innerWidth < window.innerHeight;
  const dist = portrait ? 48 : 32, height = portrait ? 10.6 : 8.2, lookAhead = portrait ? 24 : 20;
  _snapFwd.set(0, 0, 1).applyQuaternion(ac.quat); _snapUp.set(0, 1, 0).applyQuaternion(ac.quat);
  camPos.copy(ac.pos).addScaledVector(_snapFwd, -dist).addScaledVector(_snapUp, height);
  camLook.copy(ac.pos).addScaledVector(_snapFwd, lookAhead);
  camera.position.copy(camPos); camera.lookAt(camLook); skyDome.position.copy(camera.position);
}

function syncUIButtons() {
  const gOn = ac.gear, bOn = ac.airbrake || ac.brakeHold;
  document.getElementById('dGear').classList.toggle('active', gOn);
  document.getElementById('mGear').classList.toggle('active', gOn);
  document.getElementById('dFlap').textContent = ac.flapsIdx === 0 ? 'FLAP 0' : ac.flapsIdx === 1 ? 'FLAP 1' : 'FLAP F';
  document.getElementById('dFlap').classList.toggle('active', ac.flapsIdx > 0);
  document.getElementById('mFlap').textContent = ac.flapsIdx === 0 ? 'FLAP' : ac.flapsIdx === 1 ? 'FLP 1' : 'FLP F';
  document.getElementById('mFlap').classList.toggle('active', ac.flapsIdx > 0);
  document.getElementById('dBrake').classList.toggle('active', bOn);
  document.getElementById('mBrake').classList.toggle('active', bOn);
  const dMode = document.getElementById('dMode'), mMode = document.getElementById('mMode');
  dMode.textContent = ac.easyMode ? 'EASY' : 'SIM'; mMode.textContent = ac.easyMode ? 'EASY' : 'SIM';
  dMode.classList.toggle('active', ac.easyMode); dMode.classList.toggle('sim', !ac.easyMode);
  mMode.classList.toggle('active', ac.easyMode); mMode.classList.toggle('sim', !ac.easyMode);
  document.getElementById('stickLabel').textContent = ac.easyMode ? 'PITCH / ROLL · ASSIST' : 'PITCH / ROLL';
  document.getElementById('btnSpawn').textContent = ac.spawnMode === 'rwy' ? 'AIR' : 'RWY';
  document.getElementById('btnSound').classList.toggle('active', audio.enabled);
  syncThrottleUI(); syncMenuButtons();
}

function toggleGear() { ac.gear = !ac.gear; playBeep(ac.gear ? 320 : 480, 0.08, 0.1); syncUIButtons(); markHudDirty(); }
function cycleFlaps() { ac.flapsIdx = (ac.flapsIdx + 1) % 3; playBeep(520 + ac.flapsIdx * 110, 0.06, 0.08); syncUIButtons(); markHudDirty(); }
function toggleAirbrake() { ac.airbrake = !ac.airbrake; playBeep(420, 0.06, 0.08); syncUIButtons(); markHudDirty(); }
function toggleMode() {
  ac.easyMode = !ac.easyMode; if (ac.easyMode) syncDirectorToAircraft();
  playBeep(ac.easyMode ? 880 : 400, 0.08, 0.1);
  showBanner(ac.easyMode ? 'MODE: EASY · INSTRUCTOR ASSIST' : 'MODE: SIM · MANUAL', ac.easyMode ? 'Stability assist aktif · looping dan aileron roll tetap tersedia' : 'Kontrol pitch/roll manual penuh', ac.easyMode ? 'good' : '', 2.2);
  syncUIButtons(); markHudDirty();
}
function toggleSound() { audio.enabled = !audio.enabled; initAudio(); syncUIButtons(); }
function toggleSpawnMode() { ac.spawnMode = ac.spawnMode === 'rwy' ? 'air' : 'rwy'; resetAircraft(false); }

function resetAircraft(minimalInit = false) {
  const apt = airports[0];
  ac.crashed = false; ac.stall = false; ac.lowAlt = false; ac.shake = 0; ac.buffet = 0; ac.soundBroken = false;
  ac.angVel.set(0, 0, 0); ac.quat.identity(); ac.prevQuat.identity(); ac.renderQuat.identity();
  ac.elevator = 0; ac.aileron = 0; ac.rudder = 0; ac.engineSpool = 0;
  ac.gForce = 1; ac.alpha = 0; ac.beta = 0; ac.airbrake = false; ac.airbrakeDeploy = 0; ac.brakeHold = false;
  ac.spawnGrace = 0.65;
  bannerEl.className = ''; bannerTimer = 0;

  if (ac.spawnMode === 'rwy') {
    ac.pos.set(apt.x, apt.elev + WHEEL_DROP - 0.16, apt.z - apt.halfL + 85);
    ac.vel.set(0, 0, 0); ac.throttle = gameState === 'menu' ? 0.15 : 0.0;
    ac.gear = true; ac.gearDeploy = 1; ac.flapsIdx = 1; ac.flapsDeploy = 0.5;
    ac.onGround = true; ac.prevOnGround = true; ac.onRunway = true;
    showBanner('SU-33 READY — RWY 36', 'Geser throttle ke atas (AB 80%+), tarik naik ~120 kt', 'good', 2.8);
  } else {
    ac.pos.set(apt.x, apt.elev + 520, apt.z - apt.halfL - 1350);
    ac.vel.set(0, 0, 155); ac.throttle = 0.68;
    ac.gear = false; ac.gearDeploy = 0; ac.flapsIdx = 0; ac.flapsDeploy = 0;
    ac.onGround = false; ac.prevOnGround = false; ac.onRunway = false;
    showBanner('SU-33 AIRBORNE — EASY MODE', 'Arahkan target hijau tengah · Throttle 80%+ Sonic Boom', 'sonic', 2.6);
  }
  syncDirectorToAircraft();
  ac.prevPos.copy(ac.pos); ac.renderPos.copy(ac.pos);
  resetTrails(ac.pos);
  gearGroup.visible = ac.gearDeploy > 0.02; gearGroup.scale.y = Math.max(0.01, ac.gearDeploy);
  snapCamera();
  rebuildChunkQueue(ac.pos.x, ac.pos.z);
  // During first boot (minimalInit) skip sync terrain — deferred after menu is interactive.
  // Later resets still build 1–2 nearby chunks so landing surface exists immediately.
  if (!minimalInit) {
    processChunkQueue(IS_LOW_END ? 1 : 2);
    processChunkQueue(0);
  }
  syncUIButtons(); markHudDirty();
}

function generateNewWorld(stayInMenu = false) {
  clearAllChunks(); pickWorldSeed(); rebuildAirportVisuals();
  if (workerEnabled && terrainWorker) terrainWorker.postMessage({ type: 'seed', sp: seedParams, seed: worldSeed, apts: airports });
  if (stayInMenu) {
    const apt = airports[0];
    ac.pos.set(apt.x, apt.elev + WHEEL_DROP - 0.16, apt.z - apt.halfL + 85);
    ac.prevPos.copy(ac.pos); ac.renderPos.copy(ac.pos);
    rebuildChunkQueue(ac.pos.x, ac.pos.z);
    processChunkQueue(IS_LOW_END ? 1 : 2); processChunkQueue(0);
  } else resetAircraft(false);
}

// ============================================================
//  INPUT & STICKY VERTICAL THROTTLE
// ============================================================
const keys = {}, input = { pitch: 0, roll: 0, yaw: 0 };
const touchState = { yawL: false, yawR: false };
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.repeat) return;
  if (gameState !== 'playing') { if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); enterPlay(); } return; }
  if (e.code === 'KeyR') resetAircraft(false);
  if (e.code === 'KeyG') toggleGear();
  if (e.code === 'KeyC') cycleFlaps();
  if (e.code === 'KeyV') toggleAirbrake();
  if (e.code === 'KeyX') toggleMode();
  if (e.code === 'KeyT') toggleSpawnMode();
  if (e.code === 'KeyN') generateNewWorld(false);
  if (e.code === 'KeyM') toggleSound();
  if (e.code === 'KeyF') cycleFpsCap();
  if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', e => { keys[e.code] = false; });
window.addEventListener('blur', () => {
  for (const code of Object.keys(keys)) keys[code] = false;
  input.pitch = input.roll = input.yaw = 0;
  stickL.active = false; stickL.x = stickL.y = 0;
  touchState.yawL = touchState.yawR = false;
  cameraLook.mouseLook = false; cameraLook.pointers.clear();
  cameraLook.targetYaw = cameraLook.targetPitch = 0;
  for (const id of ['mYawL', 'mYawR']) document.getElementById(id)?.classList.remove('active');
  const knob = document.getElementById('knobL');
  if (knob) knob.style.transform = 'translate3d(0,0,0)';
});

const bindTap = (id, fn) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); initAudio(); fn(); });
};
bindTap('btnReset', () => resetAircraft(false)); bindTap('btnSpawn', toggleSpawnMode); bindTap('btnSound', toggleSound);
bindTap('dGear', toggleGear); bindTap('dFlap', cycleFlaps); bindTap('dBrake', toggleAirbrake); bindTap('dMode', toggleMode);
bindTap('mGear', toggleGear); bindTap('mFlap', cycleFlaps); bindTap('mBrake', toggleAirbrake); bindTap('mMode', toggleMode);

function bindHold(id, k) {
  const el = document.getElementById(id); if (!el) return;
  const on = e => { e.preventDefault(); e.stopPropagation(); initAudio(); touchState[k] = true; el.classList.add('active'); };
  const off = e => { e.preventDefault(); touchState[k] = false; el.classList.remove('active'); };
  el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off);
}
bindHold('mYawL', 'yawL'); bindHold('mYawR', 'yawR');

const stickL = { x: 0, y: 0, active: false };
{
  const el = document.getElementById('stickL'), knob = document.getElementById('knobL');
  let pid = null, cx = 0, cy = 0, maxR = 45;
  function update(px, py) {
    let dx = px - cx, dy = py - cy; const d = Math.hypot(dx, dy);
    if (d > maxR) { dx = dx / d * maxR; dy = dy / d * maxR; }
    stickL.x = dx / maxR; stickL.y = dy / maxR; knob.style.transform = `translate3d(${dx}px,${dy}px,0)`;
  }
  el.addEventListener('pointerdown', e => {
    e.preventDefault(); initAudio(); if (pid !== null) return;
    pid = e.pointerId; try { el.setPointerCapture(e.pointerId); } catch (_) {}
    const r = el.getBoundingClientRect(); cx = r.left + r.width * 0.5; cy = r.top + r.height * 0.5; maxR = r.width * 0.5 - 18;
    stickL.active = true; update(e.clientX, e.clientY);
  });
  el.addEventListener('pointermove', e => { if (e.pointerId !== pid) return; e.preventDefault(); update(e.clientX, e.clientY); });
  const end = e => { if (e.pointerId !== pid) return; pid = null; stickL.active = false; stickL.x = stickL.y = 0; knob.style.transform = 'translate3d(0,0,0)'; };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  window.addEventListener('blur', () => { pid = null; stickL.active = false; stickL.x = stickL.y = 0; knob.style.transform = 'translate3d(0,0,0)'; });
}

const thrTrack = document.getElementById('thrTrack'), thrFill = document.getElementById('thrFill');
const thrKnob = document.getElementById('thrKnob'), thrReadout = document.getElementById('thrReadout');
let lastShownThr = -1;
function syncThrottleUI() {
  const pct = Math.round(ac.throttle * 100); if (pct === lastShownThr) return; lastShownThr = pct;
  const isAB = ac.throttle > 0.805;
  thrFill.style.height = (ac.throttle * 95) + '%'; thrKnob.style.bottom = (4 + ac.throttle * 92) + '%';
  thrFill.classList.toggle('ab', isAB); thrKnob.classList.toggle('ab', isAB); thrReadout.classList.toggle('ab', isAB);
  thrReadout.textContent = isAB ? `AB ${pct}%` : (pct === 0 ? 'IDLE' : `${pct}%`);
}
{
  let pid = null, rectTop = 0, rectH = 160;
  function setFromY(clientY) {
    let frac = clamp(1 - (clientY - rectTop) / rectH, 0, 1);
    if (Math.abs(frac - 0.80) < 0.018) frac = 0.80;
    ac.throttle = frac; syncThrottleUI();
  }
  thrTrack.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation(); initAudio(); if (pid !== null) return;
    pid = e.pointerId; try { thrTrack.setPointerCapture(e.pointerId); } catch (_) {}
    const r = thrTrack.getBoundingClientRect(); rectTop = r.top + 8; rectH = Math.max(40, r.height - 16);
    setFromY(e.clientY);
  });
  thrTrack.addEventListener('pointermove', e => { if (e.pointerId !== pid) return; e.preventDefault(); setFromY(e.clientY); });
  const end = e => { if (e.pointerId !== pid) return; pid = null; };
  thrTrack.addEventListener('pointerup', end); thrTrack.addEventListener('pointercancel', end);
  window.addEventListener('blur', () => { pid = null; });
}

function readInput(dt) {
  let pitch = 0, roll = 0, yaw = 0, thrDelta = 0;
  if (keys['KeyW'] || keys['ArrowUp'])    pitch += 1;
  if (keys['KeyS'] || keys['ArrowDown'])  pitch -= 1;
  if (keys['KeyA'] || keys['ArrowLeft'])  roll  -= 1;
  if (keys['KeyD'] || keys['ArrowRight']) roll  += 1;
  if (keys['KeyQ'] || touchState.yawL)    yaw   -= 1;
  if (keys['KeyE'] || touchState.yawR)    yaw   += 1;
  if (keys['Space']) thrDelta += 1;
  if (keys['ShiftLeft'] || keys['ShiftRight']) thrDelta -= 1;
  ac.brakeHold = !!keys['KeyB'];
  if (stickL.active) { roll += stickL.x; pitch += -stickL.y; }
  const response = 1 - Math.exp(-dt * (ac.easyMode ? 8.5 : 11.5));
  const targetPitch = clamp(pitch, -1, 1), targetRoll = clamp(roll, -1, 1), targetYaw = clamp(yaw, -1, 1);
  input.pitch += (targetPitch - input.pitch) * response;
  input.roll += (targetRoll - input.roll) * response;
  input.yaw += (targetYaw - input.yaw) * response;
  if (Math.abs(input.pitch) < 0.008) input.pitch = 0;
  if (Math.abs(input.roll) < 0.008) input.roll = 0;
  if (Math.abs(input.yaw) < 0.008) input.yaw = 0;
  if (thrDelta !== 0) { ac.throttle = clamp(ac.throttle + thrDelta * dt * 0.65, 0, 1); syncThrottleUI(); }
}

// ============================================================
//  PHYSICS ENGINE (120 Hz, Fixed Bugs + Option A Director)
// ============================================================
const GEAR_PTS = [
  new THREE.Vector3(0, -WHEEL_DROP, 4.15),
  new THREE.Vector3(2.15, -WHEEL_DROP, -0.55),
  new THREE.Vector3(-2.15, -WHEEL_DROP, -0.55)
];
let simTime = 0;

function stepPhysics(dt) {
  simTime += dt;
  if (ac.spawnGrace > 0) ac.spawnGrace = Math.max(0, ac.spawnGrace - dt);
  ac.prevPos.copy(ac.pos); ac.prevQuat.copy(ac.quat);
  if (ac.crashed) { ac.vel.multiplyScalar(Math.exp(-5 * dt)); ac.angVel.multiplyScalar(Math.exp(-8 * dt)); return; }

  ac.gearDeploy += ((ac.gear ? 1 : 0) - ac.gearDeploy) * Math.min(1, dt * 3.8);
  ac.flapsDeploy += ((ac.flapsIdx * 0.5) - ac.flapsDeploy) * Math.min(1, dt * 3.2);
  ac.airbrakeDeploy += ((ac.airbrake ? 1 : 0) - ac.airbrakeDeploy) * Math.min(1, dt * 6.5);

  const atm = atmosphere(ac.pos.y);
  const windStr = 2.0 + Math.min(14, ac.pos.y * 0.0016);
  _wind.set(windStr * 0.7, 0, windStr * 0.35);
  if (ac.agl < 220 && ac.airspeed > 25) {
    const gust = (1 - ac.agl / 220) * (ac.easyMode ? 0.45 : 0.85);
    _wind.x += Math.sin(simTime * 1.9 + ac.pos.z * 0.02) * gust;
    _wind.y += Math.cos(simTime * 2.7 + ac.pos.x * 0.02) * gust * 0.55;
  }

  _fwd.set(0, 0, 1).applyQuaternion(ac.quat);
  _up.set(0, 1, 0).applyQuaternion(ac.quat);
  _left.set(1, 0, 0).applyQuaternion(ac.quat);
  _invQ.copy(ac.quat).invert();

  _vRel.copy(ac.vel).sub(_wind);
  _vBody.copy(_vRel).applyQuaternion(_invQ);
  const vMag = _vBody.length(), airspeed = Math.max(vMag, 0.1);
  ac.airspeed = vMag;
  const mach = vMag / atm.a; ac.mach = mach;

  // Preserve signed forward flow: using abs(vBody.z) breaks AoA in inverted flight.
  const alpha = vMag > 2 ? Math.atan2(-_vBody.y, Math.abs(_vBody.z) < 0.8 ? Math.sign(_vBody.z || 1) * 0.8 : _vBody.z) : 0;
  const beta  = vMag > 2 ? Math.asin(clamp(_vBody.x / airspeed, -1, 1)) : 0;
  ac.alpha = alpha; ac.beta = beta;
  const qDyn = 0.5 * atm.rho * airspeed * airspeed;

  let pg = 1.0;
  if (mach < 0.86) pg = 1 / Math.sqrt(Math.max(0.32, 1 - mach * mach));
  else if (mach < 1.14) pg = 1.32 - ((mach - 0.86) / 0.28) * 0.26;
  else pg = Math.max(0.75, 1.06 / Math.sqrt(Math.max(0.65, mach * mach - 1)));
  pg = clamp(pg, 0.78, 1.36);

  const alphaDeg = alpha * 57.2957795;
  const stallDeg = (ac.easyMode ? 27 : 21) + ac.flapsDeploy * 4.5;
  const cl0 = 0.12 + ac.flapsDeploy * 0.58;
  const clSlope = 0.084 * pg;
  ac.stall = vMag > 18 && Math.abs(alphaDeg) > stallDeg;
  // Buffet builds progressively near critical AoA and through the transonic band.
  const aoaBuffet = smoothstep(stallDeg - 7, stallDeg + 2, Math.abs(alphaDeg));
  const transonicBuffet = smoothstep(0.88, 0.99, mach) * (1 - smoothstep(1.08, 1.2, mach)) * 0.42;
  const buffetTarget = vMag > 55 ? Math.max(aoaBuffet, transonicBuffet) : 0;
  ac.buffet += (buffetTarget - ac.buffet) * (1 - Math.exp(-dt * 6));

  // Continuous lift curve: lift peaks at critical AoA, then decays smoothly.
  const absAlpha = Math.abs(alphaDeg), alphaSign = Math.sign(alphaDeg) || 1;
  // Keep the lift curve continuous at critical AoA, then model progressive
  // separation rather than an abrupt binary loss of lift.
  const clPeak = clamp(cl0 + clSlope * stallDeg, 0.25, 2.05);
  let CL;
  if (absAlpha <= stallDeg) CL = cl0 + clSlope * alphaDeg;
  else {
    const postStall = absAlpha - stallDeg;
    CL = alphaSign * (0.30 + (clPeak - 0.30) * Math.exp(-postStall * 0.075));
  }
  CL = clamp(CL, -1.5, 2.05);

  let waveDrag = 0;
  if (mach > 0.82) {
    waveDrag = 0.018 * Math.exp(-Math.pow((mach - 1.02) / 0.12, 2))
      + (mach > 1.0 ? Math.min(0.013, (mach - 1.0) * 0.008 + 0.005) : 0);
  }
  // Induced drag makes high-G turns trade speed for manoeuvrability.
  const inducedDrag = (CL * CL) / (Math.PI * 3.2 * 0.82);
  const transonicDrag = waveDrag * (1 + Math.max(0, Math.abs(alphaDeg) - 8) * 0.012);
  const CD = 0.0145 + transonicDrag + inducedDrag + Math.abs(beta) * 0.32
    + (ac.stall ? 0.16 : 0) + ac.gearDeploy * 0.025 + ac.flapsDeploy * 0.065 + ac.airbrakeDeploy * 0.10;

  const terrainH = heightAt(ac.pos.x, ac.pos.z);
  const surfaceH = terrainH > SEA_LEVEL ? terrainH : SEA_LEVEL;
  ac.overWater = terrainH <= SEA_LEVEL;
  ac.onRunway = !!isOnRunway(ac.pos.x, ac.pos.z);
  const agl = Math.max(0, ac.pos.y - surfaceH - WHEEL_DROP * ac.gearDeploy);
  ac.agl = agl; ac.lowAlt = agl < 55;

  const ge = agl < 16 ? 1 + (1 - agl / 16) * 0.28 : 1;
  const liftMag = qDyn * ac.wingArea * CL * ge, dragMag = qDyn * ac.wingArea * CD;

  // Engine spool inertia: thrust follows throttle progressively, not instantly.
  const spoolRate = ac.throttle > ac.engineSpool ? 1.35 : 2.15;
  ac.engineSpool += (ac.throttle - ac.engineSpool) * (1 - Math.exp(-spoolRate * dt));
  const dryFrac = Math.min(ac.engineSpool / 0.80, 1);
  const abFrac = ac.engineSpool > 0.80 ? (ac.engineSpool - 0.80) / 0.20 : 0;
  const ramRecovery = clamp(1 + 0.10 * mach - 0.025 * mach * mach, 0.72, 1.12);
  const thrustMag = (ac.maxDryThrust * dryFrac + (ac.maxABThrust - ac.maxDryThrust) * abFrac)
    * Math.pow(atm.rho / RHO0, 0.72) * ramRecovery;

  if (vMag > 0.01) _vDir.copy(_vRel).multiplyScalar(1 / vMag); else _vDir.copy(_fwd);
  _liftDir.copy(_up).sub(_tmp.copy(_vDir).multiplyScalar(_up.dot(_vDir)));
  if (_liftDir.lengthSq() < 1e-4) _liftDir.copy(_up);
  _liftDir.normalize();

  _force.set(0, -GRAV * ac.mass, 0);
  _force.addScaledVector(_liftDir, liftMag);
  _force.addScaledVector(_vDir, -dragMag);
  _force.addScaledVector(_left, -qDyn * ac.wingArea * 0.55 * beta);
  _force.addScaledVector(_fwd, thrustMag);
  const normalForce = _force.dot(_up) + GRAV * ac.mass * _up.y;

  let gearContacts = 0, totalGearNormal = 0;
  if (ac.gearDeploy > 0.45 && !ac.overWater) {
    const kSpring = ac.mass * 16.5, cDamp = ac.mass * 5.6;
    for (let i = 0; i < 3; i++) {
      _wLocal.copy(GEAR_PTS[i]); _wLocal.y = -(0.5 + (WHEEL_DROP - 0.5) * ac.gearDeploy);
      _wWorld.copy(_wLocal).applyQuaternion(ac.quat).add(ac.pos);
      const gh = heightAt(_wWorld.x, _wWorld.z), comp = gh - _wWorld.y;
      if (comp > 0) {
        gearContacts++; terrainNormal(_wWorld.x, _wWorld.z, _gNorm);
        _tmp.copy(_wLocal).applyQuaternion(ac.quat);
        const rvx = ac.vel.x + (ac.angVel.y * _tmp.z - ac.angVel.z * _tmp.y);
        const rvy = ac.vel.y + (ac.angVel.z * _tmp.x - ac.angVel.x * _tmp.z);
        const rvz = ac.vel.z + (ac.angVel.x * _tmp.y - ac.angVel.y * _tmp.x);
        const vn = rvx * _gNorm.x + rvy * _gNorm.y + rvz * _gNorm.z;
        const fn = Math.max(0, comp * kSpring - vn * cDamp);
        _force.addScaledVector(_gNorm, fn); totalGearNormal += fn;
        _fLocal.copy(_gNorm).applyQuaternion(_invQ).multiplyScalar(fn);
        _torque.crossVectors(_wLocal, _fLocal);
        ac.angVel.x += (_torque.x / AIRFRAME_INERTIA.pitch) * dt;
        ac.angVel.z += (_torque.z / AIRFRAME_INERTIA.roll) * dt;
      }
    }
  }

  ac.prevOnGround = ac.onGround; ac.onGround = gearContacts > 0;
  if (ac.onGround) {
    const braking = ac.brakeHold || ac.airbrake;
    const muRoll = ac.onRunway ? (braking ? 0.65 : 0.015) : (braking ? 0.72 : 0.085);
    const vFwdG = ac.vel.dot(_fwd), vLatG = ac.vel.dot(_left);
    if (Math.abs(vFwdG) > 0.15) _force.addScaledVector(_fwd, -Math.sign(vFwdG) * Math.min(Math.abs(vFwdG) * ac.mass * 6, totalGearNormal * muRoll));
    else if (ac.throttle < 0.06 && braking) { ac.vel.x *= Math.exp(-8 * dt); ac.vel.z *= Math.exp(-8 * dt); }
    _force.addScaledVector(_left, -Math.sign(vLatG) * Math.min(Math.abs(vLatG) * ac.mass * 9, totalGearNormal * (ac.onRunway ? 0.95 : 0.55)));
    const steerCmd = ac.easyMode ? clamp(input.yaw + input.roll * 0.7, -1, 1) : input.yaw;
    if (Math.abs(vFwdG) > 0.5) {
      const steerRate = clamp(Math.abs(vFwdG) / 14, 0, 1) * (1 - clamp(Math.abs(vFwdG) / 95, 0, 0.65));
      ac.angVel.y += (-steerCmd * steerRate * 1.4 - ac.angVel.y * 3.8) * dt * 3.2;
    }
    ac.angVel.x *= Math.exp(-2.8 * dt); ac.angVel.z *= Math.exp(-4.5 * dt); ac.angVel.y *= Math.exp(-2.5 * dt);
  }

  if (ac.pos.y < surfaceH + 0.85) {
    if (ac.overWater) { triggerCrash('SPLASHED IN WATER', 'Pull up over the ocean!'); return; }
    if (ac.gearDeploy < 0.55 && ac.vel.length() > 12) { triggerCrash('BELLY CRASH', 'Deploy Landing Gear (G) before landing!'); return; }
    ac.pos.y = surfaceH + 0.85; if (ac.vel.y < 0) ac.vel.y = 0;
  }

  if (ac.onGround && !ac.prevOnGround && !ac.crashed && ac.spawnGrace <= 0) {
    const pitchDeg = Math.asin(clamp(_fwd.y, -1, 1)) * 57.2957795;
    const rollDeg = Math.atan2(_left.y, _up.y) * 57.2957795;
    const vsiFpm = Math.round(ac.vel.y * 196.8504), absVsi = Math.abs(vsiFpm);
    if (ac.gearDeploy < 0.6) { triggerCrash('GEAR-UP CRASH', 'Press G to lower landing gear'); return; }
    if (Math.abs(rollDeg) > 25 || pitchDeg < -12 || pitchDeg > 28) { triggerCrash('CRASH — BAD ATTITUDE', `Bank ${Math.round(rollDeg)}° · Pitch ${Math.round(pitchDeg)}°`); return; }
    if (absVsi > 1150) { triggerCrash('HARD IMPACT CRASH', `Vertical speed ${vsiFpm} fpm (max ~1100)`); return; }
    const rwyTag = ac.onRunway ? 'ON RUNWAY' : 'OFF-RUNWAY';
    const grade = absVsi < 220 ? 'BUTTER LANDING!' : absVsi < 500 ? 'GOOD LANDING' : absVsi < 820 ? 'FIRM LANDING' : 'HARD LANDING';
    showBanner(grade, `${vsiFpm} FPM · ${rwyTag} — Hold B / BRK to stop`, absVsi < 550 ? 'good' : '', 3.6);
    playTouchdown(absVsi > 700);
    ac.shake = Math.max(ac.shake, clamp(absVsi / 900, 0.12, 0.6));
    spawnSmoke(ac.pos.x + _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z + _left.z * 2.15, 1.3);
    spawnSmoke(ac.pos.x - _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z - _left.z * 2.15, 1.3);
  }

  _accel.copy(_force).multiplyScalar(1 / ac.mass);
  ac.vel.addScaledVector(_accel, dt); ac.pos.addScaledVector(ac.vel, dt);
  ac.vsiFpm = ac.vel.y * 196.8504;
  ac.gForce = clamp((normalForce + totalGearNormal * _up.y) / (ac.mass * GRAV), -4.5, 11.5);

  let cmdPitch = input.pitch, cmdRoll = input.roll, cmdYaw = input.yaw;
  if (ac.easyMode) {
    // Instructor assist stabilizes the aircraft, but never substitutes heading
    // steering for roll or clamps pitch attitude. Full loops and axial rolls remain possible.
    if (ac.onGround) {
      if (input.pitch < 0) cmdPitch = input.pitch * 0.5;
      cmdRoll = 0;
    } else {
      const gLimit = 7.2;
      const gMargin = clamp((gLimit - Math.max(0, ac.gForce)) / 1.35, 0.18, 1);
      cmdPitch *= gMargin;
      // Gentle coordination only; the pilot retains direct pitch, roll and yaw authority.
      cmdYaw = clamp(input.yaw - beta * 0.45, -1, 1);
    }
  }

  // Control authority follows dynamic pressure, with a mild transonic reduction.
  const machControl = mach < 0.82 ? 1 : mach < 1.15
    ? 1 - smoothstep(0.82, 1.15, mach) * 0.18
    : 0.82;
  // Instructor mode gently limits excessive angle of attack before the wing reaches stall.
  // The simulator mode keeps the pilot fully responsible for AoA management.
  if (ac.easyMode && !ac.onGround) {
    const aoaAbs = Math.abs(alphaDeg);
    const protect = smoothstep(23, 35, aoaAbs);
    if (alphaDeg > 0) cmdPitch = Math.min(cmdPitch, 0.26 - protect * 0.68);
    else if (alphaDeg < 0) cmdPitch = Math.max(cmdPitch, -0.26 + protect * 0.68);
    cmdRoll *= 1 - protect * 0.16;
  }

  // Flight-control surfaces have finite actuator response. Commands are not
  // applied as instantaneous body torques.
  const surfaceRate = ac.easyMode ? 4.8 : 3.8;
  const surfaceBlend = 1 - Math.exp(-surfaceRate * dt);
  const controlEffectiveness = machControl * (1 - smoothstep(stallDeg - 1, stallDeg + 15, Math.abs(alphaDeg)) * 0.62);
  ac.elevator += (cmdPitch * 0.40 - ac.elevator) * surfaceBlend;
  ac.aileron += (cmdRoll * 0.34 - ac.aileron) * surfaceBlend;
  ac.rudder += (cmdYaw * 0.32 - ac.rudder) * surfaceBlend;

  // Approximate rigid-body inertias from public Su-33 dimensions. This is a
  // game-level mass distribution estimate, not a claim of exact aircraft data.
  const inertiaPitch = AIRFRAME_INERTIA.pitch;
  const inertiaYaw = AIRFRAME_INERTIA.yaw;
  const inertiaRoll = AIRFRAME_INERTIA.roll;
  const span = AIRFRAME_GEOMETRY.span;

  const speedForRates = Math.max(airspeed, 35);
  const pitchRateHat = ac.angVel.x * ac.chord / (2 * speedForRates);
  const yawRateHat = ac.angVel.y * span / (2 * speedForRates);
  const rollRateHat = ac.angVel.z * span / (2 * speedForRates);

  // Stability/control derivatives: x=pitch, y=yaw, z=roll in this model's
  // local coordinate convention. Moments scale with dynamic pressure and area.
  const pitchMomentCoeff = (-0.95 * ac.elevator + 0.38 * alpha - 5.5 * pitchRateHat) * controlEffectiveness;
  const yawMomentCoeff = (-0.16 * ac.rudder + 0.65 * beta - 2.1 * yawRateHat
    - ac.aileron * 0.025) * controlEffectiveness;
  const rollMomentCoeff = (0.12 * ac.aileron + 0.08 * beta - 0.95 * rollRateHat) * controlEffectiveness;

  const pitchMoment = qDyn * ac.wingArea * ac.chord * pitchMomentCoeff;
  const yawMoment = qDyn * ac.wingArea * span * yawMomentCoeff;
  const rollMoment = qDyn * ac.wingArea * span * rollMomentCoeff;

  // Euler rigid-body equations include gyroscopic coupling between axes.
  const p = ac.angVel.x, q = ac.angVel.y, r = ac.angVel.z;
  ac.angVel.x += (pitchMoment - (inertiaRoll - inertiaYaw) * q * r) / inertiaPitch * dt;
  ac.angVel.y += (yawMoment - (inertiaPitch - inertiaRoll) * r * p) / inertiaYaw * dt;
  ac.angVel.z += (rollMoment - (inertiaYaw - inertiaPitch) * p * q) / inertiaRoll * dt;

  // Keep numerical extremes bounded while allowing a complete axial roll.
  ac.angVel.x = clamp(ac.angVel.x, -2.8, 2.8);
  ac.angVel.y = clamp(ac.angVel.y, -1.9, 1.9);
  ac.angVel.z = clamp(ac.angVel.z, -4.4, 4.4);
  const wMag = ac.angVel.length();
  if (wMag > 1e-6) { _axis.copy(ac.angVel).divideScalar(wMag); _dq.setFromAxisAngle(_axis, wMag * dt); ac.quat.multiply(_dq).normalize(); }
  if (ac.pos.y > MAX_ALT) { ac.pos.y = MAX_ALT; if (ac.vel.y > 0) ac.vel.y = 0; }

  if (mach >= 1.0 && !ac.soundBroken) {
    ac.soundBroken = true; ac.shake = Math.max(ac.shake, 0.55);
    spawnShockRing(ac.pos, ac.quat); playSonicBoom();
    showBanner(`SONIC BOOM — MACH ${mach.toFixed(2)}`, `${Math.round(ac.airspeed * 1.94384)} KT · ${Math.round(ac.pos.y * 3.28084)} FT`, 'sonic', 2.4);
  } else if (mach < 0.93) ac.soundBroken = false;

  if (ac.stall && !ac.onGround) ac.shake = Math.max(ac.shake, ac.easyMode ? 0.025 : 0.09);
  if (ac.buffet > 0.08 && !ac.onGround) ac.shake = Math.max(ac.shake, ac.buffet * (ac.easyMode ? 0.035 : 0.055));
  if (mach > 0.94 && mach < 1.06) ac.shake = Math.max(ac.shake, 0.13);
  ac.shake *= Math.exp(-4.5 * dt);

  ac.smokeTimer -= dt;
  if (ac.onGround && (ac.brakeHold || ac.airbrake) && vMag > 18 && ac.smokeTimer <= 0) {
    ac.smokeTimer = 0.08;
    spawnSmoke(ac.pos.x + _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z + _left.z * 2.15, 0.85, false);
    spawnSmoke(ac.pos.x - _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z - _left.z * 2.15, 0.85, false);
  }
}

function triggerCrash(title, sub) {
  if (ac.crashed) return;
  ac.crashed = true; ac.throttle = 0; syncThrottleUI(); ac.shake = 1.0; playTouchdown(true);
  for (let i = 0; i < 6; i++) spawnSmoke(ac.pos.x + (Math.random()-0.5)*4, ac.pos.y + 1, ac.pos.z + (Math.random()-0.5)*4, 2.5, true);
  showBanner(title, sub + ' — Tap here or press R to respawn', 'crash', 99);
}

// ============================================================
//  CAMERA (MENU ORBIT + FLIGHT CHASE)
// ============================================================
const _cfwd = new THREE.Vector3(), _cup = new THREE.Vector3(), _desPos = new THREE.Vector3(), _desLook = new THREE.Vector3();
let menuOrbit = 0.55;
// Independent free-look: hold right mouse, or drag with two fingers on open screen space.
function isCameraControlTarget(target) {
  return !!(target && target.closest && target.closest('#touch, #topActions, #desktopControls, #mainMenu, button, input, select'));
}
document.addEventListener('contextmenu', e => { if (cameraLook.mouseLook) e.preventDefault(); });
document.addEventListener('pointerdown', e => {
  if (gameState !== 'playing' || isCameraControlTarget(e.target)) return;
  if (e.pointerType === 'mouse' && e.button === 2) {
    cameraLook.mouseLook = true; cameraLook.lastX = e.clientX; cameraLook.lastY = e.clientY; e.preventDefault();
  } else if (e.pointerType === 'touch') cameraLook.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});
document.addEventListener('pointermove', e => {
  if (cameraLook.mouseLook && e.pointerType === 'mouse') {
    const dx = e.clientX - cameraLook.lastX, dy = e.clientY - cameraLook.lastY;
    cameraLook.lastX = e.clientX; cameraLook.lastY = e.clientY;
    cameraLook.targetYaw = clamp(cameraLook.targetYaw - dx * 0.0045, -Math.PI, Math.PI);
    cameraLook.targetPitch = clamp(cameraLook.targetPitch - dy * 0.0035, -0.62, 0.62);
    e.preventDefault();
  } else if (e.pointerType === 'touch' && cameraLook.pointers.has(e.pointerId)) {
    const prev = cameraLook.pointers.get(e.pointerId);
    cameraLook.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (cameraLook.pointers.size >= 2) {
      cameraLook.targetYaw = clamp(cameraLook.targetYaw - (e.clientX - prev.x) * 0.004, -Math.PI, Math.PI);
      cameraLook.targetPitch = clamp(cameraLook.targetPitch - (e.clientY - prev.y) * 0.0032, -0.62, 0.62);
      e.preventDefault();
    }
  }
}, { passive: false });
function releaseCameraLook(e) {
  if (e.pointerType === 'mouse' && e.button === 2) {
    cameraLook.mouseLook = false; cameraLook.targetYaw = 0; cameraLook.targetPitch = 0;
  }
  if (e.pointerType === 'touch') {
    cameraLook.pointers.delete(e.pointerId);
    if (cameraLook.pointers.size < 2) { cameraLook.targetYaw = 0; cameraLook.targetPitch = 0; }
  }
}
document.addEventListener('pointerup', releaseCameraLook);
document.addEventListener('pointercancel', releaseCameraLook);

function updateMenuCamera(dt) {
  menuOrbit += dt * 0.22;
  const r = window.innerWidth < window.innerHeight ? 24 : 19;
  const cx = ac.pos.x + Math.sin(menuOrbit) * r;
  const cz = ac.pos.z + Math.cos(menuOrbit) * r;
  camera.position.set(cx, ac.pos.y + 4.8 + Math.sin(menuOrbit * 0.7) * 1.1, cz);
  camera.lookAt(ac.pos.x, ac.pos.y + 0.6, ac.pos.z + 1.0);
  if (Math.abs(camera.fov - 56) > 0.2) { camera.fov = 56; camera.updateProjectionMatrix(); }
  skyDome.position.copy(camera.position);
}

function updateCamera(dt) {
  const portrait = window.innerWidth < window.innerHeight;
  cameraLook.yaw += (cameraLook.targetYaw - cameraLook.yaw) * (1 - Math.exp(-8.5 * dt));
  cameraLook.pitch += (cameraLook.targetPitch - cameraLook.pitch) * (1 - Math.exp(-8.5 * dt));
  _camEuler.set(cameraLook.pitch, cameraLook.yaw, 0, 'YXZ');
  _camOffset.setFromEuler(_camEuler);
  _camFrame.copy(ac.renderQuat).multiply(_camOffset);
  _cfwd.set(0, 0, 1).applyQuaternion(_camFrame);
  _cup.set(0, 1, 0).applyQuaternion(_camFrame);
  const dist = (portrait ? 44 : 31) + Math.min(7, ac.mach * 3.6);
  const height = portrait ? 9.8 : 7.8, lookAhead = portrait ? 27 : 25;
  _desPos.copy(ac.renderPos).addScaledVector(_cfwd, -dist).addScaledVector(_cup, height);
  _desLook.copy(ac.renderPos).addScaledVector(_cfwd, lookAhead);
  // Camera catches up faster during manoeuvres, while remaining damped in cruise.
  const manoeuvre = clamp(ac.angVel.length() * 0.22 + Math.abs(ac.gForce - 1) * 0.055, 0, 1);
  const posRate = 5.2 + manoeuvre * 2.0, lookRate = 7.8 + manoeuvre * 1.6;
  const posK = 1 - Math.exp(-posRate * dt), lookK = 1 - Math.exp(-lookRate * dt);
  camPos.lerp(_desPos, posK); camLook.lerp(_desLook, lookK);
  const shake = ac.shake * 0.72 + ac.buffet * 0.018;
  if (shake > 0.002) {
    // Deterministic micro-vibration avoids random frame-to-frame camera jitter.
    camera.position.set(
      camPos.x + Math.sin(simTime * 43.0) * shake,
      camPos.y + Math.sin(simTime * 57.0 + 1.7) * shake * 0.62,
      camPos.z + Math.cos(simTime * 39.0 + 0.8) * shake * 0.72
    );
  } else camera.position.copy(camPos);
  camera.lookAt(camLook);
  const targetFov = (portrait ? 72 : 66) + Math.min(16, ac.mach * 9.5);
  if (Math.abs(camera.fov - targetFov) > 0.1) { camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-3.2 * dt)); camera.updateProjectionMatrix(); }
  skyDome.position.copy(camera.position);
}

// ============================================================
//  HUD
// ============================================================
let HUD_W = 0, HUD_H = 0, HUD_DPR = 1, hudDirty = true, lastHudKey = '', panelW = 136, panelH = 178;
function markHudDirty() { hudDirty = true; }
function resizeHUD() {
  HUD_DPR = Math.min(window.devicePixelRatio || 1, 2);
  HUD_W = window.innerWidth; HUD_H = window.innerHeight;
  hudCanvas.width = Math.round(HUD_W * HUD_DPR); hudCanvas.height = Math.round(HUD_H * HUD_DPR);
  hudCtx.setTransform(HUD_DPR, 0, 0, HUD_DPR, 0, 0);
  const narrow = HUD_W < 500; panelW = narrow ? 104 : 150; panelH = narrow ? 148 : 178;
  panelCanvas.width = Math.round(panelW * HUD_DPR); panelCanvas.height = Math.round(panelH * HUD_DPR);
  panelCtx.setTransform(HUD_DPR, 0, 0, HUD_DPR, 0, 0); hudDirty = true;
}
addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(currentDpr); renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix(); resizeHUD();
});
resizeHUD();

function nearestAirport() {
  let best = airports[0], bestD = Infinity;
  for (const a of airports) { const d = Math.hypot(a.x - ac.pos.x, a.z - ac.pos.z); if (d < bestD) { bestD = d; best = a; } }
  return { apt: best, dist: bestD };
}
function rebuildPanelCache(spd, machTxt, alt, vsi, hdg, gTxt, rwyTxt, thr, fpsVal, avgMs, dprTxt, wrkState) {
  const ctx = panelCtx, narrow = HUD_W < 500, iw = panelW, ih = narrow ? 108 : 132, lh = narrow ? 13 : 15.5, tx = 7; let ty = 5;
  ctx.clearRect(0, 0, panelW, panelH);
  ctx.fillStyle = 'rgba(0,20,10,0.58)'; ctx.fillRect(0, 0, iw, ih);
  ctx.strokeStyle = 'rgba(0,255,100,0.75)'; ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, iw - 1, ih - 1);
  ctx.font = `bold ${narrow ? 10 : 11.5}px monospace`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillStyle = '#6dff92'; ctx.fillText(`SPD ${String(spd).padStart(4)}kt`, tx, ty); ty += lh;
  ctx.fillStyle = Number(machTxt) >= 1 ? '#5eeeff' : '#6dff92'; ctx.fillText(`M   ${machTxt}`, tx, ty); ty += lh;
  ctx.fillStyle = '#6dff92';
  ctx.fillText(`ALT ${String(alt).padStart(5)}`, tx, ty); ty += lh;
  ctx.fillText(`VSI ${vsi >= 0 ? '+' : ''}${vsi}`, tx, ty); ty += lh;
  ctx.fillText(`HDG ${String(hdg).padStart(3)}°`, tx, ty); ty += lh;
  ctx.fillStyle = Number(gTxt) > 6 ? '#ff9944' : '#6dff92'; ctx.fillText(`G   ${gTxt}`, tx, ty); ty += lh;
  ctx.fillStyle = '#ffe08a'; ctx.fillText(rwyTxt, tx, ty); ty += lh;
  const barW = iw - 14, barH = narrow ? 5 : 6;
  ctx.fillStyle = 'rgba(0,35,15,0.85)'; ctx.fillRect(tx, ty + 1, barW, barH);
  ctx.fillStyle = thr > 80 ? '#ff8a24' : '#0f0'; ctx.fillRect(tx, ty + 1, barW * (thr / 100), barH);
  ctx.strokeStyle = 'rgba(0,255,100,0.7)'; ctx.strokeRect(tx + 0.5, ty + 1.5, barW - 1, barH - 1);
  const sy = ih + 4, sh = panelH - sy;
  ctx.fillStyle = 'rgba(0,18,10,0.48)'; ctx.fillRect(0, sy, iw, sh);
  ctx.strokeStyle = 'rgba(0,255,100,0.35)'; ctx.strokeRect(0.5, sy + 0.5, iw - 1, sh - 1);
  ctx.fillStyle = '#9fd8ad'; ctx.font = `${narrow ? 8.5 : 9.5}px monospace`; const slh = narrow ? 11.5 : 13;
  ctx.fillText(`${fpsVal}fps ${avgMs}ms ${dprTxt}x`, tx, sy + 3);
  ctx.fillText(`C ${visibleChunks}/${totalLoadedChunks} ${wrkState}`, tx, sy + 3 + slh);
  ctx.fillText(`SU-33 #${worldSeed}`, tx, sy + 3 + slh * 2);
}

const _hfwd = new THREE.Vector3(), _hleft = new THREE.Vector3(), _hup = new THREE.Vector3(), _projV = new THREE.Vector3(), _retWorld = new THREE.Vector3();
function projectToHud(worldPos) {
  _projV.copy(worldPos).project(camera);
  if (_projV.z > 1 || _projV.z < -1) return null;
  return { x: (_projV.x * 0.5 + 0.5) * HUD_W, y: (-_projV.y * 0.5 + 0.5) * HUD_H };
}

function drawHUD(fpsVal, avgMsVal) {
  const ctx = hudCtx; ctx.clearRect(0, 0, HUD_W, HUD_H);
  _hfwd.set(0, 0, 1).applyQuaternion(ac.renderQuat);
  _hleft.set(1, 0, 0).applyQuaternion(ac.renderQuat);
  _hup.set(0, 1, 0).applyQuaternion(ac.renderQuat);

  const densityRatio = atmosphere(ac.pos.y).rho / RHO0;
  const spd = Math.round(ac.airspeed * Math.sqrt(Math.max(0, densityRatio)) * 1.94384);
  const machTxt = ac.mach.toFixed(2);
  const alt = Math.round(ac.pos.y * 3.28084), vsi = Math.round(ac.vsiFpm / 10) * 10;
  const hdg = Math.round((Math.atan2(-_hfwd.x, _hfwd.z) * 57.2957795 + 360) % 360) % 360;
  const gTxt = ac.gForce.toFixed(1), thr = Math.round(ac.throttle * 100);
  const nr = nearestAirport(), rwyTxt = `RWY ${(nr.dist / 1000).toFixed(1)}k`;
  const dprTxt = currentDpr.toFixed(1), wrkState = workerEnabled ? (inFlightKeys.size > 0 ? `Q${inFlightKeys.size}` : 'WK') : 'MT';

  const key = `${spd}|${machTxt}|${alt}|${vsi}|${hdg}|${gTxt}|${rwyTxt}|${thr}|${fpsVal}|${avgMsVal}|${visibleChunks}|${totalLoadedChunks}|${dprTxt}|${wrkState}|${worldSeed}`;
  if (hudDirty || key !== lastHudKey) {
    lastHudKey = key; hudDirty = false;
    rebuildPanelCache(spd, machTxt, alt, vsi, hdg, gTxt, rwyTxt, thr, fpsVal, avgMsVal, dprTxt, wrkState);
  }
  const narrow = HUD_W < 500;
  ctx.drawImage(panelCanvas, 10, 10, panelW, panelH);

  const pitch = Math.asin(clamp(_hfwd.y, -1, 1)), roll = Math.atan2(_hleft.y, _hup.y);
  const cx = HUD_W * 0.5, attR = narrow ? 28 : 40, cy = 12 + attR;
  ctx.strokeStyle = '#0f0'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(cx, cy, attR, 0, Math.PI * 2); ctx.stroke();
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, attR - 2, 0, Math.PI * 2); ctx.clip();
  ctx.translate(cx, cy); ctx.rotate(-roll);
  const pitchScale = attR * 2.8, degPx = pitchScale * 0.01745329, hy = pitch * pitchScale;
  ctx.fillStyle = '#185490'; ctx.fillRect(-attR*2, -attR*2+hy, attR*4, attR*2);
  ctx.fillStyle = '#5a3a1a'; ctx.fillRect(-attR*2, hy, attR*4, attR*2);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(-attR*2, hy); ctx.lineTo(attR*2, hy); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1;
  for (const p of [-30,-20,-10,10,20,30]) {
    const y = hy - p * degPx; if (Math.abs(y) > attR) continue;
    const w = Math.abs(p) % 20 === 0 ? attR * 0.42 : attR * 0.24;
    ctx.beginPath(); ctx.moveTo(-w, y); ctx.lineTo(w, y); ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = '#0f0'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(cx - attR*0.55, cy); ctx.lineTo(cx - attR*0.16, cy);
  ctx.moveTo(cx + attR*0.16, cy); ctx.lineTo(cx + attR*0.55, cy);
  ctx.moveTo(cx, cy - attR*0.12); ctx.lineTo(cx, cy - attR*0.26); ctx.stroke();

  const tags = [ac.easyMode ? 'EASY' : 'SIM', ac.gear ? 'GEAR' : '', ac.flapsIdx > 0 ? `F${ac.flapsIdx}` : '', ac.airbrake || ac.brakeHold ? 'BRK' : '', ac.throttle > 0.805 ? 'AB' : '', ac.buffet > 0.42 ? 'BUFFET' : ''].filter(Boolean).join('·');
  ctx.fillStyle = 'rgba(0,20,10,0.58)'; ctx.fillRect(cx - 52, cy + attR + 3, 104, 13);
  ctx.font = `bold ${narrow ? 8.5 : 10}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillStyle = ac.throttle > 0.805 ? '#ffaa55' : (ac.easyMode ? '#7dff9c' : '#ffcf70');
  ctx.fillText(tags, cx, cy + attR + 5);

  let fpmPt = null;
  if (ac.airspeed > 15 && !ac.crashed) {
    _retWorld.copy(ac.renderPos).addScaledVector(ac.vel, 10);
    fpmPt = projectToHud(_retWorld);
    if (fpmPt && fpmPt.x > 16 && fpmPt.x < HUD_W - 16 && fpmPt.y > 16 && fpmPt.y < HUD_H - 16) {
      ctx.strokeStyle = ac.stall ? '#ff5544' : 'rgba(90,255,140,0.88)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(fpmPt.x, fpmPt.y, 7, 0, Math.PI * 2);
      ctx.moveTo(fpmPt.x - 14, fpmPt.y); ctx.lineTo(fpmPt.x - 7, fpmPt.y);
      ctx.moveTo(fpmPt.x + 7, fpmPt.y); ctx.lineTo(fpmPt.x + 14, fpmPt.y);
      ctx.moveTo(fpmPt.x, fpmPt.y - 7); ctx.lineTo(fpmPt.x, fpmPt.y - 12); ctx.stroke();
    }
  }

  if (ac.easyMode && !ac.crashed && !ac.onGround) {
    const cp = Math.cos(director.pitch);
    _retWorld.set(
      ac.renderPos.x - Math.sin(director.heading) * cp * 600,
      ac.renderPos.y + Math.sin(director.pitch) * 600,
      ac.renderPos.z + Math.cos(director.heading) * cp * 600
    );
    const tgt = projectToHud(_retWorld);
    if (tgt) {
      const tx = clamp(tgt.x, 38, HUD_W - 38), ty = clamp(tgt.y, 92, HUD_H - 145);
      if (fpmPt && Math.hypot(tx - fpmPt.x, ty - fpmPt.y) > 22) {
        ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(0,255,120,0.45)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(fpmPt.x, fpmPt.y); ctx.lineTo(tx, ty); ctx.stroke(); ctx.restore();
      }
      const steering = Math.abs(input.roll) > 0.05 || Math.abs(input.pitch) > 0.05;
      const r = steering ? 17 : 14;
      ctx.strokeStyle = steering ? '#9cffb4' : '#00ff66'; ctx.lineWidth = steering ? 2.4 : 1.9;
      ctx.beginPath(); ctx.arc(tx, ty, r, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(tx - r - 7, ty); ctx.lineTo(tx - r + 3, ty); ctx.moveTo(tx + r - 3, ty); ctx.lineTo(tx + r + 7, ty);
      ctx.moveTo(tx, ty - r - 7); ctx.lineTo(tx, ty - r + 3); ctx.moveTo(tx, ty + r - 3); ctx.lineTo(tx, ty + r + 7); ctx.stroke();
      ctx.fillStyle = '#00ff66'; ctx.beginPath(); ctx.arc(tx, ty, 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  if (nr.dist > 350) {
    _retWorld.set(nr.apt.x, nr.apt.elev + 8, nr.apt.z);
    const rp = projectToHud(_retWorld);
    if (rp) {
      const rx = clamp(rp.x, 30, HUD_W - 30), ry = clamp(rp.y, 92, HUD_H - 135);
      ctx.strokeStyle = '#ffe066'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(rx, ry-7); ctx.lineTo(rx+7, ry); ctx.lineTo(rx, ry+7); ctx.lineTo(rx-7, ry); ctx.closePath(); ctx.stroke();
      ctx.fillStyle = '#ffe066'; ctx.font = 'bold 9px monospace'; ctx.textAlign = 'center';
      ctx.fillText(`${nr.apt.name} ${(nr.dist / 1000).toFixed(1)}k`, rx, ry + 9);
    }
  }

  // Persistent AoA and G-load instruments: useful in every phase of flight,
  // not only during approach with the landing gear extended.
  if (!ac.onGround && ac.airspeed > 25) {
    const aoaDeg = ac.alpha * 57.2957795;
    const ix = HUD_W - (narrow ? 26 : 42), iy = HUD_H * 0.47;
    const scaleH = narrow ? 66 : 82, half = scaleH * 0.5;
    const aoaColor = Math.abs(aoaDeg) >= 18 ? '#ff5148'
      : Math.abs(aoaDeg) >= 13 ? '#ffb347' : '#78ff9d';
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `bold ${narrow ? 8 : 9}px monospace`;
    ctx.fillStyle = 'rgba(0,16,10,0.68)';
    ctx.fillRect(ix - (narrow ? 20 : 25), iy - half - 17, narrow ? 40 : 50, scaleH + 42);
    ctx.strokeStyle = 'rgba(120,255,160,0.48)'; ctx.lineWidth = 1;
    ctx.strokeRect(ix - (narrow ? 20 : 25) + 0.5, iy - half - 16.5, narrow ? 39 : 49, scaleH + 41);
    ctx.fillStyle = '#baffc8'; ctx.fillText('AoA', ix, iy - half - 9);
    ctx.strokeStyle = 'rgba(190,230,210,0.55)';
    ctx.beginPath(); ctx.moveTo(ix, iy - half); ctx.lineTo(ix, iy + half); ctx.stroke();
    for (const mark of [-20, -10, 0, 10, 20]) {
      const my = iy - (mark / 24) * half;
      ctx.beginPath(); ctx.moveTo(ix - 4, my); ctx.lineTo(ix + 4, my); ctx.stroke();
    }
    const markerY = iy - clamp(aoaDeg, -24, 24) / 24 * half;
    ctx.fillStyle = aoaColor;
    ctx.beginPath(); ctx.moveTo(ix - 8, markerY); ctx.lineTo(ix - 2, markerY - 4); ctx.lineTo(ix - 2, markerY + 4); ctx.closePath(); ctx.fill();
    ctx.textAlign = 'center'; ctx.fillStyle = aoaColor;
    ctx.fillText(`${aoaDeg.toFixed(0)}°`, ix, iy + half + 10);

    const gTop = iy + half + 22, gHeight = narrow ? 5 : 6, gWidth = narrow ? 34 : 42;
    const gX = ix - gWidth * 0.5, gY = gTop + 5;
    const gNorm = clamp((ac.gForce + 2) / 11, 0, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fillRect(gX, gY, gWidth, gHeight);
    ctx.fillStyle = ac.gForce >= 7.2 ? '#ff5148' : ac.gForce >= 5.5 ? '#ffb347' : '#78ff9d';
    ctx.fillRect(gX, gY, gWidth * gNorm, gHeight);
    ctx.strokeStyle = 'rgba(120,255,160,0.55)'; ctx.strokeRect(gX + 0.5, gY + 0.5, gWidth - 1, gHeight - 1);
    ctx.fillStyle = ac.gForce >= 7.2 ? '#ff7168' : '#baffc8';
    ctx.fillText(`G ${ac.gForce.toFixed(1)}`, ix, gY + 15);
    ctx.restore();
  }

  if (!ac.crashed && (ac.stall || (ac.lowAlt && !ac.onGround && ac.vsiFpm < -650))) {
    if ((performance.now() & 256) === 0) {
      let wy = cy + attR + 22; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = `bold ${narrow ? 12 : 15}px monospace`;
      if (ac.stall) { ctx.fillStyle = '#ff4444'; ctx.fillText('STALL', cx, wy); wy += 16; }
      if (ac.lowAlt && !ac.onGround && ac.vsiFpm < -650) { ctx.fillStyle = ac.overWater ? '#44ddff' : '#ffaa00'; ctx.fillText(ac.overWater ? 'LOW WATER' : 'PULL UP', cx, wy); }
    }
  }

  if (ac.gForce > 5.8) {
    gOverlayEl.style.background = `radial-gradient(circle, rgba(0,0,0,0.05) 32%, rgba(0,0,0,${clamp((ac.gForce - 5.8) / 4.2, 0, 0.72)}) 100%)`;
    gOverlayEl.style.opacity = '1';
  } else if (ac.gForce < -1.8) {
    gOverlayEl.style.background = `radial-gradient(circle, rgba(180,0,0,0.04) 30%, rgba(160,0,0,${clamp((-1.8 - ac.gForce) / 2.6, 0, 0.55)}) 100%)`;
    gOverlayEl.style.opacity = '1';
  } else gOverlayEl.style.opacity = '0';
}

function updatePapiLights() {
  for (const ps of papiSets) {
    const a = ps.apt, distZ = (a.z - a.halfL + 210) - ac.pos.z;
    if (distZ < 10 || distZ > 3800 || Math.abs(ac.pos.x - a.x) > 1600) continue;
    const ang = Math.atan2(ac.pos.y - a.elev, distZ) * 57.2957795, th = [3.5, 3.17, 2.83, 2.5];
    for (let i = 0; i < 4; i++) ps.mats[i].color.setHex(ang > th[i] ? 0xffffff : 0xff2222);
  }
}

// ============================================================
//  MAIN LOOP
// ============================================================
let lastFrameTime = performance.now(), lastRenderTime = lastFrameTime;
let accumulator = 0, fps = 60, avgFrameMs = 16, statAcc = 0, statCount = 0, drsCooldown = 0, paused = false;
document.addEventListener('visibilitychange', () => {
  paused = document.hidden;
  if (!paused) { lastFrameTime = performance.now(); lastRenderTime = lastFrameTime; accumulator = 0; }
});

function loop(now) {
  requestAnimationFrame(loop); if (paused) return;
  if (fpsCap > 0 && now - lastRenderTime < 1000 / fpsCap - 1.5) return;
  const rawMs = now - lastRenderTime; lastRenderTime = now;
  let dt = (now - lastFrameTime) / 1000; lastFrameTime = now;
  if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT; if (dt <= 0) return;

  const tNow = now * 0.001;

  if (gameState === 'menu') {
    // Live 3D Showcase on runway while world streams seamlessly behind!
    aircraftGroup.position.copy(ac.renderPos); aircraftGroup.quaternion.copy(ac.renderQuat);
    gearGroup.visible = true; gearGroup.scale.y = 1; airbrakePivot.rotation.x = 0;
    abUniforms.uTime.value = tNow; abUniforms.uPower.value = 0.25; abUniforms.uAB.value = 0;
    abPlumeL.scale.set(0.75, 0.75, 0.35); abPlumeR.scale.set(0.75, 0.75, 0.35);
    abPlumeL.visible = abPlumeR.visible = true; vaporCone.visible = false;

    rebuildChunkQueue(ac.renderPos.x, ac.renderPos.z); processChunkQueue(0);
    const pcx = Math.round(ac.renderPos.x / CHUNK_SIZE), pcz = Math.round(ac.renderPos.z / CHUNK_SIZE);
    let coreReady = 0;
    // Core radius of 1 is enough for runway + immediate surroundings
    for (const ch of activeChunks.values()) if ((ch.cx - pcx) ** 2 + (ch.cz - pcz) ** 2 <= 1) coreReady++;
    if (!startupComplete) {
      const elapsed = performance.now() - startupStartedAt;
      // On low-end only require 1-2 core chunks so loader never stalls
      const needCore = IS_LOW_END ? 1 : 2;
      const pct = 62 + Math.min(35, (coreReady / Math.max(1, needCore)) * 35);
      setStartupProgress(pct,
        coreReady >= needCore ? 'Finalizing flight scene...' : 'Generating nearby terrain...',
        `TERRAIN ${Math.min(coreReady, needCore)}/${needCore} · ${inFlightKeys.size}Q`);
      if (coreReady >= needCore) finishStartup(false);
      else if (elapsed > (IS_LOW_END ? 5500 : 8500)) finishStartup(true);
    } else {
      menuLoadEl.textContent = pendingQueue.length || inFlightKeys.size
        ? `STREAMING · ${totalLoadedChunks} CHUNKS`
        : `READY · #${worldSeed}`;
    }

    if (oceanMesh) {
      oceanMesh.position.x = Math.floor(ac.renderPos.x / OCEAN_TILE_SNAP) * OCEAN_TILE_SNAP;
      oceanMesh.position.z = Math.floor(ac.renderPos.z / OCEAN_TILE_SNAP) * OCEAN_TILE_SNAP;
      oceanUniforms.uTime.value = tNow;
    }
    updateClouds(ac.renderPos.x, ac.renderPos.z, dt, 4.0, 1.8);
    updateMenuCamera(dt);
    cullChunksToFrustum();
    try { renderer.render(scene, camera); } catch (error) { reportRenderFailure(error); }
    return;
  }

  readInput(dt);
  accumulator += dt;
  while (accumulator >= FIXED_DT) { stepPhysics(FIXED_DT); accumulator -= FIXED_DT; }

  const alpha = accumulator / FIXED_DT;
  ac.renderPos.lerpVectors(ac.prevPos, ac.pos, alpha);
  ac.renderQuat.slerpQuaternions(ac.prevQuat, ac.quat, alpha);

  aircraftGroup.position.copy(ac.renderPos); aircraftGroup.quaternion.copy(ac.renderQuat);
  gearGroup.visible = ac.gearDeploy > 0.02; gearGroup.scale.y = Math.max(0.01, ac.gearDeploy);
  airbrakePivot.rotation.x = ac.airbrakeDeploy * 0.92;

  abUniforms.uTime.value = tNow;
  abUniforms.uPower.value = ac.crashed ? 0 : clamp(ac.engineSpool * 1.15, 0, 1);
  abUniforms.uAB.value = ac.engineSpool > 0.80 ? (ac.engineSpool - 0.80) / 0.20 : 0;
  const abZ = 0.55 + ac.throttle * 0.72 + abUniforms.uAB.value * 1.45, abXY = 0.88 + abUniforms.uAB.value * 0.34;
  abPlumeL.scale.set(abXY, abXY, abZ); abPlumeR.scale.set(abXY, abXY, abZ);
  abPlumeL.visible = abPlumeR.visible = !ac.crashed && ac.throttle > 0.06;

  const vBand = Math.exp(-Math.pow((ac.mach - 0.995) / 0.05, 2));
  const vVis = vBand > 0.08 && !ac.crashed && ac.pos.y < 11500;
  vaporCone.visible = vVis;
  if (vVis) { vaporUniforms.uTime.value = tNow; vaporUniforms.uAlpha.value = vBand * (1 - ac.pos.y / 14000); vaporCone.scale.setScalar(0.95 + 0.12 * Math.sin(tNow * 24)); }

  for (const sr of shockRings) {
    if (!sr.active) continue; sr.age += dt;
    if (sr.age > 0.9) { sr.active = false; sr.mesh.visible = false; }
    else { const p = sr.age / 0.9; sr.mesh.scale.setScalar(1 + p * 34); sr.mat.opacity = (1 - p) * (1 - p) * 0.65; }
  }

  // Condensation is driven by manoeuvre pressure/AoA plus a cold, high-altitude
  // contrail envelope. ISA temperature is used as a conservative humidity proxy.
  const trailAtm = atmosphere(ac.pos.y);
  const gCondensation = smoothstep(2.6, 5.8, ac.gForce) * smoothstep(65, 125, ac.airspeed);
  const aoaCondensation = smoothstep(10, 19, Math.abs(ac.alpha * 57.2958)) * smoothstep(55, 105, ac.airspeed);
  const coldAir = clamp((263 - trailAtm.T) / 24, 0, 1);
  const contrail = smoothstep(7200, 10500, ac.pos.y) * coldAir * smoothstep(115, 190, ac.airspeed);
  const trailStrength = Math.max(gCondensation * 0.68, aoaCondensation * 0.52, contrail * 0.58);
  const emitVapor = !ac.crashed && !ac.onGround && trailStrength > 0.055;
  updateTrails(dt, emitVapor, clamp(trailStrength, 0.08, 0.72));
  updateSmoke(dt);

  const hiAlt = smoothstep(3500, 12500, ac.pos.y);
  skyUniforms.uHighAlt.value = hiAlt; fogColor.lerpColors(SKY_LOW, SKY_HIGH, hiAlt);
  scene.fog.color.copy(fogColor);
  if (oceanUniforms) oceanUniforms.uFogColor.value.copy(fogColor);

  rebuildChunkQueue(ac.renderPos.x, ac.renderPos.z); processChunkQueue(0);
  if (oceanMesh) {
    oceanMesh.position.x = Math.floor(ac.renderPos.x / OCEAN_TILE_SNAP) * OCEAN_TILE_SNAP;
    oceanMesh.position.z = Math.floor(ac.renderPos.z / OCEAN_TILE_SNAP) * OCEAN_TILE_SNAP;
    oceanUniforms.uTime.value = tNow;
  }
  updateClouds(ac.renderPos.x, ac.renderPos.z, dt, 4.0, 1.8);
  updatePapiLights();

  if (bannerTimer > 0 && !ac.crashed) { bannerTimer -= dt; if (bannerTimer <= 0) bannerEl.className = ''; }
  updateAudio(dt); updateCamera(dt); cullChunksToFrustum();
  try { renderer.render(scene, camera); } catch (error) { reportRenderFailure(error); }
  drawHUD(fps, avgFrameMs);

  statAcc += rawMs; statCount++;
  if (statAcc >= 500) {
    avgFrameMs = Math.round(statAcc / statCount); fps = Math.round((statCount * 1000) / statAcc);
    statAcc = 0; statCount = 0;
    if (drsCooldown > 0) drsCooldown--;
    else if (fpsCap === 0 || fps < fpsCap - 5) {
      // Aggressive downscale on phones when frames are slow
      const dropThreshold = IS_LOW_END ? 22 : 28;
      const raiseThreshold = IS_LOW_END ? 12 : 15;
      if (avgFrameMs > dropThreshold && currentDpr > MIN_DPR) {
        currentDpr = Math.max(MIN_DPR, Math.round((currentDpr - 0.15) * 20) / 20);
        renderer.setPixelRatio(currentDpr); drsCooldown = IS_LOW_END ? 2 : 3;
      } else if (avgFrameMs < raiseThreshold && currentDpr < MAX_DPR) {
        currentDpr = Math.min(MAX_DPR, Math.round((currentDpr + 0.1) * 20) / 20);
        renderer.setPixelRatio(currentDpr); drsCooldown = 4;
      }
    }
  }
}

// ============================================================
//  INSTANT START INTO LIVE 3D MAIN MENU!
// ============================================================
async function startSimulation() {
  try {
    // Goal: get the first interactive 3D frame on screen as fast as possible.
    // Heavy scenery (ocean, clouds, worker, full airport lights) is deferred.
    setStartupProgress(10, 'Initializing flight systems...', 'ENGINE');
    await new Promise(requestAnimationFrame);

    setStartupProgress(25, 'Preparing aircraft...', 'SU-33');
    // Place aircraft on runway without waiting for terrain chunks
    resetAircraft(true);
    openMenu();
    await new Promise(requestAnimationFrame);

    // Show the live menu immediately, but keep the loader visible while nearby
    // terrain is generated. The main loop completes the loader at 100% only
    // when the required core chunks are ready (or at 90% on the safety timeout).
    setStartupProgress(55, 'Runway ready — preparing world...', 'INTERACTIVE');

    lastFrameTime = performance.now(); lastRenderTime = lastFrameTime;
    requestAnimationFrame(loop);

    // Defer heavy scenery to next idle / next frames so first paint is not blocked
    const defer = (fn) => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 400 });
      else setTimeout(fn, 0);
    };

    defer(() => {
      try {
        rebuildAirportVisuals();
        menuLoadEl.textContent = 'AIRFIELD READY';
      } catch (error) {
        console.error('[Sky Hawk airport scene]', error);
        menuLoadEl.textContent = 'AIRFIELD ERROR · SEE CONSOLE';
      }
    });

    defer(() => {
      try {
        buildOceanAndClouds();
        if (!sceneryReady) throw new Error('Ocean/cloud scene did not finish building.');
        menuLoadEl.textContent = 'SCENERY READY';
      } catch (error) {
        console.error('[Sky Hawk scenery]', error);
        menuLoadEl.textContent = 'SCENERY ERROR · SEE CONSOLE';
      }
    });

    // Kick terrain after a couple frames so UI stays responsive
    setTimeout(() => {
      try {
        ensureTerrainWorker();
        rebuildChunkQueue(ac.pos.x, ac.pos.z);
        // One coarse-ish chunk only on the main thread if worker not ready yet
        processChunkQueue(IS_LOW_END ? 1 : 3);
        processChunkQueue(0);
        menuLoadEl.textContent = pendingQueue.length || inFlightKeys.size
          ? `STREAMING · ${totalLoadedChunks} CHUNKS`
          : `READY · #${worldSeed}`;

        // A worker can fail without delivering a usable chunk on some mobile
        // browsers. Do not leave the world empty indefinitely: fall back to
        // the bounded main-thread generator and let the render loop stream it.
        const bootWorker = terrainWorker;
        if (bootWorker) window.setTimeout(() => {
          if (terrainWorker !== bootWorker || !workerEnabled) return;
          if (inFlightKeys.size > 0 && totalLoadedChunks < (IS_LOW_END ? 1 : 2)) {
            console.warn('[Sky Hawk terrain] Worker stalled during startup; using main-thread generation.');
            try { bootWorker.terminate(); } catch (_) {}
            terrainWorker = null;
            workerEnabled = false;
            inFlightKeys.clear();
            lastCenterCX = 999999;
            lastCenterCZ = 999999;
            rebuildChunkQueue(ac.pos.x, ac.pos.z);
          }
        }, 2200);
      } catch (error) {
        console.error('[Sky Hawk terrain startup]', error);
        menuLoadEl.textContent = 'TERRAIN ERROR · SEE CONSOLE';
      }
    }, IS_LOW_END ? 120 : 40);

  } catch (err) {
    loaderEl.innerHTML = 'INIT ERROR<small>' + String(err && err.message || err) + '</small>';
    console.error(err);
  }
}
startSimulation();
