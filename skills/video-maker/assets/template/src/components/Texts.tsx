import React from 'react';
import {AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig} from 'freemotion';
import {aboveCaptions, useVisual} from '../context';
import {colors, font, translucent} from '../theme';

/** Smooth exit over the last frames of an overlay. */
export const useExitFade = (frames: number, dur = 8) => {
  const frame = useCurrentFrame();
  return interpolate(frame, [frames - dur, frames], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
};

/** Highlights parts between *asterisks* with the accent color. */
export const MarkedText: React.FC<{text: string; color: string}> = ({text, color}) => {
  const parts = text.split(/(\*[^*]+\*)/g).filter(Boolean);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('*') && p.endsWith('*') ? (
          <span key={i} style={{color}}>
            {p.slice(1, -1)}
          </span>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
};

// ---------------------------------------------------------------- Title

export const Title: React.FC<{text: string; subtitle?: string; style?: 'opening' | 'chapter'; kicker?: string; number?: number; frames: number}> = ({
  text,
  subtitle,
  style = 'opening',
  kicker,
  number,
  frames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const visual = useVisual();
  const {k, accent, vertical} = visual;
  const out = useExitFade(frames, 10);
  const e = spring({frame, fps, config: {damping: 200}, durationInFrames: 18});
  const bar = spring({frame: frame - 8, fps, config: {damping: 200}, durationInFrames: 16});

  const tag = kicker ?? number;
  if (style === 'chapter') {
    return (
      <AbsoluteFill style={{justifyContent: 'flex-end', padding: `${aboveCaptions(visual) * k}px ${90 * k}px`, opacity: out}}>
        <div style={{transform: `translateX(${(1 - e) * -120 * k}px)`, opacity: e}}>
          {tag !== undefined ? (
            <div
              style={{
                width: 'fit-content',
                background: accent,
                color: colors.graphite,
                fontFamily: font.title,
                fontWeight: 900,
                fontSize: 40 * k,
                padding: `${6 * k}px ${18 * k}px`,
                letterSpacing: 3 * k,
                textTransform: 'uppercase',
              }}
            >
              {tag}
            </div>
          ) : null}
          <div
            style={{
              marginTop: 10 * k,
              background: translucent(colors.graphite, 0.88),
              color: colors.paper,
              fontFamily: font.title,
              fontWeight: 800,
              fontSize: 84 * k,
              lineHeight: 1.02,
              padding: `${14 * k}px ${26 * k}px`,
              borderLeft: `${8 * k}px solid ${accent}`,
              maxWidth: '80%',
              width: 'fit-content',
              textTransform: 'uppercase',
            }}
          >
            <MarkedText text={text} color={accent} />
          </div>
          {subtitle ? (
            <div style={{marginTop: 8 * k, color: colors.paper, fontFamily: font.text, fontWeight: 600, fontSize: 36 * k, textShadow: `0 2px 8px ${colors.shadow}`}}>{subtitle}</div>
          ) : null}
        </div>
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'center',
        alignItems: 'center',
        background: `radial-gradient(ellipse at center, ${translucent(colors.graphite, 0.35 * out)} 0%, ${translucent(colors.graphite, 0.75 * out)} 100%)`,
      }}
    >
      <div style={{textAlign: 'center', opacity: e * out, transform: `scale(${0.92 + 0.08 * e})`, maxWidth: '86%'}}>
        <div
          style={{
            color: colors.paper,
            fontFamily: font.title,
            fontWeight: 900,
            fontSize: (vertical ? 120 : 140) * k,
            lineHeight: 0.95,
            textTransform: 'uppercase',
            letterSpacing: 1 * k,
            textShadow: `0 ${6 * k}px ${24 * k}px rgba(0,0,0,0.6)`,
          }}
        >
          <MarkedText text={text} color={accent} />
        </div>
        <div style={{height: 12 * k, background: accent, margin: `${22 * k}px auto 0`, width: `${bar * 60}%`}} />
        {subtitle ? (
          <div style={{marginTop: 20 * k, color: colors.paper, fontFamily: font.text, fontWeight: 600, fontSize: 44 * k, opacity: bar}}>{subtitle}</div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- Info text (lower third)

export const InfoText: React.FC<{text: string; subtitle?: string; side?: 'left' | 'right'; frames: number}> = ({text, subtitle, side = 'left', frames}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const visual = useVisual();
  const {k, accent} = visual;
  const e = spring({frame, fps, config: {damping: 18, stiffness: 160}});
  const out = useExitFade(frames);
  const dir = side === 'left' ? -1 : 1;
  return (
    <AbsoluteFill
      style={{
        justifyContent: 'flex-end',
        alignItems: side === 'left' ? 'flex-start' : 'flex-end',
        padding: `${aboveCaptions(visual) * k}px ${80 * k}px`,
      }}
    >
      <div style={{display: 'flex', opacity: out, transform: `translateX(${(1 - e) * dir * 80 * k}px)`}}>
        <div style={{width: 10 * k, background: accent, transform: `scaleY(${e})`, transformOrigin: 'bottom'}} />
        <div style={{background: translucent(colors.graphite, 0.86), padding: `${14 * k}px ${26 * k}px`, maxWidth: 900 * k, opacity: e}}>
          <div style={{color: colors.paper, fontFamily: font.text, fontWeight: 700, fontSize: 46 * k, lineHeight: 1.15}}>
            <MarkedText text={text} color={accent} />
          </div>
          {subtitle ? <div style={{color: colors.steel, fontFamily: font.text, fontWeight: 600, fontSize: 32 * k, marginTop: 4 * k}}>{subtitle}</div> : null}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- On-screen hook

export const Hook: React.FC<{text: string; frames: number}> = ({text, frames}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k, accent, vertical} = useVisual();
  const leave = interpolate(frame, [frames - 8, frames], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  // words come in one by one, fast (3 frames apart)
  const tokens = text.split(/\s+/).filter(Boolean);
  let marked = false;
  return (
    <AbsoluteFill
      style={{
        justifyContent: vertical ? 'flex-start' : 'center',
        alignItems: 'center',
        paddingTop: vertical ? 300 * k : 0,
        background: `linear-gradient(180deg, ${translucent(colors.graphite, 0.7 * (1 - leave))} 0%, ${translucent(colors.graphite, 0)} 70%)`,
      }}
    >
      <div
        style={{
          maxWidth: vertical ? '88%' : '78%',
          textAlign: 'center',
          fontFamily: font.title,
          fontWeight: 900,
          fontSize: (vertical ? 118 : 128) * k,
          lineHeight: 1.0,
          textTransform: 'uppercase',
          color: colors.paper,
          transform: `translateY(${leave * -60 * k}px)`,
          opacity: 1 - leave,
          WebkitTextStroke: `${3 * k}px ${colors.graphite}`,
          paintOrder: 'stroke fill',
          textShadow: `0 ${8 * k}px ${30 * k}px rgba(0,0,0,0.65)`,
        }}
      >
        {tokens.map((tk, i) => {
          const opens = tk.startsWith('*');
          const closes = tk.endsWith('*');
          const inside = marked || opens;
          if (opens) marked = true;
          if (closes) marked = false;
          const s = spring({frame: frame - i * 3, fps, config: {damping: 12, stiffness: 220}});
          return (
            <span
              key={i}
              style={{
                display: 'inline-block',
                margin: '0 0.14em',
                color: inside ? accent : undefined,
                transform: `scale(${interpolate(s, [0, 1], [0.4, 1])})`,
                opacity: interpolate(s, [0, 0.3], [0, 1], {extrapolateRight: 'clamp'}),
              }}
            >
              {tk.replace(/\*/g, '')}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

// ---------------------------------------------------------------- Impact word (goes BEHIND the person)

export const ImpactWord: React.FC<{text: string; color?: string; frames: number}> = ({text, color, frames}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k, accent, vertical} = useVisual();
  const e = spring({frame, fps, config: {damping: 14, stiffness: 120}});
  const out = useExitFade(frames, 10);
  const drift = interpolate(frame, [0, frames], [0, 1], {easing: Easing.out(Easing.quad)});
  const size = Math.min((vertical ? 300 : 400) * k, ((vertical ? 1000 : 1800) * k) / Math.max(3, text.length * 0.55));
  return (
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', opacity: out}}>
      <div
        style={{
          fontFamily: font.title,
          fontWeight: 900,
          fontSize: size,
          lineHeight: 0.85,
          color: color ?? accent,
          textTransform: 'uppercase',
          letterSpacing: interpolate(drift, [0, 1], [-2, 6]) * k,
          transform: `scale(${interpolate(e, [0, 1], [1.5, 1]) * (1 + drift * 0.04)})`,
          opacity: interpolate(e, [0, 0.4], [0, 1], {extrapolateRight: 'clamp'}),
          textShadow: `0 ${10 * k}px ${40 * k}px rgba(0,0,0,0.45)`,
          whiteSpace: 'nowrap',
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};
