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
 * They never leave the water. What the player sees is shapes under the surface:
 * dark, dimmed by the water over them, eyes first. They rise when someone is
 * near or the wave is coming, and stop just short of the air. That is why they
 * are drawn after the sea and blend themselves into it by depth — behind the
 * sea's own surface, which is all but opaque, they would not be seen at all.
 *
 * Every creature keeps one home cell. Swimming, wriggling and rising are done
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
const SWARM = [500, 1400, 2000] as const;
/**
 * Water it takes to cover one, in height units. Shallower than this drowns a
 * walker just as well, but a Nimmer there would lie in the sand.
 */
const COVER = 40;
/** Ticks between looks at the coast: calm, and while a wave is moving it. */
const REFRESH_CALM = 20;
const REFRESH_WAVE = 5;
/** How far from the shore, in cells, they still keep. */
const SHORE_REACH = 3;
/** How many come to someone who has gone in. */
const FEAST = 14;

const BODY = new THREE.Color(0.012, 0.026, 0.03);
/** The back's wet teal, and the paler throat and belly. */
const SHEEN = new THREE.Color(0.012, 0.075, 0.08);
const BELLY = new THREE.Color(0.06, 0.11, 0.1);
const FIN = new THREE.Color(0.015, 0.045, 0.05);
const THROAT = new THREE.Color(0.5, 0.02, 0.015);
const TOOTH = new THREE.Color(0.9, 0.84, 0.66);
const EYE = new THREE.Color(1.9, 1.35, 0.12);
const PUPIL = new THREE.Color(0.004, 0.004, 0.004);

type P = readonly [number, number, number];
/** One ring of a body: `[z, y, half width, half height]`. */
type Ring = readonly [number, number, number, number];
type Paint = (p: P) => THREE.Color;

function mesh(points: readonly P[], paint: Paint, index?: number[]): THREE.BufferGeometry {
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute("position", new THREE.BufferAttribute(new Float32Array(points.flat()), 3));
  const colours = points.flatMap((p) => paint(p).toArray());
  indexed.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colours), 3));
  if (index) indexed.setIndex(index);
  // Shared corners give a round body its round shading; then unshared, because
  // that is what `mergeGeometries` takes.
  indexed.computeVertexNormals();
  return index ? indexed.toNonIndexed() : indexed;
}

/** A smooth tube through `rings`, shifted `x` sideways. Open at both ends. */
function loft(rings: readonly Ring[], sides: number, paint: Paint, x = 0): THREE.BufferGeometry {
  const points: P[] = [];
  const index: number[] = [];
  rings.forEach(([z, y, w, h], i) => {
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2 + Math.PI / 2;
      points.push([x + Math.cos(a) * w, y + Math.sin(a) * h, z]);
      if (i + 1 === rings.length) continue;
      const here = i * sides + s;
      const beside = i * sides + ((s + 1) % sides);
      index.push(here, beside, here + sides, here + sides, beside, beside + sides);
    }
  });
  return mesh(points, paint, index);
}

/** A limb or a thorn: a tapering tube from `a` to `b`, to a point if `rb` is 0. */
function spike(
  a: P,
  b: P,
  ra: number,
  rb: number,
  sides: number,
  colour: THREE.Color,
): THREE.BufferGeometry {
  const from = new THREE.Vector3(...a);
  const to = new THREE.Vector3(...b);
  const along = to.clone().sub(from).normalize();
  const u = new THREE.Vector3(0, 1, 0);
  if (Math.abs(along.y) > 0.9) u.set(0, 0, 1);
  u.cross(along).normalize();
  const v = along.clone().cross(u);
  const ring = (at: THREE.Vector3, r: number, s: number): P => {
    const t = (s / sides) * Math.PI * 2;
    const p = at
      .clone()
      .addScaledVector(u, Math.cos(t) * r)
      .addScaledVector(v, Math.sin(t) * r);
    return [p.x, p.y, p.z];
  };
  const points: P[] = [];
  const index: number[] = [];
  for (let s = 0; s < sides; s++) points.push(ring(from, ra, s));
  if (rb > 0) for (let s = 0; s < sides; s++) points.push(ring(to, rb, s));
  else points.push(b);
  for (let s = 0; s < sides; s++) {
    const n = (s + 1) % sides;
    if (rb > 0) index.push(s, n, sides + s, sides + s, n, sides + n);
    else index.push(s, n, sides);
  }
  return mesh(points, () => colour, index);
}

/**
 * One creature, two units long, looking along +Z with +Y up, after the concept
 * board "Die Nimmer": a blunt, heavy head that is mostly mouth, brows over slit
 * yellow eyes, needle teeth, clawed arms held forward, thorns down the back and
 * a forked tail.
 *
 * `fine` is tier 2. Tier 1 draws the same animal with fewer sides, fewer teeth
 * and a single thorn for a hand.
 */
