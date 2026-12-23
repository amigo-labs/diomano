/**
 * Instanced vegetation, settlements, walkers, pickups and papal magnets.
 * HANDOFF §7.3 tier 2, §7.4.
 *
 * Density comes from the `vegetation` field, which is *simulation state*
 * (§3.7) — the same field that damps water transfer in §4.3. So when a player
 * cuts a notch in a treeline and the next flood focuses through it, the trees
 * that vanished are the ones that stopped damping. The picture and the mechanic
 * are the same number.
 *
 * Everything is one instanced draw call per kind.
 *
 * # Scale is not free choice here
 *
 * `HEIGHT_TO_RADIUS` puts the planet's entire relief at about 2.4 cell widths
 * (`docs/specs/rendering.md`). Anything standing on the surface is therefore
 * competing with the mountains for silhouette, and a tree that used to be
 * `cellScale * 1.6` tall was two thirds the height of the tallest peak on the
 * planet — from orbit the forests read as a lattice of spikes sawing through
 * the limb, which is precisely the curvature §7.2 calls the visual identity.
 * Everything here is sized as a fraction of a cell with that in mind.
 *
 * # Placement is hashed, not random
 *
 * Jitter and rotation come from a hash of `(face, x, y, slot)`, never from
 * `Math.random`. The look has to be identical on reload and identical between
 * two clients watching the same match, and a reshuffling forest would be a
 * distraction rather than a variation. This is render-side and deliberately
 * unconnected to the simulation PRNG (§10).
 */

import * as THREE from "three";
import type { Sim } from "../main";
import type { QualityTier } from "../main";
import { CLOUD_NOISE_GLSL, SKY_GLSL } from "./atmosphere";
import { readGlb } from "./geometry";
import { SPECIES, buildingModels, floraModels, propModels } from "./models";
import { NOISE } from "./noise";
import {
  CHAMPION_ACCENT,
  LEADER_ACCENT,
  MAGNET_TEAM,
  type Rgb,
  SETTLEMENT_TEAM,
  TEAM_MASK_GLSL,
  WALKER_TEAM,
  pickupColour,
  teamColour,
} from "./palette";
import { cellDirectionInto } from "./planet";
import { BASE_RADIUS, HEIGHT_TO_RADIUS } from "./scale";
import { SHADOW_GLSL, SHADOW_LAYER } from "./shadow";
import type { View } from "./view";

/** Vegetation density below which a cell grows a tree. */
const VEGETATION_THRESHOLD = 40;
/**
 * Density below which a cell grows nothing at all.
 *
 * Between this and `VEGETATION_THRESHOLD` a cell grows *undergrowth*. That band
 * used to draw nothing: the terrain shader greens ground from `fertility` the
 * moment a match starts, so a cell that was visibly becoming meadow carried no
 * object of any kind until it crossed 40 in one step and a whole conifer
 * appeared on it. Scrub is what actually grows there.
 */
const UNDERGROWTH_THRESHOLD = 12;

/**
 * Per-species instance budgets.
 *
 * Sized so the worst case is about the same triangle load as the single
 * 6,000-cone forest this replaced (~90k), not four times it: the scrub and the
 * conifer are open-ended cones of five and six triangles, and only the
 * broadleaf pays for a trunk and a crown.
 */
const MAX_CONIFERS = 2400;
const MAX_BROADLEAVES = 1600;
const MAX_PALMS = 700;
const MAX_SCRUB = 4000;
/** Settlements draw as a cluster, so the budget is blocks and not settlements. */
const MAX_BLOCKS = 2048;
const MAX_WALKERS = 1024;
const MAX_PICKUPS = 32;
/** How far from a settlement's centre its people stand, in cells: clear of its eaves. */
const DOORSTEP = 0.8;
/**
 * Boulders, across the three models of the kit. A planet is mostly rock and
 * most of it is under the sea; a grown archipelago shows a few thousand rock
 * cells, of which `ROCK_DENSITY` carry a stone. ~57 triangles each.
 */
const MAX_ROCKS = 1500;
/** The share of sampled rock cells that carry a boulder on level ground. */
const ROCK_DENSITY = 0.07;
/** The same on a slope: scree gathers under a cliff, on whatever lies there. */
const SCREE_DENSITY = 0.3;
/** Height units between a cell and its lowest neighbour that make it a slope. */
const SCREE_RELIEF = 26;

/** The drop to the next cell from which a shore is rock: 14 degrees, the middle
 * of the terrain shader's `CRAG_FROM` to `CRAG_FULL`. */
const CRAG_DROP = 75;
/** Cells are sampled every N-th cell, so a full forest is legible not solid. */
const SAMPLE_STRIDE = 2;
/** Ticks between flora rebuilds. Vegetation grows over minutes, not frames. */
const FLORA_REBUILD_TICKS = 15;

/** Material ids, mirroring `world.rs`. Only the three the flora and rocks key off. */
const MAT_ROCK = 0;
const MAT_SAND = 1;
const MAT_SOIL = 2;

/**
 * Height units above the current sea level under which sand is *beach* sand.
 *
 * The same 0.0075 radii the terrain shader draws its beach band over
 * (`planet.ts`), converted back through `HEIGHT_TO_RADIUS`. Palms belong on the
 * strip the shader is already painting as beach, and mirroring the number is
 * how the two agree about where that strip is.
 */
const BEACH_TOP = 0.0075 / HEIGHT_TO_RADIUS;

/** Above this, conifers only: the treeline, in height units above sea level. */
const CONIFER_LINE = 360;

/** Fertility under which a cell grows conifers whatever its altitude. */
const CONIFER_FERTILITY = 96;

/** Fertility a beach sand cell needs before it grows a palm. */
const PALM_FERTILITY = 60;

/**
 * Fertility at which bare ground grows scrub even with nothing sprouted yet.
 *
 * Measured rather than guessed. `vegetation` is capped at `fertility`, so the
 * *most* fertile ground is exactly the ground that becomes forest and never
 * needs scrub; on a grown archipelago at tick 9,000 only ~57 land cells carry
 * fertility above 192 and every one of them is already wooded. The band that
 * has nowhere else to go is the middle one — fertile enough to be painted as
 * meadow by the terrain shader, never fertile enough to raise a tree.
 */
const SCRUB_FERTILITY = 40;

/**
 * Height units above the sea over which scrub gives out: the lower edge of the
 * terrain shader's snow, which starts at 0.034 radii less its raggedness.
 */
const SCRUB_LINE = 330;

/**
 * How closely a clump stands, in cells between neighbours, by species order
 * (conifer, broadleaf, palm, scrub). Crowns touch and overlap: that is what
 * makes a wood a wood and not a plantation.
 */
const CLUMP_SPACING = [0.2, 0.25, 0.34, 0.13] as const;
/** The turn between one stem of a clump and the next: the golden angle. */
const CLUMP_TURN = 2.39996;

/** Walker flag bits, mirroring `world.rs`. */
const WALKER_LEADER = 1 << 1;
const WALKER_CHAMPION = 1 << 2;

/**
 * The figure's proportions, mirroring `scripts/build-figure.mjs`.
 *
 * The model carries no rig — a thousand skinned meshes is not a budget this
 * project has — so the walk cycle is a vertex-shader rotation about these
 * heights. Our own figure says per vertex which limb it is (`_LIMB`), so its
 * smock can hang past the hip without walking off with the legs. A figure that
 * does not say is split by these numbers (`limbsFromPosition`), which is what
 * lets any upright humanoid be dropped in place of `villager.glb`.
 */
const FIGURE = { hip: 0.46, shoulder: 0.7, torsoHalfWidth: 0.115 } as const;

/** Limb ids, as the vertex shader reads them. */
const LIMB = { body: 0, armLeft: 1, armRight: 2, legLeft: 3, legRight: 4 } as const;

/** Guess each vertex's limb from where it is, for a figure that does not say. */
function limbsFromPosition(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute("position");
  const limbs = new Float32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    // Order matters: a leg is decided by height alone, an arm needs height
    // *and* being outboard of the torso, or the chest swings with the arms.
    if (y < FIGURE.hip) limbs[i] = x < 0 ? LIMB.legLeft : LIMB.legRight;
    else if (y < FIGURE.shoulder && Math.abs(x) > FIGURE.torsoHalfWidth) {
      limbs[i] = x < 0 ? LIMB.armLeft : LIMB.armRight;
    } else limbs[i] = LIMB.body;
  }
  geometry.setAttribute("limb", new THREE.BufferAttribute(limbs, 1));
}

export interface Vegetation {
  readonly group: THREE.Group;
  /**
   * `alpha` is the sub-tick interpolation factor from `loop.ts`.
   *
   * Everything here except the walkers is a function of simulation state and is
   * rebuilt only when `tick` changes; the walkers are drawn every frame, because
   * at 30 Hz against a 60 or 144 Hz display a population that only moved on a
   * tick visibly stepped. The factor has been available since the loop was
   * written and only the hand ever used it.
   */
  sync(tick: number, alpha: number): void;
  /**
   * Forget the match. `restart` re-initialises the world in place and the tick
   * counter goes back to zero; every "rebuild when the tick has moved N past the
   * last one" gate in here would otherwise wait for the *new* match to outlast
   * the old one — measured as the dead world's forest standing over the new
   * ocean for as long as the previous match had run.
   */
  reset(): void;
}

