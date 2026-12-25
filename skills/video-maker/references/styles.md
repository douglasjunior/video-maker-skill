# Style catalog

Each style has a **ready-made request** (what the user can type in the panel) and what you do in project.json.
Combine sparingly: one new piece of information on screen at a time.

| Style | Ready-made request | How to do it |
|---|---|---|
| Word-by-word captions | "Word-by-word captions" | `style.captions = "word"` (default). The spoken word lights up in yellow |
| Sentence captions | "Sentence captions, no word highlight" | `style.captions = "sentence"` |
| No captions | "Remove the captions" | `style.captions = "none"` |
| Bigger captions | "Make the captions bigger" | `style.captionSize: 70` (default 58) |
| On-screen hook | "Hook on screen at the start" | 1st scene: `{"type":"hook","text":"The power went out. The *internet* didn't.","at":0,"duration":2.8,"sound":"whoosh"}` |
| Opening title | "Put the title after the hook" | `{"type":"title","text":"DIY *UPS*","subtitle":"...","sound":"riser"}` in a short scene (3–4 s) with `transition: "fade"` |
| Chapters | "Mark the steps" | in each assembly scene: `{"type":"title","style":"chapter","number":N,"text":"...","at":0,"duration":2.5}` (`"kicker":"Part 2"` for another badge) |
| Floating panel (checklist) | "Show the materials in a panel" | `{"type":"list","title":"Materials","items":[{"text":"...","onWord":"..."}],"sound":"pop"}` |
| Info banner | "Add a banner with the spec" | `{"type":"infoText","text":"Battery *12 V 7 Ah*","subtitle":"sealed lead-acid","onWord":"battery","duration":4}` |
| Circled highlight | "Highlight the fuse here" | `{"type":"highlight","x":..,"y":..,"label":"5 A fuse","onWord":"fuse","duration":2.5,"sound":"ding"}` — find x/y with `analyze_clips.ts --detail` |
| Detail zoom | "Zoom in on the connector" | on the shot: `"zoom": {"from":1,"to":1.3,"focus":[x,y]}` |
| Speed badge | (automatic) | shows up on its own above 1.5× |
| Photo pan | "Move across the photo from left to right" | on a wide shot in a vertical video: `"zoom": {"focus":[0,0.5],"focusTo":[1,0.5]}` |
| Timelapse | "Make a timelapse of the wiring" | `speed_up.ts ... --duration 12 --smooth` and paste the shot |
| Clip over the speech | "Show the bench while I talk about it" | `{"type":"clip","clip":"clips/IMG_0007.mp4","start":3,"end":7,"onWord":"bench"}` |
| Diagram | "Show the schematic" | image in `public/images/` + `{"type":"image","file":"images/schematic.png","position":"right"}` |
| Numbers compared | "Compare the two times" | `{"type":"animation","name":"BarCompare","cues":{"bar1":"before","bar2":"after"},"props":{…}}` (animations.md) |
| Steps that connect | "Show the flow of the request" | `{"type":"animation","name":"Flow","cues":{"step1":"…"},"props":{"steps":[…]}}` |
| 3D explainer | "Animate how the power flows" | `{"type":"scene3d","scene":"EnergyFlow","screen":"full"}` (or `window` beside the video) |
| Exploded view | "Show the parts separated" | `{"type":"scene3d","scene":"ExplodedView"}` or a new scene (scenes3d.md) |
| Neon skeleton | "Put the skeleton on my body" | `track_body.ts` on the clip + `{"type":"skeleton","style":"neon","dim":0.35}` |
| Light trail | "Light trail on my finger" | `{"type":"trail","point":"right-index","color":"#3CF0FF"}` |
| 3D critter in hand | "Put a little 3D critter in my hand" | `{"type":"objectInHand","hand":"left","scale":1.5,"sound":"pop"}` (or `"model":"Fox.glb"`) |
| Impact word | "Put '12 VOLTS' big behind me" | `cut_out_person.ts` + `cutout` on the shot + `{"type":"impactWord","text":"12 VOLTS","onWord":"twelve"}` |
| Background swap | "Swap the background for graphite" | `cutout` + `"replaceBackground": "#1D2024"` on the shot |
| Vertical clip with blurred background | "Show the whole vertical clip" | `"fit": "contain"` |
| Smooth transition | "Fade into this scene" | `"transition": "fade"` on the scene |
| Music with ducking | "Add a music track" | `music: {file: "music/x.mp3", volume: 0.22, volumeUnderSpeech: 0.06}` |
| Sound effect | "Add a whoosh when the title comes in" | `"sound": "whoosh"` on the overlay (whoosh, swoosh-short, pop, click, riser, ding) |
| Accent color | "Use orange instead of yellow" | `style.accentColor: "#FF7A1A"` |
| Fast pace (talking head) | "Make it snappier" | `cut_speech.ts ... --limit 0.35 --pad 0.1`; in videos without speech, 3–5 s shots and more speed on repetitive segments |
| Short/Reels | "Make a 60 s Reel of the test" | `generate_shorts.ts --id test --scenes test --hook "..."` (shorts.md) |

Text with `*asterisks*` paints those words in the accent color in title, hook, banner and list.
