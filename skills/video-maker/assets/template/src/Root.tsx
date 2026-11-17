import React from 'react';
import {Composition} from 'remotion';
// project.json is imported directly: when Claude edits the file, the Studio reloads by itself.
import projectJson from '../project.json';
import {roundHalf, computeTimeline} from './timeline';
import {Short} from './Short';
import type {Project, Short as TShort} from './types';
import {Video} from './Video';

const project = projectJson as unknown as Project;

// No defaultProps: everything comes from project.json (the Studio props panel is empty on purpose —
// editing happens in the JSON, not there).
const timeline = computeTimeline(project);
const FullVideo: React.FC = () => <Video project={project} timeline={timeline} />;
const shortFactory = (s: TShort): React.FC => {
  const ShortX: React.FC = () => <Short project={project} timeline={timeline} short={s} />;
  return ShortX;
};

export const Root: React.FC = () => {
  const {width, height, fps} = project.format;
  return (
    <>
      <Composition id="Video" component={FullVideo} durationInFrames={timeline.total} fps={fps} width={width} height={height} />
      {(project.shorts ?? []).map((s) => (
        <Composition
          key={s.id}
          id={`Short-${s.id.replace(/[^a-zA-Z0-9-]/g, '-')}`}
          component={shortFactory(s)}
          durationInFrames={Math.max(1, roundHalf((s.end - s.start) * fps))}
          fps={fps}
          width={1080}
          height={1920}
        />
      ))}
    </>
  );
};
