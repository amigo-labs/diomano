/**
 * Which key does what, and what each is called on screen.
 *
 * The game asks for *actions* ("raise", "menu"); this module says which physical
 * keys (`KeyboardEvent.code`) mean them. Everything that names a key to the
 * player reads it here too, so a key the player moved is called by its new name
 * in the lesson, on the F1 card and in the settings.
 *
 * Touch buttons and the gamepad press the same actions through `keys.virtual`,
 * so there is one path from "the player wants to raise" to the hand.
 */

import { KEY, remember, remembered } from "./storage";

export type Action =
  | "raise"
  | "lower"
  | "menu"
  | "brush"
  | "home"
  | "enemy"
  | "orbitUp"
  | "orbitLeft"
  | "orbitDown"
  | "orbitRight"
  | "zoomIn"
  | "zoomOut"
  | "pause"
  | "mute";

interface Default {
  code: string;
  /** For the settings panel. */
  name: string;
  /** Works as well, and cannot be moved. */
  also?: string;
}

const DEFAULTS: Readonly<Record<Action, Default>> = {
  raise: { code: "KeyR", name: "Land aufschütten" },
  lower: { code: "KeyF", name: "Erde holen" },
  menu: { code: "Space", name: "Kräfte" },
  brush: { code: "KeyB", name: "Pinselgröße" },
  home: { code: "KeyH", name: "Zu deinem Volk" },
  enemy: { code: "KeyG", name: "Zum Gegner" },
  orbitUp: { code: "KeyW", name: "Planet drehen: hoch", also: "ArrowUp" },
  orbitLeft: { code: "KeyA", name: "Planet drehen: links", also: "ArrowLeft" },
  orbitDown: { code: "KeyS", name: "Planet drehen: runter", also: "ArrowDown" },
  orbitRight: { code: "KeyD", name: "Planet drehen: rechts", also: "ArrowRight" },
  zoomIn: { code: "KeyQ", name: "Näher" },
  zoomOut: { code: "KeyE", name: "Weiter weg" },
  pause: { code: "KeyP", name: "Pause" },
  mute: { code: "KeyM", name: "Stumm" },
};

export const ACTIONS = Object.keys(DEFAULTS) as readonly Action[];

export const actionName = (action: Action): string => DEFAULTS[action].name;

/** Keys that keep their one meaning: the arrows, the digits of the power menu, the browser's. */
const BINDABLE =
  /^(Key[A-Z]|Space|Comma|Period|Slash|Semicolon|Quote|Bracket(Left|Right)|Backquote|Backslash|IntlBackslash|Numpad[0-9])$/;

const moved: Partial<Record<Action, string>> = remembered(
  KEY.bindings,
  (raw) => {
    const out: Partial<Record<Action, string>> = {};
    const seen = new Set<string>();
    try {
      const stored = JSON.parse(raw) as Record<string, unknown>;
      for (const action of ACTIONS) {
        const code = stored[action];
        if (typeof code === "string" && BINDABLE.test(code)) out[action] = code;
      }
    } catch {
      return null;
    }
    // Two actions on one key would be a stored mistake nobody could see.
    for (const action of ACTIONS) {
      const code = out[action] ?? DEFAULTS[action].code;
      if (seen.has(code)) return null;
      seen.add(code);
    }
    return out;
  },
  {},
);

const primary = (action: Action): string => moved[action] ?? DEFAULTS[action].code;

let byCode = new Map<string, Action>();
const index = (): void => {
  byCode = new Map();
  for (const action of ACTIONS) {
    byCode.set(primary(action), action);
    const also = DEFAULTS[action].also;
    if (also) byCode.set(also, action);
  }
};
index();

/** What a key means, or undefined if the game does not use it. */
export const actionOf = (code: string): Action | undefined => byCode.get(code);

/**
 * Put `action` on `code`. Whatever sat there takes the key `action` had, so no
 * action is ever without one. False if the key cannot be used.
 */
export function bind(action: Action, code: string): boolean {
  if (!BINDABLE.test(code)) return false;
  const other = ACTIONS.find((a) => a !== action && primary(a) === code);
  if (other) moved[other] = primary(action);
  moved[action] = code;
  remember(KEY.bindings, JSON.stringify(moved));
  index();
  return true;
}

export function resetBindings(): void {
  for (const action of ACTIONS) delete moved[action];
  remember(KEY.bindings, "{}");
  index();
}

/** Chromium can say what is printed on the player's keys; elsewhere the US name is shown. */
let printed: { get(code: string): string | undefined } | null = null;
const keyboard = (
  navigator as Navigator & {
    keyboard?: { getLayoutMap?(): Promise<{ get(code: string): string | undefined }> };
  }
).keyboard;
keyboard?.getLayoutMap?.().then(
  (map) => {
    printed = map;
  },
  () => {
    // Refused in some embeddings; the US names stand in.
  },
);

const NAMES: Readonly<Record<string, string>> = {
  Space: "Leertaste",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  Backslash: "\\",
  IntlBackslash: "<",
};

/** What the key for `action` is called. */
export function keyName(action: Action): string {
  const code = primary(action);
  if (code === "Space") return "Leertaste";
  const label = printed?.get(code);
  if (label) return label.toUpperCase();
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
  return NAMES[code] ?? code;
}

/** The whole control list for mouse and keyboard: the F1 card and the title card. */
export function controls(): [string, string][] {
  const k = keyName;
  return [
    ["Linke Maustaste", "Land aufschütten (halten)"],
    ["Rechte Maustaste", "Erde holen (halten), auf Wasser oder Lava davon schöpfen"],
    [`${k("menu")} / Mittelklick`, "Kräfte; 1 bis 7 wählt aus"],
    [
      `${k("orbitUp")} ${k("orbitLeft")} ${k("orbitDown")} ${k("orbitRight")} / Pfeile / mittlere Taste ziehen`,
      "Planet drehen",
    ],
    [`Mausrad / ${k("zoomIn")} ${k("zoomOut")}`, "näher / weiter weg"],
    [`${k("home")} / ${k("enemy")}`, "zu deinem Volk / zum Gegner"],
    [`${k("raise")} / ${k("lower")}`, "aufschütten / Erde holen ohne Maus"],
    [`${k("brush")} / Umschalt`, "Pinselgröße / größerer Umkreis"],
    [`${k("pause")}`, "Pause und Einstellungen"],
    [`+ / − / ${k("mute")}`, "lauter / leiser / stumm"],
    ["F1", "diese Übersicht"],
  ];
}

/** The same for fingers and for a gamepad. */
export const TOUCH_CONTROLS: readonly [string, string][] = [
  ["Ein Finger", "Planet drehen"],
  ["Zwei Finger", "näher / weiter weg"],
  ["Tippen", "Hand dorthin setzen"],
  ["Knöpfe unten", "aufschütten, Erde holen, Kräfte"],
];

export const PAD_CONTROLS: readonly [string, string][] = [
  ["Linker Stick", "Planet drehen"],
  ["Rechter Stick", "näher / weiter weg"],
  ["RT / LT", "Land aufschütten / Erde holen"],
  ["A", "Kräfte öffnen, auswählen"],
  ["B", "schließen, Pinselgröße"],
  ["Y / X", "zu deinem Volk / zum Gegner"],
  ["Start", "Pause"],
];
