import React, {useMemo} from 'react';
import {AbsoluteFill, Sequence, interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {Captions} from './components/Captions';
import {Hook} from './components/Texts';
import {VisualContext} from './context';
import {roundHalf, type Timeline} from './timeline';
import {colors} from './theme';
import type {Word, Project, Short as TShort} from './types';
import {Video} from './Video';

/** 9:16 version of a segment of the long video: reframes following the action, big captions and a hook. */
export const Short: React.FC<{project: Project; timeline: Timeline; short: TShort}> = ({project, timeline, short}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const {width: srcWidth, height: srcHeight} = project.format;
  const k = height / srcHeight; // enlarges the 16:9 until it covers the 9:16 height
  const scaledWidth = srcWidth * k;
  const t = frame / fps;

  const points = short.reframe?.length ? short.reframe : [{t: 0, x: 0.5}];
  const xs = points.map((p) => p.t);
  const x = points.length === 1 ? points[0].x : interpolate(t, xs, points.map((p) => p.x), {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const offset = Math.min(0, Math.max(width - scaledWidth, width / 2 - x * scaledWidth));

  const words = useMemo<Word[]>(() => {
    const all: Word[] = [];
    for (const scn of timeline.scenes) {
      const start = scn.start / fps;
      for (const w of scn.words) all.push({t: w.t, s: w.s + start - short.start, e: w.e + start - short.start});
    }
    return all.filter((w) => w.e > 0 && w.s < short.end - short.start);
  }, [timeline, fps, short]);

  const verticalVisual = {accent: project.style?.accentColor ?? colors.weld, k: width / 1080, width, height, vertical: true};

  return (
    <AbsoluteFill style={{background: colors.graphite, overflow: 'hidden'}}>
      <div style={{position: 'absolute', left: offset, top: 0, width: srcWidth, height: srcHeight, transform: `scale(${k})`, transformOrigin: 'top left'}}>
        <Sequence from={-roundHalf(short.start * fps)} layout="none">
          <Video project={project} timeline={timeline} noCaptions />
        </Sequence>
      </div>
      <VisualContext.Provider value={verticalVisual}>
        <Captions words={words} big />
        {short.hook ? (
          <Sequence durationInFrames={Math.round(2.8 * fps)} name="hook" track="text">
            <Hook text={short.hook} frames={Math.round(2.8 * fps)} />
          </Sequence>
        ) : null}
      </VisualContext.Provider>
    </AbsoluteFill>
  );
};
