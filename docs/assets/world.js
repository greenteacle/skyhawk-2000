import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import {
  CHUNK_SIZE, VIEW_RADIUS, VIEW_RADIUS_SQ, PROP_MAX_LOD, LOD_SEGS, MAX_POOL_PER_LOD,
  SKIRT_DEPTH, MAX_TREES_PER_CHUNK, MAX_BLD_PER_CHUNK, MAX_SYNC_CHUNKS_PER_FRAME,
  MAX_WORKER_INFLIGHT, SEA_LEVEL, RUNWAY_LEN, RUNWAY_WID, RUNWAY_Y_OFF, IS_LOW_END,
  clamp, chunkKey
} from './config.js';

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
function heightAtWithSeed(x, z, sp, apts) {
  return flattenForAirports(x, z, rawHeightAt(x, z, sp), apts);
}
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
  // Setelah rotateX(-PI/2): y=0 berada di -Z (ujung spawn, hadap Utara = RWY 36), y=1024 di +Z (RWY 18)
  g.save(); g.fillStyle = '#eef2f5'; g.font = 'bold 42px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.save(); g.translate(128, 90); g.rotate(Math.PI); g.fillText('36', 0, 0); g.restore();
  g.fillText('18', 128, 932);
  g.restore();
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; return tex;
}

