import {createContext, useContext} from 'react';
import {colors} from './theme';

export type Visual = {
  /** accent color (welding yellow by default) */
  accent: string;
  /** scale factor for graphic elements (1 at 1080p) */
  k: number;
  width: number;
  height: number;
  vertical: boolean;
};

export const VisualContext = createContext<Visual>({accent: colors.weld, k: 1, width: 1920, height: 1080, vertical: false});
export const useVisual = () => useContext(VisualContext);
