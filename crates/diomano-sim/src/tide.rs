//! The tide cycle. HANDOFF §5.5.
//!
//! **The tides are a world property, not the mode.** They are not the boss
//! (pillar 5). They do three jobs: keep habitable land finite so influence stays
//! zero-sum, periodically erase fortifications so entrenchment is never
//! permanent, and — the important one — compress the habitable band until
//! contact between the two peoples is unavoidable rather than optional.
//!
//! # Telegraphing without UI
//!
//! §5.5 requires the wave to be visible before it lands, and §8 forbids a HUD.
//! The telegraph is therefore the sea itself: during the warning phase the
//! global sea level **drops below baseline**, so water visibly draws back off
//! every shore at once. It is the real-world tell, it is legible from any camera
//! angle, and it costs one signed integer.

use crate::world::{
    HAND_CAPACITY, HAND_EARTH, MAX_WAVES, N, PLAYERS, TIDE_CALM, TIDE_DONE, TIDE_IMPACT,
    TIDE_RECOVERY, TIDE_TELEGRAPH, World, idx,
};

/// How far the sea draws back during the telegraph, as a fraction of the wave's
/// peak. `[START]` a third: enough to be unmistakable, not so much that the
/// retreat itself becomes the disaster.
pub const DRAWBACK_NUMERATOR: i32 = 1;
pub const DRAWBACK_DENOMINATOR: i32 = 3;

/// How far the sea falls below its base after a wave, in height units: enough
/// to bare the reef (`settlements::carve_reef`) and little else.
pub const EBB: i16 = 12;
/// Ticks the ebb takes to run out, so the crossing opens in view.
pub const EBB_TICKS: u32 = 300;

/// Whether the sea is out and the reef between the peoples can be crossed.
/// A flood cast lifts the whole sea a terrace and closes it.
#[must_use]
pub fn reef_open(w: &World) -> bool {
    w.cfg.reef != 0 && i32::from(w.sea_level) < i32::from(crate::settlements::REEF_CREST_MIN) - 2
}

/// What a wave is worth. The last counts double and settles a level score
/// (`decide_match`), so two lost waves can still be answered and a match is
/// alive until its final peak.
#[must_use]
pub fn wave_weight(w: &World, wave: u8) -> u32 {
    if w.cfg.waves > 1 && wave.saturating_add(1) == w.cfg.waves { 2 } else { 1 }
}

/// What each god would score if the next peak came now: soil and rock under
/// their influence that stands above it. `None` once no wave is left.
#[must_use]
pub fn forecast(w: &World) -> Option<[u32; PLAYERS]> {
    let line = next_peak_level(w)?;
    let mut held = [0u32; PLAYERS];
    for face in 0..6usize {
        for y in 0..N {
            for x in 0..N {
                let c = idx(face, x, y);
                if w.height[c] <= line || !w.habitable(c) {
                    continue;
                }
                match w.influence[c] {
                    0 => {}
                    v if v > 0 => held[0] += 1,
                    _ => held[1] += 1,
                }
            }
        }
    }
    Some(held)
}

