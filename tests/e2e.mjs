#!/usr/bin/env node
// Makes a small video from nothing, with every step of the skill, the way an agent would: node tests/e2e.mjs [FOLDER]
// Needs ffmpeg and the project dependencies (it runs npm ci unless NODE_MODULES points to a folder to reuse).
// Set GL=swangle on machines without a GPU, and RECORD=1 to also record the screen for a few seconds.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const REPO = path.dirname(import.meta.dirname);
const SKILL = path.join(REPO, 'skills', 'video-maker');
// spaces, accents and an apostrophe on purpose
const PROJECT = path.join(path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-'))), "Vídeo d'água 1");
const file = (...parts) => path.join(PROJECT, ...parts);
const browserCache = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-browser-'));
// Windows holds the executable for a moment after the browser closes
process.on('exit', () => fs.rmSync(browserCache, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}));
const env = {...process.env, PLAYWRIGHT_BROWSERS_PATH: browserCache, VIDEO_MAKER_BROWSER: '', ELEVENLABS_API_KEY: 'test', NODE_OPTIONS: `--import=${pathToFileURL(path.join(REPO, 'tests', 'fake_elevenlabs.mjs')).href}`};

function node(args, {cwd = PROJECT, code = 0} = {}) {
  const r = spawnSync(process.execPath, args, {cwd, env, encoding: 'utf-8', maxBuffer: 1 << 28});
  const output = `${r.stdout}${r.stderr}`;
  assert.equal(r.status, code, `${args.join(' ')} ended with ${r.status}:\n${output.slice(-3000)}`);
  return output;
}
const tool = (name, args = [], options) => node(['--import', 'tsx', path.join('tools', `${name}.ts`), ...args], options);
const read = (name) => JSON.parse(fs.readFileSync(file(name), 'utf-8'));
const write = (name, data) => fs.writeFileSync(file(name), JSON.stringify(data, null, 2));
const ffmpeg = (...args) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], {stdio: 'inherit'}).status, 0);

