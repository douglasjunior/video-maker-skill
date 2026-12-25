// What a request is about. It follows the cursor of the Studio until the person chooses something: a stretch of the
// timeline, a point of the picture, or nothing. Pure functions over one state, so that tests/unit/panel.test.ts runs them.

/** `kind` is what the person chose; `range` is what the Studio highlights, which may be about to be cleared. */
export const START = {kind: 'cursor', composition: null, fps: 30, frame: null, playing: false, range: null, point: null, pending: null};

export function mmss(seconds) {
  const tenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
  return `${String(Math.floor(tenths / 600)).padStart(2, '0')}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

const sameRange = (a, b) => a?.from === b?.from && a?.to === b?.to;

/** The Studio loaded, or something other than its cursor changed. */
export function onState(s, {compositionId, frame, fps, playing, range}) {
  const next = {...s, composition: compositionId, frame, fps, playing, range, pending: null};
  const moved = s.composition !== null && s.composition !== compositionId;
  if (range && (moved || !sameRange(range, s.range))) return {...next, kind: 'range'};
  if (moved || (s.kind === 'range' && !range)) return {...next, kind: 'cursor'};
  return next;
}

/** The cursor moved. To move it by hand leaves the choice behind; to play, for another look at it, does not. */
export function onFrame(s, {frame, playing}) {
  const byHand = frame !== s.frame && !playing && !s.playing;
  const inRange = s.kind === 'range' && frame >= s.range.from && frame < s.range.to;
  return {...s, frame, playing, kind: byHand && !inRange ? 'cursor' : s.kind};
}

export const onPick = (s, {frame, x, y}) => ({...s, kind: 'point', point: {frame, x, y}});
export const clear = (s) => ({...s, kind: 'none', pending: null});
/** Without a Studio there is no cursor to go back to. */
export const onSent = (s) => ({...s, kind: 'cursor', frame: s.composition && !s.pending ? s.frame : null, pending: null});

export function queueScene(s, {composition, fps}, {from, to}) {
  return {...s, composition, fps, kind: 'range', range: {from, to}, pending: {composition, from: from / fps, to: to / fps}};
}

/** The choice waiting for the Studio's first state, in the frames the Studio uses. */
export function pendingSeek(s, {compositionId, fps}) {
  if (!s.pending) return null;
  const {composition, from, to} = s.pending;
  const rate = composition && composition !== compositionId ? s.fps : fps;
  const frame = Math.round(from * rate);
  return {composition, frame, range: to === undefined ? null : {from: frame, to: Math.max(frame + 1, Math.round(to * rate))}};
}

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,3}(?:[.,]\d+)?)`;
const WRITTEN = new RegExp(String.raw`^\s*${TIME}\s*(?:[-–—]\s*${TIME}\s*)?$`);

/** What the person wrote in the field: "0:12", "72.5" or "0:12–0:15". `null` when it is not a time. */
export function onWritten(s, text, waiting = false) {
  if (!text.trim()) return clear(s);
  const m = WRITTEN.exec(text);
  if (!m) return null;
  const seconds = (min, sec) => Number(min || 0) * 60 + Number(sec.replace(',', '.'));
  const start = seconds(m[1], m[2]);
  const end = m[4] === undefined ? undefined : seconds(m[3], m[4]);
  const pending = waiting ? {composition: s.composition ?? undefined, from: start, ...(end === undefined ? {} : {to: end})} : null;
  const from = Math.round(start * s.fps);
  if (end === undefined) return {...s, kind: 'cursor', frame: from, playing: false, pending};
  const to = Math.round(end * s.fps);
  return (waiting ? end > start : to > from) ? {...s, kind: 'range', range: {from, to}, playing: false, pending} : null;
}

/** What goes with the request, in seconds; `null` when it is about the whole video. */
export function about(s) {
  if (s.pending) return s.pending;
  const composition = s.composition ?? undefined;
  if (s.kind === 'range') return {composition, from: s.range.from / s.fps, to: s.range.to / s.fps};
  if (s.kind === 'point') return {composition, from: s.point.frame / s.fps, x: s.point.x, y: s.point.y};
  return s.kind === 'cursor' && s.frame !== null ? {composition, from: s.frame / s.fps} : null;
}

export function fieldText(s) {
  const a = about(s);
  if (!a) return '';
  return a.to === undefined ? mmss(a.from) : `${mmss(a.from)}–${mmss(a.to)}`;
}