/// Advance the tide by one tick.
pub fn step(w: &mut World) {
    if w.tide.phase == TIDE_DONE {
        w.sea_level = w.sea_base;
        return;
    }
    if w.cfg.waves == 0 {
        w.tide.phase = TIDE_DONE;
        w.sea_level = w.sea_base;
        return;
    }

    if w.tide.strength == 0 {
        w.tide.strength = wave_strength(w, 0);
    }

    let cfg = w.cfg;
    w.tide.timer = w.tide.timer.wrapping_add(1);

    match w.tide.phase {
        TIDE_CALM => {
            w.tide.offset = 0;
            // The opening lull, not a recovery: nothing has happened yet, so
            // there is nothing to recover from. See `MapConfig::lull_ticks`.
            if w.tide.timer >= cfg.lull_ticks {
                enter(w, TIDE_TELEGRAPH);
            }
        }
        TIDE_TELEGRAPH => {
            // Sea level slides down to the drawback depth over the whole warning.
            let peak = i32::from(w.tide.strength);
            let low = -peak * DRAWBACK_NUMERATOR / DRAWBACK_DENOMINATOR;
            let t = w.tide.timer.min(cfg.telegraph_ticks) as i32;
            let span = cfg.telegraph_ticks.max(1) as i32;
            w.tide.offset = (low * t / span) as i16;
            // From the second wave on the sea is already out: hold the ebb
            // until the drawback passes it, or the reef would drown and
            // reappear at the start of every warning.
            if cfg.reef != 0 && w.tide.wave > 0 && waves_scored(w) > 0 {
                w.tide.offset = w.tide.offset.min(-EBB);
            }
            if w.tide.timer >= cfg.telegraph_ticks {
                enter(w, TIDE_IMPACT);
            }
        }
        TIDE_IMPACT => {
            // Up to the peak over the first half, back to baseline over the
            // second. The recede is as much of the mechanic as the surge: it is
            // what hands the land back so it can be fought over again.
            let peak = i32::from(w.tide.strength);
            let low = -peak * DRAWBACK_NUMERATOR / DRAWBACK_DENOMINATOR;
            let span = cfg.impact_ticks.max(2) as i32;
            let half = span / 2;
            let t = w.tide.timer.min(cfg.impact_ticks) as i32;
            w.tide.offset = if t <= half {
                (low + (peak - low) * t / half.max(1)) as i16
            } else {
                (peak - peak * (t - half) / (span - half).max(1)) as i16
            };

            // Score at wave peak (§5.5).
            if t == half && w.tide.scored == 0 {
                w.tide.scored = 1;
                score_wave(w);
            }

            if w.tide.timer >= cfg.impact_ticks {
                enter(w, TIDE_RECOVERY);
            }
        }
        _ => {
            w.tide.offset = if cfg.reef == 0 {
                0
            } else {
                -(i32::from(EBB) * w.tide.timer.min(EBB_TICKS) as i32 / EBB_TICKS as i32) as i16
            };
            // After the last wave there is nothing left to rebuild for, so the
            // match closes on the short lull rather than sitting through a full
            // recovery window with its result already determined.
            let last = w.tide.wave.saturating_add(1) >= cfg.waves;
            if w.tide.timer >= if last { cfg.lull_ticks } else { cfg.recovery_ticks } {
                let next = w.tide.wave.saturating_add(1);
                if next >= cfg.waves {
                    w.tide.phase = TIDE_DONE;
                    w.tide.offset = 0;
                    decide_match(w);
                } else {
                    w.tide.wave = next;
                    w.tide.strength = wave_strength(w, next);
                    w.tide.scored = 0;
                    enter(w, TIDE_TELEGRAPH);
                }
            }
        }
    }

    w.sea_level = w.sea_base.saturating_add(w.tide.offset);
    check_sudden_death(w);
}

/// Waves that actually peaked: armageddon skips some, and skips the ebb too.
fn waves_scored(w: &World) -> usize {
    (0..MAX_WAVES).filter(|&i| w.score[0][i] != 0 || w.score[1][i] != 0).count()
}

fn enter(w: &mut World, phase: u8) {
    w.tide.phase = phase;
    w.tide.timer = 0;
}

/// Wave `i`'s peak, escalating by `escalation` percent per wave (§5.4).
#[must_use]
pub fn wave_strength(w: &World, wave: u8) -> i16 {
    let mut s = i64::from(w.cfg.wave_strength);
    for _ in 0..wave {
        s = s * i64::from(w.cfg.escalation) / 100;
    }
    s.clamp(0, i64::from(i16::MAX) / 2) as i16
}