const WORKER_SRC = `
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

export function createWorld(scene) {
  let worldSeed = 0;
  let seedParams = { ox1: 0, oz1: 0, ox2: 0, oz2: 0, ox3: 0, oz3: 0 };
  let airports = [];

  function pickWorldSeed(seed) {
    worldSeed = (seed === undefined) ? Math.floor(Math.random() * 90000 + 10000) : seed;
    let s = worldSeed >>> 0;
    const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    seedParams = {
      ox1: (next() - 0.5) * 900, oz1: (next() - 0.5) * 900,
      ox2: (next() - 0.5) * 900, oz2: (next() - 0.5) * 900,
      ox3: (next() - 0.5) * 900, oz3: (next() - 0.5) * 900
    };
    const makeApt = (name, x, z) => ({
      name, x, z,
      elev: Math.max(10, Math.min(95, Math.round(rawHeightAt(x, z, seedParams) + 4))),
      halfW: RUNWAY_WID * 0.5, halfL: RUNWAY_LEN * 0.5
    });
    airports = [
      makeApt('MAIN', 0, 0),
      makeApt('NORTH', 1200 + Math.round((next() - 0.5) * 1400), 4200 + Math.round((next() - 0.5) * 600)),
      makeApt('EAST', -3600 + Math.round((next() - 0.5) * 700), -1800 + Math.round((next() - 0.5) * 1400))
    ];
  }
  pickWorldSeed();

  const heightAt = (x, z) => heightAtWithSeed(x, z, seedParams, airports);
  const _normTmp = new THREE.Vector3();
  const terrainNormal = (x, z, out = _normTmp) => {
    const e = 1.6;
    return out.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
  };
  const isOnRunway = (x, z) => {
    for (let i = 0; i < airports.length; i++) {
      const a = airports[i];
      if (Math.abs(x - a.x) <= a.halfW && Math.abs(z - a.z) <= a.halfL) return a;
    }
    return null;
  };
  const nearestAirport = (x, z) => {
    let best = airports[0], bestD = Infinity;
    for (const a of airports) {
      const d = Math.hypot(a.x - x, a.z - z);
      if (d < bestD) { bestD = d; best = a; }
    }
    return { apt: best, dist: bestD };
  };

  // Shared terrain materials & geometry pools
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

  // Airports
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

  // Worker & chunk streaming
  let terrainWorker = null, workerEnabled = true, genEpoch = 1;
  const inFlightKeys = new Set();
  const activeChunks = new Map(), chunkPool = [], terrainPools = LOD_SEGS.map(() => []), propPool = [];
  const _dummy = new THREE.Object3D();
  let lastCenterCX = 999999, lastCenterCZ = 999999, pendingQueue = [], totalLoadedChunks = 0, visibleChunks = 0;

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
      const midY = (Math.max(SEA_LEVEL, minY) + maxY + 45) * 0.5;
      const propR = Math.hypot(CHUNK_SIZE * 0.5, maxY + 45 - midY);
      props.trees.boundingSphere.center.set(0, midY, 0); props.trees.boundingSphere.radius = propR;
      props.blds.boundingSphere.center.set(0, midY, 0); props.blds.boundingSphere.radius = propR;
      chunk.group.add(props.trees); chunk.group.add(props.blds); chunk.props = props;
    } else chunk.props = null;
    const effMin = Math.min(minY, SEA_LEVEL), effMax = Math.max(maxY + 48, SEA_LEVEL + 5);
    chunk.worldSphere.center.set(worldX, (effMin + effMax) * 0.5, worldZ);
    chunk.worldSphere.radius = Math.hypot(CHUNK_SIZE * 0.72, (effMax - effMin) * 0.5);
    scene.add(chunk.group); activeChunks.set(key, chunk); totalLoadedChunks = activeChunks.size;
  }

  function onWorkerChunk(msg) {
    if (msg.epoch !== genEpoch) return;
    inFlightKeys.delete(msg.key);
    if ((msg.cx - lastCenterCX) ** 2 + (msg.cz - lastCenterCZ) ** 2 > VIEW_RADIUS_SQ) return;
    applyChunkData(msg);
  }
  function ensureTerrainWorker() {
    if (terrainWorker || workerEnabled === false) return terrainWorker;
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined') { workerEnabled = false; return null; }
    try {
      const workerUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'application/javascript' }));
      const w = new Worker(workerUrl);
      let released = false;
      const releaseUrl = () => { if (!released) { released = true; URL.revokeObjectURL(workerUrl); } };
      w.postMessage({
        type: 'init', sp: seedParams, seed: worldSeed, apts: airports,
        cfg: {
          lodSegs: LOD_SEGS, chunkSize: CHUNK_SIZE, seaLevel: SEA_LEVEL,
          skirtDepth: SKIRT_DEPTH, maxTrees: MAX_TREES_PER_CHUNK,
          maxBlds: MAX_BLD_PER_CHUNK, propMaxLod: PROP_MAX_LOD
        }
      });
      w.onmessage = e => { releaseUrl(); onWorkerChunk(e.data); };
      const disable = reason => {
        releaseUrl();
        console.error('[Sky Hawk terrain worker]', reason || 'Switching to main-thread fallback.');
        try { w.terminate(); } catch (_) {}
        if (terrainWorker === w) terrainWorker = null;
        workerEnabled = false; inFlightKeys.clear(); lastCenterCX = lastCenterCZ = 999999;
      };
      w.onerror = e => disable(e && (e.message || e.type));
      w.onmessageerror = () => disable('Worker message decode failed.');
      terrainWorker = w; workerEnabled = true;
      return w;
    } catch (_) { workerEnabled = false; return null; }
  }
  function fallbackToMainThread(acX, acZ) {
    if (!terrainWorker) return;
    try { terrainWorker.terminate(); } catch (_) {}
    terrainWorker = null; workerEnabled = false; inFlightKeys.clear();
    lastCenterCX = lastCenterCZ = 999999;
    rebuildChunkQueue(acX, acZ);
  }
  function notifyWorkerSeed() {
    if (workerEnabled && terrainWorker) terrainWorker.postMessage({ type: 'seed', sp: seedParams, seed: worldSeed, apts: airports });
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
    const viewR = Math.ceil(VIEW_RADIUS); // FIX: selalu integer agar chunkKey tidak rusak
    for (let dz = -viewR; dz <= viewR; dz++) for (let dx = -viewR; dx <= viewR; dx++) {
      if (dx * dx + dz * dz > VIEW_RADIUS_SQ) continue;
      const cx = pcx + dx, cz = pcz + dz;
      const lod = desiredLod(Math.max(Math.abs(dx), Math.abs(dz)), cx, cz);
      const key = chunkKey(cx, cz), ex = activeChunks.get(key);
      if ((!ex || ex.lod !== lod) && !inFlightKeys.has(key)) pendingQueue.push({ cx, cz, lod, distSq: dx * dx + dz * dz, key });
    }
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
    activeChunks.clear(); pendingQueue.length = 0; lastCenterCX = lastCenterCZ = 999999; totalLoadedChunks = 0;
  }

  const _frustum = new THREE.Frustum(), _projScreenMat = new THREE.Matrix4();
  function cullChunksToFrustum(camera) {
    camera.updateMatrixWorld();
    _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMat);
    let vis = 0;
    for (const ch of activeChunks.values()) {
      const v = _frustum.intersectsSphere(ch.worldSphere);
      ch.group.visible = v; if (v) vis++;
    }
    visibleChunks = vis;
  }
  function countCoreChunks(acX, acZ, maxDistSq = 1) {
    const pcx = Math.round(acX / CHUNK_SIZE), pcz = Math.round(acZ / CHUNK_SIZE);
    let c = 0;
    for (const ch of activeChunks.values()) if ((ch.cx - pcx) ** 2 + (ch.cz - pcz) ** 2 <= maxDistSq) c++;
    return c;
  }

  return {
    getSeed: () => worldSeed,
    getAirports: () => airports,
    getPapiSets: () => papiSets,
    getWorker: () => terrainWorker,
    getChunkStats: () => ({
      visible: visibleChunks, loaded: totalLoadedChunks,
      inFlight: inFlightKeys.size, pending: pendingQueue.length, workerEnabled
    }),
    pickWorldSeed, heightAt, terrainNormal, isOnRunway, nearestAirport,
    rebuildAirportVisuals, ensureTerrainWorker, fallbackToMainThread,
    notifyWorkerSeed, rebuildChunkQueue, processChunkQueue, clearAllChunks,
    cullChunksToFrustum, countCoreChunks
  };
}
