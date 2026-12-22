/**
 * Build `web/public/models/villager.glb` — the figure the population is drawn
 * with.
 *
 * # Why this is generated rather than downloaded
 *
 * HANDOFF §7.5 is "CC0 only", and CC0 humanoids are harder to come by than they
 * sound: the Khronos sample set's people are CC-BY (CesiumMan is © Cesium), the
 * three.js example humanoid is a robot, and the packs that *are* CC0 — Kenney,
 * Quaternius — ship as zips behind pages rather than as fetchable files. A model
 * we author is CC0 by construction, has no provenance to keep checkable, and is
 * a few tens of KB.
 *
 * It is a real glTF, deliberately, and not a runtime-procedural blob: any
 * humanoid in a roughly upright pose can replace this one by dropping a `.glb`
 * in its place. This file says which limb a vertex belongs to (`_LIMB`); for
 * one that does not, `vegetation.ts` derives it from vertex positions, so
 * swapping in a downloaded CC0 character is a file copy, not a code change.
 *
 * No skinning. A thousand skinned meshes is not a budget this project has; the
 * walk cycle is a vertex-shader rotation about hard-coded joint heights, which
 * is why the joint heights below are also constants in `vegetation.ts`.
 *
 * Run: `node scripts/build-figure.mjs`
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MODELS = join(ROOT, "web/public/models");

/**
 * The joints, mirrored as `FIGURE` in `vegetation.ts`: a leg swings about HIP,
 * an arm about SHOULDER. Which vertex belongs to which limb is written into the
 * file (`_LIMB`), so a part may cross either line — the smock hangs well below
 * the hip and must not walk off with the legs.
 */
const HIP = 0.46;
const SHOULDER = 0.7;

/** Limb ids, as `LIMB` in `vegetation.ts`. */
const BODY = 0;
const ARM = { "-1": 1, 1: 2 };
const LEG = { "-1": 3, 1: 4 };

/**
 * Colours, as sRGB hex the way `models.ts` writes them; converted to linear
 * when written, because glTF's `COLOR_0` is linear and so is three's working
 * space. What the side wears is white or a grey, under a *team mask* of 1: the
 * walker shader puts the owner's colour on it and leaves the rest alone.
 */
const SKIN = 0xf0bd96;
const CLOTH = 0xffffff;
const FOLD = 0xc4bcb4;
const BELT = 0x3a2415;
const BUCKLE = 0xf0c050;
const TROUSERS = 0x4a3222;
const BOOTS = 0x33211a;
const EYE = 0x1c1210;
const EYE_WHITE = 0xffffff;

/**
 * A little person in a pointed hood, after the concept board "Das Dorf": a big
 * round face, a hood that runs up to a tip, a belted smock flaring to the knee,
 * mitten hands and dark boots. About 1.25 units tall, standing on y = 0, facing
 * -Z. The head is a third of it, because at play distance a walker is a dozen
 * pixels tall and the head is what makes those pixels a person.
 *
 * Everything is a lathe: rings of `[y, radius, dx, dz]` round an upright axis,
 * bottom to top, smooth-shaded round and creased where the profile turns
 * sharply. `n` is the sides. The same list builds both files: `villager.glb`
 * for tier 2, and `villager-low.glb` for tier 1, where a thousand of them may
 * be on screen on integrated graphics (§7.6), with fewer sides and without the
 * parts that are smaller than a pixel there.
 */
