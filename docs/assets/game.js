import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import {
  CHUNK_SIZE, VIEW_RADIUS, FIXED_DT, MAX_FRAME_DT, WHEEL_DROP,
  IS_TOUCH, IS_LOW_END, smoothstep,
  createAircraftState, createDirectorState, syncDirectorToAircraft
} from './config.js';
import { createWorld } from './world.js';
import { createScenery } from './scenery.js';
import { createAircraftVisuals } from './aircraft-model.js';
import { createAudioEngine } from './audio.js';
import { createInputController } from './input.js';
import { createPhysicsEngine } from './physics.js';
import { createCameraController } from './camera.js';
import { createHud } from './hud.js';

const loaderEl = document.getElementById('loader');
const loadStageEl = document.getElementById('loadStage');
const loadFillEl = document.getElementById('loadFill');
const loadPercentEl = document.getElementById('loadPercent');
const loadDetailEl = document.getElementById('loadDetail');
const menuEl = document.getElementById('mainMenu');
const menuLoadEl = document.getElementById('menuLoadStatus');
const bannerEl = document.getElementById('banner');
const btnFpsEl = document.getElementById('btnFps');
const gOverlayEl = document.getElementById('gOverlay');
const hudCanvas = document.getElementById('hud');
const topActionsEl = document.getElementById('topActions');
const desktopCtrlEl = document.getElementById('desktopControls');
const hintEl = document.getElementById('controls-hint');
const touchEl = document.getElementById('touch');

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
  setStartupProgress(
    streaming ? 90 : 100,
    streaming ? 'Playable — world still streaming' : 'World ready',
    streaming ? 'BACKGROUND STREAMING' : 'READY'
  );
  menuLoadEl.textContent = streaming ? 'WORLD STREAMING…' : `READY · #${world.getSeed()}`;
  window.setTimeout(() => loaderEl.classList.add('done'), 180);
}
window.addEventListener('error', ev => {
  if (loaderEl && !startupComplete) {
    if (loadStageEl) loadStageEl.textContent = 'Initialization error';
    if (loadDetailEl) loadDetailEl.textContent = 'ERROR';
    const hint = loaderEl.querySelector('.loadHint');
    if (hint) hint.textContent = String(ev.message || 'A startup resource failed to load.');
  }
});
setStartupProgress(5, 'Three.js ready — building scene...', 'ENGINE');

// Renderer & scene
const renderer = new THREE.WebGLRenderer({
  antialias: !IS_TOUCH && !IS_LOW_END, alpha: false, depth: true, stencil: false,
  powerPreference: 'default', failIfMajorPerformanceCaveat: false, precision: 'mediump'
});
renderer.setClearColor(0x0a1c2e, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.autoClear = true;
renderer.shadowMap.enabled = !IS_TOUCH;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const MAX_DPR = Math.min(window.devicePixelRatio || 1, IS_LOW_END ? 1.1 : (IS_TOUCH ? 1.25 : 2));
const MIN_DPR = IS_LOW_END ? 0.55 : 0.65;
let currentDpr = MAX_DPR;
renderer.setPixelRatio(currentDpr);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.sortObjects = true;
Object.assign(renderer.domElement.style, {
  position: 'fixed', inset: '0', display: 'block',
  width: '100vw', height: '100vh', zIndex: '1', pointerEvents: 'none', outline: 'none'
});
renderer.domElement.setAttribute('aria-label', 'Sky Hawk 2000 3D flight scene');
document.body.insertBefore(renderer.domElement, document.body.firstChild);

let renderFailure = null, renderStatusEl = null;
function reportRenderFailure(error, source = 'RENDERER') {
  if (renderFailure) return;
  renderFailure = error instanceof Error ? error : new Error(String(error));
  console.error('[Sky Hawk renderer]', source, renderFailure);
  if (!renderStatusEl) {
    renderStatusEl = document.createElement('div');
    renderStatusEl.id = 'renderStatus';
    Object.assign(renderStatusEl.style, {
      position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
      zIndex: '40', width: 'min(90vw, 440px)', padding: '16px',
      border: '1px solid rgba(255,120,100,.7)', borderRadius: '12px',
      background: 'rgba(8,15,24,.94)', color: '#ffe3dc',
      font: '12px/1.55 monospace', whiteSpace: 'pre-wrap', pointerEvents: 'none'
    });
    document.body.appendChild(renderStatusEl);
  }
  renderStatusEl.textContent = `3D RENDER ERROR\n${source}\n${renderFailure.message || renderFailure}`;
}
renderer.domElement.addEventListener('webglcontextlost', e => {
  e.preventDefault(); reportRenderFailure(new Error('WebGL context lost. Reload the page.'), 'WEBGL CONTEXT LOST');
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  renderFailure = null; renderStatusEl?.remove(); renderStatusEl = null;
});

const scene = new THREE.Scene();
const fogNear = CHUNK_SIZE * Math.max(1.1, VIEW_RADIUS - 2.0);
const fogFar = CHUNK_SIZE * (VIEW_RADIUS - 0.08);
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.4, fogFar + 3000);

