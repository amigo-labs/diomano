/**
 * The gamepad. It has no pointer, so the hand stays in the middle of the screen
 * and the planet turns under it.
 *
 * Polled on its own frame clock and not from the game loop: the loop stands
 * still while the match is paused, and Start has to end the pause.
 *
 * Buttons go in as the actions of `bindings.ts`, exactly as keys do. On a card
 * (title, pause, end, settings) the d-pad moves the focus and A presses.
 */

import type { Action } from "./bindings";
import type { Hand } from "./hand";
import { inputMode, noteInput } from "./inputMode";
import type { Keys } from "./keys";
import type { Radial } from "./radial";

const DEAD = 0.18;

/** Indices of the standard mapping (w3c.github.io/gamepad). */
const B = { a: 0, b: 1, x: 2, y: 3, lt: 6, rt: 7, start: 9, up: 12, down: 13, left: 14, right: 15 };

const HELD: readonly [number, Action][] = [
  [B.rt, "raise"],
  [B.lt, "lower"],
];
const PRESSED: readonly [number, Action][] = [
  [B.y, "home"],
  [B.x, "enemy"],
  [B.b, "brush"],
  [B.a, "menu"],
  [B.start, "pause"],
];

const axis = (v: number | undefined): number => {
  const a = Math.abs(v ?? 0);
  return a < DEAD ? 0 : (Math.sign(v ?? 0) * (a - DEAD)) / (1 - DEAD);
};

/** The controls on whichever card is on top, in order. */
function focusables(): HTMLElement[] {
  const card = [...document.querySelectorAll<HTMLElement>(".overlay:not(.overlay-hidden)")].pop();
  if (!card) return [];
  return [
    ...card.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, summary"),
  ].filter((el) => el.offsetParent !== null);
}

export function createGamepad(hand: Hand, keys: Keys, radial: Radial): void {
  let before: boolean[] = [];

  const onCard = (hit: (i: number) => boolean, items: HTMLElement[]): void => {
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = hit(B.down) || hit(B.right) ? 1 : hit(B.up) || hit(B.left) ? -1 : 0;
    if (step !== 0) items[(at + step + items.length) % items.length]?.focus();
    if (hit(B.a)) (items[at] ?? items[0])?.click();
    if (hit(B.start)) keys.virtual("pause", true);
    if (hit(B.b)) dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }));
  };

  const poll = (): void => {
    const pad = navigator.getGamepads().find((p) => p?.connected);
    if (!pad) {
      // Pulled out with the trigger down: nothing will ever report it released.
      if (before.length > 0) keys.release();
      before = [];
      return;
    }
    const now = pad.buttons.map((b) => b.pressed || b.value > 0.4);
    const hit = (i: number): boolean => (now[i] ?? false) && !before[i];
    const [lx, ly, , ry] = [0, 1, 2, 3].map((i) => axis(pad.axes[i]));
    const active = now.some(Boolean) || lx !== 0 || ly !== 0 || ry !== 0;
    if (active) noteInput("pad");
    if (inputMode() !== "pad") {
      // The mouse took over: let go of whatever the pad was still holding.
      if (before.some(Boolean)) keys.release();
      before = now;
      return;
    }
    const items = focusables();
    keys.virtual("pause", false);
    if (items.length > 0) {
      keys.stick.turn = 0;
      keys.stick.lift = 0;
      keys.stick.zoom = 0;
      onCard(hit, items);
      before = now;
      return;
    }
    if (radial.open) {
      keys.stick.turn = 0;
      keys.stick.lift = 0;
      if (Math.hypot(lx ?? 0, ly ?? 0) > 0.5) radial.pointTo(Math.atan2(ly ?? 0, lx ?? 0));
      if (hit(B.a)) radial.choose();
      if (hit(B.b)) radial.close();
      before = now;
      return;
    }
    if (active) hand.aim(innerWidth / 2, innerHeight * 0.56);
    keys.stick.turn = lx ?? 0;
    keys.stick.lift = ly ?? 0;
    keys.stick.zoom = -(ry ?? 0);
    for (const [i, action] of HELD) keys.virtual(action, now[i] ?? false);
    // On the press only: the A that chose a power must not, still down a frame
    // later, open the menu again.
    for (const [i, action] of PRESSED) {
      if (hit(i)) keys.virtual(action, true);
      else if (!now[i]) keys.virtual(action, false);
    }
    before = now;
  };

  const frame = (): void => {
    if (!document.hidden) poll();
    requestAnimationFrame(frame);
  };
  // Nothing to ask until one is plugged in and touched.
  addEventListener("gamepadconnected", () => requestAnimationFrame(frame), { once: true });
}
