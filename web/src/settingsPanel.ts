/**
 * The settings, as a card over whatever card opened it.
 *
 * Reached from the title and from the pause. It changes values and nothing
 * else: who reads them follows by itself (`settings.ts`, `bindings.ts`), except
 * for the picture quality, which decides how the renderer is built and so waits
 * for the page to load again — the panel says so and offers it.
 */

import { ACTIONS, type Action, actionName, bind, keyName, resetBindings } from "./bindings";
import { type Quality, setSetting, settings } from "./settings";

export interface VolumeControl {
  /** Current level, 0..1. */
  get(): number;
  /** Apply and remember a new level. */
  set(v: number): void;
}

const QUALITY: readonly [Quality, string][] = [
  [0, "Automatisch"],
  [1, "Niedrig"],
  [2, "Hoch"],
];

let open: HTMLDivElement | null = null;

export const settingsOpen = (): boolean => open !== null;

export function openSettings(volume: VolumeControl): void {
  if (open) return;
  const opener = document.activeElement;
  const el = document.createElement("div");
  open = el;
  el.className = "overlay settings-card";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", "Einstellungen");
  // Static text only; every value below is set as a property.
  el.innerHTML = `
    <div>
      <h2>Einstellungen</h2>
      <p class="volume">
        <label for="volume">Lautstärke</label>
        <input id="volume" type="range" min="0" max="100" step="1" />
        <output for="volume"></output>
      </p>
      <p class="level" data-row="quality"><span>Bild</span></p>
      <p class="reload" hidden>Gilt, sobald die Seite neu lädt. <button type="button">Neu laden</button></p>
      <label class="switch"><input type="checkbox" data-flag="calm" />
        <span>Weniger Bewegung<small>kein Wackeln, keine Kamerafahrten</small></span></label>
      <label class="switch"><input type="checkbox" data-flag="contrast" />
        <span>Deutlichere Farben<small>Gold gegen Indigo, für Rot-Grün-Schwäche</small></span></label>
      <label class="switch"><input type="checkbox" data-flag="lesson" />
        <span>Einführung zeigen<small>die Aufgaben am Anfang der nächsten Runde</small></span></label>
      <h3>Tasten</h3>
      <div class="bindings"></div>
      <p class="bind-note" role="status">Klick auf eine Taste, dann drück die neue.</p>
      <div class="settings-end">
        <button type="button" class="reset-keys">Tasten zurücksetzen</button>
        <button type="button" class="start close">Fertig</button>
      </div>
    </div>`;
  const find = <T extends HTMLElement>(selector: string): T => el.querySelector<T>(selector)!;

  const slider = find<HTMLInputElement>("#volume");
  const output = find<HTMLOutputElement>("output");
  slider.value = String(Math.round(volume.get() * 100));
  output.textContent = `${slider.value}%`;
  slider.addEventListener("input", () => {
    volume.set(Number(slider.value) / 100);
    output.textContent = `${slider.value}%`;
  });

  // `tier=` in the address beats the setting, so a choice made here clears it.
  const loaded = settings.quality;
  const reload = find<HTMLElement>(".reload");
  const qualityButtons = QUALITY.map(([value, name]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = name;
    b.addEventListener("click", () => {
      setSetting("quality", value);
      const url = new URL(location.href);
      url.searchParams.delete("tier");
      history.replaceState(null, "", url);
      reload.hidden = value === loaded;
      mark();
    });
    find("[data-row=quality]").append(b);
    return { b, value };
  });
  const mark = (): void => {
    for (const { b, value } of qualityButtons) {
      b.classList.toggle("chosen", settings.quality === value);
      b.setAttribute("aria-pressed", String(settings.quality === value));
    }
  };
  mark();
  reload.querySelector("button")?.addEventListener("click", () => location.reload());

  const flags: Record<string, [() => boolean, (on: boolean) => void]> = {
    calm: [() => settings.calm, (on) => setSetting("calm", on)],
    contrast: [() => settings.contrast, (on) => setSetting("contrast", on)],
    lesson: [() => !settings.lessonDone, (on) => setSetting("lessonDone", !on)],
  };
  for (const box of el.querySelectorAll<HTMLInputElement>("[data-flag]")) {
    const [get, set] = flags[box.dataset.flag ?? ""] ?? [];
    if (!get || !set) continue;
    box.checked = get();
    box.addEventListener("change", () => set(box.checked));
  }

  // --- keys -----------------------------------------------------------------
  const note = find<HTMLElement>(".bind-note");
  const list = find<HTMLElement>(".bindings");
  let waiting: Action | null = null;
  const keyButtons = new Map<Action, HTMLButtonElement>();
  const renderKeys = (): void => {
    for (const [action, b] of keyButtons) {
      b.textContent = waiting === action ? "…" : keyName(action);
      b.classList.toggle("chosen", waiting === action);
    }
  };
  for (const action of ACTIONS) {
    const row = document.createElement("div");
    const name = document.createElement("span");
    name.textContent = actionName(action);
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", `Taste für ${actionName(action)}`);
    b.addEventListener("click", () => {
      waiting = action;
      note.textContent = `Neue Taste für „${actionName(action)}“ drücken, Esc bricht ab.`;
      renderKeys();
    });
    row.append(name, b);
    list.append(row);
    keyButtons.set(action, b);
  }
  renderKeys();
  find(".reset-keys").addEventListener("click", () => {
    waiting = null;
    resetBindings();
    note.textContent = "Alle Tasten sind wieder wie am Anfang.";
    renderKeys();
  });

  const close = (): void => {
    removeEventListener("keydown", onKey, true);
    el.remove();
    open = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  };
  // First in line and last: nothing behind this card may hear a key meant for it.
  const onKey = (ev: KeyboardEvent): void => {
    ev.stopImmediatePropagation();
    if (waiting) {
      ev.preventDefault();
      if (ev.repeat) return;
      if (ev.key === "Escape") note.textContent = "Nichts geändert.";
      else if (bind(waiting, ev.code)) {
        note.textContent = `„${actionName(waiting)}“ liegt jetzt auf ${keyName(waiting)}.`;
      } else {
        note.textContent = "Diese Taste geht nicht. Nimm einen Buchstaben oder die Leertaste.";
        return;
      }
      waiting = null;
      renderKeys();
      return;
    }
    if (ev.key === "Escape") {
      close();
      return;
    }
    if (ev.key !== "Tab") return;
    // Keep the focus on the card: behind it is another card with buttons.
    const items = [...el.querySelectorAll<HTMLElement>("button, input")].filter(
      (i) => i.offsetParent !== null,
    );
    const first = items[0];
    const last = items[items.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last?.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first?.focus();
    }
  };
  addEventListener("keydown", onKey, true);
  const done = find<HTMLButtonElement>(".close");
  done.addEventListener("click", close);
  document.body.append(el);
  done.focus({ preventScroll: true });
}
