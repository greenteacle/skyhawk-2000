import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import { GRAV, RHO0, IS_TOUCH, clamp, smoothstep } from './config.js';
import { atmosphere } from './atmosphere.js';

// ============================================================
//  PIXEL-ART TEXTURE GENERATOR (NearestFilter = tajam tanpa blur)
// ============================================================
function createPixelTex(w, h, draw, clampEdge = false) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = true;
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = IS_TOUCH ? 2 : 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = clampEdge ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clampEdge ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function px(g, x, y, w, h, col) {
  g.fillStyle = col;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function drawPixelStar(g, cx, cy, r, fill, edge) {
  const draw = (rad, col) => {
    g.fillStyle = col;
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        // Siluet bintang pixel sederhana namun tajam
        const ax = Math.abs(dx), ay = Math.abs(dy);
        const core = (ax + ay <= Math.ceil(rad * 0.65));
        const armV = (dx === 0 && dy <= rad * 0.65 && dy >= -rad) || (ax <= 1 && dy >= -rad * 0.6 && dy <= rad * 0.25);
        const armH = (dy === -1 || dy === 0) && ax <= rad;
        const legs = (dy > 0 && ay <= rad && Math.abs(ax - dy * 0.75) <= 1.1);
        if (core || armV || armH || legs) g.fillRect(cx + dx, cy + dy, 1, 1);
      }
    }
  };
  draw(r + 1, edge);
  draw(r, fill);
}