/**
 * Deterministic hash to the unit interval.
 *
 * Integer mixing rather than `Math.sin` tricks: this is called tens of thousands
 * of times per rebuild, and a hash with visible structure would put that
 * structure into the forest.
 */
function hash01(a: number, b: number, c: number, d: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) >>> 0;
  h = (h + Math.imul(c, 2246822519) + Math.imul(d, 3266489917)) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function createVegetation(sim: Sim, tier: QualityTier, view: View): Vegetation {
  const group = new THREE.Group();

  /**
   * One instanced mesh per species, wired the same way.
   *
   * The base colours are all lighter than they look like they should be: at
   * this ambient level a dark albedo makes every face away from the sun read as
   * black rather than as shadow. And every one of them is hazed like the ground
   * it stands on — a forest is the densest edge detail on the planet, so a
   * treeline that stayed crisp against ground the air had already washed out
   * was the one thing that gave the horizon away as a painted band rather than
   * as distance.
   */
  const species = (geometry: THREE.BufferGeometry, colour: number, cap: number) => {
    const mesh = new THREE.InstancedMesh(geometry, hazedLambert(view, colour, geometry), cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.frustumCulled = false;
    mesh.layers.enable(SHADOW_LAYER);
    mesh.count = 0;
    return mesh;
  };

  // Vegetation is a tier-2 feature (§7.3): tier 1 draws no flora, so it builds
  // none — four instanced meshes with their matrix and colour buffers used to
  // be allocated and never added to the scene. The geometry lives in
  // `models.ts`; each species has two variants, one instanced mesh each, and
  // the cap is shared between them.
  const models = tier >= 2 ? floraModels(tier) : null;
  const caps = [MAX_CONIFERS, MAX_BROADLEAVES, MAX_PALMS, MAX_SCRUB];
  const floraCaps: number[][] = (models?.geometries ?? []).map((variants, kind) =>
    variants.map(() => Math.ceil((caps[kind] ?? 0) / variants.length)),
  );
  const flora: THREE.InstancedMesh[][] = (models?.geometries ?? []).map((variants, kind) =>
    variants.map((g, v) =>
      species(g, models?.colours[kind] ?? 0xffffff, floraCaps[kind]?.[v] ?? 0),
    ),
  );

  /** Species indices into `flora`, so the rules below read as what they mean. */
  const CONIFER = SPECIES.conifer;
  const BROADLEAF = SPECIES.broadleaf;
  const PALM = SPECIES.palm;
  const SCRUB = SPECIES.scrub;

  // Settlements are drawn as a *cluster* of blocks whose count is their tier.
  // Population distribution at a glance is half of "the planet is the
  // scoreboard", and one box scaled up by tier is the same silhouette at every
  // tier — a village and a town differed only in how many pixels they covered.
  //
  // At tier 2 the blocks are buildings: a hut, a house, a keep, a wall segment
  // and a citadel, each its own instanced mesh so a village and a citadel
  // differ in shape and not only in count. Tier 1 draws a roofed block for each.
  const houses = buildingModels(tier);
  const building = (geometry: THREE.BufferGeometry) => {
    // The team mask is read by the settlement shader whether or not a model
    // has team parts; a wall segment has none, so it is all zeros.
    if (!geometry.hasAttribute("team")) {
      const count = geometry.getAttribute("position").count;
      geometry.setAttribute("team", new THREE.BufferAttribute(new Float32Array(count), 1));
    }
    const mesh = new THREE.InstancedMesh(
      geometry,
      settlementMaterial(view, houses.colour, geometry),
      MAX_BLOCKS,
    );
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BLOCKS * 3), 3);
    mesh.frustumCulled = false;
    mesh.layers.enable(SHADOW_LAYER);
    mesh.count = 0;
    return mesh;
  };
  const huts = building(houses.hut);
  const homes = building(houses.house);
  const towers = building(houses.tower);
  const walls = building(houses.wall);
  const citadels = building(houses.citadel);
  const buildings = [huts, homes, towers, walls, citadels];
  /** Indices into `buildings`, so the settlement rules read as what they mean. */
  const HUT = 0;
  const HOUSE = 1;
  const KEEP = 2;
  const WALL = 3;
  const CITADEL = 4;

  // Walkers: tiny, and they must separate from any terrain, so they get a rim
  // light in the shader rather than relying on contrast (§7.3 tier 1).
  //
  // A capsule until the model lands, and then people. The capsule is not a
  // placeholder that was never replaced — it is what the population looks like
  // for the fraction of a second before `villager.glb` finishes loading, and
  // the swap costs one geometry assignment because the instance transforms do
  // not care what they are transforming.
  const walkerGeometry = new THREE.CapsuleGeometry(0.25, 0.5, 3, 6);
  walkerGeometry.translate(0, 0.5, 0);
  const walkerMat = walkerMaterial(view);
  const walkers: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material> =
    new THREE.InstancedMesh(walkerGeometry, walkerMat, MAX_WALKERS);
  /**
   * Walk phase, one float per instance: the fraction is the phase and the sign
   * says whether this figure is moving. Attached to whichever geometry is
   * current, so it survives the swap from capsule to model.
   */
  const walkPhase = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WALKERS), 1);
  walkPhase.setUsage(THREE.DynamicDrawUsage);
  /** Rank, one float per instance: 0 walker, 1 leader, 2 champion. Rides like `walkPhase`. */
  const walkRank = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WALKERS), 1);
  walkRank.setUsage(THREE.DynamicDrawUsage);
  walkerGeometry.setAttribute("walk", walkPhase);
  walkerGeometry.setAttribute("rank", walkRank);
  // Every vertex of the stand-in capsule is "body", so it bobs and swings
  // nothing, and it is the side's colour all over: it has no tabard to put it
  // on. The attributes have to exist on it regardless: a shader that declares
  // an attribute the geometry lacks reads a generic value, and three gives no
  // warning that it happened.
  figureAttributes(walkerGeometry, 1);
  walkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  walkers.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_WALKERS * 3), 3);
  walkers.frustumCulled = false;
  walkers.layers.enable(SHADOW_LAYER);
  walkers.count = 0;

  /**
   * Fetch the figure and put the population inside it.
   *
   * Fetched rather than bundled, and read by `readGlb` rather than by three's
   * `GLTFLoader` — which costs 45 kB of itself plus 214 kB of three it drags
   * back in, to read a file whose entire content is two float arrays. See
   * `geometry.ts` for the whole argument.
   *
   * Limbs, colour and team mask are read from the file when it has them
   * (`_LIMB`, `COLOR_0`, `_TEAM`). A replacement figure without them has its
   * limbs worked out from vertex positions and is drawn white and tinted all
   * over, so it can be a plain glTF that anything can produce.
   */
  const loadFigure = async (): Promise<void> => {
    // Two figures from the same generator: the detailed one at tier 2, the
    // original boxes at tier 1, where a thousand of them may be on screen on
    // integrated graphics.
    const file = tier >= 2 ? "/models/villager.glb" : "/models/villager-low.glb";
    const response = await fetch(file);
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    const geometry = readGlb(await response.arrayBuffer());

    if (!geometry.hasAttribute("limb")) limbsFromPosition(geometry);
    geometry.setAttribute("walk", walkPhase);
    geometry.setAttribute("rank", walkRank);
    figureAttributes(geometry, 1);
    walkers.geometry.dispose();
    walkers.geometry = geometry;
  };

  // Started here rather than awaited anywhere: `createVegetation` runs behind
  // the title card, so the model and three's glTF loader arrive during the same
  // window the wasm and the renderer do, and the match never waits for them.
  //
  // A failure keeps the capsules. A population drawn as capsules is a worse
  // game than one drawn as people and it is still a game; a black screen
  // because a decorative mesh 404'd is not.
  void loadFigure().catch((err: unknown) => {
    console.warn("the figure model did not load; drawing capsules", err);
  });

  // One-shot pickups (§5.3): free single-use powers lying on the terrain.
  // Contested map objects, so they have to be findable from orbit — hence a
  // bright unlit crystal rather than something that shades into the ground. Its
  // colour is the power it grants (`PICKUP_POWER`), and its facets are shaded
  // into its vertex colours, since an unlit material has no light to find them.
  const props = propModels(tier);
  const pickupMesh = new THREE.InstancedMesh(
    props.pickup,
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
    }),
    MAX_PICKUPS,
  );
  pickupMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pickupMesh.instanceColor = new THREE.InstancedBufferAttribute(
    new Float32Array(MAX_PICKUPS * 3),
    3,
  );
  pickupMesh.frustumCulled = false;
  pickupMesh.count = 0;

  // The papal magnet (§5.1). It had no visual at all, despite being the game's
  // only click-verb and the anchor of the leader-invincibility rule of §4.7 —
  // "my leader is safe on the magnet" is unusable advice if you cannot see
  // where the magnet is. A spire, because it has to be findable from orbit and
  // anything lying flat on the ground is not.
  //
  // Drawn with the walkers' material, for its rim light; it stands still, and
  // `figureAttributes` gives it the zeros that say so.
  figureAttributes(props.magnet, 1);
  const magnets = new THREE.InstancedMesh(props.magnet, walkerMaterial(view), 2);
  magnets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  magnets.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(2 * 3), 3);
  magnets.frustumCulled = false;
  magnets.layers.enable(SHADOW_LAYER);
  magnets.count = 0;

  /** The kit's three boulders, empty until `loadKit` has them. */
  const rocks: THREE.InstancedMesh[] = [];
  const rockCap = Math.ceil(MAX_ROCKS / 3);

  /**
   * Fetch the model kit and put the settlements, the magnet, the flora and
   * the boulders inside it.
   *
   * `kit.glb` is written by `scripts/build-models.mjs` from the Forma and
   * Hullyeah sources in `models/`: one file, one named mesh per model, each
   * with its colours, its team mask and its ambient occlusion in the vertices
   * (`docs/ASSETS.md`). Tier 2 only — tier 1 keeps its blocks, for the same
   * reason it keeps the box figure.
   *
   * The procedural buildings of `models.ts` are what is drawn until this
   * resolves and what stays if it never does, exactly as the capsule stands in
   * for the figure. All of the kit is read before any of it is used, so a file
   * missing one model swaps nothing rather than half a village.
   */
  const loadKit = async (): Promise<void> => {
    const file = "/models/kit.glb";
    const response = await fetch(file);
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    const buffer = await response.arrayBuffer();
    const kit = ["hut", "house", "keep", "wall", "citadel"].map((name) => readGlb(buffer, name));
    const magnet = readGlb(buffer, "magnet");
    const stones = ["rock-a", "rock-b", "rock-c"].map((name) => readGlb(buffer, name));
    // `[species][variant]`, in `SPECIES` order, as `floraModels` lays them out.
    const plants = ["conifer", "broadleaf", "palm", "scrub"].map((name) =>
      ["a", "b"].map((variant) => readGlb(buffer, `${name}-${variant}`)),
    );

    buildings.forEach((mesh, kind) => {
      const geometry = kit[kind];
      if (!geometry) return;
      mesh.geometry.dispose();
      mesh.geometry = geometry;
    });
    flora.forEach((variants, kind) => {
      variants.forEach((mesh, v) => {
        const geometry = plants[kind]?.[v];
        if (!geometry) return;
        mesh.geometry.dispose();
        mesh.geometry = geometry;
      });
    });
    figureAttributes(magnet, 1);
    magnets.geometry.dispose();
    magnets.geometry = magnet;
    for (const geometry of stones) {
      const mesh = species(geometry, 0xffffff, rockCap);
      rocks.push(mesh);
      group.add(mesh);
    }
    // The flora pass is what scatters the boulders; do not wait for its timer.
    floraBuiltAt = Number.NEGATIVE_INFINITY;
  };
  if (tier >= 2) {
    void loadKit().catch((err: unknown) => {
      console.warn("the model kit did not load; keeping the procedural models", err);
    });
  }

  // Lighting lives in `atmosphere.ts`, with the sun it represents.
  if (models) group.add(...flora.flat());
  group.add(...buildings, walkers, pickupMesh, magnets);

  const dummy = new THREE.Object3D();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const spin = new THREE.Quaternion();
  const colour = new THREE.Color();
  /** One face edge spans a quarter of the circumference. */
  const cellScale = (Math.PI * 0.5 * BASE_RADIUS) / sim.N;

  /**
   * Write one instance, standing on the surface along `dir`.
   *
   * `turn` rotates the model about its own local up, which is what stops a few
   * thousand identical cones from reading as clones of one asset.
   */
  const place = (
    mesh: THREE.InstancedMesh,
    slot: number,
    radius: number,
    scale: number,
    turn: number,
  ): void => {
    dummy.position.copy(dir).multiplyScalar(radius);
    dummy.quaternion.setFromUnitVectors(up, dir);
    if (turn !== 0) {
      spin.setFromAxisAngle(dir, turn);
      dummy.quaternion.premultiply(spin);
    }
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(slot, dummy.matrix);
  };

  /** Surface radius at a cell, using the same height scale the mesher uses. */
  const radiusAt = (face: number, x: number, y: number): number => {
    const c = sim.idx(face, x, y);
    const h = sim.height[c] ?? 0;
    const w = sim.water[c] ?? 0;
    return BASE_RADIUS + (h + Math.max(w, 0)) * HEIGHT_TO_RADIUS;
  };

  /**
   * Keep a continuous face coordinate on its own face.
   *
   * Face coordinates run `0..N`. Hashed jitter and settlement spread both push
   * past that near an edge — a tree sampled at `x = 0` can land at `-0.5` — and
   * `cellDirectionInto` projects rather than switching faces, so it happily
   * extrapolates a direction *past* the cube face and the instance ends up off
   * the surface it belongs to, doubled up with the neighbouring face's. Clamping
   * is the right answer rather than seam-crossing: the offset is decorative, and
   * a tree pinned to the edge of its face is in the right place to within a
   * fraction of a cell.
   */
  const onFace = (f: number): number => (f < 0 ? 0 : f > sim.N ? sim.N : f);

  const vertsPerEdge = Math.round(Math.sqrt(sim.vertsPerChunk));
  const chunksPerEdge = sim.N / sim.chunkCells;
  /** Radius of the drawn ground at one corner of a chunk, straight from the mesh. */
  const cornerRadius = (chunk: number, i: number, j: number): number => {
    // The first ring of a chunk is its skirt, hence the ones.
    const v = (chunk * sim.vertsPerChunk + (j + 1) * vertsPerEdge + i + 1) * 3;
    const p = sim.meshPositions;
    return Math.hypot(p[v] ?? 0, p[v + 1] ?? 0, p[v + 2] ?? 0);
  };

  /**
   * Radius of the ground *as drawn* at a continuous face coordinate, bilinearly.
   *
   * From the mesh, not from `sim.height`. The mesher averages and smooths
   * (`mesh.rs`), so on a slope or a coast the drawn ground is not where the
   * cell's own height says, and everything placed by the latter hovered or was
   * buried there. Nobody could see it until the sun cast shadows: a bush and its
   * shadow then stood a cell apart.
   *
   * Corners sit at whole coordinates, cell centres between them.
   */
  const groundAt = (face: number, fx: number, fy: number): number => {
    const x = Math.min(Math.floor(fx), sim.N - 1);
    const y = Math.min(Math.floor(fy), sim.N - 1);
    const cx = Math.floor(x / sim.chunkCells);
    const cy = Math.floor(y / sim.chunkCells);
    const chunk = (face * chunksPerEdge + cy) * chunksPerEdge + cx;
    const i = x - cx * sim.chunkCells;
    const j = y - cy * sim.chunkCells;
    const tx = fx - x;
    const ty = fy - y;
    return (
      (cornerRadius(chunk, i, j) * (1 - tx) + cornerRadius(chunk, i + 1, j) * tx) * (1 - ty) +
      (cornerRadius(chunk, i, j + 1) * (1 - tx) + cornerRadius(chunk, i + 1, j + 1) * tx) * ty
    );
  };

  /** The ground, or the water over it: what a figure or a house stands on. */
  const surfaceAt = (face: number, fx: number, fy: number): number => {
    const ground = groundAt(face, fx, fy);
    const x = Math.min(Math.floor(fx), sim.N - 1);
    const y = Math.min(Math.floor(fy), sim.N - 1);
    const wet = (sim.water[sim.idx(face, x, y)] ?? 0) > 0;
    return wet ? Math.max(ground, radiusAt(face, x, y)) : ground;
  };

  /**
   * Which tree a *forested* cell grows, as an index into `flora`.
   *
   * Everything it reads is already in the renderer's views — material,
   * fertility, height against the live sea level — so this needs nothing new
   * from the simulation and cannot feed anything back into it. `vary` is the
   * cell's own deterministic hash: it blurs the two thresholds that would
   * otherwise draw a hard line across a hillside, which is the difference
   * between a treeline and a contour.
   */
  const treeAt = (material: number, fertility: number, above: number, vary: number): number => {
    // Cold and thin ground is conifer country, with the line itself softened by
    // a quarter of its own height.
    if (above > CONIFER_LINE * (0.85 + vary * 0.3)) return CONIFER;
    if (fertility < CONIFER_FERTILITY * (0.8 + vary * 0.4)) return CONIFER;
    // Rich soil grows broadleaves; rich anything-else does not.
    return material === MAT_SOIL ? BROADLEAF : CONIFER;
  };

  /**
   * Where things like to grow, 0..1 per cell: a slow field with a quicker one
   * on it, over the sphere so that it runs on across the cube's edges.
   *
   * Plants seed next to plants. Scattered by an even hash, every meadow had its
   * bushes at the same distance from one another, which is an orchard. With this
   * there are thickets, a ragged edge to them, and open ground between.
   *
   * It shapes the *scatter* only. Whether a cell is forest is the simulation's
   * to say, and every forested cell still shows at least one tree.
   */
  const thicket = new Float32Array(6 * sim.N * sim.N);
  {
    const lattice = (x: number, y: number, z: number, salt: number): number => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const iz = Math.floor(z);
      const ease = (t: number): number => t * t * (3 - 2 * t);
      const fx = ease(x - ix);
      const fy = ease(y - iy);
      const fz = ease(z - iz);
      let sum = 0;
      for (let k = 0; k < 8; k++) {
        const ox = k & 1;
        const oy = (k >> 1) & 1;
        const oz = k >> 2;
        sum +=
          hash01(ix + ox + 64, iy + oy + 64, iz + oz + 64, salt) *
          (ox ? fx : 1 - fx) *
          (oy ? fy : 1 - fy) *
          (oz ? fz : 1 - fz);
      }
      return sum;
    };
    for (let face = 0; face < 6; face++) {
      for (let y = 0; y < sim.N; y++) {
        for (let x = 0; x < sim.N; x++) {
          cellDirectionInto(dir, face, x + 0.5, y + 0.5, sim.N);
          const slow = lattice(dir.x * 7, dir.y * 7, dir.z * 7, 101);
          const quick = lattice(dir.x * 19, dir.y * 19, dir.z * 19, 102);
          // Averages of averages crowd round the middle; stretched, so that
          // there is such a thing as deep wood and such a thing as open field.
          const t = Math.min(Math.max((slow * 0.6 + quick * 0.4 - 0.3) / 0.4, 0), 1);
          thicket[(face * sim.N + y) * sim.N + x] = t * t * (3 - 2 * t);
        }
      }
    }
  }
  /**
   * The share of each species' stems that fit its budget, from the last rebuild.
   *
   * The rebuild walks the planet face by face, so a budget that simply ran out
   * left the last faces bald. Thinning evenly instead costs every wood a few
   * trees and no wood all of them.
   */
  const fits = [1, 1, 1, 1];

  /**
   * Rebuild every species.
   *
   * # Two sources, deliberately
   *
   * Forest comes from `vegetation` — what actually grew, and what the water
   * solver is damped by. Palms and scrub come from `fertility` — the potential.
   * That split is not a shortcut, it is the same one the terrain shader already
   * makes and documents: generation writes fertility and leaves vegetation at
   * zero, so fertile ground reads as meadow from tick zero rather than staying
   * bare until trees appear.
   *
   * It is also the only rule that can put a palm on a beach at all. The
   * `VEGETATION` rule in `materials.rs` grows only where the material is
   * `MAT_SOIL`, so a sand cell's `vegetation` is zero for the whole match: a
   * palm gated on it would have been code that never once ran. Keying the beach
   * off sand plus fertility is what a palm fringe actually is.
   */
  const rebuildFlora = (): void => {
    const counts = flora.map((variants) => variants.map(() => 0));
    const rockCounts = rocks.map(() => 0);
    /** Stems asked for per species, whether or not they fitted. */
    const wanted = [0, 0, 0, 0];
    const seaLevel = sim.e.dio_sea_level();
    // The smoothed coast runs a little inside the cells' own; what the scatter
    // drops beyond it would stand in the surf.
    const shore = BASE_RADIUS + (seaLevel + 4) * HEIGHT_TO_RADIUS;
    const last = sim.N - 1;

    /**
     * One clump: the eldest in the middle, the rest wound outward from it and
     * smaller the further they stand, as a thicket spreads from its first seed.
     */
    const clump = (
      kind: number,
      face: number,
      x: number,
      y: number,
      stems: number,
      veg: number,
      lush: number,
    ): void => {
      const variants = flora[kind];
      const variantCounts = counts[kind];
      if (!variants || !variantCounts) return;
      wanted[kind] = (wanted[kind] ?? 0) + stems;
      const salt = 20 + kind * 40;
      const cx = x + 0.5 + (hash01(face, x, y, salt) - 0.5) * SAMPLE_STRIDE;
      const cy = y + 0.5 + (hash01(face, x, y, salt + 1) - 0.5) * SAMPLE_STRIDE;
      const turn = hash01(face, x, y, salt + 2) * Math.PI * 2;
      // Deep in a thicket a clump spreads until it meets the next one.
      const spacing = (CLUMP_SPACING[kind] ?? 0.2) * (0.85 + lush * 0.9);
      for (let stem = 0; stem < stems; stem++) {
        const h = salt + 3 + stem * 4;
        // The first always stands: a forested cell never looks bare.
        if (stem > 0 && hash01(face, x, y, h) > (fits[kind] ?? 1)) continue;
        const vary = hash01(face, x, y, h + 1);
        const out = Math.sqrt(stem) * spacing * (0.8 + hash01(face, x, y, h + 2) * 0.7);
        const angle = turn + stem * CLUMP_TURN + (vary - 0.5) * 0.9;
        const jx = cx + Math.cos(angle) * out;
        const jy = cy + Math.sin(angle) * out;
        // Over the edge of its face is another face's ground. Dropped, not
        // clamped: clamping stood them in a row along the seam.
        if (jx < 0 || jy < 0 || jx > sim.N || jy > sim.N) continue;
        const ground = groundAt(face, jx, jy);
        if (ground < shore) continue;

        const variant = Math.min(
          variants.length - 1,
          Math.floor(hash01(face, x, y, h + 3) * variants.length),
        );
        const mesh = variants[variant];
        const n = variantCounts[variant] ?? 0;
        if (!mesh || n >= (floraCaps[kind]?.[variant] ?? 0)) continue;
        cellDirectionInto(dir, face, jx, jy, sim.N);
        // A third of a cell, give or take: present in the silhouette, nowhere
        // near competing with the relief. A palm stands taller than it is wide
        // and scrub is barely there, which is most of what makes them read as
        // different plants at all.
        const bulk = kind === PALM ? 0.3 : kind === SCRUB ? 0.13 : 0.2;
        const grown = kind === PALM || kind === SCRUB ? 0.05 : (veg / 255) * 0.16;
        const age = 1.15 - 0.55 * Math.sqrt(stem / Math.max(stems, 4));
        const scale = cellScale * (bulk + grown + vary * vary * 0.16) * age;
        place(mesh, n, ground, scale, vary * Math.PI * 2);
        // A spread of greens per species, so no stand is one colour, and the
        // spreads do not overlap enough for two species to be mistaken for each
        // other at range. Part of it belongs to the place: a wood has a colour.
        const tint = 0.8 + vary * 0.24 + lush * 0.2;
        if (kind === PALM) colour.setRGB(tint * 0.86, tint, tint * 0.55);
        else if (kind === SCRUB) colour.setRGB(tint * 1.0, tint * 0.94, tint * 0.62);
        else colour.setRGB(tint * 0.92, tint, tint * 0.78);
        mesh.instanceColor?.setXYZ(n, colour.r, colour.g, colour.b);
        variantCounts[variant] = n + 1;
      }
    };

    for (let face = 0; face < 6; face++) {
      for (let y = 0; y < sim.N; y += SAMPLE_STRIDE) {
        for (let x = 0; x < sim.N; x += SAMPLE_STRIDE) {
          const c = sim.idx(face, x, y);
          const above = (sim.height[c] ?? 0) - seaLevel;
          // Nothing grows under the sea, and the sea moves.
          if (above <= 0) continue;

          const veg = sim.vegetation[c] ?? 0;
          const fert = sim.fertility[c] ?? 0;
          const material = sim.material[c] ?? 0;
          const vary0 = hash01(face, x, y, 0);

          // Boulders, before the flora and independent of it: on bare rock
          // sparsely, and thickly wherever the ground falls away, so a cliff
          // has scree at its foot and a raised plateau a broken edge. Hashed by
          // cell, so a stone stays where it is until the ground under it moves.
          const height = sim.height[c] ?? 0;
          let lowest = height;
          if (x > 0) lowest = Math.min(lowest, sim.height[sim.idx(face, x - 1, y)] ?? height);
          if (x < last) lowest = Math.min(lowest, sim.height[sim.idx(face, x + 1, y)] ?? height);
          if (y > 0) lowest = Math.min(lowest, sim.height[sim.idx(face, x, y - 1)] ?? height);
          if (y < last) lowest = Math.min(lowest, sim.height[sim.idx(face, x, y + 1)] ?? height);
          if (rocks.length > 0) {
            // Measured above the waterline: every coast drops into the sea, and
            // a beach is not a cliff for having a seabed beside it.
            const steep = height - Math.max(lowest, seaLevel) >= SCREE_RELIEF;
            const chance = steep ? SCREE_DENSITY : material === MAT_ROCK ? ROCK_DENSITY : 0;
            if (hash01(face, x, y, 11) < chance) {
              const pick = hash01(face, x, y, 12);
              // The slab is scree; the two boulders share level ground.
              const variant = steep && pick < 0.5 ? 2 : pick < 0.75 ? 0 : 1;
              const mesh = rocks[variant];
              const n = rockCounts[variant] ?? 0;
              if (mesh && n < rockCap) {
                const jx = onFace(x + 0.5 + (hash01(face, x, y, 13) - 0.5) * SAMPLE_STRIDE);
                const jy = onFace(y + 0.5 + (hash01(face, x, y, 14) - 0.5) * SAMPLE_STRIDE);
                cellDirectionInto(dir, face, jx, jy, sim.N);
                const size = hash01(face, x, y, 15);
                // Mostly small, now and then a landmark: the square skews it.
                const scale = cellScale * (0.14 + size * size * 0.34);
                place(mesh, n, groundAt(face, jx, jy), scale, pick * Math.PI * 2);
                const shade = 0.85 + hash01(face, x, y, 16) * 0.3;
                mesh.instanceColor?.setXYZ(n, shade, shade * 0.97, shade * 0.92);
                rockCounts[variant] = n + 1;
              }
            }
          }

          const lush = thicket[(face * sim.N + y) * sim.N + x] ?? 0;
          if (material === MAT_SAND && above < BEACH_TOP && fert >= PALM_FERTILITY) {
            // The beach fringe: twos and threes with sand between them. A palm
            // is a silhouette, and a row of them is a fence.
            // Where the bank is too steep for sand the shader draws rock.
            if (lush > 0.5 && height - lowest < CRAG_DROP)
              clump(PALM, face, x, y, 1 + Math.floor((lush - 0.5) * 7), 0, lush);
          } else if (veg >= VEGETATION_THRESHOLD) {
            // Denser cells get more stems rather than one bigger stem, so
            // density reads as density and not as gigantism.
            const stems = Math.round((1.5 + (veg / 256) * 4) * (0.35 + lush * 1.2));
            clump(treeAt(material, fert, above, vary0), face, x, y, Math.max(1, stems), veg, lush);
            // Undergrowth at the wood's edge, where there is light for it.
            if (lush < 0.6 && above < SCRUB_LINE) clump(SCRUB, face, x, y, 2, 0, lush);
          } else if (veg >= UNDERGROWTH_THRESHOLD || fert >= SCRUB_FERTILITY) {
            // Thickets on the good ground, and here and there one on its own.
            // They thin out towards the snow instead of stopping at a line.
            const cold = Math.max(0, above / SCRUB_LINE - 0.6) * 0.6;
            const rich = lush + Math.max(veg / 256, fert / 1024) - cold;
            if (above >= SCRUB_LINE) continue;
            if (rich > 0.7) clump(SCRUB, face, x, y, 3 + Math.floor((rich - 0.7) * 26), 0, lush);
            else if (vary0 < 0.04) clump(SCRUB, face, x, y, 1, 0, lush);
          }
        }
      }
    }

    for (let kind = 0; kind < fits.length; kind++) {
      const budget = (floraCaps[kind] ?? []).reduce((a, b) => a + b, 0);
      // A little under the budget: the two variants do not split evenly.
      fits[kind] = Math.min(1, (budget * 0.94) / Math.max(wanted[kind] ?? 0, 1));
    }

    rocks.forEach((mesh, v) => {
      mesh.count = rockCounts[v] ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });

    for (let kind = 0; kind < flora.length; kind++) {
      const variants = flora[kind];
      if (!variants) continue;
      for (let v = 0; v < variants.length; v++) {
        const mesh = variants[v];
        if (!mesh) continue;
        mesh.count = counts[kind]?.[v] ?? 0;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  };

  /**
   * One record per living figure, keyed by the walker id the simulation gives
   * it, which is what lets a figure be *the same figure* from one tick to the
   * next — and therefore lets it have a heading and a stride at all.
   */
  interface Figure {
    face: number;
    /** Where it was last tick, and where it is now, in face cells. */
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    /** Facing, as a turn about the surface normal. */
    heading: number;
    /** Walk phase, 0..1, advanced by distance covered rather than by time. */
    phase: number;
    /** Whether it moved this tick. A standing figure must not pedal. */
    moving: boolean;
    /** Colour and size inputs, so the frame loop need not re-read the sim. */
    scale: number;
    r: number;
    g: number;
    b: number;
    /** 0 walker, 1 leader, 2 champion: the shader's `rank`. */
    rank: number;
    /** Tick this record was last touched, for reaping the dead. */
    seen: number;
  }
  const figures = new Map<number, Figure>();
  /** How much walk phase a cell of travel is worth. Two steps per cell. */
  const STRIDE_PER_CELL = 2;

  const trackWalkers = (): void => {
    const tick = builtAt;
    for (const p of sim.walkers()) {
      // Clamped for the same reason as the trees: a walker part-way through a
      // seam crossing can carry a sub-cell offset just outside its face.
      const wx = onFace(p.x);
      const wy = onFace(p.y);
      const champion = (p.flags & WALKER_CHAMPION) !== 0;
      const leader = (p.flags & WALKER_LEADER) !== 0;
      // Owner hue, always. Rank goes on top of it in the shader (`rank`, see
      // `walkerMaterial`): a champion has to be findable in a crowd of its own
      // colour, and it used to be found by painting it one orange for both
      // sides — which made the most dangerous figure on the map the one whose
      // side could not be read.
      colour.setRGB(...teamColour(WALKER_TEAM, p.owner));

      let f = figures.get(p.id);
      if (!f) {
        f = {
          face: p.face,
          fromX: wx,
          fromY: wy,
          toX: wx,
          toY: wy,
          // Until it walks, each looks its own way.
          heading: hash01(p.face, p.id % 251, p.id % 241, 6) * Math.PI * 2,
          phase: 0,
          moving: false,
          scale: 0,
          r: 0,
          g: 0,
          b: 0,
          rank: 0,
          seen: tick,
        };
        figures.set(p.id, f);
      }

      const crossed = f.face !== p.face;
      f.fromX = crossed ? wx : f.toX;
      f.fromY = crossed ? wy : f.toY;
      f.face = p.face;
      f.toX = wx;
      f.toY = wy;

      // Heading and stride from how far it actually travelled. A seam crossing
      // is skipped rather than measured: the two coordinate frames are
      // different, so the difference is meaningless and would spin the figure.
      const dx = f.toX - f.fromX;
      const dy = f.toY - f.fromY;
      const travelled = Math.hypot(dx, dy);
      // `SPEED` is a sixteenth of a cell per tick, so anything above a
      // hundredth is real movement rather than a settling offset.
      f.moving = !crossed && travelled > 0.01;
      if (f.moving) {
        // An angle in face coordinates; `stand` turns it into a direction.
        f.heading = Math.atan2(dx, dy);
        f.phase = (f.phase + travelled * STRIDE_PER_CELL) % 1;
      }
      // Rank, not strength, drives size. Scaling by `strength` turned a veteran
      // into a giant, and §4.7 lets strength reach 255.
      //
      // Larger than the capsule these replaced, because a person is *thinner*
      // than a capsule: at the capsule's own height the figure read as a
      // scratch, and at the range this game is played from a walker has to
      // survive being a dozen pixels tall standing next to a house.
      f.scale = cellScale * (champion ? 1.6 : leader ? 1.25 : 1.0);
      f.r = colour.r;
      f.g = colour.g;
      f.b = colour.b;
      f.rank = champion ? 2 : leader ? 1 : 0;
      f.seen = tick;
    }
    // Reap the fallen. Without this the map grows for the whole match and the
    // draw below walks every walker that ever lived.
    for (const [id, f] of figures) {
      if (f.seen !== tick) figures.delete(id);
    }
  };

  /** The cells that carry a settlement's centre, as `face * N * N + y * N + x`. */
  const doorsteps = new Set<number>();
  const aside: [number, number] = [0, 0];
  /**
   * Where a figure at `(wx, wy)` is drawn, into `aside`: beside a settlement's
   * middle building rather than inside it. The simulation gathers a town's
   * people on its centre cell, and that is where the building stands, so they
   * used to stick out of the roof. Each has a side of its own (`id`) and the
   * step grows with nearness, so one who walks through goes round without a
   * jump. Drawing only: nothing here is read back.
   */
  const stepAside = (id: number, face: number, wx: number, wy: number): void => {
    aside[0] = wx;
    aside[1] = wy;
    const cx = Math.floor(wx);
    const cy = Math.floor(wy);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= sim.N || y >= sim.N) continue;
        if (!doorsteps.has((face * sim.N + y) * sim.N + x)) continue;
        const away = Math.hypot(wx - x - 0.5, wy - y - 0.5) / DOORSTEP;
        if (away >= 1.5) continue;
        const near = 1 - Math.max(0, away - 0.5);
        const angle = hash01(face, id % 251, id % 241, 5) * Math.PI * 2;
        aside[0] = onFace(wx + Math.cos(angle) * DOORSTEP * near);
        aside[1] = onFace(wy + Math.sin(angle) * DOORSTEP * near);
        return;
      }
    }
  };

  const ahead = new THREE.Vector3();
  const across = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  /**
   * Stand walker `slot` at `dir` — the surface normal at `(wx, wy)` — looking
   * along `heading` in the face's own coordinates.
   *
   * `place` cannot do this: it turns about the normal from whatever zero
   * `setFromUnitVectors` left, which points a different way at every spot on
   * the sphere. Good enough for a tree; a person has a face, and would walk
   * sideways. So the way ahead is measured, a little further along the cell
   * grid, and the figure (which looks along -Z) is turned to it.
   */
  const stand = (
    slot: number,
    face: number,
    wx: number,
    wy: number,
    scale: number,
    heading: number,
  ): void => {
    const step = 0.25;
    cellDirectionInto(
      ahead,
      face,
      wx + Math.sin(heading) * step,
      wy + Math.cos(heading) * step,
      sim.N,
    );
    // Back along the ground, then square to the normal: the model's +Z.
    ahead.subVectors(dir, ahead).addScaledVector(dir, -ahead.dot(dir)).normalize();
    across.crossVectors(dir, ahead);
    dummy.position.copy(dir).multiplyScalar(surfaceAt(face, wx, wy));
    dummy.quaternion.setFromRotationMatrix(basis.makeBasis(across, dir, ahead));
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    walkers.setMatrixAt(slot, dummy.matrix);
  };

  /** Write the instance transforms for this *frame*, between two ticks. */
  const drawWalkers = (alpha: number): void => {
    let k = 0;
    for (const [id, f] of figures) {
      if (k >= MAX_WALKERS) break;
      // Sub-cell position: the simulation moves a point in Q16.16 and the
      // renderer draws a figure around it (§4.5). This reads, never writes.
      stepAside(
        id,
        f.face,
        onFace(f.fromX + (f.toX - f.fromX) * alpha),
        onFace(f.fromY + (f.toY - f.fromY) * alpha),
      );
      const [wx, wy] = aside;
      cellDirectionInto(dir, f.face, wx, wy, sim.N);
      stand(k, f.face, wx, wy, f.scale, f.heading);
      walkers.instanceColor?.setXYZ(k, f.r, f.g, f.b);
      walkRank.setX(k, f.rank);
      // The walk cycle's per-instance phase. Negative means standing, which is
      // how the shader knows not to pedal on the spot — see `WALK_GLSL`.
      walkPhase.setX(k, f.moving ? f.phase : -f.phase - 1);
      k += 1;
    }
    walkers.count = k;
    walkers.instanceMatrix.needsUpdate = true;
    if (walkers.instanceColor) walkers.instanceColor.needsUpdate = true;
    walkPhase.needsUpdate = true;
    walkRank.needsUpdate = true;
  };

  let floraBuiltAt = -FLORA_REBUILD_TICKS;
  let builtAt = -1;
  let rebuiltAt = -1;

  return {
    group,
    reset(): void {
      floraBuiltAt = -FLORA_REBUILD_TICKS;
      builtAt = -1;
      rebuiltAt = -1;
      // Walker ids restart from zero with the world; a figure kept from the old
      // match would interpolate from where its namesake used to stand. The
      // instance count goes with them, or the old figures stay on screen until
      // the first `sync` of the new match rebuilds the list.
      figures.clear();
      walkers.count = 0;
    },
    sync(tick: number, alpha: number): void {
      // The figures move between ticks; nothing else does.
      if (tick !== builtAt) {
        builtAt = tick;
        doorsteps.clear();
        for (const s of sim.settlements()) doorsteps.add((s.face * sim.N + s.y) * sim.N + s.x);
        trackWalkers();
      }
      drawWalkers(Math.min(Math.max(alpha, 0), 1));

      // Everything below is a function of simulation state, which only changes
      // on a tick. At 60 fps against a 30 Hz simulation this was doing all of it
      // twice per tick, and on a 144 Hz display nearly five times.
      if (tick === rebuiltAt) return;
      rebuiltAt = tick;

      // --- flora -------------------------------------------------------------
      // Vegetation grows over minutes. Rebuilding thousands of instances every
      // tick to show it was the single most expensive thing in the frame.
      if (tier >= 2 && tick - floraBuiltAt >= FLORA_REBUILD_TICKS) {
        floraBuiltAt = tick;
        rebuildFlora();
      }

      // --- settlements -------------------------------------------------------
      const settlements = sim.settlements();
      const built = buildings.map(() => 0);
      /** Write one building of `kind`, if its mesh has room. */
      const erect = (kind: number, radius: number, scale: number, turn: number): void => {
        const mesh = buildings[kind];
        const n = built[kind] ?? 0;
        if (!mesh || n >= MAX_BLOCKS) return;
        place(mesh, n, radius, scale, turn);
        mesh.instanceColor?.setXYZ(n, colour.r, colour.g, colour.b);
        built[kind] = n + 1;
      };
      for (const s of settlements) {
        // Warm for the first god, cool for the second — the same two moods the
        // terrain shader blends by influence. Under the team mask this is the
        // colour of the banners and team roofs, not of the whole town.
        colour.setRGB(...teamColour(SETTLEMENT_TEAM, s.owner));
        const blocks = Math.min(6, 1 + s.tier);
        // What the tier builds at its centre: a hut, a house at tier 2, a keep
        // at tier 3 and the citadel at tier 4, the highest the simulation has
        // (`TIER_SIZE` in `world.rs`) — so a village and a citadel differ in
        // kind, not only in count. The ring around it is huts, then houses from
        // tier 3 on.
        const centre = s.tier >= 4 ? CITADEL : s.tier >= 3 ? KEEP : s.tier >= 2 ? HOUSE : HUT;
        const outer = s.tier >= 3 ? HOUSE : HUT;
        // The citadel is a compound about half again a keep's width, drawn a
        // little smaller per unit, and the ring stands back from its towers.
        const centreScale = centre === CITADEL ? 0.62 : 0.85;
        const ringFrom = centre === CITADEL ? 1.0 : 0.95;
        const ringDepth = centre === CITADEL ? 0.4 : 0.5;
        for (let k = 0; k < blocks; k++) {
          // The first block sits on the centre; the rest ring it, so a tier
          // rise adds buildings to a village instead of inflating one house.
          const angle = hash01(s.face, s.x, s.y, k) * Math.PI * 2;
          const spread = k === 0 ? 0 : ringFrom + hash01(s.face, s.x, s.y, k + 8) * ringDepth;
          const fx = onFace(s.x + 0.5 + Math.cos(angle) * spread);
          const fy = onFace(s.y + 0.5 + Math.sin(angle) * spread);
          cellDirectionInto(dir, s.face, fx, fy, sim.N);
          const scale =
            cellScale * (k === 0 ? centreScale : 0.48 + hash01(s.face, s.x, s.y, k) * 0.14);
          erect(k === 0 ? centre : outer, surfaceAt(s.face, fx, fy), scale, angle);
        }
        // A citadel gets a wall: eight segments laid tangentially around the
        // cluster, at the radius the outer buildings reach.
        if (blocks >= 5) {
          for (let k = 0; k < 8; k++) {
            const angle = (k / 8) * Math.PI * 2;
            const fx = onFace(s.x + 0.5 + Math.cos(angle) * 1.65);
            const fy = onFace(s.y + 0.5 + Math.sin(angle) * 1.65);
            cellDirectionInto(dir, s.face, fx, fy, sim.N);
            erect(WALL, surfaceAt(s.face, fx, fy), cellScale * 1.2, angle + Math.PI / 2);
          }
        }
      }
      for (let kind = 0; kind < buildings.length; kind++) {
        const mesh = buildings[kind];
        if (!mesh) continue;
        mesh.count = built[kind] ?? 0;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }

      // --- pickups -----------------------------------------------------------
      const drops = sim.pickups();
      let q = 0;
      for (const d of drops) {
        if (q >= MAX_PICKUPS) break;
        cellDirectionInto(dir, d.face, d.x + 0.5, d.y + 0.5, sim.N);
        // Floating just clear of the ground so it reads as an object rather
        // than as terrain decoration, and turning, so it catches the eye.
        place(
          pickupMesh,
          q,
          surfaceAt(d.face, d.x + 0.5, d.y + 0.5) + cellScale * 0.9,
          cellScale * 0.5,
          (tick / 30) * 1.2,
        );
        colour.setHex(pickupColour(d.power));
        pickupMesh.instanceColor?.setXYZ(q, colour.r, colour.g, colour.b);
        q += 1;
      }
      pickupMesh.count = q;
      pickupMesh.instanceMatrix.needsUpdate = true;
      if (pickupMesh.instanceColor) pickupMesh.instanceColor.needsUpdate = true;

      // --- papal magnets -----------------------------------------------------
      let m = 0;
      for (let player = 0; player < 2; player++) {
        if (sim.e.dio_magnet_active(player) === 0) continue;
        const face = sim.e.dio_magnet_face(player);
        const mx = sim.e.dio_magnet_x(player);
        const my = sim.e.dio_magnet_y(player);
        cellDirectionInto(dir, face, mx + 0.5, my + 0.5, sim.N);
        place(magnets, m, surfaceAt(face, mx + 0.5, my + 0.5), cellScale * 2.2, (tick / 30) * 0.35);
        colour.setRGB(...teamColour(MAGNET_TEAM, player));
        magnets.instanceColor?.setXYZ(m, colour.r, colour.g, colour.b);
        m += 1;
      }
      magnets.count = m;
      magnets.instanceMatrix.needsUpdate = true;
      if (magnets.instanceColor) magnets.instanceColor.needsUpdate = true;
    },
  };
}