function figure(fine) {
  const parts = [];
  /** `at` is the axis, `squash` scales x and z, `tilt` leans it about z. */
  const lathe = (colour, team, limb, n, rings, { at = [0, 0, 0], squash = [1, 1], tilt = 0 } = {}) =>
    parts.push({ colour, team, limb, n, rings, at, squash, tilt });
  /** An ellipsoid, as a lathe with `m` rings between its poles. */
  const ball = (colour, team, limb, n, m, at, [rx, ry, rz]) => {
    const rings = [[-ry, 0]];
    for (let k = 1; k <= m; k++) {
      const a = (k / (m + 1)) * Math.PI;
      rings.push([-Math.cos(a) * ry, Math.sin(a)]);
    }
    rings.push([ry, 0]);
    lathe(colour, team, limb, n, rings, { at, squash: [rx, rz] });
  };
  const round = fine ? 12 : 6;
  const small = fine ? 6 : 4;

  for (const side of [-1, 1]) {
    // Leg and boot. The boot is longer than it is wide and points ahead.
    const x = side * 0.08;
    lathe(TROUSERS, 0, LEG[side], small, [[0.08, 0.052], [0.4, 0.06]], { at: [x, 0, 0] });
    lathe(BOOTS, 0, LEG[side], small, [[0, 0.062], [0.05, 0.066], [0.11, 0.05]], {
      at: [x, 0, -0.018],
      squash: [1, 1.4],
    });
    // Sleeve, widening to the cuff, held a little out from the smock; a mitten.
    lathe(
      FOLD,
      1,
      ARM[side],
      small,
      [[-0.27, 0.062], [-0.25, 0.066], [0.0, 0.042]],
      { at: [side * 0.125, 0.71, 0], tilt: side * 0.5 },
    );
    if (fine) ball(SKIN, 0, ARM[side], 6, 2, [side * 0.268, 0.435, -0.005], [0.046, 0.052, 0.046]);
    else ball(SKIN, 0, ARM[side], 4, 1, [side * 0.268, 0.435, -0.005], [0.05, 0.055, 0.05]);
  }

  // The smock, hem to neck, with the belt drawn in over it.
  lathe(
    CLOTH,
    1,
    BODY,
    round,
    fine
      ? [[0.2, 0.195], [0.225, 0.205], [0.44, 0.15], [0.56, 0.148], [0.7, 0.115], [0.76, 0.06]]
      : [[0.2, 0.205], [0.45, 0.15], [0.74, 0.1]],
    { squash: [1, 0.86] },
  );
  lathe(BELT, 0, BODY, round, [[0.435, 0.163], [0.49, 0.161]], { squash: [1, 0.88] });
  if (fine) {
    lathe(BUCKLE, 0, BODY, 4, [[0.432, 0.04], [0.493, 0.04]], { at: [0, 0, -0.132], squash: [1, 0.6] });
    // The hood's cape over the shoulders.
    lathe(FOLD, 1, BODY, round, [[0.665, 0.172], [0.685, 0.176], [0.8, 0.09]], { squash: [1, 0.9] });
  }

  // The hood: round at the back of the head, drawn up to a tip that nods back.
  lathe(
    CLOTH,
    1,
    BODY,
    round,
    fine
      ? [
          [0.755, 0.1, 0, 0.01], [0.81, 0.168, 0, 0.015], [0.91, 0.195, 0, 0.02], [1.01, 0.172, 0, 0.025],
          [1.09, 0.112, 0, 0.035], [1.16, 0.052, 0, 0.055], [1.215, 0.03, 0, 0.08], [1.26, 0, 0, 0.115],
        ]
      : [[0.75, 0.11, 0, 0.01], [0.9, 0.2, 0, 0.02], [1.07, 0.13, 0, 0.03], [1.26, 0, 0, 0.1]],
  );
  // The face, set into the front of it, and the hood's rolled edge around it.
  if (fine) {
    ball(FOLD, 1, BODY, 10, 3, [0, 0.905, -0.092], [0.157, 0.15, 0.1]);
    ball(SKIN, 0, BODY, 10, 4, [0, 0.9, -0.112], [0.128, 0.12, 0.102]);
    ball(SKIN, 0, BODY, 5, 1, [0, 0.885, -0.215], [0.02, 0.018, 0.024]);
    for (const side of [-1, 1]) {
      ball(EYE_WHITE, 0, BODY, 6, 2, [side * 0.047, 0.92, -0.196], [0.027, 0.032, 0.016]);
      ball(EYE, 0, BODY, 6, 2, [side * 0.045, 0.918, -0.208], [0.02, 0.025, 0.012]);
    }
  } else {
    ball(SKIN, 0, BODY, 6, 2, [0, 0.9, -0.12], [0.145, 0.135, 0.125]);
    for (const side of [-1, 1]) ball(EYE, 0, BODY, 4, 1, [side * 0.05, 0.92, -0.225], [0.024, 0.03, 0.02]);
  }
  return parts;
}

