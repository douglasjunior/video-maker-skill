// Remotion configuration (applies to the Studio and to `npx remotion render`).
// https://www.remotion.dev/docs/config
import {Config} from '@remotion/cli/config';

// Stable WebGL for the 3D scenes (@remotion/three).
// Machine without a GPU / 3D render coming out black? Run with --gl=swangle (slower, but always works):
//   npx remotion render Video output/video.mp4 --gl=swangle
Config.setChromiumOpenGlRenderer('angle');
Config.setVideoImageFormat('jpeg');
Config.setJpegQuality(92);
Config.setOverwriteOutput(true);
Config.setEntryPoint('src/index.ts');
