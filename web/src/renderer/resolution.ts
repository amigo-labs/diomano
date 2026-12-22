/**
 * How many pixels to draw, decided by how long they take.
 *
 * The client cannot know what it runs on, and on a slow machine the picture is
 * better a little soft at sixty frames than crisp at twenty-five. So it starts
 * at full resolution, steps down when frames run late, and tries one step up
 * again after a while. A step up that fails doubles the wait for the next, so a
 * machine between two steps settles on the lower instead of swinging.
 *
 * Only the canvas shrinks; the HUD is HTML and stays sharp.
 */

/** Shares of the full pixel ratio, best first. */
const STEPS = [1, 0.85, 0.7, 0.58] as const;
/** Milliseconds a frame may take, on average, before it counts as late. */
const LATE_MS = 21;
/** And below which there may be room for more. Just over a 60 Hz frame. */
const EASY_MS = 17.6;
/** Frames to let pass first: shaders are still compiling. */
const WARM_UP = 90;
/** Frames per verdict. */
const WINDOW = 45;
const FIRST_RETRY_MS = 8_000;
const LONGEST_RETRY_MS = 120_000;
/** A gap this long is a tab coming back or a stall, not a slow picture. */
const STALL_MS = 250;

export interface Resolution {
  /** Share of the full pixel ratio to draw at. */
  readonly scale: number;
  /** Note one frame. True when `scale` has just changed. */
  frame(dtMs: number): boolean;
}

export function createResolution(): Resolution {
  let step = 0;
  let warmUp = WARM_UP;
  let sum = 0;
  let frames = 0;
  let easyFor = 0;
  let retry = FIRST_RETRY_MS;
  /** Whether the last change was a step up that has not yet proved itself. */
  let trying = false;

  return {
    get scale(): number {
      return STEPS[step] ?? 1;
    },
    frame(dtMs: number): boolean {
      if (dtMs <= 0 || dtMs > STALL_MS) return false;
      if (warmUp > 0) {
        warmUp -= 1;
        return false;
      }
      sum += dtMs;
      frames += 1;
      if (frames < WINDOW) return false;
      const mean = sum / frames;
      const span = sum;
      sum = 0;
      frames = 0;

      if (mean > LATE_MS) {
        easyFor = 0;
        if (trying) retry = Math.min(retry * 2, LONGEST_RETRY_MS);
        trying = false;
        if (step >= STEPS.length - 1) return false;
        step += 1;
        return true;
      }
      trying = false;
      easyFor = mean < EASY_MS ? easyFor + span : 0;
      if (step === 0 || easyFor < retry) return false;
      easyFor = 0;
      step -= 1;
      trying = true;
      return true;
    },
  };
}
