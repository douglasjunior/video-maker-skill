/**
 * HDR (HLG or PQ, BT.2020) → SDR (BT.709) as a 3D LUT. The LUT filter exists in every ffmpeg, while zscale and libplacebo
 * are missing from common builds, so phone clips look the same on the three systems.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const REFERENCE_WHITE = 203; // nits: diffuse white of HDR production (ITU-R BT.2408), becomes SDR white
const PEAK = 1000; // nits: brighter than this is clipped
const KNEE = 0.3; // below it (skin, most of the picture) nothing is compressed
const SIZE = 65;

const TO_LINEAR: Record<string, (x: number) => number> = {
  // nits on a 1000-nit display
  'arib-std-b67': (x) => PEAK * (x <= 0.5 ? (x * x) / 3 : (Math.exp((x - 0.55991073) / 0.17883277) + 0.28466892) / 12) ** 1.2,
  smpte2084: (x) => {
    const p = x ** (1 / 78.84375);
    return 10000 * (Math.max(0, p - 0.8359375) / (18.8515625 - 18.6875 * p)) ** (1 / 0.1593017578125);
  },
};

const BT2020_TO_BT709 = [
  [1.660491, -0.587641, -0.07285],
  [-0.12455, 1.1329, -0.008349],
  [-0.018151, -0.100579, 1.11873],
];

/** Mobius curve: identity up to the knee, then a smooth shoulder that takes the peak to 1. */
function compress(x: number): number {
  if (x <= KNEE) return x;
  const peak = PEAK / REFERENCE_WHITE;
  const a = (-KNEE * KNEE * (peak - 1)) / (KNEE * KNEE - 2 * KNEE + peak);
  const b = (KNEE * KNEE - 2 * KNEE * peak + peak) / (peak - 1);
  return ((b * b + 2 * b * KNEE + KNEE * KNEE) / (b - a)) * ((x + a) / (x + b));
}

/** One HDR signal color (0..1, BT.2020) as an SDR signal color (0..1, BT.709). */
export function toSdr(rgb: number[], transfer: string): number[] {
  const light = rgb.map((v) => TO_LINEAR[transfer](v) / REFERENCE_WHITE);
  const bt709 = BT2020_TO_BT709.map((row) => Math.max(0, row.reduce((sum, k, i) => sum + k * light[i], 0)));
  const brightest = Math.max(...bt709, 1e-9);
  const gain = compress(brightest) / brightest; // the same for the three channels, so the hue stays
  return bt709.map((v) => Math.min(1, v * gain) ** (1 / 2.4));
}

/** Writes the LUT (once) and returns the file name inside `folder`. */
export function writeLut(folder: string, transfer: string): string {
  const name = `hdr-${transfer}.cube`;
  const file = path.join(folder, name);
  if (fs.existsSync(file)) return name;
  const lines = [`LUT_3D_SIZE ${SIZE}`];
  const at = (i: number) => i / (SIZE - 1);
  for (let b = 0; b < SIZE; b++) {
    for (let g = 0; g < SIZE; g++) {
      for (let r = 0; r < SIZE; r++) lines.push(toSdr([at(r), at(g), at(b)], transfer).map((v) => v.toFixed(5)).join(' '));
    }
  }
  fs.mkdirSync(folder, {recursive: true});
  fs.writeFileSync(`${file}.partial`, `${lines.join('\n')}\n`);
  fs.renameSync(`${file}.partial`, file);
  return name;
}

/** Filters that apply the LUT. ffmpeg must run inside its folder: paths with ":" (Windows) can't be written safely in a filter. */
export function hdrFilters(lut: string): string[] {
  return ['scale=in_color_matrix=bt2020:in_range=tv:out_range=pc', 'format=gbrp12le', `lut3d=file=${lut}:interp=tetrahedral`, 'setparams=color_primaries=bt709:color_trc=bt709'];
}
