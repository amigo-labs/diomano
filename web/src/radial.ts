/**
 * The radial power menu. HANDOFF §8.
 *
 * The space bar, or a middle-*click* on the planet (a press that neither
 * strays nor lingers — middle-*drag* is the camera orbit), opens a ring of the
 * castable powers around the cursor. The magnet is the first of them: the left
 * and right buttons build and dig (`hand.ts`), so no button is left to tell a
 * click from a hold on. Clicking a power casts it at the cell that was under the
 * cursor when the menu opened: the menu covers that ground, so the target is
 * snapshotted at open time rather than re-picked under the slices. Flood,
 * champion and armageddon ignore the target in the sim anyway.
 *
 * The menu is transient — it exists only between its opening and its
 * close — which is the shape §8's "no HUD" leaves room for after the gesture
 * alphabet it originally described was retired in favour of this.
 *
 * Costs and enablement come from the wasm exports, not from mirrored tables:
 * a map manifest can change both, and a menu that promises what the sim then
 * refuses is worse than no menu. A slice the player cannot afford is greyed
 * live (the sim keeps ticking while the menu is open, so affordability can
 * change under it); clicking it is the same diegetic "no" as any refused
 * cast. Armageddon keeps its friction: it asks for a second, confirming
 * click — the 2-second hold it used to cost died with the gestures, and the
 * irreversible verb must not become the cheapest one to reach (§8).
 */

import type { Hand, Target } from "./hand";
import { inputMode } from "./inputMode";
import type { Keys } from "./keys";
import type { Sim } from "./main";
import { MOD, POWER, VERB } from "./verbs";

/** What makes a middle press a click rather than an orbit: slop and patience. */
const CLICK_SLOP_SQ = 5 * 5;
const CLICK_MAX_MS = 400;

/**
 * Distance from the open point to each slice's centre, in pixels.
 *
 * 120 was set against a 13px label in an 86px box. At the legible size the
 * boxes are ~120px wide, and six of them on a 120px ring have a 120px chord
 * between neighbours — they overlapped, which is half of why the menu was hard
 * to read at all. At 168 the tightest case (seven powers enabled) leaves a
 * 146px chord, so nothing touches. 196 since: at 168 the hub's text box ran
 * under the two slices beside it.
 */
const RING_RADIUS = 196;
/** Half a slice, which has to stay on screen beyond the ring. */
const SLICE_HALF = 66;

/** `powers::FLOOD_CAP`: past it a flood costs its mana and lifts nothing. */
const FLOOD_CAP = 32;
/** `WALKER_CHAMPION` in the simulation. */
const WALKER_CHAMPION = 1 << 2;

/** How long the armageddon confirm state waits for its second click. */
const CONFIRM_MS = 1500;

/** One castable power: its slice label, verb, and manifest index. */
interface Entry {
  verb: number;
  power: number;
  name: string;
  blurb: string;
}

/** Ordered by cost, so the ring reads as an escalation. German (Phase 9). */
const ENTRIES: Entry[] = [
  {
    verb: VERB.MAGNET,
    power: POWER.MAGNET,
    name: "Magnet",
    blurb: "Dein Volk zieht dorthin und kämpft, wenn es auf den Gegner trifft.",
  },
  {
    verb: VERB.EARTHQUAKE,
    power: POWER.EARTHQUAKE,
    name: "Beben",
    blurb: "Zerbricht den Boden. Dörfer darauf verfallen.",
  },
  {
    verb: VERB.SWAMP,
    power: POWER.SWAMP,
    name: "Sumpf",
    blurb: "Verschlingt, wer hineinläuft. Das Land zählt nicht mehr.",
  },
  {
    verb: VERB.VOLCANO,
    power: POWER.VOLCANO,
    name: "Vulkan",
    blurb: "Lava, die Land frisst und langsam erkaltet.",
  },
  {
    verb: VERB.FLOOD,
    power: POWER.FLOOD,
    name: "Flut",
    blurb: "Hebt das Meer, überall und für immer. Schließt das Riff.",
  },
  {
    verb: VERB.CHAMPION,
    power: POWER.CHAMPION,
    name: "Held",
    blurb: "Erhebt deinen stärksten Wanderer.",
  },
  {
    verb: VERB.ARMAGEDDON,
    power: POWER.ARMAGEDDON,
    name: "Armageddon",
    blurb: "Ruft sofort die letzte, größte Welle.",
  },
];

