# diomano

> `dio` + `mano` — the god and the hand, which is the entire interface.
> Reads Italian rather than Spanish; deliberate, not a typo.

Browser-based 1v1 god game on a spherical planet. Indirect control only: the
player reshapes terrain and the population acts autonomously, including fighting
the opposing population on contact.

`docs/HANDOFF.md` is the specification. `docs/specs/*.md` split it by area and
carry the values that have since been measured. `PLAN.md` says where the work is.

## Quick start

```sh
just check          # cargo test + clippy + biome + tsc + import cycles, zero warnings
just dev            # build the wasm, serve the client on :5173
just verify-boot    # the built client, loaded in a real browser — does it start?
just verify-cross   # native vs headless browser determinism — the important one
just perf           # per-pass ms breakdown against the 12 ms budget
just sweep          # match length and outcome against the scripted opponent
just depth          # every opponent level and style against every other
just play           # one whole match in the built client, title card to end card
```

Requires `rustup` (with the `wasm32-unknown-unknown` target), `bun`, `just` and
`node`. `bun install` in `web/` brings the rest, including `wasm-opt`.

## Layout

```
crates/diomano-sim/    the entire simulation. no_std, integer-only, no dependencies
crates/diomano-wasm/   thin extern "C" shell. exports and pointer getters only
crates/diomano-cli/    native replay verifier and perf harness
web/                   Three.js renderer, camera, hand, power menu, audio
models/                Forma and Hullyeah sources for the buildings and boulders (`just models`)
fixtures/              a recorded session and the hashes it must produce
```

`diomano-sim` knows nothing about WebAssembly, the browser or Three.js. It
compiles to `wasm32-unknown-unknown` behind the shell and to a native binary for
the verifier, **from the same source**. That split is the only reason
determinism is verifiable rather than merely intended, so it must not be
collapsed.

## Controls

The hand is the interface — cursor, matter carrier and mana
indicator in one. It visibly fills as you dig and empties as you build, because
material is conserved and a full hand cannot dig. Powers are cast from a
transient radial menu on `Space` or a middle click.

**The pointer aims, a held button acts.** Left builds, right digs, and how long
you hold decides how much. Raise/lower used to be a left-drag, where vertical
travel decided how much and the pointer decided where — both at once, so a hill
came out a ridge; then it was `R` / `F` only, with the magnet on the left
button. The magnet now sits in the power menu with the other powers, and the
two buttons belong to the one verb that is 90% of the game.

| Input | Verb |
|---|---|
| left button (hold) | raise land under the hand |
| right button (hold) | lower it; over water / lava the empty hand takes that instead of earth |
| `Space` or middle click | open the power menu: magnet, earthquake, swamp, volcano, flood, champion, armageddon |
| `W` `A` `S` `D`, arrows, or middle drag | orbit the planet |
| the wheel, or `Q` / `E` | closer / further |
| `R` / `F` | raise / lower without the mouse |
| shift | thrown: a wider footprint at the impact point |
| `B` | brush size: normal → increased → extreme |
| `+` `=` `-` `M` | louder / quieter / mute |
| `H` / `G` | look at your people / at the opponent |
| `P` | pause and settings; `P` or `Esc` resumes |
| `F1` or `?` | show or hide the full control list |

Those are the defaults; the settings card (title and pause) moves them. It also
holds the picture quality, less motion, and clearer team colours.

**Touch:** one finger turns the planet, two zoom, a tap places the hand, and the
buttons at the bottom do the work. **Gamepad:** sticks turn and zoom, `RT` / `LT`
raise and lower, `A` opens the powers, `Y` / `X` visit your people and the
opponent, Start pauses.

Alt and ctrl are not modifiers: with verbs on letter keys, `Ctrl+R` would be an
extreme raise *and* a page reload.

The title card picks the opponent: **Leicht**, **Normal** or **Schwer**
(`?level=easy|normal|hard`). A match is three waves, five minutes apart; each
peak counts the habitable land under your influence, the last one counts double,
and the panel shows what both sides would score right now. The planet hatches
the land the next peak will drown. `docs/specs/depth.md` has the numbers.

The two peoples do **not** start connected by land. After each wave the ebb
bares a reef between them, and armies can cross until the next wave takes it.

## What is not here

No network play. Phase 7 is half built: lockstep and command frames exist and
run over a loopback `Transport` (`web/src/netcode`, `just verify-lockstep`), but
there is no WebRTC, no signalling and no Durable Objects. The simulation already advances by
`tick(commands: &[Command])` and nothing else, so netcode is later a transport
concern — and `just verify-cross` is the evidence that it will be worth starting.

`PLAN.md` lists everything else that is missing, and the seven places where the
specification needed a decision. `docs/balance-research.md` records what the
originals can and cannot tell us — the short version being that the numbers were
never published, so every `[START]` has to be playtested rather than sourced.

## Licence

MIT. Shaders, geometry and audio are procedural; the buildings and boulders are
authored in `models/` and built with Forma and Hullyeah (https://wrong.systems),
which are build tools and do not ship; the only third-party assets
are five CC0 surface textures from ambientCG (public domain, no attribution
required) — provenance in `docs/ASSETS.md`, per HANDOFF §7.5's "CC0 only"
clause.
