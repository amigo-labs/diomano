/**
 * What a held raise would make of the ground under the hand, before it is held.
 *
 * Raising costs earth, and until now the only way to learn whether the hand held
 * enough to get this piece of sea above the next wave was to spend it. So the
 * finished plateau is drawn over the brush as a ghost, and one line says what it
 * takes of what the hand has.
 *
 * It follows the rule of `World::deform`: a raise fills the lowest cells of the
 * brush first, so the earth spent up to a level is the sum of what every cell is
 * short of it. What it leaves out is the ground settling afterwards, which is
 * why the line says "etwa".
 *
 * The same module draws the lesson's marker: "build *here*", as a ring on the
 * cell the lesson is about.
 */

import * as THREE from "three";
import type { OrbitCamera } from "./camera";
import type { Hand, Target } from "./hand";
import type { Keys } from "./keys";
import type { Sim } from "./main";
import { cellDirectionInto, pickCell } from "./renderer/planet";
import { BASE_RADIUS, HEIGHT_TO_RADIUS } from "./renderer/scale";
import { MOD } from "./verbs";

/** `TERRACE` in the simulation. */
const TERRACE = 16;
/** Cells in the widest brush: radius 5, `dx² + dy² <= r² + r`. */
const MAX_CELLS = 97;
/** `dio_next_peak_level` once no wave is left: i32::MIN. */
const NO_PEAK = -2147483648;

export interface Forecast {
  /** Cells that would come up, and how high they would end, in height units. */
  cells: { face: number; x: number; y: number }[];
  level: number;
  /** Earth it takes to stand above the next wave, and what the hand has. */
  cost: number;
  have: number;
  /** Whether what the hand has reaches above the wave, or at least the sea. */
  safe: boolean;
  dry: boolean;
}

/** The brush's cells, over the edge of a face too. */
function brushCells(at: Target, radius: number, N: number): Target[] {
  const out: Target[] = [];
  const dir = new THREE.Vector3();
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > radius * radius + radius) continue;
      const x = at.x + dx;
      const y = at.y + dy;
      if (x >= 0 && y >= 0 && x < N && y < N) out.push({ face: at.face, x, y });
      // Past the edge the simulation walks its seam table. The cell in that
      // direction is the same one but for the odd corner, which is close enough
      // for a picture of what is about to happen.
      else out.push(pickCell(cellDirectionInto(dir, at.face, x + 0.5, y + 0.5, N), N));
    }
  }
  return out;
}

/** Null when there is nothing to say: no earth in the hand, or the ground is safe already. */
export function forecastRaise(
  sim: Sim,
  player: number,
  at: Target,
  modifier: number,
): Forecast | null {
  const have = sim.e.dio_hand_amount(player);
  if (have > 0 && sim.e.dio_hand_material(player) !== 0) return null;
  const radius =
    (modifier & MOD.THROWN ? 2 : 1) +
    (modifier & MOD.EXTREME ? 3 : modifier & MOD.INCREASED ? 1 : 0);
  const cells = brushCells(at, radius, sim.N);
  const heights = cells.map((c) => sim.height[sim.idx(c.face, c.x, c.y)] ?? 0);
  const sea = sim.e.dio_sea_level();
  const peak = sim.e.dio_next_peak_level();
  const line = Math.max(sea, peak === NO_PEAK ? sea : peak);
  // The first terrace line above the water.
  const goal = (Math.floor(line / TERRACE) + 1) * TERRACE;
  const spent = (level: number): number =>
    heights.reduce((sum, h) => sum + Math.max(level - h, 0), 0);
  const cost = spent(goal);
  // Nothing to gain, or open ocean no hand of earth could fill.
  const deep =
    cost > sim.e.dio_hand_capacity() && spent((Math.floor(sea / TERRACE) + 1) * TERRACE) > have;
  if (cost === 0 || deep) return null;
  let level = goal;
  if (cost > have) {
    // Fill like water into the brush until the hand is empty.
    let lo = Math.min(...heights);
    let hi = goal;
    for (let k = 0; k < 16; k++) {
      const mid = (lo + hi) / 2;
      if (spent(mid) > have) hi = mid;
      else lo = mid;
    }
    level = lo;
  }
  return {
    cells: cells.filter((_, i) => (heights[i] ?? 0) < level),
    level,
    cost,
    have,
    safe: cost <= have,
    dry: level > sea,
  };
}

export interface Preview {
  readonly group: THREE.Group;
  /**
   * @param show False while something else has the screen.
   * @param mark The cell the lesson points at, if it points at one.
   */
  sync(show: boolean, mark: Target | null): void;
  /** What is on screen, for the tools. */
  readonly forecast: Forecast | null;
}

const SAFE = new THREE.Color(0.35, 1.0, 0.42);
const WET = new THREE.Color(1.0, 0.72, 0.2);

