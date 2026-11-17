// Single source of the timing rule: tools/timeline.ts imports it, so the CLI and Remotion always agree.
// Pure function: project.json → frames. No React here.

import type {ListItem, Project, Scene, Shot, Overlay, Word} from './types';

export const PAD_BEFORE = 0.4;
export const PAD_AFTER = 0.6;
export const CHARS_PER_SECOND = 15;
export const MAX_PREVIEW_SPEED = 8;
export const MAX_ZOOM = 1.35;
export const MISSING_IMAGE_THRESHOLD = 0.1; // s

export type ShotCalc = {
  shot: Shot;
  index: number;
  /** start frame relative to the scene */
  from: number;
  frames: number;
  /** effective playbackRate */
  rate: number;
  /** trimBefore in frames (project fps) */
  initialCut: number;
  /** badge number (null = no badge) */
  badge: number | null;
  volume: number;
  /** frozen-frame segment (missing image) */
  frozen: boolean;
  /** frame (local to the shot) to freeze when `frozen` */
  frozenFrame: number;
};

export type ItemCalc = ListItem & {frame: number};

export type OverlayCalc = {
  overlay: Overlay;
  index: number;
  /** relative to the scene */
  from: number;
  frames: number;
  items?: ItemCalc[];
  /** for impactWord: person cutout aligned with the shot underneath */
  cutout?: {src: string; initialCut: number; rate: number; shot: ShotCalc} | null;
};

export type SceneCalc = {
  scene: Scene;
  index: number;
  start: number;
  frames: number;
  factor: number;
  mode: 'speedup' | 'cut' | 'free';
  narration: {from: number; frames: number; estimated: boolean} | null;
  shots: ShotCalc[];
  overlays: OverlayCalc[];
  /** words for captions, in seconds relative to the scene start */
  words: Word[];
  warnings: string[];
};

export type Timeline = {
  fps: number;
  width: number;
  height: number;
  total: number;
  scenes: SceneCalc[];
  /** intervals with speech [start, end) in absolute frames — used for music ducking */
  speech: [number, number][];
  warnings: string[];
};

export const roundHalf = (x: number) => Math.floor(x + 0.5);