// Modules
const ac = createAircraftState();
const director = createDirectorState();
const world = createWorld(scene);
const scenery = createScenery(scene, fogNear, fogFar);
const visuals = createAircraftVisuals(scene);
const audio = createAudioEngine();
const camCtrl = createCameraController(camera, scenery.skyDome);
const hud = createHud(world);

let gameState = 'menu', bannerTimer = 0;
const FPS_CAPS = [0, 60, 30];
let fpsCapIdx = 0, fpsCap = FPS_CAPS[0];

function showBanner(title, sub = '', cls = '', dur = 3.2) {
  if (gameState !== 'playing') return;
  bannerEl.className = 'show ' + cls;
  bannerEl.innerHTML = title + (sub ? `<small>${sub}</small>` : '');
  bannerTimer = dur;
}
function triggerCrash(title, sub) {
  if (ac.crashed) return;
  ac.crashed = true; ac.throttle = 0; inputCtrl.syncThrottleUI(); ac.shake = 1.0; audio.playTouchdown(true);
  for (let i = 0; i < 6; i++) visuals.spawnSmoke(ac.pos.x + (Math.random() - 0.5) * 4, ac.pos.y + 1, ac.pos.z + (Math.random() - 0.5) * 4, 2.5, true);
  showBanner(title, sub + ' — Tap here or press R to respawn', 'crash', 99);
}

const physics = createPhysicsEngine(world, {
  onSonicBoom: (pos, quat, mach) => {
    visuals.spawnShockRing(pos, quat); audio.playSonicBoom();
    showBanner(`SONIC BOOM — MACH ${mach.toFixed(2)}`, `${Math.round(ac.airspeed * 1.94384)} KT · ${Math.round(ac.pos.y * 3.28084)} FT`, 'sonic', 2.4);
  },
  onTouchdown: hard => audio.playTouchdown(hard),
  onCrash: triggerCrash,
  onSmoke: (x, y, z, s, dark) => visuals.spawnSmoke(x, y, z, s, dark),
  showBanner
});

