/**
 * Shell UI: the title card and the end card. HANDOFF §9.4.
 *
 * §8's "no HUD" governs the match; §9.4 explicitly allows shell UI around it
 * (lobby, menus). These two overlays are that shell — the match itself still
 * renders nothing but the world. Plain DOM over the canvas, system fonts, no
 * frameworks, no assets. Player-facing strings are German (Phase 9); code and
 * comments stay English.
 *
 * # The title card is adopted, not built
 *
 * It is in `index.html` as markup, so it paints when the document parses rather
 * than when a module finishes running. `showTitle` therefore fills in the parts
 * that come from code — the controls table, the remembered volume — and gates
 * the click: until `markReady()` says the world behind the card is standing,
 * clicking it does nothing and the start button says so.
 */

import { CONTROLS, TITLE_CONTROLS } from "./verbs";

/**
 * The one setting the shell offers, wired straight to `audio.ts`.
 *
 * Passed in rather than imported so this module keeps knowing nothing about the
 * audio graph — it renders a control and reports what the player did with it.
 */
export interface VolumeControl {
  /** Current level, 0..1. */
  get(): number;
  /** Apply and remember a new level. */
  set(v: number): void;
}

/**
 * The opponent's strength, chosen on the title card. Same arrangement as
 * `VolumeControl`: the card renders the buttons and reports the choice, and
 * `main.ts` owns remembering it and handing it to the simulation.
 */
export interface LevelControl {
  /** 0 easy, 1 normal, 2 hard — `dio_set_ai`'s levels. */
  get(): number;
  set(level: number): void;
}

/** What each level is called on the card and on the end card. */
export const LEVEL_NAMES = ["Leicht", "Normal", "Schwer"] as const;

/** The level's name, clamped so a stray value still reads as something. */
export function levelName(level: number): string {
  return LEVEL_NAMES[Math.min(Math.max(Math.round(level), 0), LEVEL_NAMES.length - 1)] ?? "Normal";
}

/**
 * The title card, once it is on screen.
 *
 * Two-step because the card is up long before the match can start: the click
 * that begins play is also the browsers' audio-activation gesture, so it must
 * not be spent while the wasm is still arriving.
 */
export interface TitleCard {
  /** The world behind the card is standing. Arms the click and swaps the hint. */
  markReady(): void;
  /** Resolves on the click that starts the match — never before `markReady`. */
  readonly started: Promise<void>;
}

/** One wave as the end card shows it. */
export interface WaveScore {
  mine: number;
  theirs: number;
  /** Points it was worth. */
  weight: number;
}

export interface Ui {
  /** Adopt the card already in the document and fill in what comes from code. */
  showTitle(volume: VolumeControl, opponent: LevelControl): TitleCard;
  /**
   * Show the end card: outcome, why it ended, per-wave score rows, the
   * opponent's level, restart buttons.
   */
  showGameOver(
    outcome: number,
    waves: WaveScore[],
    cause: EndCause,
    level: number,
    onRestart: (newSeed: boolean, level: number) => void,
  ): void;
  /**
   * The pause card: the match stands still behind it until `onResume`. A
   * fifteen-minute match against a machine had no way to answer the door.
   */
  showPause(onResume: () => void, onRestart: () => void): void;
  hide(): void;
}

/**
 * Why the match ended. Sudden death (§5.5: a god's influence reached zero) and
 * the wave-score decision after the last recovery are different stories, and
 * the card should tell the right one — a player who never saw the enemy army
 * deserves to learn *what* ended their match, not just that it ended.
 */
export interface EndCause {
  /** True when the match ended by influence hitting zero, not by wave score. */
  suddenDeath: boolean;
  /** Wave the match ended during (0-based), for the sudden-death sentence. */
  wave: number;
}

