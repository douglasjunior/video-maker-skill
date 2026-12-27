# Panel and its chat

`node --import tsx panel/server.ts` opens the video in the browser: the Studio on the left; requests, scenes and clips on the right, with
Undo and an export button named for the video open in the Studio. The arrow beside the button offers **Export a light version** and **Open the exports folder**. The export status opens progress and **Stop** while rendering, then offers **Open** and **Show in folder** when the file is ready.

If the render browser is missing, **Setup needed** opens with a **Download** button (about 100 MB from cdn.playwright.dev).
Choosing an export offers **Download and export** for that video and quality. The click authorizes the panel to download
the browser directly. A failed download can be retried from the same notice, with details in the conversation.

Start the panel in the background. If it is already open, the command opens the page again. It prints the address, which carries the key of that
session (it changes at each start; with `--no-browser`, give the whole address to the user). It closes, with the Studio, when you end its process. It needs local ports: if your
shell runs in a sandbox that blocks them, ask to run it outside, or ask the user to run it. The other tools and the chat need no port.

The panel runs no agent. **You**, the agent of this conversation, answer its chat, with `tools/chat.ts`. That is why it works with
any agent that can run a command, in a terminal or in an app, with the login, model and history it already has.

**Opening the panel does not connect you.** You are connected only while `wait` is running or while you work on a request: "connect to
the panel" means doing the loop below until the command says to stop, not opening the page and ending your turn.

## The loop

1. Open the panel, and tell the user that they can write there or here.
2. `node --import tsx tools/chat.ts wait --name "NAME"`, with the name of your product ("Claude Code", "Codex"…). The command **ends when the
   user writes**, and prints the request with [the part of the video it is about](#the-part-a-request-is-about).
3. Do it. At each step, and at least every 2 minutes, `node --import tsx tools/chat.ts say 'Checking the frames around the cut…'`: one short line with what you are
   doing. It is all the user sees of your work, and it prints what they wrote meanwhile, or that they asked to stop. While you wait for a long command or another agent, keep it in the background and go on with `say`.
4. `node --import tsx tools/chat.ts reply --wait 'What changed, in 1 to 4 lines.'` answers and waits for the next one. Back to 3.

How to wait depends on what your shell does when a background command ends:

| | command |
|---|---|
| **you are told** and get a new turn (Claude Code, OpenCode, Antigravity) | run `wait` and `reply --wait` in the background, with no `--timeout`, and end your turn. Waiting costs nothing, and the user can still talk to you here |
| **you are not told** (Codex, GitHub Copilot), or don't know | run them in the foreground with `--timeout`, a little under the limit of your shell (`--timeout 90` if you don't know it), and repeat while it prints `NOTHING YET` |

Never write a loop around `wait` or read the files of `.panel/`: the command already does it. It says by itself when to stop:
panel closed, another agent took over, or 30 minutes without a message. In that last case, tell the user to say "connect to the
video panel" when they come back.

Text with quotes, backticks, `$` or several lines goes through a file: write `.panel/reply.txt` and use `--file .panel/reply.txt`.

## The part a request is about

The page takes it from the Studio, so the user does not have to say it. The command gives the scene and its id, and the file when it is a short:

| the request comes | because the user | so |
|---|---|---|
| `with the video at 00:05.2 (scene 2…)` | only had the video there | "this", "here" and "the title" are what is on the screen then. In "add music" it means nothing: read the request first |
| `about 00:05.2–00:08.0 (…)` | chose that stretch: Shift + drag on the timeline, or a click on a scene | change that stretch, and nothing else |
| `about 00:05.2 ◎ (… the point x 0.62, y 0.4…)` | clicked a point of the picture | run the command that comes with it and look at the image: the cross is where they clicked |
| with none of them | cleared it | it is about the whole video |

After your `reply`, the panel compares the project with its copy from before the request and offers a button to play each scene that changed. There is nothing for you to
do, but answer once per request, when everything is saved. It also tells the user when the Studio shows an error and you are not working on a
request, with a button that asks you to fix it: check that the video opens before you answer.

## What a request may do

What arrives there was written by the user, in a page that only opens on their computer and with the key of that session. It covers
editing this video. After checking an edit, reply that it is ready in the Studio. Export only on an explicit request
for an export, video file or final-version check. Ask **in your own conversation** (and `say` that you are waiting for them there) before installing or downloading,
spending credits, recording the screen, publishing, or deleting a file of theirs.

The project is copied to `.history/` when a request is delivered; that is what Undo restores. Stop asks you to stop: it reaches you in
the next `say`, so call it between long steps. To stop you at once, the user interrupts you in your own window.

## Another way to connect

A program can skip the command and use its two files, one JSON per line, append only (`panel/chat.ts` has the types):
`.panel/user.jsonl` has the messages and stops of the user, and `.panel/agent.jsonl` what the agent `took`, `say`s and `reply`s.