function buildFlankerTextures() {
  // 1) Fuselage / hull splinter camo (64x64)
  const hullTex = createPixelTex(64, 64, (g, w, h) => {
    px(g, 0, 0, w, h, '#89a7bb');
    // Pola splinter biru-abu khas Su-33
    const patches = [
      [[0, 0], [28, 0], [18, 26], [0, 30]],
      [[38, 10], [64, 0], [64, 34], [32, 38]],
      [[8, 42], [44, 34], [52, 64], [0, 64]]
    ];
    const cols = ['#567791', '#426079', '#6e90a8'];
    patches.forEach((pts, i) => {
      g.fillStyle = cols[i];
      g.beginPath();
      pts.forEach(([x, y], k) => k === 0 ? g.moveTo(x, y) : g.lineTo(x, y));
      g.closePath(); g.fill();
    });
    // Dithering halus retro
    for (let y = 0; y < h; y += 2) {
      for (let x = (y % 4 === 0 ? 0 : 1); x < w; x += 6) {
        if ((x * 7 + y * 13) % 5 === 0) px(g, x, y, 1, 1, 'rgba(255,255,255,0.08)');
        if ((x * 11 + y * 5) % 7 === 0) px(g, x, y, 1, 1, 'rgba(12,24,36,0.12)');
      }
    }
    // Garis panel & paku keling
    for (const py of [16, 32, 48]) {
      px(g, 0, py, w, 1, '#263847');
      px(g, 0, py + 1, w, 1, 'rgba(230,245,255,0.18)');
    }
    for (const pxx of [16, 32, 48]) px(g, pxx, 0, 1, h, 'rgba(28,42,54,0.65)');
    for (let x = 4; x < w; x += 8) {
      px(g, x, 14, 1, 1, '#1d2d3b');
      px(g, x, 30, 1, 1, '#1d2d3b');
      px(g, x, 46, 1, 1, '#1d2d3b');
    }
  });

  // 2) Wing / stab top-down texture (64x64)
  // u=0 root -> u=1 tip | v=0 (y=63) trailing -> v=1 (y=0) leading edge
  const wingTex = createPixelTex(64, 64, (g, w, h) => {
    px(g, 0, 0, w, h, '#89a7bb');
    // Splinter camo
    g.fillStyle = '#4d6f89';
    g.beginPath(); g.moveTo(0, 6); g.lineTo(36, 0); g.lineTo(28, 36); g.lineTo(0, 44); g.closePath(); g.fill();
    g.fillStyle = '#3b5870';
    g.beginPath(); g.moveTo(30, 26); g.lineTo(64, 18); g.lineTo(64, 52); g.lineTo(24, 56); g.closePath(); g.fill();
    // Leading edge dielectric strip (y=0..4)
    px(g, 0, 0, w, 3, '#b8cbd8');
    px(g, 0, 3, w, 1, '#263847');
    // Garis hinge slat & flaperon trailing edge
    px(g, 0, 9, w, 1, '#233341');
    px(g, 0, 50, w, 1, '#233341');
    for (let x = 8; x < w; x += 12) px(g, x, 50, 1, 14, '#233341');
    // Garis panel & tip trim
    for (const pxx of [16, 32, 48]) px(g, pxx, 4, 1, 46, 'rgba(26,40,52,0.55)');
    px(g, 58, 0, 6, h, '#e3edf5');
    px(g, 58, 0, 1, h, '#233341');
    // Bintang merah naval di sayap luar
    drawPixelStar(g, 42, 30, 6, '#e03535', '#f5f7fa');
  }, true);

  // 3) Vertical stabilizer fin texture (32x32)
  // u=0 (x=0) trailing/rudder -> u=1 (x=31) leading | v=1 (y=0) top -> v=0 (y=31) base
  const finTex = createPixelTex(32, 32, (g, w, h) => {
    px(g, 0, 0, w, h, '#6f8fa6');
    // Splinter tengah
    g.fillStyle = '#3f5d76';
    g.beginPath(); g.moveTo(0, 14); g.lineTo(20, 6); g.lineTo(32, 18); g.lineTo(32, 32); g.lineTo(0, 32); g.closePath(); g.fill();
    // Cap putih-abu atas
    px(g, 0, 0, w, 5, '#dce6ee');
    px(g, 0, 5, w, 1, '#233341');
    // Garis rudder di tepi belakang
    px(g, 6, 6, 1, 26, '#1f2e3b');
    // Garis panel horizontal
    px(g, 0, 19, w, 1, 'rgba(25,38,50,0.65)');
    // Bintang merah & strip taktis
    drawPixelStar(g, 16, 14, 4, '#e03535', '#f5f7fa');
    px(g, 20, 23, 8, 5, '#f2c14e');
    px(g, 21, 24, 6, 3, '#1f2d3b');
    px(g, 22, 24, 1, 3, '#f2c14e');
    px(g, 25, 24, 1, 3, '#f2c14e');
  }, true);

  // 4) Nozzle / intake dark titanium pixel metal (32x32)
  const metalTex = createPixelTex(32, 32, (g, w, h) => {
    px(g, 0, 0, w, h, '#28323d');
    for (let x = 0; x < w; x += 4) px(g, x, 0, 2, h, '#1d252e');
    px(g, 0, 8, w, 2, '#3d4c5c');
    px(g, 0, 16, w, 2, '#4a4354'); // efek panas titanium kebiruan
    px(g, 0, 24, w, 2, '#161b22');
    for (let x = 0; x < w; x += 4) px(g, x, 28, 2, 4, '#5e4b45');
  });

  // 5) Radome putih-abu retro (16x16)
  const radomeTex = createPixelTex(16, 16, (g, w, h) => {
    px(g, 0, 0, w, h, '#d7e2ea');
    px(g, 0, 13, w, 3, '#9db2c2');
    px(g, 0, 12, w, 1, '#314455');
    for (let x = 1; x < w; x += 4) px(g, x, 10, 1, 1, '#688093');
  });

  // 6) Cockpit glass pixel-art (32x32)
  const cockpitTex = createPixelTex(32, 32, (g, w, h) => {
    px(g, 0, 0, w, h, '#3da8d4');
    px(g, 0, 0, w, 10, '#62c9ef');
    // Kilau diagonal pixel
    for (let i = 0; i < 16; i++) px(g, 4 + i, 2 + i, 2, 2, '#b9f0ff');
    // Frame kanopi
    px(g, 0, 0, w, 2, '#1d2732');
    px(g, 0, 14, w, 2, '#1d2732');
    px(g, 0, 30, w, 2, '#1d2732');
    px(g, 15, 0, 2, h, '#1d2732');
  }, true);

  return { hullTex, wingTex, finTex, metalTex, radomeTex, cockpitTex };
}

