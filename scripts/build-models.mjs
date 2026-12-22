/**
 * The model kit: `models/*.forma` and `models/*.hull` → `web/public/models/kit.glb`.
 *
 * Run it after editing a source:  node scripts/build-models.mjs [--preview DIR]
 *
 * The buildings, the magnet and the flora are written in Forma-Pipe (https://wrong.systems
 * /forma — a headless CAD kernel: booleans, bevels, lofts), the boulders in
 * Hullyeah-Pipe (https://wrong.systems/hullyeah — mesh conditioning: a scan
 * fixture, decimated to a budget). Both are fetched by `npx` at the versions
 * pinned below and run as WebAssembly; neither is a dependency of the client
 * and neither ships. What ships is their *output*, committed like
 * `villager.glb`, so CI and a fresh checkout need no network to have models.
 *
 * What this script adds between the engines and the game:
 *
 * - **One file, one mesh per model.** `kit.glb` holds a named mesh for each
 *   source, each a single indexed primitive in the layout `readGlb`
 *   (`web/src/renderer/geometry.ts`) reads: tightly packed float `POSITION`,
 *   `NORMAL`, `COLOR_0` and `_TEAM`.
 * - **Colour is a vertex attribute** (`docs/specs/rendering.md`, *Models*): an
 *   `InstancedMesh` has one material, so every Forma `mat(...)` is baked into
 *   `COLOR_0`. glTF's `baseColorFactor` is linear and so is three's working
 *   space, so the number is copied, not converted.
 * - **The side's colour is a mask.** A material named `team` is the owner's
 *   outright (`_TEAM` = 1); `team35` is 35% the owner's; a suffix (`team_b`)
 *   is a second shade of the same. Everything else is 0.
 * - **Normals by crease angle**, so a round tower is round and a merlon has
 *   edges, from the same triangles.
 * - **Ambient occlusion in the vertex colours.** The game lights these with one
 *   sun and a flat ambient and casts no shadows on them, so an eave never
 *   darkened the wall under it. Here every vertex looks at its own model and
 *   the ground it stands on, and what it cannot see of the sky is multiplied
 *   into its colour once, at build time, for nothing at run time.
 * - **Gates.** Forma runs `--strict`, so a part that is not a watertight
 *   manifold fails the build. Hullyeah then inspects the assembled model and
 *   must report it grounded, and every model has a triangle budget in `MODELS`
 *   below that it may not exceed.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "models");
const OUT = join(ROOT, "web/public/models/kit.glb");

/** Pinned: a new engine version is a new set of triangles, so it is a diff. */
const FORMA = "forma-3d@0.4.5";
const HULLYEAH = "hullyeah-3d@0.4.0";

/**
 * Every model in the kit: its source, its triangle budget, and how far a
 * crease may bend before it is an edge (degrees).
 *
 * The budgets are what `docs/specs/rendering.md` counts with. A building is
 * drawn a few hundred times at most; a boulder up to `MAX_ROCKS` times, which
 * is why it gets a tenth of the triangles.
 */
const MODELS = [
  { name: "hut", file: "hut.forma", budget: 520, crease: 40 },
  { name: "house", file: "house.forma", budget: 1150, crease: 40 },
  { name: "keep", file: "keep.forma", budget: 540, crease: 40 },
  { name: "wall", file: "wall.forma", budget: 130, crease: 40 },
  // A compound, authored at its own size and brought down to the footprint
  // `vegetation.ts` rings the outer buildings around.
  { name: "citadel", file: "citadel.forma", budget: 2000, crease: 40, scale: 0.8 },
  { name: "magnet", file: "magnet.forma", budget: 220, crease: 40 },
  // The flora, two variants a species. Drawn by the thousand (`MAX_CONIFERS`
  // and its siblings in `vegetation.ts`), so these are the budgets that matter:
  // a triangle here is up to 4,000 on the planet.
  { name: "conifer-a", file: "conifer-a.forma", budget: 90, crease: 35 },
  { name: "conifer-b", file: "conifer-b.forma", budget: 90, crease: 35 },
  { name: "broadleaf-a", file: "broadleaf-a.forma", budget: 310, crease: 60 },
  { name: "broadleaf-b", file: "broadleaf-b.forma", budget: 310, crease: 60 },
  { name: "palm-a", file: "palm-a.forma", budget: 190, crease: 30 },
  { name: "palm-b", file: "palm-b.forma", budget: 190, crease: 30 },
  { name: "scrub-a", file: "scrub-a.forma", budget: 48, crease: 0 },
  { name: "scrub-b", file: "scrub-b.forma", budget: 48, crease: 0 },
  // Faceted on purpose: a boulder with averaged normals is a potato. Painted
  // here, since a scan fixture has no materials: the terrain shader's rock
  // (`MAT_ROCK` in `planet.ts`), a little lighter, as a stone on it would be.
  { name: "rock-a", file: "rock-a.hull", budget: 64, crease: 0, colour: [0.46, 0.41, 0.34] },
  { name: "rock-b", file: "rock-b.hull", budget: 64, crease: 0, colour: [0.46, 0.41, 0.34] },
  { name: "rock-c", file: "rock-c.hull", budget: 48, crease: 0, colour: [0.46, 0.41, 0.34] },
];

