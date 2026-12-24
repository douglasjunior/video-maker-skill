<p align="center">
  <b>English</b> · <a href="install.pt-BR.md">Português (Brasil)</a> · <a href="install.es.md">Español</a>
</p>

# Install Video Maker

Choose the app you use:

**[Claude](#claude)** · **[Codex](#codex)** · **[GitHub Copilot](#copilot)** · **[Antigravity](#antigravity)** · **[Another agent, or the terminal](#terminal)**

After installing, [check your computer](#check) and [make your first video](../README.md#get-started).

> The skill runs on your computer, so it needs the **desktop app** (or the terminal). It doesn't work in the phone app or on the website.

<a id="claude"></a>

## Claude

In the desktop app. The **Code** tab needs a paid plan.

1. In the sidebar, click **Plugins** (in some versions, **Customize** and then **Plugins**). You can also open [claude.ai/customize/plugins](https://claude.ai/customize/plugins).
2. Click **Add**, then **Add marketplace**, and type:

   ```text
   douglasjunior/video-maker-skill
   ```
3. Find **Video Maker** in the list, open it and click **Add**.
4. Open the **Code** tab, start a new session with **Local** as the place where it runs, and choose a folder.

Use the **Code** tab, not Chat: only there can Claude use the files and the programs of your computer. To call the skill, ask for a video in your own words, or type `/video-maker` and choose it from the list.

<details>
<summary>Claude Code in the terminal</summary>
<br>

Inside Claude Code:

```text
/plugin install video-maker --marketplace douglasjunior/video-maker-skill
```

</details>

<a id="codex"></a>

## Codex

In the ChatGPT desktop app.

1. In the sidebar, choose **Codex** and start a conversation in a folder of your computer.
2. Paste this and send:

   ```text
   $skill-installer Install the video-maker skill from https://github.com/douglasjunior/video-maker-skill/tree/main/skills/video-maker
   ```
3. Allow the download when it asks.
4. Start a new conversation. If the skill doesn't appear, restart the app.

To call the skill, say *"use the video-maker skill"* in your request, or type `@` and choose **video-maker**.

<details>
<summary>Codex in the terminal</summary>
<br>

```bash
codex plugin marketplace add douglasjunior/video-maker-skill
```

```bash
codex plugin add video-maker@video-maker-skill
```

In the terminal, call it with `$video-maker`.

</details>

<a id="copilot"></a>

## GitHub Copilot

### In VS Code

1. Click the button and confirm in VS Code:

   [![Install in VS Code](../.github/assets/button-vscode.svg)](https://vscode.dev/redirect?url=vscode%3A%2F%2Fchat-plugin%2Finstall%3Fsource%3Ddouglasjunior%252Fvideo-maker-skill%26plugin%3Dvideo-maker)
2. Open a folder and start a conversation in **agent** mode.

If the button does nothing, open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on the Mac), choose **Chat: Install Plugin from Source** and paste `https://github.com/douglasjunior/video-maker-skill`.

### In the GitHub Copilot app

1. In the sidebar, click **Customize**.
2. Open the marketplace settings, next to the list of marketplaces, and add `douglasjunior/video-maker-skill`.
3. Search for **video-maker** and click **Install**.

To call the skill, ask for a video in your own words or type `/video-maker`.

<details>
<summary>Copilot in the terminal</summary>
<br>

```bash
copilot plugin marketplace add douglasjunior/video-maker-skill
```

```bash
copilot plugin install video-maker@video-maker-skill
```

</details>

<a id="antigravity"></a>

## Antigravity

1. Start a conversation in any folder, paste this and send:

   ```text
   Install the video-maker skill for me, for all my projects:
   download https://github.com/douglasjunior/video-maker-skill and copy its
   skills/video-maker folder to ~/.agents/skills/video-maker.
   Don't change anything else.
   ```
2. Allow the commands when it asks.
3. Start a new conversation. The skill appears when you type `/`.

To call the skill, ask for a video in your own words or type `/video-maker`.

<details>
<summary>Antigravity in the terminal</summary>
<br>

```bash
agy plugin install https://github.com/douglasjunior/video-maker-skill
```

</details>

<a id="terminal"></a>

## Another agent, or the terminal

With [Node.js](https://nodejs.org/en/download) installed, one command covers OpenCode, Cursor, Gemini CLI and many others, besides the ones above. It asks which agents you use:

```bash
npx skills add douglasjunior/video-maker-skill -g
```

By hand: download the repository and copy the `skills/video-maker` folder to the skills folder of your agent. Most read `~/.agents/skills/`; Claude reads `~/.claude/skills/` (on Windows, `~` is `%USERPROFILE%`).

<a id="check"></a>

## Check your computer

The skill uses two free programs. Ask your agent:

```text
Use the video-maker skill to check if my computer is ready to edit videos,
and help me install what is missing.
```

If you prefer to install them yourself:

| | macOS | Windows 10/11 | Linux (Ubuntu/Debian) |
|---|---|---|---|
| **[Node.js](https://nodejs.org/en/download)** 22.12 or newer | `brew install node` | `winget install OpenJS.NodeJS.LTS` | download it from [nodejs.org](https://nodejs.org/en/download) |
| **[ffmpeg](https://ffmpeg.org/download.html)** 6 or newer | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` (Ubuntu 24.04 or newer) |

Then restart your agent's app, so that it finds them. Leave about 2 GB free, plus the space of your videos.

Everything else is downloaded inside each video's folder, only after you say yes.

**Ready?** [Make your first video](../README.md#get-started).

<a id="update"></a>

## Update or remove

| | Update | Remove |
|---|---|---|
| **Claude** (app) | in **Plugins**, in the options of the marketplace: **Check for updates**, or **Sync automatically** | in **Plugins**, open Video Maker, then its menu → **Remove** |
| **Codex** (app) | ask it to remove the skill, then install it again | ask it: *"remove the video-maker skill"* |
| **VS Code** | **Chat: Open Customizations** → **Plugins** | same place → uninstall |
| **Copilot** (app) | **Customize** → **Installed** | same place |
| **Antigravity** | paste the installation message again | ask it: *"remove the video-maker skill from ~/.agents/skills"* |
| **Terminal** | `npx skills update video-maker -g` | `npx skills remove video-maker -g` |

Videos you have already made keep working: each one has its own copy of the tools.
