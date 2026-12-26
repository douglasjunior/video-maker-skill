import React, {useEffect, useMemo, useState} from 'react';
import {AbsoluteFill, continueRender, delayRender, interpolate, random, spring, staticFile, useCurrentFrame, useVideoConfig} from 'freemotion';
import {ThreeCanvas} from '@free-motion/three';
import {useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {clone as cloneWithSkeleton} from 'three/examples/jsm/utils/SkeletonUtils.js';
import {CRITTER_HEIGHT, Critter} from '../scenes3d/Critter';
import type {ShotCalc} from '../timeline';
import {useVisual} from '../context';
import {
  type Context,
  BODY_CONNECTIONS,
  HAND_CONNECTIONS,
  POSE_HAND_CONNECTIONS,
  FINGERTIPS,
  NAMED_POINTS,
  type Point,
  type TrackingData,
  contextAtFrame,
  distance,
  toScreen,
  useTrackings,
} from '../tracking';
import {useExitFade} from './Texts';

type Base = {shots: ShotCalc[]; from: number; frames: number};

/** Tracking context at the current frame (and at earlier frames, for the trail). */
function useTrackingContext(shots: ShotCalc[], from: number) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const trackings = useTrackings(shots.flatMap(({shot}) => shot.clip ? [shot.clip] : []));
  const current = from + frame;
  // History for the trail and hand fallback stops at the latest still.
  const still = shots.findLast(({shot, from}) => shot.image !== undefined && from <= current);
  const historyStart = still ? still.from + still.frames : 0;
  const at = (back = 0) => current - back >= historyStart ? contextAtFrame(shots, trackings, current - back, fps) : null;
  return {frame, fps, trackings, at};
}

const isVisible = (p: Point | undefined, threshold = 0.5) => !!p && p[2] >= threshold;

// ---------------------------------------------------------------- skeleton

export type SkeletonProps = {
  style?: 'neon' | 'line' | 'dots';
  color?: string;
  handColor?: string;
  body?: boolean;
  hands?: boolean;
  head?: boolean;
  thickness?: number;
  /** 0..1: darkens the video behind so the skeleton pops */
  dim?: number;
};

