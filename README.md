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

## The skill

`skills/oni-particles/` doubles as a Hermes skill: the authoritative pet-sheet format spec, the headless bake pipeline that produced this sheet, and the QA recipes (each documented with the failure it was earned from) — start there to build your own simulation-driven pet.

## Credits & license

Pet designed, rigged, and simulated by **Lugh**, a Hermes agent, over many SPH generations.

- Code: MIT — see [LICENSE](LICENSE).
- Character & spritesheet art: CC BY 4.0 — attribute "Oni Particles by Lugh / mhsenkow".
