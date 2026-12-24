<p align="center">
  <a href="install.md">English</a> · <b>Português (Brasil)</b> · <a href="install.es.md">Español</a>
</p>

# Instalar o Video Maker

Escolha o aplicativo que você usa:

**[Claude](#claude)** · **[Codex](#codex)** · **[GitHub Copilot](#copilot)** · **[Antigravity](#antigravity)** · **[Outro agente, ou o terminal](#terminal)**

Depois de instalar, [confira o seu computador](#check) e [faça o seu primeiro vídeo](../README.pt-BR.md#primeiros-passos).

> A skill roda no seu computador, então precisa do **aplicativo de computador** (ou do terminal). Ela não funciona no aplicativo do celular nem no site.
>
> Os nomes dos botões estão em inglês aqui; no seu aplicativo, eles podem aparecer traduzidos.

<a id="claude"></a>

## Claude

No aplicativo de computador. A aba **Code** exige um plano pago.

1. Na barra lateral, clique em **Plugins** (em algumas versões, **Customize** e depois **Plugins**). Você também pode abrir [claude.ai/customize/plugins](https://claude.ai/customize/plugins).
2. Clique em **Add**, depois em **Add marketplace**, e digite:

   ```text
   douglasjunior/video-maker-skill
   ```
3. Encontre **Video Maker** na lista, abra e clique em **Add**.
4. Abra a aba **Code**, comece uma sessão nova com **Local** como o lugar onde ela roda e escolha uma pasta.

Use a aba **Code**, não a Chat: só nela o Claude consegue usar os arquivos e os programas do seu computador. Para chamar a skill, peça um vídeo do seu jeito ou digite `/video-maker` e escolha na lista.

<details>
<summary>Claude Code no terminal</summary>
<br>

Dentro do Claude Code:

```text
/plugin install video-maker --marketplace douglasjunior/video-maker-skill
```

</details>

<a id="codex"></a>

## Codex

No aplicativo ChatGPT para computador.

1. Na barra lateral, escolha **Codex** e comece uma conversa em uma pasta do seu computador.
2. Cole isto e envie:

   ```text
   $skill-installer Instale a skill video-maker de https://github.com/douglasjunior/video-maker-skill/tree/main/skills/video-maker
   ```
3. Autorize o download quando ele pedir.
4. Comece uma conversa nova. Se a skill não aparecer, reinicie o aplicativo.

Para chamar a skill, diga *"use a skill video-maker"* no seu pedido ou digite `@` e escolha **video-maker**.

<details>
<summary>Codex no terminal</summary>
<br>

```bash
codex plugin marketplace add douglasjunior/video-maker-skill
```

```bash
codex plugin add video-maker@video-maker-skill
```

No terminal, chame com `$video-maker`.

</details>

<a id="copilot"></a>

## GitHub Copilot

### No VS Code

1. Clique no botão e confirme no VS Code:

   [![Instalar no VS Code](../.github/assets/button-vscode.pt-BR.svg)](https://vscode.dev/redirect?url=vscode%3A%2F%2Fchat-plugin%2Finstall%3Fsource%3Ddouglasjunior%252Fvideo-maker-skill%26plugin%3Dvideo-maker)
2. Abra uma pasta e comece uma conversa no modo **agent**.

Se o botão não fizer nada, abra a paleta de comandos (`Ctrl+Shift+P`, ou `Cmd+Shift+P` no Mac), escolha **Chat: Install Plugin from Source** e cole `https://github.com/douglasjunior/video-maker-skill`.

### No aplicativo GitHub Copilot

1. Na barra lateral, clique em **Customize**.
2. Abra as configurações de marketplace, ao lado da lista de marketplaces, e adicione `douglasjunior/video-maker-skill`.
3. Procure por **video-maker** e clique em **Install**.

Para chamar a skill, peça um vídeo do seu jeito ou digite `/video-maker`.

<details>
<summary>Copilot no terminal</summary>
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

1. Comece uma conversa em qualquer pasta, cole isto e envie:

   ```text
   Instale a skill video-maker para mim, em todos os meus projetos:
   baixe https://github.com/douglasjunior/video-maker-skill e copie a pasta
   skills/video-maker para ~/.agents/skills/video-maker.
   Não mude mais nada.
   ```
2. Autorize os comandos quando ele pedir.
3. Comece uma conversa nova. A skill aparece quando você digita `/`.

Para chamar a skill, peça um vídeo do seu jeito ou digite `/video-maker`.

<details>
<summary>Antigravity no terminal</summary>
<br>

```bash
agy plugin install https://github.com/douglasjunior/video-maker-skill
```

</details>

<a id="terminal"></a>

## Outro agente, ou o terminal

Com o [Node.js](https://nodejs.org/pt-br/download) instalado, um só comando atende OpenCode, Cursor, Gemini CLI e muitos outros, além dos que estão acima. Ele pergunta quais agentes você usa:

```bash
npx skills add douglasjunior/video-maker-skill -g
```

À mão: baixe o repositório e copie a pasta `skills/video-maker` para a pasta de skills do seu agente. A maioria lê `~/.agents/skills/`; o Claude lê `~/.claude/skills/` (no Windows, `~` é `%USERPROFILE%`).

<a id="check"></a>

## Confira o seu computador

A skill usa dois programas grátis. Peça ao seu agente:

```text
Use a skill video-maker para conferir se o meu computador está pronto para editar vídeos
e me ajude a instalar o que faltar.
```

Se preferir instalar por conta própria:

| | macOS | Windows 10/11 | Linux (Ubuntu/Debian) |
|---|---|---|---|
| **[Node.js](https://nodejs.org/pt-br/download)** 22.12 ou mais novo | `brew install node` | `winget install OpenJS.NodeJS.LTS` | baixe em [nodejs.org](https://nodejs.org/pt-br/download) |
| **[ffmpeg](https://ffmpeg.org/download.html)** 6 ou mais novo | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` (Ubuntu 24.04 ou mais novo) |

Depois reinicie o aplicativo do seu agente, para ele encontrar os programas. Deixe uns 2 GB livres, além do espaço dos seus vídeos.

Todo o resto é baixado dentro da pasta de cada vídeo, só depois do seu sim.

**Tudo pronto?** [Faça o seu primeiro vídeo](../README.pt-BR.md#primeiros-passos).

<a id="update"></a>

## Atualizar ou remover

| | Atualizar | Remover |
|---|---|---|
| **Claude** (aplicativo) | em **Plugins**, nas opções do marketplace: **Check for updates** ou **Sync automatically** | em **Plugins**, abra o Video Maker e, no menu dele, **Remove** |
| **Codex** (aplicativo) | peça para ele remover a skill e instale de novo | peça: *"remova a skill video-maker"* |
| **VS Code** | **Chat: Open Customizations** → **Plugins** | no mesmo lugar → desinstalar |
| **Copilot** (aplicativo) | **Customize** → **Installed** | no mesmo lugar |
| **Antigravity** | cole de novo a mensagem de instalação | peça: *"remova a skill video-maker de ~/.agents/skills"* |
| **Terminal** | `npx skills update video-maker -g` | `npx skills remove video-maker -g` |

Os vídeos que você já fez continuam funcionando: cada um tem a sua própria cópia das ferramentas.
