import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import { RHO0, clamp } from './config.js';
import { atmosphere } from './atmosphere.js';

export function createHud(world) {
  const hudCanvas = document.getElementById('hud'), hudCtx = hudCanvas.getContext('2d');
  const panelCanvas = document.createElement('canvas'), panelCtx = panelCanvas.getContext('2d');
  const gOverlayEl = document.getElementById('gOverlay');
  let HUD_W = 0, HUD_H = 0, HUD_DPR = 1, hudDirty = true, lastHudKey = '', panelW = 136, panelH = 178;

  const _hfwd = new THREE.Vector3(), _hleft = new THREE.Vector3(), _hup = new THREE.Vector3();
  const _projV = new THREE.Vector3(), _retWorld = new THREE.Vector3();

  function resize() {
    HUD_DPR = Math.min(window.devicePixelRatio || 1, 2);
    HUD_W = window.innerWidth; HUD_H = window.innerHeight;
    hudCanvas.width = Math.round(HUD_W * HUD_DPR); hudCanvas.height = Math.round(HUD_H * HUD_DPR);
    hudCtx.setTransform(HUD_DPR, 0, 0, HUD_DPR, 0, 0);
    const narrow = HUD_W < 500; panelW = narrow ? 104 : 150; panelH = narrow ? 148 : 178;
    panelCanvas.width = Math.round(panelW * HUD_DPR); panelCanvas.height = Math.round(panelH * HUD_DPR);
    panelCtx.setTransform(HUD_DPR, 0, 0, HUD_DPR, 0, 0); hudDirty = true;
  }

  function rebuildPanel(spd, machTxt, alt, vsi, hdg, gTxt, rwyTxt, thr, fpsVal, avgMs, dprTxt, wrkState, vis, loaded, seed) {
    const ctx = panelCtx, narrow = HUD_W < 500, iw = panelW, ih = narrow ? 108 : 132, lh = narrow ? 13 : 15.5, tx = 7;
    let ty = 5;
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
    ctx.fillText(`C ${vis}/${loaded} ${wrkState}`, tx, sy + 3 + slh);
    ctx.fillText(`SU-33 #${seed}`, tx, sy + 3 + slh * 2);
  }

  function projectToHud(worldPos, camera) {
    _projV.copy(worldPos).project(camera);
    if (_projV.z > 1 || _projV.z < -1) return null;
    return { x: (_projV.x * 0.5 + 0.5) * HUD_W, y: (-_projV.y * 0.5 + 0.5) * HUD_H };
  }
  function draw(ac, input, director, camera, stats) {
    const ctx = hudCtx; ctx.clearRect(0, 0, HUD_W, HUD_H);
    _hfwd.set(0, 0, 1).applyQuaternion(ac.renderQuat);
    _hleft.set(1, 0, 0).applyQuaternion(ac.renderQuat);
    _hup.set(0, 1, 0).applyQuaternion(ac.renderQuat);

    const cs = world.getChunkStats(), seed = world.getSeed();
    const spd = Math.round(ac.airspeed * Math.sqrt(Math.max(0, atmosphere(ac.pos.y).rho / RHO0)) * 1.94384);
    const machTxt = ac.mach.toFixed(2);
    const alt = Math.round(ac.pos.y * 3.28084), vsi = Math.round(ac.vsiFpm / 10) * 10;
    const hdg = Math.round((Math.atan2(-_hfwd.x, _hfwd.z) * 57.2957795 + 360) % 360) % 360;
    const gTxt = ac.gForce.toFixed(1), thr = Math.round(ac.throttle * 100);
    const nr = world.nearestAirport(ac.pos.x, ac.pos.z), rwyTxt = `RWY ${(nr.dist / 1000).toFixed(1)}k`;
    const dprTxt = stats.dpr.toFixed(1), wrkState = cs.workerEnabled ? (cs.inFlight > 0 ? `Q${cs.inFlight}` : 'WK') : 'MT';

    const key = `${spd}|${machTxt}|${alt}|${vsi}|${hdg}|${gTxt}|${rwyTxt}|${thr}|${stats.fps}|${stats.avgMs}|${cs.visible}|${cs.loaded}|${dprTxt}|${wrkState}|${seed}`;
    if (hudDirty || key !== lastHudKey) {
      lastHudKey = key; hudDirty = false;
      rebuildPanel(spd, machTxt, alt, vsi, hdg, gTxt, rwyTxt, thr, stats.fps, stats.avgMs, dprTxt, wrkState, cs.visible, cs.loaded, seed);
    }
    const narrow = HUD_W < 500;
    ctx.drawImage(panelCanvas, 10, 10, panelW, panelH);

    // Artificial horizon
    const pitch = Math.asin(clamp(_hfwd.y, -1, 1)), roll = Math.atan2(_hleft.y, _hup.y);
    const cx = HUD_W * 0.5, attR = narrow ? 28 : 40, cy = 12 + attR;
    ctx.strokeStyle = '#0f0'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(cx, cy, attR, 0, Math.PI * 2); ctx.stroke();
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, attR - 2, 0, Math.PI * 2); ctx.clip();
    ctx.translate(cx, cy); ctx.rotate(-roll);
    const pitchScale = attR * 2.8, degPx = pitchScale * 0.01745329, hy = pitch * pitchScale;
    ctx.fillStyle = '#185490'; ctx.fillRect(-attR * 2, -attR * 2 + hy, attR * 4, attR * 2);
    ctx.fillStyle = '#5a3a1a'; ctx.fillRect(-attR * 2, hy, attR * 4, attR * 2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(-attR * 2, hy); ctx.lineTo(attR * 2, hy); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1;
    for (const p of [-30, -20, -10, 10, 20, 30]) {
      const y = hy - p * degPx; if (Math.abs(y) > attR) continue;
      const w = Math.abs(p) % 20 === 0 ? attR * 0.42 : attR * 0.24;
      ctx.beginPath(); ctx.moveTo(-w, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = '#0f0'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - attR * 0.55, cy); ctx.lineTo(cx - attR * 0.16, cy);
    ctx.moveTo(cx + attR * 0.16, cy); ctx.lineTo(cx + attR * 0.55, cy);
    ctx.moveTo(cx, cy - attR * 0.12); ctx.lineTo(cx, cy - attR * 0.26);
    ctx.stroke();

    const tags = [ac.easyMode ? 'EASY' : 'SIM', ac.gear ? 'GEAR' : '', ac.flapsIdx > 0 ? `F${ac.flapsIdx}` : '', ac.airbrake || ac.brakeHold ? 'BRK' : '', ac.throttle > 0.805 ? 'AB' : '', ac.buffet > 0.42 ? 'BUFFET' : ''].filter(Boolean).join('·');
    ctx.fillStyle = 'rgba(0,20,10,0.58)'; ctx.fillRect(cx - 52, cy + attR + 3, 104, 13);
    ctx.font = `bold ${narrow ? 8.5 : 10}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillStyle = ac.throttle > 0.805 ? '#ffaa55' : (ac.easyMode ? '#7dff9c' : '#ffcf70');
    ctx.fillText(tags, cx, cy + attR + 5);

    // Flight Path Marker
    let fpmPt = null;
    if (ac.airspeed > 15 && !ac.crashed) {
      _retWorld.copy(ac.renderPos).addScaledVector(ac.vel, 10);
      fpmPt = projectToHud(_retWorld, camera);
      if (fpmPt && fpmPt.x > 16 && fpmPt.x < HUD_W - 16 && fpmPt.y > 16 && fpmPt.y < HUD_H - 16) {
        ctx.strokeStyle = ac.stall ? '#ff5544' : 'rgba(90,255,140,0.88)'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(fpmPt.x, fpmPt.y, 7, 0, Math.PI * 2);
        ctx.moveTo(fpmPt.x - 14, fpmPt.y); ctx.lineTo(fpmPt.x - 7, fpmPt.y);
        ctx.moveTo(fpmPt.x + 7, fpmPt.y); ctx.lineTo(fpmPt.x + 14, fpmPt.y);
        ctx.moveTo(fpmPt.x, fpmPt.y - 7); ctx.lineTo(fpmPt.x, fpmPt.y - 12); ctx.stroke();
      }
    }

    // Easy-mode reticle
    if (ac.easyMode && !ac.crashed && !ac.onGround) {
      const cp = Math.cos(director.pitch);
      _retWorld.set(
        ac.renderPos.x - Math.sin(director.heading) * cp * 600,
        ac.renderPos.y + Math.sin(director.pitch) * 600,
        ac.renderPos.z + Math.cos(director.heading) * cp * 600
      );
      const tgt = projectToHud(_retWorld, camera);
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

    // Airport diamond marker
    if (nr.dist > 350) {
      _retWorld.set(nr.apt.x, nr.apt.elev + 8, nr.apt.z);
      const rp = projectToHud(_retWorld, camera);
      if (rp) {
        const rx = clamp(rp.x, 30, HUD_W - 30), ry = clamp(rp.y, 92, HUD_H - 135);
        ctx.strokeStyle = '#ffe066'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(rx, ry - 7); ctx.lineTo(rx + 7, ry); ctx.lineTo(rx, ry + 7); ctx.lineTo(rx - 7, ry); ctx.closePath(); ctx.stroke();
        ctx.fillStyle = '#ffe066'; ctx.font = 'bold 9px monospace'; ctx.textAlign = 'center';
        ctx.fillText(`${nr.apt.name} ${(nr.dist / 1000).toFixed(1)}k`, rx, ry + 9);
      }
    }

    // AoA & G-load tape
    if (!ac.onGround && ac.airspeed > 25) {
      const aoaDeg = ac.alpha * 57.2957795;
      const ix = HUD_W - (narrow ? 26 : 42), iy = HUD_H * 0.47;
      const scaleH = narrow ? 66 : 82, half = scaleH * 0.5;
      const aoaColor = Math.abs(aoaDeg) >= 18 ? '#ff5148' : Math.abs(aoaDeg) >= 13 ? '#ffb347' : '#78ff9d';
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

  function updatePapiLights(ac) {
    const th = [3.5, 3.17, 2.83, 2.5];
    for (const ps of world.getPapiSets()) {
      const a = ps.apt, distZ = (a.z - a.halfL + 210) - ac.pos.z;
      if (distZ < 10 || distZ > 3800 || Math.abs(ac.pos.x - a.x) > 1600) continue;
      const ang = Math.atan2(ac.pos.y - a.elev, distZ) * 57.2957795;
      for (let i = 0; i < 4; i++) ps.mats[i].color.setHex(ang > th[i] ? 0xffffff : 0xff2222);
    }
  }

  return { resize, markDirty: () => { hudDirty = true; }, draw, updatePapiLights };
}
