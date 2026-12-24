import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';

const ROOT = path.join(__dirname, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8').replace(/\r\n/g, '\n');
const json = (file: string) => JSON.parse(read(file));
const LANGUAGES = ['', '.pt-BR', '.es'];
const PAGES = ['README', 'docs/install'];
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);
const anchor = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/ /g, '-');

test('the plugin and the skill have the same name, version, author and description everywhere', () => {
  const [plugin, claude] = [json('plugin.json'), json('.claude-plugin/plugin.json')];
  const marketplace = json('.claude-plugin/marketplace.json');
  for (const key of ['name', 'version', 'description', 'license']) assert.equal(claude[key], plugin[key], key);
  assert.deepEqual(marketplace.plugins.map((p: {name: string; source: string}) => [p.name, p.source]), [[plugin.name, './']]);
  const header = read(`skills/${plugin.name}/SKILL.md`).split('---')[1];
  const field = (name: string) => new RegExp(`^ *${name}: "?(.*?)"?$`, 'm').exec(header)?.[1];
  for (const key of ['name', 'version', 'license', 'repository']) assert.equal(field(key), plugin[key], `SKILL.md: ${key}`);
  assert.equal(field('author'), `${plugin.author.name} (${plugin.author.url})`);
});

test('the pages for users say the same in the three languages', () => {
  for (const page of PAGES) {
    const [english, ...others] = LANGUAGES.map((l) => read(`${page}${l}.md`));
    const shape = (text: string) => ({
      headings: all(text, /^(#+) /gm),
      rows: all(text, /^(\|)/gm).length,
      steps: all(text, /^(?:\*\*)?(\d+)\. /gm),
      details: all(text, /(<details>)/g).length,
      // the text the user pastes changes with the language; the commands don't
      commands: all(text, /```bash\n([^`]*)```/g),
      links: all(text, /(?:\]\(|href=")(https?:[^)"]+)/g).map((l) => l.replace(/nodejs\.org\/[\w-]+\//, 'nodejs.org/')),
    });
    others.forEach((text, i) => assert.deepEqual(shape(text), shape(english), `${page}${LANGUAGES[i + 1]}.md`));
  }
});

test('links and images of the pages exist', () => {
  const pages = [...PAGES.flatMap((p) => LANGUAGES.map((l) => `${p}${l}.md`)), 'docs/how-it-works.md', 'CONTRIBUTING.md'];
  const anchors = (text: string) => new Set([...all(text, /^#+ (.*)$/gm).map(anchor), ...all(text, /<a id="([^"]+)"/g)]);
  const problems: string[] = [];
  for (const page of pages) {
    const text = read(page);
    for (const link of [...all(text, /\]\(([^)\s]+)\)/g), ...all(text, /(?:href|src)="([^"]+)"/g)]) {
      if (/^https?:/.test(link)) continue;
      const [file, id] = link.split('#');
      const target = file ? path.join(path.dirname(page), file) : page;
      if (!fs.existsSync(path.join(ROOT, target))) problems.push(`${page}: ${link}`);
      else if (id && !anchors(read(target)).has(id)) problems.push(`${page}: ${link} (no such section)`);
    }
  }
  assert.deepEqual(problems, []);
});
