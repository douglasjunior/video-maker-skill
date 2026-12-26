// Single source of the timing rule: tools/timeline.ts imports it, so the CLI and the render always agree.
// Pure function: project.json → frames. No React here.

import type {ListItem, Project, Scene, Shot, Overlay, Word} from './types';

export const PAD_BEFORE = 0.4;
export const PAD_AFTER = 0.6;
export const CHARS_PER_SECOND = 15;
export const MAX_PREVIEW_SPEED = 8;
export const MAX_ZOOM = 1.35;
export const MISSING_IMAGE_THRESHOLD = 0.1; // s
/** share of the clips' own sound left while the narration speaks */
export const ORIGINAL_UNDER_SPEECH = 0.35;
export const DUCK_RAMP = 0.5; // s
/** text that stays less than this on screen can't be read */
export const MIN_READING = 1.2; // s
/** a pause up to this long between sentences keeps the music down */
export const HOLD_DUCK = 2; // s
/** a riser starts this much earlier, so that it ends ON the moment it announces */
export const RISER_LEAD = 1.2; // s
/** Length of the library effects (public/sfx), in seconds. */
export const SOUND_SECONDS: Record<string, number> = {whoosh: 0.7, pop: 0.18, click: 0.06, riser: 1.24, ding: 1.4, 'swoosh-short': 0.3};
/** a cut anchored to a word lands slightly before it: the image leads, the voice follows */
export const CUT_LEAD = 0.1; // s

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
  /** volume while the narration speaks */
  volumeUnderSpeech: number;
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
  /** for animation: named moments, in frames relative to the overlay start */
  cues?: Record<string, number>;
  /** for clip: the footage to draw */
  shot?: ShotCalc;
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
  /** speech recorded in the clips themselves; the rest of `speech` is narration */
  clipSpeech: [number, number][];
  warnings: string[];
};

/** Composition ids, shared by src/compositions.tsx and the tools. `edit` is '' for the main video. */
const slug = (name: string) => name.replace(/[^a-zA-Z0-9]+/g, '-');
export const compositionId = (edit: string): string => (edit ? `Short-${slug(edit)}` : 'Video');
/** One scene alone: tools/render.ts caches each of them, and in the Studio it opens much faster. */
export const sceneCompositionId = (edit: string, scn: SceneCalc): string => `${compositionId(edit)}--${scn.index + 1}-${slug(scn.scene.id)}`;

export const roundHalf = (x: number) => Math.floor(x + 0.5);

export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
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

const READ = new Set<Overlay['type']>(['title', 'infoText', 'list', 'hook', 'highlight', 'animation']);

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

export const badgeText = (v: number) => (v >= 10 || Math.abs(v - Math.round(v)) < 0.05 ? `${Math.round(v)}×` : `${fmt(v)}×`);