export function createPreview(
  sim: Sim,
  player: number,
  hand: Hand,
  keys: Keys,
  camera: OrbitCamera,
): Preview {
  const group = new THREE.Group();
  const cellSize = (Math.PI * 0.5 * BASE_RADIUS) / sim.N;

  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const plates = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.9, 0.9), material, MAX_CELLS);
  plates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  plates.frustumCulled = false;
  plates.count = 0;
  // After the sea, before the footprint ring and the hand.
  plates.renderOrder = 8;

  const marker = new THREE.Mesh(
    new THREE.RingGeometry(0.78, 1, 40),
    new THREE.MeshBasicMaterial({
      color: 0xffe9c0,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  marker.renderOrder = 9;
  marker.visible = false;
  group.add(plates, marker);

  const label = document.createElement("div");
  label.className = "hand-label";
  document.body.append(label);

  const dir = new THREE.Vector3();
  const right = new THREE.Vector3();
  const upward = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const screen = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);
  let forecast: Forecast | null = null;
  let shownKey = "";

  const hide = (): void => {
    if (shownKey === "") return;
    shownKey = "";
    forecast = null;
    plates.count = 0;
    label.classList.remove("shown");
  };

  const say = (f: Forecast): void => {
    const capacity = sim.e.dio_hand_capacity();
    const pct = (n: number): number => Math.max(1, Math.round((n * 100) / capacity));
    const need =
      f.cost > capacity ? "mehr als eine Hand voll Erde" : `etwa ${pct(f.cost)} % einer Hand Erde`;
    label.classList.toggle("short", !f.safe);
    label.textContent = f.safe
      ? `Übersteht die Welle: ${need}`
      : f.have === 0
        ? "Hand leer: hol zuerst Erde"
        : f.dry
          ? `Wird trocken, geht mit der Welle unter. Nötig: ${need}`
          : `Zu tief: braucht ${need}, du hast ${pct(f.have)} %`;
  };

  const place = (f: Forecast): void => {
    const radius = BASE_RADIUS + f.level * HEIGHT_TO_RADIUS + cellSize * 0.03;
    // A ghost under the sea would be a colour in the water that means nothing.
    const cells = f.dry ? f.cells : [];
    cells.forEach((c, i) => {
      if (i >= MAX_CELLS) return;
      cellDirectionInto(dir, c.face, c.x + 0.5, c.y + 0.5, sim.N);
      cellDirectionInto(right, c.face, c.x + 1, c.y + 0.5, sim.N).sub(dir);
      right.addScaledVector(dir, -right.dot(dir)).normalize();
      upward.crossVectors(dir, right);
      matrix.makeBasis(right, upward, dir).scale(screen.setScalar(cellSize));
      matrix.setPosition(dir.x * radius, dir.y * radius, dir.z * radius);
      plates.setMatrixAt(i, matrix);
    });
    plates.count = Math.min(cells.length, MAX_CELLS);
    plates.instanceMatrix.needsUpdate = true;
    material.color.copy(f.safe ? SAFE : WET);
  };

  return {
    group,
    get forecast() {
      return forecast;
    },

    sync(show: boolean, mark: Target | null): void {
      marker.visible = show && mark !== null;
      if (mark) {
        const c = sim.idx(mark.face, mark.x, mark.y);
        const top = (sim.height[c] ?? 0) + Math.max(sim.water[c] ?? 0, 0);
        cellDirectionInto(dir, mark.face, mark.x + 0.5, mark.y + 0.5, sim.N);
        marker.position.copy(dir).multiplyScalar(BASE_RADIUS + top * HEIGHT_TO_RADIUS + 0.004);
        marker.quaternion.setFromUnitVectors(zAxis, dir);
        const beat = 1 + 0.12 * Math.sin(performance.now() / 260);
        marker.scale.setScalar(cellSize * 2.4 * beat);
      }

      const at = hand.target();
      // While digging, the plan to build is not what the player is looking at.
      if (!show || !at || hand.working() < 0) {
        hide();
        return;
      }
      const modifier = keys.modifier();
      const key = `${sim.e.dio_tick_count()}:${at.face}:${at.x}:${at.y}:${modifier}`;
      if (key !== shownKey) {
        forecast = forecastRaise(sim, player, at, modifier);
        shownKey = key;
        if (forecast) {
          place(forecast);
          say(forecast);
        } else plates.count = 0;
      }
      label.classList.toggle("shown", forecast !== null);
      if (!forecast) return;
      cellDirectionInto(screen, at.face, at.x + 0.5, at.y + 0.5, sim.N);
      const c = sim.idx(at.face, at.x, at.y);
      const top = (sim.height[c] ?? 0) + Math.max(sim.water[c] ?? 0, 0);
      screen.multiplyScalar(BASE_RADIUS + top * HEIGHT_TO_RADIUS).project(camera.camera);
      const x = ((screen.x + 1) / 2) * innerWidth;
      const y = ((1 - screen.y) / 2) * innerHeight;
      // Above the hand, which reaches towards the viewer from below, and kept
      // inside the frame.
      const half = Math.min(170, innerWidth / 2 - 8);
      const lx = Math.min(Math.max(x, half + 8), innerWidth - half - 8);
      const reach = (260 * cellSize) / Math.max(camera.camera.position.length() - 1, 0.2) + 46;
      label.style.transform = `translate(${lx.toFixed(0)}px, ${Math.max(y - reach, 96).toFixed(0)}px) translate(-50%, -100%)`;
    },
  };
}