/// The sea level the *next* wave peak will reach, or `None` once no wave is
/// left to come.
///
/// What the scoring at that peak will drown: every cell with `height` below
/// this is under the pinned ocean when `score_wave` counts. Exact for the
/// ocean pin, blind to lakes and to a flood cast between now and then — it is
/// a forecast, which is all a player (and the opponent) ever gets.
#[must_use]
pub fn next_peak_level(w: &World) -> Option<i16> {
    let strength = match w.tide.phase {
        TIDE_DONE => return None,
        TIDE_CALM | TIDE_TELEGRAPH => {
            if w.tide.strength == 0 {
                wave_strength(w, w.tide.wave)
            } else {
                w.tide.strength
            }
        }
        TIDE_IMPACT if w.tide.scored == 0 => w.tide.strength,
        _ => {
            let next = w.tide.wave.saturating_add(1);
            if next >= w.cfg.waves {
                return None;
            }
            wave_strength(w, next)
        }
    };
    Some(w.sea_base.saturating_add(strength))
}

/// Armageddon: immediately triggers the final tide wave at maximum strength
/// (§5.1). The stalemate breaker, and deliberately awkward to invoke (§8).
///
/// Returns whether it did anything. Once the final wave is under way —
/// natural or summoned — there is nothing left to bring forward. It used to
/// restart the final telegraph every time: a god casting it in the last
/// recovery pushed the end of the match back another fifty seconds per cast,
/// for ever, and the scripted opponent found that loop within a sweep.
pub fn trigger_armageddon(w: &mut World) -> bool {
    let last = w.cfg.waves.saturating_sub(1);
    if w.tide.phase == TIDE_DONE || (w.tide.wave >= last && w.tide.phase != TIDE_CALM) {
        return false;
    }
    w.tide.wave = last;
    w.tide.strength = wave_strength(w, last).saturating_mul(2);
    w.tide.scored = 0;
    enter(w, TIDE_TELEGRAPH);
    true
}

/// Score per wave = habitable cells under own influence, sampled at wave peak.
fn score_wave(w: &mut World) {
    let mut held = [0u32; PLAYERS];
    for face in 0..6usize {
        for y in 0..N {
            for x in 0..N {
                let c = idx(face, x, y);
                if !w.habitable(c) {
                    continue;
                }
                let infl = i32::from(w.influence[c]);
                if infl > 0 {
                    held[0] += 1;
                } else if infl < 0 {
                    held[1] += 1;
                }
            }
        }
    }
    let wave = (w.tide.wave as usize).min(MAX_WAVES - 1);
    for p in 0..PLAYERS {
        w.score[p][wave] = held[p].min(u32::from(u16::MAX)) as u16;
    }
    washed_ashore(w);
}

/// Mana the loser of a wave gets for turning up, and the most it can get.
pub const CONSOLATION_MIN: i32 = 150;
pub const CONSOLATION_MAX: i32 = 600;

/// Mana the sea leaves `player` for losing `wave`, by how far behind they
/// were; 0 if they did not lose it, or if it was the last.
#[must_use]
pub fn consolation(w: &World, player: usize, wave: u8) -> i32 {
    if wave.saturating_add(1) >= w.cfg.waves {
        return 0;
    }
    let row = (wave as usize).min(MAX_WAVES - 1);
    let less = i32::from(w.score[player % PLAYERS][row]);
    let more = i32::from(w.score[(player + 1) % PLAYERS][row]);
    if less >= more {
        return 0;
    }
    CONSOLATION_MIN + (CONSOLATION_MAX - CONSOLATION_MIN) * (more - less) / more
}

/// What the sea leaves the god who lost the wave: earth up to a full hand, and
/// mana by how far behind they were.
///
/// Land pays mana and mana takes land, so whoever led at the first peak led at
/// the last. The gift is a *means* rather than points: it wins nothing by
/// itself, and an idle player gets nothing out of it.
fn washed_ashore(w: &mut World) {
    for p in 0..PLAYERS {
        let mana = consolation(w, p, w.tide.wave);
        if mana == 0 {
            continue;
        }
        w.mana[p] = w.mana[p].saturating_add(mana << 16).min(9_999 << 16);
        let hand = &mut w.hand[p];
        if hand.material == HAND_EARTH || hand.amount == 0 {
            hand.material = HAND_EARTH;
            hand.amount = HAND_CAPACITY;
        }
    }
}