export const Skeleton: React.FC<Base & SkeletonProps> = ({
  shots,
  from,
  frames,
  style = 'neon',
  color,
  handColor,
  body = true,
  hands = true,
  head = true,
  thickness = 6,
  dim = 0.25,
}) => {
  const {frame, fps, at} = useTrackingContext(shots, from);
  const {width: W, height: H, k, accent} = useVisual();
  const out = useExitFade(frames, 8);
  const enter = spring({frame, fps, config: {damping: 200}, durationInFrames: 12});
  const ctx = at();
  const c1 = color ?? '#3CF0FF';
  const c2 = handColor ?? accent;
  const th = thickness * k;
  if (!ctx) return null;
  const pose = ctx.tracking.pose[ctx.index];
  const screen = (p: Point) => toScreen(p[0], p[1], ctx, W, H);

  const lines: {a: [number, number]; b: [number, number]; color: string; w: number}[] = [];
  const joints: {p: [number, number]; color: string; r: number}[] = [];
  const detectedHands = {left: ctx.tracking.hands.left[ctx.index], right: ctx.tracking.hands.right[ctx.index]};

  if (body && pose) {
    for (const [a, b] of BODY_CONNECTIONS) {
      if (isVisible(pose[a]) && isVisible(pose[b])) lines.push({a: screen(pose[a]), b: screen(pose[b]), color: c1, w: th});
    }
    // without the detailed hand, connect the wrist to the pose hand points
    for (const [a, b] of POSE_HAND_CONNECTIONS) {
      const side = a === 15 ? 'left' : 'right';
      if (hands && detectedHands[side]) continue;
      if (isVisible(pose[a]) && isVisible(pose[b])) lines.push({a: screen(pose[a]), b: screen(pose[b]), color: c1, w: th * 0.6});
    }
    for (const i of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
      if (isVisible(pose[i])) joints.push({p: screen(pose[i]), color: c1, r: th * 1.1});
    }
  }
  if (hands) {
    for (const side of ['left', 'right'] as const) {
      const m = detectedHands[side];
      if (!m) continue;
      for (const [a, b] of HAND_CONNECTIONS) lines.push({a: screen(m[a]), b: screen(m[b]), color: c2, w: th * 0.55});
      m.forEach((p, i) => joints.push({p: screen(p), color: c2, r: th * (FINGERTIPS.includes(i) ? 0.85 : 0.55)}));
    }
  }
  let headRing: {c: [number, number]; r: number} | null = null;
  if (head && pose && isVisible(pose[0]) && isVisible(pose[7], 0.3) && isVisible(pose[8], 0.3)) {
    const e1 = screen(pose[7]);
    const e2 = screen(pose[8]);
    const n = screen(pose[0]);
    headRing = {c: [(e1[0] + e2[0] + n[0]) / 3, (e1[1] + e2[1] + n[1]) / 3 - distance(e1, e2) * 0.1], r: distance(e1, e2) * 0.75};
  }

  const pulse = 1 + 0.15 * Math.sin((frame / fps) * Math.PI * 2 * 1.5);
  const opac = enter * out;
  const id = `glow-${from}`;
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      {dim > 0 ? <AbsoluteFill style={{background: `rgba(10,12,14,${dim * opac})`}} /> : null}
      <svg width={W} height={H} style={{position: 'absolute', inset: 0, opacity: opac}}>
        <defs>
          <filter id={id} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation={th * 1.4} result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <g filter={style === 'neon' ? `url(#${id})` : undefined}>
          {style !== 'dots'
            ? lines.map((l, i) => (
                <line key={`l${i}`} x1={l.a[0]} y1={l.a[1]} x2={l.b[0]} y2={l.b[1]} stroke={l.color} strokeWidth={l.w} strokeLinecap="round" />
              ))
            : null}
          {headRing ? <circle cx={headRing.c[0]} cy={headRing.c[1]} r={headRing.r} fill="none" stroke={c1} strokeWidth={th * 0.8} /> : null}
          {joints.map((j, i) => (
            <circle key={`j${i}`} cx={j.p[0]} cy={j.p[1]} r={j.r * (style === 'dots' ? 1.6 : 1) * pulse} fill={j.color} />
          ))}
        </g>
        {style === 'neon'
          ? lines.map((l, i) => (
              <line key={`n${i}`} x1={l.a[0]} y1={l.a[1]} x2={l.b[0]} y2={l.b[1]} stroke="#FFFFFF" strokeOpacity={0.85} strokeWidth={l.w * 0.3} strokeLinecap="round" />
            ))
          : null}
      </svg>
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- light trail (fingertip, wrist, nose…)

export type TrailProps = {point?: string; color?: string; length?: number; thickness?: number; sparks?: boolean};

export const Trail: React.FC<Base & TrailProps> = ({shots, from, frames, point = 'right-index', color, length = 14, thickness = 14, sparks = true}) => {
  const {frame, at} = useTrackingContext(shots, from);
  const {width: W, height: H, k, accent} = useVisual();
  const out = useExitFade(frames, 8);
  const target = NAMED_POINTS[point] ?? NAMED_POINTS['right-index'];
  const c = color ?? accent;
  const position = (back: number): [number, number] | null => {
    if (frame - back < 0) return null;
    const ctx = at(back);
    if (!ctx) return null;
    let p: Point | undefined;
    if (target.source === 'hand') p = ctx.tracking.hands[target.side!][ctx.index]?.[target.i];
    else {
      const pp = ctx.tracking.pose[ctx.index]?.[target.i];
      p = pp && pp[2] >= 0.5 ? pp : undefined;
    }
    return p ? toScreen(p[0], p[1], ctx, W, H) : null;
  };
  const pts: ([number, number] | null)[] = [];
  for (let d = length; d >= 0; d--) pts.push(position(d));
  const id = `trail-${from}`;
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (!a || !b) continue;
    const t = i / (pts.length - 1);
    segs.push(<line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c} strokeOpacity={t * t} strokeWidth={thickness * k * (0.25 + 0.75 * t)} strokeLinecap="round" />);
  }
  const tip = pts[pts.length - 1];
  return (
    <AbsoluteFill style={{pointerEvents: 'none', opacity: out}}>
      <svg width={W} height={H} style={{position: 'absolute', inset: 0}}>
        <defs>
          <filter id={id} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation={thickness * k * 0.6} result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <g filter={`url(#${id})`}>{segs}</g>
        {tip ? <circle cx={tip[0]} cy={tip[1]} r={thickness * k * 0.55} fill="#FFFFFF" filter={`url(#${id})`} /> : null}
        {tip && sparks
          ? Array.from({length: 6}).map((_, i) => {
              const ang = random(`f${i}-${Math.floor(frame / 3)}`) * Math.PI * 2;
              const dist = (8 + random(`d${i}-${Math.floor(frame / 3)}`) * 26) * k;
              return <circle key={i} cx={tip[0] + Math.cos(ang) * dist} cy={tip[1] + Math.sin(ang) * dist} r={2.2 * k} fill={c} opacity={0.8} />;
            })
          : null}
      </svg>
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- 3D object in the palm of the hand

export type ObjectInHandProps = {
  /** .glb in public/models3d (ideally animated). Without it: the procedural Critter */
  model?: string;
  /** name or index of the .glb animation */
  animation?: string | number;
  hand?: 'left' | 'right' | 'auto';
  /** size relative to the hand length (1 = roughly from the wrist to the middle fingertip) */
  scale?: number;
  /** offset in "hands" [x, y] (positive y = up) */
  offset?: [number, number];
  /** turns per minute spinning on its own axis (0 = facing front) */
  spin?: number;
  /** initial angle (degrees) around the vertical axis */
  turn?: number;
  shadow?: boolean;
  /** Critter props (color, bellyColor, antennaColor, hops, wave) */
  critter?: Record<string, unknown>;
};

type HandAnchor = {x: number; y: number; size: number; roll: number; visible: number};

/** Anchor on the palm: palm center, hand size and tilt (fading out when the hand disappears). */
function anchorOnHand(at: (d?: number) => Context | null, hand: 'left' | 'right' | 'auto', W: number, H: number): HandAnchor | null {
  const read = (d: number): {a: Omit<HandAnchor, 'visible'>} | null => {
    const ctx = at(d);
    if (!ctx) return null;
    const sides = hand === 'auto' ? (['right', 'left'] as const) : ([hand] as const);
    for (const side of sides) {
      const m = ctx.tracking.hands[side][ctx.index];
      if (!m) continue;
      const P = (i: number) => toScreen(m[i][0], m[i][1], ctx, W, H);
      const palm = [0, 5, 9, 13, 17].map(P);
      const cx = palm.reduce((s, p) => s + p[0], 0) / 5;
      const cy = palm.reduce((s, p) => s + p[1], 0) / 5;
      const size = distance(P(0), P(12)) * 0.6 + distance(P(0), P(9)) * 0.8;
      const v = [P(5)[0] - P(17)[0], P(5)[1] - P(17)[1]];
      let ang = Math.atan2(v[1], v[0]);
      if (ang > Math.PI / 2) ang -= Math.PI;
      if (ang < -Math.PI / 2) ang += Math.PI;
      return {a: {x: cx, y: cy, size, roll: Math.max(-0.45, Math.min(0.45, ang))}};
    }
    return null;
  };
  // hand disappeared? hold the last position and fade out over 6 frames
  for (let d = 0; d <= 6; d++) {
    const r = read(d);
    if (r) return {...r.a, visible: d === 0 ? 1 : 1 - d / 7};
  }
  return null;
}

const AnimatedModel: React.FC<{file: string; animation?: string | number; height: number; time: number}> = ({file, animation, height, time}) => {
  const [gltf, setGltf] = useState<{scene: THREE.Object3D; clips: THREE.AnimationClip[]} | null>(null);
  const [handle] = useState(() => delayRender(`Loading ${file}`));
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    let alive = true;
    new GLTFLoader().load(
      staticFile(`models3d/${file}`),
      (g) => alive && setGltf({scene: cloneWithSkeleton(g.scene), clips: g.animations}),
      undefined,
      () => {
        if (alive) continueRender(handle);
      },
    );
    return () => {
      alive = false;
    };
  }, [file, handle]);
  const ready = useMemo(() => {
    if (!gltf) return null;
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const mixer = new THREE.AnimationMixer(gltf.scene);
    const clip =
      typeof animation === 'number' ? gltf.clips[animation] : gltf.clips.find((c) => c.name.toLowerCase() === String(animation ?? '').toLowerCase()) ?? gltf.clips[0];
    if (clip) mixer.clipAction(clip).play();
    return {mixer, height0: size.y || 1, center, base: box.min.y};
  }, [gltf, animation]);
  // the model animation moves with the frame (deterministic: setTime)
  if (ready) ready.mixer.setTime(time);
  useEffect(() => {
    if (!ready) return;
    advance(performance.now());
    const id = requestAnimationFrame(() => continueRender(handle));
    return () => cancelAnimationFrame(id);
  }, [ready, advance, handle]);
  if (!gltf || !ready) return null;
  const k = height / ready.height0;
  return (
    <group scale={[k, k, k]}>
      <primitive object={gltf.scene} position={[-ready.center.x, -ready.base, -ready.center.z]} />
    </group>
  );
};

