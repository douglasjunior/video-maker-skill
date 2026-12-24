/**
 * The chat of the panel: two append-only files in .panel/, so that any agent able to run a command can take part.
 *
 *   user.jsonl    what the user wrote or asked to stop (written by the panel)
 *   agent.jsonl   what the agent took, said and answered (written by tools/chat.ts)
 *   agent.json    the command that is waiting for a request, renewed every two seconds
 */
import * as fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import * as path from 'node:path';

export type Request = {id: string; time: string; text: string; moment?: string; where?: string};
export type UserLine = ({kind: 'message'} & Request) | {kind: 'stop'; time: string; ids: string[]};
export type AgentLine = {time: string; name: string} & ({kind: 'took'; ids: string[]} | {kind: 'say' | 'reply'; text: string});
export type ChatState = {
  /** written by the user, not read by the agent yet */
  pending: Request[];
  /** read by the agent, not answered yet */
  working: Request[];
  /** the user asked to stop what is being done */
  stop: boolean;
  status: 'listening' | 'working' | 'away';
  agent: string;
  /** when the work on the current request started, and the last sign of the agent (ms) */
  since: number | null;
  heard: number | null;
};
type Listener = {id: string; name: string; time: number};

/** An agent that repeats the waiting command takes a few seconds between one and the next. */
const LISTENING_FOR = 30_000;
export const DEFAULT_NAME = 'Your agent';

const readText = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return '';
  }
};

export class Chat {
  readonly folder: string;

  constructor(root: string) {
    this.folder = path.join(root, '.panel');
  }

  private file(name: string): string {
    return path.join(this.folder, name);
  }

  /** Only complete lines: the other side may be writing the last one. */
  private read<T>(name: string): T[] {
    return readText(this.file(name)).split('\n').slice(0, -1).flatMap((line) => {
      try {
        return [JSON.parse(line) as T];
      } catch {
        return [];
      }
    });
  }

  private add(name: string, line: UserLine | AgentLine): void {
    fs.mkdirSync(this.folder, {recursive: true});
    fs.appendFileSync(this.file(name), `${JSON.stringify(line)}\n`);
  }

  userLines = (): UserLine[] => this.read<UserLine>('user.jsonl');
  agentLines = (): AgentLine[] => this.read<AgentLine>('agent.jsonl');

  state(): ChatState {
    const user = this.userLines();
    const agent = this.agentLines();
    const listener = this.listener();
    const stopped = new Set(user.flatMap((line) => (line.kind === 'stop' ? line.ids : [])));
    const taken = new Set<string>();
    let current: string[] = [];
    let since: number | null = null;
    for (const line of agent) {
      if (line.kind === 'took') {
        line.ids.forEach((id) => taken.add(id));
        if (!current.length) since = Date.parse(line.time);
        current.push(...line.ids);
      } else if (line.kind === 'reply') {
        current = [];
        since = null;
      }
    }
    const messages = user.filter((line) => line.kind === 'message');
    const working = messages.filter((m) => current.includes(m.id));
    const listening = listener !== null && Date.now() - listener.time < LISTENING_FOR;
    const last = agent.at(-1);
    return {
      pending: messages.filter((m) => !taken.has(m.id) && !stopped.has(m.id)),
      working,
      stop: working.some((m) => stopped.has(m.id)),
      status: working.length ? 'working' : listening ? 'listening' : 'away',
      agent: (listening ? listener.name : last?.name) || DEFAULT_NAME,
      since: working.length ? since : null,
      heard: last ? Date.parse(last.time) : null,
    };
  }

  // ---- the user's side

  ask(text: string, moment?: string, where?: string): UserLine {
    const line: UserLine = {kind: 'message', id: randomUUID(), time: new Date().toISOString(), text, ...(moment ? {moment} : {}), ...(where ? {where} : {})};
    this.add('user.jsonl', line);
    return line;
  }

  /** Takes back what nobody read and asks the agent to stop the rest. */
  stop(): ChatState {
    const state = this.state();
    const ids = [...state.pending, ...state.working].map((m) => m.id);
    if (ids.length) this.add('user.jsonl', {kind: 'stop', time: new Date().toISOString(), ids});
    return state;
  }

  // ---- the agent's side

  /** Marks the pending requests as read and returns them. */
  take(name: string): Request[] {
    const {pending} = this.state();
    if (pending.length) this.add('agent.jsonl', {kind: 'took', time: new Date().toISOString(), name, ids: pending.map((m) => m.id)});
    return pending;
  }

  write(kind: 'say' | 'reply', name: string, text: string): void {
    this.add('agent.jsonl', {kind, time: new Date().toISOString(), name, text});
  }

  listener(): Listener | null {
    try {
      return JSON.parse(readText(this.file('agent.json'))) as Listener;
    } catch {
      return null;
    }
  }

  listen(id: string, name: string): void {
    fs.mkdirSync(this.folder, {recursive: true});
    fs.writeFileSync(this.file('agent.json'), JSON.stringify({id, name, time: Date.now()} satisfies Listener));
  }

  leave(id: string): void {
    if (this.listener()?.id === id) fs.rmSync(this.file('agent.json'), {force: true});
  }
}

// ------------------------------------------------------------------ the open panel

export type OpenPanel = {pid: number; url: string; started: number};
const panelFile = (root: string) => path.join(root, '.panel', 'server.json');

/** The address has the access key, so only this user can read the file. */
export function announcePanel(root: string, url: string): void {
  fs.mkdirSync(path.join(root, '.panel'), {recursive: true});
  fs.rmSync(panelFile(root), {force: true});
  fs.writeFileSync(panelFile(root), JSON.stringify({pid: process.pid, url, started: Date.now()} satisfies OpenPanel), {mode: 0o600});
}

export function openPanel(root: string): OpenPanel | null {
  try {
    const panel = JSON.parse(readText(panelFile(root))) as OpenPanel;
    try {
      process.kill(panel.pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return null; // it ended without cleaning up
    }
    return panel;
  } catch {
    return null;
  }
}

export function forgetPanel(root: string): void {
  if (openPanel(root)?.pid === process.pid) fs.rmSync(panelFile(root), {force: true});
}
