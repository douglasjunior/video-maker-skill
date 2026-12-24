/** Thumbnails: HTML pages turned into images (see HELP below). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import {cli, editName, fail, isMain, parseTime, projectRoot, readProject, requireFfmpeg, run, safeName, setupConsole} from './common';
import {type PageImage, photographPages} from './page_image';

const HELP = `usage: thumbnail.ts [-h] [--edit FILE] [--frame TIME] [--video FILE] [--browser BROWSER]

Turns every thumbnails/*.html into thumbnails/<name>.png (3840×2160, or 2160×3840 for shorts) and builds
thumbnails/preview.png: all options side by side in the sizes people really see, on light and dark pages.
Choose from the preview, not from the full size: what cannot be read there does not exist.

  node --import tsx tools/thumbnail.ts --frame 1:23    # saves that frame of the export in thumbnails/frames/, to use as a picture
  node --import tsx tools/thumbnail.ts                 # exports every option and the preview
`;

/** Widths in CSS pixels: phone feed, desktop home, suggested videos next to the player, search on a small phone. */
const SEEN_AT = {landscape: [360, 320, 168, 120], portrait: [180, 105]};
const UPLOAD_LIMIT = 2 * 1024 * 1024; // the API and the phone app refuse larger files; Studio on a computer takes 50 MB

function saveFrame(root: string, time: number, video: string | undefined): void {
  const project = readProject(root);
  const exported = [safeName(project.title || 'video').toLowerCase(), editName(root)].filter(Boolean).join('-');
  const source = path.resolve(video ?? path.join(root, 'output', `${exported}.mp4`));
  if (!fs.existsSync(source)) fail(`${path.relative(process.cwd(), source)} does not exist. Export the video first, or pass --video`);
  const output = path.join(root, 'thumbnails', 'frames', `${path.parse(source).name}-${time.toFixed(2).replace('.', '_')}.png`);
  fs.mkdirSync(path.dirname(output), {recursive: true});
  const {ffmpeg} = requireFfmpeg();
  run([ffmpeg, '-v', 'error', '-y', '-nostdin', '-ss', String(time), '-i', source, '-frames:v', '1', output]);
  console.log(path.relative(process.cwd(), output));
}

function previewPage(images: PageImage[]): string {
  const row = (background: string, color: string) => {
    const options = images.map(({output, width, height}) => {
      const portrait = height! > width;
      const sizes = (portrait ? SEEN_AT.portrait : SEEN_AT.landscape).map((w) => `<span style="width:${w}px"><img src="${pathToFileURL(output).href}"><i>12:34</i></span>`);
      return `<section><b>${path.parse(output).name}</b><div>${sizes.join('')}</div></section>`;
    });
    return `<main style="background:${background};color:${color}">${options.join('')}</main>`;
  };
  return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:15px system-ui,sans-serif}main{padding:24px}section{margin-bottom:22px}div{display:flex;gap:20px;align-items:flex-start;margin-top:8px}
span{position:relative;display:block;flex:none}img{width:100%;display:block;border-radius:8px}
i{position:absolute;right:6px;bottom:6px;background:#000c;color:#fff;font:600 12px system-ui;padding:1px 4px;border-radius:4px}</style>${row('#fff', '#111')}${row('#0f0f0f', '#eee')}`;
}

async function main(): Promise<void> {
  setupConsole();
  const {values: a} = cli(HELP, {frame: {type: 'string'}, video: {type: 'string'}, browser: {type: 'string'}});
  const root = projectRoot();
  if (a.frame) return saveFrame(root, parseTime(a.frame), a.video);

  const folder = path.join(root, 'thumbnails');
  const pages = fs.readdirSync(folder).filter((f) => f.endsWith('.html') && f !== 'example.html').sort();
  if (!pages.length) fail('no thumbnails yet: copy thumbnails/example.html to thumbnails/a.html and change it');
  const images = pages.map((name): PageImage => {
    const page = path.join(folder, name);
    const size = /<html[^>]*data-size="(\d+)x(\d+)"/.exec(fs.readFileSync(page, 'utf-8'));
    const [width, height] = size ? [Number(size[1]), Number(size[2])] : [1280, 720];
    return {page, output: page.replace(/\.html$/, '.png'), width, height, scale: width > height ? 3840 / width : 2160 / width};
  });
  await photographPages(images, a.browser);

  const {ffmpeg} = requireFfmpeg();
  for (const {output} of images) {
    const size = fs.statSync(output).size;
    let note = '';
    if (size > UPLOAD_LIMIT) {
      const light = output.replace(/\.png$/, '.jpg');
      run([ffmpeg, '-v', 'error', '-y', '-i', output, '-vf', 'scale=iw/2:-1', '-q:v', '3', light]);
      note = `; ${path.basename(light)} (${(fs.statSync(light).size / 1e6).toFixed(1)} MB) for the API or the phone app, limited to 2 MB`;
    }
    console.log(`${path.relative(process.cwd(), output)} (${(size / 1e6).toFixed(1)} MB)${note}`);
  }
  const preview = path.join(folder, '.preview.html');
  fs.writeFileSync(preview, previewPage(images));
  await photographPages([{page: preview, output: path.join(folder, 'preview.png'), width: 1160, scale: 1}], a.browser);
  fs.rmSync(preview);
  console.log(`${path.relative(process.cwd(), path.join(folder, 'preview.png'))}: look at the options here`);
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
