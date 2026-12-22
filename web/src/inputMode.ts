/**
 * What the player is playing with, as last seen: it decides which words the
 * lesson uses and whether the touch buttons are up. Written on `<body>` too, so
 * the stylesheet can follow.
 */

export type InputMode = "mouse" | "touch" | "pad";

let mode: InputMode =
  typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches
    ? "touch"
    : "mouse";
document.body.dataset.input = mode;

export const inputMode = (): InputMode => mode;

export function noteInput(next: InputMode): void {
  if (next === mode) return;
  mode = next;
  document.body.dataset.input = next;
}

const fromPointer = (ev: PointerEvent): void =>
  noteInput(ev.pointerType === "touch" ? "touch" : "mouse");
addEventListener("pointerdown", fromPointer, true);
addEventListener(
  "pointermove",
  (ev) => {
    // A mouse lying still can report a move of nothing when the page changes
    // under it; that is not somebody reaching for the mouse.
    if (ev.movementX !== 0 || ev.movementY !== 0) fromPointer(ev);
  },
  true,
);