function syncMenuButtons() {
  document.getElementById('menuRwy').classList.toggle('active', ac.spawnMode === 'rwy');
  document.getElementById('menuAir').classList.toggle('active', ac.spawnMode === 'air');
  document.getElementById('menuEasy').classList.toggle('active', ac.easyMode);
  const ms = document.getElementById('menuSim');
  ms.classList.toggle('active', !ac.easyMode);
  ms.classList.toggle('sim', !ac.easyMode);
}
function syncUIButtons() {
  const bOn = ac.airbrake || ac.brakeHold;
  document.getElementById('dGear').classList.toggle('active', ac.gear);
  document.getElementById('mGear').classList.toggle('active', ac.gear);
  document.getElementById('dFlap').textContent = ac.flapsIdx === 0 ? 'FLAP 0' : ac.flapsIdx === 1 ? 'FLAP 1' : 'FLAP F';
  document.getElementById('dFlap').classList.toggle('active', ac.flapsIdx > 0);
  document.getElementById('mFlap').textContent = ac.flapsIdx === 0 ? 'FLAP' : ac.flapsIdx === 1 ? 'FLP 1' : 'FLP F';
  document.getElementById('mFlap').classList.toggle('active', ac.flapsIdx > 0);
  document.getElementById('dBrake').classList.toggle('active', bOn);
  document.getElementById('mBrake').classList.toggle('active', bOn);
  const dMode = document.getElementById('dMode'), mMode = document.getElementById('mMode');
  dMode.textContent = mMode.textContent = ac.easyMode ? 'EASY' : 'SIM';
  dMode.classList.toggle('active', ac.easyMode); dMode.classList.toggle('sim', !ac.easyMode);
  mMode.classList.toggle('active', ac.easyMode); mMode.classList.toggle('sim', !ac.easyMode);
  document.getElementById('stickLabel').textContent = ac.easyMode ? 'BELOK / NAIK-TURUN' : 'PITCH / ROLL';
  document.getElementById('btnSpawn').textContent = ac.spawnMode === 'rwy' ? 'AIR' : 'RWY';
  document.getElementById('btnSound').classList.toggle('active', audio.isEnabled());
  inputCtrl.syncThrottleUI(); syncMenuButtons();
}
function setGameplayUI(show) {
  hudCanvas.style.display = show ? 'block' : 'none';
  topActionsEl.style.display = show ? 'grid' : 'none';
  touchEl.style.display = (IS_TOUCH && show) ? 'block' : 'none';
  hintEl.style.display = (!IS_TOUCH && show) ? 'block' : 'none';
  desktopCtrlEl.style.display = (!IS_TOUCH && show) ? 'flex' : 'none';
}

function resetAircraft(minimalInit = false) {
  const apt = world.getAirports()[0];
  ac.crashed = false; ac.stall = false; ac.lowAlt = false; ac.shake = 0; ac.buffet = 0; ac.soundBroken = false;
  physics.resetState();
  ac.angVel.set(0, 0, 0); ac.quat.identity(); ac.prevQuat.identity(); ac.renderQuat.identity();
  ac.elevator = ac.aileron = ac.rudder = 0;
  ac.engineSpool = gameState === 'menu' ? 0.15 : (ac.spawnMode === 'air' ? 0.68 : 0);
  ac.gForce = 1; ac.alpha = 0; ac.beta = 0; ac.airbrake = false; ac.airbrakeDeploy = 0; ac.brakeHold = false;
  ac.spawnGrace = 0.65;
  bannerEl.className = ''; bannerTimer = 0;

  if (ac.spawnMode === 'rwy') {
    ac.pos.set(apt.x, apt.elev + WHEEL_DROP - 0.16, apt.z - apt.halfL + 85);
    ac.vel.set(0, 0, 0); ac.throttle = gameState === 'menu' ? 0.15 : 0.0;
    ac.gear = true; ac.gearDeploy = 1; ac.flapsIdx = 1; ac.flapsDeploy = 0.5;
    ac.onGround = ac.prevOnGround = ac.onRunway = true;
    showBanner('SU-33 READY — RWY 36', 'Geser throttle ke atas (AB 80%+), tarik naik ~120 kt', 'good', 2.8);
  } else {
    ac.pos.set(apt.x, apt.elev + 520, apt.z - apt.halfL - 1350);
    ac.vel.set(0, 0, 155); ac.throttle = 0.68;
    ac.gear = false; ac.gearDeploy = 0; ac.flapsIdx = 0; ac.flapsDeploy = 0;
    ac.onGround = ac.prevOnGround = ac.onRunway = false;
    showBanner(
      ac.easyMode ? 'SU-33 AIRBORNE · TURN ASSIST' : 'SU-33 AIRBORNE · SIM MANUAL',
      ac.easyMode ? 'A/D / Stick: Belok · W/S: Naik/Turun · X: Mode SIM' : 'A/D: Roll · W/S: Pitch · Q/E: Yaw · X: Mode EASY',
      'sonic', 2.6
    );
  }
  syncDirectorToAircraft(director, ac);
  ac.prevPos.copy(ac.pos); ac.renderPos.copy(ac.pos);
  visuals.resetTrails(ac.pos); visuals.syncGearMesh(ac);
  camCtrl.snap(ac);
  world.rebuildChunkQueue(ac.pos.x, ac.pos.z);
  if (!minimalInit) { world.processChunkQueue(IS_LOW_END ? 1 : 2); world.processChunkQueue(0); }
  syncUIButtons(); hud.markDirty();
}

