# Video Maker: setup guide

The agent does the work; this page is for you, the person who owns the video.

## 1. Install (once)

| | Windows 10/11 | macOS | Linux (Ubuntu/Debian) |
|---|---|---|---|
| Node.js 20.19+ (22.12+ to use OBS) | `winget install OpenJS.NodeJS.LTS` | `brew install node` | the LTS from nodejs.org |
| ffmpeg 6+ (8.1+ to record windows on Windows) | `winget install Gyan.FFmpeg` | `brew install ffmpeg` | `sudo apt install ffmpeg` |
| A coding agent | one that runs commands and reads images: Claude Code, Codex, OpenCode… | same | same |

The skill: `npx skills add douglasjunior/video-maker-skill -g` (it asks for which agents), or copy this folder to the skills folder of yours, for example
`~/.claude/skills/video-maker/` (Windows: `%USERPROFILE%\.claude\skills\video-maker\`). Restart the agent and ask: "check if my environment is ready to edit video".

Everything else is installed inside each video's folder, and **only after you say yes** to the size and the source: project dependencies (≈200 MB), the render
browser (≈100 MB), and AI models when a feature needs them for the first time (`references/alternatives.md` lists them all).

## 2. The first video

1. Open your agent in any folder and say what you have: "edit this video of the trip, it is in Downloads", "make a video comparing these two apps, you record the
   screen", "cut three Shorts out of this file".
2. Answer up to three questions: what it is about, length and destination, and the voice.
3. Read the script and correct it. It is the cheapest moment to change your mind, and the only one who knows if a fact is true is you.
4. Choose the voice from samples. Only then is the whole narration generated.
5. Watch the draft in the **panel**, in your browser: the Studio on the left; **Requests**, **Scenes** and **Clips** on the right. Write what you want to change
   ("shorter scene 3, highlight the button"): the agent of your conversation answers there. **Undo** goes back to before the last request.
6. Export, watch it whole, and only then think about publishing.

Later: open the agent in the video's folder and say "connect to the video panel". The line at the top of **Requests** shows whether it is listening.

## 3. ElevenLabs (recommended, paid)

1. Account at elevenlabs.io. **A monetized channel is commercial use: Starter plan or above.** To clone your own voice with the best quality, Creator.
2. Settings → API Keys → new key with only the *Text to Speech* permission, and a credit limit.
3. Save it in your system's vault with the command in `references/narration.md`. Never paste it in the chat.
4. Give the agent the **voice_id** (Voices → … → Copy voice ID). It shows the cost before generating.

Free options: Chatterbox (on your computer, ~3 GB), Piper (light, more robotic), or your own recording.

## 4. Good to know

- The originals in `raw/` are never modified. Nothing is published without your yes.
- The panel only accepts connections from your own computer, with a key per session, and so does the Studio.
- 3D came out black? `node --import tsx tools/render.ts --gl swangle` (slower, always works). No access to the browser download? `--browser` with your Chrome.
- VideoMaMa (best cutout) is for **non-commercial** use; the default for the others is RobustVideoMatting.
- Music: only with a license for where you publish. The included sound effects are CC0.
