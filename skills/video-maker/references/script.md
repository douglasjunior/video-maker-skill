# Script: written to be spoken, and true

The text becomes a voice, synthetic or the author's own. Write it the way the author would explain it to a friend, not like
documentation. Everything is in the video's language (`narration.language`, ISO 639-1); the examples are in English.

## First the facts, then the text

Before writing, list what the video will claim: numbers, names, versions, causes, "the first", "the only", "always". For each one,
where it comes from: seen in the footage (clip and time), measured (`LOG.md`), said by the author, official source (link). What has no
origin becomes a question to the author or leaves the text. After the text is written, go through it again **sentence by sentence**
against the footage: that is when wrong versions, swapped names and results that changed on the second try show up.

- **Never invent**: values, results, prices, models, opinions, experiences or habits of the author. "I spent years with this" is a fact
  about a person; ask. A better sentence isn't worth a false one.
- Say what was tested, and how far. "In my test, on this machine" is more convincing than "it always works".
- Something may have changed since it was recorded (versions, prices, rules): check on the day of the script.
- A confirmation still missing goes to the scene's `notes`, and into your message.

## Rules of the text

1. **Short sentences**, one idea each, up to ~20 words. Too many "and"s? Split.
2. **The author's words.** Ask for an audio or a text of them talking about it, and borrow the vocabulary. Text written in the
   author's way sounds far less robotic in a cloned voice than correct, neutral text.
3. **Punctuation is breathing.** Comma: short pause. Period: pause. No em dashes, parentheses or lists; ellipses rarely. A question mark
   changes the intonation: only in real questions.
4. **Numbers and acronyms** the way people say them, when the reading is ambiguous. On screen, the symbol: "12 V". For names the voice
   gets wrong use `narration.pronunciation`, not a misspelled script.
5. **Don't narrate what the picture shows** ("now I click the button"). Say the why, the catch, what to notice.
6. **Pace**: ~15 characters per second (≈160 words/min). An 8 s scene holds ~120 characters.
7. **Up to ~350 characters per scene.** Long blocks lose quality in synthetic voices, and a mistake costs the whole block again.
8. Scenes begin and end on complete sentences; don't start with "and…". A deliberate pause is worth more than an effect.
9. In another language, rewrite the idea. Translated jokes and idioms are the first thing that sounds wrong.
10. Humor and opinion are the author's. Offer it as an option, and if it needs explaining, cut it.
11. Risk (electricity, tools, data loss): one clear sentence of caution, without drama.

## Structure

**First 15 seconds**: what the title promised, already visible, and the reason to stay. No greeting, no channel presentation, no
history. **Middle**: each scene answers a question the previous one raised; the best thing isn't kept for the end without saying it is
coming. **End**: the result, one honest limitation, one next step. One request (subscribe, link), not four.

By type: *tutorial* → result, what you need, steps, test. *Comparison* → what is compared and how, results from the least to the most
surprising, for whom each one is. *Story or build* → the problem, attempts, the turn, the result. *Opinion* → the claim, the best
argument against it, why you hold it. For Shorts, the script is another one: `shorts.md`.

## Example

> **Bad:** In this video I will demonstrate the construction of a UPS utilizing a 12V 7Ah battery, wherein I first take the screwdriver.
>
> **Good:** The power went out at home, and the internet kept working. Today I'll show you how I built this UPS. The secret is
> keeping the charger always on: it keeps the battery full, and the converter gives the router a steady twelve volts.

## Approval

Show the **whole** text at once, scene by scene, with the length, what you need confirmed, and two or three alternatives only where taste
decides (opening, joke, ending). Read it aloud in your head: what can't be said in one breath is too long. Words used in
`onWord`/`cues` must appear in the text. Then `generate_narration.ts --estimate` and report the cost.