function enterPlay() {
  audio.init(); gameState = 'playing'; menuEl.classList.add('hidden');
  setGameplayUI(true); resetAircraft(false); audio.playBeep(660, 0.08, 0.1);
}
function openMenu() {
  gameState = 'menu'; bannerEl.className = ''; bannerTimer = 0; gOverlayEl.style.opacity = '0';
  setGameplayUI(false);
  const apt = world.getAirports()[0];
  ac.pos.set(apt.x, apt.elev + WHEEL_DROP - 0.16, apt.z - apt.halfL + 85);
  ac.prevPos.copy(ac.pos); ac.renderPos.copy(ac.pos);
  ac.quat.identity(); ac.prevQuat.identity(); ac.renderQuat.identity();
  ac.vel.set(0, 0, 0); ac.angVel.set(0, 0, 0);
  ac.gear = true; ac.gearDeploy = 1; ac.flapsIdx = 1; ac.flapsDeploy = 0.5;
  ac.throttle = 0.15; ac.crashed = false; ac.stall = false; ac.buffet = 0;
  physics.resetState();
  visuals.resetTrails(ac.pos); syncMenuButtons(); menuEl.classList.remove('hidden');
}
function generateNewWorld(stayInMenu = false) {
  world.clearAllChunks(); world.pickWorldSeed(); world.rebuildAirportVisuals(); world.notifyWorkerSeed();
  if (stayInMenu) {
    const apt = world.getAirports()[0];
    ac.pos.set(apt.x, apt.elev + WHEEL_DROP - 0.16, apt.z - apt.halfL + 85);
    ac.prevPos.copy(ac.pos); ac.renderPos.copy(ac.pos);
    world.rebuildChunkQueue(ac.pos.x, ac.pos.z);
    world.processChunkQueue(IS_LOW_END ? 1 : 2); world.processChunkQueue(0);
  } else resetAircraft(false);
}
function cycleFpsCap() {
  fpsCapIdx = (fpsCapIdx + 1) % FPS_CAPS.length;
  fpsCap = FPS_CAPS[fpsCapIdx];
  btnFpsEl.textContent = fpsCap === 0 ? 'FPS: AUTO' : `FPS: ${fpsCap}`;
  hud.markDirty();
}

const inputCtrl = createInputController(ac, {
  audio, getGameState: () => gameState, enterPlay, resetAircraft, generateNewWorld, cycleFpsCap,
  toggleGear: () => { ac.gear = !ac.gear; audio.playBeep(ac.gear ? 320 : 480, 0.08, 0.1); syncUIButtons(); hud.markDirty(); },
  cycleFlaps: () => { ac.flapsIdx = (ac.flapsIdx + 1) % 3; audio.playBeep(520 + ac.flapsIdx * 110, 0.06, 0.08); syncUIButtons(); hud.markDirty(); },
  toggleAirbrake: () => { ac.airbrake = !ac.airbrake; audio.playBeep(420, 0.06, 0.08); syncUIButtons(); hud.markDirty(); },
  toggleMode: () => {
    ac.easyMode = !ac.easyMode; if (ac.easyMode) syncDirectorToAircraft(director, ac);
    audio.playBeep(ac.easyMode ? 880 : 400, 0.08, 0.1);
    showBanner(ac.easyMode ? 'MODE: EASY · ASSIST' : 'MODE: SIM · MANUAL', ac.easyMode ? 'Stability assist & auto-trim aktif' : 'Kontrol pitch/roll manual penuh', ac.easyMode ? 'good' : '', 2.2);
    syncUIButtons(); hud.markDirty();
  },
  toggleSpawnMode: () => { ac.spawnMode = ac.spawnMode === 'rwy' ? 'air' : 'rwy'; resetAircraft(false); },
  toggleSound: () => { audio.toggle(); syncUIButtons(); }
});
inputCtrl.bindEvents();

