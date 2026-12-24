<p align="center">
  <a href="install.md">English</a> · <a href="install.pt-BR.md">Português (Brasil)</a> · <b>Español</b>
</p>

# Instalar Video Maker

Elige la aplicación que usas:

**[Claude](#claude)** · **[Codex](#codex)** · **[GitHub Copilot](#copilot)** · **[Antigravity](#antigravity)** · **[Otro agente, o la terminal](#terminal)**

Después de instalar, [revisa tu computadora](#check) y [haz tu primer video](../README.es.md#primeros-pasos).

> La skill se ejecuta en tu computadora, así que necesita la **aplicación de escritorio** (o la terminal). No funciona en la aplicación del celular ni en el sitio web.
>
> Los nombres de los botones están en inglés aquí; en tu aplicación pueden aparecer traducidos.

<a id="claude"></a>

## Claude

En la aplicación de escritorio. La pestaña **Code** requiere un plan de pago.

1. En la barra lateral, haz clic en **Plugins** (en algunas versiones, **Customize** y luego **Plugins**). También puedes abrir [claude.ai/customize/plugins](https://claude.ai/customize/plugins).
2. Haz clic en **Add**, luego en **Add marketplace**, y escribe:

   ```text
   douglasjunior/video-maker-skill
   ```
3. Busca **Video Maker** en la lista, ábrelo y haz clic en **Add**.
4. Abre la pestaña **Code**, comienza una sesión nueva con **Local** como el lugar donde se ejecuta y elige una carpeta.

Usa la pestaña **Code**, no Chat: solo ahí Claude puede usar los archivos y los programas de tu computadora. Para llamar a la skill, pide un video con tus palabras o escribe `/video-maker` y elígela en la lista.

<details>
<summary>Claude Code en la terminal</summary>
<br>

Dentro de Claude Code:

```text
/plugin install video-maker --marketplace douglasjunior/video-maker-skill
```

</details>

<a id="codex"></a>

## Codex

En la aplicación de escritorio de ChatGPT.

1. En la barra lateral, elige **Codex** y comienza una conversación en una carpeta de tu computadora.
2. Pega esto y envíalo:

   ```text
   $skill-installer Instala la skill video-maker de https://github.com/douglasjunior/video-maker-skill/tree/main/skills/video-maker
   ```
3. Autoriza la descarga cuando la pida.
4. Comienza una conversación nueva. Si la skill no aparece, reinicia la aplicación.

Para llamar a la skill, di *"usa la skill video-maker"* en tu pedido o escribe `@` y elige **video-maker**.

<details>
<summary>Codex en la terminal</summary>
<br>

```bash
codex plugin marketplace add douglasjunior/video-maker-skill
```

```bash
codex plugin add video-maker@video-maker-skill
```

En la terminal, llámala con `$video-maker`.

</details>

<a id="copilot"></a>

## GitHub Copilot

### En VS Code

1. Haz clic en el botón y confirma en VS Code:

   [![Instalar en VS Code](../.github/assets/button-vscode.es.svg)](https://vscode.dev/redirect?url=vscode%3A%2F%2Fchat-plugin%2Finstall%3Fsource%3Ddouglasjunior%252Fvideo-maker-skill%26plugin%3Dvideo-maker)
2. Abre una carpeta y comienza una conversación en modo **agent**.

Si el botón no hace nada, abre la paleta de comandos (`Ctrl+Shift+P`, o `Cmd+Shift+P` en Mac), elige **Chat: Install Plugin from Source** y pega `https://github.com/douglasjunior/video-maker-skill`.

### En la aplicación GitHub Copilot

1. En la barra lateral, haz clic en **Customize**.
2. Abre la configuración de marketplaces, junto a la lista de marketplaces, y agrega `douglasjunior/video-maker-skill`.
3. Busca **video-maker** y haz clic en **Install**.

Para llamar a la skill, pide un video con tus palabras o escribe `/video-maker`.

<details>
<summary>Copilot en la terminal</summary>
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

1. Comienza una conversación en cualquier carpeta, pega esto y envíalo:

   ```text
   Instala la skill video-maker por mí, para todos mis proyectos:
   descarga https://github.com/douglasjunior/video-maker-skill y copia su carpeta
   skills/video-maker a ~/.agents/skills/video-maker.
   No cambies nada más.
   ```
2. Autoriza los comandos cuando los pida.
3. Comienza una conversación nueva. La skill aparece cuando escribes `/`.

Para llamar a la skill, pide un video con tus palabras o escribe `/video-maker`.

<details>
<summary>Antigravity en la terminal</summary>
<br>

```bash
agy plugin install https://github.com/douglasjunior/video-maker-skill
```

</details>

<a id="terminal"></a>

## Otro agente, o la terminal

Con [Node.js](https://nodejs.org/es/download) instalado, un solo comando sirve para OpenCode, Cursor, Gemini CLI y muchos otros, además de los de arriba. Te pregunta qué agentes usas:

```bash
npx skills add douglasjunior/video-maker-skill -g
```

A mano: descarga el repositorio y copia la carpeta `skills/video-maker` a la carpeta de skills de tu agente. La mayoría lee `~/.agents/skills/`; Claude lee `~/.claude/skills/` (en Windows, `~` es `%USERPROFILE%`).

<a id="check"></a>

## Revisa tu computadora

La skill usa dos programas gratuitos. Pídele a tu agente:

```text
Usa la skill video-maker para revisar si mi computadora está lista para editar videos
y ayúdame a instalar lo que falte.
```

Si prefieres instalarlos por tu cuenta:

| | macOS | Windows 10/11 | Linux (Ubuntu/Debian) |
|---|---|---|---|
| **[Node.js](https://nodejs.org/es/download)** 22.12 o más nuevo | `brew install node` | `winget install OpenJS.NodeJS.LTS` | descárgalo de [nodejs.org](https://nodejs.org/es/download) |
| **[ffmpeg](https://ffmpeg.org/download.html)** 6 o más nuevo | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` (Ubuntu 24.04 o más nuevo) |

Después reinicia la aplicación de tu agente, para que encuentre los programas. Deja unos 2 GB libres, además del espacio de tus videos.

Todo lo demás se descarga dentro de la carpeta de cada video, solo después de tu sí.

**¿Todo listo?** [Haz tu primer video](../README.es.md#primeros-pasos).

<a id="update"></a>

## Actualizar o eliminar

| | Actualizar | Eliminar |
|---|---|---|
| **Claude** (aplicación) | en **Plugins**, en las opciones del marketplace: **Check for updates** o **Sync automatically** | en **Plugins**, abre Video Maker y, en su menú, **Remove** |
| **Codex** (aplicación) | pídele que elimine la skill e instálala de nuevo | pídele: *"elimina la skill video-maker"* |
| **VS Code** | **Chat: Open Customizations** → **Plugins** | en el mismo lugar → desinstalar |
| **Copilot** (aplicación) | **Customize** → **Installed** | en el mismo lugar |
| **Antigravity** | pega de nuevo el mensaje de instalación | pídele: *"elimina la skill video-maker de ~/.agents/skills"* |
| **Terminal** | `npx skills update video-maker -g` | `npx skills remove video-maker -g` |

Los videos que ya hiciste siguen funcionando: cada uno tiene su propia copia de las herramientas.