// ============================================================
//  UV & GEOMETRY HELPERS (mempertahankan UV saat di-merge!)
// ============================================================
function applyPlanarUV(geo, mode, minU, maxU, minV, maxV) {
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  const du = Math.max(1e-5, maxU - minU);
  const dv = Math.max(1e-5, maxV - minV);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let u = 0, v = 0;
    if (mode === 'wing') { u = (Math.abs(x) - minU) / du; v = (z - minV) / dv; }
    else if (mode === 'xz') { u = (x - minU) / du; v = (z - minV) / dv; }
    else if (mode === 'zy') { u = (z - minU) / du; v = (y - minV) / dv; }
    uv[i * 2] = clamp(u, 0, 1);
    uv[i * 2 + 1] = clamp(v, 0, 1);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

function scaleUV(geo, su, sv) {
  const uv = geo.attributes.uv;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  uv.needsUpdate = true;
  return geo;
}

function mergeNonIndexed(geoms) {
  const conv = geoms.map(g => { if (!g.attributes.normal) g.computeVertexNormals(); return g.index ? g.toNonIndexed() : g; });
  let total = 0;
  for (const g of conv) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const norm = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  let offP = 0, offU = 0;
  for (const g of conv) {
    pos.set(g.attributes.position.array, offP);
    norm.set(g.attributes.normal.array, offP);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, offU);
    offP += g.attributes.position.array.length;
    offU += g.attributes.position.count * 2;
    g.dispose();
  }
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  m.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  m.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return m;
}

function extrudeFlat(shape, thickness, yOff) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.022, bevelSegments: 2 });
  g.rotateX(Math.PI / 2); g.translate(0, yOff, 0); g.computeVertexNormals(); return g;
}

function makeWingVaporGeo(side, liftOffset=0, widthScale=1) {
  const segU=8,segV=10,verts=[],uvs=[],idx=[];
  for(let iv=0;iv<=segV;iv++)for(let iu=0;iu<=segU;iu++){const v=iv/segV,u=iu/segU,x=side*(0.95+u*5.35*widthScale),z0=3.25-u*4.35,z1=-3.95-u*0.55,z=z0+(z1-z0)*v,y=0.25+liftOffset+Math.sin(v*Math.PI)*(0.42-u*0.16)+v*0.14;verts.push(x,y,z);uvs.push(u,v);}
  const stride=segU+1;for(let iv=0;iv<segV;iv++)for(let iu=0;iu<segU;iu++){const a=iv*stride+iu,b=a+1,c=a+stride,d=c+1;idx.push(a,c,b,b,c,d);}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));g.setIndex(idx);g.computeVertexNormals();return g;
}