/** How dark a fully enclosed vertex gets. Not 0: the ambient is not black. */
const AO_FLOOR = 0.55;
const AO_RAYS = 48;
/** Rays longer than this see the sky: occlusion is a local thing. */
const AO_REACH = 1.2;

const previewAt = process.argv.indexOf("--preview");
const PREVIEW = previewAt >= 0 ? resolve(process.argv[previewAt + 1] ?? "preview") : null;
if (PREVIEW) mkdirSync(PREVIEW, { recursive: true });

const work = mkdtempSync(join(tmpdir(), "diomano-models-"));

function run(pkg, bin, args) {
  try {
    return execFileSync("npx", ["-y", "-p", pkg, bin, ...args], {
      cwd: SRC,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const out = `${err.stdout ?? ""}${err.stderr ?? ""}`.trim();
    throw new Error(`${bin} ${args.join(" ")}\n${out || err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Reading what the engines wrote
// ---------------------------------------------------------------------------

function parseGlb(file) {
  const b = readFileSync(file);
  if (b.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a GLB`);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= b.length) {
    const length = b.readUInt32LE(offset);
    const kind = b.readUInt32LE(offset + 4);
    const body = b.subarray(offset + 8, offset + 8 + length);
    if (kind === 0x4e4f534a) json = JSON.parse(body.toString("utf8"));
    else if (kind === 0x004e4942) bin = body;
    offset += 8 + length;
  }
  if (!json || !bin) throw new Error(`${file}: no JSON or BIN chunk`);
  return { json, bin };
}

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** One accessor as plain numbers, whatever it was stored as. */
function accessor({ json, bin }, index) {
  const a = json.accessors[index];
  const view = json.bufferViews[a.bufferView];
  const width = COMPONENTS[a.type];
  const size = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType];
  const stride = view.byteStride ?? width * size;
  const base = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const get = {
    5120: (o) => bin.readInt8(o),
    5121: (o) => bin.readUInt8(o),
    5122: (o) => bin.readInt16LE(o),
    5123: (o) => bin.readUInt16LE(o),
    5125: (o) => bin.readUInt32LE(o),
    5126: (o) => bin.readFloatLE(o),
  }[a.componentType];
  // `KHR_mesh_quantization` stores positions as normalised integers.
  const norm = a.normalized
    ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType]
    : 1;
  const out = new Array(a.count * width);
  for (let i = 0; i < a.count; i++) {
    for (let k = 0; k < width; k++) out[i * width + k] = get(base + i * stride + k * size) / norm;
  }
  return out;
}