/**
 * A `MeshLambertMaterial` that stands in the same air as the terrain, plus an
 * optional snippet of its own.
 *
 * # Why everything here goes through one function
 *
 * The aerial perspective of `atmosphere.ts` is what makes the horizon read as
 * sky, and it only works if *everything* on the ground obeys it. Instanced
 * objects are the easiest to forget and the worst to get wrong: they are the
 * high-frequency detail in the frame, so a forest or a town that stays crisp
 * against hazed ground is more conspicuous than the haze itself.
 *
 * # Two shader patches that were quietly doing nothing
 *
 * The settlement night-lights and the walker rim light were both injected at
 * `#include <output_fragment>`, and three renamed that chunk to `opaque_fragment`
 * in r155 — this project is on r180. `String.replace` with no match returns the
 * string unchanged and reports nothing, so both features had been compiled out
 * for as long as the dependency has been current: the night hemisphere had no
 * settlement lights on it (§7.3 tier 2's stated readability argument) and
 * walkers had no rim (§7.3 tier 1). Injecting *before* `opaque_fragment` and
 * writing `outgoingLight` rather than `gl_FragColor` is also the correct place
 * on its own merits — it lands before tone mapping and colour conversion instead
 * of adding linear light to an sRGB pixel.
 *
 * `extra` therefore runs on `outgoingLight`, and the haze is applied after it,
 * so a lit window seen across the planet is dimmed by the air like everything
 * else.
 */
