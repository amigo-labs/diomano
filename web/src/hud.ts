/**
 * The readouts that tell you what is happening. HANDOFF §8, with a deviation.
 *
 * # §8 says there is no HUD, and that turned out to cost too much
 *
 * > No HUD. The god has no body, only a hand — cursor, matter carrier and
 * > influence indicator in one.
 *
 * The hand is a good interface and it is not an instrument panel. Played
 * through, the match had no way to answer four questions it constantly poses:
 *
 * - **How much mana do I have?** The palm glows brighter with mana, which is
 *   enough to feel and useless for choosing between a 260 and a 600. The radial
 *   menu now says the number while it is open; this says it always.
 * - **Where are we in the match?** Seven tide waves decide the outcome and the
 *   only cues were a wind bed and an atmospheric rim. Which wave, and how many
 *   were left, were unanswerable.
 * - **Who is winning?** §7.4's "the planet is the scoreboard" is true of the
 *   colour mood at a territory boundary, and it does not survive a camera
 *   pointed at your own coastline. The end card was the first honest answer.
 *
 * So: a small permanent panel, and a transient banner for the tide's own phase
 * changes. The deviation is deliberate and recorded in PLAN.md. What §8 was
 * protecting — a screen that is mostly planet, and verbs you feel rather than
 * read — is untouched: the panel is a few lines in a corner.
 *
 * # Who is winning, said the way the match decides it
 *
 * The match is won on waves, not on territory: each wave's peak counts the
 * *habitable* cells under each god, and most wave points take it (the last wave
 * counts double). So the moment
 * a wave peaks the banner says that wave's count and who took it, and a row of
 * marks under the tide line keeps the tally — `●` a wave you won, `○` one you
 * lost, `·` one still to come. The territory bar counts the same cells the
 * score does (dry soil and rock above the sea), so the bar a player watches
 * between waves is the number that will be read out at the next one. It used
 * to count every influenced cell, beach and swamp and sea floor alike, and a
 * full bar could lose the wave.
 *
 * # What just happened, over there
 *
 * Not answered here: `renderer/indicators.ts` draws a pip at the planet's limb
 * toward anything off screen that matters. An attempt at it as screen-edge DOM
 * markers was withdrawn because it could not be shown to paint over the WebGL
 * canvas reliably, and the pips are drawn in the scene instead.
 *
 * # The guided opening
 *
 * One task at a time on a slip under the panel, at the edge and not across the
 * ground being worked: what to do, what it is for, and how far along it is. A
 * task leaves the moment the simulation shows it done. The first one also marks
 * a cell (`mark`, drawn by `preview.ts`), because "an deiner Küste" is an answer
 * only to somebody who can already tell which coast is theirs. It runs until it
 * has been played through or skipped once; the settings bring it back.
 *
 * # The controls card
 *
 * `F1` (or `?`) puts the key list on screen during the match and takes it away
 * again, and the choice is remembered. It is off by default: a reference card
 * the player asks for. Its rows come from `bindings.ts`, so they name the keys
 * as the player has set them.
 *
 * Plain DOM over the canvas, system fonts, no assets, and nothing here takes a
 * pointer event but the button that skips the lesson. Player-facing strings are
 * German (Phase 9); code and comments stay English.
 */

import { PAD_CONTROLS, TOUCH_CONTROLS, controls, keyName } from "./bindings";
import type { Target } from "./hand";
import { inputMode } from "./inputMode";
import type { Sim, VerbEventView } from "./main";
import { setSetting, settings } from "./settings";
import { KEY, remember, rememberedFlag } from "./storage";
import { VERB } from "./verbs";
import type { WorldEvent } from "./worldEvents";

/**
 * Tide phase names, indexed by `dio_tide_phase()`. Mirrors `TIDE` in main.ts,
 * which cannot be imported for its value without making this module part of a
 * runtime cycle — the reason `verbs.ts` exists.
 */
const PHASE_NAME = ["Ruhig", "Welle rollt an", "Einschlag", "Rückzug", "vorbei"] as const;
const PHASE_TELEGRAPH = 1;
const PHASE_IMPACT = 2;
const PHASE_RECOVERY = 3;
const PHASE_DONE = 4;

/** How long a banner stays up, in ms. */
const BANNER_MS = 2400;
/** A wave's result is the one banner worth reading twice. */
const SCORE_BANNER_MS = 4200;

