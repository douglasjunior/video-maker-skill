import React from 'react';
import {Critter} from './Critter';
import {AssemblyExample} from './AssemblyExample';
import {EnergyFlow} from './EnergyFlow';
import {GLBModel} from './GLBModel';
import {ExplodedView} from './ExplodedView';

// Name → component registry. To create a new scene: create src/scenes3d/MyScene.tsx
// (following docs/scenes3d.md) and add a line here. In project.json use {"type":"scene3d","scene":"MyScene"}.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const SCENES_3D: Record<string, React.FC<any>> = {
  Critter,
  AssemblyExample,
  EnergyFlow,
  GLBModel,
  ExplodedView,
};
