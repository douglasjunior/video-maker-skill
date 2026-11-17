import React from 'react';
import {colors} from '../theme';

/** Default lights, floor and background for the 3D scenes (workbench look). */
export const BaseScene: React.FC<{children: React.ReactNode; tilt?: number; background?: string; noFloor?: boolean}> = ({children, background, noFloor}) => {
  return (
    <>
      <color attach="background" args={[background ?? colors.lightGraphite]} />
      <ambientLight intensity={0.9} />
      <hemisphereLight args={['#fff6e0', '#3a4048', 1.1]} />
      <directionalLight position={[4, 8, 5]} intensity={2.8} />
      <directionalLight position={[-5, 4, 6]} intensity={1.0} />
      <directionalLight position={[-6, 3, -4]} intensity={0.8} color={colors.weld} />
      {noFloor ? null : (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.08, 0]} receiveShadow>
          <circleGeometry args={[7, 64]} />
          <meshStandardMaterial color="#3A4048" roughness={0.9} />
        </mesh>
      )}
      {children}
    </>
  );
};

/** camera position from distance and tilt (degrees) */
export const defaultCamera = (tilt = 28, distance = 7.5): [number, number, number] => {
  const r = (tilt * Math.PI) / 180;
  return [0, Math.sin(r) * distance, Math.cos(r) * distance];
};
