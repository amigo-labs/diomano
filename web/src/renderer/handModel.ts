/**
 * The god's hand: old, long-fingered, made of the earth it moves.
 *
 * # Why it is a field and not a list of boxes
 *
 * The hand used to be tapered segments and a boxed palm merged into two meshes.
 * Whatever was done to the segments it read as a glove assembled from parts,
 * because a hand is mostly the places where its parts run into each other: the
 * web between thumb and palm, tendons fanning into knuckles, a wrist narrower
 * than both of its neighbours. So it is described as a signed distance field —
 * capsules blended into one another — and meshed once at load by surface nets.
 * No asset, no licence, about ten thousand triangles, and a few tens of
 * milliseconds while the title card is up.
 *
 * Colour is *not* in the mesh: cracks, grain and moss are finer than its
 * vertices, so they are drawn per fragment from the shared noise.
 *
 * # Axes
 *
 * As `hand.ts` lays it out: +Y is the back of the hand (away from the ground),
 * the fingers reach along -Z, the thumb is on -X. The knuckle line is z = 0.
 */

import * as THREE from "three";
import { NOISE, NOISE_GLSL } from "./noise";

type V3 = readonly [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const along = (a: V3, d: V3, t: number): V3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];

/** Smooth union: `k` is how far apart two parts start to run together. */
function blend(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** A capsule whose radius runs from `ra` to `rb`. */
function capsule(p: V3, a: V3, b: V3, ra: number, rb: number): number {
  const q = sub(p, a);
  const d = sub(b, a);
  const t = Math.min(
    Math.max((q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2), 0),
    1,
  );
  return Math.hypot(q[0] - d[0] * t, q[1] - d[1] * t, q[2] - d[2] * t) - (ra + (rb - ra) * t);
}

const ball = (p: V3, c: V3, r: number): number =>
  Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r;

interface Finger {
  knuckle: V3;
  middle: V3;
  outer: V3;
  tip: V3;
  radius: number;
  /** The tendon's own lateral position at the wrist. */
  side: number;
}

/**
 * The fingers in the field's axes (x along the fingers, z towards the thumb),
 * index to little. Lengths, sag and splay are what makes them four different
 * fingers rather than one drawn four times.
 */
const FINGERS: readonly Finger[] = [0.92, 1.04, 0.98, 0.78].map((length, i) => {
  const side = 0.195 - 0.122 * i;
  const knuckle: V3 = [[0, 0.035, 0.02, -0.03][i] ?? 0, 0.035 - 0.009 * i * i + 0.01 * i, side];
  const sag = [0.06, -0.02, 0.1, 0.26][i] ?? 0;
  const splay = (side - 0.01) * 1.25;
  const dir = (angle: number, out: number): V3 => {
    const l = Math.hypot(Math.cos(angle), Math.sin(angle), out);
    return [Math.cos(angle) / l, -Math.sin(angle) / l, out / l];
  };
  const middle = along(knuckle, dir(sag, splay), 0.3 * length);
  const outer = along(middle, dir(sag + 0.26 + 0.05 * i, splay * 0.9), 0.205 * length);
  const tip = along(outer, dir(sag + 0.46 + 0.07 * i, splay * 0.7), 0.135 * length);
  return { knuckle, middle, outer, tip, radius: i === 3 ? 0.056 : 0.066, side };
});

const THUMB: readonly V3[] = [
  [-0.36, 0, 0.13],
  [-0.2, -0.055, 0.335],
  [-0.015, -0.115, 0.475],
  [0.125, -0.185, 0.545],
];

/** Distance to the hand, in the field's axes. */
function field(p: V3): number {
  // Forearm and wrist. Flattened, because both are wider than they are deep.
  const e: V3 = [p[0] + 0.55, (p[1] - 0.13) * 1.25, p[2] * 0.92];
  let d = capsule(e, [-0.75, 0.3, 0], [-0.35, 0.1, 0], 0.2, 0.135);
  d = blend(d, capsule(e, [-0.35, 0.1, 0], [0.08, 0.02, 0], 0.135, 0.125), 0.08);
  // The knob of the wrist, on the little finger's side.
  d = blend(d, ball(p, [-0.62, 0.235, -0.12], 0.055), 0.07);

  // The palm: a rounded slab, arched across and wider at the knuckles.
  const bx = p[0] + 0.24;
  const bz = p[2] - 0.01;
  const by = p[1] - 0.055 + bx * 0.18 + bz * bz * 0.9;
  const t = Math.min(Math.max((bx + 0.25) / 0.45, 0), 1);
  const wide = 0.13 + 0.055 * t * t * (3 - 2 * t);
  const qx = Math.abs(bx) - 0.21;
  const qy = Math.abs(by) - 0.018;
  const qz = Math.abs(bz) * (0.17 / wide) - 0.13;
  const slab =
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) +
    Math.min(Math.max(qx, qy, qz), 0) -
    0.062;
  d = blend(d, slab, 0.1);

  let fingers = 1e3;
  for (const f of FINGERS) {
    const r = f.radius;
    let g = capsule(p, f.knuckle, f.middle, r, r * 0.86);
    g = blend(g, capsule(p, f.middle, f.outer, r * 0.84, r * 0.78), 0.018);
    g = blend(g, capsule(p, f.outer, f.tip, r * 0.79, r * 0.62), 0.016);
    // Joints are thicker than the bones between them: that is what makes the
    // hand old.
    g = blend(g, ball(p, along(f.middle, [0.006, 0.012, 0], 1), r * 0.97), 0.02);
    g = blend(g, ball(p, along(f.outer, [0.006, 0.006, 0], 1), r * 0.86), 0.015);
    g = blend(g, ball(p, along(f.knuckle, [0, 0.012, 0], 1), r * 1.14), 0.03);
    fingers = Math.min(fingers, g);
    // A tendon from the wrist to each knuckle.
    d = blend(
      d,
      capsule(
        p,
        [-0.44, 0.125, f.side * 0.35],
        along(f.knuckle, [-0.02, 0.045, 0], 1),
        0.018,
        0.024,
      ),
      0.05,
    );
  }
  const [a, b, c, e4] = THUMB as [V3, V3, V3, V3];
  let thumb = capsule(p, a, b, 0.098, 0.078);
  thumb = blend(thumb, capsule(p, b, c, 0.07, 0.06), 0.03);
  thumb = blend(thumb, ball(p, b, 0.079), 0.03);
  thumb = blend(thumb, capsule(p, c, e4, 0.06, 0.047), 0.02);
  thumb = blend(thumb, ball(p, c, 0.065), 0.02);
  return blend(blend(d, fingers, 0.035), thumb, 0.055);
}

