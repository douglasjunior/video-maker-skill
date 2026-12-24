/** Title, description and settings of the YouTube upload, checked before they leave (see HELP below). */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {cli, editName, ffprobe, fail, findExecutable, isMain, projectRoot, readJson, readProject, safeName, saveJson, setupConsole, spawnProcess} from './common';

const HELP = `usage: publish_youtube.ts [-h] [--edit FILE] (--new | --check | --upload) [--again]

  --new      creates publish/<edit>.json to be filled in. The questions left as null belong to the channel owner:
             ask them, never answer in their place
  --check    validates everything against YouTube's limits; sends nothing
  --upload   checks, sends and keeps the receipt in publish/<edit>.receipt.json. Only after the owner has seen the
             final video and the checked data and said yes to this upload. With a receipt it refuses to send again

Uses youtubeuploader (github.com/porjo/youtubeuploader), with the owner's credentials in ~/.config/video-maker/youtube.
How to prepare it, and what still has to be done in YouTube Studio: docs/publishing.md
`;

const CREDENTIALS = path.join(os.homedir(), '.config', 'video-maker', 'youtube');
const MAX_API_THUMBNAIL = 2 * 1024 * 1024;

export type Publication = {
  /** relative to the project */
  video: string;
  title: string;
  description: string;
  tags: string[];
  /** 28 Science & Technology, 26 Howto & Style, 20 Gaming, 27 Education, 22 People & Blogs, 24 Entertainment, 10 Music */
  category: string;
  /** language spoken in the video */
  language: string;
  privacy: 'private' | 'unlisted' | 'public';
  /** with time zone: 2027-01-15T18:00:00-03:00. The video stays private until then */
  publishAt: string | null;
  notifySubscribers: boolean;
  thumbnail: string | null;
  playlists: string[];
  /** other languages: {"es": {"title": "…", "description": "…"}} */
  localizations: Record<string, {title: string; description: string}>;
  /** declarations of the owner */
  madeForKids: boolean | null;
  containsSyntheticMedia: boolean | null;
  hasPaidPromotion: boolean | null;
};

const QUESTIONS = {
  madeForKids: 'is the video made for children?',
  containsSyntheticMedia: 'does it show realistic scenes, people or voices that were altered or generated? (YouTube\'s "altered content"; docs/publishing.md has the rule)',
  hasPaidPromotion: 'does it have paid promotion, sponsorship or a product received in exchange?',
} as const;

const bytes = (text: string) => Buffer.byteLength(text, 'utf-8');

function textProblems(where: string, title: string, description: string): string[] {
  const problems: string[] = [];
  if (!title.trim()) problems.push(`${where}: the title is empty`);
  if ([...title].length > 100) problems.push(`${where}: title with ${[...title].length} characters (limit 100)`);
  if (bytes(description) > 5000) problems.push(`${where}: description with ${bytes(description)} bytes (limit 5000)`);
  if (/[<>]/.test(title + description)) problems.push(`${where}: "<" and ">" are not accepted`);
  return problems;
}

/** Everything that would make the upload fail or go out wrong. */
export function problemsOf(p: Publication, now = new Date()): string[] {
  const problems = textProblems('main', p.title, p.description);
  for (const [language, text] of Object.entries(p.localizations)) problems.push(...textProblems(language, text.title, text.description));
  for (const [field, question] of Object.entries(QUESTIONS)) {
    if (typeof p[field as keyof typeof QUESTIONS] !== 'boolean') problems.push(`${field}: ask the owner: ${question}`);
  }
  // YouTube counts a tag with spaces with its quotes, and the commas between tags
  const tags = p.tags.reduce((total, tag) => total + tag.length + (tag.includes(' ') ? 2 : 0), Math.max(0, p.tags.length - 1));
  if (tags > 500) problems.push(`tags with ${tags} characters (limit 500)`);
  if (!/^\d+$/.test(p.category)) problems.push('category: use the number');
  if (p.publishAt !== null) {
    const date = new Date(p.publishAt);
    if (!/T\d\d:\d\d(:\d\d)?(Z|[+-]\d\d:\d\d)$/.test(p.publishAt) || Number.isNaN(date.getTime())) problems.push('publishAt: write the date, the time and the time zone (2027-01-15T18:00:00-03:00)');
    else if (date.getTime() < now.getTime() + 15 * 60000) problems.push('publishAt: that time has passed or is too close');
    if (p.privacy !== 'private') problems.push('publishAt: a scheduled video must have "privacy": "private"');
  }
  return problems;
}

function fileProblems(root: string, p: Publication): string[] {
  const problems: string[] = [];
  const video = path.join(root, p.video);
  if (!fs.existsSync(video)) return [`${p.video} does not exist: export it with tools/render.ts`];
  const {streams = [], format} = ffprobe(video);
  if (!streams.some((s: any) => s.codec_type === 'audio')) problems.push(`${p.video} has no sound`);
  const seconds = parseFloat(format.duration);
  if (p.thumbnail) {
    const thumbnail = path.join(root, p.thumbnail);
    if (!fs.existsSync(thumbnail)) problems.push(`${p.thumbnail} does not exist: tools/thumbnail.ts makes the .png, and a .jpg only when it is over 2 MB`);
    else if (fs.statSync(thumbnail).size > MAX_API_THUMBNAIL) problems.push(`${p.thumbnail} is over the 2 MB the API accepts: use the .jpg, or send it by hand in YouTube Studio on a computer (null here)`);
  }
  const chapters = [...p.description.matchAll(/^(?:(\d+):)?(\d{1,2}):(\d\d)\s+\S/gm)].map(([, h, m, s]) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s));
  if (chapters.length) {
    const ends = [...chapters.slice(1), seconds];
    if (chapters.length < 3 || chapters[0] !== 0 || chapters.some((start, i) => ends[i] - start < 10)) {
      problems.push('chapters: at least 3, the first at 00:00, in order and with 10 s or more each; otherwise YouTube ignores all of them');
    }
  }
  return problems;
}

