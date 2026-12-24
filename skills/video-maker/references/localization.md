# Captions, translations and dubs

In order of return for the effort: captions in the original language → translated title and description → translated captions → dub.
Start with one language, where the channel already has viewers (Studio → Analytics → Audience), and see the result before the next.

## Captions

```
node --import tsx tools/export_captions.ts              # publish/<title>.<language>.srt, transcript, chapters
node --import tsx tools/export_captions.ts --lang es    # needs translations/es.json
```
From the words of the narration, so names and numbers are right, which automatic captions get wrong. The captions drawn in the picture don't
replace them: search and translation use the file.

## Translating

`generate_narration.ts --lang es` creates `translations/es.json` with each scene's text and the room it has. Fill in `text`.

- **Rewrite the idea** the way someone from there would say it. Literal translation is the most common complaint. Idioms, jokes and measures change; facts don't.
- Interface names, products and commands: as they appear in that language's version, or in the original.
- Same rules of a spoken text (`script.md`), and the same length in seconds.
- Title and description are written again, not translated: what people search for is different. They go in `publish/video.json`:
  `"localizations": {"es": {"title": "…", "description": "…"}}`.
- Ask the user, or a native speaker, to read it. If nobody can check a language, say so before publishing.

## Dub

The same picture with another audio track. YouTube takes an audio file per language in the same video (Studio → video → Languages), which keeps the views and
the comments together. Shorts too.

```
node --import tsx tools/generate_narration.ts --lang es --estimate     # the credits are the same as the original's
node --import tsx tools/generate_narration.ts --lang es
node --import tsx tools/mix.ts --lang es                               # full mix: translated voice + music + clips + effects
```
- The edit changed? The same command adds the new scenes to the file and says which sentences were rewritten. Review those translations.
- Each scene's speech must fit in the original scene. The mix speeds it up by at most 12% and, beyond that, stops and says how many characters to cut.
  **Rewrite shorter** instead of speeding up.
- The same cloned voice speaks other languages; the accent changes. The user listens to one scene before the rest.
- The file must be as long as the video: `mix.ts` guarantees it. Don't edit the video after making the dub.
- Text drawn in the picture stays in the original language. If it carries the meaning, make another version of the video, with `--edit`.
- YouTube's automatic dubbing is free and may already be on: compare both. An uploaded track replaces the automatic one in that language.

After uploading, open the video in the player, change the language and watch 30 s of the beginning, the middle and the end.
