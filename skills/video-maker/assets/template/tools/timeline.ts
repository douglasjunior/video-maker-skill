/**
 * Shows the project's scenes, durations and warnings (the same math of the render: it imports
 * computeTimeline from src/timeline.ts, so the numbers are always identical).
 *
 * Usage:
 *   node --import tsx tools/timeline.ts            # table
 *   node --import tsx tools/timeline.ts --json     # JSON (used by the panel)
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {badgeText, compositionId, computeTimeline} from '../src/timeline';
import type {Timeline} from '../src/timeline';
import type {Project, Word} from '../src/types';
import {isMain, mmss, projectRoot, readJson, readProject, setupConsole} from './common';

export {computeTimeline};
export type {Timeline};

const HELP = `usage: timeline.ts [-h] [--json] [--project PROJECT]

Shows the project's scenes, durations and warnings (the same math of the render).

Usage:
  node --import tsx tools/timeline.ts            # table
  node --import tsx tools/timeline.ts --json     # JSON (used by the panel)

options:
  -h, --help         show this help message and exit
  --json             print JSON
  --project PROJECT  project folder (default: current)
`;

/** Plain-JSON timeline (what `--json` prints; same keys as the old Python tool). */
export type TimelineJson = {
  fps: number;
  width: number;
  height: number;
  total: number;
  scenes: {
    id: string;
    name: string;
    index: number;
    start: number;
    frames: number;
    factor: number;
    mode: string;
    narration: {from: number; frames: number; estimated: boolean} | null;
    shots: ({
      index: number;
      from: number;
      frames: number;
      rate: number;
      initialCut: number;
      badge: number | null;
      volume: number;
      frozen: boolean;
      frozenFrame: number;
    } & ({clip: string; start: number; end: number} | {image: string; duration: number}))[];
    overlays: {index: number; type: string; from: number; frames: number; items?: {text: string; frame: number}[]}[];
    words: Word[];
    warnings: string[];
    text: string;
  }[];
  speech: [number, number][];
  warnings: string[];
};

/** Converts computeTimeline's result (which holds references to the project objects) into plain JSON. */
export function timelineToJson(t: Timeline): TimelineJson {
  return {
    fps: t.fps,
    width: t.width,
    height: t.height,
    total: t.total,
    scenes: t.scenes.map((sc) => ({
      id: sc.scene.id,
      name: sc.scene.name,
      index: sc.index,
      start: sc.start,
      frames: sc.frames,
      factor: sc.factor,
      mode: sc.mode,
      narration: sc.narration,
      shots: sc.shots.map((s) => ({
        index: s.index,
        from: s.from,
        frames: s.frames,
        rate: s.rate,
        initialCut: s.initialCut,
        badge: s.badge ?? null,
        volume: s.volume,
        frozen: s.frozen,
        frozenFrame: s.frozenFrame,
        ...(s.shot.image !== undefined
          ? {image: s.shot.image, duration: s.shot.duration}
          : {clip: s.shot.clip, start: s.shot.start, end: s.shot.end}),
      })),
      overlays: sc.overlays.map((o) => {
        const out: TimelineJson['scenes'][number]['overlays'][number] = {index: o.index, type: o.overlay.type, from: o.from, frames: o.frames};
        if (o.overlay.type === 'list') out.items = (o.items ?? []).map((it) => ({text: it.text, frame: it.frame}));
        return out;
      }),
      words: sc.words.map((w) => ({...w})),
      warnings: sc.warnings,
      text: (sc.scene.narration?.text ?? '').trim(),
    })),
    speech: t.speech,
    warnings: t.warnings,
  };
}

const exists = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Extra warnings that can only be seen on disk (the timeline does not know whether the file exists). */
/** The shorts of project.json and the files of shorts/ share their names, which are also those of the compositions and exports. */
export function repeatedShort(root: string): string | null {
  const folder = path.join(root, 'shorts');
  const native = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => path.parse(f).name) : [];
  const names = [...native, ...(readJson<Project>(path.join(root, 'project.json')).shorts ?? []).map((s) => s.id)];
  const repeated = names.find((name, i) => names.findIndex((other) => compositionId(other) === compositionId(name)) !== i);
  return repeated ? `two shorts are called "${repeated}" (shorts/*.json and project.json → "shorts"): rename one of them` : null;
}