async function step(name, action) {
  const started = Date.now();
  await action();
  console.log(`✔ ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}

await step('create the project', () => {
  fs.mkdirSync(path.dirname(PROJECT), {recursive: true});
  const reuse = process.env.NODE_MODULES;
  node([path.join(SKILL, 'scripts', 'create_project.mjs'), PROJECT, '--title', 'Test: one', ...(reuse ? [] : ['--install'])], {cwd: REPO});
  if (reuse) {
    fs.symlinkSync(path.resolve(reuse), file('node_modules'), 'junction');
    tool('render', ['--prepare-browser', '--download']);
  }
  assert.match(tool('render', ['--prepare-browser']), /The render browser is ready:/);
  node([path.join('tools', 'check_environment.mjs')]);
  node([file('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit']);
});

await step('prepare and analyze the clips', () => {
  node([path.join(SKILL, 'scripts', 'generate_test_clips.mjs'), file('raw')], {cwd: REPO});
  tool('prepare_clips');
  tool('analyze_clips');
  assert.ok(fs.readdirSync(file('analysis', 'sheets')).length > 0);
  const {clips} = read('analysis/clips.json');
  assert.equal(clips.length, 3);
  assert.ok(clips.some((c) => c.vertical) && clips.some((c) => c.hdr === 'HLG' && c.tonemap));
});

await step('assemble', () => {
  ffmpeg('-f', 'lavfi', '-i', 'sine=f=330:d=5', file('public', 'music', 'tone.mp3'));
  const clips = read('analysis/clips.json').clips.map((c) => c.file);
  const project = read('project.json');
  Object.assign(project, {
    originalAudio: 0.5,
    music: {file: 'music/tone.mp3', volume: 0.2, volumeUnderSpeech: 0.05},
    shorts: [{id: 'excerpt', start: 1, end: 5, hook: 'An *excerpt*'}],
    scenes: [
      {id: 'opening', name: 'Opening', chapter: 'Opening', shots: [{clip: clips[0], start: 8, end: 14}], narration: {text: 'The first sentence of the test.'},
        overlays: [{type: 'title', text: 'A *title*', at: 0, duration: 2, sound: 'riser'}]},
      {id: 'compare', name: 'Compare', mode: 'cut', shots: [{clip: clips[0], start: 9, end: 12}, {clip: clips[1], start: 1, end: 9, onWord: 'second', fit: 'contain'}],
        narration: {text: 'This is one clip, and the second one is vertical.'}, overlays: [{type: 'clip', clip: clips[2], start: 1, end: 2, at: 0.2, volume: 0.5}, {type: 'infoText', text: 'On the word', onWord: 'second', sound: 'pop'}]},
      {id: 'bars', name: 'Bars', shots: [], narration: {text: 'Before, nine. After, four.'},
        overlays: [{type: 'animation', name: 'BarCompare', cues: {bar1: 'before', bar2: 'after'}, props: {title: 'Time', unit: 's', bars: [{label: 'Before', value: 9}, {label: 'After', value: 4, highlight: true}]}}]},
      {id: 'depth', name: '3D', transition: 'fade', shots: [], narration: {text: 'And a scene in three dimensions.'}, overlays: [{type: 'scene3d', scene: 'EnergyFlow'}]},
    ],
  });
  Object.assign(project.narration, {engine: 'elevenlabs', voice: 'test'});
  write('project.json', project);
  write('shorts/tip.json', {...project, title: 'Tip', shorts: undefined, format: {width: 1080, height: 1920, fps: 30}, scenes: [
    {id: 'hook', name: 'Hook', shots: [{clip: clips[1], start: 0, end: 5}], narration: {text: 'A short with its own script.'}, overlays: [{type: 'hook', text: 'Own *script*'}]},
  ]});
});

await step('cut someone talking, without a transcription model', () => {
  // a tone for each stretch of speech, as long as the sentence would take
  const sentences = [['Hello and welcome to the test.', 0.5], ['The switch was broken.', 3], ['The switch was broken, so the light came on only sometimes.', 6], ['This one goes away.', 11], ['And now it works every time.', 14]];
  const spoken = sentences.map(([text, start]) => `between(t,${start},${start + text.length / 15})`).join('+');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=17', '-f', 'lavfi', '-i', `aevalsrc='0.3*sin(880*t)*(${spoken})':d=17`, '-pix_fmt', 'yuv420p', file('raw', 'TALK.mp4'));
  tool('prepare_clips');
  tool('cut_speech', ['clips/TALK.mp4', '--dry-run'], {code: 3});
  tool('transcribe', ['--clip', 'clips/TALK.mp4', '--text', sentences.map(([text]) => text).join(' ')]);
  assert.match(tool('cut_speech', ['clips/TALK.mp4', '--dry-run', '--remove', 'this one goes away']), /− \[00:03.0\] The switch was broken\.[^]*✓ \[00:06.0\]/);
  tool('cut_speech', ['clips/TALK.mp4', '--between', '10', '17', '--remove', 'this one goes away', '--edit', 'shorts/talk.json']); // creates it
  const {scenes, format} = read('shorts/talk.json');
  assert.ok(format.height > format.width);
  assert.equal(scenes.flatMap((s) => s.captions.map((w) => w.t)).join(' '), 'And now it works every time.');
  fs.rmSync(file('shorts', 'talk.json'));
});

await step('narration, also for the short and for a translation', () => {
  assert.match(tool('generate_narration', ['--estimate']), /credits/);
  tool('generate_narration');
  assert.match(tool('generate_narration'), /Nothing changed/);
  tool('generate_narration', ['--edit', 'shorts/tip.json']);
  tool('generate_narration', ['--lang', 'es']);
  const translation = read('translations/es.json');
  Object.values(translation.scenes).forEach((s) => (s.text = s.source.slice(0, 24)));
  write('translations/es.json', translation);
  tool('generate_narration', ['--lang', 'es']);
  assert.doesNotMatch(tool('timeline'), /⚠/);
});

await step('audio that was paid for is never lost', () => {
  const original = read('project.json');
  const change = (edit) => {
    const project = read('project.json');
    edit(Object.fromEntries(project.scenes.map((s) => [s.id, s.narration])));
    write('project.json', project);
  };
  const audioOf = (id) => read('project.json').scenes.find((s) => s.id === id).narration;
  const before = {opening: audioOf('opening'), bars: audioOf('bars')};
  change(({opening, bars}) => ([opening.text, bars.text] = [bars.text, opening.text]));
  assert.doesNotMatch(tool('generate_narration'), /credits/, 'the same sentences in another order are free');
  assert.deepEqual([audioOf('opening').file, audioOf('bars').file], [before.bars.file, before.opening.file]);
  // settings to compare, and back to the first
  write('project.json', original);
  tool('generate_narration', ['--scenes', 'opening', '--takes', '2']);
  change(({opening}) => (opening.settings = {stability: 0.9}));
  assert.match(tool('generate_narration', ['--scenes', 'opening']), /take 4/);
  tool('generate_narration', ['--scenes', 'opening', '--pick', '4']);
  assert.match(tool('generate_narration'), /Nothing changed/);
  // the tool stops halfway: what was done before is kept
  change(({opening, bars}) => {
    opening.text = 'Another first sentence.';
    Object.assign(bars, {text: 'Local voice.', engine: 'piper', voice: 'xx_XX-none-low'});
  });
  tool('generate_narration', [], {code: 3});
  assert.equal(audioOf('opening').generatedText, 'Another first sentence.');
  write('project.json', original);
});

const gl = process.env.GL ? ['--gl', process.env.GL] : [];
await step('export, reusing what did not change', () => {
  assert.match(tool('render', gl), /4 to render, 0 from the cache/);
  const project = read('project.json');
  project.music.volume = 0.1;
  project.scenes[0].overlays[0].text = 'Another *title*';
  write('project.json', project);
  assert.match(tool('render', gl), /1 to render, 3 from the cache/);
  assert.equal(fs.readdirSync(file('output')).filter((f) => /^test_one.*\.mp4$/.test(f)).length, 2, 'the previous export is kept');
  tool('render', ['--edit', 'shorts/tip.json', ...gl]);
  tool('render', ['--composition', 'Short-excerpt', '--fast', ...gl]);
});

await step('a short created after the first export, and images of a moment', () => {
  assert.match(tool('generate_shorts', ['--id', 'late', '--native']), /created shorts.late\.json/);
  tool('generate_shorts', ['--id', 'late', '--native'], {code: 1}); // never over one that exists
  const [{file: clip}] = read('analysis/clips.json').clips;
  write('shorts/late.json', {...read('shorts/late.json'), title: 'Late', music: undefined, originalAudio: 0, scenes: [{id: 'only', name: 'Only', mode: 'free', shots: [{clip, start: 0, end: 1.5}]}]});
  tool('render', ['--edit', 'shorts/late.json', ...gl]);
  assert.ok(fs.readdirSync(file('output')).some((f) => /^late.*\.mp4$/.test(f)));
  assert.match(tool('check_video', ['--edit', 'shorts/late.json', '--no-sheets']), /has no sound[^]*OK: no technical problem/);
  tool('render', ['--still', '0:01', '2.5', ...gl]);
  assert.deepEqual(fs.readdirSync(file('output', 'stills')).sort(), ['video-0_01.png', 'video-2.5.png']);
});

await step('pan a landscape image across a portrait shot', () => {
  const width = 360;
  const height = 640;
  fs.mkdirSync(file('public', 'images'), {recursive: true});
  ffmpeg('-f', 'lavfi', '-i', 'color=black:s=640x360', '-vf',
    'drawbox=x=0:y=0:w=64:h=360:color=red:t=fill,drawbox=x=576:y=0:w=64:h=360:color=blue:t=fill',
    '-frames:v', '1', '-update', '1', file('public', 'images', 'edges.png'));
  write('shorts/pan.json', {
    ...read('project.json'), title: 'Photo pan', music: undefined, shorts: undefined, format: {width, height, fps: 30},
    scenes: [{id: 'pan', name: 'Pan', shots: [{image: 'images/edges.png', duration: 1, zoom: {focus: [0, 0.5], focusTo: [1, 0.5]}}]}],
  });
  const output = file('output', 'photo_pan.mp4');
  tool('render', ['--edit', 'shorts/pan.json', '--output', output, ...gl]);
  const frames = spawnSync('ffmpeg', ['-v', 'error', '-i', output,
    '-vf', 'select=eq(n\\,0)+eq(n\\,29),format=rgb24,crop=iw:1:0:ih/2',
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']);
  assert.equal(frames.status, 0, frames.stderr.toString());
  assert.equal(frames.stdout.length, width * 3 * 2);
  const pixel = (frame, x) => [...frames.stdout.subarray((frame * width + x) * 3, (frame * width + x + 1) * 3)];
  const [red, greenAtStart, blueAtStart] = pixel(0, 8);
  const [redAtEnd, greenAtEnd, blue] = pixel(1, width - 9);
  assert.ok(red > 200 && greenAtStart < 40 && blueAtStart < 40, 'the first frame shows the red left edge');
  assert.ok(blue > 200 && redAtEnd < 40 && greenAtEnd < 40, 'the last frame shows the blue right edge');
});

await step('check', () => {
  assert.match(tool('check_video'), /OK: no technical problem/);
  assert.match(tool('check_video', ['--edit', 'shorts/tip.json']), /OK: no technical problem/);
  ffmpeg('-i', file('output', 'test_one.mp4'), '-af', 'volume=30dB', '-c:v', 'copy', file('output', 'loud.mp4'));
  assert.match(tool('check_video', ['--video', 'output/loud.mp4', '--no-sheets'], {code: 1}), /clipped|full volume/);
});

await step('captions, dub and thumbnail', () => {
  tool('export_captions');
  tool('export_captions', ['--lang', 'es']);
  assert.match(fs.readFileSync(file('publish', 'test_one.en.srt'), 'utf-8'), /-->/);
  tool('mix', ['--lang', 'es', '--output', 'output/es.m4a']);
  tool('thumbnail', ['--frame', '0:01']);
  fs.copyFileSync(file('thumbnails', 'example.html'), file('thumbnails', 'a.html'));
  tool('thumbnail');
  assert.ok(fs.statSync(file('thumbnails', 'a.png')).size > 10000);
});

await step('publication data', () => {
  tool('publish_youtube', ['--new']);
  assert.match(tool('publish_youtube', ['--check'], {code: 1}), /ask the owner/);
  write('publish/video.json', {...read('publish/video.json'), title: 'A title', description: 'Text', madeForKids: false, containsSyntheticMedia: false, hasPaidPromotion: false});
  assert.match(tool('publish_youtube', ['--check']), /^OK/m);
});

const start = (...args) => {
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], {cwd: PROJECT, env});
  const out = {child, text: '', ended: new Promise((resolve) => child.once('close', resolve))};
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (out.text += d));
  return out;
};
const until = async (what, condition) => {
  for (let i = 0; i < 150; i++) {
    const value = await condition();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail(`${what} did not happen`);
};
await step('the chat of the panel', async () => {
  const panel = start('panel/server.ts', '--no-browser', '--no-studio', '--port', '3990');
  try {
    const agent = start('tools/chat.ts', 'wait', '--name', 'Tester'); // together with the panel, on purpose
    const {url} = await until('opening the panel', () => fs.existsSync(file('.panel', 'server.json')) && read('.panel/server.json'));
    const call = async (route, body) => {
      const r = await fetch(new URL(route, url), {method: body ? 'POST' : 'GET', headers: {'X-Video-Maker-Token': new URL(url).hash.slice('#t='.length), 'Content-Type': 'application/json'}, body: body && JSON.stringify(body)});
      return {status: r.status, ...(await r.json())};
    };
    const events = () => call('/api/events?since=0');
    await until('listening', async () => (await events()).chat.status === 'listening');
    await call('/api/request', {text: 'A "title" with `code` and $HOME', moment: {from: 1}});
    assert.equal(await agent.ended, 0, `chat.ts wait ended badly: ${agent.text}`);
    assert.match(agent.text, /with the video at 00:01\.0 \(scene 1 "Opening"[^]*A "title" with `code` and \$HOME/);
    assert.equal((await call('/api/undo', {})).status, 409, 'no Undo in the middle of the work');
    await call('/api/request', {text: 'one more thing'});
    assert.match(tool('chat', ['say', 'On it']), /one more thing/);
    const title = read('project.json').title;
    write('project.json', {...read('project.json'), title: 'Changed'});
    fs.writeFileSync(file('.panel', 'reply.txt'), 'Done:\n"quoted" `code` $HOME');
    const next = start('tools/chat.ts', 'reply', '--wait', '--file', '.panel/reply.txt');
    const reply = await until('the answer', async () => (await events()).events.find((e) => e.type === 'reply'));
    assert.equal(reply.text, 'Done:\n"quoted" `code` $HOME');
    await until('listening again', async () => (await events()).chat.status === 'listening');
    assert.equal((await call('/api/undo', {})).status, 200);
    assert.equal(read('project.json').title, title);
    assert.match(tool('chat', ['wait', '--timeout', '1']), /NOTHING YET/);
    assert.equal(await next.ended, 0, `chat.ts reply --wait ended badly: ${next.text}`);
    assert.match(next.text, /ANOTHER AGENT TOOK OVER/);
    const last = start('tools/chat.ts', 'wait', '--name', 'Last');
    await until('listening', async () => (await events()).chat.agent === 'Last');
    panel.child.kill();
    assert.equal(await last.ended, 0, `chat.ts wait ended badly: ${last.text}`);
    assert.match(last.text, /THE PANEL IS CLOSED/);
  } finally {
    panel.child.kill();
    await panel.ended;
  }
});

await step('the panel follows the video and controls it', async () => {
  const {chromium} = createRequire(file('package.json'))('playwright-core');
  const executablePath = /ready: (.+)/.exec(tool('render', ['--prepare-browser']))[1].trim();
  fs.renameSync(file('.panel'), file('.panel-chat-test'));
  const panel = start('panel/server.ts', '--no-browser', '--port', '3995');
  const browser = await chromium.launch({executablePath});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}});
    const url = new URL((await until('opening the panel', () => /http:\/\/\S+#t=\S+/.exec(panel.text)))[0]);
    const panelData = async (route) => {
      const response = await page.request.get(new URL(route, url).href, {headers: {'X-Video-Maker-Token': url.hash.slice(3)}});
      assert.ok(response.ok());
      return response.json();
    };
    await page.goto(url.href);
    await page.waitForSelector('#btPick:not([hidden])', {timeout: 60000});
    const moment = (expected) => page.waitForFunction((text) => new RegExp(text).test(document.querySelector('#moment').value), expected);
    const exportButton = (name) => page.getByRole('button', {name: `Export ${name}`, exact: true});
    const composition = page.frameLocator('#studio').locator('select:has(option[value="Short-late"])');
    const suggestions = (expected) => page.waitForFunction((labels) => {
      const box = document.querySelector('#suggestions');
      return !box.hidden && [...box.children].map((b) => b.textContent).join('\n') === labels.join('\n');
    }, expected);
    const mainSuggestions = [
      'Make it more dynamic', 'On-screen hook at the start', 'Highlight the part at this moment',
      'Zoom in on the detail here', 'Timelapse this segment',
    ];
    await suggestions(mainSuggestions);
    await page.locator('#suggestions button').first().click();
    assert.equal(await page.inputValue('#text'), mainSuggestions[0]);
    await composition.selectOption('Short-late');
    await suggestions([...mainSuggestions, 'Add a narration', 'Add music']);
    await composition.selectOption('Video');
    await suggestions(mainSuggestions);
    const ask = async (text) => {
      await page.fill('#text', text);
      await page.click('#btSend');
      const request = tool('chat', ['wait', '--timeout', '20']);
      await page.waitForSelector('.msg-user + #agent[data-status="working"]:last-child'); // shown as the last message
      return request;
    };
    await moment('^00:00\\.0$');
    await page.click('#tab-scenes');
    await page.click('.scene-bt >> nth=1');
    await moment('^00:0.+–');
    assert.match(await ask('shorter'), /request about 00:0.+–.+ \(all of scene 2 "Compare", id compare\)\nshorter/);
    await page.waitForSelector('#suggestions', {state: 'hidden'});

    const project = read('project.json');
    project.scenes[0].overlays[0].text = 'What *changed*';
    write('project.json', project);
    tool('chat', ['reply', 'Done.']);
    await page.waitForSelector('.changes');
    assert.match(await page.textContent('.changes'), /1\. Opening/);
    await page.click('.changes .chip'); // goes to the first scene, and plays it
    await moment('^00:00');
    await moment('^00:01');
    await page.click('#btPick');
    const layer = page.frameLocator('#studio').locator('[data-freemotion-pick]');
    const {width, height} = await layer.boundingBox();
    await layer.click({position: {x: width / 4, y: height / 2}});
    await page.waitForFunction(() => /point/.test(document.querySelector('#momentHint').textContent));
    const request = await ask('bigger');
    assert.match(request, /request about 00:0\d\.\d ◎ \(scene 1 "Opening"/);
    assert.match(request, /render\.ts --still \S+ --mark \S+\)/);
    const [, still, x, y] = /render\.ts (--still \S+ --mark ([\d.]+),([\d.]+))\)/.exec(request);
    assert.ok(Math.abs(x - 0.25) < 0.01 && Math.abs(y - 0.5) < 0.01, `the point is not where the click was: ${still}`); // a click lands on a whole pixel
    assert.match(tool('render', [...still.split(' '), ...gl]), /-mark\.png/);

    await exportButton('main video').waitFor();
    await composition.selectOption('Short-excerpt');
    await exportButton('excerpt excerpt').waitFor();
    await composition.selectOption('Short-late');
    await exportButton('short late').waitFor();
    const options = page.getByRole('button', {name: 'Export options'});
    const status = page.locator('#btExportStatus');
    const notice = page.locator('#exportNotice');
    const menu = page.locator('#exportOptions');
    const light = menu.getByRole('button', {name: /Export a light version/});

    await options.focus();
    await page.keyboard.press('Enter');
    await light.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({state: 'hidden'});
    assert.equal(await options.evaluate((button) => button === document.activeElement), true);
    await page.setViewportSize({width: 360, height: 800});
    await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
    await options.click();
    const narrowMenu = await menu.boundingBox();
    assert.ok(narrowMenu.x >= 0 && narrowMenu.x + narrowMenu.width <= 360);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
    await page.keyboard.press('Escape');
    await page.setViewportSize({width: 1440, height: 900});
    await page.emulateMedia({colorScheme: 'light', reducedMotion: 'no-preference'});
    await options.click();
    const studioBox = await page.locator('#studio').boundingBox();
    await page.mouse.click(studioBox.x + 15, studioBox.y + 15);
    await menu.waitFor({state: 'hidden'});
    await options.click();
    await menu.getByRole('button', {name: 'Open the exports folder'}).focus();
    await page.keyboard.press('Tab');
    await menu.waitFor({state: 'hidden'});
    assert.equal(await page.locator('#studio').evaluate((frame) => frame === document.activeElement), true);

    const stateRoute = '**/api/state';
    await page.route(stateRoute, async (route) => {
      const response = await route.fetch();
      const state = await response.json();
      if (state.render.name === 'short late') {
        Object.assign(state.render, {active: true, done: 189, total: 450, phase: 'Rendering', file: null, error: null});
      }
      await route.fulfill({response, json: state});
    });
    await options.click();
    await light.click();
    await status.getByText('42%', {exact: true}).waitFor();
    await status.click();
    await notice.getByRole('heading', {name: 'Exporting short late (light version)'}).waitFor();
    const bar = notice.getByRole('progressbar');
    assert.deepEqual(await bar.evaluate(({value, max}) => ({value, max})), {value: 189, max: 450});
    await notice.getByText('Rendering · 189 of 450 frames', {exact: true}).waitFor();
    assert.ok(await exportButton('short late').isDisabled());
    await composition.selectOption('Video');
    await exportButton('main video').waitFor();
    await notice.getByRole('heading', {name: 'Exporting short late (light version)'}).waitFor();
    await page.keyboard.press('Escape');
    await notice.waitFor({state: 'hidden'});
    await page.focus('#text');
    await page.unroute(stateRoute);
    await notice.getByRole('heading', {name: 'Your video is ready'}).waitFor({timeout: 120000});
    assert.equal(await page.locator('#text').evaluate((field) => field === document.activeElement), true);
    const {render} = await panelData('/api/state');
    assert.equal(render.file, 'late-late-draft.mp4');
    const lateStop = await page.request.post(new URL('/api/stop-export', url).href, {
      headers: {'X-Video-Maker-Token': url.hash.slice(3)}, data: {id: render.id},
    });
    assert.ok(lateStop.ok());
    assert.deepEqual((await panelData('/api/state')).render, render);
    assert.equal(render.size, fs.statSync(file('output', render.file)).size);
    assert.match(await notice.locator('#exportDetail').textContent(), /^late-late-draft\.mp4 · .+ (B|kB|MB)$/);
    await page.setViewportSize({width: 360, height: 800});
    const narrowNotice = await notice.boundingBox();
    assert.ok(narrowNotice.x >= 0 && narrowNotice.x + narrowNotice.width <= 360);
    await page.setViewportSize({width: 1440, height: 900});
    const openRoute = '/api/open-export';
    const showRoute = '/api/show-export';
    await page.route(`**${openRoute}`, (route) => route.fulfill({json: {ok: true}}));
    await page.route(`**${showRoute}`, (route) => route.fulfill({
      status: 404, json: {error: 'The exported file is no longer in the exports folder.'},
    }));
    const fileAction = async (label, expectedRoute) => {
      const sent = page.waitForRequest((request) => [openRoute, showRoute].includes(new URL(request.url()).pathname));
      await notice.getByRole('button', {name: label, exact: true}).click();
      const request = await sent;
      assert.equal(new URL(request.url()).pathname, expectedRoute);
      assert.deepEqual(request.postDataJSON(), {id: render.id});
    };
    await fileAction('Open', openRoute);
    await fileAction('Show in folder', showRoute);
    await notice.getByText('The exported file is no longer in the exports folder.').waitFor();
    await page.keyboard.press('Escape');
    await notice.waitFor({state: 'hidden'});
    assert.equal(await status.textContent().then((text) => text.trim().endsWith('Ready')), true);
    assert.equal(await status.evaluate((button) => button === document.activeElement), true);
    await page.reload();
    await status.waitFor();
    assert.ok(await notice.isHidden());
    assert.equal(await page.locator('#exportAnnouncement').textContent(), '');
    await status.click();
    await notice.getByRole('button', {name: 'Dismiss export notice'}).click();
    await status.waitFor({state: 'hidden'});

    await composition.selectOption('Short-excerpt');
    await exportButton('excerpt excerpt').click();
    await status.click();
    await notice.getByRole('heading', {name: 'Exporting excerpt excerpt', exact: true}).waitFor();
    await options.click();
    assert.ok(await light.isDisabled());
    assert.ok(await menu.getByRole('button', {name: 'Open the exports folder'}).isEnabled());
    await status.click();
    await notice.getByRole('button', {name: 'Stop', exact: true}).click();
    await status.waitFor({state: 'hidden'});
    assert.equal(await options.evaluate((button) => button === document.activeElement), true);
    await page.waitForSelector('#btExport:not([disabled])');
    assert.ok((await panelData('/api/events')).events.every((event) => event.type !== 'error'));

    // an error is told only when nobody is working on it
    const valid = fs.readFileSync(file('project.json'));
    fs.writeFileSync(file('project.json'), '{ broken');
    tool('chat', ['reply', 'Oops.']);
    await page.waitForSelector('#problem:not([hidden])');
    await page.click('#btFix');
    assert.match(tool('chat', ['wait', '--timeout', '20']), /Fix the error that the Studio shows/);
    fs.writeFileSync(file('project.json'), valid);
    tool('chat', ['reply', 'Fixed.']);
    await page.waitForSelector('#problem', {state: 'hidden'});
    await page.reload();
    await page.locator('.msg-user .msg-text', {hasText: 'shorter'}).waitFor();
    await page.waitForSelector('#btExport:not([disabled])');
    await page.waitForSelector('#suggestions', {state: 'hidden'});

    await composition.selectOption('Short-excerpt');
    fs.copyFileSync(file('shorts', 'late.json'), file('shorts', 'excerpt.json'));
    try {
      await exportButton('excerpt excerpt').click();
      await notice.getByRole('heading', {name: 'The export failed'}).waitFor();
      await notice.getByText('The details are in the conversation').waitFor();
      await page.locator('.msg-error', {hasText: /two shorts are called "excerpt"/}).waitFor();
      await notice.getByRole('button', {name: 'Ask to fix'}).click();
      await page.locator('.msg-user', {hasText: 'Fix the export error for excerpt excerpt'}).waitFor();
      await status.click();
      await notice.getByRole('button', {name: 'Dismiss export notice'}).click();
      await status.waitFor({state: 'hidden'});
    } finally {
      fs.unlinkSync(file('shorts', 'excerpt.json'));
    }
  } finally {
    await browser.close();
    panel.child.kill();
  }
});

if (process.env.RECORD) {
  await step('record the screen', () => {
    console.log(tool('record_screen', ['--name', 'screen', '--seconds', '6', '--no-sound']).trim());
    assert.ok(fs.readdirSync(file('raw')).some((f) => f.startsWith('screen.')));
  });
}
console.log(`\nEverything worked in ${PROJECT}`);
