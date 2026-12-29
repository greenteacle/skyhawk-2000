import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import { IS_TOUCH, clamp, smoothstep } from './config.js';
import { atmosphere } from './atmosphere.js';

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

export function createAircraftVisuals(scene) {
  const aircraftGroup = new THREE.Group();
  scene.add(aircraftGroup);
  const matHull  = new THREE.MeshStandardMaterial({ color: 0x829caf, metalness: 0.42, roughness: 0.48 });
  const matCamo  = new THREE.MeshStandardMaterial({ color: 0x405f78, metalness: 0.34, roughness: 0.56 });
  const matTrim  = new THREE.MeshStandardMaterial({ color: 0xd9e3eb, metalness: 0.52, roughness: 0.38 });
  const matDark  = new THREE.MeshStandardMaterial({ color: 0x202a35, metalness: 0.58, roughness: 0.5 });
  const matGlass = new THREE.MeshPhysicalMaterial({ color: 0x5bb8dc, metalness: 0.18, roughness: 0.12, transparent: true, opacity: 0.58, clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide, depthWrite: false });
  const matTire  = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.94 });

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

  const canL = new THREE.Shape(); canL.moveTo(0.88, 4.45); canL.lineTo(2.45, 2.95); canL.lineTo(2.45, 2.35); canL.lineTo(0.88, 2.75); canL.closePath();
  const canR = new THREE.Shape(); canR.moveTo(-0.88, 4.45); canR.lineTo(-2.45, 2.95); canR.lineTo(-2.45, 2.35); canR.lineTo(-0.88, 2.75); canR.closePath();
  const stL = new THREE.Shape(); stL.moveTo(1.55, -3.6); stL.lineTo(4.6, -5.6); stL.lineTo(4.6, -6.55); stL.lineTo(1.55, -5.55); stL.closePath();
  const stR = new THREE.Shape(); stR.moveTo(-1.55, -3.6); stR.lineTo(-4.6, -5.6); stR.lineTo(-4.6, -6.55); stR.lineTo(-1.55, -5.55); stR.closePath();

  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([
    spine, foreBody, boomL, boomR, sting, stingBase,
    extrudeFlat(wingShape, 0.22, 0.18),
    extrudeFlat(canL, 0.12, 0.22), extrudeFlat(canR, 0.12, 0.22),
    extrudeFlat(stL, 0.14, 0.06), extrudeFlat(stR, 0.14, 0.06)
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
  const tailLight = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xeaf7ff }));
  tailLight.position.set(0, 0.2, -7.15);
  aircraftGroup.add(navRed, navGreen, tailLight);

  const airbrakePivot = new THREE.Group(); airbrakePivot.position.set(0, 0.77, 0.55);
  const abFlap = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.09, 2.05), matCamo); abFlap.position.set(0, 0, -1.02);
  airbrakePivot.add(abFlap); aircraftGroup.add(airbrakePivot);
  aircraftGroup.traverse(o => { if (o.isMesh || o.isInstancedMesh) { o.castShadow = !IS_TOUCH; o.receiveShadow = !IS_TOUCH; } });

  const gearGroup = new THREE.Group(); aircraftGroup.add(gearGroup);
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

  const shockRings = [];
  const rg = new THREE.RingGeometry(2.6, 4.0, 32);
  for (let i = 0; i < 3; i++) {
    const rm = new THREE.MeshBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(rg, rm); mesh.visible = false; scene.add(mesh);
    shockRings.push({ mesh, mat: rm, age: 99, active: false });
  }
  function spawnShockRing(pos, quat) {
    const sr = shockRings.find(r => !r.active) || shockRings[0];
    sr.active = true; sr.age = 0; sr.mesh.position.copy(pos); sr.mesh.quaternion.copy(quat); sr.mesh.scale.setScalar(1); sr.mesh.visible = true;
  }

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
  function updateTrails(dt, emit, intensity, ac) {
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

  const SMOKE_COUNT = 32;
  const _dummy = new THREE.Object3D();
  const smokeData = Array.from({ length: SMOKE_COUNT }, () => ({ active: false, age: 0, life: 1, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s: 1 }));
  const smokeMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.9, 6, 5),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.65, depthWrite: false }),
    SMOKE_COUNT
  );
  smokeMesh.frustumCulled = false; smokeMesh.visible = false;
  const wCol = new THREE.Color(0xffffff);
  for (let i = 0; i < SMOKE_COUNT; i++) {
    smokeMesh.setColorAt(i, wCol);
    _dummy.position.set(0, -9999, 0); _dummy.scale.setScalar(0.001); _dummy.updateMatrix();
    smokeMesh.setMatrixAt(i, _dummy.matrix);
  }
  smokeMesh.instanceColor.needsUpdate = true; smokeMesh.instanceMatrix.needsUpdate = true;
  scene.add(smokeMesh);
  const _smokeWhite = new THREE.Color(0xf2f6fa), _smokeDark = new THREE.Color(0x2a2a2e);
  let smokeCursor = 0, smokeWasActive = false;

  function spawnSmoke(x, y, z, scale = 1.4, dark = false) {
    const idx = smokeCursor; smokeCursor = (smokeCursor + 1) % SMOKE_COUNT;
    const s = smokeData[idx];
    s.active = true; s.age = 0; s.life = dark ? 2.2 : 0.85;
    s.x = x; s.y = y; s.z = z; s.vx = (Math.random() - 0.5) * 4; s.vy = 1.2 + Math.random() * 2.5; s.vz = (Math.random() - 0.5) * 4; s.s = scale;
    smokeMesh.setColorAt(idx, dark ? _smokeDark : _smokeWhite); smokeMesh.instanceColor.needsUpdate = true;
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

  function syncMenuPose(ac, tNow) {
    aircraftGroup.position.copy(ac.renderPos); aircraftGroup.quaternion.copy(ac.renderQuat);
    gearGroup.visible = true; gearGroup.scale.y = 1; airbrakePivot.rotation.x = 0;
    abUniforms.uTime.value = tNow; abUniforms.uPower.value = 0.25; abUniforms.uAB.value = 0;
    abPlumeL.scale.set(0.75, 0.75, 0.35); abPlumeR.scale.set(0.75, 0.75, 0.35);
    abPlumeL.visible = abPlumeR.visible = true; vaporCone.visible = false;
  }

  function updateVisuals(ac, dt, tNow) {
    aircraftGroup.position.copy(ac.renderPos); aircraftGroup.quaternion.copy(ac.renderQuat);
    gearGroup.visible = ac.gearDeploy > 0.02; gearGroup.scale.y = Math.max(0.01, ac.gearDeploy);
    airbrakePivot.rotation.x = ac.airbrakeDeploy * 0.92;

    abUniforms.uTime.value = tNow;
    abUniforms.uPower.value = ac.crashed ? 0 : clamp(ac.engineSpool * 1.15, 0, 1);
    abUniforms.uAB.value = ac.engineSpool > 0.80 ? (ac.engineSpool - 0.80) / 0.20 : 0;
    const abZ = 0.55 + ac.throttle * 0.72 + abUniforms.uAB.value * 1.45;
    const abXY = 0.88 + abUniforms.uAB.value * 0.34;
    abPlumeL.scale.set(abXY, abXY, abZ); abPlumeR.scale.set(abXY, abXY, abZ);
    abPlumeL.visible = abPlumeR.visible = !ac.crashed && ac.throttle > 0.06;

    const vBand = Math.exp(-Math.pow((ac.mach - 0.995) / 0.05, 2));
    const vVis = vBand > 0.08 && !ac.crashed && ac.pos.y < 11500;
    vaporCone.visible = vVis;
    if (vVis) {
      vaporUniforms.uTime.value = tNow;
      vaporUniforms.uAlpha.value = vBand * (1 - ac.pos.y / 14000);
      vaporCone.scale.setScalar(0.95 + 0.12 * Math.sin(tNow * 24));
    }

    for (const sr of shockRings) {
      if (!sr.active) continue; sr.age += dt;
      if (sr.age > 0.9) { sr.active = false; sr.mesh.visible = false; }
      else { const p = sr.age / 0.9; sr.mesh.scale.setScalar(1 + p * 34); sr.mat.opacity = (1 - p) * (1 - p) * 0.65; }
    }

    const trailAtm = atmosphere(ac.pos.y);
    const gCond = smoothstep(2.6, 5.8, ac.gForce) * smoothstep(65, 125, ac.airspeed);
    const aoaCond = smoothstep(10, 19, Math.abs(ac.alpha * 57.2958)) * smoothstep(55, 105, ac.airspeed);
    const coldAir = clamp((263 - trailAtm.T) / 24, 0, 1);
    const contrail = smoothstep(7200, 10500, ac.pos.y) * coldAir * smoothstep(115, 190, ac.airspeed);
    const trailStrength = Math.max(gCond * 0.68, aoaCond * 0.52, contrail * 0.58);
    updateTrails(dt, !ac.crashed && !ac.onGround && trailStrength > 0.055, clamp(trailStrength, 0.08, 0.72), ac);
    updateSmoke(dt);
  }

  return {
    syncGearMesh: ac => { gearGroup.visible = ac.gearDeploy > 0.02; gearGroup.scale.y = Math.max(0.01, ac.gearDeploy); },
    syncMenuPose, spawnShockRing, resetTrails, spawnSmoke, updateVisuals
  };
}
