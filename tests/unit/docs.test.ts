import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';

const SKILL = path.join(__dirname, '..', '..', 'skills', 'video-maker');
const TEMPLATE = path.join(SKILL, 'assets', 'template');
const REFERENCES = fs.readdirSync(path.join(SKILL, 'references'));
const read = (file: string) => fs.readFileSync(file, 'utf-8');
const documents = [path.join(SKILL, 'SKILL.md'), path.join(SKILL, 'README.md'), path.join(TEMPLATE, 'AGENTS.md'), ...REFERENCES.map((f) => path.join(SKILL, 'references', f))];

test('the skill has a valid description', () => {
  const description = /^description: (.*)$/m.exec(read(documents[0]))![1];
  assert.ok(description.length <= 1024, `${description.length} characters`);
  assert.ok(!description.includes(': '), 'a colon would break the YAML');
});

test('the documents mention only guides, tools and options that exist', () => {
  const problems: string[] = [];
  for (const file of documents) {
    const text = read(file);
    const where = path.basename(file);
    for (const [, name] of text.matchAll(/(?:(?<!main\/)docs\/|references\/|`)([a-z][a-z0-9-]+\.md)/g)) {
      if (!REFERENCES.includes(name) && name !== 'summary.md') problems.push(`${where}: guide ${name}`);
    }
    for (const [, tool, rest] of text.matchAll(/\b([a-z]+(?:_[a-z]+)*)\.ts\b([^\n`]*)/g)) {
      const source = path.join(TEMPLATE, 'tools', `${tool}.ts`);
      if (!fs.existsSync(source)) {
        if (/_/.test(tool)) problems.push(`${where}: tool ${tool}.ts`);
        continue;
      }
      const command = rest.split(/#|&&|\s{3,}|[;|(]/)[0];
      for (const [option] of command.matchAll(/--[a-z][a-z-]+/g)) {
        if (!read(source).includes(option) && option !== '--help' && option !== '--edit') problems.push(`${where}: ${tool}.ts ${option}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('every guide is listed for the agent, in the skill and in the project', () => {
  const [skill, , project] = documents.map(read);
  for (const file of REFERENCES) {
    assert.ok(skill.includes(`\`${file}\``), `SKILL.md: ${file}`);
    assert.ok(project.includes(path.parse(file).name), `AGENTS.md: ${file}`);
  }
});

test('headings linked inside a guide exist', () => {
  for (const file of documents) {
    const text = read(file);
    const anchors = new Set([...text.matchAll(/^#+ (.*)$/gm)].map(([, h]) => h.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')));
    for (const [, link] of text.matchAll(/\]\(#([^)]+)\)/g)) assert.ok(anchors.has(link), `${path.basename(file)}: #${link}`);
  }
});
