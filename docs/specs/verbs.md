# Verbs, powers and the map manifest

Split from `docs/HANDOFF.md` §5 and §8 (Phase 0). Implemented by
`crates/diomano-sim/src/{powers,tide}.rs` and `web/src/{hand,radial}.ts`.

---

## Always available

| Verb | Cost | Notes |
|---|---|---|
| Raise / lower land | free | Where ~90% of playtime goes. Left / right button (or `R` / `F`) under the hand, no menu entry. |
| Papal magnet | cheap | Place a flag; population walks toward it. The *only* command in the game. First walker to reach it becomes leader; if the leader dies the magnet drops there. |
| Armageddon | very expensive | Immediately triggers the final tide wave at maximum strength. Stalemate breaker. Deliberately awkward to invoke. |

## Map-gated powers

- **Earthquake** — lowers and dents terrain, with an alternating sign so the
  result is *broken* ground rather than a smooth bowl. Plateaus are what
  settlements need and this destroys them. Nominally a weapon, in practice the
  repair tool for volcano damage, and the only build tool at all on maps where
  raise/lower is disabled. It is the one verb that moves earth without
  conserving it; the mana cost is what pays for that.
- **Swamp** — created on flat ground; swallows walkers that enter. Flat means
  the height of the cell aimed at: only that plateau inside the brush turns,
  never a home platform. It is passable, so armies march into it, and every
  walker that does sinks — either side's, a champion's too. By default the
  cell that took one is ground again; `bottomless = true` keeps it. Raising or
  lowering a swamp cell buries or digs it out. Until then nobody builds on it
  and it scores for nobody.
- **Volcano** — opens a lava vent. Its real function is generative. Do not
  balance it as damage.
- **Flood** — raises global sea level one terrace. **Damages both players**, and
  there is deliberately no per-player sea level for it to be aimed with.
- **Champion** — see `combat.md`.

## Modifiers

Multiply the verb set without adding verbs:

- **Thrown vs. poured** — thrown: large radius at the impact point. Poured:
  small radius directly under the hand.
- **Increased / extreme** — same verb scaled, at proportionally higher cost.
  **Not implemented:** `powers.rs` charges the flat `power_cost` whatever the
  modifier; only the radius scales. Charging for it moves the state hash and
  every measured balance table, so it waits for a decision.
- **One-shot pickups** — free single-use powers lying on the terrain.

  They spawn on ground **nobody holds** (`influence == 0`), every 900 ticks, up
  to four at a time, and grant one free use of a power the map actually enables.
  Raise/lower is excluded: it is already free, so a charge for it would be no
  reward at all.

  Neutral ground is the whole mechanic. Walkers do not leave their own influence
  without a magnet (§4.5), so collecting one costs a deliberate magnet
  placement — the only command in the game. That is what makes a pickup a
  *contested* object rather than a race won by whoever happens to be nearest.

  A charge is spent before mana is consulted, and spending it on a power you
  could have afforded anyway is the player's business: choosing which to spend
  it on is the interesting decision, and picking automatically would take that
  decision away.

## Map manifest

The map is the ruleset, not just geometry. Pure configuration, no runtime state,
therefore trivially deterministic. Parsed by `powers::parse_manifest` — a
hand-written subset of TOML, because the simulation crate takes no dependencies
and `serde` is explicitly out.

```toml
[world]
n = 64                       # must equal the compiled N — see world.md
seed = 0x5EED
terrain = "archipelago"      # archipelago | pangaea | volcano

[mode]
kind = "conquest"
waves = 3                    # measured: three waves, five minutes apart
score = "per_wave"

[mode.tide]
telegraph_ticks = 900        # 30 s visible warning
impact_ticks    = 600        # 20 s surge and recede
recovery_ticks  = 7500       # 250 s calm to rebuild
lull_ticks      = 2700       # 90 s before the first telegraph
escalation      = 134        # percent per wave, integer
strength        = 60         # first wave's peak, in height units: 60 / 80 / 107

[powers.earthquake]
enabled = true
cost = 120

[powers.swamp]
enabled = true               # withheld until PLAN.md step 26; see depth.md
bottomless = false           # true: a swamp cell takes every walker, not one

[powers.raise_lower]
enabled = true               # false makes earthquake the only build tool

[ai]
enabled = false              # scripted opponent; this run only
player = 1
```

Errors carry a line number. An unknown key is an error, not a shrug: a manifest
with a typo that silently does nothing is worse than one that refuses to load.

**Phase 6 DoD, asserted:** `powers::a_disabled_power_is_inert` fires a swamp
command with the power disabled and asserts the world does not change, then
enables it and asserts the same command works. Disabling a power in the manifest
removes it from the game with no code change.

An unaffordable power does nothing *and costs nothing*
(`a_power_you_cannot_afford_does_nothing_and_costs_nothing`) — the cost check
and the effect are in the same place, so they cannot drift apart.

## Input: the hand

**No HUD.** The god has no body, only a hand — cursor, matter carrier and
influence indicator in one. Mana, held matter and influence reach are all
communicated diegetically:

- **Held matter** is the visible volume inside the hand, which fills as you dig
  and empties as you build. That is the matter budget of pillar 4, shown as a
  volume rather than as a number.
- **Mana** is the hand's glow.
- **Brush footprint** is a ring on the ground, so you can see what a drag will
  touch before it touches it.
- **Carried material** is the fill's colour: earth, water or lava. While the
  hand is empty the colour is a *preview* — what `F` would take from the cell
  under the hand (`dio_material_under`), so the ring turns blue over the sea
  before anything is pressed.

