// Damped spring in closed form: any frame can be computed on its own. Two reasons not to use the library's:
// `durationInFrames` (settle in exactly n frames), and overdamped springs (damping 200), which must stay
// finite on long scenes: with cosh/sinh they overflow after a few seconds and the overlay turns black.

export type SpringOptions = {
  frame: number;
  fps: number;
  config?: {damping?: number; mass?: number; stiffness?: number};
  /** stretches or shrinks the whole movement so that it settles in this many frames */
  durationInFrames?: number;
};

const SETTLED = 0.005;
const naturalFrames = new Map<string, number>();

function value(t: number, damping: number, mass: number, stiffness: number): number {
  if (t <= 0) return 0;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  const wd = w0 * Math.sqrt(zeta * zeta - 1);
  const slow = -zeta * w0 + wd;
  const fast = -zeta * w0 - wd;
  return 1 - (slow * Math.exp(fast * t) - fast * Math.exp(slow * t)) / (slow - fast);
}

export function spring({frame, fps, config, durationInFrames}: SpringOptions): number {
  const {damping = 10, mass = 1, stiffness = 100} = config ?? {};
  if (!durationInFrames) return value(frame / fps, damping, mass, stiffness);
  const key = `${fps}|${damping}|${mass}|${stiffness}`;
  let natural = naturalFrames.get(key);
  if (natural === undefined) {
    natural = 1;
    for (let f = 1; f < fps * 60; f++) {
      if (Math.abs(1 - value(f / fps, damping, mass, stiffness)) > SETTLED) natural = f + 1;
      else if (damping >= 2 * Math.sqrt(stiffness * mass)) break;
    }
    naturalFrames.set(key, natural);
  }
  return value((frame * natural) / durationInFrames / fps, damping, mass, stiffness);
}