export function computeTimeline(project: Project): Timeline {
  const fps = project.format.fps;
  const padBeforeProj = project.narration?.padBefore ?? PAD_BEFORE;
  const padAfterProj = project.narration?.padAfter ?? PAD_AFTER;
  const defaultAudio = project.originalAudio ?? 0;
  const underSpeech = project.originalAudioUnderSpeech ?? ORIGINAL_UNDER_SPEECH;
  const scenes: SceneCalc[] = [];
  const narrated: [number, number][] = [];
  const clipSpeech: [number, number][] = [];
  const generalWarnings: string[] = [];
  const ids = new Set<string>();
  let cursor = 0;

  project.scenes.forEach((scene, index) => {
    const warnings: string[] = [];
    if (ids.has(scene.id)) warnings.push(`duplicate id "${scene.id}"`);
    ids.add(scene.id);
    const mode = scene.mode ?? 'speedup';
    const shots = (scene.shots ?? []).flatMap<{shot: Shot; index: number; natural: number}>((shot, index) => {
      const label = `shot ${index + 1}`;
      const media = shot?.clip ?? shot?.image;
      if (!shot || typeof shot !== 'object' || ('clip' in shot) === ('image' in shot) || typeof media !== 'string' || !media) {
        warnings.push(`${label}: specify exactly one media path, "clip" or "image"`);
        return [];
      }
      const z = Math.max(shot.zoom?.from ?? 1, shot.zoom?.to ?? 1);
      if (z > MAX_ZOOM + 1e-9) warnings.push(`${label}: zoom ${fmt(z)} above ${fmt(MAX_ZOOM)} (image loses sharpness)`);
      if (shot.image !== undefined) {
        const fields = ['start', 'end', 'speed', 'displaySpeed', 'volume', 'cutout', 'replaceBackground'].filter((key) => key in shot);
        if (fields.length) warnings.push(`${label}: clip-only fields on an image: ${fields.join(', ')}`);
        if (!Number.isFinite(shot.duration) || shot.duration <= 0) {
          warnings.push(`${label}: image needs a positive finite duration`);
          return [];
        }
        return [{shot, index, natural: shot.duration}];
      }
      if (shot.replaceBackground && !shot.cutout) warnings.push(`${label}: replaceBackground needs "cutout" (run tools/cut_out_person.ts)`);
      const base = shot.end - shot.start;
      if (!Number.isFinite(shot.start) || !Number.isFinite(shot.end) || !Number.isFinite(base) || base <= 0) {
        warnings.push(`${label}: end (${shot.end}) must be finite and greater than start (${shot.start})`);
        return [];
      }
      return [{shot, index, natural: base / (shot.speed && shot.speed > 0 ? shot.speed : 1)}];
    });
    const sum = shots.reduce((a, b) => a + b.natural, 0);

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

    // ---- moments: seconds from the start of the scene, or the word where they happen
    const resolve = (at: number | undefined, onWord: string | undefined, label: string, offset = 0): number => {
      if (onWord) {
        const k = findWord(words, onWord);
        if (k >= 0) return Math.max(0, words[k].s + offset);
        warnings.push(`${label}: word "${onWord}" not found in the speech`);
      }
      return at ?? 0;
    };

    // ---- shots
    const calc: ShotCalc[] = [];
    // A cut on a word trims, extends, or holds the preceding shot to reach it.
    const cutAt = shots.map(({shot: t, index}, i) => {
      if (!t.onWord || i === 0) return null;
      if (mode !== 'cut') {
        warnings.push(`shot ${index + 1}: "onWord" only works in scenes with mode "cut"`);
        return null;
      }
      const k = findWord(words, t.onWord);
      if (k < 0) {
        warnings.push(`shot ${index + 1}: word "${t.onWord}" not found in the speech`);
        return null;
      }
      return Math.max(0, words[k].s + (t.offset ?? 0) - CUT_LEAD);
    });
    let t0 = 0;
    shots.forEach(({shot: t, index, natural}, i) => {
      const cut = cutAt[i];
      if (cut !== null) {
        const prev = calc[calc.length - 1];
        if (t0 - cut > MISSING_IMAGE_THRESHOLD) warnings.push(`shot ${index + 1}: "${t.onWord}" is said ${fmt(t0 - cut)} s before the previous shots end`);
        const gapFrom = prev ? prev.from + prev.frames : 0;
        const gapFrames = Math.min(frames, roundHalf(cut * fps)) - gapFrom;
        if (prev?.shot.image !== undefined) {
          prev.frames += Math.max(0, gapFrames);
        } else {
          if (cut - t0 > MISSING_IMAGE_THRESHOLD)
            warnings.push(`shot ${(prev?.index ?? shots[i - 1].index) + 1}: ${fmt(cut - t0)} s short of the word "${t.onWord}" (last frame frozen)`);
          if (prev && gapFrames > 0)
            calc.push({...prev, from: gapFrom, frames: gapFrames, frozen: true, frozenFrame: prev.frozen ? prev.frozenFrame : prev.frames - 1, badge: null, volume: 0});
        }
        t0 = Math.max(cut, t0);
      }
      const end = Math.max(t0, Math.min(t0 + natural / factor, cutAt[i + 1] ?? Infinity));
      const from = roundHalf(t0 * fps);
      const to = Math.min(frames, roundHalf(end * fps));
      t0 = end;
      if (natural <= 0 || from >= frames || to <= from) return;
      const clip = t.image === undefined ? t : null;
      const spd = clip?.speed && clip.speed > 0 ? clip.speed : 1;
      const rate = clip ? spd * factor : 1;
      if (rate > MAX_PREVIEW_SPEED + 1e-9)
        warnings.push(`shot ${index + 1}: speed ${badgeText(rate)} too high for the preview — use tools/speed_up.ts`);
      const volume = clip ? clip.volume ?? (rate > 1.2 ? 0 : defaultAudio) : 0;
      const baseBadge = clip?.displaySpeed ?? (rate >= 1.5 ? rate : null);
      calc.push({
        shot: t,
        index,
        from,
        frames: to - from,
        rate,
        initialCut: clip ? roundHalf(clip.start * fps) : 0,
        badge: baseBadge,
        volume,
        volumeUnderSpeech: volume * underSpeech,
        frozen: false,
        frozenFrame: 0,
      });
    });
    if (mode === 'cut' && cutAt.every((x) => x === null) && sum > duration + MISSING_IMAGE_THRESHOLD)
      warnings.push(`cut mode: ${fmt(sum - duration)} s of footage left out`);

    const last = calc[calc.length - 1];
    const imageEnd = last ? last.from + last.frames : 0;
    if (imageEnd < frames) {
      const missing = (frames - imageEnd) / fps;
      if (last?.shot.image !== undefined) {
        last.frames = frames - last.from;
      } else if (last) {
        calc.push({...last, from: imageEnd, frames: frames - imageEnd, frozen: true, frozenFrame: last.frozen ? last.frozenFrame : last.frames - 1, badge: null, volume: 0});
        if (missing > MISSING_IMAGE_THRESHOLD) warnings.push(`missing footage: ${fmt(missing)} s with the last frame frozen`);
      } else if (scene.shots?.length > 0 || (!hasFullVisual(scene) && text)) {
        warnings.push(`missing footage: ${fmt(missing)} s with no shot`);
      }
    }

    // ---- overlays
    const overlays: OverlayCalc[] = [];
    (scene.overlays ?? []).forEach((overlay, k) => {
      const label = `overlay ${k + 1} (${overlay.type})`;
      const start = resolve(overlay.at, overlay.onWord, label, overlay.offset);
      const from = Math.min(frames - 1, Math.max(0, roundHalf(start * fps)));
      const footage = overlay.type === 'clip' ? (overlay.end - overlay.start) / (overlay.speed || 1) : Infinity;
      if (!(footage > 0)) warnings.push(`${label}: end is not greater than start`);
      if (footage < (overlay.duration ?? 0) - MISSING_IMAGE_THRESHOLD) warnings.push(`${label}: only ${fmt(footage)} s of footage for ${fmt(overlay.duration!)} s`);
      const wanted = Math.min(overlay.duration ?? Infinity, footage);
      const dur = Number.isFinite(wanted) ? roundHalf(wanted * fps) : frames - from;
      const q = Math.max(1, Math.min(frames - from, dur));
      if (Number.isFinite(wanted) && (dur - q) / fps > 0.3) warnings.push(`${label}: the scene ends ${fmt((dur - q) / fps)} s before it does`);
      if (READ.has(overlay.type) && q / fps < MIN_READING) warnings.push(`${label}: only ${fmt(q / fps)} s on screen, too short to read`);
      const oc: OverlayCalc = {overlay, index: k, from, frames: q};
      if (overlay.type === 'clip') {
        const rate = overlay.speed || 1;
        const volume = overlay.volume ?? 0;
        if (rate > MAX_PREVIEW_SPEED) warnings.push(`${label}: speed ${badgeText(rate)} too high for the preview — use tools/speed_up.ts`);
        oc.shot = {
          shot: overlay, index: k, from, frames: q, rate, initialCut: roundHalf(overlay.start * fps), badge: overlay.displaySpeed ?? (rate >= 1.5 ? rate : null),
          volume, volumeUnderSpeech: volume, frozen: false, frozenFrame: 0,
        };
      }
      if (overlay.type === 'list') {
        oc.items = overlay.items.map((it, j) => {
          const tIt = it.at !== undefined || it.onWord ? resolve(it.at, it.onWord, `${label} item ${j + 1}`) : start + 0.6 * (j + 1);
          return {...it, frame: Math.max(0, roundHalf(tIt * fps) - from)};
        });
      }
      if (overlay.type === 'animation' && overlay.cues) {
        oc.cues = {};
        for (const [name, moment] of Object.entries(overlay.cues)) {
          const at = typeof moment === 'number' ? start + moment : resolve(start, moment, `${label} cue "${name}"`);
          oc.cues[name] = Math.max(0, roundHalf(at * fps) - from);
        }
      }
      if (overlay.type === 'impactWord') {
        const base = calc.find((sc) => !sc.frozen && from >= sc.from && from < sc.from + sc.frames);
        if (base?.shot.clip && base.shot.cutout) {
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

    // ---- two texts in the same place at the same time
    const place = (o: Overlay): string | null => {
      if (o.type === 'infoText') return `strip ${o.side ?? 'left'}`;
      if (o.type === 'title') return o.style === 'chapter' ? 'strip left' : 'center';
      if (o.type === 'hook') return 'center';
      return o.type === 'list' ? `list ${o.side ?? 'right'}` : null;
    };
    overlays.forEach((b, j) => {
      const a = overlays.slice(0, j).find((x) => place(x.overlay) && place(x.overlay) === place(b.overlay) && x.from < b.from + b.frames && b.from < x.from + x.frames);
      if (a) warnings.push(`overlay ${b.index + 1} (${b.overlay.type}) is drawn over overlay ${a.index + 1} (${a.overlay.type}): give one of them a shorter duration`);
    });

    // ---- speech intervals (ducking)
    if (narr) {
      narrated.push([cursor + narr.from, cursor + narr.from + narr.frames]);
    } else if (scene.captions?.length) {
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
          clipSpeech.push([a, b]);
          a = ws;
          b = we;
        }
      }
      if (a >= 0) clipSpeech.push([a, Math.min(b, cursor + frames)]);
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
    speech: joinSpeech([...narrated, ...clipSpeech], fps),
    clipSpeech,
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
    (o) => ((o.type === 'scene3d' || o.type === 'animation') && (o.screen ?? 'full') === 'full') || (o.type === 'image' && (o.position ?? 'full') === 'full') || (o.type === 'title' && o.style !== 'chapter'),
  );
}

/** Joins stretches of speech with a short pause in between: the music must not come up at every breath. */
export function joinSpeech(speech: [number, number][], fps: number): [number, number][] {
  const joined: [number, number][] = [];
  for (const [a, b] of [...speech].sort((x, y) => x[0] - y[0])) {
    const last = joined[joined.length - 1];
    if (last && a - last[1] <= HOLD_DUCK * fps) last[1] = Math.max(last[1], b);
    else joined.push([a, b]);
  }
  return joined;
}

/** Volume at a frame: goes from `high` to `low` with a smooth ramp near the segments with speech. */
export function duckedVolume(frame: number, speech: [number, number][], fps: number, high: number, low: number, rampS: number): number {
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
