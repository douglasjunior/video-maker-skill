// Explanatory animations, used by the "animation" overlay (docs/animations.md).
// A new one: create the component, register it here and use {"type": "animation", "name": "..."}.
import type {ComponentType} from 'react';
import {BarCompare} from './BarCompare';
import {Flow} from './Flow';

export type AnimationProps = {
  /** size of the drawing area, in px */
  width: number;
  height: number;
  /** length of the overlay, in frames */
  frames: number;
  /** named moments of the narration (overlay "cues"), in frames; see `cue()` */
  cues: Record<string, number>;
};

/** Frame of a named moment, or the fallback when the overlay does not define it. */
export const cue = (cues: Record<string, number>, name: string, fallback: number): number => cues[name] ?? fallback;

export const ANIMATIONS: Record<string, ComponentType<any>> = {BarCompare, Flow};
