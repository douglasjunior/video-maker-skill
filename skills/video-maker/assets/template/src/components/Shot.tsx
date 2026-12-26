import React from 'react';
import {AbsoluteFill, Freeze, Img, Video, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'freemotion';
import {framingAtFrame} from '../framing';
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

/** Shot media with animated framing. */
export const FramedMedia: React.FC<MediaProps> = ({sc, src, transparent, offset = 0, initialCut, muted, noBackground, narration}) => {
  const frame = useCurrentFrame() + offset;
  const {fps} = useVideoConfig();
  const t = sc.shot;
  const {scale, focus, rotation, sideways, mirror, objectFit, objectPosition} = framingAtFrame(sc, frame);
  const percent = ([x, y]: [number, number]) => `${x * 100}% ${y * 100}%`;
  const spoken: [number, number][] = narration ? [[narration.from - sc.from, narration.from - sc.from + narration.frames]] : [];
  const volume = muted || sc.frozen ? 0 : duckedVolume(frame, spoken, fps, sc.volume, sc.volumeUnderSpeech, DUCK_RAMP);
  const file = staticFile(t.image === undefined ? src ?? t.clip : t.image);
  const trim = initialCut ?? sc.initialCut;

  const media = (style: React.CSSProperties, background: boolean) => t.image !== undefined ? (
    <Img src={file} style={style} />
  ) : (
    <Video
      src={file}
      trimBefore={trim > 0 ? trim : undefined}
      playbackRate={sc.rate}
      volume={background ? 0 : volume}
      transparent={transparent}
      style={style}
    />
  );

  // a 90/270 rotation swaps the width and height of the media box
  const box: React.CSSProperties = {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: sideways ? 'var(--h)' : '100%',
    height: sideways ? 'var(--w)' : '100%',
    transform: `translate(-50%, -50%)${rotation ? ` rotate(${rotation}deg)` : ''}`,
  };

  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <AbsoluteFill
        style={{
          transform: `scale(${scale})`,
          transformOrigin: percent(focus),
        }}
      >
        <AbsoluteFill style={{transform: mirror ? 'scaleX(-1)' : undefined, transformOrigin: 'center'}}>
          {objectFit === 'contain' && !noBackground && !transparent ? (
            <AbsoluteFill style={{filter: 'blur(38px) brightness(0.55) saturate(1.1)', transform: 'scale(1.15)'}}>
              {media({width: '100%', height: '100%', objectFit: 'cover'}, true)}
            </AbsoluteFill>
          ) : null}
          <div style={box}>
            {media({width: '100%', height: '100%', objectFit, objectPosition: percent(objectPosition)}, false)}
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
  if (t.clip && t.replaceBackground && t.cutout) {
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
