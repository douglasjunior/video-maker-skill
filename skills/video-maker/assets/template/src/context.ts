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
  /** size of the captions of project.json */
  captionSize?: number;
};

export const CAPTION_SIZE = 58;
/** Bottom of the captions, and the lowest place for a text that must not touch them (they take up to two lines). */
export const captionBottom = (vertical: boolean, big?: boolean): number => (big || vertical ? 520 : 80);
export const aboveCaptions = ({vertical, captionSize}: Visual): number => captionBottom(vertical) + 2 * 1.12 * (captionSize ?? CAPTION_SIZE) + (vertical ? 30 : 0);

export const VisualContext = createContext<Visual>({accent: colors.weld, k: 1, width: 1920, height: 1080, vertical: false});
export const useVisual = () => useContext(VisualContext);
