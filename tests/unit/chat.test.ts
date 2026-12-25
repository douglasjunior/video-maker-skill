import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {Chat, announcePanel, forgetPanel, openPanel} from '../../skills/video-maker/assets/template/panel/chat';
import {snapshot, snapshots, undo} from '../../skills/video-maker/assets/template/panel/history';

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-chat-'));

test('a request goes from pending to answered', () => {
  const chat = new Chat(folder());
  assert.equal(chat.state().status, 'away');
  chat.listen('1', 'Agent A');
  assert.deepEqual([chat.state().status, chat.state().agent], ['listening', 'Agent A']);
  chat.ask('shorter scene 3', {moment: '00:09', where: 'scene 3'});
  assert.equal(chat.state().pending[0].text, 'shorter scene 3');
  assert.equal(chat.take('Agent A')[0].where, 'scene 3');
  assert.deepEqual(chat.take('Agent A'), [], 'it is delivered once');
  assert.equal(chat.state().status, 'working');
  chat.write('say', 'Agent A', 'on it');
  assert.equal(chat.state().status, 'working');
  chat.write('reply', 'Agent A', 'done');
  assert.deepEqual([chat.state().status, chat.state().working.length], ['listening', 0]);
});

test('a request that nobody read is taken back by Stop; the one in progress is told to stop', () => {
  const chat = new Chat(folder());
  chat.ask('one');
  chat.stop();
  assert.deepEqual(chat.take('A'), []);
  chat.ask('two');
  chat.take('A');
  assert.equal(chat.state().stop, false);
  chat.stop();
  assert.equal(chat.state().stop, true);
  chat.write('reply', 'A', 'stopped');
  assert.equal(chat.state().stop, false);
});

test('a line that is still being written is not read', () => {
  const chat = new Chat(folder());
  chat.ask('whole');
  fs.appendFileSync(path.join(chat.folder, 'user.jsonl'), '{"kind":"message","id":"x","te');
  assert.equal(chat.state().pending.length, 1);
});

test('only the agent that is listening leaves', () => {
  const chat = new Chat(folder());
  chat.listen('old', 'A');
  chat.listen('new', 'B');
  chat.leave('old');
  assert.equal(chat.listener()?.name, 'B');
});

test('a panel whose process ended is not open', () => {
  const root = folder();
  assert.equal(openPanel(root), null);
  announcePanel(root, 'http://127.0.0.1:1/#t=x');
  assert.equal(openPanel(root)?.pid, process.pid);
  fs.writeFileSync(path.join(root, '.panel', 'server.json'), JSON.stringify({pid: 2 ** 22 + 12345, url: '', started: 0}));
  assert.equal(openPanel(root), null);
  forgetPanel(root);
});

test('Undo restores the project and keeps what it removes', () => {
  const root = folder();
  const file = (...parts: string[]) => path.join(root, ...parts);
  fs.mkdirSync(file('shorts'));
  fs.writeFileSync(file('project.json'), '{"v":1}');
  snapshot(root, 'a request');
  fs.writeFileSync(file('project.json'), '{"v":2}');
  fs.writeFileSync(file('shorts', 'made-elsewhere.json'), '{}');
  assert.equal(undo(root), 'a request');
  assert.equal(fs.readFileSync(file('project.json'), 'utf-8'), '{"v":1}');
  const [kept] = fs.readdirSync(file('.history'));
  assert.match(kept, /^undone-/);
  assert.ok(fs.existsSync(file('.history', kept, 'shorts', 'made-elsewhere.json')));
  assert.deepEqual([snapshots(root).length, undo(root)], [0, null]);
});
