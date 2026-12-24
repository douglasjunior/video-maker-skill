import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import {BaseScene} from './util';

// Parts dropping into place in sequence, with a slow spin.
// RULE: every animation comes from useCurrentFrame/spring/interpolate. No useFrame, clock or Math.random.

export type Part = {
  shape?: 'box' | 'cylinder' | 'sphere';
  /** [width, height, depth] — for cylinder: [radius, height, -] */
  size?: [number, number, number];
  position: [number, number, number];
  color?: string;
  metal?: number;
};

export type AssemblyProps = {
  parts?: Part[];
  /** frames between one part entering and the next */
  interval?: number;
  /** height the parts drop from */
  drop?: number;
  /** turns per minute of the assembly */
  spin?: number;
  /** camera tilt (degrees) */
  tilt?: number;
  background?: string;
};

// Default: a simplified UPS (base, battery, charger board, DC-DC module and router)
const DEFAULT: Part[] = [
  {shape: 'box', size: [4.2, 0.15, 2.6], position: [0, 0, 0], color: '#B9A27E'},
  {shape: 'box', size: [1.5, 1.0, 1.0], position: [-1.1, 0.58, 0.2], color: '#4A4F57'},
  {shape: 'box', size: [0.45, 0.06, 0.18], position: [-1.45, 1.11, 0.2], color: '#C0392B'},
  {shape: 'box', size: [1.0, 0.08, 0.7], position: [0.6, 0.12, -0.5], color: '#1F6F43'},
  {shape: 'box', size: [0.6, 0.08, 0.45], position: [0.6, 0.12, 0.6], color: '#1E4E8C'},
  {shape: 'cylinder', size: [0.12, 0.3, 0], position: [0.45, 0.31, -0.5], color: '#111111'},
  {shape: 'box', size: [1.2, 0.25, 0.9], position: [1.4, 0.88, 0.1], color: '#F3F0E8'},
];

export const AssemblyExample: React.FC<AssemblyProps> = ({parts = DEFAULT, interval = 12, drop = 4, spin = 3, tilt = 28, background}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const ang = (frame / fps / 60) * spin * Math.PI * 2;
  return (
    <BaseScene tilt={tilt} background={background}>
      <group rotation={[0, ang - 0.5, 0]}>
        {parts.map((p, i) => {
          const s = spring({frame: frame - i * interval, fps, config: {damping: 13, stiffness: 110, mass: 0.9}});
          const y = p.position[1] + (1 - s) * drop;
          const visible = frame >= i * interval;
          const partSpin = interpolate(s, [0, 1], [0.6, 0]);
          const [a, b, c] = p.size ?? [1, 1, 1];
          return visible ? (
            <mesh key={i} position={[p.position[0], y, p.position[2]]} rotation={[0, partSpin, 0]} castShadow receiveShadow>
              {p.shape === 'cylinder' ? (
                <cylinderGeometry args={[a, a, b, 32]} />
              ) : p.shape === 'sphere' ? (
                <sphereGeometry args={[a, 32, 16]} />
              ) : (
                <boxGeometry args={[a, b, c]} />
              )}
              <meshStandardMaterial color={p.color ?? '#8A939C'} metalness={p.metal ?? 0.2} roughness={0.55} />
            </mesh>
          ) : null;
        })}
      </group>
    </BaseScene>
  );
};