export interface Radial {
  /** Start listening for the opening middle click and Space. Called once the match runs. */
  attach(): void;
  /** Per-frame refresh while open: affordability, charges, modifier line. */
  sync(): void;
  /** Light up the slice lying in this direction (screen angle, 0 right). For a stick. */
  pointTo(angle: number): void;
  /** Cast the lit slice. */
  choose(): void;
  /** True while the menu is on screen (the camera does not care, but tests might). */
  readonly open: boolean;
  /**
   * Dismiss the menu if it is open. A restart calls this: the backdrop, the
   * snapshotted target and the hand's suppression must not outlive the match.
   */
  close(): void;
}

export interface RadialActions {
  /** Push the chosen verb at the snapshotted cell. */
  cast(verb: number, modifier: number, target: Target): void;
  /** The diegetic "no": refusal sound and the hand's red flash. */
  refuse(reason: string): void;
}

export function createRadial(
  canvas: HTMLCanvasElement,
  sim: Sim,
  player: number,
  hand: Hand,
  keys: Keys,
  actions: RadialActions,
  /** Whether the match is running and not paused. */
  enabled: () => boolean,
): Radial {
  let backdrop: HTMLDivElement | null = null;
  let hub: HTMLDivElement | null = null;
  let slices: { el: HTMLDivElement; entry: Entry }[] = [];
  let target: Target | null = null;
  /** Modifier bits as currently held, mirrored into the hub line. */
  let mods = 0;
  /** Non-null while the armageddon slice waits for its confirming click. */
  let confirmUntil = 0;
  let hovered: Entry | null = null;
  /** Mana a second, measured, so a price can be a time. */
  let income = 0;
  let sampleAt = -1;
  let sampleMana = 0;
  /** Mana as last written into the hub, so `sync` only rewrites when it moves. */
  let hubMana = -1;

  // Middle-button click detection, alongside the camera's middle-drag orbit.
  let downX = 0;
  let downY = 0;
  let downT = 0;
  let tracking = false;

  const close = (): void => {
    backdrop?.remove();
    backdrop = null;
    hub = null;
    slices = [];
    target = null;
    confirmUntil = 0;
    hovered = null;
    lit = null;
    hubMana = -1;
    hand.setSuppressed(false);
  };

  const modLine = (): string => {
    const parts: string[] = [];
    if (mods & MOD.THROWN) parts.push("geworfen");
    if (mods & MOD.EXTREME) parts.push("extrem");
    else if (mods & MOD.INCREASED) parts.push("verstärkt");
    return parts.length > 0 ? parts.join(" · ") : "";
  };

  /**
   * The hub: what the hovered power does, which modifiers are held, and how much
   * mana there is to spend.
   *
   * The mana line is the one readout §8's "no HUD" leaves room for — it lives
   * inside a menu that exists only while it is held open. Without it every slice
   * quoted a price with nothing to compare it against: the palm's glow says
   * "roughly this much", which is enough to feel and useless for deciding
   * between a 260 and a 600.
   */
  const renderHub = (): void => {
    if (!hub) return;
    const blurb = hovered
      ? hovered.blurb
      : inputMode() === "touch"
        ? "Tippe eine Kraft an, dann noch einmal zum Wirken."
        : "Wirkt dort, wo deine Hand war.";
    const line = modLine();
    const no = hovered ? obstacle(hovered) : null;
    hubMana = sim.e.dio_mana(player);
    // Fixed strings and numbers only.
    hub.innerHTML =
      `${blurb}${no ? `<div class="why">${no.long}</div>` : ""}` +
      `${line ? `<div class="mods">${line}</div>` : ""}` +
      `<div class="mana">${hubMana} Mana</div>`;
  };

  /**
   * Why this power cannot be used now, or null if it can. The same conditions
   * `powers::apply` checks, said before the click instead of after it.
   */
  const obstacle = (entry: Entry): { short: string; long: string } | null => {
    if (entry.verb === VERB.FLOOD && sim.e.dio_sea_level() - sim.e.dio_tide_offset() >= FLOOD_CAP) {
      return { short: "Meer ist oben", long: "Das Meer steht schon so hoch, wie es geht." };
    }
    if (
      entry.verb === VERB.CHAMPION &&
      !sim.walkers().some((w) => w.owner === player && (w.flags & WALKER_CHAMPION) === 0)
    ) {
      return { short: "niemand unterwegs", long: "Kein Wanderer da, der Held werden könnte." };
    }
    if (entry.verb === VERB.ARMAGEDDON) {
      const phase = sim.e.dio_tide_phase();
      if (phase === 4 || (sim.e.dio_tide_wave() >= sim.e.dio_wave_count() - 1 && phase !== 0)) {
        return { short: "zu spät", long: "Die letzte Welle ist schon unterwegs." };
      }
    }
    const short = sim.e.dio_power_cost(entry.power) - sim.e.dio_mana(player);
    if (short <= 0 || sim.e.dio_free_uses(player, entry.power) > 0) return null;
    const secs = income > 0.05 ? Math.ceil(short / income) : 0;
    const wait =
      secs === 0 || secs > 3599
        ? ""
        : ` in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    return {
      short: `noch ${short}${wait}`,
      long: `Dir fehlen ${short} Mana${wait ? `, bereit${wait}` : ""}. Je mehr Dörfer, desto schneller.`,
    };
  };

  /** Follow the mana, whether the menu is open or not. Spending is not income. */
  const measure = (): void => {
    const tick = sim.e.dio_tick_count();
    const mana = sim.e.dio_mana(player);
    if (sampleAt < 0 || tick < sampleAt || mana < sampleMana) {
      sampleAt = tick;
      sampleMana = mana;
      return;
    }
    const span = tick - sampleAt;
    if (span < 150) return;
    const rate = ((mana - sampleMana) * sim.e.dio_tick_hz()) / span;
    income = income === 0 ? rate : income * 0.6 + rate * 0.4;
    sampleAt = tick;
    sampleMana = mana;
  };

  /** What each slice last rendered, so `sync` rewrites only what moved. */
  const rendered = new WeakMap<HTMLDivElement, string>();

  const renderSlice = (el: HTMLDivElement, entry: Entry): void => {
    const cost = sim.e.dio_power_cost(entry.power);
    const charges = sim.e.dio_free_uses(player, entry.power);
    const confirming = entry.verb === VERB.ARMAGEDDON && performance.now() < confirmUntil;
    const no = obstacle(entry);
    el.classList.toggle("disabled", no !== null);
    el.classList.toggle("lit", hovered === entry);
    el.classList.toggle("confirm", confirming);
    const label = confirming ? "Bestätigen?" : entry.name;
    const chargeMark =
      charges > 0 ? ` <span class="charge">●${charges > 1 ? charges : ""}</span>` : "";
    const html =
      `${label}<span class="cost">${cost} Mana${chargeMark}</span>` +
      `${no ? `<span class="why">${no.short}</span>` : ""}`;
    // The same discipline the hub keeps: `innerHTML` at frame rate tears down
    // and re-parses the children sixty times a second for text that changes
    // once in a while.
    if (rendered.get(el) === html) return;
    rendered.set(el, html);
    el.innerHTML = html;
  };

  /** The slice chosen by a finger or a stick, as opposed to hovered by a mouse. */
  let lit: Entry | null = null;
  const light = (entry: Entry): void => {
    lit = entry;
    hovered = entry;
    renderHub();
  };

  const use = (entry: Entry, el: HTMLDivElement): void => {
    const no = obstacle(entry);
    if (no) {
      actions.refuse(no.long);
      return;
    }
    if (entry.verb === VERB.ARMAGEDDON && performance.now() >= confirmUntil) {
      confirmUntil = performance.now() + CONFIRM_MS;
      renderSlice(el, entry);
      return;
    }
    if (target) actions.cast(entry.verb, keys.modifier(), target);
    close();
  };

  const openAt = (x: number, y: number): void => {
    const at = hand.target();
    if (!at) {
      // A menu opened over empty space would cast into nothing; same diegetic
      // refusal the gestures gave a stroke over the void.
      actions.refuse("Ziele auf den Planeten");
      return;
    }
    target = at;
    mods = keys.modifier();
    // The target cell is snapshotted above, so the hand has nothing left to
    // show — and it is the brightest thing on screen, sitting exactly where the
    // labels are about to go.
    hand.setSuppressed(true);

    backdrop = document.createElement("div");
    backdrop.className = "radial";
    // Keep the whole ring on screen when opened near an edge.
    const ringX = Math.min(RING_RADIUS, innerWidth / 2 - SLICE_HALF);
    const ringY = Math.min(RING_RADIUS, innerHeight / 2 - 40);
    const within = (v: number, margin: number, size: number): number =>
      Math.min(Math.max(v, margin), Math.max(size - margin, size / 2));
    const cx = within(x, ringX + SLICE_HALF, innerWidth);
    const cy = within(y, ringY + 40, innerHeight);
    // Anchor the backdrop's scrim on the ring rather than on the screen centre.
    backdrop.style.setProperty("--cx", `${cx}px`);
    backdrop.style.setProperty("--cy", `${cy}px`);

    const shown = ENTRIES.filter((entry) => sim.e.dio_power_enabled(entry.power) !== 0);
    slices = shown.map((entry, i) => {
      const el = document.createElement("div");
      el.className = "radial-slice";
      // Slices start at 12 o'clock and walk clockwise, cheapest first.
      const angle = -Math.PI / 2 + (i * Math.PI * 2) / shown.length;
      el.style.left = `${cx + Math.cos(angle) * ringX}px`;
      el.style.top = `${cy + Math.sin(angle) * ringY}px`;
      renderSlice(el, entry);
      el.addEventListener("pointerenter", (pe) => {
        if (pe.pointerType === "touch") return;
        hovered = entry;
        renderHub();
      });
      el.addEventListener("pointerleave", (pe) => {
        if (pe.pointerType === "touch") return;
        hovered = null;
        renderHub();
      });
      el.addEventListener("pointerdown", (pe) => {
        pe.stopPropagation();
        // A right click closes, as it does on the backdrop and everywhere else
        // in the menu. It used to do nothing at all on a slice, so the one
        // gesture that closes the menu failed on the 40% of the screen the
        // slices cover.
        if (pe.button === 2) {
          close();
          return;
        }
        if (pe.button !== 0) return;
        // A finger cannot hover, so its first tap reads the slice out and its
        // second casts.
        if (pe.pointerType === "touch" && lit !== entry) {
          light(entry);
          return;
        }
        use(entry, el);
      });
      backdrop?.append(el);
      return { el, entry };
    });

    hub = document.createElement("div");
    hub.className = "radial-hub";
    hub.style.left = `${cx}px`;
    hub.style.top = `${cy}px`;
    renderHub();
    backdrop.append(hub);

    // Anything that reaches the backdrop itself is a close: left click beside
    // the slices, another right click, a wheel turn.
    backdrop.addEventListener("pointerdown", close);
    backdrop.addEventListener("contextmenu", (ce) => ce.preventDefault());
    backdrop.addEventListener("wheel", close, { passive: true });
    document.body.append(backdrop);
  };

  /** Re-read the modifiers and rewrite the hub only if they moved. */
  const refreshMods = (): void => {
    const next = keys.modifier();
    if (next === mods) return;
    mods = next;
    renderHub();
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!backdrop) return;
    if (ev.key === "Escape") {
      close();
      return;
    }
    // The digits, in the ring's own order, which is also the order of price.
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code)?.[1];
    const slice = digit && !ev.repeat ? slices[Number(digit) - 1] : undefined;
    if (slice) {
      use(slice.entry, slice.el);
      return;
    }
    // Shift and `B` change what a cast would do while the menu is open, and the
    // hub line has to say so without waiting for a mouse move.
    refreshMods();
  };
  const onKeyUp = (): void => {
    if (backdrop) refreshMods();
  };

  return {
    attach(): void {
      canvas.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 1) return;
        tracking = true;
        downX = ev.clientX;
        downY = ev.clientY;
        downT = performance.now();
      });
      canvas.addEventListener("pointerup", (ev) => {
        if (ev.button !== 1 || !tracking) return;
        tracking = false;
        const dx = ev.clientX - downX;
        const dy = ev.clientY - downY;
        const isClick =
          dx * dx + dy * dy < CLICK_SLOP_SQ && performance.now() - downT < CLICK_MAX_MS;
        if (isClick) openAt(ev.clientX, ev.clientY);
      });
      // Space opens the menu at the pointer — the keyboard route to the powers,
      // for a hand already on `R` and `A`/`D`. A second press closes it, so the
      // key is a toggle rather than a way to stack backdrops.
      keys.onPress("menu", () => {
        if (!enabled()) return;
        if (backdrop) {
          close();
          return;
        }
        const at = hand.aimPoint();
        openAt(at.x, at.y);
      });
      addEventListener("keydown", onKeyDown);
      addEventListener("keyup", onKeyUp);
    },

    pointTo(angle: number): void {
      const n = slices.length;
      if (n === 0) return;
      const turn = (angle + Math.PI / 2) / ((Math.PI * 2) / n);
      const slice = slices[((Math.round(turn) % n) + n) % n];
      if (slice && slice.entry !== lit) light(slice.entry);
    },

    choose(): void {
      const slice = slices.find((s) => s.entry === lit);
      if (slice) use(slice.entry, slice.el);
    },

    sync(): void {
      measure();
      if (!backdrop) return;
      // The world moves on while the menu is open: mana accrues, charges get
      // spent, the confirm window runs out. Re-render from the live sim.
      for (const { el, entry } of slices) renderSlice(el, entry);
      // The hub costs an `innerHTML` write, so it is rebuilt only when the
      // number it shows actually moves — not sixty times a second.
      if (sim.e.dio_mana(player) !== hubMana) renderHub();
    },

    get open(): boolean {
      return backdrop !== null;
    },

    close,
  };
}