/** Column-major 4×4 from a node's `matrix` or its TRS. */
function nodeMatrix(node) {
  if (node.matrix) return node.matrix;
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * Every triangle of a GLB in world space, as a soup: nine floats a triangle,
 * with the colour and team weight of the material it was drawn in.
 */
function soup(glb, fallbackColour) {
  const { json } = glb;
  const tris = [];
  const visit = (index, parent) => {
    const node = json.nodes[index];
    const m = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      // A mirrored node flips the winding with it.
      const det =
        m[0] * (m[5] * m[10] - m[9] * m[6]) -
        m[4] * (m[1] * m[10] - m[9] * m[2]) +
        m[8] * (m[1] * m[6] - m[5] * m[2]);
      for (const primitive of json.meshes[node.mesh].primitives) {
        if (primitive.mode !== undefined && primitive.mode !== 4) continue;
        const p = accessor(glb, primitive.attributes.POSITION);
        const index =
          primitive.indices !== undefined
            ? accessor(glb, primitive.indices)
            : p.map((_, i) => i).slice(0, p.length / 3);
        const material = json.materials?.[primitive.material];
        const base = material?.pbrMetallicRoughness?.baseColorFactor;
        const colour = fallbackColour ?? (base ? base.slice(0, 3) : [1, 1, 1]);
        const name = material?.name ?? "";
        const teamMatch = /^team(\d*)(?:_\w+)?$/.exec(name);
        const team = teamMatch ? (teamMatch[1] ? Number(teamMatch[1]) / 100 : 1) : 0;
        for (let t = 0; t + 2 < index.length; t += 3) {
          const order = det < 0 ? [0, 2, 1] : [0, 1, 2];
          const v = [];
          for (const k of order) {
            const i = index[t + k] * 3;
            const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
            v.push(
              m[0] * x + m[4] * y + m[8] * z + m[12],
              m[1] * x + m[5] * y + m[9] * z + m[13],
              m[2] * x + m[6] * y + m[10] * z + m[14],
            );
          }
          tris.push({ v, colour, team, part: name });
        }
      }
    }
    for (const child of node.children ?? []) visit(child, m);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  for (const root of scene?.nodes ?? json.nodes.map((_, i) => i)) visit(root, IDENTITY);
  return tris;
}

// ---------------------------------------------------------------------------
// Shading baked into the file
// ---------------------------------------------------------------------------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalise = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * A normal per corner: the area-weighted mean of the faces around that
 * position which are in the same part and within `crease` of this one.
 */
function cornerNormals(tris, crease) {
  const faces = tris.map(({ v }) => {
    const a = v.slice(0, 3);
    const n = cross(sub(v.slice(3, 6), a), sub(v.slice(6, 9), a));
    return { area: n, unit: normalise(n) };
  });
  const key = (v, k) =>
    `${Math.round(v[k * 3] * 1e4)},${Math.round(v[k * 3 + 1] * 1e4)},${Math.round(v[k * 3 + 2] * 1e4)}`;
  const around = new Map();
  tris.forEach(({ v }, f) => {
    for (let k = 0; k < 3; k++) {
      const id = key(v, k);
      if (!around.has(id)) around.set(id, []);
      around.get(id).push(f);
    }
  });
  const limit = Math.cos((crease * Math.PI) / 180);
  return tris.map(({ v, part }, f) => {
    const out = [];
    for (let k = 0; k < 3; k++) {
      let n = [0, 0, 0];
      for (const g of around.get(key(v, k))) {
        if (g !== f && (tris[g].part !== part || dot(faces[g].unit, faces[f].unit) < limit))
          continue;
        n = [n[0] + faces[g].area[0], n[1] + faces[g].area[1], n[2] + faces[g].area[2]];
      }
      out.push(normalise(n));
    }
    return out;
  });
}

/** Möller–Trumbore: the distance along `d` from `o` to the triangle, or Infinity. */
function hit(o, d, v) {
  const e1 = [v[3] - v[0], v[4] - v[1], v[5] - v[2]];
  const e2 = [v[6] - v[0], v[7] - v[1], v[8] - v[2]];
  const p = cross(d, e2);
  const det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return Number.POSITIVE_INFINITY;
  const s = [o[0] - v[0], o[1] - v[1], o[2] - v[2]];
  const u = dot(s, p) / det;
  if (u < 0 || u > 1) return Number.POSITIVE_INFINITY;
  const q = cross(s, e1);
  const w = dot(d, q) / det;
  if (w < 0 || u + w > 1) return Number.POSITIVE_INFINITY;
  const t = dot(e2, q) / det;
  return t > 1e-4 ? t : Number.POSITIVE_INFINITY;
}

/**
 * The fixed set of directions every vertex looks along: a Fibonacci sphere,
 * so the result is the same on every machine and every run.
 */
const SPHERE = Array.from({ length: AO_RAYS * 2 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / (AO_RAYS * 2);
  const r = Math.sqrt(1 - y * y);
  const phi = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(phi) * r, y, Math.sin(phi) * r];
});

/**
 * How much of the sky a point sees, cosine-weighted, 0..1.
 *
 * The ground is part of the scene: a ray heading below the horizon is
 * occluded, which is what seats a model on the terrain. Sampled a little off
 * the surface and pulled towards the face's centre, so a vertex in a seam
 * measures the face it belongs to and not the crack it sits in.
 */
function skyAt(point, normal, tris) {
  let open = 0;
  let total = 0;
  for (const d of SPHERE) {
    const weight = dot(d, normal);
    if (weight <= 0.05) continue;
    total += weight;
    if (d[1] < -0.02) continue;
    let blocked = false;
    for (const { v } of tris) {
      if (hit(point, d, v) < AO_REACH) {
        blocked = true;
        break;
      }
    }
    if (!blocked) open += weight;
  }
  return total > 0 ? open / total : 1;
}

function bake(tris, { crease, ao = true }) {
  const normals = cornerNormals(tris, crease);
  const vertices = new Map();
  const position = [];
  const normal = [];
  const colour = [];
  const team = [];
  const index = [];
  tris.forEach((tri, f) => {
    const centre = [0, 1, 2].map((a) => (tri.v[a] + tri.v[a + 3] + tri.v[a + 6]) / 3);
    for (let k = 0; k < 3; k++) {
      const p = tri.v.slice(k * 3, k * 3 + 3);
      const n = normals[f][k];
      let shade = 1;
      if (ao) {
        const from = [0, 1, 2].map((a) => p[a] + (centre[a] - p[a]) * 0.12 + n[a] * 0.004);
        shade = AO_FLOOR + (1 - AO_FLOOR) * skyAt(from, n, tris);
      }
      const c = tri.colour.map((x) => x * shade);
      const id = [...p, ...n, ...c, tri.team].map((x) => Math.round(x * 2e3)).join(",");
      let at = vertices.get(id);
      if (at === undefined) {
        at = position.length / 3;
        vertices.set(id, at);
        position.push(...p);
        normal.push(...n);
        colour.push(...c);
        team.push(tri.team);
      }
      index.push(at);
    }
  });
  return { position, normal, colour, team, index };
}

