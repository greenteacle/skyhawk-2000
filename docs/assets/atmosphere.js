import { GRAV, R_AIR, GAMMA_AIR, clamp } from './config.js';

export function atmosphere(alt) {
  const h = clamp(alt, -100, 20000);
  let T, P;
  if (h <= 11000) {
    T = 288.15 - 0.0065 * h;
    P = 101325 * Math.pow(T / 288.15, 5.255877);
  } else {
    T = 216.65;
    P = 22632.1 * Math.exp(-GRAV * (h - 11000) / (R_AIR * T));
  }
  return { T, P, rho: P / (R_AIR * T), a: Math.sqrt(GAMMA_AIR * R_AIR * T) };
}
