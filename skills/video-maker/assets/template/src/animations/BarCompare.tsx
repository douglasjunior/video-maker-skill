import {AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {useVisual} from '../context';
import {spring} from '../spring';
import {colors, font} from '../theme';
import {type AnimationProps, cue} from './registry';

type Bar = {label: string; value: number; highlight?: boolean};

/** Compares two or more real values. Each bar enters on the cue "bar1", "bar2"… (or one after the other). */
export const BarCompare = ({width, height, cues, title, prefix = '', unit = '', bars}: AnimationProps & {title?: string; prefix?: string; unit?: string; bars: Bar[]}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k: base, accent} = useVisual();
  const k = height > width ? base * 1.5 : base; // read on a phone, at arm's length
  const max = Math.max(...bars.map((b) => b.value), 1e-9);
  return (
    <AbsoluteFill style={{width, height, background: colors.graphite, justifyContent: 'center', padding: `0 ${width * 0.08}px`, boxSizing: 'border-box', gap: 34 * k, fontFamily: font.text}}>
      {title ? <div style={{color: colors.paper, fontFamily: font.title, fontWeight: 800, fontSize: 76 * k, lineHeight: 1, marginBottom: 18 * k}}>{title}</div> : null}
      {bars.map((bar, i) => {
        const e = spring({frame: frame - cue(cues, `bar${i + 1}`, Math.round((0.3 + 0.5 * i) * fps)), fps, config: {damping: 200}, durationInFrames: Math.round(0.9 * fps)});
        const decimals = Number.isInteger(bar.value) ? 0 : 1;
        return (
          <div key={bar.label} style={{opacity: interpolate(e, [0, 0.15], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})}}>
            <div style={{display: 'flex', justifyContent: 'space-between', color: colors.paper, fontWeight: 700, fontSize: 46 * k, marginBottom: 10 * k}}>
              <span>{bar.label}</span>
              <span style={{fontVariantNumeric: 'tabular-nums', color: bar.highlight ? accent : colors.paper}}>
                {prefix}
                {(bar.value * e).toFixed(decimals)}
                {unit ? ` ${unit}` : ''}
              </span>
            </div>
            <div style={{height: 38 * k, background: colors.lightGraphite}}>
              <div style={{height: '100%', width: `${(bar.value / max) * 100 * e}%`, background: bar.highlight ? accent : colors.steel}} />
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