function hazedLambert(
  view: View,
  colour: number,
  geometry: THREE.BufferGeometry | null,
  patch: ShaderPatch = {},
): THREE.MeshLambertMaterial {
  // Lambert has no `defines` of its own; written into the source instead.
  const defines = Object.keys(view.defines)
    .map((name) => `#define ${name}`)
    .join("\n");
  const { extra = "", walk, team = false, vertexHead = "", fragmentHead = "" } = patch;
  // `vertexColors` only when the geometry actually carries a `color`
  // attribute. It defines `USE_COLOR`, and `color_vertex.glsl` then runs
  // `vColor *= color`; `MeshLambertMaterial` — unlike `ShaderMaterial` — has
  // no `defaultAttributeValues`, so against a geometry *without* the attribute
  // the generic value is (0,0,0,1), `vColor` collapses to zero, and every
  // settlement and walker rendered *black*. With the attribute present (the
  // tier-2 models in `models.ts`) it is the trunk's brown and the roof's red,
  // multiplied by the per-instance colour, which arrives through
  // `instanceColor` and sets `USE_INSTANCING_COLOR` on its own. A material
  // whose geometry is swapped later (the walkers') passes `null` and sets
  // `vertexColors` itself, with every geometry it will ever draw carrying the
  // attribute.
  const material = new THREE.MeshLambertMaterial({
    color: colour,
    vertexColors: patch.vertexColors ?? geometry?.hasAttribute("color") ?? false,
  });
  material.onBeforeCompile = (shader) => {
    // Shared by reference — see `view.ts`.
    shader.uniforms.uSunDirection = view.sunDirection;
    shader.uniforms.uCameraPosition = view.cameraPosition;
    shader.uniforms.uWarning = view.warning;
    shader.uniforms.uCloudTime = view.cloudTime;
    shader.uniforms.uCloudFade = view.cloudFade;
    shader.uniforms.uNoise = NOISE;
    shader.uniforms.uShadowMap = view.shadowMap;
    shader.uniforms.uShadowMatrix = view.shadowMatrix;
    shader.uniforms.uShadowTexel = view.shadowTexel;
    let vertex = shader.vertexShader;
    vertex = inject(
      vertex,
      "#include <common>",
      `#include <common>
       varying vec3 vDioWorld;
       ${team ? TEAM_MASK_GLSL.head : ""}
       ${vertexHead}`,
    );
    if (team) {
      // Replaces the chunk rather than following it: stock three has already
      // multiplied the owner's colour into every vertex by then. See
      // `TEAM_MASK_GLSL`.
      vertex = inject(vertex, "#include <color_vertex>", TEAM_MASK_GLSL.colour);
    }
    if (walk) {
      // Two injections, because three's vertex shader consumes the normal before
      // it defines the position: `beginnormal_vertex` declares `objectNormal`,
      // `normal_vertex` writes `vNormal` from it, and only *then* does
      // `begin_vertex` declare `transformed`. A single patch after `begin_vertex`
      // once rotated both — and the normal half was dead code, so swinging limbs
      // kept the shading of the rest pose. `inject` checks that each marker
      // exists, not that it is the right one; this comment is that check.
      vertex = inject(
        vertex,
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>\n${walk.normal}`,
      );
      vertex = inject(
        vertex,
        "#include <begin_vertex>",
        `#include <begin_vertex>\n${walk.position}`,
      );
    }
    vertex = inject(
      vertex,
      "#include <project_vertex>",
      `#include <project_vertex>
       // Through the instance matrix, which the world position this used to
       // compute did not go through: for an InstancedMesh, \`transformed\` is
       // still the *local* vertex, so the old
       // \`(modelMatrix * vec4(transformed, 1.0)).xyz\` gave every building on
       // the planet the same handful of positions near the origin — and the
       // night-side test below reduced to which corner of the box a fragment
       // was on rather than which side of the planet it stood on.
       vec4 dioLocal = vec4(transformed, 1.0);
       #ifdef USE_INSTANCING
         dioLocal = instanceMatrix * dioLocal;
       #endif
       vDioWorld = (modelMatrix * dioLocal).xyz;`,
    );
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    fragment = inject(
      fragment,
      "#include <common>",
      `#include <common>
${defines}
       varying vec3 vDioWorld;
       uniform vec3 uSunDirection;
       uniform vec3 uCameraPosition;
       uniform float uWarning;
       uniform float uCloudTime;
       uniform float uCloudFade;
       ${fragmentHead}
       ${CLOUD_NOISE_GLSL}
       ${SKY_GLSL}
       ${SHADOW_GLSL}`,
    );
    fragment = inject(
      fragment,
      "#include <opaque_fragment>",
      `{
         // What stands on the ground is lit as the ground is: under the same
         // cloud shadow, by the same low amber sun, and not at all once the
         // planet itself is between it and the sun. three's directional light
         // knows the sun's direction and nothing about the sphere, so a tree
         // past the terminator used to keep a lit flank.
         vec3 dioUp = normalize(vDioWorld);
         float dioMu = dot(dioUp, uSunDirection);
         float dioDay = smoothstep(-0.10, 0.06, dioMu);
         float dioShade = 1.0 - dioClouds(dioUp, uCloudTime) * 0.28 * uCloudFade;
         vec3 dioTint = dioSunColour(dioMu) / vec3(1.16, 1.08, 0.86);
         outgoingLight *= mix(vec3(0.42), dioTint * dioShade, dioDay);
         // The sun's share only: what stands in a hill's shadow, or in its own,
         // keeps the sky's light and turns towards the sky's colour.
         float dioSun = dioShadow(vDioWorld, dioUp * 0.6 + uSunDirection * 0.8);
         outgoingLight *= mix(vec3(0.46, 0.52, 0.62), vec3(1.0), dioSun);
       }
       ${extra}
       {
         vec4 dioAir = dioAerial(vDioWorld, uCameraPosition, uSunDirection, uWarning);
         outgoingLight = mix(outgoingLight, dioAir.rgb, dioAir.a * dioNearHaze(vDioWorld, uCameraPosition));
       }
       #include <opaque_fragment>`,
    );
    shader.fragmentShader = fragment;
  };
  // three caches a compiled program by this key, and its default is
  // `onBeforeCompile.toString()` — the same text for every material this
  // function builds, whatever `extra` and `walk` it closed over. So the first
  // one compiled was the program for all of them that also agreed on
  // `vertexColors`: the settlements drew with the flora's shader and never lit
  // their windows, and the walkers drew with the buildings' and lost their
  // rim light and their walk cycle. `verify-boot` asserts it. Every piece of
  // text the hook can inject is therefore in the key, the team flag included:
  // a team-masked and an unmasked material that agreed on everything else
  // would otherwise share whichever program compiled first.
  const key = [
    "dio",
    team ? "team" : "",
    vertexHead,
    fragmentHead,
    extra,
    walk ? `${walk.normal}|${walk.position}` : "",
  ].join("|");
  material.customProgramCacheKey = () => key;
  return material;
}

