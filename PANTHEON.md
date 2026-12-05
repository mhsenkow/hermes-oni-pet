# Pantheon expansion

There are now 21 deity, mythic and guardian themes. Select one in the pet's right-click
menu. The choice persists across launches. Each has its own head geometry, clothing, palette,
props and gateway, and uses the existing particle body, skeleton and reactions.

| Theme ID | Visual design | Gateway |
| --- | --- | --- |
| `poseidon` | Muscular sea god, sea-green beard, water-plant crown, three-pronged trident | Fluted pale columns, shells, wave crest and tidal pool |
| `cernunnos` | Stag antlers, dark curls, bronze torc, woodland cloth and leather | Rooted grove arch with foliage and a suspended torc |
| `amaterasu` | Long dark hair, solar aureole, ivory upper robe and red skirt | Cedar gateway with a bronze-framed silver mirror |
| `shiva` | Ash-blue skin, piled matted locks, crescent moon, forehead marks, serpent and trishula | Snow-touched stone arch, stream and small hourglass drum |
| `freyja` | Golden braids, amber-coloured necklace, teal dress and feather mantle | Timber hall entrance, bird ornament and two seated cats |
| `quetzalcoatl` | Humanoid fantasy interpretation with a green feather fan, turquoise collar and feather mantle | Stepped stone plinths, turquoise serpent columns and feather crest |
| `ganesha` | Elephant head, curled trunk, one broken tusk, broad ears, rounded strong build and four arms | Lotus doorway and a small mouse at its foot |
| `isis` | Linen robe, throne-sign crown, dark wig, broad collar and layered blue-and-gold wings | Papyrus columns and reeds |
| `wukong` | Sun Wukong: monkey ears and muzzle, fur crest, gold circlet, armour, long staff and curling tail | Cloud-topped mountain arch |
| `odin` | One closed eye socket, grey beard, broad hat, blue cloak and spear | Timber hall with two ravens |
| `inanna` | Tiered horned crown, eight-pointed star, dark curls and tiered violet robe | Lapis-coloured brickwork, star ornaments and lions |
| `shango` | Red headwrap, double axe, red-and-white beads and a muscular build | Carved timber thunder court with a double-axe crest |

The gateways, palettes, clothing cuts and compact proportions are original fantasy designs.
They are not reconstructions of historical shrines or definitive depictions of living religious
traditions. The woodland guardian remains its own existing theme, not an invented Anishinaabe deity.

## Attribute references

- **Poseidon:** the Getty's [statuette of Neptune/Poseidon](https://www.getty.edu/art/collection/object/10405X)
  identifies the trident, unkempt hair and water-plant crown. The shell-and-wave gateway is our design.
- **Cernunnos:** the National Museum of Denmark's [Gundestrup imagery](https://en.natmus.dk/historical-knowledge/denmark/prehistoric-period-until-1050-ad/the-early-iron-age/the-gundestrup-cauldron/the-pictures-on-the-gundestrup-cauldron/)
  is the visual reference for the antlered figure. Identifying that figure specifically as Cernunnos
  is an interpretation, not a certainty asserted by this theme. Lugh retains his separate existing design.
- **Amaterasu:** the Getty's [iconography record](https://www.getty.edu/cona/CONAIconographyRecord.aspx?iconid=901002533)
  records her association with the sun and the mirror in the cave story. The radiating aureole is a visual adaptation.
