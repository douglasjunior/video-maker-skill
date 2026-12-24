import React, {useMemo} from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import type {Word} from '../types';
import {CAPTION_SIZE, captionBottom, useVisual} from '../context';
import {colors, font} from '../theme';

type Block = {words: Word[]; s: number; e: number};

/** Groups words into short blocks for reading (breaks on punctuation, pauses and length). */
export function buildBlocks(words: Word[], maxChars = 32, maxWords = 6): Block[] {
  const blocks: Block[] = [];
  let current: Word[] = [];
  let len = 0;
  const close = () => {
    if (current.length) blocks.push({words: current, s: current[0].s, e: current[current.length - 1].e});
    current = [];
    len = 0;
  };
  words.forEach((w, idx) => {
    const prev = words[idx - 1];
    if (current.length && prev && w.s - prev.e > 0.5) close();
    if (current.length && (len + w.t.length + 1 > maxChars || current.length >= maxWords)) close();
    current.push(w);
    len += w.t.length + 1;
    if (/[.!?…]$/.test(w.t)) close();
    else if (/[,;:]$/.test(w.t) && current.length >= 3) close();
  });
  close();
  return blocks;
}

/**
 * Synced captions. "word" mode: the word lights up when it is spoken (karaoke).
 * "sentence" mode: shows the whole block without highlight.
 * `words` in seconds, relative to the start of the Sequence the captions are in.
 */
export const Captions: React.FC<{words: Word[]; mode?: 'word' | 'sentence'; size?: number; big?: boolean}> = ({
  words,
  mode = 'word',
  size,
  big,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k, accent, vertical} = useVisual();
  const blocks = useMemo(() => buildBlocks(words, big ? 18 : 32, big ? 3 : 6), [words, big]);
  const t = frame / fps;

  const idx = blocks.findIndex((b, i) => {
    const next = blocks[i + 1];
    const until = Math.min(b.e + 0.5, next ? next.s : Infinity);
    return t >= b.s - 0.05 && t < until;
  });
  if (idx < 0) return null;
  const block = blocks[idx];
  const enter = spring({frame: frame - Math.round(block.s * fps), fps, config: {damping: 18, stiffness: 240}, durationInFrames: 8});
  const fs = (size ?? (big ? 96 : CAPTION_SIZE)) * k;

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'flex-end',
        alignItems: 'center',
        paddingBottom: captionBottom(vertical, big) * k,
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          maxWidth: big || vertical ? '88%' : '72%',
          textAlign: 'center',
          fontFamily: big ? font.title : font.text,
          fontWeight: 800,
          fontSize: fs,
          lineHeight: 1.12,
          textTransform: big ? 'uppercase' : undefined,
          transform: `translateY(${(1 - enter) * 14 * k}px)`,
          opacity: interpolate(enter, [0, 0.5], [0, 1], {extrapolateRight: 'clamp'}),
        }}
      >
        {block.words.map((w, i) => {
          const next = block.words[i + 1];
          const active = mode === 'word' && t >= w.s && t < (next ? next.s : w.e + 0.3);
          const spoken = mode === 'word' && t >= w.s;
          const pop = active ? spring({frame: frame - Math.round(w.s * fps), fps, config: {damping: 12, stiffness: 300}, durationInFrames: 6}) : 0;
          return (
            <span
              key={i}
              style={{
                display: 'inline-block',
                margin: '0 0.16em',
                color: active ? (big ? colors.graphite : accent) : colors.paper,
                background: active && big ? accent : undefined,
                padding: big ? `0 ${10 * k}px` : undefined,
                borderRadius: big ? 6 * k : undefined,
                opacity: mode === 'word' && !spoken ? 0.85 : 1,
                transform: `scale(${1 + 0.08 * pop})`,
                WebkitTextStroke: active && big ? undefined : `0.07em ${colors.graphite}`,
                paintOrder: 'stroke fill',
                textShadow: `0 ${4 * k}px ${14 * k}px rgba(0,0,0,0.55)`,
              }}
            >
              {w.t}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
