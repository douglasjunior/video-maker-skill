/** The agent's end of the panel's chat (see HELP below and docs/panel.md). */
import {randomUUID} from 'node:crypto';
import * as fs from 'node:fs';
import {Chat, DEFAULT_NAME, type Request, openPanel} from '../panel/chat';
import {snapshot} from '../panel/history';
import {cli, fail, isMain, numArg, projectRoot, setupConsole} from './common';

const HELP = `usage: chat.ts [-h] {wait,say,reply} [TEXT] [--file FILE] [--wait] [--timeout SECONDS] [--name NAME]

Connects the agent that is running the skill to the chat of the panel. Open the panel first: node --import tsx panel/server.ts

  node --import tsx tools/chat.ts wait --name "Codex"     # ends when the user writes, and prints the request
  node --import tsx tools/chat.ts say 'Exporting…'        # progress; also prints what the user wrote meanwhile
  node --import tsx tools/chat.ts reply --wait 'Done.'    # answers, then waits for the next request

options:
  --file FILE        read the text from a file (- = standard input): for long texts, or with quotes, \` or $
  --timeout SECONDS  give up waiting after this long. Leave it out when the command runs in the background
  --name NAME        how the panel calls the agent
`;

const POLL_MS = 400;
const BEAT_MS = 2000;
const PANEL_START_MS = 20_000; // the panel and the first wait may be started together
const IDLE_MINUTES = 30;
const PANEL_CLOSED = 'THE PANEL IS CLOSED. Stop waiting.';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The exact next command: a small model follows it better than a rule read some time ago. */
const command = (action: string, timeout: number) => `node --import tsx tools/chat.ts ${action}${timeout ? ` --timeout ${timeout}` : ''}`;

function describe(requests: Request[]): string {
  return requests.map(({text, moment, where, look, chosen}) => [
    `--- request${moment ? `${chosen ? ' about' : ', with the video at'} ${moment}${where ? ` (${where})` : ''}` : ''}`,
    text,
    ...(look ? [`(to see the point: ${look})`] : []),
    '---',
  ].join('\n')).join('\n');
}

const answerWith = (timeout: number) => `Then tell the user what changed, and wait for the next request, with: ${command("reply --wait 'WHAT CHANGED'", timeout)}`;

const requestDetails = (requests: Request[], timeout: number) => [
  describe(requests),
  `At each step, and at least every 2 minutes, tell the user what you are doing: ${command("say 'WHAT YOU ARE DOING'", 0)}`,
  answerWith(timeout),
].join('\n');

async function wait(root: string, chat: Chat, name: string, timeout: number): Promise<string> {
  const id = randomUUID();
  const started = Date.now();
  while (!openPanel(root)) {
    if (Date.now() - started > PANEL_START_MS) return PANEL_CLOSED;
    await sleep(POLL_MS);
  }
  const unanswered = chat.state().working;
  if (unanswered.length) {
    return `THIS REQUEST OF THE USER IS STILL WITHOUT AN ANSWER. Finish it if it is not done:\n${requestDetails(unanswered, timeout)}`;
  }
  let beat = 0;
  for (;;) {
    if (Date.now() - beat >= BEAT_MS) {
      if (beat && chat.listener()?.id !== id) return 'ANOTHER AGENT TOOK OVER THE CHAT. Stop waiting.';
      chat.listen(id, name);
      beat = Date.now();
    }
    if (chat.state().pending.length) {
      chat.leave(id);
      const requests = chat.take(name);
      snapshot(root, requests.map((r) => r.text).join('\n'));
      return `NEW REQUEST, written by the user in the panel. Do it now:\n${requestDetails(requests, timeout)}`;
    }
    const panel = openPanel(root);
    if (!panel) {
      chat.leave(id);
      return PANEL_CLOSED;
    }
    if (timeout && Date.now() - started >= timeout * 1000) {
      const last = Math.max(panel.started, ...chat.userLines().map((line) => Date.parse(line.time)), ...chat.agentLines().map((line) => Date.parse(line.time)));
      if (Date.now() - last < IDLE_MINUTES * 60_000) return `NOTHING YET. You are still connected; keep waiting with: ${command('wait', timeout)}`;
      chat.leave(id);
      return `NOBODY WROTE FOR ${IDLE_MINUTES} MINUTES. Stop waiting, and tell the user to ask you to go back to the panel when they want.`;
    }
    await sleep(POLL_MS);
  }
}

async function main(): Promise<void> {
  setupConsole();
  const {values: a, positionals: [action, ...words]} = cli(HELP, {
    file: {type: 'string'},
    wait: {type: 'boolean'},
    timeout: {type: 'string'},
    name: {type: 'string'},
  }, undefined, true);
  if (!['wait', 'say', 'reply'].includes(action)) fail('use one of: wait, say, reply (--help shows examples)', 2);
  const root = projectRoot();
  const chat = new Chat(root);
  const name = a.name?.trim().slice(0, 40) || chat.agentLines().at(-1)?.name || DEFAULT_NAME;
  const timeout = numArg(a.timeout, 0, '--timeout');

  if (action !== 'wait') {
    const text = (a.file ? fs.readFileSync(a.file === '-' ? 0 : a.file, 'utf-8') : words.join(' ')).trim();
    if (!text) fail(`what should the panel show? chat.ts ${action} 'text', or --file FILE`, 2);
    chat.write(action as 'say' | 'reply', name, text);
    if (action === 'say') {
      if (chat.state().stop) console.log(`STOP: the user asked you to stop. Leave the project in a valid state. ${answerWith(timeout)}`);
      const more = chat.take(name);
      if (more.length) console.log(`THE USER ALSO WROTE:\n${describe(more)}`);
      return;
    }
  }
  if (action === 'wait' || a.wait) console.log(await wait(root, chat, name, timeout));
}

if (isMain(import.meta.url)) {
  main().catch((e) => fail((e as Error).message));
}