/// Ticks a player may stand with no influence at all before sudden death
/// decides: 90 seconds, long enough to found a settlement from a bare core.
pub const GRACE_TICKS: u32 = 90 * crate::TICK_HZ;

/// Sudden death is only armed once the first wave has scored. Before that
/// there is no standing to cut short — and a match that ends during the
/// opening is a dissolved spawn, never a lost war.
#[must_use]
pub fn sudden_death_armed(w: &World) -> bool {
    waves_landed(w) >= 1
}

/// How many waves have scored so far: the match clock as the sea keeps it.
///
/// The current wave counts from its peak on — `scored` is set there — and
/// stays counted through its recovery and after the tide is done.
#[must_use]
pub fn waves_landed(w: &World) -> u8 {
    let current = w.tide.scored != 0 || w.tide.phase == TIDE_RECOVERY || w.tide.phase == TIDE_DONE;
    w.tide.wave.saturating_add(u8::from(current))
}

/// Sudden death: no influence at all starts a countdown, and the countdown
/// running out loses the match, whatever the score (§5.5,
/// `docs/specs/pacing.md` §3–4). One cell won back resets it.
fn check_sudden_death(w: &mut World) {
    if w.outcome != 0 {
        return;
    }
    // Not accumulated before it is armed, rather than accumulated unwatched —
    // which would fire one second after arming.
    if !sudden_death_armed(w) {
        w.doom = [0; PLAYERS];
        return;
    }
    let mut held = [0u32; PLAYERS];
    for face in 0..6usize {
        for y in 0..N {
            for x in 0..N {
                let infl = i32::from(w.influence[idx(face, x, y)]);
                if infl > 0 {
                    held[0] += 1;
                } else if infl < 0 {
                    held[1] += 1;
                }
            }
        }
    }
    for p in 0..PLAYERS {
        w.doom[p] = if held[p] > 0 { 0 } else { w.doom[p].saturating_add(1) };
    }
    match (w.doom[0] >= GRACE_TICKS, w.doom[1] >= GRACE_TICKS) {
        (true, true) => w.outcome = 3,
        (true, false) => w.outcome = 2,
        (false, true) => w.outcome = 1,
        (false, false) => {}
    }
}

/// Most wave points take the match (§5.5, `wave_weight`); level on points, the
/// god who won the latest wave that anybody won.
///
/// It was the god who held more land over all the peaks. With three waves
/// worth 1, 1 and 2, level on points is exactly the comeback — two lost, the
/// final won — and the land of the two lost ones then took it away again.
fn decide_match(w: &mut World) {
    if w.outcome != 0 {
        return;
    }
    let mut wins = [0u32; PLAYERS];
    let mut latest = [0u32; PLAYERS];
    for wave in 0..(w.cfg.waves as usize).min(MAX_WAVES) {
        let a = w.score[0][wave];
        let b = w.score[1][wave];
        let weight = wave_weight(w, wave as u8);
        if a > b {
            wins[0] += weight;
            latest = [1, 0];
        } else if b > a {
            wins[1] += weight;
            latest = [0, 1];
        }
    }
    let mine = (wins[0], latest[0]);
    let theirs = (wins[1], latest[1]);
    w.outcome = if mine > theirs {
        1
    } else if theirs > mine {
        2
    } else {
        3
    };
}