/** sRGB hex to a linear `[r, g, b]`, the transfer function three's `Color` applies. */
function linear(hex) {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function normalise(v) {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Creases sharper than this stay edges; anything gentler is shaded round. */
const CREASE = Math.cos((50 * Math.PI) / 180);

/** How much darker a part gets where the figure shades itself: under the cape, hem and chin. */
const SHADE = 0.72;

/** The triangles of every part, with normals, colours, team mask and limb. */
function build(parts) {
  const positions = [];
  const normals = [];
  const colors = [];
  const team = [];
  const limb = [];
  for (const [k, part] of parts.entries()) {
    const { n, rings, at, squash, tilt } = part;
    const [c, sn] = [Math.cos(tilt), Math.sin(tilt)];
    const point = ([y, r, dx = 0, dz = 0], i) => {
      const a = ((i + 0.5) / n) * Math.PI * 2;
      const x = Math.sin(a) * r * squash[0] + dx;
      const z = Math.cos(a) * r * squash[1] + dz;
      return [at[0] + x * c - y * sn, at[1] + x * sn + y * c, at[2] + z];
    };
    const tris = [];
    const tri = (a, b, d) => {
      const area = cross(sub(b, a), sub(d, a));
      if (Math.hypot(...area) > 1e-9) tris.push({ v: [a, b, d], area, unit: normalise(area) });
    };
    for (let j = 0; j + 1 < rings.length; j++) {
      for (let i = 0; i < n; i++) {
        const [a, b] = [point(rings[j], i), point(rings[j], i + 1)];
        const [d, e] = [point(rings[j + 1], i + 1), point(rings[j + 1], i)];
        tri(a, b, d);
        tri(a, d, e);
      }
    }
    // Close an open end; a pole (radius 0) is closed already.
    const [lo, hi] = [rings[0], rings[rings.length - 1]];
    for (let i = 1; i + 1 < n; i++) {
      if (lo[1] > 0) tri(point(lo, 0), point(lo, i + 1), point(lo, i));
      if (hi[1] > 0) tri(point(hi, 0), point(hi, i), point(hi, i + 1));
    }
    // A normal per corner: the faces that meet there within the crease angle.
    const key = (p) => p.map((v) => Math.round(v * 1e5)).join();
    const around = new Map();
    for (const t of tris) {
      for (const p of t.v) {
        if (!around.has(key(p))) around.set(key(p), []);
        around.get(key(p)).push(t);
      }
    }
    const from = positions.length;
    const rgb = linear(part.colour);
    for (const t of tris) {
      for (const p of t.v) {
        const sum = [0, 0, 0];
        for (const u of around.get(key(p))) {
          const facing = u.unit[0] * t.unit[0] + u.unit[1] * t.unit[1] + u.unit[2] * t.unit[2];
          if (facing >= CREASE) for (let q = 0; q < 3; q++) sum[q] += u.area[q];
        }
        const normal = normalise(sum);
        positions.push(...p);
        normals.push(...normal);
        // The game casts no shadow on a figure, so what faces down is darkened
        // here, once.
        const light = SHADE + (1 - SHADE) * Math.min(1, normal[1] + 1);
        colors.push(...rgb.map((v) => v * light));
        team.push(part.team);
        limb.push(part.limb);
      }
    }
    // Every part is a closed solid of its own, so each has to be wound outward
    // by itself. The whole-figure check in `assertWoundOutward` sums them, and
    // one inside-out thumb would disappear under the smock's volume.
    const v = signedVolume(positions, from, positions.length);
    if (!(v > 0)) throw new Error(`part ${k}: signed volume ${v.toFixed(6)} — wound inward`);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    team: new Float32Array(team),
    limb: new Float32Array(limb),
  };
}

/**
 * Signed volume of the triangles in `positions[from, to)`: the divergence
 * theorem, one tetrahedron per triangle against the origin. Positive for a
 * closed, outward-wound surface.
 */
function signedVolume(positions, from, to) {
  let volume = 0;
  for (let i = from; i + 9 <= to; i += 9) {
    const a = [positions[i], positions[i + 1], positions[i + 2]];
    const b = [positions[i + 3], positions[i + 4], positions[i + 5]];
    const c = [positions[i + 6], positions[i + 7], positions[i + 8]];
    const n = cross(sub(b, a), sub(c, a));
    volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
  }
  return volume;
}

/**
 * The mesh must be wound outward: positive signed volume overall, and every
 * stored normal on the same side as the winding it was derived from.
 *
 * Inside out, the whole figure is culled by a `FrontSide` material and what
 * remains is lit by inward normals — and nothing else in the pipeline notices,
 * which is how both villagers shipped that way once. `build` already checks
 * each part's volume on its own; this is the whole-file check at the point
 * where the bytes are written. The stored-normal comparison can only fire for
 * the prism caps, whose normals are written by hand — `quad` derives its
 * normal from the very winding it emits.
 */
function assertWoundOutward(name, positions, normals) {
  const volume = signedVolume(positions, 0, positions.length);
  let disagree = 0;
  for (let i = 0; i + 9 <= positions.length; i += 9) {
    const a = [positions[i], positions[i + 1], positions[i + 2]];
    const b = [positions[i + 3], positions[i + 4], positions[i + 5]];
    const c = [positions[i + 6], positions[i + 7], positions[i + 8]];
    const n = cross(sub(b, a), sub(c, a));
    const stored = [normals[i], normals[i + 1], normals[i + 2]];
    if (n[0] * stored[0] + n[1] * stored[1] + n[2] * stored[2] < 0) disagree += 1;
  }
  if (!(volume > 0)) {
    throw new Error(`${name}: signed volume ${volume.toFixed(4)} — the figure is inside out`);
  }
  if (disagree > 0) {
    throw new Error(`${name}: ${disagree} triangles store a normal against their winding`);
  }
}

// --- GLB assembly ----------------------------------------------------------
// Written by hand rather than with a library: this is one mesh with five
// attributes, and the whole container is a header, a JSON chunk and a binary
// chunk. A dependency to emit 30 KB would be the larger thing.
//
// `COLOR_0` is the standard vertex colour, so any glTF viewer shows the figure
// painted. `_TEAM` and `_LIMB` are this project's: glTF reserves the leading underscore for
// application-specific attributes, and a viewer that does not know it ignores
// it. `readGlb` in `geometry.ts` reads all three.
function writeGlb(name, { positions: posArray, normals: nrmArray, colors, team, limb }) {
  const count = posArray.length / 3;
  assertWoundOutward(name, posArray, nrmArray);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], posArray[i * 3 + k]);
      max[k] = Math.max(max[k], posArray[i * 3 + k]);
    }
  }
  const posBytes = Buffer.from(posArray.buffer);
  const nrmBytes = Buffer.from(nrmArray.buffer);
  const colBytes = Buffer.from(colors.buffer);
  const teamBytes = Buffer.from(team.buffer);
  const limbBytes = Buffer.from(limb.buffer);
  const bin = Buffer.concat([posBytes, nrmBytes, colBytes, teamBytes, limbBytes]);
  // Every view is a multiple of four bytes long, so each starts aligned.
  let viewAt = 0;
  const view = (bytes) => {
    const v = { buffer: 0, byteOffset: viewAt, byteLength: bytes.length, target: 34962 };
    viewAt += bytes.length;
    return v;
  };

  const gltf = {
    asset: {
      version: "2.0",
      generator: "diomano scripts/build-figure.mjs",
      copyright: "CC0 1.0 — authored for diomano, see docs/ASSETS.md",
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "villager" }],
    meshes: [
      {
        name: "villager",
        primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2, _TEAM: 3, _LIMB: 4 }, mode: 4 }],
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count, type: "VEC3" },
      { bufferView: 3, componentType: 5126, count, type: "SCALAR" },
      { bufferView: 4, componentType: 5126, count, type: "SCALAR" },
    ],
    bufferViews: [view(posBytes), view(nrmBytes), view(colBytes), view(teamBytes), view(limbBytes)],
    buffers: [{ byteLength: bin.length }],
  };

  const pad = (buf, to, fill) => {
    const extra = (to - (buf.length % to)) % to;
    return extra === 0 ? buf : Buffer.concat([buf, Buffer.alloc(extra, fill)]);
  };
  const jsonChunk = pad(Buffer.from(JSON.stringify(gltf), "utf8"), 4, 0x20);
  const binChunk = pad(bin, 4, 0);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  mkdirSync(MODELS, { recursive: true });
  const glb = Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
  const out = join(MODELS, name);
  writeFileSync(out, glb);
  console.log(
    `${name}: ${glb.length} bytes, ${count} vertices, ${count / 3} triangles, ` +
      `hip ${HIP} shoulder ${SHOULDER}`,
  );
}

writeGlb("villager-low.glb", build(figure(false)));
writeGlb("villager.glb", build(figure(true)));