/** Grid step. A fingertip is a tenth of a unit across. */
const STEP = 0.034;
const LO: V3 = [-1.62, -0.42, -0.46];
const HI: V3 = [0.78, 0.68, 0.68];

/**
 * Mesh the field with naive surface nets: one vertex per grid cell the surface
 * passes through, at the mean of its edge crossings, and a quad across every
 * grid edge that changes sign. Smoother than marching cubes at the same step
 * and a third of the code. Normals come from the field itself.
 */
export function handGeometry(): THREE.BufferGeometry {
  const nx = Math.ceil((HI[0] - LO[0]) / STEP) + 1;
  const ny = Math.ceil((HI[1] - LO[1]) / STEP) + 1;
  const nz = Math.ceil((HI[2] - LO[2]) / STEP) + 1;
  const at = (i: number, j: number, k: number): number => (k * ny + j) * nx + i;
  const value = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        value[at(i, j, k)] = field([LO[0] + i * STEP, LO[1] + j * STEP, LO[2] + k * STEP]);
      }
    }
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const vertex = new Int32Array(value.length).fill(-1);
  const corner = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c & 1, (c >> 1) & 1, (c >> 2) & 1] as const);
  const EPS = 0.004;
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        let x = 0;
        let y = 0;
        let z = 0;
        let n = 0;
        for (let a = 0; a < 8; a++) {
          for (let bit = 1; bit < 8; bit <<= 1) {
            if (a & bit) continue;
            const ca = corner[a] as readonly [number, number, number];
            const cb = corner[a | bit] as readonly [number, number, number];
            const va = value[at(i + ca[0], j + ca[1], k + ca[2])] as number;
            const vb = value[at(i + cb[0], j + cb[1], k + cb[2])] as number;
            if (va < 0 === vb < 0) continue;
            const t = va / (va - vb);
            x += ca[0] + (cb[0] - ca[0]) * t;
            y += ca[1] + (cb[1] - ca[1]) * t;
            z += ca[2] + (cb[2] - ca[2]) * t;
            n += 1;
          }
        }
        if (n === 0) continue;
        const p: V3 = [
          LO[0] + (i + x / n) * STEP,
          LO[1] + (j + y / n) * STEP,
          LO[2] + (k + z / n) * STEP,
        ];
        const gx = field([p[0] + EPS, p[1], p[2]]) - field([p[0] - EPS, p[1], p[2]]);
        const gy = field([p[0], p[1] + EPS, p[2]]) - field([p[0], p[1] - EPS, p[2]]);
        const gz = field([p[0], p[1], p[2] + EPS]) - field([p[0], p[1], p[2] - EPS]);
        const l = Math.hypot(gx, gy, gz) || 1;
        vertex[at(i, j, k)] = positions.length / 3;
        // Field axes to hand axes: x -> -z, z -> -x. That is a turn, not a
        // mirror, only together with the winding below.
        positions.push(-p[2], p[1], -p[0]);
        normals.push(-gz / l, gy / l, -gx / l);
      }
    }
  }

  const indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean): void => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };
  const v = (i: number, j: number, k: number): number => vertex[at(i, j, k)] as number;
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const inside = (value[at(i, j, k)] as number) < 0;
        if (inside !== (value[at(i + 1, j, k)] as number) < 0) {
          quad(v(i, j - 1, k - 1), v(i, j, k - 1), v(i, j, k), v(i, j - 1, k), inside);
        }
        if (inside !== (value[at(i, j + 1, k)] as number) < 0) {
          quad(v(i - 1, j, k - 1), v(i - 1, j, k), v(i, j, k), v(i, j, k - 1), inside);
        }
        if (inside !== (value[at(i, j, k + 1)] as number) < 0) {
          quad(v(i - 1, j - 1, k), v(i, j - 1, k), v(i, j, k), v(i - 1, j, k), inside);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(normals), 3));
  geometry.setIndex(indices);
  return geometry;
}