export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Finds the first occurrence of `target` (one or more words) and returns the index of the first word. */
export const findWord = (words: Word[], target: string): number => {
  const pieces = normalize(target).split(' ').filter(Boolean);
  if (pieces.length === 0) return -1;
  const norm = words.map((w) => normalize(w.t));
  for (let i = 0; i < norm.length; i++) {
    let ok = true;
    for (let j = 0; j < pieces.length; j++) {
      const n = norm[i + j];
      if (n === undefined) {
        ok = false;
        break;
      }
      // the last piece can be a prefix ("batter" finds "battery")
      if (j === pieces.length - 1 ? !n.startsWith(pieces[j]) : n !== pieces[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
};

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

export const badgeText = (v: number) => (v >= 10 || Math.abs(v - Math.round(v)) < 0.05 ? `${Math.round(v)}×` : `${fmt(v)}×`);

export function computeTimeline(project: Project): Timeline {
  const fps = project.format.fps;
  const padBeforeProj = project.narration?.padBefore ?? PAD_BEFORE;
  const padAfterProj = project.narration?.padAfter ?? PAD_AFTER;
  const defaultAudio = project.originalAudio ?? 0;
  const scenes: SceneCalc[] = [];
  const speech: [number, number][] = [];
  const generalWarnings: string[] = [];
  const ids = new Set<string>();
  let cursor = 0;

  project.scenes.forEach((scene, index) => {
    const warnings: string[] = [];
    if (ids.has(scene.id)) warnings.push(`duplicate id "${scene.id}"`);
    ids.add(scene.id);
    const mode = scene.mode ?? 'speedup';
    const shots = scene.shots ?? [];

    const natural = shots.map((t) => {
      const spd = t.speed && t.speed > 0 ? t.speed : 1;
      const base = t.end - t.start;
      return base > 0 ? base / spd : 0;
    });
    shots.forEach((t, i) => {
      if (!(t.end > t.start)) warnings.push(`shot ${i + 1}: end (${t.end}) is not greater than start (${t.start})`);
      const z = Math.max(t.zoom?.from ?? 1, t.zoom?.to ?? 1);
      if (z > MAX_ZOOM + 1e-9) warnings.push(`shot ${i + 1}: zoom ${fmt(z)} above ${fmt(MAX_ZOOM)} (image loses sharpness)`);
      if (t.replaceBackground && !t.cutout) warnings.push(`shot ${i + 1}: replaceBackground needs "cutout" (run tools/cut_out_person.ts)`);
    });
    const sum = natural.reduce((a, b) => a + b, 0);

    // ---- scene duration
    let narr: SceneCalc['narration'] = null;
    let duration = sum;
    let factor = 1;
    const text = scene.narration?.text?.trim();
    // per-scene pad (narration.padBefore/padAfter) overrides the project one
    const pB = scene.narration?.padBefore ?? padBeforeProj;
    const pA = scene.narration?.padAfter ?? padAfterProj;
    if (text) {
      const ok = !!scene.narration?.file && (scene.narration?.duration ?? 0) > 0;
      const audioDur = ok ? (scene.narration!.duration as number) : text.length / CHARS_PER_SECOND;
      if (!ok) warnings.push(`narration not generated (estimated duration ${fmt(audioDur)} s)`);
      else if (scene.narration?.generatedText !== undefined && scene.narration.generatedText.trim() !== text)
        warnings.push('the text changed after the narration was generated — run tools/generate_narration.ts (the audio is still the old one)');
      const target = pB + audioDur + pA;
      if (mode === 'speedup') {
        factor = sum > target ? sum / target : 1;
        duration = target;
      } else if (mode === 'cut') {
        duration = target;
      } else {
        duration = Math.max(sum, target);
      }
      narr = {from: roundHalf(pB * fps), frames: Math.max(1, roundHalf(audioDur * fps)), estimated: !ok};
    } else if (sum <= 0) {
      const overlayEnd = (scene.overlays ?? []).reduce((m, o) => Math.max(m, (o.at ?? 0) + (o.duration ?? 0)), 0);
      duration = overlayEnd > 0 ? overlayEnd : 3;
      if (!hasFullVisual(scene)) warnings.push('scene with no image and no narration');
    }
    const frames = Math.max(1, roundHalf(duration * fps));

    // ---- shots
    const calc: ShotCalc[] = [];
    let t0 = 0;
    shots.forEach((t, i) => {
      const d = natural[i] / factor;
      const from = roundHalf(t0 * fps);
      const to = Math.min(frames, roundHalf((t0 + d) * fps));
      t0 += d;
      if (natural[i] <= 0 || from >= frames || to <= from) return;
      const spd = t.speed && t.speed > 0 ? t.speed : 1;
      const rate = spd * factor;
      if (rate > MAX_PREVIEW_SPEED + 1e-9)
        warnings.push(`shot ${i + 1}: speed ${badgeText(rate)} too high for the preview — use tools/speed_up.ts`);
      const baseBadge = t.displaySpeed ?? (rate >= 1.5 ? rate : null);
      calc.push({
        shot: t,
        index: i,
        from,
        frames: to - from,
        rate,
        initialCut: roundHalf(t.start * fps),
        badge: baseBadge,
        volume: t.volume ?? (rate > 1.2 ? 0 : defaultAudio),
        frozen: false,
        frozenFrame: 0,
      });
    });
    if (mode === 'cut' && sum > duration + MISSING_IMAGE_THRESHOLD)
      warnings.push(`cut mode: ${fmt(sum - duration)} s of footage left out`);

    const last = calc[calc.length - 1];
    const imageEnd = last ? last.from + last.frames : 0;
    if (imageEnd < frames) {
      const missing = (frames - imageEnd) / fps;
      if (last) {
        calc.push({...last, from: imageEnd, frames: frames - imageEnd, frozen: true, frozenFrame: last.frames - 1, badge: null, volume: 0});
        if (missing > MISSING_IMAGE_THRESHOLD) warnings.push(`missing footage: ${fmt(missing)} s with the last frame frozen`);
      } else if (shots.length > 0 || (!hasFullVisual(scene) && text)) {
        warnings.push(`missing footage: ${fmt(missing)} s with no shot`);
      }
    }

    // ---- words (captions)
    let words: Word[] = [];
    if (text && narr && !narr.estimated && scene.narration?.words?.length) {
      words = scene.narration.words.map((w) => ({t: w.t, s: w.s + pB, e: w.e + pB}));
    } else if (text && narr) {
      // narration not generated yet: estimated times (proportional to length) so the preview makes sense
      words = estimateWords(text, narr.frames / fps).map((w) => ({t: w.t, s: w.s + pB, e: w.e + pB}));
    } else if (scene.captions?.length) {
      words = scene.captions;
    }

    // ---- overlays
    const resolve = (at: number | undefined, onWord: string | undefined, label: string): number => {
      if (onWord) {
        const k = findWord(words, onWord);
        if (k >= 0) return words[k].s;
        warnings.push(`${label}: word "${onWord}" not found in the speech`);
      }
      return at ?? 0;
    };
    const overlays: OverlayCalc[] = [];
    (scene.overlays ?? []).forEach((overlay, k) => {
      const label = `overlay ${k + 1} (${overlay.type})`;
      const start = resolve(overlay.at, overlay.onWord, label);
      const from = Math.min(frames - 1, Math.max(0, roundHalf(start * fps)));
      const dur = overlay.duration !== undefined ? roundHalf(overlay.duration * fps) : frames - from;
      const q = Math.max(1, Math.min(frames - from, dur));
      const oc: OverlayCalc = {overlay, index: k, from, frames: q};
      if (overlay.type === 'list') {
        oc.items = overlay.items.map((it, j) => {
          const tIt = it.at !== undefined || it.onWord ? resolve(it.at, it.onWord, `${label} item ${j + 1}`) : start + 0.6 * (j + 1);
          return {...it, frame: Math.max(0, roundHalf(tIt * fps) - from)};
        });
      }
      if (overlay.type === 'impactWord') {
        const base = calc.find((sc) => !sc.frozen && from >= sc.from && from < sc.from + sc.frames);
        if (base?.shot.cutout) {
          oc.cutout = {
            src: base.shot.cutout,
            initialCut: base.initialCut + roundHalf((from - base.from) * base.rate),
            rate: base.rate,
            shot: base,
          };
        } else {
          oc.cutout = null;
          warnings.push(`${label}: the shot underneath has no "cutout" — the word will be in front of the person`);
        }
      }
      overlays.push(oc);
    });

    // ---- speech intervals (ducking)
    if (narr) speech.push([cursor + narr.from, cursor + narr.from + narr.frames]);
    else if (scene.captions?.length) {
      let a = -1;
      let b = -1;
      for (const w of scene.captions) {
        const ws = cursor + roundHalf(w.s * fps);
        const we = cursor + roundHalf(w.e * fps);
        if (a < 0) {
          a = ws;
          b = we;
        } else if (ws - b < roundHalf(0.6 * fps)) b = Math.max(b, we);
        else {
          speech.push([a, b]);
          a = ws;
          b = we;
        }
      }
      if (a >= 0) speech.push([a, Math.min(b, cursor + frames)]);
    }

    scenes.push({scene, index, start: cursor, frames, factor, mode, narration: narr, shots: calc, overlays, words, warnings});
    cursor += frames;
  });

  if (project.scenes.length === 0) generalWarnings.push('project has no scenes');
  return {
    fps,
    width: project.format.width,
    height: project.format.height,
    total: Math.max(1, cursor),
    scenes,
    speech,
    warnings: generalWarnings,
  };
}

/** Spreads the duration across the words proportionally to their length (used before generating the narration). */
export function estimateWords(text: string, duration: number): Word[] {
  const ws = text.split(/\s+/).filter(Boolean);
  const weights = ws.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return ws.map((t, k) => {
    const s = (acc / total) * duration;
    acc += weights[k];
    return {t, s, e: (acc / total) * duration - 0.05};
  });
}

function hasFullVisual(scene: Scene): boolean {
  return (scene.overlays ?? []).some(
    (o) => (o.type === 'scene3d' && (o.screen ?? 'full') === 'full') || (o.type === 'image' && (o.position ?? 'full') === 'full') || (o.type === 'title' && o.style !== 'chapter'),
  );
}

/** Music volume at a frame: ducks with a smooth ramp near the segments with speech. */
export function musicVolume(frame: number, speech: [number, number][], fps: number, high: number, low: number, rampS: number): number {
  const ramp = Math.max(1, rampS * fps);
  let dist = Infinity;
  for (const [a, b] of speech) {
    if (frame >= a && frame < b) return low;
    const d = frame < a ? a - frame : frame - b + 1;
    if (d < dist) dist = d;
  }
  if (dist >= ramp) return high;
  const k = dist / ramp;
  const smooth = k * k * (3 - 2 * k); // smoothstep
  return low + (high - low) * smooth;
}
