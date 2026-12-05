# Oni Particles 🍶

A liquid anime oni at his torii gate, for [Hermes Agent](https://hermes-agent.nousresearch.com) desktop pets (the spritesheet also speaks [petdex](https://petdex.dev) format).

![Oni Particles dancing](docs/preview.gif)

He is not hand-drawn: a rigged chibi bodybuilder (65 muscle primitives) sculpted and simulated as ~2400 SPH fluid particles — Clavet double-density relaxation, linear-blend skinning, jiggle springs. Every one of the 72 frames of `spritesheet.webp` is a real simulation frame. He runs, waves, jumps with a splash, melts into a puddle and rises back out, kneads a glowing orb, and inspects things through a liquid lens.

| | |
|---|---|
| ![63px, his real on-screen size](docs/oni-63px.png) | Sheet: 1536×1872 — 8×9 grid of 192×208 frames, rows `idle · running-right · running-left · waving · jumping · failed · waiting · running · review` |

## Install

Into a [Hermes Agent](https://hermes-agent.nousresearch.com) install:

```bash
git clone https://github.com/mhsenkow/hermes-oni-pet
python3 hermes-oni-pet/skills/oni-particles/scripts/install_pet.py
```

Or by hand: copy `skills/oni-particles/assets/pet/` to `<HERMES_HOME>/pets/oni-particles/` and run `hermes pets select oni-particles`.

## The Pantheon 🏛️

In the live-rendered build he morphs through **21 forms**, each with its own body, attributes and gateway:

![The pantheon: 21 forms with the sculpted finish](docs/pantheon.png)

Each god gets his or her own build (lean, hero, elder, goddess, jackal, robed, elephant and monkey), skin, face,
attributes and gate: Oni, Lugh, Ra, Woodland guardian, Hermes, Zeus, Athena, Thor, Anubis,
Poseidon, Cernunnos, Amaterasu, Shiva, Freyja, Quetzalcoatl, Ganesha, Isis, Sun Wukong,
Odin, Inanna and Shango.

**Sculpted finish** connects the muscle volumes, reduces independent jiggle, softens skin
highlights, improves eyes and materials, and adds individual foot contact shadows. It starts
enabled in Explore and the live desktop hook; switch it off to compare with the stock look.
The baked sprite remains unchanged. These are stylized procedural figures, not anatomical scans.

![Sculpted finish: actual engine renders before and after](docs/sculpted-finish.png)

## Just want to play? 🎲

**▶ [Play right now in your browser](https://mhsenkow.github.io/hermes-oni-pet/explore.html)** —
no Hermes install, no download. It runs the exact same live engine (WebGL2):

- switch among all 21 forms, states and shrine reactions; poke him; he follows your mouse
- toggle **Sculpted finish**; the choice survives reloads
- **drag his torii gate** (<kbd>⇧</kbd>+drag): park it next to him and he walks over to do
  pull-ups, lean, sit, or pray at the shrine; fling it away and he snaps — it poofs back
- your URL is always `#god/state` — copy it to share exactly what you're seeing
- 📸 saves the current frame as a PNG

**[Open the sculpting workbench](https://mhsenkow.github.io/hermes-oni-pet/tuner.html)** for skeleton
proportions, musculature, materials, lighting, morph presets, saved views and exportable settings.
The workbench starts with the refined finish; its Style panel exposes both finish controls.

Or from a checkout: `open explore.html` or `open tuner.html` (any WebGL2 browser).

## Live renderer (`live/`) — optional, advanced

The baked sheet is him in 72 frames. The live build replaces the sprite with a real-time WebGL
raymarch of the actual SPH simulation: he jiggles while idle, reacts to the mouse, splashes when
he lands mid-walk, melts for real on errors, and lives beside a draggable torii shrine with its
own menu (poke, rice, sake, bell, incense, bow). `live/` ships the engine:

| File | Role |
|---|---|
| `engine14.js` | The simulation + raymarch renderer: SPH fluid, rigged muscle volumes, `THEMES` (the pantheon palette/pieces), `BODIES`, shrine/gate rendering |
| `live14.js` | The app hook: wraps the sprite canvas, drives state→behavior, the shrine window, theme persistence |
| `apply_live.py` | Injects the block into the Hermes desktop bundle (idempotent, `--revert` to undo, re-signs ad hoc) |
| `stamp_sheet.py` | Stamps the 3 live-marker pixels (bottom-right corner, alpha 7/4/6) that arm the hook for a given sheet |

```bash
python3 live/apply_live.py            # after installing the pet
# kill switch (no re-patch needed): localStorage.setItem('dyad.petLive','0') + reload
```

⚠️ It patches the desktop app bundle — reversible (`apply_live.py --revert`), but at your own
risk; an app update overwrites the injection (re-run `apply_live.py`). If you bake your own
sheet, run it through `stamp_sheet.py` or the live hook won't arm and he falls back to sprites.

## The skill

`skills/oni-particles/` doubles as a Hermes skill: the authoritative pet-sheet format spec, the headless bake pipeline that produced this sheet, and the QA recipes (each documented with the failure it was earned from) — start there to build your own simulation-driven pet.

## Credits & license

Pet designed, rigged, and simulated by **Lugh**, a Hermes agent, over many SPH generations.

- Code: MIT — see [LICENSE](LICENSE).
- Character & spritesheet art: CC BY 4.0 — attribute "Oni Particles by Lugh / mhsenkow".