/// Ticks until the current wave makes landfall, for the renderer's swell.
///
/// Exposed as data rather than drawn as a bar: the renderer turns it into a
/// swell height and a horizon tint, and §8 stays intact.
#[must_use]
pub fn ticks_to_impact(w: &World) -> u32 {
    match w.tide.phase {
        // The opening window is the lull, not a recovery — and the closing one
        // is too, but there is no wave after it, so the number it produces is
        // never read for anything but a sky that is about to stop mattering.
        TIDE_CALM => w.cfg.lull_ticks.saturating_sub(w.tide.timer) + w.cfg.telegraph_ticks,
        TIDE_TELEGRAPH => w.cfg.telegraph_ticks.saturating_sub(w.tide.timer),
        TIDE_IMPACT => 0,
        _ => {
            let last = w.tide.wave.saturating_add(1) >= w.cfg.waves;
            let wait = if last { w.cfg.lull_ticks } else { w.cfg.recovery_ticks };
            wait.saturating_sub(w.tide.timer) + w.cfg.telegraph_ticks
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{MapConfig, TERRAIN_PANGAEA};

    fn tidal_world() -> alloc::boxed::Box<World> {
        let mut cfg = MapConfig::DEFAULT;
        cfg.terrain = TERRAIN_PANGAEA;
        cfg.telegraph_ticks = 30;
        cfg.impact_ticks = 20;
        cfg.recovery_ticks = 40;
        cfg.lull_ticks = 25;
        cfg.waves = 3;
        cfg.wave_strength = 90;
        cfg.escalation = 200;
        let mut w = World::boxed();
        w.init(&cfg);
        w
    }

    #[test]
    fn the_sea_draws_back_before_it_surges() {
        let mut w = tidal_world();
        let mut min_offset = 0i16;
        let mut max_offset = 0i16;
        let mut saw_drawback_before_surge = false;
        for _ in 0..200 {
            step(&mut w);
            min_offset = min_offset.min(w.tide.offset);
            max_offset = max_offset.max(w.tide.offset);
            if min_offset < 0 && max_offset == 0 {
                saw_drawback_before_surge = true;
            }
            if max_offset > 0 {
                break;
            }
        }
        assert!(saw_drawback_before_surge, "the sea surged with no warning");
        assert!(min_offset < 0, "there was no drawback at all");
        assert!(max_offset > 0, "the wave never landed");
    }

    #[test]
    fn the_telegraph_is_long_enough_to_react_to() {
        // Pillar 2: input is loosely coupled to response, so the warning has to
        // be measured in seconds, not frames. The spec's `[START]` is 300 ticks.
        let cfg = MapConfig::DEFAULT;
        assert!(
            cfg.telegraph_ticks >= 150,
            "a {}-tick telegraph is {} s — not enough to reshape anything",
            cfg.telegraph_ticks,
            cfg.telegraph_ticks / 30
        );
    }

    #[test]
    fn waves_escalate_and_the_cycle_completes() {
        let mut w = tidal_world();
        let s0 = wave_strength(&w, 0);
        let s1 = wave_strength(&w, 1);
        let s2 = wave_strength(&w, 2);
        assert!(s1 > s0 && s2 > s1, "waves do not escalate: {s0}, {s1}, {s2}");

        let mut ticks = 0;
        while w.tide.phase != TIDE_DONE && ticks < 100_000 {
            step(&mut w);
            ticks += 1;
        }
        assert_eq!(w.tide.phase, TIDE_DONE, "the tide cycle never finished");
        assert_eq!(w.tide.wave as usize, w.cfg.waves as usize - 1);
        assert_ne!(w.outcome, 0, "the match ended with no result");
    }

    #[test]
    fn sea_level_returns_to_baseline_between_waves() {
        let mut w = tidal_world();
        let mut saw_recovery = false;
        for _ in 0..400 {
            step(&mut w);
            if w.tide.phase == TIDE_RECOVERY {
                assert!((-EBB..=0).contains(&w.tide.offset), "recovery is not calm");
                saw_recovery = true;
            }
        }
        assert!(saw_recovery, "never reached a recovery window");
    }

    #[test]
    fn the_last_wave_counts_double_and_settles_a_level_score() {
        let mut w = tidal_world();
        w.score = [[0; MAX_WAVES]; PLAYERS];
        let set = |w: &mut World, a: [u16; 3], b: [u16; 3]| {
            w.score[0][..3].copy_from_slice(&a);
            w.score[1][..3].copy_from_slice(&b);
            w.outcome = 0;
            decide_match(w);
            w.outcome
        };
        assert_eq!(set(&mut w, [9, 1, 9], [1, 9, 1]), 1);
        // Two lost and the last one won, by however little: the comeback.
        assert_eq!(set(&mut w, [1, 1, 10], [90, 90, 9]), 1);
        assert_eq!(set(&mut w, [90, 90, 9], [1, 1, 10]), 2);
        // Nobody won the last: what came before counts, the later first.
        assert_eq!(set(&mut w, [9, 5, 7], [1, 5, 7]), 1);
        assert_eq!(set(&mut w, [90, 1, 7], [1, 2, 7]), 2);
        assert_eq!(set(&mut w, [5, 5, 5], [5, 5, 5]), 3);
    }

    #[test]
    fn the_reef_opens_after_a_wave_and_the_next_one_closes_it() {
        for terrain in [0, 1, 2] {
            let mut w = World::boxed();
            let mut cfg = MapConfig::DEFAULT;
            cfg.terrain = terrain;
            w.init(&cfg);
            assert!(!reef_open(&w), "the reef is bare before any wave");
            let (mut opened, mut closed) = (false, false);
            for _ in 0..13_000 {
                step(&mut w);
                if reef_open(&w) {
                    // The first drawback bares it for a moment too: a preview.
                    assert!(w.tide.phase != TIDE_CALM);
                    opened = true;
                } else if opened && w.tide.phase == TIDE_IMPACT {
                    closed = true;
                }
            }
            assert!(opened && closed, "terrain {terrain}: opened {opened}, closed {closed}");
        }
    }

    #[test]
    fn the_ebb_joins_the_two_peoples_on_every_terrain() {
        for terrain in [0, 1, 2] {
            for seed in [0x5EED, 1, 77] {
                let mut w = World::boxed();
                w.init(&MapConfig { seed, terrain, ..MapConfig::DEFAULT });
                let before = w.sea_level;
                w.sea_level = -EBB;
                crate::water::apply_sea_level(&mut w, before);
                w.ghost_copy_all();
                let (f, x, y) = crate::settlements::STARTS[1];
                w.magnet[0].active = 1;
                w.magnet[0].face = f as u8;
                w.magnet[0].x = x as u8;
                w.magnet[0].y = y as u8;
                crate::flowfield::rebuild(&mut w);
                let (f, x, y) = crate::settlements::STARTS[0];
                assert!(
                    w.dist[0][idx(f, x, y)] < crate::flowfield::FALLBACK_BASE,
                    "terrain {terrain}, seed {seed}: no way across at low tide"
                );
            }
        }
    }

    #[test]
    fn the_flood_power_moves_the_baseline_and_the_tide_rides_on_top() {
        let mut w = tidal_world();
        w.sea_base = 200;
        for _ in 0..60 {
            step(&mut w);
        }
        assert_eq!(w.sea_level, 200 + w.tide.offset, "tide and flood do not compose");
    }

    #[test]
    fn armageddon_jumps_straight_to_the_final_wave_at_double_strength() {
        let mut w = tidal_world();
        let natural_last = wave_strength(&w, w.cfg.waves - 1);
        assert!(trigger_armageddon(&mut w), "armageddon did nothing");
        assert_eq!(w.tide.phase, TIDE_TELEGRAPH, "armageddon skipped the warning");
        assert_eq!(w.tide.wave, w.cfg.waves - 1);
        assert!(w.tide.strength > natural_last, "armageddon is not the strongest wave");
    }

    #[test]
    fn armageddon_cannot_postpone_the_end_once_the_final_wave_is_under_way() {
        let mut w = tidal_world();
        assert!(trigger_armageddon(&mut w));
        for _ in 0..w.cfg.telegraph_ticks + w.cfg.impact_ticks + 10 {
            step(&mut w);
        }
        assert_eq!(w.tide.phase, TIDE_RECOVERY);
        let before = w.tide;
        assert!(!trigger_armageddon(&mut w), "a second armageddon restarted the final wave");
        assert_eq!(w.tide, before);
    }

    #[test]
    fn a_wave_lands_every_five_minutes() {
        // User decision, superseding the fifteen-minute cadence (and §5.5's
        // 45-second `[START]` before it): a wave every five minutes. The
        // cadence *is* the wave cycle — telegraph, impact, recovery — because
        // the next telegraph begins the moment the last recovery ends.
        let cfg = MapConfig::DEFAULT;
        let cadence = cfg.telegraph_ticks + cfg.impact_ticks + cfg.recovery_ticks;
        assert_eq!(cadence, 5 * 60 * 30, "a wave every {} s, not 300", cadence / 30);
    }

    #[test]
    fn the_lulls_do_not_add_a_dead_quarter_hour_at_each_end() {
        // The whole reason `lull_ticks` exists. Running the opening and closing
        // windows on `recovery_ticks` would put minutes of nothing before the
        // first telegraph and again after the last wave had already decided
        // the match.
        let cfg = MapConfig::DEFAULT;
        assert!(
            cfg.lull_ticks * 2 < cfg.recovery_ticks,
            "a {}-second lull is not short against a {}-second recovery",
            cfg.lull_ticks / 30,
            cfg.recovery_ticks / 30
        );
    }

    #[test]
    fn a_match_is_roughly_the_target_length() {
        // Three waves at the five-minute cadence, plus a lull at each end:
        // §5.5's "roughly 15 minutes".
        let cfg = MapConfig::DEFAULT;
        let per_wave = cfg.telegraph_ticks + cfg.impact_ticks + cfg.recovery_ticks;
        // The last wave closes on a lull rather than a full recovery, so the
        // final recovery is refunded.
        let total = per_wave * u32::from(cfg.waves) - cfg.recovery_ticks + cfg.lull_ticks * 2;
        let minutes = total / 30 / 60;
        assert!(
            (12..=16).contains(&minutes),
            "a full cycle is {minutes} minutes; three waves five minutes apart is ~14"
        );
    }

    /// Player 0 holds every cell, player 1 none, and the first wave has
    /// already scored so sudden death is armed.
    fn one_sided_world() -> alloc::boxed::Box<World> {
        let mut w = tidal_world();
        // The fast tide would end the match inside the window; hold it in the
        // recovery after the first wave instead.
        w.cfg.recovery_ticks = 100_000;
        while !sudden_death_armed(&w) {
            step(&mut w);
        }
        assert_eq!(w.outcome, 0, "the match ended before sudden death was armed");
        w.influence.fill(40);
        w
    }

    #[test]
    fn losing_all_influence_starts_a_countdown_and_not_a_defeat() {
        let mut w = one_sided_world();
        step(&mut w);
        assert_eq!(w.outcome, 0, "a wipe-out ended the match on the spot");
        assert_eq!(w.doom, [0, 1], "the countdown did not start for the player with nothing");
    }

    #[test]
    fn the_countdown_resets_when_ground_is_won_back() {
        let mut w = one_sided_world();
        for _ in 0..GRACE_TICKS - 1 {
            step(&mut w);
        }
        assert_eq!(w.outcome, 0);
        w.influence[idx(5, 1, 1)] = -1;
        step(&mut w);
        assert_eq!(w.doom[1], 0, "one cell won back did not reset the countdown");
        assert_eq!(w.outcome, 0);
    }

    #[test]
    fn the_countdown_ends_the_match_when_it_runs_out() {
        let mut w = one_sided_world();
        let mut ticks = 0;
        while w.outcome == 0 && ticks < GRACE_TICKS * 2 {
            step(&mut w);
            ticks += 1;
        }
        assert_eq!(w.outcome, 1, "the countdown never decided the match");
        assert_eq!(ticks, GRACE_TICKS, "sudden death took {ticks} ticks, not the grace window");
    }

    #[test]
    fn sudden_death_is_not_armed_before_the_first_wave() {
        let mut w = tidal_world();
        w.influence.fill(40);
        let mut ticks = 0;
        loop {
            step(&mut w);
            ticks += 1;
            if sudden_death_armed(&w) {
                break;
            }
            assert_eq!(w.doom, [0, 0], "the countdown ran before the first wave, at tick {ticks}");
        }
        assert_eq!(w.outcome, 0);
        assert!(ticks > w.cfg.lull_ticks, "armed at tick {ticks}, inside the opening lull");
    }

    #[test]
    fn the_default_map_cannot_be_lost_before_the_grace_window_after_the_first_wave() {
        // The earliest possible defeat on the shipped manifest, by arithmetic:
        // the first peak, plus the whole window.
        let cfg = MapConfig::DEFAULT;
        let first_peak = cfg.lull_ticks + cfg.telegraph_ticks + cfg.impact_ticks / 2;
        let earliest = first_peak + GRACE_TICKS;
        assert!(earliest >= 6_000, "a match can be lost at tick {earliest}");
    }

    #[test]
    fn ticks_to_impact_counts_down_monotonically_within_a_phase() {
        let mut w = tidal_world();
        while w.tide.phase != TIDE_TELEGRAPH {
            step(&mut w);
        }
        let mut last = ticks_to_impact(&w);
        while w.tide.phase == TIDE_TELEGRAPH {
            step(&mut w);
            if w.tide.phase != TIDE_TELEGRAPH {
                break;
            }
            let now = ticks_to_impact(&w);
            assert!(now <= last, "the countdown went backwards: {last} -> {now}");
            last = now;
        }
    }

    #[test]
    fn the_sea_pays_the_loser_of_a_wave_and_nobody_after_the_last() {
        let mut w = tidal_world();
        w.score = [[0; MAX_WAVES]; PLAYERS];
        w.score[0][0] = 50;
        w.score[1][0] = 100;
        assert_eq!(consolation(&w, 1, 0), 0, "the winner was paid");
        let half = consolation(&w, 0, 0);
        assert_eq!(half, CONSOLATION_MIN + (CONSOLATION_MAX - CONSOLATION_MIN) / 2);
        w.score[0][0] = 99;
        assert!(consolation(&w, 0, 0) < half, "a near miss paid as much as a rout");
        w.score[0][0] = 100;
        assert_eq!((consolation(&w, 0, 0), consolation(&w, 1, 0)), (0, 0), "a draw paid");

        w.score[0][0] = 50;
        w.tide.wave = 0;
        w.mana = [0; PLAYERS];
        w.hand[0].amount = 7;
        let theirs = w.hand[1];
        washed_ashore(&mut w);
        assert_eq!(w.mana, [half << 16, 0]);
        assert_eq!((w.hand[0].material, w.hand[0].amount), (HAND_EARTH, HAND_CAPACITY));
        assert_eq!(w.hand[1], theirs);

        let last = w.cfg.waves - 1;
        w.score[0][last as usize] = 1;
        w.score[1][last as usize] = 9;
        assert_eq!(consolation(&w, 0, last), 0, "the last wave paid a loser");
    }

    #[test]
    fn a_hand_full_of_sea_keeps_it() {
        let mut w = tidal_world();
        w.score[0][0] = 1;
        w.score[1][0] = 9;
        w.hand[0].material = crate::world::HAND_WATER;
        w.hand[0].amount = 80;
        washed_ashore(&mut w);
        assert_eq!((w.hand[0].material, w.hand[0].amount), (crate::world::HAND_WATER, 80));
    }
}