export interface HandSkin {
  readonly material: THREE.MeshLambertMaterial;
  /** How far the fingers are bent, 0 open to 1 working. */
  readonly grip: { value: number };
  /** How brightly the cracks glow: the mana, 0 to 1. */
  readonly glow: { value: number };
}

/**
 * Earth with cracks in it that light up as the mana grows, and moss on top.
 *
 * Transparent, so it can fade when it would cover the ground being worked; it
 * is drawn twice, first with `depthOnly`, or a faded hand would show its own
 * far side and the bones of its fingers. Both passes share one `grip`.
 */
export function handSkin(grip = { value: 0 }, depthOnly = false): HandSkin {
  const glow = { value: 0 };
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: true,
    colorWrite: !depthOnly,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGrip = grip;
    shader.uniforms.uGlow = glow;
    shader.uniforms.uNoise = NOISE;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        uniform float uGrip;
        varying vec3 vHand;
        varying float vMoss;`,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        vec3 transformed = position;
        vHand = position;
        vMoss = normal.y;
        // One hinge, softened: the bend grows from the knuckles to the tips.
        float bend = uGrip * 0.95 * smoothstep(-0.02, 0.62, -position.z);
        float cs = cos(bend);
        float sn = sin(bend);
        vec2 q = vec2(transformed.y - 0.03, -transformed.z);
        transformed.y = 0.03 + q.x * cs - q.y * sn;
        transformed.z = -(q.x * sn + q.y * cs);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        uniform float uGlow;
        varying vec3 vHand;
        varying float vMoss;
        ${NOISE_GLSL}
        float handFbm(vec3 p) {
          return dioNoise(p) * 0.52 + dioNoise(p * 2.03 + 7.1) * 0.27
               + dioNoise(p * 4.12 + 3.7) * 0.14 + dioNoise(p * 8.3) * 0.07;
        }`,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        // The arm crumbles away behind the wrist instead of ending in a cut.
        if (handFbm(vHand * 9.0) * 0.55 + smoothstep(0.70, 1.20, vHand.z) > 0.70) discard;
        // A crack is where the noise crosses its midpoint, measured as a
        // distance on the hand rather than as a difference in the noise: where
        // the noise is flat the raw difference made puddles, not cracks.
        float field = handFbm(vHand * 5.0 + 2.0);
        float slope = length(vec2(dFdx(field), dFdy(field)))
                    / max(length(vec2(length(dFdx(vHand)), length(dFdy(vHand)))), 1e-6);
        float crack = abs(field - 0.5) / max(slope, 0.55);
        float deep = smoothstep(0.030, 0.004, crack);
        vec3 earth = mix(vec3(0.34, 0.205, 0.115), vec3(0.17, 0.095, 0.05), handFbm(vHand * 4.0));
        earth *= 0.68 + 0.62 * handFbm(vHand * 26.0);
        float moss = smoothstep(0.47, 0.60, handFbm(vHand * 5.0 + 5.0)) * smoothstep(0.15, 0.7, vMoss);
        earth = mix(earth, vec3(0.085, 0.155, 0.03) * (0.6 + 0.9 * handFbm(vHand * 22.0)), moss * 0.92);
        diffuseColor.rgb *= earth * (1.0 - 0.8 * deep);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0, 0.46, 0.10) * uGlow * smoothstep(0.014, 0.0, crack);`,
      );
  };
  return { material, grip, glow };
}
