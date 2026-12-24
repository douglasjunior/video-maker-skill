import type {ComponentType} from 'react';
import {defineComposition} from 'freemotion';
// The edits are imported directly: when a JSON file changes, the Studio reloads by itself.
import projectJson from '../project.json';
import {type Timeline, compositionId, computeTimeline, roundHalf, sceneCompositionId} from './timeline';
import {Short} from './Short';
import type {Project} from './types';
import {Video} from './Video';

const compose = (id: string, project: Project, timeline: Timeline) => {
  const Edit: ComponentType = () => <Video project={project} timeline={timeline} />;
  const {width, height, fps} = project.format;
  return defineComposition({id, component: Edit, durationInFrames: timeline.total, fps, width, height});
};

/** The whole edit, and each of its scenes on its own. */
const edit = (name: string, project: Project) => {
  const timeline = computeTimeline(project);
  return {
    whole: compose(compositionId(name), project, timeline),
    scenes: timeline.scenes.map((scn) =>
      compose(sceneCompositionId(name, scn), {...project, music: undefined}, {...timeline, scenes: [{...scn, start: 0}], total: scn.frames, warnings: []}),
    ),
  };
};

const main = projectJson as unknown as Project;
const mainTimeline = computeTimeline(main);

// Excerpts: a stretch of the long video, reframed to 9:16 (project.json → "shorts").
const excerpts = (main.shorts ?? []).map((short) => {
  const Excerpt: ComponentType = () => <Short project={main} timeline={mainTimeline} short={short} />;
  const {fps} = main.format;
  return defineComposition({id: compositionId(short.id), component: Excerpt, durationInFrames: Math.max(1, roundHalf((short.end - short.start) * fps)), fps, width: 1080, height: 1920});
});

// Native shorts: each shorts/<name>.json is an edit of its own, with its own script and vertical framing.
const shorts = import.meta.glob<{default: Project}>('../shorts/*.json', {eager: true});
const edits = [edit('', main), ...Object.entries(shorts).map(([file, mod]) => edit(file.replace(/^.*\/|\.json$/g, ''), mod.default))];

// Two with the same name would take down the whole Studio: the first one stays, and tools/timeline.ts warns.
const all = [...edits.map((e) => e.whole), ...excerpts, ...edits.flatMap((e) => e.scenes)];
export default all.filter((composition, i) => all.findIndex((other) => other.id === composition.id) === i);
