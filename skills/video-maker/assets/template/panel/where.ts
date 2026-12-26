/** Turns what the Studio shows (a composition and a time) into the scene of the file to edit, in words for the agent. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {mmss, readJson} from '../tools/common';
import {type Timeline, compositionId, computeTimeline, roundHalf, sceneCompositionId} from '../src/timeline';
import type {Project} from '../src/types';

export type Edit = {name: string; file: string; project: Project};
/** Seconds of a composition. With `to` it is a stretch; with `x` and `y`, a point of the picture, from 0 to 1. */
export type Moment = {composition?: string; from: number; to?: number; x?: number; y?: number};
export type Where = {
  /** how the conversation shows it */
  moment: string;
  where?: string;
  /** the command that shows the agent the point that was clicked */
  look?: string;
  /** the user chose a stretch or a point; otherwise, it is only where the video was */
  chosen?: true;
};

/** The time alone. */
export const plainMoment = ({from, to, x}: Moment): Where => ({
  moment: `${mmss(from)}${to === undefined ? '' : `–${mmss(to)}`}${x === undefined ? '' : ' ◎'}`,
  ...(to === undefined && x === undefined ? {} : {chosen: true}),
});

/** The main video and each file of shorts/. The agent may be writing one of them: that one is left out. */
export function edits(root: string): Edit[] {
  const folder = path.join(root, 'shorts');
  const shorts = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')).sort() : [];
  return ['project.json', ...shorts.map((f) => `shorts/${f}`)].flatMap((file) => {
    try {
      return [{name: file === 'project.json' ? '' : path.parse(file).name, file, project: readJson<Project>(path.join(root, file))}];
    } catch {
      return [];
    }
  });
}

export type Export = {
  /** how the panel shows it */
  name: string;
  /** what tools/render.ts needs to export it */
  args: string[];
  /** still the video that comes with a new project */
  isExample: boolean;
};

const isExample = ({scenes}: Project): boolean =>
  scenes.length === 1 && !scenes[0].shots?.length && scenes[0].overlays?.length === 1 && 'text' in scenes[0].overlays[0] && scenes[0].overlays[0].text === 'New *project*';

/** What to export when the Studio shows a composition. A scene alone exports the whole edit. */
export function exportOf(root: string, composition: string): Export | null {
  const at = find(edits(root), composition);
  return at && exportTarget(at, composition);
}

function exportTarget(at: OpenEdit, composition: string): Export {
  if (at.excerpt) return {name: `excerpt ${at.name}`, args: ['--composition', composition], isExample: false};
  return {name: at.name ? `short ${at.name}` : 'main video', args: at.name ? ['--edit', at.file] : [], isExample: isExample(at.project)};
}

type OpenEdit = NonNullable<ReturnType<typeof find>>;

function contentOf({file, project, excerpt, timeline, start}: OpenEdit, example: boolean, shorts: boolean, thumbnail: boolean) {
  const end = excerpt ? start + Math.max(1, roundHalf((excerpt.end - excerpt.start) * timeline.fps)) : timeline.total;
  const scenes = excerpt ? timeline.scenes.filter((s) => s.start < end && s.start + s.frames > start) : timeline.scenes;
  return {
    edit: scenes.length > 0 && !example,
    short: file !== 'project.json' || !!excerpt,
    shots: scenes.some((s) => s.shots.length > 0),
    clips: scenes.some((s) => s.shots.some(({shot}) => shot.clip !== undefined)),
    narration: scenes.some((s) => s.narration !== null),
    music: !!project.music,
    hook: !!excerpt?.hook || scenes.some((s) => s.overlays.some(({overlay}) => overlay.type === 'hook')),
    wordCaptions: !!excerpt || (project.style?.captions ?? 'word') === 'word',
    shorts,
    thumbnail,
  };
}

