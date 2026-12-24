// Exploded view: layers move apart (spring) while the assembly spins slowly.
import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import {BaseScene} from './util';

export type Props = {spread?: number; start?: number};

export const ExplodedView: React.FC<Props> = ({spread = 1.2, start = 15}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const open = spring({frame: frame - start, fps, config: {damping: 200}, durationInFrames: 30});
  const spin = interpolate(frame, [0, 10 * fps], [0, Math.PI / 2]);
  const layers = [
    {y: 0, color: '#3A3F45', h: 0.15}, // base
    {y: 0.6, color: '#2E2E2E', h: 1.0}, // battery
    {y: 1.3, color: '#1F6F43', h: 0.08}, // board
    {y: 1.5, color: '#F3F0E8', h: 0.3}, // lid
  ];
  return (
    <BaseScene>
      <group rotation={[0, spin, 0]}>
        {layers.map((c, i) => (
          <mesh key={i} position={[0, c.y + i * spread * open, 0]}>
            <boxGeometry args={[2, c.h, 1.4]} />
            <meshStandardMaterial color={c.color} roughness={0.6} />
          </mesh>
        ))}
      </group>
    </BaseScene>
  );
};