/** What a material adds to the hazed Lambert of `hazedLambert`. */
interface ShaderPatch {
  /** GLSL on `outgoingLight`, before the haze. */
  extra?: string;
  /** Declarations for the vertex shader: attributes, varyings, helpers. */
  vertexHead?: string;
  /** Declarations for the fragment shader, for what `extra` reads. */
  fragmentHead?: string;
  /** The walk cycle's two vertex patches; see `WALK_GLSL`. */
  walk?: { normal: string; position: string };
  /** Tint by `instanceColor` through the `team` mask rather than everywhere. */
  team?: boolean;
  /** Overrides the geometry check, for a material whose geometry changes later. */
  vertexColors?: boolean;
}

/**
 * `String.replace` against a three shader chunk, but it refuses to do nothing.
 *
 * The failure this exists to prevent already happened once, to two separate
 * features, and went unnoticed for a dependency upgrade: `replace` with no match
 * returns the string unchanged and reports nothing, so a renamed chunk does not
 * break the build, does not warn, and does not fail a test — it just quietly
 * deletes whatever was being injected. A shipped feature stops existing and the
 * only symptom is that the game looks slightly different to someone who
 * remembers.
 *
 * Throwing instead makes that class of upgrade impossible to miss: the first
 * frame that compiles the material fails loudly, in the one place that names the
 * chunk. Loud is the point — the alternative is not "it still works", it is
 * "the feature is gone and nothing said so".
 */