btnFpsEl.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); cycleFpsCap(); });
bannerEl.addEventListener('pointerdown', e => { if (ac.crashed) { e.preventDefault(); e.stopPropagation(); resetAircraft(false); } });
document.getElementById('menuRwy').addEventListener('pointerdown', e => { e.preventDefault(); ac.spawnMode = 'rwy'; syncMenuButtons(); });
document.getElementById('menuAir').addEventListener('pointerdown', e => { e.preventDefault(); ac.spawnMode = 'air'; syncMenuButtons(); });
document.getElementById('menuEasy').addEventListener('pointerdown', e => { e.preventDefault(); ac.easyMode = true; syncMenuButtons(); });
document.getElementById('menuSim').addEventListener('pointerdown', e => { e.preventDefault(); ac.easyMode = false; syncMenuButtons(); });
document.getElementById('btnPlay').addEventListener('pointerdown', e => { e.preventDefault(); enterPlay(); });
document.getElementById('btnMenuMap').addEventListener('pointerdown', e => { e.preventDefault(); generateNewWorld(true); });
document.getElementById('btnMenu').addEventListener('pointerdown', e => { e.preventDefault(); openMenu(); });

addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(currentDpr); renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix(); hud.resize();
});
hud.resize();

// Main loop
let lastFrameTime = performance.now(), lastRenderTime = lastFrameTime;
let accumulator = 0, fps = 60, avgFrameMs = 16, statAcc = 0, statCount = 0, drsCooldown = 0, paused = false;
document.addEventListener('visibilitychange', () => {
  paused = document.hidden;
  if (!paused) { lastFrameTime = lastRenderTime = performance.now(); accumulator = 0; }
});