- **Shiva:** [the Walters' Shiva](https://art.thewalters.org/object/54.2648/) describes matted hair
  and the crescent moon; the University of Missouri's [Shiva iconography](https://maa.missouri.edu/education/museum-in-30-objects/shiva-bhairava)
  discusses the third eye, neck serpent, trishula and damaru. This is a stylized two-armed representation.
- **Freyja:** the Swedish History Museum's [Freyja article](https://historiska.se/en/explore-history/history-hub/freyja-goddess-of-fertility-and-war/)
  informs the necklace, cats and falcon associations. The amber colour and hall design are artistic choices.
- **Quetzalcoatl:** the Vatican Museums' [feathered serpent](https://www.museivaticani.va/content/museivaticani/en/collezioni/musei/museo-etnologico/collezione/quetzalcoatl.html)
  informs the serpent/feather combination. The avatar is our humanoid adaptation; the gate carries the serpent silhouette.
- **Ganesha:** the Met's [Four-Armed Ganesha Dancing](https://www.metmuseum.org/art/collection/search/38584)
  and Cleveland's [Ganesha](https://www.clevelandart.org/art/1970.62) inform the elephant head, four arms,
  axe, beads and broken tusk. The raised extra hands, compact proportions and lotus lintel are adaptations.
- **Isis:** the Met's [Isis statuette](https://www.metmuseum.org/art/collection/search/570700),
  [winged goddess](https://www.metmuseum.org/art/collection/search/552609) and
  [Dendur decoration](https://www.metmuseum.org/ja/essays/temple-of-dendur-cult-and-decoration)
  inform the Egyptian iconography. The winged object is catalogued as possibly Nut or Isis;
  the avatar's crown uses Isis's throne sign. The blue-and-gold feather pattern is our design.
- **Sun Wukong:** the Horniman's [Monkey King painting](https://www.horniman.ac.uk/object/2004.264/)
  identifies the character from Journey to the West and depicts his staff. This is a mythic literary
  hero in the catalogue, with an original armour and cloud-mountain treatment.
- **Odin:** the Swedish History Museum's [Odin](https://historiska.se/en/explore-history/history-hub/odin-leader-of-the-gods/)
  informs the missing eye and ravens. The cloak, hat and hall are a stylized wanderer interpretation.
- **Inanna:** the Met's [Mesopotamian deities](https://www.metmuseum.org/essays/mesopotamian-deities)
  informs the Inanna/Ishtar identification and star, lion and jewellery associations. The brick gate
  is a fantasy setting, not a reconstruction of the Ishtar Gate or a claim about a particular temple.
- **Shango:** the Met's [Sango staff](https://www.metmuseum.org/art/collection/search/314326)
  informs the double axe and carved wood. This Yoruba orisha has a specific theme, rather than a
  generic pan-African visual mixture. Garment shapes and the court are original interpretations.

## Hermes controls

Use the live renderer API in the Hermes window (`window.__dyadPetLive`, `v4.5`):

```js
__dyadPetLive.capabilities()          // full discovery catalog: 21 themes, 9 morphs, 10 faces + 16 skull traits, 8 FX modes, 7 constructs, actions
__dyadPetLive.themes()                // fresh array of { name, label, title }
__dyadPetLive.theme('cernunnos')      // true when accepted (persisted in dyad.petTheme.v1)
__dyadPetLive.theme()                 // current theme name
__dyadPetLive.morphs()                // fresh array of 9 body/god morphs (default, sungod, seraph, raijin, goddess, himbo, human, anatomy, minion)
__dyadPetLive.morph('sungod')         // switch body morph archetype (persisted in dyad.petMorph.v1)
__dyadPetLive.faces()                 // fresh array of 10 face modes (stock, skull, hero, muse, sage, vanguard, artisan, sovereign, fae, warrior)
__dyadPetLive.face('skull')           // enable 3D osteological skull, orbital sockets, 3D eyeballs, nose & lips on ANY of the 21 gods
__dyadPetLive.face('muse')            // switch to a curated 3D living human/fae archetype (persisted in dyad.petFace.v1)
__dyadPetLive.newSoul(seed)           // synthesize an infinite unique living 3D character genome (osteology + melanin/hair/iris genetics)
__dyadPetLive.breedFace('hero','muse',0.5) // smoothly cross-breed any two faces or custom genomes
__dyadPetLive.fxModes()               // fresh array of 8 3D Navier-Stokes fluid modes (off, sacred, fire, spirit, plasma, storm, ash, frost)
__dyadPetLive.fx('sacred')            // enable cultural auto multiphysics for all 21 gods & gates (persisted in dyad.petFx.v1)
__dyadPetLive.shock(1.25)             // fire 3D radial fluid shockwave burst
__dyadPetLive.constructs()            // fresh array of 7 hand-held constructs (off, auto, planet, plasma, blackhole, crystal, star)
__dyadPetLive.construct('planet')     // summon 4-stage evolving hand-held construct (persisted in dyad.petConstruct.v1)
__dyadPetLive.constructStage(0.75)    // jump construct evolution stage (0..1)
__dyadPetLive.detonate()              // trigger supernova detonation + 18 tumbling rigid-body debris chunks
__dyadPetLive.showReel(true)          // start/stop choreographed 15-beat desktop Show Reel (restores state on stop)
__dyadPetLive.finish()                // saved Sculpted finish preference
__dyadPetLive.finish(true)            // apply anatomical and physical finish to active renderers
__dyadPetLive.finish(false)           // stock surface and sculpt defaults
__dyadPetLive.params({fEnhance:true}) // direct parameter patch on active renderers
__dyadPetLive.resetParams()           // restore engine defaults, palette, FX, construct, morph & face
__dyadPetLive.status()                // renderer health, frame time, active FX/construct/morph/face/reel state
```

Unknown names return `false` and leave the saved selection unchanged, including JavaScript prototype
property names. Changing a theme or power is explicit; the Show Reel is opt-in, stoppable, and
restores the user's pre-reel preferences when stopped.

## Implementation and review

The second expansion incorporates Gemini's `engine-workbench` branch (through `401516e`), including
the Loom workbench, optional articulated fingers/toes, sculpting controls, continuous skeleton
proportions, material modes and lighting. The default oni program and baked fallback remain
pixel-identical. The tuned renderer is selected only when controls differ from their defaults.

New theme attachments share the morphing body's bind-space transforms. Bounds and robe panels
use those transforms too, so wings, tails, headpieces and held attributes stay attached as the
skeleton changes. Ganesha's extra shoulder/elbow/wrist chains are chest-bound procedural geometry;
they are not two additional independently simulated particle arms. The existing particle topology
and primary skeleton remain intact. Extra anatomy fades with its parent during fluid reactions.
Wings and tail have small sine-based secondary motion; the main pose remains dominant. Held
weapons yield to reaction props. Complete non-humanoid topology changes remain future work.

The right-click grid and `themes()` include all 21 forms. The Loom reads the engine catalogue
directly. Theme selection persists; live `params()` controls currently apply to active renderers
only. The earlier evolution/unlock/showreel implementation remains in the rollback archive and
has not been silently reactivated by this merge.

## Sculpted finish

The refinement pass adds no forms. The same 21 figures receive a shared finish through the
right-click **Sculpted finish** control. It starts enabled in the live adapter, persists in
`dyad.petPhysical.v1`, survives renderer recreation and worker fallback, and synchronizes between
windows. `status()[i].physical` reports what each renderer actually applied. The engine and sprite
baker retain stock defaults; `fPhysical` and `fEnhance` opt into the live finish. Resetting parameters
also turns the saved finish off. A delayed gate response cannot overwrite a newer finish choice.

- Broader, shallower chest masses; a continuous ribcage-to-waist transition; longer arm and leg
  muscle shapes; smoother shoulder joins. Existing body identities and garment cuts remain.
- Reduced independent muscle jiggle, retaining the existing particle reactions and spring-driven
  secondary motion. This changes tissue response coefficients, not the SPH solver.
- GGX specular, Schlick Fresnel and Smith masking for the skin/metal finish; soft wrapped-light
  tissue scattering and restrained cloth sheen. Scattering is an approximation, not a volumetric
  skin simulation. The Oni retains a blend of its liquid appearance on bound skin and its original
  free-fluid appearance.
- Continuous eyelid closure, shaded sclera and light-responsive corneal highlights for human
  theme eyes. Species-specific eyes and the Oni's anime identity remain intentional.
- Separate foot contact shadows that soften and fade as each foot lifts. These are analytic
  contact approximations, not a new shadow-map or global-illumination system.

The implementation is isolated in `refinePhysicalAnatomy()` and `buildPhysicalFS()`, with small
parameter, bounds and live-adapter hooks. It builds on the reviewed Gemini engine through
`401516e`; it does not modify or merge Gemini's separate `191a764` fire/smoke/multiphysics work.

The choice to refine the implicit surfaces follows the current engine's editable geometry and
particle architecture. The original [3D Gaussian Splatting](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/)
method reconstructs captured appearance from multiple views; adopting that pipeline would not by
itself fix these procedural muscle joins or supply a controllable anatomical rig. The material
direction is informed by [Disney's physically based shading work](https://www.disneyanimation.com/publications/physically-based-shading-at-disney/),
without claiming to implement the full Disney BRDF. Captured splats could be explored later for
environments or reference assets independently of this body renderer.

The menu still uses three columns, constrains itself to the viewport, and keeps full names in
tooltips when a narrow window requires truncation. `aria-pressed` reflects the selected theme.

Run the repository gate with `/usr/bin/python3 install.py test`. It exercises all themes and poses,
menu selection and persistence, cached gate refresh, renderer lifecycle and the oni pixel baseline.
Installation follows the approval and merge process in `AGENTS.md`.

## How the current pieces fit together

- **Hermes desktop:** the application owns the floating window, position, scale, pointer routing
  and the IPC mirror from the main window to the desktop pet. The avatar repository replaces the
  marked sprite's drawing; it does not replace that application state or React's nodes.
- **Live adapter:** `live14.js` owns the theme menu, saved theme choice, worker/inline rendering
  and gate cache. Hermes discovers the same 21 identifiers the user can choose from the menu.
- **Engine:** `engine14.js` owns particle reactions, body shapes, skeleton proportions,
  procedural surfaces, palettes, accessories and gateway geometry. The stock Oni has a separate
  unchanged shader path; detailed sculpting uses the optional tuned path.
- **Loom:** `tuner.html` is Gemini's local authoring workbench. It supplies presets, continuous
  morph previews, undo/redo, locks, camera/material controls and exportable settings. It reads
  the engine catalogue, so the new themes require no second manual list there. Randomizers are
  explicit authoring buttons; no random theme evolution is introduced into the desktop pet.
- **Remaining boundary:** authoring a form and making it a persistent, manually unlocked desktop
  form are separate operations today. A shared persistent form catalogue and a stoppable ordered
  showreel would be the next integration step. The old rollback archive is a reference, not an
  active dependency.
