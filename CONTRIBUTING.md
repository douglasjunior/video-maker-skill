# Contributing

Issues and pull requests are welcome. How the project works inside: [docs/how-it-works.md](docs/how-it-works.md).

## Running the tests

```bash
cd skills/video-maker/assets/template
npm ci && npx tsc --noEmit
node --import tsx --test ../../../../tests/unit/*.test.ts
cd ../../../.. && node tests/e2e.mjs          # makes a small video from nothing, with every step (RECORD=1 also records the screen)
```

The same runs on Windows, macOS and Linux in each pull request. No test spends credits or uploads anything.

## Rules

- **The skill is what the agent reads.** `SKILL.md` and `references/` are the product as much as the code. After a big change, give the skill and a simple
  request to an agent that has never seen the project, and fix whatever it finds confusing.
- **Three systems.** Every tool runs on Windows, macOS and Linux, with paths that have spaces and accents.
- **Any agent.** Nothing depends on one agent: tools are commands, and the chat of the panel is two text files.
- **Nothing without a yes.** A tool that needs to download something stops with exit code 3 and says what, from where and the size.
- **No personal data**: voice ids, keys, account names or channel ids never go into the repository, not even in examples.

## The page for users

`README.md` and `docs/install.md` are for the person who edits videos, not for developers. They exist in English, Brazilian Portuguese (`.pt-BR.md`) and
Spanish (`.es.md`): change the three together. Technical details go to `docs/how-it-works.md` or here, in English only. A test compares the three versions
(same sections, same links, same images).

## Releasing a new version

The repository is also a plugin, installed by Claude, Codex, GitHub Copilot, VS Code and Antigravity:

| File | Read by |
|---|---|
| `plugin.json` | GitHub Copilot, VS Code, Antigravity ([Agent Plugins 1.0](https://agent-plugins.org)) |
| `.claude-plugin/plugin.json` | Claude |
| `.claude-plugin/marketplace.json` | Claude, Codex, GitHub Copilot, VS Code |

These programs only offer an update when the **version** changes. A pull request that touches `skills/` has to raise `version` in the two `plugin.json`
files and at the top of `SKILL.md`, where the agent reads it; the tests check it. To try the plugin before publishing:

```bash
claude plugin validate .
agy plugin validate .
CODEX_HOME=/tmp/codex-test codex plugin marketplace add "$PWD"
```
