/**
 * Signposts at the edge of the screen: your people, the opponent, an attack.
 *
 * The glowing pips of `renderer/indicators.ts` say that something happened over
 * there and are gone in two seconds. These stay as long as the place is out of
 * sight, say what it is, and take you there when clicked — on a globe half of
 * everything is always behind the horizon.
 */

import * as THREE from "three";
import type { Sim, VerbEventView } from "./main";
import { cellDirection } from "./renderer/planet";
import { BASE_RADIUS } from "./renderer/scale";
import { VERB } from "./verbs";
import type { WorldEvent } from "./worldEvents";

/** How long an attack stays signposted, in ms, and the fewest between two new ones. */
const ALERT_MS = 9000;
const ALERT_GAP_MS = 2500;
/** Cosine of the angle within which a power counts as aimed at somebody's village. */
const STRUCK_COS = Math.cos(0.16);
/** Distance from the frame's edge, in CSS pixels. */
const INSET = 64;
/** `dio_tide_phase` while the wave lands: villages fall by the dozen then. */
const IMPACT = 2;

export interface Pointers {
  sync(
    camera: THREE.PerspectiveCamera,
    verbs: readonly VerbEventView[],
    world: readonly WorldEvent[],
    show: boolean,
  ): void;
  reset(): void;
}

interface Post {
  el: HTMLButtonElement;
  arrow: HTMLElement;
  dir: THREE.Vector3 | null;
}

export function createPointers(
  sim: Sim,
  player: number,
  homeOf: (owner: number) => THREE.Vector3 | null,
  goTo: (dir: THREE.Vector3) => void,
): Pointers {
  const root = document.createElement("div");
  root.className = "posts";
  document.body.append(root);

  const make = (cls: string, text: string): Post => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `post ${cls}`;
    // The keys H and G do the same; Tab belongs to the cards.
    el.tabIndex = -1;
    const arrow = document.createElement("i");
    arrow.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = text;
    el.append(arrow, label);
    root.append(el);
    const post: Post = { el, arrow, dir: null };
    el.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      if (post.dir) goTo(post.dir);
    });
    return post;
  };
  const home = make("mine", "Dein Volk");
  const enemy = make("theirs", "Gegner");
  const alert = make("alert", "Angriff");

  let alertUntil = 0;
  let lastAlert = -ALERT_GAP_MS;
  let lastTick = -1;
  let blockers: DOMRect[] = [];
  /** Where this frame's signposts already stand. */
  const placed: { x: number; y: number }[] = [];
  let measuredAt = Number.NEGATIVE_INFINITY;
  const point = new THREE.Vector3();
  const local = new THREE.Vector3();

  const raiseAlert = (face: number, x: number, y: number, now: number): void => {
    if (now - lastAlert < ALERT_GAP_MS) return;
    lastAlert = now;
    alertUntil = now + ALERT_MS;
    alert.dir = cellDirection(face, x, y, sim.N);
  };

  /** Put a post on the edge towards its place, or hide it if the place is in sight. */
  const placePost = (post: Post, camera: THREE.PerspectiveCamera): void => {
    const { el, dir } = post;
    let out = dir !== null;
    let dx = 0;
    let dy = 0;
    if (dir) {
      const facing = dir.dot(camera.position) > BASE_RADIUS;
      point.copy(dir).multiplyScalar(BASE_RADIUS);
      local.copy(point).applyMatrix4(camera.matrixWorldInverse);
      point.project(camera);
      if (facing && local.z < 0 && Math.abs(point.x) < 0.96 && Math.abs(point.y) < 1.05) {
        out = false;
      } else if (facing && local.z < 0) {
        dx = point.x * innerWidth;
        dy = -point.y * innerHeight;
      } else {
        local.copy(dir).transformDirection(camera.matrixWorldInverse);
        dx = local.x;
        dy = -local.y;
      }
    }
    el.classList.toggle("shown", out);
    if (!out) return;
    const length = Math.hypot(dx, dy) || 1;
    dx /= length;
    dy /= length;
    const halfW = innerWidth / 2 - INSET;
    const halfH = innerHeight / 2 - INSET;
    const reach = Math.min(
      halfW / Math.max(Math.abs(dx), 1e-6),
      halfH / Math.max(Math.abs(dy), 1e-6),
    );
    const x = innerWidth / 2 + dx * reach;
    let y = innerHeight / 2 + dy * reach;
    // Off the panels: down past one in the upper half, up past one in the lower.
    for (const b of blockers) {
      if (x + 60 < b.left || x - 60 > b.right || y + 34 < b.top || y - 34 > b.bottom) continue;
      y = b.top + b.bottom < innerHeight ? b.bottom + 38 : b.top - 38;
    }
    // And off each other: your people and the opponent often lie the same way.
    for (const p of placed) {
      if (Math.abs(x - p.x) < 96 && Math.abs(y - p.y) < 50) {
        y = p.y + (y < innerHeight / 2 ? 52 : -52);
      }
    }
    placed.push({ x, y });
    el.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px) translate(-50%, -50%)`;
    post.arrow.style.transform = `rotate(${Math.atan2(dy, dx).toFixed(3)}rad)`;
  };

  return {
    sync(camera, verbs, world, show): void {
      root.classList.toggle("shown", show);
      const now = performance.now();
      const phase = sim.e.dio_tide_phase();
      for (const ev of world) {
        if (ev.kind === "fell" && ev.owner === player && phase !== IMPACT) {
          raiseAlert(ev.face, ev.x, ev.y, now);
        } else if (ev.kind === "clash" && ev.located) {
          const held = sim.influence[sim.idx(ev.face, ev.x, ev.y)] ?? 0;
          if (player === 0 ? held > 0 : held < 0) raiseAlert(ev.face, ev.x, ev.y, now);
        }
      }
      for (const ev of verbs) {
        if (ev.player === player) continue;
        if (ev.verb !== VERB.EARTHQUAKE && ev.verb !== VERB.SWAMP && ev.verb !== VERB.VOLCANO) {
          continue;
        }
        const at = cellDirection(ev.face, ev.x, ev.y, sim.N);
        const struck = sim
          .settlements()
          .some(
            (s) =>
              s.owner === player && cellDirection(s.face, s.x, s.y, sim.N).dot(at) > STRUCK_COS,
          );
        if (struck) raiseAlert(ev.face, ev.x, ev.y, now);
      }
      if (!show) return;
      const tick = sim.e.dio_tick_count();
      if (lastTick < 0 || tick - lastTick >= 30) {
        lastTick = tick;
        home.dir = homeOf(player);
        enemy.dir = homeOf(1 - player);
      }
      if (now > alertUntil) alert.dir = null;
      // The panels move rarely; reading their boxes every frame forces layout.
      if (now - measuredAt > 700) {
        measuredAt = now;
        blockers = [...document.querySelectorAll("[data-block]")]
          .filter((e) => getComputedStyle(e).opacity !== "0")
          .map((e) => e.getBoundingClientRect());
      }
      placed.length = 0;
      placePost(home, camera);
      placePost(enemy, camera);
      placePost(alert, camera);
    },

    reset(): void {
      alertUntil = 0;
      lastAlert = -ALERT_GAP_MS;
      lastTick = -1;
      for (const p of [home, enemy, alert]) p.dir = null;
    },
  };
}
