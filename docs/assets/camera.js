import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
import { clamp } from './config.js';

export function createCameraController(camera, skyDome) {
  const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
  const _fwd = new THREE.Vector3(), _up = new THREE.Vector3();
  const _desPos = new THREE.Vector3(), _desLook = new THREE.Vector3();
  const _frame = new THREE.Quaternion(), _offset = new THREE.Quaternion(), _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  let menuOrbit = 0.55;

  function snap(ac) {
    const portrait = window.innerWidth < window.innerHeight;
    const dist = portrait ? 48 : 32, height = portrait ? 10.6 : 8.2, lookAhead = portrait ? 24 : 20;
    _fwd.set(0, 0, 1).applyQuaternion(ac.quat);
    _up.set(0, 1, 0).applyQuaternion(ac.quat);
    camPos.copy(ac.pos).addScaledVector(_fwd, -dist).addScaledVector(_up, height);
    camLook.copy(ac.pos).addScaledVector(_fwd, lookAhead);
    camera.position.copy(camPos); camera.lookAt(camLook);
    skyDome.position.copy(camera.position);
  }

  function updateMenu(ac, dt) {
    menuOrbit += dt * 0.22;
    const r = window.innerWidth < window.innerHeight ? 24 : 19;
    camera.position.set(
      ac.pos.x + Math.sin(menuOrbit) * r,
      ac.pos.y + 4.8 + Math.sin(menuOrbit * 0.7) * 1.1,
      ac.pos.z + Math.cos(menuOrbit) * r
    );
    camera.lookAt(ac.pos.x, ac.pos.y + 0.6, ac.pos.z + 1.0);
    if (Math.abs(camera.fov - 56) > 0.2) { camera.fov = 56; camera.updateProjectionMatrix(); }
    skyDome.position.copy(camera.position);
  }

  function updateFlight(ac, cameraLook, simTime, dt) {
    const portrait = window.innerWidth < window.innerHeight;
    cameraLook.yaw += (cameraLook.targetYaw - cameraLook.yaw) * (1 - Math.exp(-8.5 * dt));
    cameraLook.pitch += (cameraLook.targetPitch - cameraLook.pitch) * (1 - Math.exp(-8.5 * dt));
    _euler.set(cameraLook.pitch, cameraLook.yaw, 0, 'YXZ');
    _offset.setFromEuler(_euler);
    _frame.copy(ac.renderQuat).multiply(_offset);
    _fwd.set(0, 0, 1).applyQuaternion(_frame);
    _up.set(0, 1, 0).applyQuaternion(_frame);

    const dist = (portrait ? 44 : 31) + Math.min(7, ac.mach * 3.6);
    const height = portrait ? 9.8 : 7.8, lookAhead = portrait ? 27 : 25;
    _desPos.copy(ac.renderPos).addScaledVector(_fwd, -dist).addScaledVector(_up, height);
    _desLook.copy(ac.renderPos).addScaledVector(_fwd, lookAhead);

    const manoeuvre = clamp(ac.angVel.length() * 0.22 + Math.abs(ac.gForce - 1) * 0.055, 0, 1);
    const posK = 1 - Math.exp(-(5.2 + manoeuvre * 2.0) * dt);
    const lookK = 1 - Math.exp(-(7.8 + manoeuvre * 1.6) * dt);
    camPos.lerp(_desPos, posK); camLook.lerp(_desLook, lookK);

    const shake = ac.shake * 0.72 + ac.buffet * 0.018;
    if (shake > 0.002) {
      camera.position.set(
        camPos.x + Math.sin(simTime * 43.0) * shake,
        camPos.y + Math.sin(simTime * 57.0 + 1.7) * shake * 0.62,
        camPos.z + Math.cos(simTime * 39.0 + 0.8) * shake * 0.72
      );
    } else camera.position.copy(camPos);
    camera.lookAt(camLook);

    const targetFov = (portrait ? 72 : 66) + Math.min(16, ac.mach * 9.5);
    if (Math.abs(camera.fov - targetFov) > 0.1) {
      camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-3.2 * dt));
      camera.updateProjectionMatrix();
    }
    skyDome.position.copy(camera.position);
  }

  return { snap, updateMenu, updateFlight };
}
