import React from 'react';
import {random, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';

// Procedural 3D critter (no file, no third-party license): round body, big blinking eyes,
// antennas with a glowing ball, little waving arms and small hops with "squash & stretch".
// Total height ≈ 1 unit, feet at the origin — the caller scales it to the desired size.
// Everything comes from the frame (useCurrentFrame/spring/interpolate) and from seeded random().

export type CritterProps = {
  color?: string;
  bellyColor?: string;
  antennaColor?: string;
  /** hops per second (0 = still) */
  hops?: number;
  /** waves with the right arm */
  wave?: boolean;
  /** seed to vary the blink */
  seed?: string;
};

export const Critter: React.FC<CritterProps> = ({color = '#FFC21A', bellyColor = '#FFE7A3', antennaColor = '#3CF0FF', hops = 0.9, wave = true, seed = 'critter'}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const t = frame / fps;

  // hop: phase 0..1; crouches (squash) before and stretches in the air
  const phase = hops > 0 ? (t * hops) % 1 : 0;
  const lift = hops > 0 ? Math.max(0, Math.sin(phase * Math.PI * 2)) * 0.12 : 0;
  const squash = hops > 0 ? 1 - 0.12 * Math.max(0, -Math.sin(phase * Math.PI * 2)) : 1;
  const stretch = 1 + (1 - squash) * 0.6 + lift * 0.4;

  // blink every ~2.5–4 s (deterministic)
  const cycle = 3 + random(`${seed}-cycle`) * 1.2;
  const tc = t % cycle;
  const eye = tc > cycle - 0.14 ? 0.12 : 1;

  // wave
  const waveAngle = wave ? Math.sin(t * Math.PI * 4) * 0.5 + 0.9 : 0.3;
  const enter = spring({frame, fps, config: {damping: 11, stiffness: 160}});
  const lookX = Math.sin(t * 0.9) * 0.04;

  const mat = (c: string, glow = 0) => <meshStandardMaterial color={c} roughness={0.45} metalness={0.05} emissive={c} emissiveIntensity={glow} />;

  return (
    <group position={[0, lift, 0]} scale={[enter * (2 - stretch) ** 0.5, enter * stretch * squash, enter * (2 - stretch) ** 0.5]}>
      {/* body */}
      <mesh position={[0, 0.42, 0]} scale={[1, 1.05, 0.9]}>
        <sphereGeometry args={[0.36, 48, 32]} />
        {mat(color)}
      </mesh>
      {/* belly */}
      <mesh position={[0, 0.36, 0.2]} scale={[0.75, 0.75, 0.4]}>
        <sphereGeometry args={[0.3, 32, 24]} />
        {mat(bellyColor)}
      </mesh>
      {/* eyes */}
      {[-1, 1].map((l) => (
        <group key={l} position={[l * 0.13, 0.55, 0.28]}>
          <mesh scale={[1, eye, 1]}>
            <sphereGeometry args={[0.1, 32, 24]} />
            {mat('#FFFFFF')}
          </mesh>
          <mesh position={[lookX, 0, 0.07]} scale={[1, eye, 1]}>
            <sphereGeometry args={[0.05, 24, 16]} />
            {mat('#15171A')}
          </mesh>
          <mesh position={[lookX + 0.02, 0.02 * eye, 0.11]} scale={[1, eye, 1]}>
            <sphereGeometry args={[0.014, 12, 8]} />
            {mat('#FFFFFF', 0.6)}
          </mesh>
        </group>
      ))}
      {/* cheeks */}
      {[-1, 1].map((l) => (
        <mesh key={`b${l}`} position={[l * 0.22, 0.42, 0.25]} scale={[1, 0.6, 0.4]}>
          <sphereGeometry args={[0.05, 16, 12]} />
          {mat('#FF8A65')}
        </mesh>
      ))}
      {/* antennas */}
      {[-1, 1].map((l) => {
        const sway = Math.sin(t * 5 + l) * 0.15;
        return (
          <group key={`a${l}`} position={[l * 0.12, 0.78, 0]} rotation={[0, 0, -l * 0.35 + sway]}>
            <mesh position={[0, 0.1, 0]}>
              <cylinderGeometry args={[0.012, 0.012, 0.2, 8]} />
              {mat('#2B3036')}
            </mesh>
            <mesh position={[0, 0.22, 0]}>
              <sphereGeometry args={[0.045, 16, 12]} />
              {mat(antennaColor, 1.2)}
            </mesh>
          </group>
        );
      })}
      {/* arms */}
      <mesh position={[-0.36, 0.38, 0.02]} rotation={[0, 0, 0.9]}>
        <capsuleGeometry args={[0.05, 0.14, 8, 16]} />
        {mat(color)}
      </mesh>
      <group position={[0.33, 0.45, 0.02]} rotation={[0, 0, -waveAngle]}>
        <mesh position={[0.1, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
          <capsuleGeometry args={[0.05, 0.14, 8, 16]} />
          {mat(color)}
        </mesh>
      </group>
      {/* feet */}
      {[-1, 1].map((l) => (
        <mesh key={`p${l}`} position={[l * 0.13, 0.04, 0.08]} scale={[1, 0.55, 1.4]}>
          <sphereGeometry args={[0.08, 16, 12]} />
          {mat('#E0A200')}
        </mesh>
      ))}
    </group>
  );
};

/** Usable height of the critter (for scaling it in the hand). */
export const CRITTER_HEIGHT = 1.05;
