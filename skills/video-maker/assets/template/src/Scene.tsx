import React from 'react';
import {AbsoluteFill, Audio, Sequence, interpolate, staticFile, useCurrentFrame} from 'freemotion';
import type {SceneCalc, OverlayCalc} from './timeline';
import type {Project} from './types';
import {Warnings} from './components/Warnings';
import {Animation} from './components/Animation';
import {Scene3D} from './components/Scene3D';
import {Highlight, Image, List} from './components/Graphics';
import {Captions} from './components/Captions';
import {Effect} from './components/Sound';
import {Skeleton, ObjectInHand, Trail} from './components/Tracking';
import {Hook, ImpactWord, InfoText, Title} from './components/Texts';
import {FramedMedia, Shot} from './components/Shot';
import {colors} from './theme';

// layer order (bottom to top)
const LAYER: Record<string, number> = {
  clip: 0.5, impactWord: 1, skeleton: 1.5, trail: 1.6, objectInHand: 1.7, scene3d: 2, animation: 2, image: 2, highlight: 3, list: 4, infoText: 4, title: 5, hook: 6, effect: 9,
};

const fileName = (clip: string) => clip.replace(/^.*\//, '');
/** "EnergyFlow" → "Energy flow" */
const words = (component: string) => component.replace(/(?<=[a-z0-9])[A-Z]/g, (c) => ` ${c.toLowerCase()}`);

/** What the timeline of the Studio calls an overlay. */
function overlayName({overlay: o}: OverlayCalc): string {
  if ('text' in o && o.text) return String(o.text).replace(/\*/g, '');
  if (o.type === 'clip' && o.clip) return fileName(o.clip);
  if (o.type === 'animation') return words(o.name);
  return words(o.type === 'scene3d' ? o.scene : o.type);
}

const TEXTS = ['title', 'infoText', 'list', 'hook', 'impactWord'];

const OverlayView: React.FC<{oc: OverlayCalc; scn: SceneCalc}> = ({oc, scn}) => {
  const o = oc.overlay;
  const q = oc.frames;
  const base = {shots: scn.shots, from: oc.from, frames: q};
  switch (o.type) {
    case 'skeleton':
      return <Skeleton {...base} style={o.style} color={o.color} handColor={o.handColor} body={o.body} hands={o.hands} head={o.head} thickness={o.thickness} dim={o.dim} />;
    case 'trail':
      return <Trail {...base} point={o.point} color={o.color} length={o.length} thickness={o.thickness} sparks={o.sparks} />;
    case 'objectInHand':
      return (
        <ObjectInHand {...base} model={o.model} animation={o.animation} hand={o.hand} scale={o.scale} offset={o.offset} spin={o.spin} turn={o.turn} shadow={o.shadow} critter={o.critter} />
      );
    case 'title':
      return <Title text={o.text} subtitle={o.subtitle} style={o.style} kicker={o.kicker} number={o.number} frames={q} />;
    case 'infoText':
      return <InfoText text={o.text} subtitle={o.subtitle} side={o.side} frames={q} />;
    case 'highlight':
      return <Highlight x={o.x} y={o.y} radius={o.radius} label={o.label} dim={o.dim} frames={q} />;
    case 'list':
      return <List title={o.title} items={oc.items ?? []} side={o.side} check={o.check} frames={q} />;
    case 'clip':
      return oc.shot ? <Shot sc={oc.shot} /> : null;
    case 'image':
      return <Image file={o.file} position={o.position} caption={o.caption} frames={q} />;
    case 'scene3d':
      return <Scene3D scene={o.scene} props={o.props} screen={o.screen} frames={q} />;
    case 'animation':
      return <Animation name={o.name} props={o.props} screen={o.screen} cues={oc.cues} frames={q} />;
    case 'hook':
      return <Hook text={o.text} frames={q} />;
    case 'impactWord':
      return (
        <>
          <ImpactWord text={o.text} color={o.color} frames={q} />
          {oc.cutout ? (
            <FramedMedia
              sc={oc.cutout.shot}
              src={oc.cutout.src}
              transparent
              muted
              noBackground
              offset={oc.from - oc.cutout.shot.from}
              initialCut={oc.cutout.initialCut}
            />
          ) : null}
        </>
      );
    default:
      return null;
  }
};

export const Scene: React.FC<{scn: SceneCalc; project: Project; noCaptions?: boolean}> = ({scn, project, noCaptions}) => {
  const frame = useCurrentFrame();
  const captionMode = project.style?.captions ?? 'word';
  const sorted = [...scn.overlays].sort((a, b) => (LAYER[a.overlay.type] ?? 5) - (LAYER[b.overlay.type] ?? 5) || a.index - b.index);
  const narr = scn.scene.narration;

  return (
    <AbsoluteFill style={{background: colors.graphite}}>
      {scn.shots.map((sc, i) => (
        <Sequence key={`t${i}`} from={sc.from} durationInFrames={sc.frames} name={sc.frozen ? 'missing image' : fileName(sc.shot.image ?? sc.shot.clip)} track="clip">
          <Shot sc={sc} narration={scn.narration} />
        </Sequence>
      ))}

      {scn.narration && narr?.file && !scn.narration.estimated ? (
        <Sequence from={scn.narration.from} durationInFrames={scn.narration.frames + 2} name="narration" track="sound" layout="none">
          <Audio src={staticFile(narr.file)} volume={narr.volume ?? 1} />
        </Sequence>
      ) : null}

      {sorted.map((oc) =>
        oc.overlay.type === 'effect' ? null : (
          <Sequence key={`s${oc.index}`} from={oc.from} durationInFrames={oc.frames} name={overlayName(oc)} track={TEXTS.includes(oc.overlay.type) ? 'text' : 'clip'}>
            <OverlayView oc={oc} scn={scn} />
          </Sequence>
        ),
      )}

      {scn.overlays.flatMap((oc) => {
        const sound = oc.overlay.sound;
        if (!sound) return [];
        if (oc.overlay.type === 'list' && oc.items?.length) {
          return oc.items.map((it, j) => <Effect key={`e${oc.index}-${j}`} sound={sound} from={oc.from + it.frame} volume={oc.overlay.soundVolume} />);
        }
        return [<Effect key={`e${oc.index}`} sound={sound} from={oc.from} volume={oc.overlay.soundVolume} />];
      })}

      {!noCaptions && captionMode !== 'none' && scn.words.length ? (
        <Captions words={scn.words} mode={captionMode} size={project.style?.captionSize} />
      ) : null}

      {scn.scene.transition === 'fade' ? (
        <AbsoluteFill style={{background: '#000', opacity: interpolate(frame, [0, 10], [1, 0], {extrapolateRight: 'clamp'}), pointerEvents: 'none'}} />
      ) : null}

      <Warnings title={`Scene ${scn.index + 1} — ${scn.scene.name}`} warnings={scn.warnings} />
    </AbsoluteFill>
  );
};