export function createUi(): Ui {
  let overlay: HTMLDivElement | null = null;
  /** The title card's level control, kept so the end card can offer it again. */
  let opponentControl: LevelControl | null = null;

  /**
   * Wire a row of `button[data-level]` to `control`: mark the chosen one, and
   * stop the row's events before they reach a card that acts on any click.
   */
  const wireLevels = (row: HTMLElement, control: LevelControl): void => {
    for (const kind of ["pointerdown", "pointerup", "click"] as const) {
      row.addEventListener(kind, (ev) => ev.stopPropagation());
    }
    const buttons = [...row.querySelectorAll<HTMLButtonElement>("button[data-level]")];
    const mark = (): void => {
      const chosen = control.get();
      for (const b of buttons) {
        const on = Number(b.dataset.level) === chosen;
        b.classList.toggle("chosen", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      }
    };
    for (const b of buttons) {
      b.addEventListener("click", () => {
        control.set(Number(b.dataset.level));
        mark();
      });
    }
    mark();
  };

  /**
   * Buttons that act once, on whichever arrives first: a mouse sends the
   * pointerdown and then the click, the keyboard only the click.
   */
  const wireOnce = (el: HTMLElement, selector: string, act: (b: HTMLButtonElement) => void) => {
    let done = false;
    for (const button of el.querySelectorAll<HTMLButtonElement>(selector)) {
      const go = (ev: Event): void => {
        // The overlay itself must not treat this as a stray click anywhere.
        ev.stopPropagation();
        if (done) return;
        done = true;
        act(button);
      };
      button.addEventListener("pointerdown", go);
      button.addEventListener("click", go);
    }
  };

  const clear = (): void => {
    overlay?.remove();
    overlay = null;
  };

  const make = (): HTMLDivElement => {
    clear();
    overlay = document.createElement("div");
    overlay.className = "overlay";
    document.body.append(overlay);
    return overlay;
  };

  return {
    showTitle(volume: VolumeControl, opponent: LevelControl): TitleCard {
      const el = document.querySelector<HTMLDivElement>("#title");
      if (!el) throw new Error("page is missing its title card");
      overlay = el;
      opponentControl = opponent;

      const table = el.querySelector<HTMLTableElement>("#title-controls");
      if (table) {
        // `CONTROLS` is a fixed table of literals in `verbs.ts`, but building
        // rows with `createElement`/`textContent` keeps that true rather than
        // trusting it.
        for (const [key, verb] of CONTROLS.slice(0, TITLE_CONTROLS)) {
          const row = table.insertRow();
          row.insertCell().textContent = key;
          row.insertCell().textContent = verb;
        }
      }

      const level = Math.round(volume.get() * 100);
      const slider = el.querySelector<HTMLInputElement>("#volume");
      const readout = el.querySelector<HTMLOutputElement>("output");
      const hint = el.querySelector<HTMLButtonElement>("#title-hint");
      if (slider) {
        slider.value = String(level);
        if (readout) readout.textContent = `${level}%`;
        // The card starts the match on *any* pointerdown, so every event the
        // slider needs has to stop before it gets there. Without this, grabbing
        // the handle begins the match and the drag continues over a live planet.
        for (const kind of ["pointerdown", "pointerup", "click"] as const) {
          slider.addEventListener(kind, (ev) => ev.stopPropagation());
        }
        slider.addEventListener("input", () => {
          const v = Number.parseInt(slider.value, 10) / 100;
          volume.set(v);
          if (readout) readout.textContent = `${slider.value}%`;
        });
      }

      // The opponent's level. The whole row stops the card's start gesture, not
      // just the buttons: a click that misses a button by a few pixels is
      // still somebody choosing a level, and starting the match on it would
      // take the choice away mid-thought.
      const levelRow = el.querySelector<HTMLElement>("#title-level");
      if (levelRow) wireLevels(levelRow, opponent);

      // A click before the world is standing is not queued and replayed later:
      // it does nothing, and the card still says "Lädt …" so the player can see
      // why. Spending the activation gesture on a game that cannot start yet
      // would cost the audio unlock for nothing.
      let ready = false;
      const started = new Promise<void>((resolve) => {
        const start = (): void => {
          if (!ready) return;
          ready = false;
          removeEventListener("keydown", onKey);
          el.classList.add("overlay-hidden");
          // Remove after the fade so the canvas gets the pointer back.
          setTimeout(clear, 650);
          resolve();
        };
        // Enter starts the match from anywhere on the card — a key press is an
        // activation gesture for audio exactly as a click is. Not from a level
        // button, where Enter is how the keyboard chooses that level, and the
        // start button's own Enter arrives as its click.
        const onKey = (ev: KeyboardEvent): void => {
          if (ev.key !== "Enter" || ev.repeat) return;
          if (ev.target instanceof HTMLButtonElement) return;
          start();
        };
        el.addEventListener("pointerdown", start);
        hint?.addEventListener("click", start);
        addEventListener("keydown", onKey);
      });

      return {
        markReady(): void {
          ready = true;
          if (hint) {
            hint.textContent = "Spiel beginnen";
            hint.disabled = false;
            // So that Enter and Space start the match without a mouse.
            hint.focus({ preventScroll: true });
          }
        },
        started,
      };
    },

    showGameOver(
      outcome: number,
      waves: WaveScore[],
      cause: EndCause,
      level: number,
      onRestart: (newSeed: boolean, level: number) => void,
    ): void {
      const el = make();
      // The level the rematch is played at. A player who has just lost three
      // waves to Normal wants Leicht, and the only way to it was a reload.
      let next = level;
      const control: LevelControl = {
        get: () => next,
        set: (v) => {
          next = v;
          opponentControl?.set(v);
        },
      };
      const levelButtons = LEVEL_NAMES.map(
        (name, i) => `<button type="button" data-level="${i}">${name}</button>`,
      ).join("");
      const headline = outcome === 1 ? "Sieg" : outcome === 2 ? "Niederlage" : "Unentschieden";
      // The latest wave somebody won: with the weights the sim uses, the one the
      // match turned on (`tide::decide_match`).
      const decisive = waves.reduce((at, w, i) => (w.mine !== w.theirs ? i : at), 0);
      const causeLine = cause.suddenDeath
        ? outcome === 1
          ? `Das gegnerische Volk verlor während Welle ${cause.wave + 1} allen Einfluss.`
          : outcome === 2
            ? `Dein Volk verlor während Welle ${cause.wave + 1} allen Einfluss.`
            : "Beide Völker verloren zugleich allen Einfluss."
        : outcome === 1
          ? `Welle ${decisive + 1} hat entschieden: Du hattest mehr trockenes Land.`
          : outcome === 2
            ? `Welle ${decisive + 1} hat entschieden: Der Gegner hatte mehr trockenes Land.`
            : "Ihr hattet bei jeder Welle gleich viel trockenes Land.";
      const tip =
        outcome === 1
          ? ""
          : `<p class="premise tip">Tipp: Hol mit rechts Erde und schütte sie mit links an deiner Küste auf, bis deine Zahl oben links die größere ist.</p>`;
      // Only waves that were actually scored; a match decided by sudden death
      // before the first wave peak has nothing to tabulate, and seven rows of
      // "0 · 0" would say less than one honest sentence.
      //
      // Numbered by the wave's own index, taken *before* filtering: armageddon
      // skips straight to the last wave, and numbering the survivors 1, 2, …
      // after the filter called the third wave "Welle 2".
      const scored = waves
        .map((w, wave) => ({ ...w, wave }))
        .filter((w) => w.mine > 0 || w.theirs > 0);
      const rows = scored
        .map((w) => {
          const [mark, verdict] =
            w.mine > w.theirs
              ? ["won", "gewonnen"]
              : w.theirs > w.mine
                ? ["lost", "verloren"]
                : ["draw", "unentschieden"];
          // Numbers and fixed literals only: nothing a player typed reaches this.
          return `<tr class="${mark}"><td>Welle ${w.wave + 1}${w.weight > 1 ? " (entscheidet)" : ""}</td><td>${w.mine} : ${w.theirs}</td><td>${verdict}</td></tr>`;
        })
        .join("");
      const summary =
        scored.length > 0
          ? `<p class="premise">Trockene Felder, als die Welle kam (du : Gegner)</p>
             <table class="waves">${rows}</table>`
          : `<p class="premise">Kein Wellenhöhepunkt wurde erreicht — nichts zu zählen.</p>`;
      el.innerHTML = `
        <div>
          <h1>${headline}</h1>
          <p class="premise">${causeLine}</p>
          ${summary}
          ${tip}
          <p class="premise opponent">Gegner: ${levelName(level)}</p>
          <p class="level"><span>Nächste Runde gegen</span>${levelButtons}</p>
          <p>
            <button data-restart="same">Nochmal spielen</button>
            <button data-restart="new">Neue Welt</button>
          </p>
        </div>`;
      const levelRow = el.querySelector<HTMLElement>(".level");
      if (levelRow) wireLevels(levelRow, control);
      wireOnce(el, "button[data-restart]", (button) => {
        onRestart(button.dataset.restart === "new", next);
      });
      // The card arrives while the player's hands are on the keyboard as often
      // as on the mouse; Enter plays again.
      el.querySelector<HTMLButtonElement>("button[data-restart='same']")?.focus({
        preventScroll: true,
      });
    },

    showPause(onResume: () => void, onRestart: () => void): void {
      const el = make();
      el.classList.add("pause");
      el.innerHTML = `
        <div>
          <h1>Pause</h1>
          <p class="premise">Die Welt steht still.</p>
          <p>
            <button data-pause="resume" class="start">Weiter</button>
          </p>
          <p>
            <button data-pause="restart">Neu beginnen</button>
          </p>
          <p class="start-note">P oder Esc setzt fort</p>
        </div>`;
      wireOnce(el, "button[data-pause]", (button) => {
        if (button.dataset.pause === "restart") onRestart();
        else onResume();
      });
      el.querySelector<HTMLButtonElement>("button[data-pause='resume']")?.focus({
        preventScroll: true,
      });
    },

    hide: clear,
  };
}
