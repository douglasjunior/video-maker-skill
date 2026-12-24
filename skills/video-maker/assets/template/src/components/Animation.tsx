import {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'freemotion';
import {ANIMATIONS} from '../animations/registry';
import {useVisual} from '../context';
import {spring} from '../spring';
import {colors, font} from '../theme';
import {useExitFade} from './Texts';

type Props = {name: string; props?: Record<string, unknown>; screen?: 'full' | 'window'; cues?: Record<string, number>; frames: number};

/** Explanatory animation from src/animations/registry.tsx, full screen or in a window over the footage. */
export const Animation = ({name, props, screen = 'full', cues = {}, frames}: Props) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {width, height, k, accent, vertical} = useVisual();
  const out = useExitFade(frames, 8);
  const Component = ANIMATIONS[name];
  if (!Component) {
    return (
      <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', background: colors.graphite}}>
        <div style={{color: colors.alert, fontFamily: font.text, fontSize: 48 * k}}>animation "{name}" does not exist in src/animations/registry.tsx</div>
      </AbsoluteFill>
    );
  }
  if (screen === 'full') {
    return (
      <AbsoluteFill>
        <Component {...props} width={width} height={height} frames={frames} cues={cues} />
      </AbsoluteFill>
    );
  }
  const w = Math.round(width * (vertical ? 0.88 : 0.5));
  const h = Math.round(height * (vertical ? 0.36 : 0.6));
  const e = spring({frame, fps, config: {damping: 200}, durationInFrames: 14});
  return (
    <AbsoluteFill style={{opacity: out * e}}>
      <div style={{position: 'absolute', overflow: 'hidden', width: w, height: h, left: vertical ? (width - w) / 2 : width - w - 70 * k, top: vertical ? height * 0.16 : (height - h) / 2, border: `${6 * k}px solid ${accent}`}}>
        <Component {...props} width={w} height={h} frames={frames} cues={cues} />
      </div>
    </AbsoluteFill>
  );
};