// ---------------------------------------------------------------------------
// Writing the kit
// ---------------------------------------------------------------------------

function writeKit(meshes) {
  const chunks = [];
  let length = 0;
  const json = {
    asset: { version: "2.0", generator: "diomano scripts/build-models.mjs" },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((m, i) => ({ name: m.name, mesh: i })),
    meshes: [],
    accessors: [],
    bufferViews: [],
    buffers: [],
  };
  const push = (array, type, componentType, target, bounds) => {
    const typed = componentType === 5126 ? new Float32Array(array) : new Uint16Array(array);
    const bytes = Buffer.from(typed.buffer);
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, target });
    const accessor = {
      bufferView: json.bufferViews.length - 1,
      componentType,
      count: array.length / COMPONENTS[type],
      type,
    };
    if (bounds) {
      accessor.min = [0, 1, 2].map((k) =>
        Math.min(...array.filter((_, i) => i % 3 === k).map(Math.fround)),
      );
      accessor.max = [0, 1, 2].map((k) =>
        Math.max(...array.filter((_, i) => i % 3 === k).map(Math.fround)),
      );
    }
    json.accessors.push(accessor);
    chunks.push(padded);
    length += padded.length;
    return json.accessors.length - 1;
  };
  for (const m of meshes) {
    if (m.position.length / 3 > 65535) throw new Error(`${m.name}: too many vertices for u16`);
    json.meshes.push({
      name: m.name,
      primitives: [
        {
          attributes: {
            POSITION: push(m.position, "VEC3", 5126, 34962, true),
            NORMAL: push(m.normal, "VEC3", 5126, 34962),
            COLOR_0: push(m.colour, "VEC3", 5126, 34962),
            _TEAM: push(m.team, "SCALAR", 5126, 34962),
          },
          indices: push(m.index, "SCALAR", 5123, 34963),
          mode: 4,
        },
      ],
    });
  }
  json.buffers.push({ byteLength: length });
  let text = Buffer.from(JSON.stringify(json), "utf8");
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const chunk = (kind, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(kind, 4);
    return Buffer.concat([head, body]);
  };
  writeFileSync(OUT, Buffer.concat([header, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)]));
}

// ---------------------------------------------------------------------------
// The build
// ---------------------------------------------------------------------------

const built = [];
try {
  for (const model of MODELS) {
    const raw = join(work, `${model.name}.glb`);
    const preview = PREVIEW ? join(PREVIEW, `${model.name}.png`) : null;
    if (model.file.endsWith(".forma")) {
      // `--strict`: a part that is not a closed manifold is exit code 3.
      const args = ["eval", "--strict", "--scene", "--out", raw];
      if (preview) args.push("--render", preview, "--view", "iso");
      run(FORMA, "forma-3d", [...args, model.file]);
    } else {
      const args = ["eval", "--strict", "--out", raw];
      if (preview) args.push("--render", preview);
      run(HULLYEAH, "hullyeah-3d", [...args, model.file]);
    }
    // The second engine's opinion of the first one's file. Hullyeah reads the
    // assembled scene and has to find it standing on z = 0: a model that
    // floats or sinks is one that floats or sinks on the planet.
    const report = run(HULLYEAH, "hullyeah-3d", ["inspect", raw]);
    if (!/grounded=true/.test(report)) {
      throw new Error(`${model.name}: not grounded\n${report}`);
    }
    const tris = soup(parseGlb(raw), model.colour);
    if (model.scale) for (const tri of tris) tri.v = tri.v.map((x) => x * model.scale);
    if (tris.length > model.budget) {
      throw new Error(`${model.name}: ${tris.length} triangles, budget ${model.budget}`);
    }
    const mesh = bake(tris, model);
    built.push({ name: model.name, ...mesh });
    console.log(
      `${model.name.padEnd(12)} ${String(tris.length).padStart(5)} Δ of ${String(model.budget).padStart(4)}   ${String(mesh.position.length / 3).padStart(5)} vertices`,
    );
  }
  writeKit(built);
  const total = built.reduce((n, m) => n + m.index.length / 3, 0);
  console.log(`${OUT}: ${readFileSync(OUT).length} bytes, ${total} Δ in ${built.length} models`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
