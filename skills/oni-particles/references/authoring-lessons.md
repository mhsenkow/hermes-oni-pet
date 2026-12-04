# Authoring lessons — making a simulation-driven pet sheet

Hard-won rules from iterating this pet through many generations (particle
clouds → SDF blobs → rigged SPH). They apply to any procedural/animated
spritesheet work, not just this pet.

## The grid

- 1536x1872 is ambiguous between 9 rows x 208 px and 11 rows x 170 px. A
  wrong row-slice never errors — it just strobes misaligned crops. Decide the
  grid up front and verify with the `_pet_state_rows` /
  `_pet_row_frame_counts` probe. Ship only the 208 grid.
- When style-cloning an existing sheet, measure its content box against the
  208 rows — reading it as 170 invents phantom margins and edge-touching
  content.

## Loops and state machines

- Hosts play each row's frames over ~1.1 s and reset to frame 0 on every
  state change. Short states (idle/wave/jump/failed) must start AND end on
  the neutral pose; held states (run/waiting/working) loop inside their own
  pose.
- Physics/sim-driven rows: prime the simulation for a full loop before
  capturing frames, or the loop seam pops.
- In a multi-frame row grid, only column 0 may reset the simulation;
  rendering a later column standalone silently desyncs the whole row.

## Fluid / SPH pitfalls

- Force-based "shape memory" sags (equilibrium offset = gravity·dt/stiff).
  Use position projection for pose targets; let the fluid lag them — the lag
  is what reads as life.
- Never clamp many particle targets below the floor: they pack into a sheet,
  the solver explodes to NaN, and the row renders invisible. Let under-floor
  targets go loose and sink the root instead — "rise out of the pool" beats
  "reform from a puddle".
- Blur the splatted density field ([1,2,1] is enough) or the surface reads
  as gravel.
- Thickness along the view/refraction ray drives colour (thin = glow, thick
  = deep body colour). That gradient is what reads as "liquid" at 63 px.
- Sparse particle counts never survive contact with reality: several thousand
  per cell at generous point sizes, or don't call it a particle look.

## WebGL bake pitfalls (cost a full black-sheet round each)

- `getContext('webgl', {alpha: true, preserveDrawingBuffer: true})` is
  mandatory; without `preserveDrawingBuffer` every `toDataURL()` is blank.
- Per-vertex attribute floats must fit within the buffer stride — one vec4
  reading past the last vertex makes ANGLE reject the draw
  (`gl.getError()==1282`) and you get a pitch-black sheet with no message.
- Attribute locations are global state: with two shader programs, disable
  the extra locations during the other pass (and re-enable after) or bind
  later programs' attributes to low locations before linking.
- Always smoke-test ONE cell with a `gl.readPixels` lit-pixel count > 0
  before rendering all 72 frames.
- GLSL compile errors kill the page script silently — extract the shader and
  compile it standalone to read the info log.
- Debug order for a black canvas: clear-to-red probe → constant-attribute
  draw → enable one buffer attribute at a time → data sanity.

## 2D rig / ink pitfalls

- Fix a sign convention and write it down: e.g. with 0°=down and +angle
  swinging toward +x, left limbs need negated outward angles versus the
  right side — copying right-side signs mirrors limbs into one column.
- Ink and fill EACH part in z-order; inking the whole silhouette first, then
  filling, merges adjacent same-colour parts (arms onto torso).
- Hair never below the brow line; occluders (horns, headbands) drawn last or
  they read as facial hair.
- Draw at 2x supersampled, LANCZOS down.

## QA

- Vision-QA per row: upscale one frame, ask a blunt element-by-element
  critique (what reads / what mushes / worst flaw), fix the master renderer,
  re-render. 2–3 rounds catch the real defects.
- Composite over magenta (sheet work) and over a near-black desktop texture
  (glow work) before shipping; additive glow is invisible over white, and a
  192 px grid of small points looks sparse at full size but solid at 63 px.
- Keep the shipped sheet transparent RGBA; composite for review, never ship
  the composite.
- Lossless discipline: re-save WEBP with `lossless=True` and diff the
  round-trip; any lossy pass shifts colours.
- Zeroing RGB under transparent pixels: filter `alpha == 0` only — zeroing
  all RGB turns the sheet into a black silhouette.
