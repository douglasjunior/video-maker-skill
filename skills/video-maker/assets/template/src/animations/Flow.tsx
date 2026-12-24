import {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'freemotion';
import {useVisual} from '../context';
import {spring} from '../spring';
import {colors, font} from '../theme';
import {type AnimationProps, cue} from './registry';

type Step = {label: string; detail?: string};

/** Steps that lead to one another. Each enters on the cue "step1", "step2"…; the current one is lit. */
export const Flow = ({width, height, cues, title, steps}: AnimationProps & {title?: string; steps: Step[]}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k: base, accent} = useVisual();
  const k = height > width ? base * 1.5 : base; // read on a phone, at arm's length
  const column = height > width;
  const starts = steps.map((_, i) => cue(cues, `step${i + 1}`, Math.round((0.3 + 0.8 * i) * fps)));
  const current = starts.reduce((last, start, i) => (frame >= start ? i : last), -1);
  return (
    <AbsoluteFill style={{width, height, background: colors.graphite, justifyContent: 'center', alignItems: 'center', gap: 60 * k, fontFamily: font.text, padding: 70 * k, boxSizing: 'border-box'}}>
      {title ? <div style={{color: colors.paper, fontFamily: font.title, fontWeight: 800, fontSize: 76 * k, lineHeight: 1, textAlign: 'center'}}>{title}</div> : null}
      <div style={{display: 'flex', flexDirection: column ? 'column' : 'row', alignItems: 'center', justifyContent: 'center', gap: 22 * k, maxWidth: '100%'}}>
        {steps.map((step, i) => {
          const e = spring({frame: frame - starts[i], fps, config: {damping: 200}, durationInFrames: Math.round(0.5 * fps)});
          const lit = i === current;
          return (
            <div key={step.label} style={{display: 'flex', flexDirection: column ? 'column' : 'row', alignItems: 'center', gap: 22 * k, opacity: e, transform: column ? `translateY(${(1 - e) * 30 * k}px)` : `translateX(${(1 - e) * -30 * k}px)`}}>
              {i > 0 ? <Arrow size={44 * k} down={column} color={lit ? accent : colors.steel} /> : null}
              <div style={{background: lit ? accent : colors.lightGraphite, color: lit ? colors.graphite : colors.paper, padding: `${26 * k}px ${34 * k}px`, textAlign: 'center', minWidth: 200 * k}}>
                <div style={{fontWeight: 800, fontSize: 42 * k, lineHeight: 1.1}}>{step.label}</div>
                {step.detail ? <div style={{fontWeight: 600, fontSize: 28 * k, marginTop: 8 * k, opacity: 0.85}}>{step.detail}</div> : null}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

const Arrow = ({size, down, color}: {size: number; down: boolean; color: string}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={3} strokeLinecap="square" style={{transform: down ? 'rotate(90deg)' : undefined, flexShrink: 0}}>
    <path d="M3 12h17M13 5l7 7-7 7" />
  </svg>
);