function inject(source: string, marker: string, replacement: string): string {
  if (!source.includes(marker)) {
    throw new Error(
      `shader chunk ${marker} is not in this material — three has renamed or removed it, and the patch that hooks it (aerial perspective, night lights, walker rim) would otherwise compile out in silence.`,
    );
  }
  return source.replace(marker, replacement);
}

/**
 * Settlements, with night-side lights (§7.3 tier 2).
 *
 * "Night side with emissive settlement lights. Doubles as readability —
 * population distribution at a glance." That second clause is the reason it is
 * tier 2 rather than tier 3: with no HUD, the night hemisphere is otherwise the
 * one place where you cannot read who holds what.
 *
 * Team-masked: the owner's colour is on the pennants, banners and team roofs
 * and only washed over the rest (`TEAM_MASK_GLSL`). The lights take `vColor`,
 * so a lit town glows warm through its walls and in its side's colour through
 * its banners.
 */
function settlementMaterial(
  view: View,
  colour: number,
  geometry: THREE.BufferGeometry,
): THREE.MeshLambertMaterial {
  return hazedLambert(view, colour, geometry, {
    team: true,
    extra: /* glsl */ `
      // Lights come on where the sun has gone down, and only there.
      float dioNight = smoothstep(0.12, -0.25, dot(normalize(vDioWorld), uSunDirection));
      outgoingLight += vColor * vec3(1.0, 0.72, 0.36) * dioNight * 0.9;`,
  });
}