/** What is open in the Studio and what its edit already has. */
export function openOf(root: string, composition: string) {
  const list = edits(root);
  const at = find(list, composition);
  if (!at) return null;
  const {name, isExample} = exportTarget(at, composition);
  const shorts = list.some((e) => e.file !== 'project.json' || !!e.project.shorts?.length);
  let thumbnail = false;
  try {
    thumbnail = fs.readdirSync(path.join(root, 'thumbnails'), {withFileTypes: true}).some((f) => f.isFile() && f.name.endsWith('.png'));
  } catch { /* thumbnails are optional */ }
  return {name, isExample, has: contentOf(at, isExample, shorts, thumbnail)};
}

/** The agent runs the command in a shell, which may be any of them: only between single quotes are $ and ` themselves. */
function quoted(file: string): string {
  if (/^[\w./-]+$/.test(file)) return file;
  return /[$`]/.test(file) && !file.includes("'") ? `'${file}'` : `"${file.replace(/["`$\\]/g, '?')}"`;
}

/** Where a composition starts, and in which edit: the whole edit, one of its scenes or an excerpt of the long video. */
function find(list: Edit[], composition: string) {
  for (const {name, file, project} of list) {
    const timeline = computeTimeline(project);
    const at = {name, file, project, timeline, start: 0, prefix: name && `${file}, `, still: name && ` --edit ${quoted(file)}`, excerpt: undefined};
    if (composition === compositionId(name)) return at;
    const scene = timeline.scenes.find((s) => sceneCompositionId(name, s) === composition);
    if (scene) return {...at, start: scene.start};
    const excerpt = name ? undefined : project.shorts?.find((s) => compositionId(s.id) === composition);
    if (excerpt) return {...at, name: excerpt.id, start: roundHalf(excerpt.start * timeline.fps), prefix: `the excerpt "${excerpt.id}" of project.json → "shorts", over `, still: ` --composition ${composition}`, excerpt};
  }
  return null;
}

const label = (sc: Timeline['scenes'][number]) => `scene ${sc.index + 1} "${sc.scene.name}", id ${sc.scene.id}`;

function scenesOf({fps, scenes, total}: Timeline, from: number, to?: number): string {
  const sceneAt = (frame: number) => scenes.find((s) => s.start <= frame && frame < s.start + s.frames);
  const first = Math.min(from, total - 1);
  const start = sceneAt(first);
  if (!start) return '';
  const after = (sc: typeof start, frame: number) => `${((frame - sc.start) / fps).toFixed(1)} s after its start`;
  if (to === undefined) return `${label(start)}, ${after(start, first)}`;
  const last = Math.max(first, Math.min(to, total) - 1);
  const end = sceneAt(last) ?? start;
  if (start !== end) return `from ${label(start)}, ${after(start, first)}, to ${label(end)}, ${after(end, last + 1)}`;
  if (first === start.start && last + 1 === start.start + start.frames) return `all of ${label(start)}`;
  return `${label(start)}, from ${((first - start.start) / fps).toFixed(1)} to ${((last + 1 - start.start) / fps).toFixed(1)} s after its start`;
}

export function describeMoment(root: string, about: Moment): Where {
  const {composition = compositionId(''), from, to, x, y} = about;
  const plain = plainMoment(about);
  const at = find(edits(root), composition);
  if (!at) return plain;
  const {fps} = at.timeline;
  const frame = roundHalf(from * fps);
  const scenes = scenesOf(at.timeline, at.start + frame, to === undefined ? undefined : at.start + roundHalf(to * fps));
  if (x === undefined || y === undefined) return {...plain, where: `${at.prefix}${scenes}`};
  const time = Number((((at.excerpt ? 0 : at.start) + frame) / fps).toFixed(3));
  const point = [x, y].map((n) => Number(n.toFixed(3)));
  return {
    ...plain,
    where: `${at.prefix}${scenes}, on the point x ${point[0]}, y ${point[1]} of the picture, from 0 to 1`,
    look: `node --import tsx tools/render.ts --still ${time} --mark ${point.join(',')}${at.still}`,
  };
}