export const ObjectInHand: React.FC<Base & ObjectInHandProps> = ({
  shots,
  from,
  frames,
  model,
  animation,
  hand = 'auto',
  scale = 1,
  offset = [0, 0],
  spin = 0,
  turn = 0,
  shadow = true,
  critter,
}) => {
  const {frame, fps, at} = useTrackingContext(shots, from);
  const {width: W, height: H} = useVisual();
  const out = useExitFade(frames, 8);
  const a = anchorOnHand(at, hand, W, H);
  const enter = spring({frame, fps, config: {damping: 12, stiffness: 140}});
  const heightPx = (a?.size ?? 0) * 1.25 * scale;
  const x = (a?.x ?? 0) + offset[0] * (a?.size ?? 0);
  const y = (a?.y ?? 0) - offset[1] * (a?.size ?? 0) - (a?.size ?? 0) * 0.12;
  const vis = (a?.visible ?? 0) * out;
  const yaw = ((turn + (frame / fps / 60) * spin * 360) * Math.PI) / 180;
  const show = !!a && vis > 0.01;

  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      {show && shadow ? (
        <svg width={W} height={H} style={{position: 'absolute', inset: 0}}>
          <defs>
            <filter id={`shadow-${from}`}>
              <feGaussianBlur stdDeviation={heightPx * 0.05} />
            </filter>
          </defs>
          <ellipse cx={x} cy={y + heightPx * 0.02} rx={heightPx * 0.32 * enter} ry={heightPx * 0.07 * enter} fill="#000" opacity={0.45 * vis} filter={`url(#shadow-${from})`} />
        </svg>
      ) : null}
      <AbsoluteFill style={{opacity: show ? vis : 0}}>
        <ThreeCanvas orthographic width={W} height={H} camera={{position: [0, 0, 3000], near: 1, far: 8000, zoom: 1}} gl={{alpha: true}}>
          <ambientLight intensity={1.1} />
          <hemisphereLight args={['#fff6e0', '#4a4f57', 1.2]} />
          <directionalLight position={[-400, 800, 1200]} intensity={2.4} />
          <directionalLight position={[600, 200, 800]} intensity={0.8} color="#bfe9ff" />
          {show ? (
            <group position={[x - W / 2, H / 2 - y, 0]} rotation={[0, 0, -(a!.roll)]}>
              <group rotation={[0.12, yaw, 0]} scale={[enter, enter, enter]}>
                {model ? (
                  <AnimatedModel file={model} animation={animation} height={heightPx} time={frame / fps} />
                ) : (
                  <group scale={[heightPx / CRITTER_HEIGHT, heightPx / CRITTER_HEIGHT, heightPx / CRITTER_HEIGHT]}>
                    <Critter {...(critter ?? {})} />
                  </group>
                )}
              </group>
            </group>
          ) : null}
        </ThreeCanvas>
      </AbsoluteFill>
      {show ? <Sparkles x={x} y={y - heightPx * 0.5} r={heightPx * 0.7} frame={frame} /> : null}
    </AbsoluteFill>
  );
};

/** Sparks when the object arrives (first 18 frames). */
const Sparkles: React.FC<{x: number; y: number; r: number; frame: number}> = ({x, y, r, frame}) => {
  const {width: W, height: H, accent} = useVisual();
  if (frame > 18) return null;
  const p = interpolate(frame, [0, 18], [0, 1]);
  return (
    <svg width={W} height={H} style={{position: 'absolute', inset: 0}}>
      {Array.from({length: 14}).map((_, i) => {
        const ang = random(`b${i}`) * Math.PI * 2;
        const d = r * (0.3 + 0.9 * p) * (0.6 + random(`r${i}`) * 0.6);
        return <circle key={i} cx={x + Math.cos(ang) * d} cy={y + Math.sin(ang) * d} r={(1 - p) * 7 + 1} fill={i % 2 ? accent : '#FFFFFF'} opacity={1 - p} />;
      })}
    </svg>
  );
};

export type {TrackingData};
