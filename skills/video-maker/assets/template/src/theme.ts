import {loadFont} from '@remotion/fonts';
import {staticFile} from 'remotion';

// Font: Barlow (industrial signage and plates — solid, legible on a phone screen, workshop look).
// Condensed for titles/impact; regular for captions and text. OFL license (public/fonts/OFL.txt).
//
// The files live in public/fonts/ and are loaded with @remotion/fonts: rendering works WITHOUT internet
// and never hangs waiting for Google Fonts (which can time out on a slow or blocked network).
// Want another Google font? Use @remotion/google-fonts (already installed), for example:
//   import {loadFont as load} from '@remotion/google-fonts/Oswald';
//   const {fontFamily} = load('normal', {weights: ['700'], subsets: ['latin']});
const BARLOW = 'Barlow VideoMaker';
const CONDENSED = 'Barlow Condensed VideoMaker';

for (const weight of ['500', '600', '700', '800']) {
  loadFont({family: BARLOW, url: staticFile(`fonts/barlow-latin-${weight}-normal.woff2`), weight});
}
for (const weight of ['600', '700', '800', '900']) {
  loadFont({family: CONDENSED, url: staticFile(`fonts/barlow-condensed-latin-${weight}-normal.woff2`), weight});
}

export const font = {
  text: `"${BARLOW}", "Segoe UI", Arial, sans-serif`,
  title: `"${CONDENSED}", "Arial Narrow", Arial, sans-serif`,
};

export const colors = {
  graphite: '#1D2024',
  lightGraphite: '#2B3036',
  steel: '#8A939C',
  paper: '#F3F0E8',
  weld: '#FFC21A', // welding yellow (default; project.style.accentColor overrides it)
  copper: '#C8743A',
  alert: '#E5484D',
  shadow: 'rgba(0,0,0,0.55)',
};

/** reference size: everything scales from the frame's shorter side (1080 in 1920×1080) */
export const scale = (width: number, height: number) => Math.min(width, height) / 1080;
