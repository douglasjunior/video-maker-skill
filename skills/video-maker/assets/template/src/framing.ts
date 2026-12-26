import type {ShotCalc} from './timeline';

type XY = [number, number];

/** Framing at a local shot frame, in the same order as the CSS transforms. */
export function framingAtFrame(sc: ShotCalc, frame: number) {
  const {shot} = sc;
  const total = sc.frozen ? sc.frozenFrame + 1 : sc.frames;
  const t = Math.max(0, Math.min(1, frame / Math.max(1, total - 1)));
  const progress = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2;
  const lerp = (a: number, b: number) => a + (b - a) * progress;
  const from = shot.zoom?.from ?? 1;
  const scale = lerp(from, shot.zoom?.to ?? from);
  const [x, y] = shot.zoom?.focus ?? [0.5, 0.5];
  const [toX, toY] = shot.zoom?.focusTo ?? [x, y];
  const focus: XY = [lerp(x, toX), lerp(y, toY)];
  const rotation = (((shot.rotation ?? 0) % 360) + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;
  const mirror = shot.mirror ?? false;
  const objectFit: 'contain' | 'cover' = shot.fit === 'contain' ? 'contain' : 'cover';

  // CSS rotates the media box, then mirrors the frame. Invert those steps for object-position.
  const [fx, fy] = [mirror ? 1 - focus[0] : focus[0], focus[1]];
  let objectPosition: XY = [0.5, 0.5];
  if (objectFit === 'cover') {
    switch (rotation) {
      case 90: objectPosition = [fy, 1 - fx]; break;
      case 180: objectPosition = [1 - fx, 1 - fy]; break;
      case 270: objectPosition = [1 - fy, fx]; break;
      default: objectPosition = [fx, fy];
    }
  }

  /** Maps a normalized media point to pixels in the output frame. */
  const point = (x: number, y: number, mediaWidth: number, mediaHeight: number, width: number, height: number): XY => {
    const boxWidth = sideways ? height : width;
    const boxHeight = sideways ? width : height;
    const fit = objectFit === 'contain' ? Math.min : Math.max;
    const ratio = fit(boxWidth / mediaWidth, boxHeight / mediaHeight);
    const mediaW = mediaWidth * ratio;
    const mediaH = mediaHeight * ratio;
    const u = (boxWidth - mediaW) * objectPosition[0] + mediaW * x - boxWidth / 2;
    const v = (boxHeight - mediaH) * objectPosition[1] + mediaH * y - boxHeight / 2;
    const angle = rotation * Math.PI / 180;
    const px = width / 2 + (u * Math.cos(angle) - v * Math.sin(angle)) * (mirror ? -1 : 1);
    const py = height / 2 + u * Math.sin(angle) + v * Math.cos(angle);
    const ox = focus[0] * width;
    const oy = focus[1] * height;
    return [ox + (px - ox) * scale, oy + (py - oy) * scale];
  };

  return {scale, focus, rotation, sideways, mirror, objectFit, objectPosition, point};
}