/**
 * Lambert plus a rim term, so a walker never disappears into the ground, and
 * rank on top of it.
 *
 * Team-masked like the settlements: the side's colour is the tabard, and the
 * face, hair and boots keep their own. Rank arrives per instance as `rank`
 * (0 walker, 1 leader, 2 champion) and is drawn *over* the side rather than
 * instead of it — the champion used to be painted one orange for both players,
 * so the most dangerous figure on the map was the one whose side you could not
 * tell. A leader's rim is warmer; a champion's rim burns in `CHAMPION_ACCENT`
 * and the whole figure carries a low ember glow, which is what finds it in a
 * crowd and on the night side.
 *
 * Every geometry drawn with this carries `color`, `team`, `limb`, `walk` and
 * `rank` — `figureAttributes` fills what a model lacks.
 */
function walkerMaterial(view: View): THREE.MeshLambertMaterial {
  const glsl = (c: Rgb): string => `vec3(${c.map((v) => v.toFixed(3)).join(", ")})`;
  return hazedLambert(view, 0xffffff, null, {
    team: true,
    vertexColors: true,
    vertexHead: /* glsl */ `
      ${WALK_GLSL.vertex}
      attribute float rank;
      varying float vDioRank;`,
    fragmentHead: "varying float vDioRank;",
    walk: {
      normal: WALK_GLSL.normal,
      position: `${WALK_GLSL.position}\nvDioRank = rank;`,
    },
    extra: /* glsl */ `
      vec3 dioView = normalize(vViewPosition);
      float dioRim = pow(1.0 - max(dot(normalize(vNormal), dioView), 0.0), 2.0);
      float dioChampion = step(1.5, vDioRank);
      float dioLeader = step(0.5, vDioRank) * (1.0 - dioChampion);
      vec3 dioRimColour = vec3(0.3);
      dioRimColour = mix(dioRimColour, ${glsl(LEADER_ACCENT)} * 0.95, dioLeader);
      dioRimColour = mix(dioRimColour, ${glsl(CHAMPION_ACCENT)} * 1.6, dioChampion);
      outgoingLight += dioRim * dioRimColour;
      outgoingLight += ${glsl(CHAMPION_ACCENT)} * (0.22 * dioChampion);`,
  });
}

