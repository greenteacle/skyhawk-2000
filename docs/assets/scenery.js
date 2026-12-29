import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import { CHUNK_SIZE, VIEW_RADIUS, OCEAN_SIZE, OCEAN_TILE_SNAP, SEA_LEVEL, IS_LOW_END, IS_TOUCH } from './config.js';

export function createScenery(scene, fogNear, fogFar) {
  const SKY_LOW = new THREE.Color(0x9ec8e6);
  const SKY_HIGH = new THREE.Color(0x162b58);
  const fogColor = SKY_LOW.clone();
  scene.fog = new THREE.Fog(fogColor, fogNear, fogFar);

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

  const skyUniforms = { uHighAlt: { value: 0 }, uSunDir: { value: SUN_DIR.clone() } };
  const skyDome = new THREE.Mesh(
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

  let oceanUniforms = null, oceanMesh = null, cloudMesh = null, sceneryReady = false;
  const CLOUD_COUNT = IS_LOW_END ? 12 : (IS_TOUCH ? 18 : 34);
  const CLOUD_RANGE = CHUNK_SIZE * Math.max(1.2, VIEW_RADIUS - 0.25);
  const cloudData = [];

  function buildOceanAndClouds() {
    if (sceneryReady) return;
    const oc = document.createElement('canvas'); oc.width = oc.height = 128;
    const og = oc.getContext('2d'); og.fillStyle = '#1b6ca0'; og.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 32; i++) {
      const x = Math.random() * 128, y = Math.random() * 128, r = 8 + Math.random() * 18, al = 0.08 + Math.random() * 0.1;
      for (const ox of [-128, 0, 128]) for (const oy of [-128, 0, 128]) {
        const px = x + ox, py = y + oy;
        if (px + r < 0 || px - r > 128 || py + r < 0 || py - r > 128) continue;
        const gr = og.createRadialGradient(px, py, 1, px, py, r);
        gr.addColorStop(0, i % 2 === 0 ? `rgba(210,245,255,${al})` : `rgba(6,44,86,${al * 1.2})`);
        gr.addColorStop(1, 'rgba(27,108,160,0)');
        og.fillStyle = gr; og.beginPath(); og.ellipse(px, py, r, r * 0.45, 0, 0, Math.PI * 2); og.fill();
      }
    }
    const oTex = new THREE.CanvasTexture(oc); oTex.wrapS = oTex.wrapT = THREE.RepeatWrapping; oTex.colorSpace = THREE.SRGBColorSpace;
    oceanUniforms = {
      uTime: { value: 0 }, uTex: { value: oTex }, uSunDir: { value: SUN_DIR.clone() },
      uFogColor: { value: fogColor.clone() }, uFogNear: { value: fogNear }, uFogFar: { value: fogFar }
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

    const cc = document.createElement('canvas'); cc.width = cc.height = 128; const cg = cc.getContext('2d');
    for (const [x, y, r] of [[64,70,30],[40,75,22],[88,75,22],[52,55,20],[76,55,20],[64,45,18]]) {
      const gr = cg.createRadialGradient(x, y, 2, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.92)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      cg.fillStyle = gr; cg.beginPath(); cg.arc(x, y, r, 0, Math.PI * 2); cg.fill();
    }
    const cTex = new THREE.CanvasTexture(cc); cTex.colorSpace = THREE.SRGBColorSpace;
    cloudMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: { uTex: { value: cTex }, uFogNear: { value: fogNear * 0.85 }, uFogFar: { value: CLOUD_RANGE * 1.15 } },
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
      const cd = { x: (Math.random() - 0.5) * CLOUD_RANGE * 2, y: 600 + Math.random() * 1350, z: (Math.random() - 0.5) * CLOUD_RANGE * 2, w: 170 + Math.random() * 240, h: 95 + Math.random() * 125 };
      cloudData.push(cd); d.position.set(cd.x, cd.y, cd.z); d.scale.set(cd.w, cd.h, 1); d.updateMatrix(); cloudMesh.setMatrixAt(i, d.matrix);
    }
    cloudMesh.instanceMatrix.needsUpdate = true; scene.add(cloudMesh);
    sceneryReady = true;
  }

  function update(acX, acZ, dt, tNow, hiAlt, windX, windZ) {
    if (hiAlt !== null) {
      skyUniforms.uHighAlt.value = hiAlt;
      fogColor.lerpColors(SKY_LOW, SKY_HIGH, hiAlt);
      scene.fog.color.copy(fogColor);
      if (oceanUniforms) oceanUniforms.uFogColor.value.copy(fogColor);
    }
    if (oceanMesh) {
      oceanMesh.position.x = Math.floor(acX / OCEAN_TILE_SNAP) * OCEAN_TILE_SNAP;
      oceanMesh.position.z = Math.floor(acZ / OCEAN_TILE_SNAP) * OCEAN_TILE_SNAP;
      oceanUniforms.uTime.value = tNow;
    }
    if (!cloudMesh || !sceneryReady) return;
    const span = CLOUD_RANGE * 2, arr = cloudMesh.instanceMatrix.array;
    for (let i = 0; i < CLOUD_COUNT; i++) {
      const cd = cloudData[i];
      cd.x += windX * dt * 0.35; cd.z += windZ * dt * 0.35;
      while (cd.x - acX > CLOUD_RANGE) cd.x -= span;
      while (cd.x - acX < -CLOUD_RANGE) cd.x += span;
      while (cd.z - acZ > CLOUD_RANGE) cd.z -= span;
      while (cd.z - acZ < -CLOUD_RANGE) cd.z += span;
      const o = i * 16; arr[o + 12] = cd.x; arr[o + 13] = cd.y; arr[o + 14] = cd.z;
    }
    cloudMesh.instanceMatrix.needsUpdate = true;
  }

  return { skyDome, buildOceanAndClouds, isReady: () => sceneryReady, update };
}
