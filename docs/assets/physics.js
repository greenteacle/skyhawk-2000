import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import {
  GRAV, RHO0, SEA_LEVEL, MAX_ALT, WHEEL_DROP, RUNWAY_Y_OFF,
  AIRFRAME_GEOMETRY, AIRFRAME_INERTIA, GEAR_PTS,
  clamp, smoothstep
} from './config.js';
import { atmosphere } from './atmosphere.js';

// Simulator tuning baseline; not calibrated against Su-33 flight-test data.
const STALL_CONFIG = Object.freeze({
  easyEnterDeg: 30,
  simEnterDeg: 25,
  flapBonusDeg: 4.5,
  hysteresisDeg: 4.0,
  minSpeedForStall: 18,
  easySafeMarginDeg: 10,
  simSafeMarginDeg: 6
});

export function createPhysicsEngine(world, hooks) {
  const _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _left = new THREE.Vector3();
  const _vRel = new THREE.Vector3(), _vBody = new THREE.Vector3(), _invQ = new THREE.Quaternion();
  const _vDir = new THREE.Vector3(), _liftDir = new THREE.Vector3(), _force = new THREE.Vector3(), _accel = new THREE.Vector3();
  const _axis = new THREE.Vector3(), _dq = new THREE.Quaternion(), _tmp = new THREE.Vector3();
  const _wWorld = new THREE.Vector3(), _wLocal = new THREE.Vector3(), _wAngVel = new THREE.Vector3(), _gNorm = new THREE.Vector3();
  const _fLocal = new THREE.Vector3(), _torque = new THREE.Vector3(), _wind = new THREE.Vector3();
  const _worldUp = new THREE.Vector3(0, 1, 0), _horizLeft = new THREE.Vector3(), _wDesired = new THREE.Vector3();
  let simTime = 0;
  let stallBlend = 0;

  function resetState() {
    stallBlend = 0;
  }

  function groundHeightAt(x, z) {
    const h = world.heightAt(x, z);
    return h + (world.isOnRunway(x, z) ? RUNWAY_Y_OFF : 0);
  }

  function stepPhysics(ac, input, director, dt) {
    simTime += dt;
    if (ac.spawnGrace > 0) ac.spawnGrace = Math.max(0, ac.spawnGrace - dt);
    ac.prevPos.copy(ac.pos); ac.prevQuat.copy(ac.quat);
    if (ac.crashed) { stallBlend = 0; ac.vel.multiplyScalar(Math.exp(-5 * dt)); ac.angVel.multiplyScalar(Math.exp(-8 * dt)); return; }

    ac.gearDeploy += ((ac.gear ? 1 : 0) - ac.gearDeploy) * Math.min(1, dt * 3.8);
    ac.flapsDeploy += ((ac.flapsIdx * 0.5) - ac.flapsDeploy) * Math.min(1, dt * 3.2);
    ac.airbrakeDeploy += ((ac.airbrake ? 1 : 0) - ac.airbrakeDeploy) * Math.min(1, dt * 6.5);

    const atm = atmosphere(ac.pos.y);
    const windStr = 2.0 + Math.min(14, ac.pos.y * 0.0016);
    _wind.set(windStr * 0.7, 0, windStr * 0.35);
    if (ac.agl < 220 && ac.airspeed > 25) {
      const gust = (1 - ac.agl / 220) * (ac.easyMode ? 0.35 : 0.85);
      _wind.x += Math.sin(simTime * 1.9 + ac.pos.z * 0.02) * gust;
      _wind.y += Math.cos(simTime * 2.7 + ac.pos.x * 0.02) * gust * 0.55;
    }

    _fwd.set(0, 0, 1).applyQuaternion(ac.quat);
    _up.set(0, 1, 0).applyQuaternion(ac.quat);
    _left.set(1, 0, 0).applyQuaternion(ac.quat);
    _invQ.copy(ac.quat).invert();

    const curHeading = Math.atan2(-_fwd.x, _fwd.z);
    const curPitch = Math.asin(clamp(_fwd.y, -1, 1));
    const curRoll = Math.atan2(_left.y, _up.y);

    _vRel.copy(ac.vel).sub(_wind);
    _vBody.copy(_vRel).applyQuaternion(_invQ);
    const vMag = _vBody.length(), airspeed = Math.max(vMag, 0.1);
    ac.airspeed = vMag;
    const mach = vMag / atm.a; ac.mach = mach;

    // Full-circle AoA/beta with a low-speed fade to avoid noisy angles near zero airspeed.
    const vLong = Math.hypot(_vBody.y, _vBody.z);
    const alphaBlend = smoothstep(0.5, 4.0, vLong);
    const betaBlend = smoothstep(1.5, 5.0, vMag);
    const alpha = alphaBlend > 0 ? Math.atan2(-_vBody.y, _vBody.z) * alphaBlend : 0;
    const beta  = betaBlend > 0 ? Math.asin(clamp(_vBody.x / airspeed, -1, 1)) * betaBlend : 0;
    ac.alpha = alpha; ac.beta = beta;
    const qDyn = 0.5 * atm.rho * airspeed * airspeed;

    let pg = 1.0;
    if (mach < 0.86) pg = 1 / Math.sqrt(Math.max(0.32, 1 - mach * mach));
    else if (mach < 1.14) pg = 1.32 - ((mach - 0.86) / 0.28) * 0.26;
    else pg = Math.max(0.75, 1.06 / Math.sqrt(Math.max(0.65, mach * mach - 1)));
    pg = clamp(pg, 0.78, 1.36);

    const alphaDeg = alpha * 57.2957795;
    const absAlpha = Math.abs(alphaDeg), alphaSign = Math.sign(alphaDeg) || 1;

    // Stall hysteresis is configurable independently from the aerodynamic model.
    const stallEnterDeg = (ac.easyMode ? STALL_CONFIG.easyEnterDeg : STALL_CONFIG.simEnterDeg)
      + ac.flapsDeploy * STALL_CONFIG.flapBonusDeg;
    const stallExitDeg = stallEnterDeg - STALL_CONFIG.hysteresisDeg;
    if (vMag <= STALL_CONFIG.minSpeedForStall) ac.stall = false;
    else if (ac.stall) ac.stall = absAlpha > stallExitDeg;
    else ac.stall = absAlpha > stallEnterDeg;

    // Transisi drag & recovery bias yang halus agar tidak melompat di ambang stall
    const stallTarget = ac.stall ? 1 : 0;
    stallBlend += (stallTarget - stallBlend) * (1 - Math.exp(-(stallTarget ? 10 : 5) * dt));

    const cl0 = 0.12 + ac.flapsDeploy * 0.58;
    const clSlope = 0.084 * pg;

    const aoaBuffet = smoothstep(stallEnterDeg - 7, stallEnterDeg + 1, absAlpha);
    const transonicBuffet = smoothstep(0.88, 0.99, mach) * (1 - smoothstep(1.08, 1.2, mach)) * 0.42;
    const buffetTarget = vMag > 55 ? Math.max(aoaBuffet, transonicBuffet) : 0;
    ac.buffet += (buffetTarget - ac.buffet) * (1 - Math.exp(-dt * 6));

    const clPeak = clamp(cl0 + clSlope * stallEnterDeg, 0.25, 2.05);
    let CL;
    if (absAlpha <= stallEnterDeg) CL = cl0 + clSlope * alphaDeg;
    else {
      const postStall = absAlpha - stallEnterDeg;
      const revFade = absAlpha > 90 ? smoothstep(175, 90, absAlpha) : 1;
      CL = alphaSign * (0.35 + (clPeak - 0.35) * Math.exp(-postStall * 0.068)) * revFade;
    }
    CL = clamp(CL, -1.5, 2.05);

    let waveDrag = 0;
    if (mach > 0.82) {
      waveDrag = 0.018 * Math.exp(-Math.pow((mach - 1.02) / 0.12, 2))
        + (mach > 1.0 ? Math.min(0.013, (mach - 1.0) * 0.008 + 0.005) : 0);
    }
    const sinA = Math.sin(alpha);
    // Flat-plate drag ramps in only beyond normal maneuver AoA (> 16°).
    const stallPlateDrag = smoothstep(16, 42, absAlpha) * sinA * sinA * 0.85;
    const inducedDrag = (CL * CL) / (Math.PI * 4.5 * 0.88);
    const transonicDrag = waveDrag * (1 + Math.max(0, absAlpha - 8) * 0.012);
    const CD = 0.0145 + transonicDrag + inducedDrag + Math.abs(beta) * 0.28
      + stallPlateDrag + stallBlend * 0.06
      + ac.gearDeploy * 0.025 + ac.flapsDeploy * 0.065 + ac.airbrakeDeploy * 0.10;

    const terrainH = groundHeightAt(ac.pos.x, ac.pos.z);
    const surfaceH = terrainH > SEA_LEVEL ? terrainH : SEA_LEVEL;
    ac.overWater = terrainH <= SEA_LEVEL;
    ac.onRunway = !!world.isOnRunway(ac.pos.x, ac.pos.z);
    const agl = Math.max(0, ac.pos.y - surfaceH - WHEEL_DROP * ac.gearDeploy);
    ac.agl = agl; ac.lowAlt = agl < 55;

    const ge = agl < 16 ? 1 + (1 - agl / 16) * 0.28 : 1;
    const liftMag = qDyn * ac.wingArea * CL * ge;
    const dragMag = qDyn * ac.wingArea * CD;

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

    // Landing gear spring/damper (world-space omega x r)
    let gearContacts = 0, totalGearNormal = 0, gearNormalDotUp = 0;
    if (ac.gearDeploy > 0.45 && !ac.overWater) {
      const kSpring = ac.mass * 16.5, cDamp = ac.mass * 5.6;
      _wAngVel.copy(ac.angVel).applyQuaternion(ac.quat);
      for (let i = 0; i < 3; i++) {
        _wLocal.copy(GEAR_PTS[i]); _wLocal.y = -(0.5 + (WHEEL_DROP - 0.5) * ac.gearDeploy);
        _wWorld.copy(_wLocal).applyQuaternion(ac.quat).add(ac.pos);
        const gh = groundHeightAt(_wWorld.x, _wWorld.z), comp = gh - _wWorld.y;
        if (comp > 0) {
          gearContacts++; world.terrainNormal(_wWorld.x, _wWorld.z, _gNorm);
          _tmp.copy(_wLocal).applyQuaternion(ac.quat);
          const rvx = ac.vel.x + (_wAngVel.y * _tmp.z - _wAngVel.z * _tmp.y);
          const rvy = ac.vel.y + (_wAngVel.z * _tmp.x - _wAngVel.x * _tmp.z);
          const rvz = ac.vel.z + (_wAngVel.x * _tmp.y - _wAngVel.y * _tmp.x);
          const vn = rvx * _gNorm.x + rvy * _gNorm.y + rvz * _gNorm.z;
          const fn = Math.max(0, comp * kSpring - vn * cDamp);
          _force.addScaledVector(_gNorm, fn);
          totalGearNormal += fn;
          gearNormalDotUp += _gNorm.dot(_up) * fn;
          _fLocal.copy(_gNorm).applyQuaternion(_invQ).multiplyScalar(fn);
          _torque.crossVectors(_wLocal, _fLocal);
          ac.angVel.x += (_torque.x / AIRFRAME_INERTIA.pitch) * dt;
          ac.angVel.z += (_torque.z / AIRFRAME_INERTIA.roll) * dt;
        }
      }
    }

    ac.prevOnGround = ac.onGround; ac.onGround = gearContacts > 0;
    if (ac.onGround) {
      stallBlend *= Math.exp(-8 * dt);
      const braking = ac.brakeHold || ac.airbrake;
      const muRoll = ac.onRunway ? (braking ? 0.65 : 0.015) : (braking ? 0.72 : 0.085);
      const vFwdG = ac.vel.dot(_fwd), vLatG = ac.vel.dot(_left);
      if (Math.abs(vFwdG) > 0.15) {
        _force.addScaledVector(_fwd, -Math.sign(vFwdG) * Math.min(Math.abs(vFwdG) * ac.mass * 6, totalGearNormal * muRoll));
      } else if (ac.throttle < 0.06 && braking) {
        ac.vel.x *= Math.exp(-8 * dt); ac.vel.z *= Math.exp(-8 * dt);
      }
      _force.addScaledVector(_left, -Math.sign(vLatG) * Math.min(Math.abs(vLatG) * ac.mass * 9, totalGearNormal * (ac.onRunway ? 0.95 : 0.55)));
      const steerCmd = ac.easyMode ? clamp(input.yaw + input.roll * 0.9, -1, 1) : input.yaw;
      if (Math.abs(vFwdG) > 0.5) {
        const steerRate = clamp(Math.abs(vFwdG) / 14, 0, 1) * (1 - clamp(Math.abs(vFwdG) / 95, 0, 0.65));
        const revSign = vFwdG >= 0 ? 1 : -1;
        ac.angVel.y += (-steerCmd * revSign * steerRate * 1.4 - ac.angVel.y * 3.8) * dt * 3.2;
      }
      const pitchHoldDamp = Math.abs(input.pitch) > 0.1 ? 0.6 : 2.8;
      ac.angVel.x *= Math.exp(-pitchHoldDamp * dt);
      ac.angVel.z *= Math.exp(-4.5 * dt);
      ac.angVel.y *= Math.exp(-2.5 * dt);
    }

    if (ac.onGround && !ac.prevOnGround && !ac.crashed && ac.spawnGrace <= 0) {
      const pitchDeg = curPitch * 57.2957795;
      const rollDeg = curRoll * 57.2957795;
      const vsiFpm = Math.round(ac.vel.y * 196.8504), absVsi = Math.abs(vsiFpm);
      if (ac.gearDeploy < 0.6) { hooks.onCrash('GEAR-UP CRASH', 'Press G to lower landing gear'); return; }
      if (Math.abs(rollDeg) > 25 || pitchDeg < -12 || pitchDeg > 28) { hooks.onCrash('CRASH — BAD ATTITUDE', `Bank ${Math.round(rollDeg)}° · Pitch ${Math.round(pitchDeg)}°`); return; }
      if (absVsi > 1150) { hooks.onCrash('HARD IMPACT CRASH', `Vertical speed ${vsiFpm} fpm (max ~1100)`); return; }
      const rwyTag = ac.onRunway ? 'ON RUNWAY' : 'OFF-RUNWAY';
      const grade = absVsi < 220 ? 'BUTTER LANDING!' : absVsi < 500 ? 'GOOD LANDING' : absVsi < 820 ? 'FIRM LANDING' : 'HARD LANDING';
      hooks.showBanner(grade, `${vsiFpm} FPM · ${rwyTag} — Hold B / BRK to stop`, absVsi < 550 ? 'good' : '', 3.6);
      hooks.onTouchdown(absVsi > 700);
      ac.shake = Math.max(ac.shake, clamp(absVsi / 900, 0.12, 0.6));
      hooks.onSmoke(ac.pos.x + _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z + _left.z * 2.15, 1.3, false);
      hooks.onSmoke(ac.pos.x - _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z - _left.z * 2.15, 1.3, false);
    }

    _accel.copy(_force).multiplyScalar(1 / ac.mass);
    ac.vel.addScaledVector(_accel, dt);
    ac.pos.addScaledVector(ac.vel, dt);

    const newTerrainH = groundHeightAt(ac.pos.x, ac.pos.z);
    const newSurfaceH = newTerrainH > SEA_LEVEL ? newTerrainH : SEA_LEVEL;
    if (ac.pos.y < newSurfaceH + 0.85) {
      if (newTerrainH <= SEA_LEVEL) { hooks.onCrash('SPLASHED IN WATER', 'Pull up over the ocean!'); return; }
      if (ac.gearDeploy < 0.55 && ac.vel.length() > 12) { hooks.onCrash('BELLY CRASH', 'Deploy Landing Gear (G) before landing!'); return; }
      ac.pos.y = newSurfaceH + 0.85;
      if (ac.vel.y < 0) ac.vel.y = 0;
    }

    ac.vsiFpm = ac.vel.y * 196.8504;
    ac.gForce = clamp((normalForce + gearNormalDotUp) / (ac.mass * GRAV), -4.5, 11.5);

    // ============================================================
    //  FLIGHT CONTROL SYSTEM
    //  - EASY MODE: Direct, responsive world-frame controls
    //  - SIM MODE:  Full manual aerodynamic simulation
    // ============================================================
    const flightPathPitch = airspeed > 12 ? Math.asin(clamp(_vDir.y, -1, 1)) : curPitch;

    if (ac.easyMode && !ac.onGround) {
      const speedFactor = 0.58 + 0.42 * smoothstep(45, 130, airspeed);
      const maxSafeAoA = (STALL_CONFIG.easyEnterDeg - STALL_CONFIG.easySafeMarginDeg) + ac.flapsDeploy * 4.0;

      // Full-envelope AoA protection for turns, yaw, pitch, and flight-path hold.
      const aoaGuard = smoothstep(maxSafeAoA - 6, maxSafeAoA + 2, absAlpha);
      const aoaSevere = smoothstep(maxSafeAoA + 1, stallEnterDeg, absAlpha);
      const turnAoALimit = clamp(1 - aoaGuard * 0.55 - aoaSevere * 0.30, 0.18, 1);
      const bankAoALimit = clamp(1 - aoaGuard * 0.35 - aoaSevere * 0.35, 0.35, 1);

      const maxTurnRate = 1.10 * speedFactor * turnAoALimit;
      const maxPitchRate = 0.88 * speedFactor;
      const maxBank = (0.95 + (1.28 - 0.95) * smoothstep(55, 130, airspeed)) * bankAoALimit;

      const turnRateWorld = -(input.roll * maxTurnRate + input.yaw * 0.65 * Math.max(0.35, turnAoALimit));

      _horizLeft.crossVectors(_worldUp, _fwd);
      if (_horizLeft.lengthSq() > 1e-4) _horizLeft.normalize();
      else _horizLeft.copy(_left);

      let pitchRateWorld;
      if (Math.abs(input.pitch) >= 0.02) {
        pitchRateWorld = -input.pitch * maxPitchRate;
        if (curPitch > 1.28 && pitchRateWorld < 0) pitchRateWorld *= Math.max(0, (1.36 - curPitch) / 0.08);
        if (curPitch < -1.28 && pitchRateWorld > 0) pitchRateWorld *= Math.max(0, (1.36 + curPitch) / 0.08);
        director.pitch = curPitch;
      } else {
        const holdErr = clamp(director.pitch - flightPathPitch, -0.35, 0.35);
        pitchRateWorld = -holdErr * 2.4;
      }

      // Apply the AoA limit to both pilot pitch input and flight-path hold.
      if (pitchRateWorld < 0 && alphaDeg > maxSafeAoA - 6) {
        pitchRateWorld *= 1 - smoothstep(maxSafeAoA - 6, maxSafeAoA + 2, alphaDeg);
      } else if (pitchRateWorld > 0 && alphaDeg < -(maxSafeAoA - 6)) {
        pitchRateWorld *= 1 - smoothstep(maxSafeAoA - 6, maxSafeAoA + 2, -alphaDeg);
      }
      director.heading = curHeading;

      const targetBank = input.roll * maxBank;
      const rollRateWorld = clamp((targetBank - curRoll) * 6.8, -3.8, 3.8);

      _wDesired.set(0, turnRateWorld, 0)
        .addScaledVector(_horizLeft, pitchRateWorld)
        .addScaledVector(_fwd, rollRateWorld)
        .applyQuaternion(_invQ);

      // Active recovery rotates the nose toward the relative airflow.
      if (ac.stall || aoaSevere > 0.01) {
        const recStrength = ac.stall ? Math.max(0.55, aoaSevere) : aoaSevere;
        _wDesired.x += Math.sin(alpha) * recStrength * 1.15;
        director.pitch += (flightPathPitch - director.pitch) * (1 - Math.exp(-6.0 * dt));
      }

      const rateBlend = 1 - Math.exp(-16 * dt);
      ac.angVel.lerp(_wDesired, rateBlend);

      // Recompute from the latest integrated velocity; preserve its speed magnitude.
      if (vMag > 35 && Math.abs(beta) < 1.2) {
        _vRel.copy(ac.vel).sub(_wind);
        _vBody.copy(_vRel).applyQuaternion(_invQ);
        const curMag = _vBody.length();
        const grip = smoothstep(35, 95, curMag) * (ac.stall ? 0.15 : 1.0);
        _vBody.x *= Math.exp(-4.2 * grip * dt);
        const newSpeed = _vBody.length();
        if (newSpeed > 1e-3 && curMag > 1e-3) {
          _vBody.multiplyScalar(curMag / newSpeed);
          ac.vel.copy(_vBody).applyQuaternion(ac.quat).add(_wind);
        }
      }

      const sBlend = 1 - Math.exp(-12 * dt);
      ac.elevator += (clamp(input.pitch, -1, 1) * 0.40 - ac.elevator) * sBlend;
      ac.aileron  += (clamp(input.roll, -1, 1) * 0.34 - ac.aileron) * sBlend;
      ac.rudder   += (clamp(input.yaw + input.roll * 0.45, -1, 1) * 0.32 - ac.rudder) * sBlend;
    } else {
      // SIM mode, or EASY mode while still on the runway.
      let cmdPitch = (ac.easyMode && ac.onGround && input.pitch < 0) ? input.pitch * 0.5 : input.pitch;
      const cmdRoll = (ac.easyMode && ac.onGround) ? 0 : input.roll;
      const cmdYaw = input.yaw;

      // Directional AoA fade: reduce only commands that increase AoA.
      if (!ac.onGround && vMag > 20) {
        const simSafeAoA = (STALL_CONFIG.simEnterDeg - STALL_CONFIG.simSafeMarginDeg) + ac.flapsDeploy * 4.0;
        if (cmdPitch > 0 && alphaDeg > simSafeAoA - 5) {
          const fade = smoothstep(simSafeAoA - 5, stallEnterDeg, alphaDeg);
          cmdPitch *= 1 - fade * 0.72;
        } else if (cmdPitch < 0 && alphaDeg < -(simSafeAoA - 5)) {
          const fade = smoothstep(simSafeAoA - 5, stallEnterDeg, -alphaDeg);
          cmdPitch *= 1 - fade * 0.72;
        }
        if (ac.stall) {
          if (alphaDeg > 0 && cmdPitch > 0) cmdPitch *= 0.25;
          else if (alphaDeg < 0 && cmdPitch < 0) cmdPitch *= 0.25;
        }
      }

      const machControl = mach < 0.82 ? 1 : mach < 1.15 ? 1 - smoothstep(0.82, 1.15, mach) * 0.18 : 0.82;
      const surfaceBlend = 1 - Math.exp(-(ac.easyMode ? 8.5 : 5.0) * dt);

      ac.elevator += (cmdPitch * 0.40 - ac.elevator) * surfaceBlend;
      ac.aileron  += (cmdRoll  * 0.34 - ac.aileron)  * surfaceBlend;
      ac.rudder   += (cmdYaw   * 0.32 - ac.rudder)   * surfaceBlend;

      // Preserve pitch recovery authority while reducing pro-stall and lateral control.
      const deepStallLoss = smoothstep(stallEnterDeg - 2, stallEnterDeg + 18, absAlpha);
      const isRecoveringPitch = (alphaDeg > 2 && ac.elevator < 0) || (alphaDeg < -2 && ac.elevator > 0);
      const elevEff = machControl * (isRecoveringPitch
        ? (1 - deepStallLoss * 0.15)
        : (1 - deepStallLoss * 0.48));
      const stabilityEff = machControl * (1 - 0.15 * stallBlend);
      const latEff = machControl * (1 - deepStallLoss * 0.52);

      const inertiaPitch = AIRFRAME_INERTIA.pitch;
      const inertiaYaw   = AIRFRAME_INERTIA.yaw;
      const inertiaRoll  = AIRFRAME_INERTIA.roll;
      const span = AIRFRAME_GEOMETRY.span;

      const speedForRates = Math.max(airspeed, 35);
      const pitchRateHat = ac.angVel.x * ac.chord / (2 * speedForRates);
      const yawRateHat   = ac.angVel.y * span / (2 * speedForRates);
      const rollRateHat  = ac.angVel.z * span / (2 * speedForRates);

      // sin(alpha) remains continuous across the +/-180-degree wrap.
      const stallRecoverBias = stallBlend * Math.sin(alpha) * 0.28;
      const pitchMomentCoeff = (-0.58 * ac.elevator * elevEff)
        + (0.62 * Math.sin(alpha) + stallRecoverBias - 8.5 * pitchRateHat) * stabilityEff;
      const yawMomentCoeff   = (-0.18 * ac.rudder   + 0.55 * beta - 3.2 * yawRateHat + ac.aileron * 0.025) * latEff;
      const rollMomentCoeff  = ( 0.16 * ac.aileron  + 0.08 * beta - 0.44 * rollRateHat) * latEff;

      const pitchMoment = qDyn * ac.wingArea * ac.chord * pitchMomentCoeff;
      const yawMoment   = qDyn * ac.wingArea * span     * yawMomentCoeff;
      const rollMoment  = qDyn * ac.wingArea * span     * rollMomentCoeff;

      const p = ac.angVel.x, q = ac.angVel.y, r = ac.angVel.z;
      ac.angVel.x += (pitchMoment - (inertiaRoll - inertiaYaw) * q * r) / inertiaPitch * dt;
      ac.angVel.y += (yawMoment   - (inertiaPitch - inertiaRoll) * r * p) / inertiaYaw * dt;
      ac.angVel.z += (rollMoment  - (inertiaYaw - inertiaPitch) * p * q) / inertiaRoll * dt;

      if (ac.onGround) {
        director.heading = curHeading;
        director.pitch = Math.max(0, curPitch);
      }
    }

    ac.angVel.x = clamp(ac.angVel.x, -2.8, 2.8);
    ac.angVel.y = clamp(ac.angVel.y, -1.9, 1.9);
    ac.angVel.z = clamp(ac.angVel.z, -4.4, 4.4);
    const wMag = ac.angVel.length();
    if (wMag > 1e-6) {
      _axis.copy(ac.angVel).divideScalar(wMag);
      _dq.setFromAxisAngle(_axis, wMag * dt);
      ac.quat.multiply(_dq).normalize();
    }
    if (ac.pos.y > MAX_ALT) { ac.pos.y = MAX_ALT; if (ac.vel.y > 0) ac.vel.y = 0; }

    if (mach >= 1.0 && !ac.soundBroken) {
      ac.soundBroken = true; ac.shake = Math.max(ac.shake, 0.55);
      hooks.onSonicBoom(ac.pos, ac.quat, mach);
    } else if (mach < 0.93) ac.soundBroken = false;

    if (ac.stall && !ac.onGround) ac.shake = Math.max(ac.shake, ac.easyMode ? 0.025 : 0.09);
    if (ac.buffet > 0.08 && !ac.onGround) ac.shake = Math.max(ac.shake, ac.buffet * (ac.easyMode ? 0.035 : 0.055));
    if (mach > 0.94 && mach < 1.06) ac.shake = Math.max(ac.shake, 0.13);
    ac.shake *= Math.exp(-4.5 * dt);

    ac.smokeTimer -= dt;
    if (ac.onGround && (ac.brakeHold || ac.airbrake) && vMag > 18 && ac.smokeTimer <= 0) {
      ac.smokeTimer = 0.08;
      hooks.onSmoke(ac.pos.x + _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z + _left.z * 2.15, 0.85, false);
      hooks.onSmoke(ac.pos.x - _left.x * 2.15, ac.pos.y - 1.75, ac.pos.z - _left.z * 2.15, 0.85, false);
    }
  }

  return { stepPhysics, resetState, getSimTime: () => simTime };
}