/** Ticks between territory samples. Influence moves over seconds, not frames. */
const TERRITORY_EVERY = 10;

/** Delay before the first coaching hint (the opening tour), between two, and how long the last stays. */
const HINT_DELAY_MS = 6000;
const HINT_GAP_MS = 1500;
const HINT_LAST_MS = 12000;
/** Raises that count as having understood raising: a tap moves ground nobody sees move. */
const LESSON_RAISES = 6;
/** `dio_next_peak_level` once no wave is left: i32::MIN. */
const NO_PEAK = -2147483648;

/** Fewest ms between two "a settlement of yours fell" banners. */
const FELL_BANNER_GAP_MS = 30000;

/** `LOST_TO_WATER` in the simulation, and how long to wait for more of the same. */
const LOST_TO_WATER = 0;
const TAKEN_SETTLE_MS = 900;

/** How a single wave went, from the local player's side. */
export type WaveResult = "won" | "lost" | "draw";

export interface HudOptions {
  /** A wave just peaked and was scored; the caller plays the sting. */
  onWaveScored?(result: WaveResult): void;
}

export interface Hud {
  /**
   * Per-frame refresh. `events` are the verbs the simulation *applied* this
   * frame — the same list `effects.ts` and the audio feedback read, so a
   * coaching hint retires on what the sim did and not on what was asked for.
   * `world` is this frame's population diff (`worldEvents.ts`), `losses` the
   * people water or a swamp took.
   */
  sync(
    events: readonly VerbEventView[],
    world: readonly WorldEvent[],
    losses: readonly VerbEventView[],
  ): void;
  /** A transient centred line: tide phases, volume changes. */
  banner(text: string): void;
  /**
   * Put the last banner back up and keep it for `ms`. For the tools: a capture
   * on a software renderer under load can take longer than a banner lives, and
   * the frame it waits for is the one that takes the banner down.
   */
  holdBanner(ms: number): void;
  /** Called when the radial menu opens, so the third coaching hint can retire. */
  noteMenuOpened(): void;
  /** Hide everything while an overlay owns the screen. */
  setVisible(on: boolean): void;
  /** The cell the current task is about, for a marker on the ground. */
  mark(): Target | null;
  /** Re-arm the coaching hints, for a restart. */
  reset(): void;
}

/**
 * Something a new player has to be told once, and whether the event that
 * proves they no longer need telling has happened.
 */
interface Hint {
  /** Made when shown: the words follow the keys and the device in use. */
  text(): string;
  done: boolean;
  /** 0 to 1, for a task that has a measure. */
  progress?(): number;
}

