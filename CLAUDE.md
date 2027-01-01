# diomano

Browser 1v1 god game on a cubed-sphere planet: a Rust simulation, compiled to WebAssembly, behind a
Three.js client. `README.md` has the layout and the controls.

## Which document decides

1. `docs/HANDOFF.md` is the specification. Its status line ("greenfield") and its phase list are from
   the start of the project; the pillars (§1), the material rules and §10 (determinism) hold.
2. `docs/specs/*.md` carry the implementation contract and the measured values. Read the one for the
   area you change, and update it when behaviour or a measured value changes.
3. `PLAN.md` records what was done, the open points (`- [ ]`, `## Next`) and, under "Conflicts and
   decisions needing a human", the questions only the owner answers. Add to that list instead of
   deciding silently.

A comment like "§4.4" points into `docs/HANDOFF.md`.

## Commands

The recipes are in the `justfile`; CI runs the same ones. Without `just` installed, copy the
commands of the recipe.

```sh
just check            # tests, clippy, rustfmt, biome, tsc, import cycles: before every commit
just build-web        # wasm, then the client into web/dist
just verify           # native replay of fixtures/session.log against its hashes
just verify-cross     # the same log in headless Chromium: after any change to diomano-sim
just verify-match 00  # one of the ten 20,000-tick matches, native and browser
just verify-boot      # the built client starts
just verify-input     # mouse and keyboard, minutes on a software renderer
just verify-ux        # settings, lesson, touch, gamepad
just verify-lockstep  # two simulations over a lossy link
just sweep            # match lengths and winners, after a balance change
```

`just check` does not open the client. A change under `web/src` also needs `verify-boot`, and a
change to input, cards or the HUD `verify-input` or `verify-ux`; CI runs only `verify-boot` of these.

## Hard rules

- **Native and browser stay bit-identical**, because lockstep multiplayer rests on it. No floats in
  simulation state (the mesher is the one contained exception, `docs/specs/determinism.md`), no
  `HashMap`, no sort without a total order, no clock, one seeded PRNG that only a tick advances.
  Everything that affects the simulation goes into `state_hash` and `zeroed()`.
- **A fixture hash that moves means the change is wrong**, until the change was meant to alter the
  game. `just record` and `just record-corpus` are a decision: ask the owner first, use a commit of
  its own and name the rule that changed. A refactoring, an optimization or a client change moves none.
- **`diomano-sim` knows nothing about wasm, the browser or Three.js** and has no dependencies.
  `diomano-wasm` only exports functions and pointers and links no allocator: growing memory would
  detach every typed-array view on the TypeScript side.
- **The client only reads the simulation** and changes it through commands. What the opponent did
  comes from the verb-event ring, not from guesses.
- **Matter is conserved and the player never orders an attack** (pillars 3 and 4).
- No `#[allow]`, `@ts-ignore` or biome ignore to get a check green, and no skipped or weakened test.
- Assets are CC0 or made here, with their origin in `docs/ASSETS.md`.
- Cloudflare's git integration is the only thing that deploys (`wrangler.jsonc`). A push to `main` is
  a release. Do not add a second deploy path or a Durable Object: §6.6 has a budget rule to design first.

## Conventions

- Code, comments, docs and commit messages are English; every text a player sees is German.
- Commit subjects say what now behaves differently; the body says why it was wrong and how it was
  checked.
- A performance claim needs numbers from before and after on the same machine.

## Gotchas

- **`web/src/main.ts` is the page's entry and must not import three.js at runtime.** Renderer modules
  take `Sim` from it with `import type`; a plain import pulls three.js in front of the title card or
  closes a cycle, and a cycle can stop the bundle from starting while `tsc` stays green.
- **The world restarts in place** (`dio_init`, no reload). Every module that keeps a tick, a slot or
  a particle needs a `reset()` that `restart` in `game.ts` calls.
- **A push is a request.** The simulation may refuse a command; the client learns it only because the
  matching verb event does not arrive (`pendingCasts` in `game.ts`).
- **The struct offsets in `main.ts` mirror `#[repr(C)]` structs in `world.rs`.** `assertLayout`
  checks only their sizes, so a reordered field shows up as wrong values, not as an error.
- **The 8-byte command format exists twice** (`world.rs` and `web/src/netcode/frame.ts`), pinned to the same
  test vectors. Change both or neither.
- **The wasm flags exist twice** (`justfile` and `scripts/cloudflare-build.sh`).
- The browser tools take `DIOMANO_CHROMIUM` or `/opt/pw-browsers/chromium`, else Playwright's own.
- The perf numbers of a cloud machine or a CI runner say nothing about the target (an office machine
  with integrated graphics). Frame rates on real hardware, a real phone and a real gamepad are
  untested; do not claim otherwise.
