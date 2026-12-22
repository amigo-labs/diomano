/**
 * The Nimmer: what is in the water.
 *
 * Small, black, many, and all teeth. They are the reason the sea kills
 * (`docs/specs/world.md`, "Water kills"), and they are here so that nobody has
 * to be told: a coast that boils with them is a coast to keep people off.
 *
 * They are drawn, not simulated. Nothing they do reaches the simulation (§10);
 * where they are is read out of it — only ever water deep enough to take a
 * walker, thickest along the shore, wilder as the wave comes. So a player who
 * reads the swarm reads the rule.
 *
 * Every creature keeps one home cell. Swimming, wriggling and leaping are done
 * in the vertex shader from that home and a seed, so a frame costs one draw call
 * and no matrices; the processor only looks for a new home for those whose
 * water has gone.
 */

import * as THREE from "three";
import type { Sim, VerbEventView } from "../main";
import { mergeGeometries } from "./geometry";
import { cellDirectionInto } from "./planet";
import { BASE_RADIUS, HEIGHT_TO_RADIUS } from "./scale";
import type { View } from "./view";

/** How many, by quality tier. */
const SWARM = [500, 1400, 3200] as const;
/** Depth that drowns: `TERRACE` in the simulation. */
const DEADLY = 8;
/** Ticks between looks at the coast: calm, and while a wave is moving it. */
const REFRESH_CALM = 20;
const REFRESH_WAVE = 5;
/** How far from the shore, in cells, they still keep. */
const SHORE_REACH = 3;
/** How many come to someone who has gone in. */
const FEAST = 14;

const BODY = new THREE.Color(0.012, 0.03, 0.034);
const BELLY = new THREE.Color(0.05, 0.1, 0.095);
const FIN = new THREE.Color(0.02, 0.055, 0.06);
const THROAT = new THREE.Color(0.55, 0.02, 0.015);
const TOOTH = new THREE.Color(0.86, 0.83, 0.68);
const EYE = new THREE.Color(1.9, 1.35, 0.12);

type P = readonly [number, number, number];

function mesh(points: P[], colour: (p: P) => THREE.Color): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(points.flat()), 3));
  const colours = points.flatMap((p) => colour(p).toArray());
  g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colours), 3));
  g.computeVertexNormals();
  return g;
}

/** A tube through `[z, y, half width, half height]` rings, five-sided. */
function loft(
  rings: readonly (readonly [number, number, number, number])[],
  colour: (p: P) => THREE.Color,
): THREE.BufferGeometry {
  const SIDES = 5;
  const at = (r: readonly [number, number, number, number], s: number): P => {
    const a = (s / SIDES) * Math.PI * 2 + Math.PI / 2;
    return [Math.cos(a) * r[2], r[1] + Math.sin(a) * r[3], r[0]];
  };
  const out: P[] = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] as readonly [number, number, number, number];
    const b = rings[i + 1] as readonly [number, number, number, number];
    for (let s = 0; s < SIDES; s++) {
      out.push(at(a, s), at(a, s + 1), at(b, s), at(b, s), at(a, s + 1), at(b, s + 1));
    }
  }
  return mesh(out, colour);
}

/** One creature, two units long, looking along +Z with +Y up. */
function creature(): THREE.BufferGeometry {
  const skin = (p: P): THREE.Color => (p[1] < -0.06 ? BELLY : BODY);
  const parts = [
    loft(
      [
        [-1.0, 0, 0.012, 0.03],
        [-0.6, 0, 0.06, 0.1],
        [-0.15, 0, 0.13, 0.18],
        [0.25, 0.02, 0.17, 0.22],
        [0.5, 0.03, 0.18, 0.2],
      ],
      skin,
    ),
    // The upper jaw, thrown back, and the lower, dropped.
    loft(
      [
        [0.46, 0.12, 0.18, 0.13],
        [0.72, 0.24, 0.14, 0.08],
        [0.97, 0.35, 0.05, 0.03],
      ],
      () => BODY,
    ),
    loft(
      [
        [0.46, -0.1, 0.16, 0.09],
        [0.72, -0.26, 0.12, 0.05],
        [0.93, -0.33, 0.05, 0.03],
      ],
      skin,
    ),
    // The throat.
    mesh(
      [
        [-0.14, 0.12, 0.56],
        [-0.14, -0.12, 0.56],
        [0.14, 0.12, 0.56],
        [0.14, 0.12, 0.56],
        [-0.14, -0.12, 0.56],
        [0.14, -0.12, 0.56],
      ],
      () => THROAT,
    ),
  ];
  const blade = (a: P, b: P, c: P, colour: THREE.Color): void => {
    parts.push(mesh([a, b, c], () => colour));
  };
  // Needle teeth, both rows, longest in front.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const z = 0.62 + i * 0.1;
      const x = side * (0.145 - i * 0.03);
      const long = 0.13 + i * 0.025;
      const up = 0.14 + i * 0.045;
      const down = -0.17 - i * 0.035;
      blade([x, up, z - 0.035], [x, up, z + 0.035], [x * 0.9, up - long, z], TOOTH);
      blade([x, down, z - 0.03], [x, down, z + 0.03], [x * 0.9, down + long * 0.9, z], TOOTH);
    }
    // Slit eyes under a brow.
    blade([side * 0.17, 0.17, 0.5], [side * 0.15, 0.26, 0.6], [side * 0.13, 0.22, 0.74], EYE);
    // Clawed arms, held forward.
    blade([side * 0.14, -0.08, 0.2], [side * 0.14, -0.08, 0.06], [side * 0.42, -0.2, 0.42], FIN);
    blade([side * 0.38, -0.16, 0.34], [side * 0.42, -0.22, 0.4], [side * 0.36, -0.24, 0.62], TOOTH);
  }
  // Spines down the back, and the tail.
  for (let i = 0; i < 5; i++) {
    const z = 0.34 - i * 0.24;
    const base = 0.2 - i * 0.03;
    blade([0, base, z], [0, base - 0.03, z - 0.16], [0, base + 0.24 - i * 0.03, z - 0.2], FIN);
  }
  blade([0, 0, -0.9], [0, 0.32, -1.25], [0, -0.26, -1.2], FIN);
  return mergeGeometries(parts);
}

