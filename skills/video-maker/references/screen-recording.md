# Recording the screen yourself

For videos about software, sites, games, comparisons and tests: you operate the computer, record it and later narrate.
Index: [Before](#before-recording) · [Recording](#recording) · [Each system](#what-each-system-can-do) · [Tests and numbers](#tests-comparisons-and-numbers) · [After](#after-each-take)

## Before recording

A take is lost to something silly far more often than to something hard. Go through this with the user once, in the beginning:

1. **Permission.** Tell them what will be recorded, for how long, and that the computer will be busy. Agree on when.
2. **Open everything once, without recording.** First launches ask for logins, licenses, updates and system permissions that
   only the user can accept. Collect all of them and ask in one go.
3. **Privacy.** Prefer `--window`: nothing else can appear. On the whole screen: Do Not Disturb/Focus on, messengers and mail
   closed, clean desktop, a separate browser profile without bookmarks. Names, emails, balances, keys and addresses that
   must appear get covered in the edit (draw a box in an overlay) before anyone else sees the preview.
4. **Same conditions.** Resolution, zoom of the interface (larger than for daily use: it will be watched on a phone), theme,
   language, window size. Write them in `LOG.md`; a missing shot recorded next week must match.
5. **Space and heat.** 1 h of 60 fps screen takes about 10–30 GB. The tool refuses to start with less than 10 GB free
   (`--min-free`). Plugged in; a laptop without a fan gets slower after some minutes of load.
6. **Shot list from the script**, each with what must be visible for the sentence to be true.

## Recording

```
node --import tsx tools/record_screen.ts --list                             # open windows
node --import tsx tools/record_screen.ts --name login --window "My App"     # run it in the background…
node --import tsx tools/record_screen.ts --stop                             # …and finish when the action is done
```
Record a 5-second test first and look at a frame of it (right window? readable? cursor? sound?).

- One take per action, with 2 s still before and after: that is where the cut breathes. Name it after what it shows.
- Move like someone who is showing: pointer straight to the target, stop, click. Wait for the result before the next step.
  Long waits stay in the take; the edit speeds them up.
- Something went wrong? Keep recording, repeat the action from the beginning, note the time.
- If the capture falls, the tool goes on in `<name>-2`; it never overwrites a take.
- A recorded screen only has frames when something changes on it. That is normal: `prepare_clips.ts` makes the rate constant.
- Recording costs performance. **Never measure and record in the same run** when the number matters.

## What each system can do

| | Picture | Sound of the computer | Needs |
|---|---|---|---|
| **macOS 15+** | screen or window, private apps left out (`--exclude`) | yes | Apple's command line tools (`xcode-select --install`) and the Screen Recording permission for the app that runs you (System Settings › Privacy & Security), given by the user; that app must be restarted after |
| **Windows 10/11** | ffmpeg: `gfxcapture` for windows (ffmpeg 8.1+), `ddagrab` for the screen, `gdigrab` as a fallback | **not through ffmpeg**: use `--obs`, or `--sound-device` with a loopback device ("Stereo Mix", if the machine has one) | `winget install Gyan.FFmpeg` |
| **Linux, X11** | ffmpeg `x11grab`, screen or window (whole title) | yes, monitor of the default output (PulseAudio/PipeWire) | `xwininfo` for `--window`, `wmctrl` for `--list` |
| **Linux, Wayland** | `gpu-screen-recorder` (the system asks what to share) or `wf-recorder` (Sway, Hyprland) | yes | one of them installed. `echo $XDG_SESSION_TYPE` tells which session it is |
| **any, `--obs`** | the scene that is open in OBS Studio 28+ | yes | OBS open; Tools › WebSocket Server Settings › Enable; the password in `.env` as `OBS_WEBSOCKET_PASSWORD`, typed by the user; Node 22+ |

OBS is the choice for games in exclusive full screen on Windows, for sound on Windows and when the native way fails.
The user (or you, with their OK) prepares the scene once: source, resolution, frame rate, MKV output.

Phones: the system's own screen recorder is the best quality; send the file to `raw/`. A connected device or simulator with
an automation tool also works for short takes.

Your own interface automation (browser tools, computer control) is separate from the recorder: start the recording, act, stop.
For a site, a browser window at a fixed size with `--window` gives the cleanest picture.

## Tests, comparisons and numbers

What makes this kind of video worth watching is being true.

- **Write down how it was measured** before measuring: machine, versions, settings, scene, duration, how many runs. In `LOG.md`.
- Both sides in the same conditions: same place, same settings, same temperature, nothing else running. Alternate the order.
- At least two runs; if they disagree by more than ~5%, find out why before writing anything.
- Save the evidence (log, screenshot, recording) in the project **right away**: temporary folders are erased.
- Check versions before each session: apps update themselves between takes.
- "Doesn't work" needs a second attempt and the exact message. "It works" means it was used, not only that it opened.
- Don't change the user's system, saves or settings for a take without saying so; put everything back.

## After each take

Look at it before going on: `analyze_clips.ts` sheets, or one frame per second. Confirm that what the script says is
visible, that nothing private leaked, and that the file has sound if it should. Only then tear the scene down.