function creature(fine: boolean): THREE.BufferGeometry {
  const round = fine ? 8 : 5;
  const skin: Paint = ([, y, z]) => {
    if (y < -0.1) return BELLY;
    return BODY.clone().lerp(SHEEN, Math.max(0, Math.min(1, 0.5 - z * 0.7)) * 0.8);
  };
  const upper: Ring[] = [
    [0.4, 0.1, 0.27, 0.23],
    [0.62, 0.2, 0.27, 0.17],
    [0.84, 0.22, 0.21, 0.13],
    [1.0, 0.19, 0.12, 0.08],
    [1.05, 0.17, 0.01, 0.01],
  ];
  const lower: Ring[] = [
    [0.4, -0.12, 0.23, 0.12],
    [0.64, -0.24, 0.21, 0.08],
    [0.86, -0.28, 0.14, 0.06],
    [0.97, -0.27, 0.01, 0.01],
  ];
  const parts = [
    loft(
      [
        [-1.0, 0.02, 0.015, 0.05],
        [-0.68, 0, 0.06, 0.11],
        [-0.32, 0, 0.14, 0.19],
        [0.05, 0.01, 0.22, 0.25],
        [0.32, 0.02, 0.26, 0.27],
        [0.5, 0.02, 0.23, 0.22],
      ],
      round,
      skin,
    ),
    loft(upper, round, () => BODY),
    loft(lower, round, skin),
    // The throat, and the tongue on the jaw in front of it.
    mesh(
      [
        [-0.2, 0.12, 0.52],
        [-0.17, -0.16, 0.52],
        [0.2, 0.12, 0.52],
        [0.17, -0.16, 0.52],
        [0, -0.18, 0.86],
      ],
      () => THROAT,
      [0, 1, 2, 2, 1, 3, 1, 4, 3],
    ),
  ];
  const blade = (a: P, b: P, c: P, colour: THREE.Color): void => {
    parts.push(mesh([a, b, c], () => colour));
  };
  const thorn = (a: P, b: P, r: number, colour: THREE.Color): void => {
    parts.push(spike(a, b, r, 0, 3, colour));
  };
  for (const side of [-1, 1]) {
    // Needle teeth along both jaws, longest in front.
    const teeth = fine ? 5 : 3;
    for (let i = 0; i < teeth; i++) {
      const t = i / (teeth - 1);
      const x = side * (0.23 - 0.18 * t * t);
      const z = 0.62 + 0.36 * t;
      const long = 0.13 + 0.07 * t;
      thorn([x, 0.1, z], [x * 0.96, 0.1 - long, z + 0.02], 0.032, TOOTH);
      if (fine || i > 0) {
        const low = side * (0.18 - 0.13 * t * t);
        thorn([low, -0.23, z - 0.08], [low, -0.23 + long * 0.9, z - 0.05], 0.028, TOOTH);
      }
    }
    // A brow, and under it the eye: its own light, with a slit in it.
    const eye: P = [side * 0.255, 0.27, 0.66];
    const lens: P[] = [[eye[0] + side * 0.03, eye[1], eye[2] + 0.02]];
    const rim = fine ? 6 : 4;
    const fan: number[] = [];
    for (let k = 0; k < rim; k++) {
      const a = (k / rim) * Math.PI * 2;
      lens.push([
        eye[0] - side * 0.035 * Math.cos(a),
        eye[1] + Math.sin(a) * 0.075,
        eye[2] + Math.cos(a) * 0.085,
      ]);
      fan.push(0, 1 + k, 1 + ((k + 1) % rim));
    }
    parts.push(mesh(lens, () => EYE, fan));
    const slit = eye[0] + side * 0.036;
    blade(
      [slit, eye[1] + 0.055, eye[2] + 0.02],
      [slit, eye[1] - 0.055, eye[2] + 0.02],
      [slit - side * 0.006, eye[1], eye[2] + 0.05],
      PUPIL,
    );
    parts.push(
      loft(
        [
          [0.46, 0.36, 0.03, 0.03],
          [0.62, 0.37, 0.075, 0.05],
          [0.84, 0.28, 0.02, 0.02],
        ],
        fine ? 5 : 3,
        () => BODY,
        side * 0.21,
      ),
    );
    // Arms held forward: elbow out, claws down.
    const elbow: P = [side * 0.44, -0.02, 0.2];
    const wrist: P = [side * 0.48, -0.22, 0.46];
    const limb = fine ? 5 : 3;
    parts.push(spike([side * 0.2, -0.08, 0.12], elbow, 0.075, 0.055, limb, FIN));
    parts.push(spike(elbow, wrist, 0.055, 0.045, limb, BODY));
    for (const spread of fine ? [-1, 0, 1] : [0]) {
      thorn(
        wrist,
        [wrist[0] + spread * 0.1, -0.31, 0.62 - Math.abs(spread) * 0.04],
        fine ? 0.03 : 0.045,
        fine ? FIN : TOOTH,
      );
    }
  }
  // Thorns down the back, leaning to the tail, and the forked tail itself.
  const thorns = fine ? 7 : 4;
  for (let i = 0; i < thorns; i++) {
    const t = i / (thorns - 1);
    const z = 0.36 - t * 1.05;
    const base = 0.26 - 0.17 * t * t;
    thorn([0, base - 0.03, z], [0, base + 0.2 - 0.09 * t, z - 0.15], 0.045, FIN);
  }
  blade([0, 0.05, -0.9], [0, 0.36, -1.32], [0, 0.02, -1.12], FIN);
  blade([0, -0.02, -0.9], [0, 0.02, -1.12], [0, -0.3, -1.26], FIN);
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

  const source = creature(tier >= 2);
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
    // Over the sea (render order 1) and under the clouds (2); see the header.
    transparent: true,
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
      varying vec3 vEye;
      varying float vDeep;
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
        // Tight enough that one living right on the shore stays in the water.
        float swim = uCell * (0.15 + 0.35 * fract(aSeed.y * 7.31));

        float size = uCell * (0.20 + 0.12 * fract(aSeed.x * 5.17)) * step(0.001, aHome.w);

        // Every few seconds one comes up, oftener as the wave comes, and turns
        // back just under the surface.
        float beat = fract(uTime * (0.10 + 0.20 * wild) + aSeed.x * 13.7);
        float t = clamp(beat / (0.45 + 0.25 * wild), 0.0, 1.0);
        float rise = 4.0 * t * (1.0 - t);
        float pitch = t < 1.0 ? (1.0 - 2.0 * t) * 0.45 : 0.0;
        // Depth of the body's middle: its thorns reach 0.45 above it.
        float sunk = size * mix(1.05 - 0.35 * wild, 0.46, rise);

        // The wriggle runs down the body and is widest at the tail.
        vec3 p = position;
        p.x += sin(p.z * 4.0 + uTime * 9.0 + aSeed.y * 40.0) * 0.16 * (0.75 - p.z * 0.5);

        vec3 fwd = ahead * cos(pitch) + up * sin(pitch);
        vec3 top = up * cos(pitch) - ahead * sin(pitch);
        vec3 side = cross(top, fwd);
        vec3 centre = up * (aHome.w - sunk) + out1 * swim;
        vec3 world = centre + (side * p.x + top * p.y + fwd * p.z) * size;
        // Never above the waterline, whatever the pose: a snout that would break
        // the surface is pressed flat against it from below.
        float r = length(world);
        world *= min(1.0, (aHome.w - size * 0.03) / max(r, 1e-4));
        vDeep = max(aHome.w - r, size * 0.03);

        vColour = color;
        vNormal2 = side * normal.x + top * normal.y + fwd * normal.z;
        vUp = up;
        vEye = cameraPosition - world;
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vColour;
      varying vec3 vNormal2;
      varying vec3 vUp;
      varying vec3 vEye;
      varying float vDeep;
      uniform vec3 uSunDirection;
      void main() {
        vec3 n = normalize(vNormal2) * (gl_FrontFacing ? 1.0 : -1.0);
        float sun = max(dot(n, uSunDirection), 0.0);
        float sky = 0.5 + 0.5 * dot(n, vUp);
        vec3 lit = vColour * (0.35 + 0.35 * sky + 0.9 * sun);
        // Wet skin, on the dark parts only: the sun's glint, and the sky's cold
        // edge where the body turns away.
        vec3 eye = normalize(vEye);
        float glint = pow(max(dot(n, normalize(eye + uSunDirection)), 0.0), 40.0);
        float edge = pow(1.0 - max(dot(n, eye), 0.0), 3.0) * sky;
        lit += (vec3(0.32, 0.37, 0.39) * glint + vec3(0.05, 0.13, 0.16) * edge) * step(vColour.r, 0.1);
        // The eyes are their own light.
        // The water between it and the air. The eyes carry further than the hide.
        bool lamp = vColour.r > 1.0;
        float seen = lamp ? exp(-vDeep * 40.0) : 0.90 * exp(-vDeep * 85.0);
        gl_FragColor = vec4(lamp ? vColour : lit, seen);
      }
    `,
  });

  const swarm = new THREE.Mesh(geometry, material);
  swarm.name = "nimmer";
  swarm.renderOrder = 1.5;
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
          if ((sim.water[c] ?? 0) < COVER) continue;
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
