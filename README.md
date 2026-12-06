# Oni Particles 🍶

A liquid anime oni at his torii gate, for [Hermes Agent](https://hermes-agent.nousresearch.com) desktop pets (the spritesheet also speaks [petdex](https://petdex.dev) format).

![Oni Particles dancing](docs/preview.gif)

He is not hand-drawn: a rigged chibi bodybuilder (65 muscle primitives) sculpted and simulated as ~2400 SPH fluid particles — Clavet double-density relaxation, linear-blend skinning, jiggle springs. Every one of the 72 frames of `spritesheet.webp` is a real simulation frame. He runs, waves, jumps with a splash, melts into a puddle and rises back out, kneads a glowing orb, and inspects things through a liquid lens.

| | |
|---|---|
| ![63px, his real on-screen size](docs/oni-63px.png) | Sheet: 1536×1872 — 8×9 grid of 192×208 frames, rows `idle · running-right · running-left · waving · jumping · failed · waiting · running · review` |

## Install

Into a [Hermes Agent](https://hermes-agent.nousresearch.com) install with the desktop app:

```bash
git clone https://github.com/mhsenkow/hermes-oni-pet
python3 hermes-oni-pet/skills/oni-particles/scripts/install_pet.py
```

That installs and selects the pet: the baked 72-frame sprite sheet, which works in any Hermes
desktop app. (By hand: copy `skills/oni-particles/assets/pet/` to `<HERMES_HOME>/pets/oni-particles/`
and run `hermes pets select oni-particles`.)

For the full experience, the real-time SPH oni with all 21 forms and his shrine menu, add the
live renderer, then restart Hermes:

```bash
python3 hermes-oni-pet/live/apply_live.py
```

It finds a desktop app built with `hermes desktop` by itself. The prebuilt apps and how to undo it
are under [Live renderer](#live-renderer-live).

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

## Live renderer (`live/`)

The baked sheet is him in 72 frames. The live build replaces the sprite with a real-time WebGL
raymarch of the actual SPH simulation: he jiggles while idle, reacts to the mouse, splashes when
he lands mid-walk, melts for real on errors, and lives beside a draggable torii shrine. Right-click
him for the shrine menu: reactions, the pantheon and the rest of his tricks.

| Your Hermes desktop app | Live pet |
|---|---|
| Built from source with `hermes desktop` (macOS, Windows, Linux) | Yes, found automatically |
| Prebuilt macOS app (from the Hermes website, in `/Applications`) | Yes, with `--resign-signed` (see below) |
| Prebuilt Windows (MSIX) or Linux (AppImage) app | No: those installs are read-only. Build the app with `hermes desktop`, then run `apply_live.py` |

```bash
python3 live/apply_live.py                 # install or refresh, then restart Hermes
python3 live/apply_live.py --list          # the desktop apps it can find
python3 live/apply_live.py --app PATH      # pick one (a Hermes*.app, or a Windows/Linux resources folder)
python3 live/apply_live.py --check         # is this version installed?
python3 live/apply_live.py --revert        # take it out again
# switch it off without re-patching: in the app, localStorage.setItem('dyad.petLive','0') and reload
```

⚠️ It changes the desktop app's `index.html`, keeping a copy of the original
(`index.html.oni-pet.orig`) the first time. On macOS it then re-signs the app ad hoc so it still
verifies. A prebuilt Mac app carries the Hermes developer signature, so `apply_live.py` stops and
asks for `--resign-signed` first: the local signature replaces Hermes', macOS may ask again for
permissions the app had, and your terminal may need App Management permission (System Settings >
Privacy & Security). Rebuilding or updating the app puts the original back; run `apply_live.py`
again afterwards. The live renderer only switches on for this pet's sheet (it carries three marker
pixels), so other pets are left alone. If you bake your own sheet, run it through `stamp_sheet.py`.

The pet never contacts a server or your agent: each shrine reaction only fires a DOM event,
`oni-pet:react` with `detail.action`, which you can hook if you want him to do more.
`apply_live.py` refuses to install a script that would reach a server or the agent.

| File | Role |
|---|---|
| `engine14.js` | The simulation + raymarch renderer: SPH fluid, rigged muscle volumes, `THEMES` (the pantheon palette/pieces), `BODIES`, shrine/gate rendering |
| `live14.js` | The app hook: wraps the sprite canvas, drives state→behavior, the shrine window, theme persistence |
| `shrine_menu.js` | The right-click shrine menu and the explode effect (made by `public_menu.py`) |
| `apply_live.py` | Installs the three scripts into the Hermes desktop app (`--check`, `--revert`, `--list`, `--app`) |
| `public_menu.py` | Maintainers: builds `shrine_menu.js` from the source repo's menu script, without its server, agent and screenshot parts. Don't copy that script in directly |
| `stamp_sheet.py` | Stamps the 3 live-marker pixels (bottom-right corner, alpha 7/4/6) that arm the hook for a given sheet |

## The skill

`skills/oni-particles/` doubles as a Hermes skill: the authoritative pet-sheet format spec, the headless bake pipeline that produced this sheet, and the QA recipes (each documented with the failure it was earned from) — start there to build your own simulation-driven pet.

## Credits & license

Pet designed, rigged, and simulated by **Lugh**, a Hermes agent, over many SPH generations.

- Code: MIT — see [LICENSE](LICENSE).
- Character & spritesheet art: CC BY 4.0 — attribute "Oni Particles by Lugh / mhsenkow".

### Refined heads

**3D heads** in [Explore](https://mhsenkow.github.io/hermes-oni-pet/explore.html)
enables the parametric skull and saves the choice. The face now combines one coherent
sculpt with fully closing 3D eyelids, integrated lips and head-relative iris lighting.
Odin's closed socket, Ra's kohl, Shiva's forehead marks and Wukong's face markings remain;
native Anubis and Ganesha heads keep their animal geometry. **Sculpted finish** improves
the classic heads as well. The workbench exposes the skull and face shape controls.

These are stylized procedural models. Both modes retain the particle reactions and
skeleton morphing; the original baked Oni remains unchanged.

![Head refinement: actual engine renders before and after](docs/head-refinement.png)