export function checkFiles(root: string, project: Project, timeline: Timeline | TimelineJson): void {
  const pub = path.join(root, 'public');
  const scenes = project.scenes ?? [];
  timeline.scenes.forEach((sc, i) => {
    const scene = scenes[i];
    if (!scene) return;
    const seen = new Set<string>();
    for (const t of scene.shots ?? []) {
      for (const rel of [t?.clip, t?.image, t?.cutout]) {
        if (typeof rel !== 'string' || !rel || seen.has(rel)) continue;
        if (!exists(path.join(pub, rel))) sc.warnings.push(`file does not exist: public/${rel}`);
        seen.add(rel);
      }
    }
    const file = scene.narration?.file;
    if (file && !exists(path.join(pub, file))) sc.warnings.push(`narration does not exist: public/${file}`);
    for (const o of scene.overlays ?? []) {
      if (o.type === 'clip' && !exists(path.join(pub, o.clip ?? ''))) sc.warnings.push(`file does not exist: public/${o.clip}`);
      if (o.type === 'image' && o.file && !exists(path.join(pub, o.file))) sc.warnings.push(`image does not exist: public/${o.file}`);
      if (['skeleton', 'trail', 'objectInHand'].includes(o.type)) {
        for (const t of scene.shots ?? []) {
          if (typeof t?.clip !== 'string' || !t.clip || t.image !== undefined) continue;
          const name = path.parse(t.clip).name;
          if (!exists(path.join(pub, 'tracking', `${name}.json`))) sc.warnings.push(`${o.type}: missing tracking for ${t.clip} (run tools/track_body.ts)`);
        }
        if (o.type === 'objectInHand' && o.model && !exists(path.join(pub, 'models3d', o.model)))
          sc.warnings.push(`objectInHand: model does not exist: public/models3d/${o.model}`);
      }
      if (o.sound && !exists(path.join(pub, 'sfx', `${o.sound}.wav`))) sc.warnings.push(`sound effect does not exist: public/sfx/${o.sound}.wav`);
    }
  });
  const repeated = repeatedShort(root);
  if (repeated) timeline.warnings.push(repeated);
  const music = project.music?.file;
  if (music && !exists(path.join(pub, music))) timeline.warnings.push(`music track does not exist: public/${music}`);
}

const pad = (s: string, n: number) => s.padStart(n);

function main(): void {
  setupConsole();
  let values: {json?: boolean; project?: string; help?: boolean};
  try {
    ({values} = parseArgs({
      options: {json: {type: 'boolean'}, project: {type: 'string'}, help: {type: 'boolean', short: 'h'}},
      allowPositionals: false,
    }));
  } catch (e) {
    process.stderr.write(`usage: timeline.ts [-h] [--json] [--project PROJECT]\ntimeline.ts: error: ${(e as Error).message}\n`);
    process.exit(2);
  }
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const root = projectRoot(values.project);
  const project = readProject(root);
  const timeline = timelineToJson(computeTimeline(project));
  checkFiles(root, project, timeline);
  if (values.json) {
    process.stdout.write(JSON.stringify(timeline) + '\n');
    return;
  }
  const fps = timeline.fps;
  const out: string[] = [];
  out.push(`${project.title ?? ''} — ${timeline.width}×${timeline.height} @ ${fps} fps`);
  out.push(`${pad('#', 3)}  ${pad('start', 8)}  ${pad('length', 7)}  ${pad('speed', 6)}  scene`);
  let totalWarnings = 0;
  for (const sc of timeline.scenes) {
    const spd = sc.factor >= 1.05 ? badgeText(sc.factor) : '';
    out.push(`${pad(String(sc.index + 1), 3)}  ${pad(mmss(sc.start / fps), 8)}  ${pad((sc.frames / fps).toFixed(1), 6)}s  ${pad(spd, 6)}  ${sc.name} [${sc.id}]`);
    for (const a of sc.warnings) {
      out.push(`       ⚠ ${a}`);
      totalWarnings++;
    }
  }
  for (const a of timeline.warnings) {
    out.push(`  ⚠ ${a}`);
    totalWarnings++;
  }
  out.push(`Total: ${mmss(timeline.total / fps)} (${timeline.total} frames) — ${totalWarnings} warning(s)`);
  process.stdout.write(out.join('\n') + '\n');
}

if (isMain(import.meta.url)) main();
