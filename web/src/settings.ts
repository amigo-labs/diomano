/**
 * What the player chose in the settings panel, read by whoever draws.
 *
 * Plain values with a change callback, so the panel (`settingsPanel.ts`) knows
 * nothing about the renderer and the renderer nothing about the panel. Imports
 * only the storage helper: the title card shows the panel before anything heavy
 * is loaded.
 */

import { KEY, remember, remembered, rememberedFlag } from "./storage";

/** 0 lets the game decide, 1 and 2 are the renderer's tiers. */
export type Quality = 0 | 1 | 2;

const listeners: (() => void)[] = [];

const prefersCalm = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  quality: remembered<Quality>(
    KEY.quality,
    (raw) => (raw === "0" ? 0 : raw === "1" ? 1 : raw === "2" ? 2 : null),
    0,
  ),
  /** No camera shake, no tours, no pulsing. The system's own wish is the default. */
  calm: rememberedFlag(KEY.calm, prefersCalm()),
  /** Team and warning colours that differ in brightness as well as in hue. */
  contrast: rememberedFlag(KEY.contrast, false),
  /** Whether the guided opening has been played through, or skipped. */
  lessonDone: rememberedFlag(KEY.lesson, false),
};

export const settings: Readonly<typeof state> = state;

const flag = (on: boolean): string => (on ? "1" : "0");

export function setSetting<K extends keyof typeof state>(key: K, value: (typeof state)[K]): void {
  if (state[key] === value) return;
  state[key] = value;
  if (key === "quality") remember(KEY.quality, String(value));
  else if (key === "calm") remember(KEY.calm, flag(state.calm));
  else if (key === "contrast") remember(KEY.contrast, flag(state.contrast));
  else remember(KEY.lesson, flag(state.lessonDone));
  for (const fn of listeners) fn();
}

/** Called after every change; the listener lives as long as the page. */
export function onSettings(fn: () => void): void {
  listeners.push(fn);
}
