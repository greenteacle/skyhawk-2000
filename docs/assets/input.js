import { clamp } from './config.js';

export function createInputController(ac, cb) {
  const keys = {};
  const input = { pitch: 0, roll: 0, yaw: 0 };
  const touchState = { yawL: false, yawR: false };
  const stickL = { x: 0, y: 0, active: false };
  const cameraLook = { yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0, pointers: new Map(), mouseLook: false, lastX: 0, lastY: 0 };

  const thrTrack = document.getElementById('thrTrack');
  const thrFill = document.getElementById('thrFill');
  const thrKnob = document.getElementById('thrKnob');
  const thrReadout = document.getElementById('thrReadout');
  const stickEl = document.getElementById('stickL');
  const knobEl = document.getElementById('knobL');
  let lastShownThr = -1;

  function syncThrottleUI() {
    const pct = Math.round(ac.throttle * 100);
    if (pct === lastShownThr) return;
    lastShownThr = pct;
    const isAB = ac.throttle > 0.805;
    thrFill.style.height = (ac.throttle * 95) + '%';
    thrKnob.style.bottom = (4 + ac.throttle * 92) + '%';
    thrFill.classList.toggle('ab', isAB);
    thrKnob.classList.toggle('ab', isAB);
    thrReadout.classList.toggle('ab', isAB);
    thrReadout.textContent = isAB ? `AB ${pct}%` : (pct === 0 ? 'IDLE' : `${pct}%`);
  }

  function resetAll() {
    for (const code of Object.keys(keys)) keys[code] = false;
    input.pitch = input.roll = input.yaw = 0;
    stickL.active = false; stickL.x = stickL.y = 0;
    touchState.yawL = touchState.yawR = false;
    cameraLook.mouseLook = false; cameraLook.pointers.clear();
    cameraLook.targetYaw = cameraLook.targetPitch = 0;
    for (const id of ['mYawL', 'mYawR']) document.getElementById(id)?.classList.remove('active');
    if (knobEl) knobEl.style.transform = 'translate3d(0,0,0)';
  }

  function isCameraControlTarget(target) {
    return !!(target && target.closest && target.closest('#touch, #topActions, #desktopControls, #mainMenu, button, input, select'));
  }

  function bindEvents() {
    addEventListener('keydown', e => {
      keys[e.code] = true;
      if (e.repeat) return;
      if (cb.getGameState() !== 'playing') {
        if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); cb.enterPlay(); }
        return;
      }
      if (e.code === 'KeyR') cb.resetAircraft(false);
      if (e.code === 'KeyG') cb.toggleGear();
      if (e.code === 'KeyC') cb.cycleFlaps();
      if (e.code === 'KeyV') cb.toggleAirbrake();
      if (e.code === 'KeyX') cb.toggleMode();
      if (e.code === 'KeyT') cb.toggleSpawnMode();
      if (e.code === 'KeyN') cb.generateNewWorld(false);
      if (e.code === 'KeyM') cb.toggleSound();
      if (e.code === 'KeyF') cb.cycleFpsCap();
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', e => { keys[e.code] = false; });
    window.addEventListener('blur', resetAll);

    const bindTap = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); cb.audio.init(); fn(); });
    };
    bindTap('btnReset', () => cb.resetAircraft(false));
    bindTap('btnSpawn', cb.toggleSpawnMode);
    bindTap('btnSound', cb.toggleSound);
    bindTap('dGear', cb.toggleGear); bindTap('dFlap', cb.cycleFlaps); bindTap('dBrake', cb.toggleAirbrake); bindTap('dMode', cb.toggleMode);
    bindTap('mGear', cb.toggleGear); bindTap('mFlap', cb.cycleFlaps); bindTap('mBrake', cb.toggleAirbrake); bindTap('mMode', cb.toggleMode);

    const bindHold = (id, k) => {
      const el = document.getElementById(id); if (!el) return;
      const on = e => { e.preventDefault(); e.stopPropagation(); cb.audio.init(); touchState[k] = true; el.classList.add('active'); };
      const off = e => { e.preventDefault(); touchState[k] = false; el.classList.remove('active'); };
      el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off);
    };
    bindHold('mYawL', 'yawL'); bindHold('mYawR', 'yawR');

    // Touch stick
    let stickPid = null, cx = 0, cy = 0, maxR = 45;
    const updateStick = (px, py) => {
      let dx = px - cx, dy = py - cy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) { dx = dx / d * maxR; dy = dy / d * maxR; }
      stickL.x = dx / maxR; stickL.y = dy / maxR;
      knobEl.style.transform = `translate3d(${dx}px,${dy}px,0)`;
    };
    stickEl.addEventListener('pointerdown', e => {
      e.preventDefault(); cb.audio.init(); if (stickPid !== null) return;
      stickPid = e.pointerId; try { stickEl.setPointerCapture(e.pointerId); } catch (_) {}
      const r = stickEl.getBoundingClientRect();
      cx = r.left + r.width * 0.5; cy = r.top + r.height * 0.5; maxR = r.width * 0.5 - 18;
      stickL.active = true; updateStick(e.clientX, e.clientY);
    });
    stickEl.addEventListener('pointermove', e => { if (e.pointerId !== stickPid) return; e.preventDefault(); updateStick(e.clientX, e.clientY); });
    const endStick = e => {
      if (e.pointerId !== stickPid) return;
      stickPid = null; stickL.active = false; stickL.x = stickL.y = 0;
      knobEl.style.transform = 'translate3d(0,0,0)';
    };
    stickEl.addEventListener('pointerup', endStick);
    stickEl.addEventListener('pointercancel', endStick);
    window.addEventListener('blur', () => { stickPid = null; });

    // Vertical throttle slider
    let thrPid = null, rectTop = 0, rectH = 160;
    const setThrFromY = clientY => {
      let frac = clamp(1 - (clientY - rectTop) / rectH, 0, 1);
      if (Math.abs(frac - 0.80) < 0.018) frac = 0.80;
      ac.throttle = frac; syncThrottleUI();
    };
    thrTrack.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation(); cb.audio.init(); if (thrPid !== null) return;
      thrPid = e.pointerId; try { thrTrack.setPointerCapture(e.pointerId); } catch (_) {}
      const r = thrTrack.getBoundingClientRect(); rectTop = r.top + 8; rectH = Math.max(40, r.height - 16);
      setThrFromY(e.clientY);
    });
    thrTrack.addEventListener('pointermove', e => { if (e.pointerId !== thrPid) return; e.preventDefault(); setThrFromY(e.clientY); });
    const endThr = e => { if (e.pointerId !== thrPid) return; thrPid = null; };
    thrTrack.addEventListener('pointerup', endThr);
    thrTrack.addEventListener('pointercancel', endThr);
    window.addEventListener('blur', () => { thrPid = null; });

    // Camera free-look (RMB drag / 2-finger drag)
    document.addEventListener('contextmenu', e => { if (cameraLook.mouseLook) e.preventDefault(); });
    document.addEventListener('pointerdown', e => {
      if (cb.getGameState() !== 'playing' || isCameraControlTarget(e.target)) return;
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
    const releaseLook = e => {
      if (e.pointerType === 'mouse' && e.button === 2) {
        cameraLook.mouseLook = false; cameraLook.targetYaw = 0; cameraLook.targetPitch = 0;
      }
      if (e.pointerType === 'touch') {
        cameraLook.pointers.delete(e.pointerId);
        if (cameraLook.pointers.size < 2) { cameraLook.targetYaw = 0; cameraLook.targetPitch = 0; }
      }
    };
    document.addEventListener('pointerup', releaseLook);
    document.addEventListener('pointercancel', releaseLook);
  }

  function readInput(dt) {
    let pitch = 0, roll = 0, yaw = 0, thrDelta = 0;
    const pitchSign = ac.invertPitch ? -1 : 1;
    if (keys['KeyW'] || keys['ArrowUp'])    pitch += pitchSign;
    if (keys['KeyS'] || keys['ArrowDown'])  pitch -= pitchSign;
    if (keys['KeyA'] || keys['ArrowLeft'])  roll  -= 1;
    if (keys['KeyD'] || keys['ArrowRight']) roll  += 1;
    if (keys['KeyQ'] || touchState.yawL)    yaw   -= 1;
    if (keys['KeyE'] || touchState.yawR)    yaw   += 1;
    if (keys['Space']) thrDelta += 1;
    if (keys['ShiftLeft'] || keys['ShiftRight']) thrDelta -= 1;
    ac.brakeHold = !!keys['KeyB'];
    if (stickL.active) { roll += stickL.x; pitch += -stickL.y * pitchSign; }

    const response = 1 - Math.exp(-dt * (ac.easyMode ? 22.0 : 16.0));
    input.pitch += (clamp(pitch, -1, 1) - input.pitch) * response;
    input.roll  += (clamp(roll, -1, 1)  - input.roll)  * response;
    input.yaw   += (clamp(yaw, -1, 1)   - input.yaw)   * response;
    if (Math.abs(input.pitch) < 0.008) input.pitch = 0;
    if (Math.abs(input.roll)  < 0.008) input.roll  = 0;
    if (Math.abs(input.yaw)   < 0.008) input.yaw   = 0;
    if (thrDelta !== 0) {
      ac.throttle = clamp(ac.throttle + thrDelta * dt * 0.65, 0, 1);
      syncThrottleUI();
    }
  }

  return { input, cameraLook, syncThrottleUI, bindEvents, readInput };
}
