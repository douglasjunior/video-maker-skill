import React, {useEffect, useMemo, useState} from 'react';
import {continueRender, delayRender, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import {useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {BaseScene} from './util';

// Loads a .glb from public/models3d, centers it and fits the scale by itself.
// Check the model license (CC0/CC-BY) and note it in public/models3d/LICENSES.md.

export type GLBProps = {
  /** file name inside public/models3d/ */
  file: string;
  /** size of the longest side after fitting (scene units) */
  size?: number;
  /** turns per minute */
  spin?: number;
  /** initial rotation [x, y, z] in degrees */
  rotation?: [number, number, number];
  /** grows in on entry */
  entrance?: boolean;
  background?: string;
};

export const GLBModel: React.FC<GLBProps> = ({file, size = 3.2, spin = 4, rotation = [0, 0, 0], entrance = true, background}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const [scene, setScene] = useState<THREE.Group | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handle] = useState(() => delayRender(`Loading 3D model ${file}`));

  useEffect(() => {
    let alive = true;
    new GLTFLoader().load(
      staticFile(`models3d/${file}`),
      (gltf) => {
        if (alive) setScene(gltf.scene);
      },
      undefined,
      (e) => {
        if (alive) setError(String(e));
      },
    );
    return () => {
      alive = false;
    };
  }, [file, handle]);

  // During render the ThreeCanvas only draws when the frame changes: after the model enters the scene,
  // we request a draw (advance) and only then release the render — otherwise the frame comes out without the model.
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    if (!scene && !error) return;
    advance(performance.now());
    const id = requestAnimationFrame(() => continueRender(handle));
    return () => cancelAnimationFrame(id);
  }, [scene, error, advance, handle]);

  const fit = useMemo(() => {
    if (!scene) return null;
    const box = new THREE.Box3().setFromObject(scene);
    const dims = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const longest = Math.max(dims.x, dims.y, dims.z) || 1;
    const k = size / longest;
    return {k, offset: [-center.x * k, -box.min.y * k, -center.z * k] as [number, number, number]};
  }, [scene, size]);

  const s = entrance ? spring({frame, fps, config: {damping: 200}, durationInFrames: 24}) : 1;
  const ang = (frame / fps / 60) * spin * Math.PI * 2;
  const r = rotation.map((g) => (g * Math.PI) / 180) as [number, number, number];

  return (
    <BaseScene background={background}>
      {error ? (
        <mesh position={[0, 0.5, 0]}>
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial color="#E5484D" />
        </mesh>
      ) : null}
      {scene && fit ? (
        <group rotation={[r[0], r[1] + ang, r[2]]} scale={interpolate(s, [0, 1], [0.6, 1])}>
          <primitive object={scene} scale={fit.k} position={[fit.offset[0], fit.offset[1] - size * 0.35, fit.offset[2]]} />
        </group>
      ) : null}
    </BaseScene>
  );
};