export function createHud(sim: Sim, player: number, options: HudOptions = {}): Hud {
  const root = document.createElement("div");
  root.className = "hud hud-hidden";
  // A static template — no interpolation reaches this, and the values below are
  // written with `textContent`.
  root.innerHTML = `
    <div class="hud-side">
    <div class="hud-panel" data-block>
      <div class="hud-tide">Welle 1</div>
      <div class="hud-wavebar"><i></i></div>
      <div class="hud-waves"></div>
      <div class="hud-doom"></div>
      <div class="hud-caption">Land, das die Welle übersteht</div>
      <div class="hud-land"><span class="mine">Du <b>0</b></span><span class="theirs">Gegner <b>0</b></span></div>
      <div class="hud-bar"><i></i></div>
      <div class="hud-verdict"></div>
      <div class="hud-flood"><i></i>geht mit der Welle unter</div>
      <div class="hud-hand"><span>Erde in der Hand</span><div class="hud-hand-bar"><i></i></div></div>
      <div class="hud-mana"><b>0</b> Mana</div>
    </div>
    <div class="hud-hint" data-block>
      <p></p>
      <div class="hud-hint-bar"><i></i></div>
      <footer><span></span><button type="button" tabindex="-1">Überspringen</button></footer>
    </div>
    </div>
    <div class="hud-banner" role="status"></div>
    <div class="hud-controls">
      <table></table>
      <p class="hud-controls-close">F1 schließt diese Übersicht</p>
    </div>`;
  document.body.append(root);

  const controlsTable = root.querySelector<HTMLTableElement>(".hud-controls table")!;
  const fillControls = (): void => {
    const mode = inputMode();
    const rows = mode === "touch" ? TOUCH_CONTROLS : mode === "pad" ? PAD_CONTROLS : controls();
    controlsTable.replaceChildren();
    for (const [key, verb] of rows) {
      const row = controlsTable.insertRow();
      row.insertCell().textContent = key;
      row.insertCell().textContent = verb;
    }
  };

  const manaValue = root.querySelector<HTMLElement>(".hud-mana b")!;
  const tideLine = root.querySelector<HTMLElement>(".hud-tide")!;
  const wavesLine = root.querySelector<HTMLElement>(".hud-waves")!;
  const doomLine = root.querySelector<HTMLElement>(".hud-doom")!;
  const bar = root.querySelector<HTMLElement>(".hud-bar i")!;
  const landMine = root.querySelector<HTMLElement>(".hud-land .mine b")!;
  const landTheirs = root.querySelector<HTMLElement>(".hud-land .theirs b")!;
  const captionEl = root.querySelector<HTMLElement>(".hud-caption")!;
  const verdictEl = root.querySelector<HTMLElement>(".hud-verdict")!;
  const handLabel = root.querySelector<HTMLElement>(".hud-hand span")!;
  const handBar = root.querySelector<HTMLElement>(".hud-hand-bar i")!;
  const landMineRow = root.querySelector<HTMLElement>(".hud-land .mine")!;
  const bannerEl = root.querySelector<HTMLElement>(".hud-banner")!;
  const hintEl = root.querySelector<HTMLElement>(".hud-hint")!;
  const hintText = hintEl.querySelector<HTMLElement>("p")!;
  const hintBar = hintEl.querySelector<HTMLElement>(".hud-hint-bar")!;
  const hintFill = hintEl.querySelector<HTMLElement>(".hud-hint-bar i")!;
  const hintStep = hintEl.querySelector<HTMLElement>("footer span")!;
  const waveBar = root.querySelector<HTMLElement>(".hud-wavebar")!;
  const waveFill = root.querySelector<HTMLElement>(".hud-wavebar i")!;
  const floodLine = root.querySelector<HTMLElement>(".hud-flood")!;
  const controlsEl = root.querySelector<HTMLElement>(".hud-controls")!;

  let controlsShown = rememberedFlag(KEY.controls, false);
  const applyControls = (): void => {
    if (controlsShown) fillControls();
    controlsEl.classList.toggle("shown", controlsShown);
  };

  // Last written values, so a frame that changed nothing touches no DOM. Sixty
  // layout invalidations a second for a number that moves once a tick is the
  // kind of cost that only shows up on the §7.6 reference floor.
  let shownMana = -1;
  let shownTide = "";
  let shownTally = "";
  let shownScore = "";
  let shownHand = "";
  /** Forecast scores, mine and theirs; the pair the next peak will compare. */
  let mine = 0;
  let theirs = 0;
  let raises = 0;
  let shownHint: Hint | null = null;
  let shownDoom = -1;
  let shownWaveFill = -1;
  let shownProgress = -1;
  let shownMode = inputMode();
  /** Ticks the wait for the current wave began with, and what was left last frame. */
  let waveSpan = 1;
  let waveLeft = 0;
  applyControls();

  let bannerUntil = 0;
  let lastPhase = -1;
  /** `dio_tide_scored` last frame; -1 until the first frame of a match has read it. */
  let lastScored = -1;
  let lastTerritoryTick = -TERRITORY_EVERY;
  /** Whether "your people founded a settlement" has been said this match. */
  let foundedSaid = false;
  let lastFellBanner = -FELL_BANNER_GAP_MS;
  /** People the water took and no banner has said yet: yours, theirs. */
  const taken: [number, number] = [0, 0];
  let lastTaken = 0;
  /** Mana washed ashore that no banner has said yet. */
  let gift = 0;

  /** The words for whatever the player is holding. */
  const say = (mouse: string, touch: string, pad: string): string => {
    const mode = inputMode();
    return mode === "touch" ? touch : mode === "pad" ? pad : mouse;
  };
  // The lesson, one step at a time. Each waits for the one before it and says
  // what to do *and what it is for*: the old hints named buttons, and people
  // who followed them still could not say what the game was about.
  const raiseHint: Hint = {
    text: () =>
      `Dein Volk braucht trockenes Land. ${say(
        "Halte am hellen Ring die linke Maustaste",
        "Tipp auf den hellen Ring und halte „Aufschütten“",
        "Dreh den hellen Ring in die Mitte und halte RT",
      )}: So wächst Land aus dem Meer.`,
    done: false,
    progress: () => raises / LESSON_RAISES,
  };
  const digHint: Hint = {
    text: () =>
      `Das kostet Erde aus deiner Hand. ${say(
        "Halte die rechte Maustaste auf anderem Land",
        "Tipp auf anderes Land und halte „Erde holen“",
        "Halte LT über anderem Land",
      )}, um neue zu holen.`,
    done: false,
  };
  const leadHint: Hint = {
    text: () =>
      "Oben steht, wie viel Land die nächste Welle übersteht. Bau, bis deine Zahl größer ist als die des Gegners.",
    done: false,
    progress: () => mine / (theirs + 1),
  };
  const menuHint: Hint = {
    text: () =>
      `Mana sammelt sich von selbst. ${say(
        `${keyName("enemy")} bringt dich zum Gegner. Zeig auf ein Dorf und drück ${keyName("menu")}`,
        "Der Pfeil am Rand bringt dich zum Gegner. Tipp auf ein Dorf und dann auf „Kräfte“",
        "X bringt dich zum Gegner. Nimm ein Dorf in die Mitte und drück A",
      )}: Ein Beben lässt es verfallen.`,
    done: false,
  };
  const helpHint: Hint = {
    text: () =>
      say(
        `Die Pfeile am Rand bringen dich zu deinem Volk (${keyName("home")}) und zum Gegner (${keyName("enemy")}). F1 zeigt alle Tasten.`,
        "Die Pfeile am Rand bringen dich zu deinem Volk und zum Gegner.",
        "Y bringt dich zu deinem Volk, X zum Gegner. Start macht Pause.",
      ),
    done: false,
  };
  const sequence: readonly Hint[] = [raiseHint, digHint, leadHint, menuHint, helpHint];
  /** When the current step of the sequence became due. */
  let stepAt = 0;
  let step = 0;
  /** Not timed: the ebb has bared the reef, and the army can cross. */
  const reefHint: Hint = {
    text: () =>
      `Ebbe! Das Riff zum Gegner liegt frei. ${say(
        `Zeig auf sein Dorf, ${keyName("menu")}`,
        "Tipp auf sein Dorf, „Kräfte“",
        "Nimm sein Dorf in die Mitte, A",
      )}, dann Magnet: Dein Volk zieht los. Wer im Wasser landet, gehört den Nimmern.`,
    done: false,
  };
  let reefWasOpen = false;
  /**
   * Not timed: shown when the first wave's telegraph begins, over whatever the
   * sequence had up, and retired when the wave lands. The flood line it names
   * is drawn by the terrain shader for exactly that window. Retired on the
   * tide's clock, not the wall's: the telegraph is thirty seconds of
   * simulation, and a wall-clock cap either cut it short on a slow machine or
   * outlived it on a fast one.
   */
  const waveHint: Hint = {
    text: () =>
      `Die Welle kommt, und mit ihr die Nimmer. ${settings.contrast ? "Violett" : "Rot"} schraffiertes Land geht unter, und wer am Ufer steht, den holen sie. Mach die Küste höher!`,
    done: false,
  };
  /** Whether the first telegraph has begun, so `waveHint` is due. */
  let waveHintArmed = false;
  /** Whether this match is coached. Decided as it begins, so its last hints still come. */
  let coached = !settings.lessonDone;
  hintEl.querySelector("button")?.addEventListener("pointerdown", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    coached = false;
    setSetting("lessonDone", true);
  });

  let marked: Target | null = null;
  let markedAt = -1;
  /**
   * Where the first task is best done: the shallowest sea near the player's own
   * villages that the other god does not hold. It stays put until that cell stands above
   * the wave, and then moves on to the next.
   */
  const findMark = (): Target | null => {
    const tick = sim.e.dio_tick_count();
    if (markedAt >= 0 && tick - markedAt < 30) return marked;
    markedAt = tick;
    const sea = sim.e.dio_sea_level();
    const peak = sim.e.dio_next_peak_level();
    const safe = peak === NO_PEAK ? sea : Math.max(peak, sea);
    if (marked && (sim.height[sim.idx(marked.face, marked.x, marked.y)] ?? 0) <= safe)
      return marked;
    marked = null;
    const homes = sim.settlements().filter((s) => s.owner === player);
    let best = Number.POSITIVE_INFINITY;
    for (const s of homes) {
      const home = { face: s.face, x: s.x, y: s.y };
      for (let y = Math.max(home.y - 9, 1); y <= Math.min(home.y + 9, sim.N - 2); y++) {
        for (let x = Math.max(home.x - 9, 1); x <= Math.min(home.x + 9, sim.N - 2); x++) {
          const c = sim.idx(home.face, x, y);
          const h = sim.height[c] ?? 0;
          const held = sim.influence[c] ?? 0;
          if (h > sea || (player === 0 ? held < 0 : held > 0)) continue;
          const cost = sea - h + 6 * Math.hypot(x - home.x, y - home.y);
          if (cost < best) {
            best = cost;
            marked = { face: home.face, x, y };
          }
        }
      }
    }
    return marked;
  };

  /** When the hud first became visible, which is when the match actually began. */
  let armedAt = 0;

  // F1 is the key everybody tries; `?` is the one everybody else tries. F1 also
  // opens the browser's own help, so it has to be claimed explicitly.
  addEventListener("keydown", (ev) => {
    if (ev.key !== "F1" && ev.key !== "?") return;
    ev.preventDefault();
    // A held key auto-repeats at the typing rate, and every repeat flipped the
    // card: it flickered and came to rest wherever the release happened to fall.
    if (ev.repeat) return;
    controlsShown = !controlsShown;
    remember(KEY.controls, controlsShown ? "1" : "0");
    applyControls();
    helpHint.done = true;
  });

  const showBanner = (text: string, tone = "", ms = BANNER_MS): void => {
    bannerEl.textContent = text;
    bannerEl.classList.remove("won", "lost");
    if (tone) bannerEl.classList.add(tone);
    bannerEl.classList.add("shown");
    bannerUntil = performance.now() + ms;
  };

  /** How wave `w` went, or null while it has not been scored. */
  const waveState = (w: number, phase: number): WaveResult | "skipped" | null => {
    const current = sim.e.dio_tide_wave();
    const scored =
      w < current || (w === current && (sim.e.dio_tide_scored() !== 0 || phase === PHASE_DONE));
    if (!scored) return null;
    const mine = sim.e.dio_score(player, w);
    const theirs = sim.e.dio_score(1 - player, w);
    // Armageddon jumps to the last wave: the ones it skipped never peaked.
    if (mine === 0 && theirs === 0) return "skipped";
    return mine > theirs ? "won" : theirs > mine ? "lost" : "draw";
  };

  const TALLY_MARK = { won: "●", lost: "○", draw: "◐", skipped: "–", pending: "·" } as const;

  const renderTally = (phase: number, waves: number): void => {
    const states: (keyof typeof TALLY_MARK)[] = [];
    for (let w = 0; w < waves; w++) states.push(waveState(w, phase) ?? "pending");
    const key = states.join(",");
    if (key === shownTally) return;
    shownTally = key;
    wavesLine.replaceChildren(
      ...states.map((s) => {
        const mark = document.createElement("span");
        mark.className = s;
        mark.textContent = TALLY_MARK[s];
        return mark;
      }),
    );
  };

  /**
   * The score line: exactly what the simulation would count if the next peak
   * came now. It used to be a share of all held land, a number that could rise
   * while the wave was being lost.
   */
  const renderScore = (): void => {
    const a = sim.e.dio_forecast(player);
    const b = sim.e.dio_forecast(1 - player);
    const key = `${a}:${b}`;
    if (key === shownScore) return;
    const grew = a > mine && shownScore !== "";
    shownScore = key;
    const over = a < 0;
    captionEl.textContent = over ? "Alle Wellen sind vorbei" : "Land, das die Welle übersteht";
    if (over) {
      verdictEl.textContent = "";
      return;
    }
    mine = a;
    theirs = b;
    landMine.textContent = String(a);
    landTheirs.textContent = String(b);
    bar.style.width = `${a + b > 0 ? Math.round((a * 100) / (a + b)) : 50}%`;
    verdictEl.textContent =
      a > b ? `Du führst mit ${a - b}` : a < b ? `Dir fehlen ${b - a + 1}` : "Gleichstand";
    verdictEl.classList.toggle("ahead", a > b);
    if (grew) {
      // Restart the pulse: the direct answer to "did that do anything?".
      landMineRow.classList.remove("grew");
      void landMineRow.offsetWidth;
      landMineRow.classList.add("grew");
    }
  };

  const HAND_NAME = ["Erde", "Wasser", "Lava"] as const;
  const renderHand = (): void => {
    const amount = sim.e.dio_hand_amount(player);
    const pct = Math.round((amount * 100) / sim.e.dio_hand_capacity());
    const name = HAND_NAME[sim.e.dio_hand_material(player)] ?? "Erde";
    const key = `${name}${pct}`;
    if (key === shownHand) return;
    shownHand = key;
    handLabel.textContent = amount === 0 ? "Hand leer" : `${name} in der Hand`;
    handBar.style.width = `${pct}%`;
  };

  return {
    sync(
      events: readonly VerbEventView[],
      world: readonly WorldEvent[],
      losses: readonly VerbEventView[],
    ): void {
      const now = performance.now();

      const mana = sim.e.dio_mana(player);
      if (mana !== shownMana) {
        shownMana = mana;
        manaValue.textContent = String(mana);
      }

      const phase = sim.e.dio_tide_phase();
      const wave = sim.e.dio_tide_wave();
      const waves = sim.e.dio_wave_count();
      // Wave numbers are 0-based in the sim and 1-based for a person, and the
      // counter is clamped: the phase reaches DONE on the last wave, and
      // "Welle 8 / 7" would be the readout's only lie.
      const shownWave = Math.min(wave + 1, waves);
      // Seconds to landfall. §8 wanted no countdown; without one nobody knew
      // there was a deadline.
      const secs = Math.ceil(sim.e.dio_ticks_to_impact() / sim.e.dio_tick_hz());
      const lastDone = phase === PHASE_RECOVERY && shownWave === waves;
      const next = phase === PHASE_RECOVERY ? Math.min(shownWave + 1, waves) : shownWave;
      const weight = sim.e.dio_wave_weight(next - 1);
      const when =
        phase === PHASE_DONE || lastDone
          ? PHASE_NAME[PHASE_DONE]
          : phase === PHASE_IMPACT
            ? "jetzt!"
            : `in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      const line = `Welle ${next} von ${waves}${weight > 1 ? " (entscheidet)" : ""} ${when}`;
      if (line !== shownTide) {
        shownTide = line;
        tideLine.textContent = line;
        tideLine.classList.toggle("warning", phase === PHASE_TELEGRAPH || phase === PHASE_IMPACT);
      }
      renderTally(phase, waves);
      // How far along the wait is. The span is whatever the wait began with, so
      // it needs no table of phase lengths and survives a wave summoned early.
      const ticksLeft = phase === PHASE_DONE || lastDone ? 0 : sim.e.dio_ticks_to_impact();
      if (ticksLeft > waveLeft) waveSpan = ticksLeft;
      waveLeft = ticksLeft;
      const fill = Math.round((1 - ticksLeft / Math.max(waveSpan, 1)) * 200) / 2;
      if (fill !== shownWaveFill) {
        shownWaveFill = fill;
        waveFill.style.width = `${fill}%`;
      }
      const warned = phase === PHASE_TELEGRAPH || phase === PHASE_IMPACT;
      waveBar.classList.toggle("warning", warned);
      floodLine.classList.toggle("gone", phase === PHASE_DONE || lastDone);

      // The tide's phase changes, announced. §8 forbids a countdown and this is
      // not one: it says what just happened, once, and fades.
      if (phase !== lastPhase) {
        if (lastPhase >= 0) {
          if (phase === PHASE_TELEGRAPH) showBanner(`Welle ${shownWave} rollt an`);
          else if (phase === PHASE_IMPACT) showBanner("Einschlag");
          else if (phase === PHASE_RECOVERY) showBanner("Das Wasser weicht zurück");
        }
        if (phase === PHASE_TELEGRAPH) waveHintArmed = true;
        lastPhase = phase;
      }

      // The wave's peak: the score is in. Staged on the sim's own flag rather
      // than on the phase clock, so a wave summoned early by armageddon is read
      // out the same way.
      const scored = sim.e.dio_tide_scored();
      if (lastScored === 0 && scored !== 0) {
        const held = sim.e.dio_score(player, wave);
        const other = sim.e.dio_score(1 - player, wave);
        const result: WaveResult = held > other ? "won" : other > held ? "lost" : "draw";
        const verdict =
          result === "won" ? "gewonnen" : result === "lost" ? "verloren" : "unentschieden";
        showBanner(
          `Welle ${wave + 1} · ${held} : ${other} — ${verdict}`,
          result === "draw" ? "" : result,
          SCORE_BANNER_MS,
        );
        gift = sim.e.dio_consolation(player, wave);
        options.onWaveScored?.(result);
      }
      lastScored = scored;

      // Sudden death's grace window, your own only (docs/specs/pacing.md):
      // a rescue nobody can see is only a delay. The opponent's would be a
      // victory readout, and §8 is spent sparingly. Whole seconds left, so the
      // DOM is touched once a second and not once a frame.
      const doom = sim.e.dio_doom_ticks(player);
      const left =
        doom > 0 ? Math.ceil((sim.e.dio_grace_ticks() - doom) / sim.e.dio_tick_hz()) : -1;
      if (left !== shownDoom) {
        if (shownDoom < 0 && left >= 0) showBanner("Dein Volk verliert den Boden");
        shownDoom = left;
        doomLine.textContent = left >= 0 ? `Dein Volk hat kein Land mehr — ${left} s` : "";
        doomLine.classList.toggle("shown", left >= 0);
      }

      // Your own people's news, when nothing louder is being said. The first
      // settlement founded *after the player has shaped the ground* is the
      // payoff of the first hint — the simulation founds a ring of villages
      // round each core on its first tick, and announcing those would be
      // praise for nothing. A settlement lost outside a wave's impact is
      // someone's doing and worth a look, once the opening tour is over. A
      // wave takes coastlines by the dozen and already has its banner.
      const quiet = now >= bannerUntil;
      const settled = armedAt > 0 && now - armedAt > HINT_DELAY_MS;
      for (const ev of world) {
        if (!quiet || (ev.kind !== "founded" && ev.kind !== "fell")) continue;
        if (ev.owner !== player) continue;
        if (ev.kind === "founded" && raiseHint.done && !foundedSaid) {
          foundedSaid = true;
          showBanner("Dein Volk gründet ein neues Dorf");
          break;
        }
        if (
          ev.kind === "fell" &&
          settled &&
          phase !== PHASE_IMPACT &&
          now - lastFellBanner >= FELL_BANNER_GAP_MS
        ) {
          lastFellBanner = now;
          showBanner("Ein Dorf ist gefallen");
          break;
        }
      }

      // What the sea leaves the loser, once the score has been read.
      if (gift > 0 && now >= bannerUntil) {
        showBanner(`Das Meer spült dir Erde und ${gift} Mana an`, "", SCORE_BANNER_MS);
        gift = 0;
      }

      // Who the water took, counted until it has stopped taking and then said
      // once: a wave drowns people over a second or two, and a line per head
      // would be a ticker.
      for (const loss of losses) {
        if (loss.verb !== LOST_TO_WATER) continue;
        taken[loss.player === player ? 0 : 1] += 1;
        lastTaken = now;
      }
      if (taken[0] + taken[1] > 0 && now >= bannerUntil && now - lastTaken > TAKEN_SETTLE_MS) {
        const ours = taken[0] > 0;
        const n = ours ? taken[0] : taken[1];
        const whose = ours ? "aus deinem Volk" : "aus dem anderen Volk";
        showBanner(
          `Die Nimmer haben ${n === 1 ? "jemanden" : n} ${whose} geholt`,
          ours ? "lost" : "",
        );
        taken[0] = 0;
        taken[1] = 0;
      }

      const tick = sim.e.dio_tick_count();
      if (tick - lastTerritoryTick >= TERRITORY_EVERY) {
        lastTerritoryTick = tick;
        renderScore();
      }
      renderHand();

      if (now >= bannerUntil) bannerEl.classList.remove("shown");

      // Coaching: one hint at a time, each retiring the moment the player does
      // the thing, staggered so someone who works it out themselves never sees
      // the later ones.
      for (const ev of events) {
        if (ev.player !== player) continue;
        // A few steps, not one: a tap moves ground nobody sees move.
        if (ev.verb === VERB.RAISE && ++raises >= LESSON_RAISES) raiseHint.done = true;
        else if (ev.verb === VERB.LOWER) digHint.done = true;
        else if (ev.verb === VERB.MAGNET) reefHint.done = true;
      }
      if (mine > theirs && raiseHint.done) leadHint.done = true;
      // The first wave's hint interrupts the sequence for as long as the wave
      // is coming, and then is spent; the sequence picks up where it was.
      if (waveHintArmed && phase !== PHASE_TELEGRAPH) waveHint.done = true;
      const reefOpen = phase === PHASE_RECOVERY && sim.e.dio_reef_open() !== 0;
      if (reefOpen && !reefWasOpen) showBanner("Ebbe: Das Riff liegt frei");
      reefWasOpen = reefOpen;
      while (step < sequence.length && sequence[step]?.done) {
        step += 1;
        stepAt = now + HINT_GAP_MS;
      }
      // The last line has nothing to wait for, so it leaves by itself.
      if (sequence[step] === helpHint && now > stepAt + HINT_LAST_MS) helpHint.done = true;
      let due: Hint | null = null;
      if (step >= sequence.length && coached) setSetting("lessonDone", true);
      if (coached && armedAt > 0 && now - armedAt > (settings.calm ? 0 : HINT_DELAY_MS)) {
        if (waveHintArmed && !waveHint.done) due = waveHint;
        else if (reefOpen && !reefHint.done) due = reefHint;
        else if (now >= stepAt) due = sequence[step] ?? null;
      }
      if (due !== shownHint || inputMode() !== shownMode) {
        if (inputMode() !== shownMode) {
          shownMode = inputMode();
          applyControls();
        }
        shownHint = due;
        // The old words stay while the slip fades out.
        if (due) {
          hintText.textContent = due.text();
          const at = sequence.indexOf(due);
          hintStep.textContent = at < 0 ? "Achtung" : `Aufgabe ${at + 1} von ${sequence.length}`;
          hintBar.hidden = !due.progress;
        }
        hintEl.classList.toggle("shown", due !== null);
      }
      if (due?.progress) {
        const pct = Math.round(Math.min(Math.max(due.progress(), 0), 1) * 100);
        if (pct !== shownProgress) {
          shownProgress = pct;
          hintFill.style.width = `${pct}%`;
        }
      }
    },

    mark: () => (shownHint === raiseHint ? findMark() : null),

    banner: (text: string) => showBanner(text),

    holdBanner(ms: number): void {
      bannerEl.classList.add("shown");
      bannerUntil = performance.now() + ms;
    },

    noteMenuOpened(): void {
      menuHint.done = true;
    },

    setVisible(on: boolean): void {
      root.classList.toggle("hud-hidden", !on);
      // The touch buttons and the signposts are up exactly when this is.
      document.body.classList.toggle("playing", on);
      // A key may have been moved while the pause card was up.
      if (on) applyControls();
      if (on && shownHint) hintText.textContent = shownHint.text();
      if (on && armedAt === 0) armedAt = performance.now();
    },

    reset(): void {
      for (const h of sequence) h.done = false;
      waveHint.done = false;
      waveHintArmed = false;
      reefHint.done = false;
      reefWasOpen = false;
      raises = 0;
      step = 0;
      stepAt = 0;
      mine = 0;
      theirs = 0;
      shownHint = null;
      hintEl.classList.remove("shown");
      coached = !settings.lessonDone;
      marked = null;
      markedAt = -1;
      waveSpan = 1;
      waveLeft = 0;
      shownWaveFill = -1;
      shownMana = -1;
      shownTide = "";
      shownTally = "";
      shownScore = "";
      shownHand = "";
      shownDoom = -1;
      doomLine.textContent = "";
      doomLine.classList.remove("shown");
      lastPhase = -1;
      lastScored = -1;
      foundedSaid = false;
      lastFellBanner = -FELL_BANNER_GAP_MS;
      armedAt = 0;
      taken.fill(0);
      gift = 0;
      // The tick is about to go back to zero. A sample stamp from the old match
      // would keep `tick - lastTerritoryTick` negative — and the bar showing the
      // previous match's territory — until the new match outlasted the old.
      lastTerritoryTick = -TERRITORY_EVERY;
      bannerUntil = 0;
      bannerEl.classList.remove("shown");
    },
  };
}
