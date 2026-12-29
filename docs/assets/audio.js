import { clamp } from './config.js';

export function createAudioEngine() {
  const s = { ctx: null, enabled: true, unlocked: false, master: null, engOsc: null, engGain: null, roarGain: null, roarFilter: null, windGain: null, windFilter: null, warnTimer: 0, noiseBuf: null };

  function init() {
    if (s.unlocked) { if (s.ctx && s.ctx.state === 'suspended') s.ctx.resume().catch(() => {}); return; }
    try {
      const ACtx = window.AudioContext || window.webkitAudioContext; if (!ACtx) return;
      const ctx = new ACtx(); s.ctx = ctx;
      const master = ctx.createGain(); master.gain.value = s.enabled ? 0.52 : 0; master.connect(ctx.destination); s.master = master;
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      s.noiseBuf = buf;

      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 120;
      const oscF = ctx.createBiquadFilter(); oscF.type = 'lowpass'; oscF.frequency.value = 600;
      const oscG = ctx.createGain(); oscG.gain.value = 0;
      osc.connect(oscF); oscF.connect(oscG); oscG.connect(master); osc.start();
      s.engOsc = osc; s.engGain = oscG;

      const roar = ctx.createBufferSource(); roar.buffer = buf; roar.loop = true;
      const roarF = ctx.createBiquadFilter(); roarF.type = 'lowpass'; roarF.frequency.value = 260;
      const roarG = ctx.createGain(); roarG.gain.value = 0;
      roar.connect(roarF); roarF.connect(roarG); roarG.connect(master); roar.start();
      s.roarFilter = roarF; s.roarGain = roarG;

      const wind = ctx.createBufferSource(); wind.buffer = buf; wind.loop = true;
      const windF = ctx.createBiquadFilter(); windF.type = 'bandpass'; windF.frequency.value = 500; windF.Q.value = 1.2;
      const windG = ctx.createGain(); windG.gain.value = 0;
      wind.connect(windF); windF.connect(windG); windG.connect(master); wind.start();
      s.windFilter = windF; s.windGain = windG;
      s.unlocked = true;
    } catch (_) {}
  }

  function playSonicBoom() {
    if (!s.unlocked || !s.enabled || !s.ctx) return;
    const ctx = s.ctx, now = ctx.currentTime;
    for (const off of [0, 0.14]) {
      const t = now + off;
      const osc = ctx.createOscillator(); osc.type = 'triangle';
      osc.frequency.setValueAtTime(118, t); osc.frequency.exponentialRampToValueAtTime(24, t + 0.44);
      const og = ctx.createGain(); og.gain.setValueAtTime(0.001, t);
      og.gain.linearRampToValueAtTime(off === 0 ? 0.95 : 0.65, t + 0.012); og.gain.exponentialRampToValueAtTime(0.001, t + 0.56);
      osc.connect(og); og.connect(s.master); osc.start(t); osc.stop(t + 0.6);
      const n = ctx.createBufferSource(); n.buffer = s.noiseBuf;
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(1100, t); f.frequency.exponentialRampToValueAtTime(90, t + 0.48);
      const ng = ctx.createGain(); ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(off === 0 ? 0.85 : 0.55, t + 0.01); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
      n.connect(f); f.connect(ng); ng.connect(s.master); n.start(t); n.stop(t + 0.55);
    }
  }

  function playBeep(freq = 880, dur = 0.08, vol = 0.14, type = 'sine') {
    if (!s.unlocked || !s.enabled || !s.ctx) return;
    const ctx = s.ctx, t = ctx.currentTime, o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(s.master); o.start(t); o.stop(t + dur + 0.02);
  }

  function playTouchdown(hard = false) {
    if (!s.unlocked || !s.enabled || !s.ctx) return;
    const ctx = s.ctx, t = ctx.currentTime, n = ctx.createBufferSource(); n.buffer = s.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = hard ? 280 : 1850; f.Q.value = hard ? 0.8 : 4.0;
    const g = ctx.createGain(); g.gain.setValueAtTime(hard ? 0.7 : 0.28, t); g.gain.exponentialRampToValueAtTime(0.001, t + (hard ? 0.45 : 0.22));
    n.connect(f); f.connect(g); g.connect(s.master); n.start(t); n.stop(t + 0.5);
  }

  function update(ac, dt, active) {
    if (!s.unlocked || !s.ctx) return;
    const t = s.ctx.currentTime;
    const on = s.enabled && active;
    s.master.gain.setTargetAtTime(on ? 0.52 : 0, t, 0.05);
    if (!on) return;
    const ab = ac.throttle > 0.8 ? (ac.throttle - 0.8) / 0.2 : 0, sup = ac.mach > 1.03 ? 0.45 : 1;
    s.engOsc.frequency.setTargetAtTime(95 + ac.throttle * 310 + ab * 75, t, 0.06);
    s.engGain.gain.setTargetAtTime(ac.crashed ? 0 : (0.04 + ac.throttle * 0.11) * sup, t, 0.06);
    s.roarFilter.frequency.setTargetAtTime((220 + ac.throttle * 430 + ab * 540) * (ac.mach > 1.03 ? 0.55 : 1), t, 0.06);
    s.roarGain.gain.setTargetAtTime(ac.crashed ? 0 : (0.08 + ac.throttle * 0.28 + ab * 0.34) * sup, t, 0.06);
    const wl = clamp(ac.airspeed / 360, 0, 1);
    s.windFilter.frequency.setTargetAtTime(360 + wl * 1400 - ac.airbrakeDeploy * 240, t, 0.06);
    s.windGain.gain.setTargetAtTime(ac.crashed ? 0 : (wl * 0.20 + ac.airbrakeDeploy * wl * 0.14 + ac.buffet * 0.12), t, 0.05);
    s.warnTimer -= dt;
    if (!ac.crashed && s.warnTimer <= 0) {
      if (ac.stall && !ac.onGround) { playBeep(760, 0.08, 0.16, 'square'); s.warnTimer = 0.24; }
      else if (ac.lowAlt && !ac.onGround && ac.vsiFpm < -950) { playBeep(520, 0.12, 0.2, 'sawtooth'); s.warnTimer = 0.42; }
    }
  }

  return {
    isEnabled: () => s.enabled,
    toggle: () => { s.enabled = !s.enabled; init(); },
    init, playSonicBoom, playBeep, playTouchdown, update
  };
}
