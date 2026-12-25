/** Copies of the project taken before each request of the panel, for its Undo button. */
import {randomBytes} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const MAX_HISTORY = 30;
/** What a request may change, besides project.json. */
const EDITABLE = ['src', 'shorts', 'translations'];

function copies(root: string, kind: RegExp): string[] {
  const folder = path.join(root, '.history');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter((name) => kind.test(name)).map((name) => path.join(folder, name)).sort();
}

export const snapshots = (root: string): string[] => copies(root, /^\d/);

export function listFiles(base: string): Set<string> {
  const out = new Set<string>();
  if (!fs.existsSync(base)) return out;
  for (const e of fs.readdirSync(base, {recursive: true, withFileTypes: true})) {
    if (e.isFile()) out.add(path.relative(base, path.join(e.parentPath, e.name)));
  }
  return out;
}

/** Not fs.cpSync: on Windows, some versions of Node end the process without a word when the path has an accent. */
function copyFiles(from: string, to: string): void {
  for (const rel of listFiles(from)) {
    const target = path.join(to, rel);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.copyFileSync(path.join(from, rel), target);
  }
}

/** Copies what a request may change to .history/<prefix><date> and keeps only the latest of its kind. */
function copyProject(root: string, prefix: string): string {
  const d = new Date();
  const p2 = (x: number) => String(x).padStart(2, '0');
  // The dot sorts after the hyphen that follows seconds in older copies.
  const name = `${prefix}${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
    + `.${String(d.getMilliseconds()).padStart(3, '0')}-${randomBytes(2).toString('hex')}`;
  const dest = path.join(root, '.history', name);
  fs.mkdirSync(dest, {recursive: true});
  fs.copyFileSync(path.join(root, 'project.json'), path.join(dest, 'project.json'));
  for (const dir of EDITABLE) copyFiles(path.join(root, dir), path.join(dest, dir));
  for (const old of copies(root, prefix ? new RegExp(`^${prefix}`) : /^\d/).slice(0, -MAX_HISTORY)) fs.rmSync(old, {recursive: true, force: true});
  return dest;
}

export function snapshot(root: string, label: string): void {
  fs.writeFileSync(path.join(copyProject(root, ''), 'request.txt'), label.slice(0, 2000), 'utf-8');
}

/** The copy that a request had when it was answered: the next request may already have its own. */
export const snapshotBefore = (root: string, answered: number): string | undefined =>
  snapshots(root).filter((copy) => (fs.statSync(path.join(copy, 'request.txt'), {throwIfNoEntry: false})?.mtimeMs ?? Infinity) <= answered).at(-1);

/**
 * Restores the last copy and returns the request it was taken for; null when there is none.
 * What was there goes to .history/undone-*: it may include work done outside the panel since then.
 */
export function undo(root: string): string | null {
  const last = snapshots(root).at(-1);
  if (!last) return null;
  copyProject(root, 'undone-');
  const tmp = path.join(root, 'project.json.undo');
  fs.copyFileSync(path.join(last, 'project.json'), tmp);
  fs.renameSync(tmp, path.join(root, 'project.json'));
  // swap file by file (Studio stays up)
  for (const dir of EDITABLE) {
    const folder = path.join(root, dir);
    const current = listFiles(folder);
    const previous = listFiles(path.join(last, dir));
    for (const rel of previous) {
      const from = path.join(last, dir, rel);
      const target = path.join(folder, rel);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      if (!fs.existsSync(target) || !fs.readFileSync(target).equals(fs.readFileSync(from))) fs.copyFileSync(from, target);
    }
    for (const rel of current) if (!previous.has(rel)) fs.unlinkSync(path.join(folder, rel));
  }
  const requestFile = path.join(last, 'request.txt');
  const request = fs.existsSync(requestFile) ? fs.readFileSync(requestFile, 'utf-8') : '';
  fs.rmSync(last, {recursive: true, force: true});
  return request;
}
