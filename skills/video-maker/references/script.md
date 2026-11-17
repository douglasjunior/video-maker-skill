# Narration script — write to be spoken

The text becomes a voice (synthetic or the author's own). Write it the way the author would explain the
project to a friend at the workbench, not like a manual.

Write in the video's language: `project.json → narration.language` (ISO 639-1, default `"en"`). The same
code drives voice generation and transcription. The rules below apply to any language; the examples are in English.

## Rules

1. **Short sentences.** One idea per sentence. Up to ~20 words. Too many "and"s? Split it.
2. **Conversational, first person.** "I used", "look here", "the trick is…". Never "in this video we will demonstrate".
3. **Punctuation is breathing.** Comma = short pause; period = pause; ellipses sparingly; em dashes are read
   poorly by synthetic voices (prefer a comma). A question mark changes the intonation — use it for real questions.
4. **Numbers**: spell them out when the reading is ambiguous or sounds odd ("twelve volts", "seven
   amp-hours", "eighteen fifty"). Acronyms: spaced letters or the way people say them ("D C", "UPS").
   Always spell out units ("volts", not "V"). On screen (list, label) use the symbol: "12 V".
5. **Don't describe what the picture already shows** ("now I pick up the screwdriver"). Say the **why** and the
   **caution**: "tighten it just until it touches, or the plastic cracks".
6. **Pace**: ~15 characters per second (≈ 160 words/min in English). An 8 s scene holds ~120 characters.
   If the scene has 40 s of assembly and you only have one sentence, either the scene speeds up too much
   (`speedup` mode) or there's leftover footage — adjust the text or the shots.
7. **NEVER invent project facts**: values (voltage, current, runtime), part models, prices, where it was
   bought, test results. If it's not in the material and the author didn't say it, ask — or write the generic
   sentence and add a note in the scene's `notes` ("confirm measured runtime"). Mention it in your reply.
8. **Safety** (electricity, lithium batteries, tools): when there's a risk, one clear sentence of caution.
   Don't dramatize.
9. **Hook** (scene 1): the result or the question, in up to 2 sentences. No "hey guys, what's up?" before it.
10. **Closing**: one sentence with the result, one with the next step, one short call to action.

## Continuity between scenes

- Each scene is generated separately (with the neighboring text as context on ElevenLabs). End scenes on a
  complete sentence and don't start a scene with "and…".
- Words used in `onWord` (list, highlight) must appear in the text exactly as written (accents/case
  don't matter). If you change the text, check the `onWord`.

## Example

Bad:
> In this video I will demonstrate the construction of a UPS utilizing a 12V 7Ah battery, wherein I first
> take the screwdriver and screw down the base.

Good:
> The power went out at home, and the internet kept working. Today I'll show you how I built this UPS.
> To build it, I used a twelve-volt battery, a charger, a converter and a few wires.
> The secret is keeping the charger always on: it keeps the battery full, and the converter delivers a steady
> twelve volts to the router.

## Before generating the narration

- Show the user the whole script (ElevenLabs costs credits). Point out what's in `notes`.
- Run `generate_narration.ts --estimate` and report characters/credits.