export interface Nimmer {
  readonly mesh: THREE.Mesh;
  /** `losses` are the walkers that went under since the last frame. */
  sync(tick: number, losses: readonly VerbEventView[]): void;
  /** Forget the old world's coast. A restart calls this. */
  reset(): void;
}

export function createNimmer(sim: Sim, tier: number, view: View): Nimmer {
  const count = SWARM[Math.min(Math.max(tier, 0), 2)] ?? SWARM[1];
  const cell = (Math.PI * 0.5 * BASE_RADIUS) / sim.N;

  const source = creature();
  const geometry = new THREE.InstancedBufferGeometry();
  for (const name of ["position", "normal", "color"]) {
    geometry.setAttribute(name, source.getAttribute(name));
  }
  /** Home direction and the radius of the water there; radius 0 is "nowhere". */
  const home = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
  /** Two random numbers, and the time this one last had something to eat. */
  const seed = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  home.setUsage(THREE.DynamicDrawUsage);
  seed.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aHome", home);
  geometry.setAttribute("aSeed", seed);
  geometry.instanceCount = count;

  // Not `Math.random`: the same world shows the same swarm twice.
  let state = 0x2545f491;
  const rand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = 0; i < count; i++) seed.setXYZ(i, rand(), rand(), -100);

  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uTime: view.time,
      uSunDirection: view.sunDirection,
      uWarning: view.warning,
      uSurge: view.surge,
      uCell: { value: cell },
    },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec4 aHome;
      attribute vec3 aSeed;
      uniform float uTime;
      uniform float uWarning;
      uniform float uSurge;
      uniform float uCell;
      varying vec3 vColour;
      varying vec3 vNormal2;
      varying vec3 vUp;
      void main() {
        float wild = max(uWarning, uSurge);
        float fed = 1.0 - smoothstep(1.5, 3.5, uTime - aSeed.z);
        wild = max(wild, fed);
        vec3 up = aHome.xyz;
        vec3 axis = abs(up.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 east = normalize(cross(axis, up));
        vec3 north = cross(up, east);

        // Round and round the home cell, some one way and some the other.
        float way = aSeed.x < 0.5 ? -1.0 : 1.0;
        float a = aSeed.y * 6.2832 + way * uTime * (0.5 + aSeed.x * 0.9);
        vec3 out1 = east * cos(a) + north * sin(a);
        vec3 ahead = (north * cos(a) - east * sin(a)) * way;
        float swim = uCell * (0.25 + 0.75 * fract(aSeed.y * 7.31));

        // A leap every few seconds, oftener and higher as the wave comes.
        float beat = fract(uTime * (0.16 + 0.22 * wild) + aSeed.x * 13.7);
        float air = 0.24 + 0.16 * wild;
        float t = clamp(beat / air, 0.0, 1.0);
        float leap = 4.0 * t * (1.0 - t);
        float pitch = beat < air ? (1.0 - 2.0 * t) * 0.9 : 0.0;
        float lift = leap * uCell * (0.35 + 0.55 * wild);

        // The wriggle runs down the body and is widest at the tail.
        vec3 p = position;
        p.x += sin(p.z * 4.0 + uTime * 9.0 + aSeed.y * 40.0) * 0.16 * (0.75 - p.z * 0.5);

        vec3 fwd = ahead * cos(pitch) + up * sin(pitch);
        vec3 top = up * cos(pitch) - ahead * sin(pitch);
        vec3 side = cross(top, fwd);
        float size = uCell * (0.20 + 0.12 * fract(aSeed.x * 5.17)) * step(0.001, aHome.w);
        vec3 centre = up * (aHome.w + lift + size * 0.04) + out1 * swim;
        vec3 world = centre + (side * p.x + top * p.y + fwd * p.z) * size;

        vColour = color;
        vNormal2 = side * normal.x + top * normal.y + fwd * normal.z;
        vUp = up;
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vColour;
      varying vec3 vNormal2;
      varying vec3 vUp;
      uniform vec3 uSunDirection;
      void main() {
        vec3 n = normalize(vNormal2) * (gl_FrontFacing ? 1.0 : -1.0);
        float sun = max(dot(n, uSunDirection), 0.0);
        float sky = 0.5 + 0.5 * dot(n, vUp);
        vec3 lit = vColour * (0.35 + 0.35 * sky + 0.9 * sun);
        // Wet skin: a cold edge from the sky, on the dark parts only.
        lit += vec3(0.05, 0.10, 0.12) * pow(sun, 6.0) * step(vColour.r, 0.1);
        // The eyes are their own light.
        gl_FragColor = vec4(vColour.r > 1.0 ? vColour : lit, 1.0);
      }
    `,
  });

  const swarm = new THREE.Mesh(geometry, material);
  swarm.name = "nimmer";
  swarm.frustumCulled = false;

  /** Where each lives, as a cell index; -1 is nowhere. */
  const homes = new Int32Array(count).fill(-1);
  /** Cells they can live in this moment, nearest the shore listed more often. */
  let coast: number[] = [];
  /** Distance to dry land in cells, capped; scratch for `findCoast`. */
  const near = new Uint8Array(sim.water.length);
  const direction = new THREE.Vector3();
  let next = 0;

  const N = sim.N;
  const findCoast = (): void => {
    coast = [];
    near.fill(0);
    for (let face = 0; face < 6; face++) {
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const c = sim.idx(face, x, y);
          if ((sim.water[c] ?? 0) < DEADLY) continue;
          // Within a face only: a coast that runs along a cube edge is a cell
          // or two thinner there, which nobody will ever see.
          let distance = SHORE_REACH + 1;
          for (let dy = -SHORE_REACH; dy <= SHORE_REACH; dy++) {
            for (let dx = -SHORE_REACH; dx <= SHORE_REACH; dx++) {
              const d = Math.max(Math.abs(dx), Math.abs(dy));
              if (d >= distance) continue;
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
              if ((sim.water[sim.idx(face, nx, ny)] ?? 0) <= 0) distance = d;
            }
          }
          if (distance > SHORE_REACH) continue;
          near[c] = distance;
          for (let k = distance; k <= SHORE_REACH; k++) coast.push(face * N * N + y * N + x);
        }
      }
    }
  };

  const settle = (i: number, flat: number): void => {
    homes[i] = flat;
    const face = Math.floor(flat / (N * N));
    const y = Math.floor(flat / N) % N;
    const x = flat % N;
    const c = sim.idx(face, x, y);
    cellDirectionInto(direction, face, x + 0.5, y + 0.5, N);
    const surface =
      BASE_RADIUS + ((sim.height[c] ?? 0) + Math.max(sim.water[c] ?? 0, 0)) * HEIGHT_TO_RADIUS;
    home.setXYZW(i, direction.x, direction.y, direction.z, surface);
  };

  const refresh = (): void => {
    findCoast();
    for (let i = 0; i < count; i++) {
      const flat = homes[i] ?? -1;
      if (flat >= 0) {
        const c = sim.idx(Math.floor(flat / (N * N)), flat % N, Math.floor(flat / N) % N);
        if ((near[c] ?? 0) > 0) {
          settle(i, flat);
          continue;
        }
      }
      if (coast.length === 0) {
        homes[i] = -1;
        home.setW(i, 0);
      } else {
        settle(i, coast[Math.floor(rand() * coast.length)] as number);
      }
    }
    home.needsUpdate = true;
  };

  return {
    mesh: swarm,
    sync(tick: number, losses: readonly VerbEventView[]): void {
      if (tick >= next) {
        next = tick + (view.warning.value + view.surge.value > 0.05 ? REFRESH_WAVE : REFRESH_CALM);
        refresh();
      }
      for (const loss of losses) {
        const flat = loss.face * N * N + loss.y * N + loss.x;
        // Only where there is water for them: a swamp takes people without help.
        if ((sim.water[sim.idx(loss.face, loss.x, loss.y)] ?? 0) <= 0) continue;
        for (let k = 0; k < FEAST; k++) {
          const i = Math.floor(rand() * count);
          settle(i, flat);
          seed.setZ(i, view.time.value);
        }
        home.needsUpdate = true;
        seed.needsUpdate = true;
      }
    },
    reset(): void {
      homes.fill(-1);
      next = 0;
    },
  };
}
