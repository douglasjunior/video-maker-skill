import React, {useMemo} from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import * as THREE from 'three';
import {colors} from '../theme';
import {BaseScene} from './util';

// "Energy flow": particles moving along the wires between blocks (e.g. outlet → charger → battery → router).
// Particles are placed by fraction (frame × speed + offset) — deterministic.

export type Block = {name?: string; position: [number, number, number]; size?: [number, number, number]; color?: string};
export type Wire = {from: number; to: number; color?: string; curve?: number; /** frame at which energy starts flowing */ on?: number};

export type FlowProps = {
  blocks?: Block[];
  wires?: Wire[];
  /** particle laps per second along the wire */
  speed?: number;
  particlesPerWire?: number;
  spin?: number;
  background?: string;
};

const BLOCKS: Block[] = [
  {name: 'outlet', position: [-3, 0.5, 0], size: [0.8, 1, 0.4], color: '#F3F0E8'},
  {name: 'charger', position: [-1, 0.35, -0.6], size: [1, 0.5, 0.7], color: '#1F6F43'},
  {name: 'battery', position: [0.6, 0.5, 0.6], size: [1.3, 0.9, 0.8], color: '#2E2E2E'},
  {name: 'router', position: [2.7, 0.3, 0], size: [1.2, 0.3, 0.9], color: '#F3F0E8'},
];
const WIRES: Wire[] = [
  {from: 0, to: 1, color: colors.weld, on: 0},
  {from: 1, to: 2, color: colors.weld, on: 20},
  {from: 2, to: 3, color: colors.copper, on: 40},
];

export const EnergyFlow: React.FC<FlowProps> = ({blocks = BLOCKS, wires = WIRES, speed = 0.6, particlesPerWire = 7, spin = 1, background}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const t = frame / fps;
  const ang = (t / 60) * spin * Math.PI * 2;

  const curves = useMemo(
    () =>
      wires.map((w) => {
        const a = new THREE.Vector3(...blocks[w.from].position);
        const b = new THREE.Vector3(...blocks[w.to].position);
        const mid = a.clone().add(b).multiplyScalar(0.5);
        mid.y += 0.9 + (w.curve ?? 0);
        return new THREE.CatmullRomCurve3([a, mid, b]);
      }),
    [blocks, wires],
  );

  return (
    <BaseScene background={background}>
      <group rotation={[0, ang - 0.3, 0]}>
        {blocks.map((b, i) => {
          const s = spring({frame: frame - i * 5, fps, config: {damping: 200}, durationInFrames: 20});
          const [x, y, z] = b.size ?? [1, 1, 1];
          return (
            <mesh key={`b${i}`} position={b.position} scale={[s, s, s]}>
              <boxGeometry args={[x, y, z]} />
              <meshStandardMaterial color={b.color ?? '#8A939C'} roughness={0.5} metalness={0.15} />
            </mesh>
          );
        })}
        {wires.map((w, i) => {
          const powered = interpolate(frame, [(w.on ?? 0), (w.on ?? 0) + 15], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
          return (
            <group key={`f${i}`}>
              <mesh>
                <tubeGeometry args={[curves[i], 64, 0.045, 10, false]} />
                <meshStandardMaterial color="#3a3a3a" emissive={w.color ?? colors.weld} emissiveIntensity={0.25 * powered} />
              </mesh>
              {Array.from({length: particlesPerWire}).map((_, j) => {
                const u = (((t - (w.on ?? 0) / fps) * speed + j / particlesPerWire) % 1 + 1) % 1;
                const p = curves[i].getPointAt(u);
                return (
                  <mesh key={j} position={p} scale={powered}>
                    <sphereGeometry args={[0.09, 16, 8]} />
                    <meshStandardMaterial color={w.color ?? colors.weld} emissive={w.color ?? colors.weld} emissiveIntensity={1.6} />
                  </mesh>
                );
              })}
            </group>
          );
        })}
      </group>
    </BaseScene>
  );
};
