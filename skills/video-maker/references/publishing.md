# Publishing

Publishing is irreversible in practice: subscribers are notified once. Show the user everything (file, title, thumbnail, description, date) and wait for a
**yes to that item**. Then do it, check it in the player, and write the link in `LOG.md`.

## Before

- [ ] current exported file ready to upload. If there is none, ask the user to request an export or click the export button for the open video in the panel
- [ ] `check_video.ts` OK and every sheet reviewed for the **exact** file that will be uploaded
- [ ] the user watched the whole video in the Studio or in the exported file
- [ ] title and thumbnail promise what the opening delivers; description with links tested; chapters valid
- [ ] music, images and logos with a license; credits given
- [ ] declarations answered by the owner (below)

**Declarations are the owner's.** Ask, explain the platform's rule, never fill them by deduction:
- *Made for kids*, *paid promotion*: yes or no.
- *Altered or synthetic content*: YouTube asks for it when realistic content could be taken for something that happened (support.google.com/youtube/answer/14328491).
  A clone of **one's own** voice for a voiceover, captions, drawings and ordinary editing are exempt in that text. Another person's voice, or a realistic scene that
  never happened, isn't. TikTok has its own rule, stricter in the text, that doesn't mention clones of one's own voice. Check the current text on the day.

## YouTube, by the tool

`publish_youtube.ts` uses [youtubeuploader](https://github.com/porjo/youtubeuploader) (open source, one binary per system).

```
node --import tsx tools/publish_youtube.ts --new       # publish/video.json, to fill in
node --import tsx tools/publish_youtube.ts --check     # limits, dates, files, unanswered declarations
node --import tsx tools/publish_youtube.ts --upload    # only after the yes; in the background, it takes minutes
```

Setting it up takes ~10 minutes, once, and the **user** does it (it is their account):
1. console.cloud.google.com → new project → enable *YouTube Data API v3*.
2. OAuth consent screen → External → add their own e-mail as a test user.
3. Credentials → OAuth client → *Web application* → redirect `http://localhost:8080/oauth2callback` → download the JSON.
4. Save it as `~/.config/video-maker/youtube/client_secrets.json` (Windows: the same path inside `%USERPROFILE%`). It is a password: don't open it, print it or commit it.
5. Download the program for their system from the project's releases page and put it in the PATH (you ask before downloading: ~11 MB).
6. The first upload opens the browser for them to sign in and allow. In test mode the permission expires after some days; then they allow it again.

Upload as `private` or with `publishAt` (date **with** time zone). About 6 uploads fit in the daily quota. A failed upload may have created the video: look in Studio before
repeating. The tool keeps a receipt and refuses to send the same edit twice.

## YouTube, in the browser

For one video, or without the setup, the user uploads in Studio with the texts you prepared in `publish/`. If you operate the browser: they sign in; you never type a password or code; many
browser tools can't attach large files, so they choose the file.

What only exists in Studio, after the upload:
- **End screen** (last 5–20 s, video of 25 s or more, up to 4 elements). Leave room for it in the edit. Cards hide during it.
- **Related video** in each Short, when the long one is already public or unlisted.
- **Test of titles and thumbnails**, after translating the title. Pinned comment. Audio tracks. Captions typed or uploaded there stay as a draft until **Publish** is clicked.

## When

The hour matters little in the long run; the first hours reach whoever follows the channel, so prefer when they are awake (Analytics → Audience). At most 3 notifications per channel per day.
Long video first, then the Shorts, one or two a day.

## Instagram and TikTok

By hand in their sites or apps; both schedule (about 29 and 30 days). Same rules: the user signs in and approves each post, or the list of them. Check **every** item after
scheduling: file, cover, 9:16 crop, date, text. Lengths and links: `shorts.md`.

## After

- Player: picture in the maximum quality (processing takes time), sound, captions, chapters, links, end screen, languages. On the phone too.
- Look at the numbers after 48 h and 7 days, not each hour: click rate (title and thumbnail), retention at 30 s (opening), where people leave (scene). Compare with the channel's own videos.
- Tell the user what it means and one thing to change next time. In a quiet tone: one video's first day says little.
- Replies to comments: propose, they send.
