import React from 'react';
import {AbsoluteFill, Easing, Freeze, Img, Video, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'freemotion';
import type {ShotCalc} from '../timeline';
import {DUCK_RAMP, badgeText, duckedVolume} from '../timeline';
import {useVisual} from '../context';
import {colors, font, translucent} from '../theme';

type MediaProps = {
  sc: ShotCalc;
  /** swaps the source (e.g. cut-out video with alpha) keeping the same framing */
  src?: string;
  transparent?: boolean;
  /** shot frames already elapsed when this media starts (so the zoom continues the same) */
  offset?: number;
  /** alternative trimBefore (frames) */
  initialCut?: number;
  /** forces mute */
  muted?: boolean;
  /** narration interval in frames, relative to the scene (the clip's sound ducks under it) */
  narration?: {from: number; frames: number} | null;
  /** does not draw the blurred background of "contain" mode */
  noBackground?: boolean;
};

/** Slow-zoom scale at a frame of the shot (also used by tracking to glue the drawing to the body). */
export function zoomAtFrame(sc: ShotCalc, frame: number): number {
  const t = sc.shot;
  const total = sc.frozen ? sc.frozenFrame + 1 : sc.frames;
  const prog = interpolate(frame, [0, Math.max(1, total - 1)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.inOut(Easing.quad),
  });
  return interpolate(prog, [0, 1], [t.zoom?.from ?? 1, t.zoom?.to ?? t.zoom?.from ?? 1]);
}

/** Video with slow zoom + focus point, fit, rotation and mirror. */
export const FramedMedia: React.FC<MediaProps> = ({sc, src, transparent, offset = 0, initialCut, muted, noBackground, narration}) => {
  const frame = useCurrentFrame() + offset;
  const {fps} = useVideoConfig();
  const t = sc.shot;
  const z = zoomAtFrame(sc, frame);
  const [fx, fy] = t.zoom?.focus ?? [0.5, 0.5];
  const rot = (((t.rotation ?? 0) % 360) + 360) % 360;
  const sideways = rot === 90 || rot === 270;
  const objectFit = t.fit === 'contain' ? 'contain' : 'cover';
  const spoken: [number, number][] = narration ? [[narration.from - sc.from, narration.from - sc.from + narration.frames]] : [];
  const volume = muted || sc.frozen ? 0 : duckedVolume(frame, spoken, fps, sc.volume, sc.volumeUnderSpeech, DUCK_RAMP);
  const file = staticFile(src ?? t.clip);
  const trim = initialCut ?? sc.initialCut;

  const video = (style: React.CSSProperties, background: boolean) => (
    <Video
      src={file}
      trimBefore={trim > 0 ? trim : undefined}
      playbackRate={sc.rate}
      volume={background ? 0 : volume}
      transparent={transparent}
      style={style}
    />
  );

  // a 90/270 rotation swaps the width and height of the video box
  const box: React.CSSProperties = {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: sideways ? 'var(--h)' : '100%',
    height: sideways ? 'var(--w)' : '100%',
    transform: `translate(-50%, -50%)${rot ? ` rotate(${rot}deg)` : ''}`,
  };

  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <AbsoluteFill
        style={{
          transform: `scale(${z})${t.mirror ? ' scaleX(-1)' : ''}`,
          transformOrigin: `${fx * 100}% ${fy * 100}%`,
        }}
      >
        {objectFit === 'contain' && !noBackground && !transparent ? (
          <AbsoluteFill style={{filter: 'blur(38px) brightness(0.55) saturate(1.1)', transform: 'scale(1.15)'}}>
            {video({width: '100%', height: '100%', objectFit: 'cover'}, true)}
          </AbsoluteFill>
        ) : null}
        <AbsoluteFill>
          <div style={box}>
            {video({width: '100%', height: '100%', objectFit}, false)}
          </div>
        </AbsoluteFill>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/** Full shot: background replacement (with cutout), frozen frame and speed badge. */
export const Shot: React.FC<{sc: ShotCalc; narration?: {from: number; frames: number} | null}> = ({sc, narration}) => {
  const {width, height} = useVisual();
  const t = sc.shot;
  const vars = {'--w': `${width}px`, '--h': `${height}px`} as React.CSSProperties;

  let content: React.ReactNode;
  if (t.replaceBackground && t.cutout) {
    const isColor = t.replaceBackground.startsWith('#');
    // the original video only provides the audio: its picture is hidden behind the new background
    content = (
      <>
        {sc.volume > 0 && !sc.frozen ? (
          <AbsoluteFill style={{opacity: 0}}>
            <FramedMedia sc={sc} narration={narration} noBackground />
          </AbsoluteFill>
        ) : null}
        {isColor ? (
          <AbsoluteFill style={{background: t.replaceBackground}} />
        ) : (
          <Img src={staticFile(t.replaceBackground)} style={{position: 'absolute', width: '100%', height: '100%', objectFit: 'cover'}} />
        )}
        <FramedMedia sc={sc} src={t.cutout} transparent muted noBackground />
      </>
    );
  } else {
    content = <FramedMedia sc={sc} narration={narration} />;
  }

  return (
    <AbsoluteFill style={vars}>
      {sc.frozen ? <Freeze frame={sc.frozenFrame}>{content}</Freeze> : content}
      {sc.badge ? <SpeedBadge value={sc.badge} /> : null}
    </AbsoluteFill>
  );
};

/** "4×" badge that shows up by itself on sped-up segments. */
export const SpeedBadge: React.FC<{value: number}> = ({value}) => {
  const frame = useCurrentFrame();
  const {k, accent} = useVisual();
  const enter = interpolate(frame, [0, 6], [0, 1], {extrapolateRight: 'clamp'});
  return (
    <div
      style={{
        position: 'absolute',
        top: 48 * k,
        right: 56 * k,
        display: 'flex',
        alignItems: 'center',
        gap: 10 * k,
        padding: `${8 * k}px ${18 * k}px`,
        background: translucent(colors.graphite, 0.82),
        border: `${3 * k}px solid ${accent}`,
        borderRadius: 6 * k,
        color: colors.paper,
        fontFamily: font.title,
        fontWeight: 800,
        fontSize: 46 * k,
        letterSpacing: 1,
        opacity: enter,
        transform: `translateY(${(1 - enter) * -20 * k}px)`,
      }}
    >
      <svg width={30 * k} height={30 * k} viewBox="0 0 24 24">
        <path d="M3 5l9 7-9 7V5zm9 0l9 7-9 7V5z" fill={accent} />
      </svg>
      {badgeText(value)}
    </div>
  );
};
