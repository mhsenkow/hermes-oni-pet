---
name: oni-particles
description: Install the Oni Particles Hermes pet (SPH fluid anime oni), or build your own animated pet — spritesheet format spec, procedural bake pipeline, and QA recipes.
version: 1.0.0
author: mhsenkow (pet designed and simulated by Lugh, a Hermes agent)
license: MIT
metadata:
  hermes:
    tags: [pets, spritesheet, sph, desktop, animation]
---

# Oni Particles — a living Hermes desktop pet

A liquid anime oni at his torii gate, sculpted from 65 muscle primitives and
~2400 SPH fluid particles. Every frame of the bundled spritesheet is a real
simulation frame (Clavet double-density relaxation + linear-blend skinning),
not hand-drawn: muscles jiggle, the body splashes on landing, and the "failed"
state melts into a puddle that he rises back out of.

## Install the pet

```bash
python3 scripts/install_pet.py            # copies to $HERMES_HOME/pets/ + selects it
```

Manual equivalent:

1. Copy `assets/pet/` to `<HERMES_HOME>/pets/oni-particles/` (keep the names
   `pet.json` + `spritesheet.webp`).
2. `hermes config set display.pet.slug oni-particles`
3. If a pet overlay was already running: delete
   `<HERMES_HOME>/pets/.thumbs/oni-particles.png`, then poke the slug (select
   any other pet, then back) — a live overlay can hold the old frame set.

Verify it is wired up: `hermes pets doctor` should report ready, and desktop
surfaces repaint within a second of the config change.

## The pet format (what every reader on both sides expects)

- A pet folder is exactly two files: `pet.json` (`{id, displayName,
  description, spritesheetPath}`) + `spritesheet.webp` (RGBA, transparent,
  lossless).
- Sheet: **1536x1872 = 8 cols x 9 rows of 192x208 cells**. Row order:
  `idle, running-right, running-left, waving, jumping, failed, waiting,
  running, review`. (The petdex v2 atlas is 8x11 at the same cell size.)
- Fill each row with 6–8 frames left-to-right, then leave the rest of the row
  fully transparent — frame counts are auto-detected as "frames before the
  first fully-blank cell" (a cell is blank when its max alpha <= 8).
- Content box: keep art inside ~182x140 centered in the 192x208 cell
  (~34 px margin top/bottom). Content must NOT touch cell edges.
- Verify with the gateway's own eyes before shipping:

```python
import sys; sys.path.insert(0, "<HERMES_HOME>/hermes-agent")
from tui_gateway.pet_sheet import _pet_state_rows, _pet_row_frame_counts
_pet_state_rows(sheet)         # -> the 9 state rows
_pet_row_frame_counts(sheet)   # -> {"idle": 8, ...} sane per-row counts
```

If the probe disagrees with your layout, the app will strobe misaligned crops.

## Making your own animated sheet

The full pipeline that produced this sheet (and the pitfalls that cost real
time) lives in `references/authoring-lessons.md`. Short version:

1. Write ONE parametric frame renderer (a pose-driven rig or simulation), not
   72 illustrations. Each animation row is the same renderer + per-frame
   parameter lambdas over `p in [0, 1)`.
2. Bake headlessly: render the sheet page in headless Chrome via CDP (or
   Playwright), harvest each cell as a PNG data URL, assemble with PIL into
   the lossless webp grid.
3. Make loops wrap: the host plays a row's frames over ~1.1 s and resets to
   frame 0 on every state change — so short states (idle, wave, jump) must
   start and end on the neutral pose, and sim-based pets need the simulation
   primed for a full loop before capture.
4. `running-left` is a horizontal mirror of `running-right`.
5. QA at the REAL on-screen size (~63–220 px on the desktop), composited over
   a busy dark background, reviewed by a vision model asking "what mushes?" —
   full-size views hide merge/break defects. Expect at least one rework round.

## Live rendering & themes (optional)

The repo's `live/` directory ships the real-time WebGL version: an SPH simulation raymarched per
frame inside the Hermes desktop app (`engine14.js`, the `live14.js` canvas hook and the
`shrine_menu.js` right-click menu, installed by `python3 live/apply_live.py`: reversible with
`--revert`, `--list` shows the apps it finds; see the README for which desktop apps it can patch).
The menu's reactions never contact a server or the agent; each fires an `oni-pet:react` DOM event. The live build adds idle jiggle, mouse tracking, a draggable torii
shrine with a menu, and **morph themes** — the same body re-skinned across a 21-form pantheon
(`THEMES` in the engine): Oni · vermilion shrine (default), Lugh · standing stones, Ra · pylon of
the sun, Woodland guardian, Hermes · crossroads herms, Zeus · temple of Olympia, Athena · Ionic
porch, Thor · timber gate, Anubis · shrine of the jackal, Poseidon · tidal colonnade,
Cernunnos · antlered grove, Amaterasu · dawn and mirror, Shiva · Himalayan stone arch,
Freyja · falcon hall, Quetzalcoatl · feathered serpent portal, Ganesha, Isis, Sun Wukong, Odin,
Inanna and Shango. Gods also swap body build, skin,
face and gate. Themes persist in `localStorage` (`dyad.petTheme.v1`) and are chosen from the pet
menu (a 3-column theme grid). The stock shader path preserves the original Oni appearance.
The saved **Sculpted finish** toggle enables cohesive anatomy, physical shading and foot contact
shadows (`fEnhance` + `fPhysical`). Hermes can discover forms with `__dyadPetLive.themes()` and
control the finish with `__dyadPetLive.finish(true)` or `false`; `status()[i].physical` reports
what each renderer applied. The engine and baked sprite keep their stock defaults.

No Hermes? **`explore.html`** at the repo root runs this exact engine standalone in any WebGL2
browser — pick a god, a state, a shrine reaction, <kbd>⇧</kbd>-drag his torii gate (he walks over
and does pull-ups/lean/sit/pray; fling it away and he summons it back), or press 🎲 and let him
wander the pantheon. URL always encodes `#god/state` (deep-linked via `hashchange`); 📸 exports
the frame. It runs its own mini-director (rowPose→simulate→draw, 0.42 s mixPose blend) — the same
behavior table as `live14` but without the app hook. `tuner.html` exposes the existing sculpting
workbench: skeleton and muscle controls, materials, morph presets, saved views and exports.

The live hook arms per-sheet via 3 marker pixels at the sheet's bottom-right corner (alpha 7/4/6
— invisible; `live/stamp_sheet.py` stamps/checks them). The baked sprite path needs no markers
and no patching — sprites are the graceful fallback everywhere.

## Gotchas

- `hermes config` owns `display.pet.*` — never hand-edit `config.yaml`.
- A dark sprite vanishes on dark themes and vice versa: judge against the
  user's actual UI before selecting.
- Any lossy re-encode of a lossless sheet shifts colours; save WEBP with
  `lossless=True` and verify a pixel-exact round-trip.
- `PYTHONPATH` can leak a broken Pillow into bare `python3` runs; if
  `import PIL` fails, try a clean interpreter (`python3 -I`) or
  `uv run --with pillow python ...`.