function skeleton(root: string, name: string): Publication {
  const project = readProject(root);
  const base = [safeName(project.title || 'video').toLowerCase(), name].filter(Boolean).join('-');
  return {
    video: `output/${base}.mp4`, title: '', description: '', tags: [], category: '28', language: project.narration?.language ?? 'en',
    privacy: 'private', publishAt: null, notifySubscribers: true, thumbnail: null, playlists: [], localizations: {},
    madeForKids: null, containsSyntheticMedia: null, hasPaidPromotion: null,
  };
}

async function upload(root: string, p: Publication, receipt: string): Promise<void> {
  const program = findExecutable('youtubeuploader');
  const secrets = path.join(CREDENTIALS, 'client_secrets.json');
  if (!program) fail('youtubeuploader is not installed: docs/publishing.md says how (the user downloads it)');
  if (!fs.existsSync(secrets)) fail(`the owner's credentials are not in ${CREDENTIALS}: docs/publishing.md says how to create them`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-'));
  const meta = path.join(work, 'meta.json');
  const answer = path.join(work, 'answer.json');
  saveJson(meta, {
    title: p.title, description: p.description, tags: p.tags, categoryId: p.category, language: p.language,
    privacyStatus: p.privacy, ...(p.publishAt && {publishAt: p.publishAt.replace(/T(\d\d:\d\d)(?=Z|[+-])/, 'T$1:00').replace(/Z$/, '+00:00')}),
    playlistTitles: p.playlists, localizations: p.localizations, embeddable: true, publicStatsViewable: true, license: 'youtube',
    madeForKids: p.madeForKids, containsSyntheticMedia: p.containsSyntheticMedia, hasPaidProductPlacement: p.hasPaidPromotion,
  });
  saveJson(receipt, {startedAt: new Date().toISOString()}); // an interrupted upload must not be repeated without looking
  try {
    const child = spawnProcess([
      program, '-secrets', secrets, '-cache', path.join(CREDENTIALS, 'request.token'), '-filename', path.join(root, p.video), '-metaJSON', meta, '-metaJSONout', answer,
      '-sendFilename=false', `-notify=${p.notifySubscribers}`, ...(p.thumbnail ? ['-thumbnail', path.join(root, p.thumbnail)] : []),
    ], {stdio: 'inherit'});
    const code = await new Promise<number>((resolve) => child.once('close', (c) => resolve(c ?? 1)));
    const sent = readJson<any>(answer, null);
    // The video may have gone up even when a later step (thumbnail, playlist) failed: keep the receipt anyway.
    if (sent?.id) {
      saveJson(receipt, {id: sent.id, url: `https://youtu.be/${sent.id}`, sentAt: new Date().toISOString(), privacy: sent.status?.privacyStatus, publishAt: sent.status?.publishAt ?? null, title: sent.snippet?.title});
      console.log(`https://youtu.be/${sent.id} (${sent.status?.publishAt ? `scheduled for ${sent.status.publishAt}` : sent.status?.privacyStatus})`);
    }
    if (code !== 0) fail(sent?.id ? 'the video was sent, but a later step failed (thumbnail or playlist): finish it in YouTube Studio' : 'the upload failed. Look in YouTube Studio whether the video is there; if it is not, use --again');
    console.log(`receipt: ${path.relative(process.cwd(), receipt)}. Now check it in YouTube Studio and do what the API does not (docs/publishing.md)`);
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

async function main(): Promise<void> {
  setupConsole();
  const {values: a} = cli(HELP, {new: {type: 'boolean'}, check: {type: 'boolean'}, upload: {type: 'boolean'}, again: {type: 'boolean'}});
  const root = projectRoot();
  const name = editName(root) || 'video';
  const file = path.join(root, 'publish', `${name}.json`);
  const receipt = path.join(root, 'publish', `${name}.receipt.json`);
  const shown = path.relative(process.cwd(), file);
  if (a.new) {
    if (fs.existsSync(file)) fail(`${shown} already exists`);
    saveJson(file, skeleton(root, editName(root)));
    console.log(`${shown}: fill it in. Ask the owner:`);
    for (const [field, question] of Object.entries(QUESTIONS)) console.log(`  ${field}: ${question}`);
    return;
  }
  if (!a.check && !a.upload) fail('choose --new, --check or --upload');
  if (!fs.existsSync(file)) fail(`${shown} does not exist: start with --new`);
  const publication: Publication = {...skeleton(root, editName(root)), ...readJson<Publication>(file)};
  const problems = [...problemsOf(publication), ...fileProblems(root, publication)];
  for (const problem of problems) console.log(`✗ ${problem}`);
  if (problems.length) process.exit(1);
  const when = publication.publishAt ? `scheduled for ${new Date(publication.publishAt).toLocaleString()}` : publication.privacy;
  console.log(`OK: "${publication.title}" (${when}; made for kids: ${publication.madeForKids}, altered content: ${publication.containsSyntheticMedia}, paid promotion: ${publication.hasPaidPromotion})`);
  if (!a.upload) return;
  if (fs.existsSync(receipt) && !a.again) {
    const {url, startedAt} = readJson<any>(receipt);
    fail(url ? `this edit was already sent (${url}). To send another copy, use --again` : `an upload started at ${startedAt} and did not finish well. Look in YouTube Studio whether the video is there; if it is not, use --again`);
  }
  await upload(root, publication, receipt);
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
