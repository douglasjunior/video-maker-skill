/** What a request changed, as stretches of the timeline to watch: the edits compared with the copy taken before it. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {compositionId, computeTimeline} from '../src/timeline';
import type {Project, Scene} from '../src/types';
import {listFiles} from './history';
import {type Edit, edits} from './where';

/** In frames of the composition; `to` is the one after the last. */
export type Stretch = {composition: string; from: number; to: number; label: string};

/** More buttons than this say less than one for the whole video. */
const MAX_STRETCHES = 4;
/** a cut is watched from this much before to this much after */
const AROUND_CUT = 2; // s

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What every scene depends on. */
const settings = ({title: _title, scenes: _scenes, shorts: _shorts, ...rest}: Project) => rest;

/** Source files that are not the same, with their text before and now. */
function changedSources(before: string, now: string): {file: string; texts: string}[] {
  const folders = [before, now].map((root) => path.join(root, 'src'));
  const files = new Set(folders.flatMap((folder) => [...listFiles(folder)]));
  return [...files].flatMap((file) => {
    const [old, text] = folders.map((folder) => (fs.existsSync(path.join(folder, file)) ? fs.readFileSync(path.join(folder, file), 'utf-8') : ''));
    return old === text ? [] : [{file: path.basename(file), texts: `${old}\n${text}`}];
  });
}

/** The drawings of a scene, by the name of their component. */
const drawings = (scene: Scene) => (scene.overlays ?? []).flatMap((o) => (o.type === 'animation' ? [o.name] : o.type === 'scene3d' ? [o.scene] : []));
const declares = (texts: string, name: string) => new RegExp(`\\b(?:const|function|class)\\s+${name}\\b`).test(texts);

function stretchesOf({name, project}: Edit, old: Project | undefined, sources: {file: string; texts: string}[], shared: boolean): Stretch[] {
  const {scenes, total, fps} = computeTimeline(project);
  const stretch = (from: number, to: number, label: string): Stretch => ({composition: compositionId(name), from, to, label: name ? `${name}: ${label}` : label});
  const whole = stretch(0, total, name ? 'the whole short' : 'The whole video');
  if (!old || shared || !same(settings(old), settings(project))) return [whole];

  const before = new Map(old.scenes.map((s, i) => [s.id, {scene: s, previous: old.scenes[i - 1]?.id}]));
  const changed = scenes.map(({scene}) => !same(before.get(scene.id)?.scene, scene) || drawings(scene).some((d) => sources.some(({texts}) => declares(texts, d))));
  const out: Stretch[] = [];
  scenes.forEach((sc, i) => {
    const end = sc.start + sc.frames;
    if (changed[i]) {
      if (changed[i - 1]) return; // it went with the one before
      let last = i;
      while (changed[last + 1]) last++;
      const {start, frames} = scenes[last];
      out.push(stretch(sc.start, start + frames, last === i ? `${i + 1}. ${sc.scene.name}` : `Scenes ${i + 1}–${last + 1}`));
    } else if (!changed[i - 1] && before.get(sc.scene.id)?.previous !== scenes[i - 1]?.scene.id) {
      out.push(stretch(Math.max(0, sc.start - AROUND_CUT * fps), Math.min(end, sc.start + AROUND_CUT * fps), `Cut to ${i + 1}. ${sc.scene.name}`));
    }
  });
  const last = scenes.at(-1);
  if (last && !changed.at(-1) && old.scenes.at(-1)?.id !== last.scene.id) out.push(stretch(Math.max(last.start, total - AROUND_CUT * fps), total, 'The end'));
  return out.length > MAX_STRETCHES || changed.every(Boolean) ? [whole] : out;
}

/** `before` is a folder of .history/. */
export function changes(before: string, root: string): Stretch[] {
  const old = new Map(edits(before).map((e) => [e.name, e.project]));
  const now = edits(root);
  const sources = changedSources(before, root);
  const used = [...now.map((e) => e.project), ...old.values()].flatMap((p) => p.scenes.flatMap(drawings));
  // what is not the drawing of some scene (the theme, a shared component) may show anywhere
  const shared = sources.some(({file, texts}) => file !== 'registry.tsx' && !used.some((d) => declares(texts, d)));
  const main = now.find((e) => !e.name)?.project;
  const excerpts = (main?.shorts ?? []).filter((s) => !same(s, old.get('')?.shorts?.find((o) => o.id === s.id))).map((s): Stretch => ({
    composition: compositionId(s.id), from: 0, to: Math.max(1, Math.round((s.end - s.start) * main!.format.fps)), label: `${s.id}: the whole short`,
  }));
  const all = [...now.flatMap((edit) => stretchesOf(edit, old.get(edit.name), sources, shared && !edit.name)), ...excerpts];
  return all.slice(0, MAX_STRETCHES);
}