- **What a raise would do** is drawn before it is done (`web/src/preview.ts`):
  the plateau above the next wave as a ghost over the brush, and one line with
  the share of a hand of earth it takes. It follows the fill rule of
  `World::deform`; what it leaves out is the ground settling afterwards.
- **The hand fades close in**, where it is larger on screen than its work.

### Controls

The keys below are the defaults. `web/src/bindings.ts` maps keys to *actions*,
the settings card moves them, and everything that names a key to the player reads
the name there. Moving a key onto a taken one swaps the two.

| Input | Verb |
|---|---|
| left button (hold), or `R` | raise land under the hand |
| right button (hold), or `F` | lower it; over water / lava the empty hand takes that instead of earth |
| `Space`, or middle click (no drag) | open the radial power menu |
| menu slice | magnet · earthquake · swamp · volcano · flood · champion · armageddon |
| shift | thrown |
| `B` | cycle the brush: normal → increased → extreme |
| `W A S D` / arrows, middle drag | orbit |
| wheel, `Q` / `E` | zoom |
| `H` / `G`, or a signpost at the screen edge | to your people / to the opponent |
| `1` to `7` in the menu | choose a slice |
| `P` | pause, with the settings |
| `Esc` | close the menu |
| `+` `=` `-` `M`, `F1` / `?` | volume, the control list |

**Fingers** (`web/src/touch.ts`): one turns the planet, two zoom, a tap puts the
hand down, and buttons at the bottom raise, lower, open the powers and change the
brush. Work is on buttons because a finger held on the ground hides the cell it
works. In the menu the first tap explains a slice and the second casts it.
*Thrown* has no touch or gamepad input yet.

**Gamepad** (`web/src/gamepad.ts`, standard mapping): the hand stays mid-screen and
the left stick turns the planet under it; right stick zooms, `RT` / `LT` raise and
lower, `A` opens and picks powers, `B` closes or changes the brush, `Y` / `X` go to
your people and the opponent, Start pauses.

Both press the same actions as the keys, through `keys.virtual`.

Raise/lower deliberately has no menu entry — it is the constant verb and must
stay frictionless. Armageddon deliberately has the most friction; it is
irreversible, so its slice demands a second, confirming click.

**Why keys and not a drag.** The left-drag form made vertical travel the amount
*and* the pointer the location, simultaneously. One terrace was 14 screen pixels
against a cell about 20 wide at the default zoom, so three terraces smeared
across two cells: you asked for a hill and got a ridge. It also needed a
5 px / 400 ms test to tell a sculpt from a magnet placement, and that test —
comparing a *residue* of the step accumulator — is what once made nearly every
stroke end by teleporting the population.

With a held button or key the hand works the cell it is pointed at, paced by
the tick (`HOLD_TICKS = 2`, so 15 steps a second): a tap is exactly one terrace,
a hold is a hill, and moving the mouse while holding is the deliberate way to
draw a ridge.

**Why the mouse buttons, and the magnet in the menu** (user request of
2026-12-06: simpler controls). The keys fixed the drag's defect but put the
constant verb on the keyboard and three different jobs on the mouse: left
click the magnet, right click the menu, right drag the camera. Now the two
buttons are the two directions of the one verb, held exactly as `R` / `F` are —
travel still decides nothing. The magnet is a menu slice like every other
power, so no button has to tell a click from a hold, and the orbit moved to
the middle button and the keys it already had. `R` / `F` stay for a trackpad
and for a hand that is on `W A S D` anyway.

Alt and ctrl are no longer modifiers. With verbs on letter keys, `Ctrl+R` would
be an extreme raise and a page reload; `Ctrl+F` an extreme lower and the find
bar. Shift keeps *thrown* (the browser wants nothing with it) and the size
modifiers moved onto `B`, which cycles them — the footprint ring already
previews what they do, so the cycle needs no readout of its own.

### The power menu

*(Replaces the retired gesture alphabet — the spiral-plus-glyph recogniser of
the original §8 — by user decision; `web/src/gestures.ts` and the stroke trail
are gone with it.)*

A right *click* (the same 5 px / 400 ms test the magnet uses on the left
button) opens `web/src/radial.ts`'s ring at the cursor; a right *drag* is still
the orbit. The menu snapshots the cell under the cursor at open time and casts
there — the ring covers that ground, and flood, champion and armageddon ignore
the target in the sim anyway. Slices come from `dio_power_enabled`, show costs
from `dio_power_cost` (both wasm exports, because the manifest can change them
per map), grey out live against `dio_mana` while the world keeps ticking, and
show `dio_free_uses` charges. A slice that cannot be used says why: the mana
missing and how long that takes at the current income, a sea already at its cap,
nobody to make a champion of, a last wave already on its way. Escape, a click on the backdrop or another right
click closes it; the full-screen backdrop swallows every pointer event so a
closing click can never leak through to the hand as a magnet placement.

Selection is entirely client-side; only the resulting `(verb, modifier,
target)` ever enters the command stream — the invariant that made the input
surface swappable in the first place.

## Command wire format

`Command::encode` packs to the 8 bytes of §6.2. The spec lists seven fields
totalling 12 bytes and then says "packed to 8", so a bit layout had to be
chosen:

| bits | field | range |
|---|---|---|
| 0–3 | verb | 16 (11 exist) |
| 4–5 | player | 4 |
| 6–8 | face | 8 (6 exist) |
| 9–14 | modifier | 64 |
| 15–23 | x | 512, so `N` may grow to 512 |
| 24–32 | y | 512 |
| 33–63 | tick | 2.2 years at 30 Hz |

Nothing in the simulation depends on this layout yet — the sim advances by
`tick(commands: &[Command])` and the wire format exists so netcode is later a
transport concern and nothing more.
