/**
 * Keyboard state, in one place. HANDOFF §8.
 *
 * # Why the verbs are keys and not a drag
 *
 * Raise/lower used to be a left-drag: vertical distance decided *how much* and
 * the pointer decided *where*, at the same time. At the default zoom a cell is
 * about 20 screen pixels and one terrace step was 14, so raising three terraces
 * smeared the stroke across two cells — you asked for a hill and got a ridge.
 * It also forced a 5 px / 400 ms click test to tell a sculpt from the magnet,
 * and that test is what once made nearly every stroke end by teleporting the
 * population.
 *
 * So the mouse only *points* and a held input *acts*: the hand stays where it
 * is pointed, the left button or `R` raises under it and the right button or
 * `F` lowers. A hold repeats on the simulation's own clock rather than on
 * pixels of travel, which makes "one terrace" a tap and "a hill" a hold. The
 * buttons are wired in `hand.ts`; the keys stay for a hand that is on `W A S D`
 * anyway, and for a trackpad.
 *
 * # Why Alt and Ctrl are no longer modifiers
 *
 * §5.3's thrown / increased / extreme used to be shift / alt / ctrl, read off
 * whatever event was in hand. With verbs on letter keys that is untenable:
 * `Ctrl+R` is a reload and `Ctrl+F` is the browser's find bar, so an "extreme
 * raise" would reload the page. Shift survives as *thrown* — it modifies
 * nothing the browser wants — and the size modifiers move to `B`, which cycles
 * through them. The footprint ring already previews what they do, so a cycling
 * key needs no readout of its own.
 *
 * # Actions, not keys
 *
 * Callers ask for actions; `bindings.ts` says which key means one, because the
 * player can move them. A touch button and a gamepad press the same actions
 * through `virtual`, and a gamepad's stick adds to the axes through `stick`.
 *
 * Every key here is ignored when Ctrl, Cmd or Alt is down (those chords belong
 * to the browser and the window manager), auto-repeat is dropped in favour of
 * the hand's own cadence (`HOLD_TICKS` in `hand.ts`, paced by the tick), and
 * `blur` releases everything: alt-tabbing away with `R` held must not leave the
 * hand digging in a tab nobody is looking at.
 */

import { type Action, actionOf } from "./bindings";
import { MOD } from "./verbs";

/** The brush sizes `B` cycles through, in order. */
const BRUSH_CYCLE = [0, MOD.INCREASED, MOD.EXTREME] as const;

/** The three analog axes a stick can lean on, each -1 to 1. */
export interface Stick {
  turn: number;
  lift: number;
  zoom: number;
}

export interface Keys {
  /** Whether that action is being held, by a key or by a button. */
  held(action: Action): boolean;
  /**
   * `-1` to `1` for a pair of opposed actions, so a caller reads an axis
   * rather than two booleans. Both down cancels, which is what a player
   * rolling their fingers across `A` and `D` means.
   */
  axis(negative: Action, positive: Action): number;
  /** Register a callback for the *press* of an action — not its repeats. */
  onPress(action: Action, fn: () => void): void;
  /** Hold or let go of an action from somewhere other than the keyboard. */
  virtual(action: Action, down: boolean): void;
  /** Where a gamepad's sticks are. Written by `gamepad.ts`, read by the camera. */
  readonly stick: Stick;
  /** §5.3's modifier bits: shift is thrown, `B` supplies the size. */
  modifier(): number;
  /** Which of `BRUSH_CYCLE` is selected, for the radial menu's mod line. */
  brush(): number;
  /** Forget every held key. A restart, and any loss of focus. */
  release(): void;
  /** Which keys are down, for the `window.diomano` console handle. */
  inspect(): string[];
}

export function createKeys(): Keys {
  const down = new Set<string>();
  const pressed = new Set<Action>();
  const stick: Stick = { turn: 0, lift: 0, zoom: 0 };
  const pressHandlers = new Map<Action, (() => void)[]>();
  let brushIndex = 0;
  let shift = false;

  const fire = (action: Action): void => {
    if (action === "brush") brushIndex = (brushIndex + 1) % BRUSH_CYCLE.length;
    for (const fn of pressHandlers.get(action) ?? []) fn();
  };

  // Anything that takes the keyboard away releases the keys it was holding: a
  // key-up that lands on another window never reaches this page, so without
  // this a hand holding `R` at the moment of alt-tab digs until the player
  // comes back and presses it again.
  const forget = (): void => {
    down.clear();
    pressed.clear();
    stick.turn = 0;
    stick.lift = 0;
    stick.zoom = 0;
    shift = false;
  };

  addEventListener("keydown", (ev) => {
    // macOS delivers no `keyup` for a key released while Command is down, so a
    // sculpt key held into a Command chord would read as held until it was
    // pressed again. Command takes the keyboard for the chord; let go of
    // everything, as a blur does.
    if (ev.key === "Meta") forget();
    // Those chords are the browser's and the window manager's. Reading them as
    // game input is how `Ctrl+R` becomes "extreme raise" and reloads the page.
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    // On a card the keys belong to the card: the space bar presses the button
    // it is on, the arrows move the slider. Pause still leaves the pause.
    const action = actionOf(ev.code);
    if (
      action !== "pause" &&
      action !== "mute" &&
      ev.target instanceof Element &&
      ev.target.closest(".overlay")
    )
      return;
    shift = ev.shiftKey;
    if (!action) return;
    // Space scrolls, and the arrows scroll: claimed keys must not also drive
    // the page under the canvas.
    ev.preventDefault();
    // Auto-repeat fires at the OS's typing rate, which has nothing to do with
    // the tick. `beforeTick` paces the held case itself.
    if (ev.repeat) return;
    down.add(ev.code);
    fire(action);
  });

  addEventListener("keyup", (ev) => {
    shift = ev.shiftKey;
    down.delete(ev.code);
  });

  addEventListener("blur", forget);
  // And the tab going hidden, which a browser can do without a `blur`: the
  // `keyup` for a key held at that moment lands on whatever took the screen,
  // and the key would read as down until it was pressed again.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) forget();
  });

  const held = (action: Action): boolean => {
    if (pressed.has(action)) return true;
    for (const code of down) if (actionOf(code) === action) return true;
    return false;
  };

  return {
    held,
    axis: (negative, positive) => (held(positive) ? 1 : 0) - (held(negative) ? 1 : 0),
    onPress(action, fn): void {
      const list = pressHandlers.get(action);
      if (list) list.push(fn);
      else pressHandlers.set(action, [fn]);
    },
    virtual(action, on): void {
      if (!on) pressed.delete(action);
      else if (!pressed.has(action)) {
        pressed.add(action);
        fire(action);
      }
    },
    stick,
    modifier: () => (shift ? MOD.THROWN : 0) | (BRUSH_CYCLE[brushIndex] ?? 0),
    brush: () => BRUSH_CYCLE[brushIndex] ?? 0,
    release: forget,
    /** Which keys are down. For the console handle in `game.ts` only. */
    inspect: () => [...down],
  };
}
