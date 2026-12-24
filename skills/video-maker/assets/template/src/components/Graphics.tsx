import React from 'react';
import {AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig} from 'freemotion';
import type {ItemCalc} from '../timeline';
import {useVisual} from '../context';
import {colors, font, translucent} from '../theme';
import {MarkedText, useExitFade} from './Texts';

// ---------------------------------------------------------------- Highlight (dims around and circles a point)

export const Highlight: React.FC<{x: number; y: number; radius?: number; label?: string; dim?: number; frames: number}> = ({
  x,
  y,
  radius = 0.1,
  label,
  dim = 0.55,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {width, height, k, accent} = useVisual();
  const out = useExitFade(frames, 8);
  const cx = x * width;
  const cy = y * height;
  const r = radius * Math.min(width, height);
  const open = spring({frame, fps, config: {damping: 200}, durationInFrames: 14});
  const stroke = interpolate(frame, [4, 22], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic)});
  const pulse = 1 + 0.03 * Math.sin((frame / fps) * Math.PI * 2 * 0.8);
  const circ = 2 * Math.PI * r;
  const labelE = interpolate(frame, [16, 28], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  // the label goes to the side with more room
  const toRight = x < 0.6;
  const upward = y > 0.35;
  const lx = cx + (toRight ? 1 : -1) * (r + 70 * k);
  const ly = cy + (upward ? -1 : 1) * (r * 0.6 + 50 * k);
  const maskId = `hole-${Math.round(x * 1000)}-${Math.round(y * 1000)}`;
  return (
    <AbsoluteFill style={{opacity: out}}>
      <svg width={width} height={height} style={{position: 'absolute', inset: 0}}>
        <defs>
          <radialGradient id={`${maskId}-g`} cx={cx} cy={cy} r={r * 1.25} gradientUnits="userSpaceOnUse">
            <stop offset="0.78" stopColor="black" />
            <stop offset="1" stopColor="white" />
          </radialGradient>
          <mask id={maskId}>
            <rect width={width} height={height} fill={`url(#${maskId}-g)`} />
          </mask>
        </defs>
        <rect width={width} height={height} fill={`rgba(0,0,0,${dim * open})`} mask={`url(#${maskId})`} />
        <circle
          cx={cx}
          cy={cy}
          r={r * pulse}
          fill="none"
          stroke={accent}
          strokeWidth={8 * k}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={circ * (1 - stroke)}
          transform={`rotate(-110 ${cx} ${cy})`}
          style={{filter: `drop-shadow(0 0 ${6 * k}px rgba(0,0,0,0.6))`}}
        />
        {label ? (
          <line
            x1={cx + (toRight ? 1 : -1) * r * 0.75}
            y1={cy + (upward ? -1 : 1) * r * 0.65}
            x2={interpolate(labelE, [0, 1], [cx + (toRight ? 1 : -1) * r * 0.75, lx])}
            y2={interpolate(labelE, [0, 1], [cy + (upward ? -1 : 1) * r * 0.65, ly])}
            stroke={accent}
            strokeWidth={4 * k}
          />
        ) : null}
      </svg>
      {label ? (
        <div
          style={{
            position: 'absolute',
            left: toRight ? lx : undefined,
            right: toRight ? undefined : width - lx,
            top: ly - 32 * k,
            background: accent,
            color: colors.graphite,
            fontFamily: font.title,
            fontWeight: 800,
            fontSize: 44 * k,
            padding: `${4 * k}px ${16 * k}px`,
            whiteSpace: 'nowrap',
            opacity: labelE,
            transform: `scale(${0.8 + 0.2 * labelE})`,
            transformOrigin: toRight ? 'left center' : 'right center',
          }}
        >
          {label}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- List / checklist timed to the speech

export const List: React.FC<{title?: string; items: ItemCalc[]; side?: 'left' | 'right'; check?: boolean; frames: number}> = ({
  title,
  items,
  side = 'right',
  check = true,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k, accent, vertical} = useVisual();
  const out = useExitFade(frames, 10);
  const e = spring({frame, fps, config: {damping: 200}, durationInFrames: 14});
  return (
    <AbsoluteFill
      style={{
        justifyContent: vertical ? 'flex-start' : 'center',
        alignItems: side === 'right' ? 'flex-end' : 'flex-start',
        padding: vertical ? `${360 * k}px ${60 * k}px` : `0 ${80 * k}px`,
        opacity: out,
      }}
    >
      <div
        style={{
          background: translucent(colors.graphite, 0.9),
          borderTop: `${8 * k}px solid ${accent}`,
          padding: `${24 * k}px ${34 * k}px ${28 * k}px`,
          minWidth: 560 * k,
          maxWidth: vertical ? '100%' : 760 * k,
          transform: `translateX(${(1 - e) * (side === 'right' ? 1 : -1) * 100 * k}px)`,
          opacity: e,
          boxShadow: `0 ${12 * k}px ${40 * k}px rgba(0,0,0,0.45)`,
        }}
      >
        {title ? (
          <div style={{fontFamily: font.title, fontWeight: 800, fontSize: 54 * k, color: accent, textTransform: 'uppercase', marginBottom: 14 * k}}>{title}</div>
        ) : null}
        {items.map((it, i) => {
          const s = spring({frame: frame - it.frame, fps, config: {damping: 16, stiffness: 170}});
          const tick = interpolate(frame - it.frame, [4, 14], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
          return (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 18 * k,
                margin: `${10 * k}px 0`,
                opacity: interpolate(s, [0, 0.4], [0, 1], {extrapolateRight: 'clamp'}),
                transform: `translateX(${(1 - s) * 40 * k}px)`,
              }}
            >
              <svg width={44 * k} height={44 * k} viewBox="0 0 44 44" style={{flexShrink: 0}}>
                <rect x="3" y="3" width="38" height="38" rx="4" fill="none" stroke={accent} strokeWidth="4" />
                {check ? (
                  <path d="M11 23l8 8 15-17" fill="none" stroke={accent} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="40" strokeDashoffset={40 * (1 - tick)} />
                ) : null}
              </svg>
              <div style={{fontFamily: font.text, fontWeight: 700, fontSize: 44 * k, color: colors.paper, lineHeight: 1.15}}>
                <MarkedText text={it.text} color={accent} />
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- Image / diagram

export const Image: React.FC<{file: string; position?: 'full' | 'right' | 'left' | 'corner'; caption?: string; frames: number}> = ({
  file,
  position = 'full',
  caption,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k, accent, width, height} = useVisual();
  const out = useExitFade(frames, 10);
  const e = spring({frame, fps, config: {damping: 200}, durationInFrames: 16});
  const kb = interpolate(frame, [0, frames], [1, 1.06]);
  const src = staticFile(file);

  if (position === 'full') {
    return (
      <AbsoluteFill style={{background: colors.graphite, opacity: Math.min(e, out), justifyContent: 'center', alignItems: 'center'}}>
        <Img src={src} style={{width: '100%', height: '100%', objectFit: 'contain', transform: `scale(${kb})`}} />
        {caption ? <ImageCaption text={caption} /> : null}
      </AbsoluteFill>
    );
  }
  const corner = position === 'corner';
  const w = corner ? width * 0.3 : width * 0.44;
  const h = corner ? height * 0.3 : height * 0.7;
  const pos: React.CSSProperties =
    position === 'left' ? {left: 70 * k, top: (height - h) / 2} : position === 'right' ? {right: 70 * k, top: (height - h) / 2} : {right: 50 * k, top: 50 * k};
  return (
    <AbsoluteFill style={{opacity: out}}>
      <div
        style={{
          position: 'absolute',
          ...pos,
          width: w,
          height: h,
          background: colors.paper,
          border: `${6 * k}px solid ${accent}`,
          boxShadow: `0 ${16 * k}px ${50 * k}px rgba(0,0,0,0.5)`,
          transform: `translateY(${(1 - e) * 60 * k}px) rotate(${(1 - e) * -2}deg)`,
          opacity: e,
          overflow: 'hidden',
        }}
      >
        <Img src={src} style={{width: '100%', height: '100%', objectFit: 'contain', transform: `scale(${kb})`}} />
      </div>
      {caption ? <ImageCaption text={caption} /> : null}
    </AbsoluteFill>
  );
};

const ImageCaption: React.FC<{text: string}> = ({text}) => {
  const {k} = useVisual();
  return (
    <div
      style={{
        position: 'absolute',
        bottom: 60 * k,
        left: 0,
        right: 0,
        textAlign: 'center',
        fontFamily: font.text,
        fontWeight: 600,
        fontSize: 34 * k,
        color: colors.paper,
        textShadow: '0 2px 10px rgba(0,0,0,0.8)',
      }}
    >
      {text}
    </div>
  );
};
