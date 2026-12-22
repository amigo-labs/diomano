/**
 * Fingers. One turns the planet, two come closer, a tap puts the hand down, and
 * the buttons at the bottom do the work where the hand is.
 *
 * Holding a finger on the ground to raise it, as the mouse does, would hide the
 * very cell being raised and leave no gesture for turning the planet. With the
 * work on buttons one thumb steers and the other builds.
 */

import type { Action } from "./bindings";
import type { OrbitCamera } from "./camera";
import type { Hand } from "./hand";
import type { Keys } from "./keys";

/** Pixels a finger may stray and still have tapped. */
const TAP_SLOP = 10;
const TAP_MS = 350;

export function createTouch(
  canvas: HTMLCanvasElement,
  camera: OrbitCamera,
  hand: Hand,
  keys: Keys,
): void {
  const fingers = new Map<number, { x: number; y: number }>();
  let startX = 0;
  let startY = 0;
  let startT = 0;
  let tap = false;

  /** Middle of the fingers, and how far apart the first two are. */
  const spread = (): { x: number; y: number; gap: number } => {
    const [a, b] = [...fingers.values()];
    if (!a) return { x: 0, y: 0, gap: 0 };
    if (!b) return { x: a.x, y: a.y, gap: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType !== "touch") return;
    canvas.setPointerCapture(ev.pointerId);
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    tap = fingers.size === 1;
    startX = ev.clientX;
    startY = ev.clientY;
    startT = performance.now();
  });
  canvas.addEventListener("pointermove", (ev) => {
    const finger = fingers.get(ev.pointerId);
    if (!finger) return;
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > TAP_SLOP) tap = false;
    const before = spread();
    finger.x = ev.clientX;
    finger.y = ev.clientY;
    if (tap) return;
    const after = spread();
    camera.orbitBy(after.x - before.x, after.y - before.y);
    if (before.gap > 20 && after.gap > 20) camera.zoomBy(after.gap / before.gap);
  });
  const lift = (ev: PointerEvent): void => {
    if (!fingers.delete(ev.pointerId)) return;
    if (ev.type === "pointerup" && tap && performance.now() - startT < TAP_MS) {
      hand.aim(ev.clientX, ev.clientY);
    }
    tap = false;
  };
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);

  const bar = document.createElement("div");
  bar.className = "touch-bar";
  bar.dataset.block = "";
  const add = (action: Action, text: string, sign: string): void => {
    const b = document.createElement("button");
    b.type = "button";
    b.tabIndex = -1;
    b.className = `touch-${action}`;
    const mark = document.createElement("b");
    mark.textContent = sign;
    mark.setAttribute("aria-hidden", "true");
    b.append(mark, text);
    b.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      b.setPointerCapture(ev.pointerId);
      b.classList.add("down");
      keys.virtual(action, true);
    });
    const up = (): void => {
      b.classList.remove("down");
      keys.virtual(action, false);
    };
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
    b.addEventListener("lostpointercapture", up);
    b.addEventListener("contextmenu", (ev) => ev.preventDefault());
    bar.append(b);
  };
  add("lower", "Erde holen", "▼");
  add("raise", "Aufschütten", "▲");
  add("menu", "Kräfte", "✦");
  add("brush", "Größe", "◎");
  document.body.append(bar);
}