/**
 * Give a geometry every attribute the walker material reads, where it has none.
 *
 * `color` white and the per-vertex walk attributes zero — a body that stands
 * still and never swings — and `team` at `team`. Needed because a Lambert
 * material has no default attribute values: a missing attribute reads whatever
 * that location last held, which for `limb` could be "arm" and for `team`
 * anything at all. The walker's own `walk` and `rank` are per instance and set
 * by the caller; a magnet, which shares the material, gets per-vertex zeros.
 */
function figureAttributes(geometry: THREE.BufferGeometry, team: number): void {
  const count = geometry.getAttribute("position").count;
  const fill = (name: string, size: number, value: number): void => {
    if (geometry.hasAttribute(name)) return;
    geometry.setAttribute(
      name,
      new THREE.BufferAttribute(new Float32Array(count * size).fill(value), size),
    );
  };
  fill("color", 3, 1);
  fill("team", 1, team);
  fill("limb", 1, LIMB.body);
  fill("walk", 1, 0);
  fill("rank", 1, 0);
}

/**
 * The walk cycle, as a vertex-shader hinge per limb.
 *
 * There is no rig. A thousand `SkinnedMesh`es would be a thousand draw calls
 * and a skinning cost this project has no budget for, and the figures are three
 * pixels tall most of the time — so the limbs swing about hard-coded joint
 * heights instead, and the whole population stays one instanced draw call.
 *
 * `limb` comes with the figure (`_LIMB`), or from `limbsFromPosition`. `walk` is per instance: its
 * fractional part is the phase, so figures do not march in step, and its sign
 * carries whether this one is moving at all — a standing figure must not
 * pedal on the spot.
 *
 * Arms swing opposite their diagonal leg, which is the one detail that makes a
 * walk read as a walk rather than as a shuffle.
 */
const WALK_GLSL = {
  vertex: /* glsl */ `
    attribute float limb;
    attribute float walk;
    // The swing for this vertex's limb: x is the angle about the limb's pivot,
    // y the pivot height, z the body bob. One function, called from both the
    // normal and the position patch, so the two can never disagree.
    vec3 dioWalk() {
      float phase = fract(abs(walk));
      // A standing figure holds still: the sign of walk carries "moving".
      float stride = walk < 0.0 ? 0.0 : 1.0;
      float swingA = sin(phase * 6.2831853) * 0.85 * stride;
      float swingB = -swingA;
      float angle = 0.0;
      float pivotY = 0.0;
      if (limb > 2.5) {
        // Legs, from the hip.
        pivotY = ${FIGURE.hip.toFixed(3)};
        angle = limb > 3.5 ? swingB : swingA;
      } else if (limb > 0.5) {
        // Arms, from the shoulder, opposite the diagonal leg.
        pivotY = ${FIGURE.shoulder.toFixed(3)};
        angle = (limb > 1.5 ? swingA : swingB) * 0.7;
      }
      // A little bob, so the body rises on each step rather than gliding.
      return vec3(angle, pivotY, abs(sin(phase * 6.2831853)) * 0.035 * stride);
    }
  `,
  /** After `beginnormal_vertex`: the normal turns with its limb. */
  normal: /* glsl */ `
    {
      vec3 swing = dioWalk();
      if (swing.x != 0.0) {
        float c = cos(swing.x);
        float sn = sin(swing.x);
        float ny = objectNormal.y;
        float nz = objectNormal.z;
        objectNormal.y = ny * c - nz * sn;
        objectNormal.z = ny * sn + nz * c;
      }
    }
  `,
  /** After `begin_vertex`: the position swings about the pivot, then bobs. */
  position: /* glsl */ `
    {
      vec3 swing = dioWalk();
      if (swing.x != 0.0) {
        float c = cos(swing.x);
        float sn = sin(swing.x);
        float y = transformed.y - swing.y;
        float z = transformed.z;
        transformed.y = swing.y + y * c - z * sn;
        transformed.z = y * sn + z * c;
      }
      transformed.y += swing.z;
    }
  `,
};