function loop(now) {
  requestAnimationFrame(loop); if (paused) return;
  if (fpsCap > 0 && now - lastRenderTime < 1000 / fpsCap - 1.5) return;
  const rawMs = now - lastRenderTime; lastRenderTime = now;
  let dt = (now - lastFrameTime) / 1000; lastFrameTime = now;
  if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT; if (dt <= 0) return;
  const tNow = now * 0.001;

  if (gameState === 'menu') {
    visuals.syncMenuPose(ac, tNow);
    world.rebuildChunkQueue(ac.renderPos.x, ac.renderPos.z); world.processChunkQueue(0);
    const cs = world.getChunkStats(), coreReady = world.countCoreChunks(ac.renderPos.x, ac.renderPos.z, 1);
    if (!startupComplete) {
      const needCore = IS_LOW_END ? 1 : 2;
      const pct = 62 + Math.min(35, (coreReady / Math.max(1, needCore)) * 35);
      setStartupProgress(pct, coreReady >= needCore ? 'Finalizing flight scene...' : 'Generating nearby terrain...', `TERRAIN ${Math.min(coreReady, needCore)}/${needCore} · ${cs.inFlight}Q`);
      if (coreReady >= needCore) finishStartup(false);
      else if (performance.now() - startupStartedAt > (IS_LOW_END ? 5500 : 8500)) finishStartup(true);
    } else {
      menuLoadEl.textContent = (cs.pending || cs.inFlight) ? `STREAMING · ${cs.loaded} CHUNKS` : `READY · #${world.getSeed()}`;
    }
    scenery.update(ac.renderPos.x, ac.renderPos.z, dt, tNow, null, 4.0, 1.8);
    camCtrl.updateMenu(ac, dt); world.cullChunksToFrustum(camera);
    try { renderer.render(scene, camera); } catch (err) { reportRenderFailure(err); }
    return;
  }

  inputCtrl.readInput(dt);
  accumulator += dt;
  while (accumulator >= FIXED_DT) { physics.stepPhysics(ac, inputCtrl.input, director, FIXED_DT); accumulator -= FIXED_DT; }

  const alpha = accumulator / FIXED_DT;
  ac.renderPos.lerpVectors(ac.prevPos, ac.pos, alpha);
  ac.renderQuat.slerpQuaternions(ac.prevQuat, ac.quat, alpha);
  visuals.updateVisuals(ac, dt, tNow);
  scenery.update(ac.renderPos.x, ac.renderPos.z, dt, tNow, smoothstep(3500, 12500, ac.pos.y), 4.0, 1.8);

  world.rebuildChunkQueue(ac.renderPos.x, ac.renderPos.z); world.processChunkQueue(0);
  hud.updatePapiLights(ac);
  if (bannerTimer > 0 && !ac.crashed) { bannerTimer -= dt; if (bannerTimer <= 0) bannerEl.className = ''; }
  audio.update(ac, dt, !paused && gameState === 'playing');
  camCtrl.updateFlight(ac, inputCtrl.cameraLook, physics.getSimTime(), dt);
  world.cullChunksToFrustum(camera);
  try { renderer.render(scene, camera); } catch (err) { reportRenderFailure(err); }
  hud.draw(ac, inputCtrl.input, director, camera, { fps, avgMs: avgFrameMs, dpr: currentDpr });

  statAcc += rawMs; statCount++;
  if (statAcc >= 500) {
    avgFrameMs = Math.round(statAcc / statCount); fps = Math.round((statCount * 1000) / statAcc);
    statAcc = 0; statCount = 0;
    if (drsCooldown > 0) drsCooldown--;
    else if (fpsCap === 0 || fps < fpsCap - 5) {
      if (avgFrameMs > (IS_LOW_END ? 22 : 28) && currentDpr > MIN_DPR) {
        currentDpr = Math.max(MIN_DPR, Math.round((currentDpr - 0.15) * 20) / 20);
        renderer.setPixelRatio(currentDpr); drsCooldown = IS_LOW_END ? 2 : 3;
      } else if (avgFrameMs < (IS_LOW_END ? 12 : 15) && currentDpr < MAX_DPR) {
        currentDpr = Math.min(MAX_DPR, Math.round((currentDpr + 0.1) * 20) / 20);
        renderer.setPixelRatio(currentDpr); drsCooldown = 4;
      }
    }
  }
}

async function startSimulation() {
  try {
    setStartupProgress(10, 'Initializing flight systems...', 'ENGINE');
    await new Promise(requestAnimationFrame);
    setStartupProgress(25, 'Preparing aircraft...', 'SU-33');
    resetAircraft(true); openMenu();
    await new Promise(requestAnimationFrame);
    setStartupProgress(55, 'Runway ready — preparing world...', 'INTERACTIVE');
    lastFrameTime = lastRenderTime = performance.now();
    requestAnimationFrame(loop);

    const defer = fn => typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 400 }) : setTimeout(fn, 0);
    defer(() => { try { world.rebuildAirportVisuals(); menuLoadEl.textContent = 'AIRFIELD READY'; } catch (e) { console.error(e); } });
    defer(() => { try { scenery.buildOceanAndClouds(); menuLoadEl.textContent = 'SCENERY READY'; } catch (e) { console.error(e); } });
    setTimeout(() => {
      try {
        world.ensureTerrainWorker();
        world.rebuildChunkQueue(ac.pos.x, ac.pos.z);
        world.processChunkQueue(IS_LOW_END ? 1 : 3); world.processChunkQueue(0);
        const bootWorker = world.getWorker();
        if (bootWorker) window.setTimeout(() => {
          const cs = world.getChunkStats();
          if (world.getWorker() === bootWorker && cs.workerEnabled && cs.inFlight > 0 && cs.loaded < (IS_LOW_END ? 1 : 2)) {
            world.fallbackToMainThread(ac.pos.x, ac.pos.z);
          }
        }, 2200);
      } catch (e) { console.error(e); }
    }, IS_LOW_END ? 120 : 40);
  } catch (err) {
    loaderEl.innerHTML = 'INIT ERROR<small>' + String(err?.message || err) + '</small>';
    console.error(err);
  }
}
startSimulation();
