import React from 'react';
import {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import {ThreeCanvas} from '@free-motion/three';
import {SCENES_3D} from '../scenes3d/registry';
import {defaultCamera} from '../scenes3d/util';
import {useVisual} from '../context';
import {colors, font} from '../theme';
import {useExitFade} from './Texts';

export const Scene3D: React.FC<{scene: string; props?: Record<string, unknown>; screen?: 'full' | 'window'; frames: number}> = ({scene, props, screen = 'full', frames}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {width, height, k, accent} = useVisual();
  const out = useExitFade(frames, 8);
  const Comp = SCENES_3D[scene];
  if (!Comp) {
    return (
      <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', background: colors.graphite}}>
        <div style={{color: colors.alert, fontFamily: font.text, fontSize: 48 * k}}>3D scene "{scene}" does not exist in src/scenes3d/registry.tsx</div>
      </AbsoluteFill>
    );
  }
  const isWindow = screen === 'window';
  const w = Math.round(isWindow ? width * 0.46 : width);
  const h = Math.round(isWindow ? height * 0.56 : height);
  const tilt = typeof props?.tilt === 'number' ? (props.tilt as number) : 28;
  const distance = typeof props?.distance === 'number' ? (props.distance as number) : 9;
  const e = isWindow ? spring({frame, fps, config: {damping: 200}, durationInFrames: 14}) : 1;
  const canvas = (
    <ThreeCanvas width={w} height={h} camera={{fov: 40, position: defaultCamera(tilt, distance)}} onCreated={({camera}) => camera.lookAt(0, 0.5, 0)}>
      <Comp {...(props ?? {})} />
    </ThreeCanvas>
  );
  if (!isWindow) return <AbsoluteFill style={{opacity: out}}>{canvas}</AbsoluteFill>;
  return (
    <AbsoluteFill style={{opacity: out}}>
      <div
        style={{
          position: 'absolute',
          right: 70 * k,
          top: (height - h) / 2,
          width: w,
          height: h,
          border: `${6 * k}px solid ${accent}`,
          boxShadow: `0 ${16 * k}px ${50 * k}px rgba(0,0,0,0.5)`,
          overflow: 'hidden',
          transform: `translateX(${(1 - e) * 120 * k}px)`,
          opacity: e,
        }}
      >
        {canvas}
      </div>
    </AbsoluteFill>
  );
};
