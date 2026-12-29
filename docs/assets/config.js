import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';

export const GRAV = 9.80665;
export const RHO0 = 1.225;
export const R_AIR = 287.05287;
export const GAMMA_AIR = 1.4;
export const SEA_LEVEL = 0;
export const MAX_ALT = 15000;
export const FIXED_DT = 1 / 120;
export const MAX_FRAME_DT = 0.05;

export const IS_TOUCH = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
export const HW_CORES = Math.max(1, navigator.hardwareConcurrency || 2);
export const IS_LOW_END = IS_TOUCH && (HW_CORES <= 4 || ((window.devicePixelRatio || 1) <= 1.5 && Math.min(window.innerWidth, window.innerHeight) < 420));
export const IS_MID_MOBILE = IS_TOUCH && !IS_LOW_END;

export const CHUNK_SIZE = 520;
export const VIEW_RADIUS = IS_LOW_END ? 1.6 : (IS_TOUCH ? 2.0 : 3.8);
export const VIEW_RADIUS_SQ = (VIEW_RADIUS + 0.45) * (VIEW_RADIUS + 0.45);
export const PROP_MAX_LOD = 1;
export const LOD_SEGS = IS_LOW_END ? [10, 5, 3] : (IS_TOUCH ? [12, 6, 3] : [20, 10, 5]);
export const MAX_POOL_PER_LOD = IS_LOW_END ? 12 : 20;
export const SKIRT_DEPTH = 48;
export const MAX_TREES_PER_CHUNK = IS_LOW_END ? 6 : (IS_TOUCH ? 10 : 26);
export const MAX_BLD_PER_CHUNK = IS_LOW_END ? 2 : (IS_TOUCH ? 3 : 9);
export const MAX_SYNC_CHUNKS_PER_FRAME = 1;
export const MAX_WORKER_INFLIGHT = IS_LOW_END ? 1 : (IS_TOUCH ? 2 : 4);

export const OCEAN_SIZE = 7200;
export const OCEAN_TILE_SNAP = 100;

export const RUNWAY_LEN = 1420;
export const RUNWAY_WID = 54;
export const RUNWAY_Y_OFF = 0.06;
export const WHEEL_DROP = 2.02;

// Konvensi right-hand rule Three.js (cocok dengan lampu nav merah=+X, hijau=-X):
// +X = KIRI (port), +Y = ATAS, +Z = DEPAN (hidung)
// Rotasi lokal: +angVel.x = pitch turun, +angVel.y = yaw kiri, +angVel.z = roll kanan
export const AIRFRAME_GEOMETRY = Object.freeze({ span: 14.7, length: 21.9, height: 5.9 });
export const AIRFRAME_INERTIA = Object.freeze({
  pitch: 285000,
  yaw:   380000,
  roll:   75000
});

export const GEAR_PTS = Object.freeze([
  new THREE.Vector3(0, -WHEEL_DROP, 4.15),
  new THREE.Vector3(2.15, -WHEEL_DROP, -0.55),
  new THREE.Vector3(-2.15, -WHEEL_DROP, -0.55)
]);

export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const wrapAngle = a => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const chunkKey = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

export function createAircraftState() {
  return {
    pos: new THREE.Vector3(), prevPos: new THREE.Vector3(), renderPos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    quat: new THREE.Quaternion(), prevQuat: new THREE.Quaternion(), renderQuat: new THREE.Quaternion(),
    angVel: new THREE.Vector3(),
    throttle: 0.0,
    mass: 22000, wingArea: 67.8, chord: 4.6,
    maxDryThrust: 149000, maxABThrust: 245000, engineSpool: 0,
    elevator: 0, aileron: 0, rudder: 0,
    gear: true, gearDeploy: 1, flapsIdx: 0, flapsDeploy: 0,
    airbrake: false, airbrakeDeploy: 0, brakeHold: false,
    easyMode: true, invertPitch: false,
    stall: false, lowAlt: false, overWater: false, onGround: false, prevOnGround: false, onRunway: false,
    crashed: false,
    alpha: 0, beta: 0, airspeed: 0, mach: 0, gForce: 1, vsiFpm: 0, agl: 0,
    soundBroken: false, shake: 0, buffet: 0, spawnMode: 'rwy', spawnGrace: 0, smokeTimer: 0
  };
}

export function createDirectorState() {
  return { heading: 0, pitch: 0 };
}

const _syncFwd = new THREE.Vector3();
export function syncDirectorToAircraft(director, ac) {
  _syncFwd.set(0, 0, 1).applyQuaternion(ac.quat);
  director.heading = Math.atan2(-_syncFwd.x, _syncFwd.z);
  director.pitch = Math.asin(clamp(_syncFwd.y, -1, 1));
}