// ============================================================
//  LOW-POLY PIXEL-ART SU-33 FLANKER-D
// ============================================================
export function createAircraftVisuals(scene) {
  const aircraftGroup = new THREE.Group();
  scene.add(aircraftGroup);

  const tex = buildFlankerTextures();
  const matHull  = new THREE.MeshStandardMaterial({ map: tex.hullTex, flatShading: false, metalness: 0.22, roughness: 0.78 });
  const matWing  = new THREE.MeshStandardMaterial({ map: tex.wingTex, flatShading: false, metalness: 0.22, roughness: 0.76 });
  const matFin   = new THREE.MeshStandardMaterial({ map: tex.finTex, flatShading: false, metalness: 0.20, roughness: 0.78 });
  const matTrim  = new THREE.MeshStandardMaterial({ map: tex.radomeTex, flatShading: false, metalness: 0.18, roughness: 0.65 });
  const matDark  = new THREE.MeshStandardMaterial({ map: tex.metalTex, flatShading: false, metalness: 0.55, roughness: 0.55 });
  const matGlass = new THREE.MeshStandardMaterial({ map: tex.cockpitTex, flatShading: false, metalness: 0.25, roughness: 0.25, transparent: true, opacity: 0.82, side: THREE.DoubleSide });
  const matTire  = new THREE.MeshStandardMaterial({ color: 0x16191e, flatShading: false, roughness: 0.96 });

  // Fuselage low-poly (segmen rendah = tegas)
  const spine = scaleUV(new THREE.BoxGeometry(1.15, 0.72, 7.6), 0.35, 1.2); spine.translate(0, 0.34, 1.0);
  const foreBody = scaleUV(new THREE.CylinderGeometry(0.46, 0.62, 3.2, 6), 1.0, 0.8); foreBody.rotateX(Math.PI / 2); foreBody.translate(0, 0.16, 4.9);
  const boomL = scaleUV(new THREE.BoxGeometry(1.15, 0.78, 7.6), 0.35, 1.2); boomL.translate(1.26, -0.08, -1.65);
  const boomR = scaleUV(new THREE.BoxGeometry(1.15, 0.78, 7.6), 0.35, 1.2); boomR.translate(-1.26, -0.08, -1.65);
  const sting = new THREE.ConeGeometry(0.36, 3.4, 6); sting.rotateX(-Math.PI / 2); sting.translate(0, 0.08, -5.65);
  const stingBase = scaleUV(new THREE.BoxGeometry(0.86, 0.48, 3.2), 0.3, 0.5); stingBase.translate(0, 0.08, -3.2);
  const camoSpine = scaleUV(new THREE.BoxGeometry(0.95, 0.25, 3.6), 0.3, 0.6); camoSpine.translate(0, 0.64, -0.6);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([spine, foreBody, boomL, boomR, sting, stingBase, camoSpine]), matHull));

  // Sayap, canard, dan elevator dengan planar mirrored UV
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0.85, 3.8); wingShape.lineTo(1.75, 2.0); wingShape.lineTo(7.15, -1.75);
  wingShape.lineTo(7.15, -3.05); wingShape.lineTo(1.75, -2.55); wingShape.lineTo(-1.75, -2.55);
  wingShape.lineTo(-7.15, -3.05); wingShape.lineTo(-7.15, -1.75); wingShape.lineTo(-1.75, 2.0);
  wingShape.lineTo(-0.85, 3.8); wingShape.closePath();
  const wingGeo = applyPlanarUV(extrudeFlat(wingShape, 0.22, 0.18), 'wing', 0, 7.15, -3.05, 3.8);

  const canL = new THREE.Shape(); canL.moveTo(0.88, 4.45); canL.lineTo(2.45, 2.95); canL.lineTo(2.45, 2.35); canL.lineTo(0.88, 2.75); canL.closePath();
  const canR = new THREE.Shape(); canR.moveTo(-0.88, 4.45); canR.lineTo(-2.45, 2.95); canR.lineTo(-2.45, 2.35); canR.lineTo(-0.88, 2.75); canR.closePath();
  const stL = new THREE.Shape(); stL.moveTo(1.55, -3.6); stL.lineTo(4.6, -5.6); stL.lineTo(4.6, -6.55); stL.lineTo(1.55, -5.55); stL.closePath();
  const stR = new THREE.Shape(); stR.moveTo(-1.55, -3.6); stR.lineTo(-4.6, -5.6); stR.lineTo(-4.6, -6.55); stR.lineTo(-1.55, -5.55); stR.closePath();

  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([
    wingGeo,
    applyPlanarUV(extrudeFlat(canL, 0.12, 0.22), 'wing', 0.88, 2.45, 2.35, 4.45),
    applyPlanarUV(extrudeFlat(canR, 0.12, 0.22), 'wing', 0.88, 2.45, 2.35, 4.45),
    applyPlanarUV(extrudeFlat(stL, 0.14, 0.06), 'wing', 1.55, 4.6, -6.55, -3.6),
    applyPlanarUV(extrudeFlat(stR, 0.14, 0.06), 'wing', 1.55, 4.6, -6.55, -3.6)
  ]), matWing));

  // Sirip ekor kembar dengan tekstur bintang merah & bort number
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0); finShape.lineTo(2.75, 0); finShape.lineTo(3.15, 2.65); finShape.lineTo(1.35, 2.65); finShape.closePath();
  const finL = new THREE.ExtrudeGeometry(finShape, { depth: 0.16, bevelEnabled: false }); finL.rotateY(Math.PI / 2); finL.translate(1.48, 0.26, -2.55);
  const finR = new THREE.ExtrudeGeometry(finShape, { depth: 0.16, bevelEnabled: false }); finR.rotateY(Math.PI / 2); finR.translate(-1.64, 0.26, -2.55);
  applyPlanarUV(finL, 'zy', -5.70, -2.55, 0.26, 2.91);
  applyPlanarUV(finR, 'zy', -5.70, -2.55, 0.26, 2.91);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([finL, finR]), matFin));

  // Radome, belly trim & pitot
  const radome = new THREE.ConeGeometry(0.46, 3.1, 6); radome.rotateX(Math.PI / 2); radome.translate(0, 0.08, 7.95);
  const pitot = new THREE.CylinderGeometry(0.025, 0.045, 0.9, 4); pitot.rotateX(Math.PI / 2); pitot.translate(0, 0.08, 9.75);
  const belly = new THREE.BoxGeometry(1.4, 0.22, 6.2); belly.translate(0, -0.45, 0.8);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([radome, pitot, belly]), matTrim));

  // Intake, nozzle titanium 8-sisi, rail & pylon
  const intL = new THREE.BoxGeometry(1.02, 0.72, 2.9); intL.translate(1.22, -0.42, 2.45);
  const intR = new THREE.BoxGeometry(1.02, 0.72, 2.9); intR.translate(-1.22, -0.42, 2.45);
  const nozL = new THREE.CylinderGeometry(0.48, 0.42, 1.5, 8); nozL.rotateX(Math.PI / 2); nozL.translate(1.26, -0.08, -5.85);
  const nozR = new THREE.CylinderGeometry(0.48, 0.42, 1.5, 8); nozR.rotateX(Math.PI / 2); nozR.translate(-1.26, -0.08, -5.85);
  const railL = new THREE.BoxGeometry(0.18, 0.18, 2.4); railL.translate(7.24, 0.08, -2.35);
  const railR = new THREE.BoxGeometry(0.18, 0.18, 2.4); railR.translate(-7.24, 0.08, -2.35);
  const pylL = new THREE.BoxGeometry(0.16, 0.28, 1.9); pylL.translate(4.1, -0.18, -1.65);
  const pylR = new THREE.BoxGeometry(0.16, 0.28, 1.9); pylR.translate(-4.1, -0.18, -1.65);
  aircraftGroup.add(new THREE.Mesh(mergeNonIndexed([intL, intR, nozL, nozR, railL, railR, pylL, pylR]), matDark));

  // Kanopi low-poly 8-sisi bertekstur pixel
  const cockGeo = new THREE.SphereGeometry(0.54, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  const cock = new THREE.Mesh(cockGeo, matGlass);
  cock.position.set(0, 0.56, 3.65); cock.scale.set(0.92, 0.78, 2.75);
  aircraftGroup.add(cock);

  // Lampu navigasi kotak pixel retro (+X=merah kiri, -X=hijau kanan)
  const navGeo = new THREE.BoxGeometry(0.20, 0.16, 0.26);
  const navRed = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0xff3344 }));
  const navGreen = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0x42ff9a }));
  navRed.position.set(7.05, 0.14, -2.55); navGreen.position.set(-7.05, 0.14, -2.55);
  const tailLight = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.16), new THREE.MeshBasicMaterial({ color: 0xeaf7ff }));
  tailLight.position.set(0, 0.2, -7.15);
  aircraftGroup.add(navRed, navGreen, tailLight);

  // Airbrake punggung
  const airbrakePivot = new THREE.Group(); airbrakePivot.position.set(0, 0.77, 0.55);
  const abFlap = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.09, 2.05), matWing);
  abFlap.position.set(0, 0, -1.02);
  airbrakePivot.add(abFlap); aircraftGroup.add(airbrakePivot);
  aircraftGroup.traverse(o => { if (o.isMesh || o.isInstancedMesh) { o.castShadow = !IS_TOUCH; o.receiveShadow = !IS_TOUCH; } });

  // Landing gear low-poly chunky
  const gearGroup = new THREE.Group(); aircraftGroup.add(gearGroup);
  const struts = [], wheels = [];
  const noseLeg = new THREE.BoxGeometry(0.14, 1.65, 0.14); noseLeg.translate(0, -0.9, 4.15); struts.push(noseLeg);
  const nW1 = new THREE.CylinderGeometry(0.32, 0.32, 0.16, 8); nW1.rotateZ(Math.PI / 2); nW1.translate(0.22, -1.7, 4.15); wheels.push(nW1);
  const nW2 = new THREE.CylinderGeometry(0.32, 0.32, 0.16, 8); nW2.rotateZ(Math.PI / 2); nW2.translate(-0.22, -1.7, 4.15); wheels.push(nW2);
  for (const gx of [2.15, -2.15]) {
    const leg = new THREE.BoxGeometry(0.18, 1.65, 0.18); leg.translate(gx, -0.82, -0.55); struts.push(leg);
    const w = new THREE.CylinderGeometry(0.42, 0.42, 0.28, 8); w.rotateZ(Math.PI / 2); w.translate(gx, -1.60, -0.55); wheels.push(w);
  }
  gearGroup.add(new THREE.Mesh(mergeNonIndexed(struts), matDark));
  gearGroup.add(new THREE.Mesh(mergeNonIndexed(wheels), matTire));

  // Afterburner low-poly 8-sisi dengan banding pixel bertingkat
  const abUniforms = { uTime: { value: 0 }, uPower: { value: 0 }, uAB: { value: 0 } };
  const abMat = new THREE.ShaderMaterial({
    uniforms: abUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform float uTime; uniform float uPower; uniform float uAB; varying vec2 vUv;
      void main(){
        float len = floor(vUv.y * 8.0) / 8.0; // quantized pixel-art bands!
        float flicker = 0.85 + 0.15 * step(0.0, sin(uTime * 36.0 + len * 16.0));
        float diamond = step(0.65, fract(len * 4.0 - uTime * 8.0)) * uAB;
        vec3 dryCol = vec3(1.0, 0.56, 0.14);
        vec3 abCol = len < 0.35 ? vec3(0.68, 0.90, 1.0) : (len < 0.7 ? vec3(0.38, 0.68, 1.0) : vec3(1.0, 0.54, 0.14));
        vec3 col = mix(dryCol, abCol, uAB) * (1.0 + diamond * 0.7);
        float alpha = (1.0 - len) * uPower * flicker * (0.55 + 0.45 * uAB);
        if (alpha < 0.05) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `
  });
  const abConeGeo = new THREE.ConeGeometry(0.42, 4.4, 8, 1, true); abConeGeo.rotateX(-Math.PI / 2); abConeGeo.translate(0, 0, -2.2);
  const abPlumeL = new THREE.Mesh(abConeGeo, abMat); abPlumeL.position.set(1.26, -0.08, -6.5); aircraftGroup.add(abPlumeL);
  const abPlumeR = new THREE.Mesh(abConeGeo, abMat); abPlumeR.position.set(-1.26, -0.08, -6.5); aircraftGroup.add(abPlumeR);

  // Layered over-wing condensation vapor (LERX to trailing edge).
  const wingVaporUniforms={uTime:{value:0},uAlpha:{value:0}};
  const wingVaporMat=new THREE.ShaderMaterial({uniforms:wingVaporUniforms,transparent:true,depthWrite:false,side:THREE.DoubleSide,
    vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader:`uniform float uTime;uniform float uAlpha;varying vec2 vUv;void main(){float u=vUv.x,v=vUv.y;float sf=smoothstep(0.0,0.22,u)*smoothstep(1.0,0.35,u);float cf=smoothstep(0.0,0.24,v)*pow(smoothstep(1.0,0.28,v),1.35);float flow=v*9.0-uTime*7.5;float n1=0.55+0.45*sin(u*18.0+sin(flow*0.7)*1.4);float n2=0.60+0.40*sin(flow*1.9+u*27.0);float d=mix(1.0,0.45,u)*sf*cf*mix(0.55,1.0,n1*n2);float a=d*uAlpha;if(a<0.012)discard;gl_FragColor=vec4(mix(vec3(0.86,0.93,1.0),vec3(1.0),d),a);}`});
  const wingVaporGroup=new THREE.Group();
  wingVaporGroup.add(new THREE.Mesh(makeWingVaporGeo(1),wingVaporMat),new THREE.Mesh(makeWingVaporGeo(-1),wingVaporMat));
  wingVaporGroup.add(new THREE.Mesh(makeWingVaporGeo(1,0.22,0.82),wingVaporMat),new THREE.Mesh(makeWingVaporGeo(-1,0.22,0.82),wingVaporMat));
  wingVaporGroup.renderOrder=8;wingVaporGroup.visible=false;aircraftGroup.add(wingVaporGroup);let wingVaporLevel=0;

  // Vapor cone low-poly 10-sisi
  const vaporUniforms = { uTime: { value: 0 }, uAlpha: { value: 0 } };
  const vaporGeo = new THREE.ConeGeometry(7.2, 8.8, 12, 1, true); vaporGeo.rotateX(Math.PI / 2);
  const vaporCone = new THREE.Mesh(vaporGeo, new THREE.ShaderMaterial({
    uniforms: vaporUniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos; void main(){ vUv = uv; vNormalV = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewPos = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `
      uniform float uTime; uniform float uAlpha; varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos;
      void main(){
        float fres = 1.0 - abs(dot(normalize(vNormalV), normalize(vViewPos)));
        float qv = floor(vUv.y * 8.0) / 8.0;
        float edgeFade = smoothstep(0.0, 0.25, qv) * smoothstep(1.0, 0.35, qv);
        float a = pow(fres, 0.65) * edgeFade * uAlpha;
        if (a < 0.05) discard;
        gl_FragColor = vec4(0.92, 0.96, 1.0, floor(a * 5.0) / 5.0 * 0.78);
      }
    `
  }));
  vaporCone.position.set(0, 0.1, -1.8); vaporCone.visible = false; aircraftGroup.add(vaporCone);

  // Shockwave rings low-poly
  const shockRings = [];
  const rg = new THREE.RingGeometry(2.6, 4.0, 12);
  for (let i = 0; i < 3; i++) {
    const rm = new THREE.MeshBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(rg, rm); mesh.visible = false; scene.add(mesh);
    shockRings.push({ mesh, mat: rm, age: 99, active: false });
  }
  function spawnShockRing(pos, quat) {
    const sr = shockRings.find(r => !r.active) || shockRings[0];
    sr.active = true; sr.age = 0; sr.mesh.position.copy(pos); sr.mesh.quaternion.copy(quat); sr.mesh.scale.setScalar(1); sr.mesh.visible = true;
  }

  // Wide tapered wingtip vortex ribbons.
  const TRAIL_PTS=36;
  const ribbonMatL=new THREE.ShaderMaterial({uniforms:{uOpacity:{value:0}},transparent:true,depthWrite:false,side:THREE.DoubleSide,
    vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader:`uniform float uOpacity;varying vec2 vUv;void main(){float a=sin(vUv.x*3.14159265)*smoothstep(0.0,0.06,vUv.y)*pow(1.0-vUv.y,1.5)*uOpacity;if(a<0.01)discard;gl_FragColor=vec4(0.94,0.98,1.0,a);}`});
  const ribbonMatR=ribbonMatL.clone();
  function createRibbon(mat){const geo=new THREE.BufferGeometry(),pos=new Float32Array(TRAIL_PTS*6),uv=new Float32Array(TRAIL_PTS*4),idx=new Uint16Array((TRAIL_PTS-1)*6);for(let i=0;i<TRAIL_PTS;i++){const v=i/(TRAIL_PTS-1);uv[i*4]=0;uv[i*4+1]=v;uv[i*4+2]=1;uv[i*4+3]=v;}for(let i=0;i<TRAIL_PTS-1;i++){const a=i*2,b=a+1,c=a+2,d=a+3,o=i*6;idx[o]=a;idx[o+1]=c;idx[o+2]=b;idx[o+3]=b;idx[o+4]=c;idx[o+5]=d;}geo.setAttribute('position',new THREE.BufferAttribute(pos,3));geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));geo.setIndex(new THREE.BufferAttribute(idx,1));const mesh=new THREE.Mesh(geo,mat);mesh.frustumCulled=false;mesh.visible=false;mesh.renderOrder=9;scene.add(mesh);return{mesh,geo,mat,pos,cx:new Float32Array(TRAIL_PTS),cy:new Float32Array(TRAIL_PTS),cz:new Float32Array(TRAIL_PTS),sx:new Float32Array(TRAIL_PTS),sy:new Float32Array(TRAIL_PTS),sz:new Float32Array(TRAIL_PTS),filled:0};}
  const trailL=createRibbon(ribbonMatL),trailR=createRibbon(ribbonMatR);
  function resetTrails(pos){for(const t of [trailL,trailR]){for(let i=0;i<TRAIL_PTS;i++){t.cx[i]=pos.x;t.cy[i]=pos.y;t.cz[i]=pos.z;t.sx[i]=1;t.sy[i]=0;t.sz[i]=0;const o=i*6;t.pos[o]=t.pos[o+3]=pos.x;t.pos[o+1]=t.pos[o+4]=pos.y;t.pos[o+2]=t.pos[o+5]=pos.z;}t.filled=0;t.mat.uniforms.uOpacity.value=0;t.geo.attributes.position.needsUpdate=true;t.mesh.visible=false;}wingVaporLevel=0;wingVaporGroup.visible=false;}
  const _tipL=new THREE.Vector3(),_tipR=new THREE.Vector3(),_sideAxis=new THREE.Vector3();let trailTimer=0;
  function updateTrails(dt,emit,intensity,ac){trailTimer+=dt;if(trailTimer<0.025)return;trailTimer=0;if(!emit){for(const t of [trailL,trailR]){t.mat.uniforms.uOpacity.value*=0.88;if(t.mat.uniforms.uOpacity.value<0.015){t.mesh.visible=false;t.filled=0;}}return;}
    _tipL.set(7.24,0.08,-3.45).applyQuaternion(ac.renderQuat).add(ac.renderPos);_tipR.set(-7.24,0.08,-3.45).applyQuaternion(ac.renderQuat).add(ac.renderPos);_sideAxis.set(1,0,0).applyQuaternion(ac.renderQuat).normalize();
    for(const [t,p] of [[trailL,_tipL],[trailR,_tipR]]){if(t.filled===0){for(let i=0;i<TRAIL_PTS;i++){t.cx[i]=p.x;t.cy[i]=p.y;t.cz[i]=p.z;t.sx[i]=_sideAxis.x;t.sy[i]=_sideAxis.y;t.sz[i]=_sideAxis.z;}t.filled=1;}else{for(const a of [t.cx,t.cy,t.cz,t.sx,t.sy,t.sz])a.copyWithin(1,0,TRAIL_PTS-1);t.cx[0]=p.x;t.cy[0]=p.y;t.cz[0]=p.z;t.sx[0]=_sideAxis.x;t.sy[0]=_sideAxis.y;t.sz[0]=_sideAxis.z;}for(let i=0;i<TRAIL_PTS;i++){const f=i/(TRAIL_PTS-1),w=(0.14+Math.sin(f*Math.PI*0.85)*0.52)*(0.65+intensity*0.7),o=i*6;t.pos[o]=t.cx[i]-t.sx[i]*w;t.pos[o+1]=t.cy[i]-t.sy[i]*w;t.pos[o+2]=t.cz[i]-t.sz[i]*w;t.pos[o+3]=t.cx[i]+t.sx[i]*w;t.pos[o+4]=t.cy[i]+t.sy[i]*w;t.pos[o+5]=t.cz[i]+t.sz[i]*w;}t.mat.uniforms.uOpacity.value=Math.min(0.75,intensity);t.mesh.visible=true;t.geo.attributes.position.needsUpdate=true;}}
  // Smoke puffs low-poly kubus/oktohedro retro
  const SMOKE_COUNT = 32;
  const _dummy = new THREE.Object3D();
  const smokeData = Array.from({ length: SMOKE_COUNT }, () => ({ active: false, age: 0, life: 1, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s: 1 }));
  const smokeMesh = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(0.9, 0),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.72, depthWrite: false }),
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
        _dummy.rotation.set(t * 1.4, t * 2.1, 0);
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
    abPlumeL.visible = abPlumeR.visible = true; vaporCone.visible = false; wingVaporGroup.visible = false; wingVaporLevel = 0;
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

    const atm=atmosphere(ac.pos.y),airFactor=clamp(atm.rho/RHO0,0.22,1.0),spdMask=smoothstep(50,105,ac.airspeed);
    const turnRate=Math.hypot(ac.angVel.x,ac.angVel.y),curvG=1+(turnRate*ac.airspeed/GRAV)*0.65,effG=Math.max(ac.gForce,curvG),aoaAbs=Math.abs(ac.alpha*57.2957795);
    const gVap=smoothstep(2.3,5.4,effG),aoaVap=smoothstep(10,19,aoaAbs);
    const targetWingVap=(!ac.crashed&&!ac.onGround)?Math.max(gVap,aoaVap*0.85)*spdMask*airFactor*0.78:0;
    wingVaporLevel+=(targetWingVap-wingVaporLevel)*(1-Math.exp(-(targetWingVap>wingVaporLevel?7.5:4.2)*dt));
    wingVaporGroup.visible=wingVaporLevel>0.015;if(wingVaporGroup.visible){wingVaporUniforms.uTime.value=tNow;wingVaporUniforms.uAlpha.value=wingVaporLevel;}

    for (const sr of shockRings) {
      if (!sr.active) continue; sr.age += dt;
      if (sr.age > 0.9) { sr.active = false; sr.mesh.visible = false; }
      else { const p = sr.age / 0.9; sr.mesh.scale.setScalar(1 + p * 34); sr.mat.opacity = (1 - p) * (1 - p) * 0.65; }
    }

    const coldAir=clamp((263-atm.T)/24,0,1),contrail=smoothstep(7200,10500,ac.pos.y)*coldAir*smoothstep(115,190,ac.airspeed);
    const trailStrength=Math.max(gVap*0.74*spdMask,aoaVap*0.58*spdMask,contrail*0.58);
    updateTrails(dt,!ac.crashed&&!ac.onGround&&trailStrength>0.05,clamp(trailStrength,0.08,0.78),ac);
    updateSmoke(dt);
  }

  return {
    syncGearMesh: ac => { gearGroup.visible = ac.gearDeploy > 0.02; gearGroup.scale.y = Math.max(0.01, ac.gearDeploy); },
    syncMenuPose, spawnShockRing, resetTrails, spawnSmoke, updateVisuals
  };
}
