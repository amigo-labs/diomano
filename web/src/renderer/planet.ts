/**
 * Terrain rendering. HANDOFF §7.1, §7.3 tier 1, §7.4.
 *
 * The vertex data is built in Rust and lives in wasm linear memory. This module
 * wraps it — `BufferAttribute` views straight onto `memory.buffer`, no copy, no
 * conversion — and sets `needsUpdate` on the chunks Rust says it rebuilt.
 * TypeScript never computes a vertex position.
 *
 * # Colour comes from simulation data, not from art
 *
 * §7.4: the simulation already carries `material`, `vegetation` and `influence`,
 * so they are written as vertex attributes and the shader blends from them. A
 * valley that was flooded stays darker and greener; where lava ran, rock
 * remains. The two gods' colour moods blend by `influence`, which makes the
 * boundary between the zones the most visually interesting region of the planet
 * — and that is exactly where the war happens.
 *
 * That is also what makes §8's "no HUD" survivable: the planet is the
 * scoreboard, so standings have to be readable from the render alone.
 */

import * as THREE from "three";
import type { Sim } from "../main";
import { settings } from "../settings";
import { CLOUD_NOISE_GLSL, SKY_GLSL } from "./atmosphere";
import { NOISE } from "./noise";
import { TERRAIN_GOD, floodColour } from "./palette";
import { BASE_RADIUS, HEIGHT_TO_RADIUS } from "./scale";
import { SHADOW_GLSL, SHADOW_LAYER } from "./shadow";
import { SURF_GLSL } from "./surf";
import type { View } from "./view";

/** Face bases, mirroring `mesh.rs` — needed to invert the projection for picking. */
const FACE_NORMAL: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const FACE_RIGHT: readonly (readonly [number, number, number])[] = [
  [0, 0, -1],
  [0, 0, 1],
  [1, 0, 0],
  [1, 0, 0],
  [1, 0, 0],
  [-1, 0, 0],
];
const FACE_UP: readonly (readonly [number, number, number])[] = [
  [0, 1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
  [0, 1, 0],
  [0, 1, 0],
];

export interface Planet {
  readonly group: THREE.Group;
  readonly material: THREE.ShaderMaterial;
  sync(seaLevel: number): void;
  /**
   * Re-upload every vertex buffer in full. Needed after an in-place world
   * reset: `dio_init` re-meshes everything, but `Mesh::update` clears the
   * dirty flags at the top of the next call — before `sync` reads them — and
   * the content hashes then match, so nothing ever re-uploads and the screen
   * keeps showing the dead world.
   */
  refreshAll(): void;
  /**
   * Which cell a direction from the planet centre points at.
   *
   * Inverts the tangent-adjusted cube projection of §3.2, so a click lands on
   * the cell the player is actually looking at rather than one drifting towards
   * the face corners.
   */
  pick(dir: THREE.Vector3): { face: number; x: number; y: number };
}

/** `dio_next_peak_level` once no wave is left: i32::MIN. */
const NO_PEAK = -2147483648;
/** `TIDE.TELEGRAPH` and `TIDE.IMPACT` from main.ts, as values: importing the
 * runtime object from there would close an import cycle. */
const TIDE_TELEGRAPH = 1;
const TIDE_IMPACT = 2;

const VERTEX_SHADER = /* glsl */ `
  attribute vec4 attrib;   // material / 255, vegetation, influence + 128, depth
  attribute vec4 attrib2;  // lava, fertility, sediment, spare
  attribute vec4 attrib3;  // rock, sand, soil, ash weights (swamp = 1 - sum)

  varying vec3 vNormal;
  varying vec3 vWorld;
  varying vec4 vAttrib;
  varying vec4 vAttrib2;
  varying vec4 vAttrib3;
  varying float vAltitude;
  varying float vPeakAltitude;

  uniform float uSeaRadius;
  uniform float uPeakRadius;

  void main() {
    // World space, not normalMatrix. Three builds normalMatrix from the
    // *modelView* matrix, so it yields a view-space normal — and every consumer
    // below is world-space: the sun vector, up = normalize(vWorld), the slope
    // blend and the sky bounce. Mixing the two made the terminator and the
    // steep-reads-as-rock band swing around as the camera orbited.
    vNormal = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vAttrib = attrib;
    vAttrib2 = attrib2;
    vAttrib3 = attrib3;
    // Metres above the current waterline, roughly. The wet-sand band and the
    // snowline both key off this, so both migrate as sea level moves.
    vAltitude = length(position) - uSeaRadius;
    // The same, against the waterline the next wave peak will reach.
    vPeakAltitude = length(position) - uPeakRadius;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  varying vec3 vNormal;
  varying vec3 vWorld;
  varying vec4 vAttrib;
  varying vec4 vAttrib2;
  varying vec4 vAttrib3;
  varying float vAltitude;

  uniform vec3 uSunDirection;
  uniform vec3 uCameraPosition;
  uniform vec3 uGodA;
  uniform vec3 uGodB;
  uniform float uCloudTime;
  uniform float uCloudFade;
  uniform float uTier;
  uniform float uWarning;
  uniform float uTime;
  uniform float uSurge;
  uniform float uPeakShow;
  uniform vec3 uFlood;
  varying float vPeakAltitude;

  // CC0 surface textures (docs/ASSETS.md). uTexMix is 0 until every map has
  // arrived, so the purely procedural shading below is the fallback, not a
  // black flash — the front door covers the load in practice.
  uniform sampler2D uTexRock;
  uniform sampler2D uTexGrass;
  uniform sampler2D uTexSand;
  uniform sampler2D uTexDirt;
  uniform sampler2D uTexSnow;
  uniform float uTexMix;

  ${CLOUD_NOISE_GLSL}
  ${SKY_GLSL}
  ${SURF_GLSL}
  ${SHADOW_GLSL}

  /**
    Does this pixel, or any of the three it is shaded with, exceed 't'?

    Textures below are fetched only where they show. The hardware picks a mip
    level by comparing neighbours in a two by two block, so a branch around a
    fetch has to be taken by all four or by none; asking for the block instead
    of the pixel is what guarantees it. The alternative, explicit gradients,
    is right too and cost twice as much as every fetch it saved.
  */
  bool dioAny(float v, float t) {
    return v + fwidth(v) > t;
  }

  // Triplanar sample: the quadsphere has no UV atlas (slope/height texturing
  // exists precisely to avoid one), so textures are projected along the three
  // world axes and blended by the geometric normal. The sharp weight power
  // keeps the blend zones narrow enough that the projections never read as
  // ghosting — and narrow enough that most of the planet needs one projection
  // or two, so the ones that would not be seen are not fetched.
  vec3 dioTriplanar(sampler2D t, vec3 p, vec3 nrm, float scale) {
    vec3 w = abs(nrm);
    w = w * w;
    w = max(w * w / dot(w, w) - 0.03, 0.0);
    w /= (w.x + w.y + w.z);
    vec3 q = p * scale;
    vec3 c = vec3(0.0);
    if (dioAny(w.x, 0.0)) c += texture2D(t, q.yz).rgb * w.x;
    if (dioAny(w.y, 0.0)) c += texture2D(t, q.xz).rgb * w.y;
    if (dioAny(w.z, 0.0)) c += texture2D(t, q.xy).rgb * w.z;
    return c;
  }

  /*
    A surface map, as *structure* rather than as brightness.

    This is the fix for the black ring that had been sitting around every spawn
    pedestal since the textures landed, and it was never a NaN: the five maps
    have wildly different mean brightness — measured over the shipped files,
    rock is 0.092 where sand is 0.551, grass 0.556, dirt 0.409 and snow 0.924 —
    and the shader multiplied the authored palette by the raw sample times a
    single constant tuned for the bright ones. Rock therefore came out at about
    a fifth of the colour §7.3 specifies, and where a fragment was *pure* rock
    with nothing to blend against, a fifth of a dark palette entry rounded to
    black. Every rock surface on the planet was affected; the pedestal shelf was
    just the only place with no other material to hide it.

    So each map is divided by its own mean first, which leaves a field centred
    on 1.0, and then pulled back toward 1.0 so it modulates the palette instead
    of competing with it. The clamp bounds what a very dark map's brightest
    speck can do once it has been scaled up by ten.
  */
  const float DIO_TEX_CONTRAST = 0.80;

  /**
    A surface map at two scales: one for orbit, one for the ground.

    The far layer repeats every two cells, which from orbit is fine colour
    noise and exactly right. Up close it is wrong in the other direction: a
    512-texel photograph squeezed into two cells is three or four texels per
    screen pixel, and a photograph minified that far is not grass or stone any
    more, it is a statistical grain — the "pixel clouds" the ground used to be
    made of. The near layer therefore samples the *same* map three times
    COARSER, so that one repeat is about seven cells and a texel is about a
    screen pixel at the closest zoom, where blades, grains and cracks are the
    size the eye expects them. It fades in with proximity and takes over most
    of the modulation as it does; from orbit it is not sampled at all.

    A repeat of seven cells would show as tiling, so the near layer's lookup is
    pushed around by a low, slow noise — a few cells of drift over a dozen —
    which is the standard way to make a tiled photograph stop being one.

    Two earlier versions of this layer went the other way, seven and then
    twenty-nine times *finer*, on the theory that close-up detail is small
    detail. It made the grain finer and the ground no more legible: what makes
    a texture read as a material is the texel-to-pixel ratio, not the
    frequency.
  */
  const float DIO_NEAR_SCALE = 0.3;
  vec3 dioNearPoint(vec3 p) {
    // Gentle: a tenth of the repeat over a dozen cells. Stronger drift hid the
    // tiling better and smeared the photograph into the same mush it was
    // meant to cure.
    vec3 drift = dioNoise4(p * 2.0).xyz - 0.5;
    return p + drift * 0.035;
  }
  /**
    'strength' is how much of the picture the map is allowed to be up close,
    per material. The first rock map (Rock035) was a dark polished slab whose
    mean was a tenth of the others', so normalising it multiplied its noise and
    its compression artefacts by ten as well — at full strength the largest
    single source of "pixel clouds" on a planet that is 70% rock. It has been
    replaced (docs/ASSETS.md); the per-material knob stays, because the maps
    differ in how much contrast they were photographed with.
  */
  vec3 dioSurfaceMap(sampler2D t, vec3 p, vec3 nrm, float scale, float invMean, float detail, float strength) {
    vec3 coarse = clamp(dioTriplanar(t, p, nrm, scale) * invMean, 0.22, 2.4);
    if (dioAny(detail, 0.004)) {
      vec3 near = dioTriplanar(t, dioNearPoint(p), nrm, scale * DIO_NEAR_SCALE) * invMean;
      near = clamp(near, 0.45, 1.8);
      coarse = mix(coarse, near, detail * 0.85);
    }
    // Up close the map is allowed to be the picture; from orbit it is a tint.
    // 'strength' above 1 amplifies the map's deviation from its mean: the
    // ground maps are low-contrast photographs (moss, sand), and at unit gain
    // their structure vanished under the shading — measured by switching the
    // noise off and finding a smooth wash where the grass should have been.
    return mix(vec3(1.0), coarse, mix(DIO_TEX_CONTRAST, strength, detail));
  }

  /**
    What each kind of ground is made of, as a height field: the thing that tells
    grass from sand from rock with the colour taken away.

    There used to be one relief for all of them, isotropic noise at the grain's
    own scale plus the photograph's light and dark read as height. Whatever the
    material, the light then fell on the same lumps, and a planet of the same
    lumps in five colours is semolina. These have nothing in common on purpose:
    one is combed, one is rippled, one is broken into plates, one is smooth.

    Heights are in radii. 'near' fades what is finer than a pixel from afar.
  */
  const vec3 DIO_WIND = vec3(0.62, 0.48, -0.62);

  /// Stretched along the wind: a field of streaks rather than of blobs.
  vec3 dioCombed(vec3 p, float pull) {
    return p - DIO_WIND * dot(p, DIO_WIND) * pull;
  }

  /// Blades, lying over with the wind, in tufts. 0..1.
  float dioGrassField(vec3 p) {
    vec3 q = dioCombed(p, 0.80);
    return dioNoise(q * 640.0) * 0.55 + dioNoise(q * 270.0 + 5.0) * 0.45;
  }

  /**
    Wind ripples: long parallel crests that wander, fork and die out. 0..1.
    Two trains, because planes cut a ball into rings round their own axis; each
    is used where the other one's rings would show.
  */
  float dioSandField(vec3 p) {
    vec4 w = dioNoise4(p * 34.0);
    float wander = (w.x - 0.5) * 11.0;
    float a = sin(dot(p, vec3(0.81, 0.31, 0.50)) * 1250.0 + wander);
    float b = sin(dot(p, vec3(-0.36, 0.90, -0.24)) * 1250.0 + wander);
    float other = smoothstep(0.55, 0.75, abs(dot(normalize(p), vec3(0.81, 0.31, 0.50))));
    float crest = 0.5 + 0.5 * mix(a, b, other);
    return crest * crest * smoothstep(0.22, 0.60, w.y);
  }

  /**
    Broken rock: x is height, y is 1 in a joint.

    Space is cut by three sets of planes that are not square to one another,
    each course set off against the last, and a gentle warp keeps the cuts from
    running true for long. What the ground's surface slices out of that is
    angular blocks. Every block sits a little higher or lower than its
    neighbour and tilts its own way, so the light finds a facet on each; noise
    alone, however folded, only ever draws round lines.
  */
  const mat3 DIO_JOINTS = mat3(0.83, -0.35, 0.28, 0.22, 0.90, -0.47, -0.52, 0.18, 0.86);
  vec2 dioBlocks(vec3 p) {
    vec3 q = DIO_JOINTS * p + (dioNoise4(p * 0.55).xyz - 0.5) * 1.0 + (dioNoise4(p * 2.3).xyz - 0.5) * 0.35;
    q.x += 0.37 * floor(q.y);
    q.z += 0.61 * floor(q.x);
    q.y += 0.29 * floor(q.z);
    vec3 id = floor(q);
    vec3 f = q - id;
    vec4 own = textureLod(uNoise, (id + 0.5) / 64.0, 0.0);
    vec3 e = min(f, 1.0 - f);
    float edge = min(e.x, min(e.y, e.z));
    // Some joints gape and some are shut.
    float joint = (1.0 - smoothstep(0.0, 0.03 + 0.08 * own.w, edge)) * smoothstep(0.30, 0.62, own.w);
    return vec2(own.x * 0.55 + dot(f - 0.5, own.yzw - 0.5) * 0.9, joint);
  }
  vec2 dioRockField(vec3 p) {
    vec2 big = dioBlocks(p * 44.0);
    vec2 small = dioBlocks(DIO_TURN * p * 121.0);
    return vec2(big.x + small.x * 0.26 - big.y * 0.22, max(big.y, small.y * 0.45));
  }

  /// Drifts: long, low and smooth, laid by the same wind. 0..1.
  float dioSnowField(vec3 p) {
    vec3 q = dioCombed(p, 0.72);
    return dioNoise(q * 46.0) * 0.72 + dioNoise(q * 118.0 + 9.0) * 0.28;
  }

  /// Clods, drawn apart by drying: rounded, with gaps. 0..1.
  float dioSoilField(vec3 p) {
    vec4 a = dioNoise4(p * 190.0);
    return smoothstep(0.0, 0.16, abs(a.x - 0.5)) * 0.7 + a.y * 0.3;
  }

  /// Everything above in its proportions. 'v' is grass, sand, rock, snow.
  float dioRelief(vec3 p, vec4 v, float soil, float near, float mid) {
    float h = 0.0;
    if (v.x * near > 0.02) h += dioGrassField(p) * 0.00075 * v.x * near;
    if (v.y * near > 0.02) h += dioSandField(p) * 0.00052 * v.y * near;
    if (v.z * mid > 0.02) h += dioRockField(p).x * 0.0040 * v.z * mid;
    if (v.w * mid > 0.02) h += dioSnowField(p) * 0.0052 * v.w * mid;
    if (soil * near > 0.02) h += dioSoilField(p) * 0.00080 * soil * near;
    return h;
  }

  // The five materials of world.rs: rock, sand, soil, ash, swamp.
  // Saturated earth. Pale greys sit at the same value as the sea after ACES.
  const vec3 MAT_ROCK = vec3(0.42, 0.36, 0.28);
  const vec3 MAT_SAND = vec3(0.68, 0.54, 0.30);
  const vec3 MAT_SOIL = vec3(0.32, 0.44, 0.14);
  const vec3 MAT_ASH = vec3(0.22, 0.20, 0.18);
  const vec3 MAT_SWAMP = vec3(0.16, 0.30, 0.14);

  // How far a weight is pushed around before the boundary is decided, and how
  // hard the decision then is. 0.50 / 4.0: enough spread that the winner in an
  // overlap is genuinely the noise's choice, sharp enough that the transition
  // is a fringe of a cell rather than a fade across one.
  const float SPLAT_SPREAD = 0.50;
  const float SPLAT_SHARP = 4.0;

  /**
    The offset each material weight is pushed by. Mostly a *slow* field — patches
    four or five cells across — with a creased one riding on it. The slow part is
    what makes the ground come in regions: a meadow, a beach, an outcrop, each
    big enough to be recognised as one thing. Offsets at cell frequency alone
    shredded every material into flecks of every other, and a fleck of grass
    beside a fleck of sand beside a fleck of rock is camouflage, not terrain.

    The creases are a ridged reading of the noise: value noise on its own is all
    bellies, smooth blobs the size of half a cell. Folded, the same field has
    edges, and a boundary pushed around by it gets corners instead of bulges.
  */
  vec4 dioSplatNoise(vec3 q) {
    return 0.65 * dioNoise4(q * 11.0) + 0.35 * (1.0 - abs(2.0 * dioNoise4(q * 46.0) - 1.0));
  }

  /*
    The material mixture at this fragment, as five weights.

    attrib3 carries how much of the four cells behind each vertex is rock, sand,
    soil and ash; swamp is the remainder. Interpolated across a quad those are a
    real mixture, which is why they can be blended at all — the code this
    replaced interpolated a material *id* and thresholded it, so every rock/soil
    boundary on the planet grew a one-cell sand stripe with two hard,
    cell-aligned edges. See docs/specs/rendering.md.

    A plain weighted sum is correct and still wrong to look at: it fades linearly
    over exactly one cell, which reads as an airbrushed grid instead of as
    ground. So each weight is offset by its own band of the same 3D noise
    everything else here uses and then raised to a power. The boundary becomes an
    interlocking edge that follows the noise field rather than the cell grid,
    which is the whole point — the grid was the complaint.
  */
  void dioMaterialSplat(vec4 raw, vec3 up, out vec4 w4, out float swamp) {
    float sw = max(1.0 - (raw.x + raw.y + raw.z + raw.w), 0.0);
    // One offset per material, so no two boundaries break up in the same place.
    // 46 is a little over a cell at N = 64: fine enough to read as material,
    // coarse enough that a texel still covers less than a noise cell.
    vec4 offset = dioSplatNoise(up);
    float nr = offset.x;
    float ns = offset.y;
    float no = offset.z;
    float na = offset.w;
    // Four channels, five materials: swamp takes a mix of two of them.
    float nw = 0.5 + (offset.x - offset.z) * 0.7;
    float r = pow(max(raw.x + (nr - 0.5) * SPLAT_SPREAD, 0.0), SPLAT_SHARP);
    float s = pow(max(raw.y + (ns - 0.5) * SPLAT_SPREAD, 0.0), SPLAT_SHARP);
    float o = pow(max(raw.z + (no - 0.5) * SPLAT_SPREAD, 0.0), SPLAT_SHARP);
    float a = pow(max(raw.w + (na - 0.5) * SPLAT_SPREAD, 0.0), SPLAT_SHARP);
    float m = pow(max(sw + (nw - 0.5) * SPLAT_SPREAD, 0.0), SPLAT_SHARP);
    float total = r + s + o + a + m;
    // Every weight pushed below zero at once leaves nothing to blend. Fall back
    // to the unsharpened mixture: a fragment with no material would come out
    // black, and black holes in the ground are a worse artefact than a soft edge.
    if (total < 1e-5) {
      w4 = raw;
      swamp = sw;
      return;
    }
    w4 = vec4(r, s, o, a) / total;
    swamp = m / total;
  }

  // How steep (1 - cos) a bank has to be before it holds no sand: it starts to
  // let go at 10 degrees and is bare rock at 18.
  const float CRAG_FROM = 0.015;
  const float CRAG_FULL = 0.050;

  void main() {
    vec3 up = normalize(vWorld);
    vec3 n = normalize(vNormal);
    // Slope- and height-based texturing (§7.3): steep reads as rock, flat as
    // grass, high as snow. Avoids UV-mapping a quadsphere entirely.
    float slope = 1.0 - clamp(dot(n, up), 0.0, 1.0);

    vec3 viewDir = normalize(uCameraPosition - vWorld);
    // Ground against air at the limb; see the end of main.
    float limb = 1.0 - smoothstep(0.12, 0.62, max(dot(up, viewDir), 0.0));

    // The bottom of the open sea. The water over it is opaque to half a percent
    // (water.ts), so what is computed here is what nobody sees, and it used to
    // be most of the ground on screen, at full price.
    float below = -vAltitude * ${(1 / HEIGHT_TO_RADIUS).toFixed(1)};
    if (!dioAny(-below, -130.0) && vAttrib.a * 2040.0 > 110.0 && vAttrib2.r < 0.002) {
      gl_FragColor = vec4(0.02, 0.035, 0.035, 1.0);
      return;
    }

    // How close the eye is, 0 at orbit and 1 under the hand. Computed here
    // rather than beside the noise octaves that used to be its only reader:
    // the surface maps want it too, and sampling a texture needs to know how
    // close the camera is *before* the sample, not after.
    float eyeDist = distance(uCameraPosition, vWorld);
    float detail = 1.0 - smoothstep(0.45, 1.30, eyeDist);

    vec4 matW;
    float matSwamp;
    dioMaterialSplat(vAttrib3, up, matW, matSwamp);
    float matDirt = matW.z + matW.w + matSwamp;
    vec3 albedo = MAT_ROCK * matW.x + MAT_SAND * matW.y + MAT_SOIL * matW.z
                + MAT_ASH * matW.w + MAT_SWAMP * matSwamp;

    // What covers what. Decided before anything is sampled, so that a map is
    // fetched only where some of it will be seen.
    //
    // Fertility is potential; vegetation is what grew. Generation writes the
    // first and leaves the second at 0, so meadow has to come from fertility
    // or land is bare until trees appear.
    float fert = vAttrib2.g;
    float veg = vAttrib.g;
    float above = 1.0 - smoothstep(-0.001, 0.002, -vAltitude);
    // Sand at the waterline, not darkened grass — otherwise every island is
    // a green sticker in a blue fill. Migrates with sea level (§7.3).
    float shore = above * (1.0 - smoothstep(0.0004, 0.0075, vAltitude));
    // Sand does not lie on a steep bank, the sea takes it: there the shore is
    // the rock underneath. The noise breaks the change up into ledges.
    float crag = smoothstep(CRAG_FROM, CRAG_FULL, slope + (dioNoise(up * 58.0) - 0.5) * 0.024);
    float beach = shore * (1.0 - crag);
    // Soil is grass whether or not it is fertile: bare brown read as dead ground
    // on an island that was only waiting for water. How *green* it is still says
    // how fertile it is (meadowPatch).
    float grassMask = max(fert, matW.z * 0.85) * above * (1.0 - beach) * (1.0 - smoothstep(0.16, 0.58, slope));
    float rockBand = max(smoothstep(0.28, 0.68, slope), crag * max(shore, matW.y));
    // Snowline inside the altitude the terrain can reach (amp 720 → 0.0576 R),
    // and ragged: it comes down in the hollows and lets go of the ridges, where
    // it used to be a contour line drawn round the summit.
    float drift = dioNoise(up * 24.0) * 0.6 + dioNoise(up * 71.0) * 0.4 - 0.5;
    float snow = smoothstep(0.034, 0.044, vAltitude + drift * 0.016) * (1.0 - smoothstep(0.16, 0.42, slope + drift * 0.12));
    float bare = (1.0 - grassMask * 0.90) * (1.0 - rockBand) * (1.0 - snow) * (1.0 - beach);
    // The same decision as shares of what is seen: grass, sand, rock, snow.
    float upper = (1.0 - beach) * (1.0 - snow);
    vec4 seen = vec4(
      upper * (1.0 - rockBand) * grassMask * 0.90,
      beach + bare * matW.y,
      upper * rockBand + bare * matW.x,
      (1.0 - beach) * snow);
    // Blocks and joints only where rock has won the ground outright: a joint
    // running on through turf or sand reads as a crack in the picture.
    float outcrop = smoothstep(0.50, 0.86, seen.z);
    float seenSoil = bare * (matW.z + matW.w);
    float seenSwamp = matSwamp * upper * (1.0 - rockBand);
    // How far off each structure can still be told from noise.
    float midRange = 1.0 - smoothstep(0.7, 2.3, eyeDist);

    // Texture structure, keyed by the same material id and applied as a
    // modulation of the palette rather than a replacement for it — the colour
    // script (saturated earth, §7.3's ACES note) stays authored, the textures
    // supply what noise octaves cannot: photographic micro-structure. Sampled
    // against the geometric normal, before the bump perturbs it.
    // Neutral until the maps arrive: dioSurfaceMap returns a modulation around
    // 1.0, so "no texture yet" is exactly 1.0 and the authored palette stands
    // on its own. These used to be mid greys because the samples were absolute
    // brightness rather than a modulation.
    vec3 tRock = vec3(1.0);
    vec3 tSand = vec3(1.0);
    vec3 tGrass = vec3(1.0);
    vec3 tSnow = vec3(1.0);
    if (uTexMix > 0.001) {
      const float SEEN = 0.02;
      vec3 tDirt = vec3(1.0);
      // The reciprocal of each map's own mean colour, measured over the files
      // in web/public/tex and recorded in docs/ASSETS.md. See dioSurfaceMap.
      if (dioAny(bare * matW.x + rockBand, SEEN)) tRock = dioSurfaceMap(uTexRock, vWorld, n, 16.0, 3.33, detail, 0.9);
      if (dioAny(bare * matW.y + beach, SEEN)) tSand = dioSurfaceMap(uTexSand, vWorld, n, 26.0, 1.31, detail, 0.55);
      if (dioAny(grassMask, SEEN)) tGrass = dioSurfaceMap(uTexGrass, vWorld, n, 22.0, 2.26, detail, 0.65);
      if (dioAny(snow, SEEN)) tSnow = dioSurfaceMap(uTexSnow, vWorld, n, 18.0, 1.08, detail, 0.35);
      if (dioAny(bare * matDirt, SEEN)) tDirt = dioSurfaceMap(uTexDirt, vWorld, n, 20.0, 2.44, detail, 0.7);
      // The same weights as the palette, so structure and colour never disagree
      // about which material a fragment is. Soil, ash and swamp all take the
      // dirt map, as they did when this was a step chain on the material id.
      vec3 t = tRock * matW.x + tSand * matW.y + tDirt * matDirt;
      albedo *= mix(vec3(1.0), t, uTexMix);
    }

    // Multi-octave ground grain, and a bump from the same field so the
    // Laplacian-smooth mesh still lights as hills rather than as a fill.
    float n1 = dioNoise(up * 14.0);
    float n2 = dioNoise(up * 36.0);
    float n3 = dioNoise(up * 90.0);
    // Weighted toward the finest octave. The coarse ones are hills of tone
    // several cells wide; the ground reads its grain from the fine one, and a
    // mix dominated by the coarse pair was most of what looked like blur.
    float grain = n1 * 0.25 + n2 * 0.30 + n3 * 0.45;

    // The procedural grain is what the ground is made of from orbit, where
    // the maps are a tint. Up close the maps are the picture and the noise
    // steps back, or it lies over the photograph as a haze of blotches and
    // nothing in it can be recognised.
    float procedural = 1.0 - 0.9 * detail;
    albedo *= 1.0 + (grain - 0.5) * 0.26 * procedural;
    // Large-scale warm/cool drift, so no two regions of a continent are quite
    // the same colour — uniform albedo over a smooth mesh is the other half of
    // the plastic look.
    float province = dioNoise(up * 4.5);
    albedo *= mix(vec3(0.95, 0.98, 1.04), vec3(1.06, 1.01, 0.95), province);
    // Reference axis picked per branch so the tangent frame never degenerates:
    // built from a fixed world-Y reference it collapsed at the poles into a
    // visible whorl. The switch happens at ~82 degrees latitude, where both
    // frames are still well-conditioned. Not derivatives (dFdx frames vary the
    // bump strength with zoom).
    vec3 axis = abs(up.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tangent = normalize(cross(up, axis));
    vec3 bitangent = cross(up, tangent);
    float gx = dioNoise(normalize(up + tangent * 0.010) * 14.0);
    float gy = dioNoise(normalize(up + bitangent * 0.010) * 14.0);
    // 3.5 is a bump height of 0.035 over the 0.010 sample step — the bare 5.5
    // before was an unnormalised finite difference, strong enough to invent
    // relief the geometry does not have. And the bump stays out of slope:
    // it re-lights the grain, it does not repaint the rock, grass and snow
    // masks below, which key on the geometric slope alone.
    vec3 bumped = n + tangent * (n1 - gx) * 3.5 + bitangent * (n1 - gy) * 3.5;
    // And each material's own relief (dioRelief), by finite differences a pixel
    // and a half apart at the closest zoom.
    if (midRange > 0.001) {
      const float e = 0.0006;
      vec3 q = vWorld;
      vec4 shape = vec4(seen.xy, outcrop, seen.w);
      float h0 = dioRelief(q, shape, seenSoil, detail, midRange);
      float hx = dioRelief(q + tangent * e, shape, seenSoil, detail, midRange);
      float hy = dioRelief(q + bitangent * e, shape, seenSoil, detail, midRange);
      bumped += (tangent * (h0 - hx) + bitangent * (h0 - hy)) / e;
    }
    vec3 smoothN = n;
    n = normalize(bumped);

    vec3 meadow = vec3(0.30, 0.52, 0.11);
    vec3 dryGrass = vec3(0.47, 0.55, 0.17);
    vec3 canopy = vec3(0.15, 0.40, 0.08);
    // Meadow comes in patches, not as a uniform tint keyed on fertility alone:
    // real grassland is mottled where the ground holds water, and the mottling
    // is what stops a green area reading as a decal.
    // The patches are several cells across, with only a little cell-scale
    // variation on top: at cell frequency alone the meadow was a green-and-dun
    // fleck pattern, which is the opposite of what a patch is for.
    float meadowPatch = smoothstep(0.30, 0.70, dioNoise(up * 9.0) * 0.5 + dioNoise(up * 52.0) * 0.15 + fert * 0.35);
    // Grass keeps its authored hue and takes only the texture's *luminance*
    // as structure: green photo times green palette oversaturates. The gain is
    // gone with the rest of them — dioSurfaceMap already centres the map on
    // 1.0, so a second brightening here would double-count it.
    float gLum = dot(tGrass, vec3(0.299, 0.587, 0.114));
    vec3 grassCol = mix(dryGrass, meadow, meadowPatch) * mix(1.0, gLum, uTexMix);
    albedo = mix(albedo, grassCol, grassMask * 0.90);
    albedo = mix(albedo, canopy, veg * above * (1.0 - beach) * 0.95);
    albedo = mix(albedo, vec3(0.48, 0.40, 0.24), vAttrib2.b * 0.30);
    // Steep ground reads as bedded rock: the strata sample moves with altitude
    // so the banding follows the contour lines, broken up laterally by the
    // same noise everything else uses. One flat rock colour was a third of
    // the plastic look on every cliff.
    float strata = dioNoise(up * 30.0 + vAltitude * vec3(120.0, 300.0, 190.0));
    vec3 cliff = mix(vec3(0.30, 0.25, 0.20), vec3(0.47, 0.41, 0.33), strata);
    cliff *= mix(vec3(1.0), tRock * 2.1, uTexMix);
    albedo = mix(albedo, cliff, rockBand);

    // Snow is not one white: hollows go cold blue-grey, exposed crust goes
    // bright, and the micro grain gives it sparkle-scale structure up close.
    // The brightest of it stays short of white, or there is nothing left for
    // the sun to do and a snowfield is a hole in the picture.
    vec3 snowCol =
      mix(vec3(0.50, 0.60, 0.77), vec3(0.80, 0.84, 0.90), clamp(0.25 + grain * 0.35 + (dioSnowField(vWorld) - 0.5) * 1.5, 0.0, 1.0));
    snowCol *= mix(1.0, dot(tSnow, vec3(0.299, 0.587, 0.114)), uTexMix);
    albedo = mix(albedo, snowCol, snow);

    vec3 beachSand = vec3(0.78, 0.64, 0.38);
    vec3 wetSand = vec3(0.52, 0.40, 0.24);
    vec3 beachCol = mix(beachSand, wetSand, 1.0 - smoothstep(0.0, 0.003, vAltitude));
    beachCol *= mix(1.0, dot(tSand, vec3(0.299, 0.587, 0.114)), uTexMix);
    albedo = mix(albedo, beachCol, beach);

    // The landward half of the surf. dioSurf is the *same* function the water
    // shader evaluates on the seaward side, over the same signed coordinate —
    // height units below the current sea level — so a set that breaks offshore
    // is the one that runs up this sand. Two private phases would have put a
    // white line on a beach that was already wet, which reads as a lighting bug
    // rather than as the copy-paste it would be. See surf.ts.
    //
    // vAltitude is in radii; HEIGHT_TO_RADIUS is 8e-5, so 12500 converts back.
    float swash = dioSurf(-vAltitude * 12500.0, uTime, uSurge, dioNoise(up * 240.0) * 2.0 - 1.0);
    swash *= shore;
    // Wet sand first — the water arrives before the foam does — then the foam
    // edge on top of it.
    albedo = mix(albedo, mix(albedo * 0.55, wetSand * 0.86, beach), swash * 0.65);
    albedo = mix(albedo, vec3(0.90, 0.94, 0.96), smoothstep(0.45, 0.95, swash) * 0.75);

    // The colour half of each structure: what lies in the gaps, and the few
    // things that lie on top.
    float pool = 0.0;
    if (midRange > 0.001) {
      if (seen.z > 0.02) {
        // Cracks hold shadow and dirt; the plates between weather each its own way.
        vec2 rock = dioRockField(vWorld);
        vec3 worn = mix(vec3(0.80, 0.80, 0.84), vec3(1.16, 1.10, 1.00), rock.x) * (1.0 - 0.38 * rock.y);
        albedo *= mix(vec3(1.0), worn, outcrop * midRange);
        // Lichen, on some faces and not on others.
        float lichen = smoothstep(0.60, 0.72, dioNoise(up * 63.0)) * smoothstep(0.45, 0.70, dioNoise(up * 310.0));
        albedo = mix(albedo, vec3(0.47, 0.46, 0.22), lichen * seen.z * midRange * 0.55);
      }
      if (seen.x * detail > 0.02) {
        float blades = dioGrassField(vWorld);
        albedo *= 1.0 + (blades - 0.5) * 0.75 * seen.x * detail;
        // Flowers, in drifts, where the ground is good.
        vec4 f = dioNoise4(vWorld * 410.0);
        float meadowy = smoothstep(0.52, 0.70, dioNoise(up * 31.0)) * smoothstep(0.10, 0.40, fert);
        float flower = smoothstep(0.80, 0.86, f.x) * meadowy * seen.x * detail;
        albedo = mix(albedo, f.y > 0.5 ? vec3(0.90, 0.88, 0.80) : vec3(0.92, 0.70, 0.16), flower);
      }
      if (seen.y * detail > 0.02) {
        // Ripples sort the sand: pale on the crest, dark in the trough.
        albedo *= 1.0 + (dioSandField(vWorld) - 0.3) * 0.24 * seen.y * detail;
        vec4 f = dioNoise4(vWorld * 360.0);
        float shell = smoothstep(0.84, 0.88, f.x) * seen.y * detail;
        albedo = mix(albedo, f.y > 0.5 ? vec3(0.86, 0.80, 0.70) : vec3(0.34, 0.28, 0.22), shell * 0.8);
      }
      if (seenSoil * detail > 0.02) {
        albedo *= 1.0 + (dioSoilField(vWorld) - 0.7) * 0.55 * seenSoil * detail;
      }
      if (seenSwamp > 0.02) {
        // Black water standing between the hummocks, and it shines.
        pool = smoothstep(0.50, 0.40, dioNoise(up * 66.0) * 0.7 + dioNoise(up * 170.0) * 0.3) * seenSwamp;
        albedo = mix(albedo, vec3(0.035, 0.050, 0.030), pool * 0.85);
      }
    }

    // Standing water darkens the ground it sits on. Not a cyan wash.
    albedo *= 1.0 - clamp(vAttrib.a * 4.0, 0.0, 1.0) * 0.35;

    // Territory tint, not a bleach — a heavy mood mix is the same colour as haze.
    float influence = vAttrib.b * 2.0 - 1.0;
    vec3 mood = mix(uGodB, uGodA, clamp(influence * 0.5 + 0.5, 0.0, 1.0));
    albedo = mix(albedo, albedo * mood, min(abs(influence) * 0.55, 0.16));

    // The flood forecast: dry ground the next wave peak will put under water,
    // hatched, with a bright line where that peak's shore will run. The score
    // is counted at the peak, so this is the map every terraforming decision
    // is made against — what the opponent reads from \`next_peak_level\`, the
    // player reads here. Hatching rather than a tint keeps it legible over
    // every material and both gods' territory colours.
    if (uPeakShow > 0.0) {
      float doomed = step(0.0, vAltitude) * (1.0 - step(0.0, vPeakAltitude));
      float stripe = smoothstep(0.35, 0.5, abs(fract(dot(vWorld, vec3(1.0, 1.0, 1.0)) * 90.0) - 0.5));
      // The shore the wave will have, as a dashed line of constant width on
      // screen. It used to be a band of altitude in pale orange, which on flat
      // ground was metres of what looked like sand.
      float across = abs(vPeakAltitude) / max(fwidth(vPeakAltitude), 1e-7);
      float dash = smoothstep(0.30, 0.38, abs(fract(dot(vWorld, vec3(1.0, -1.0, 0.7)) * 46.0) - 0.5));
      float shore = (1.0 - smoothstep(1.2, 2.2, across)) * (1.0 - dash);
      albedo = mix(albedo, uFlood, doomed * stripe * 0.55 * uPeakShow);
      albedo = mix(albedo, uFlood * 1.15, shore * step(0.0, vAltitude) * uPeakShow);
    }

    // Ocean floor: dark, so the sea is a body rather than a window — but only
    // where there is actually water over this ground.
    //
    // The altitude mask is the gate. Depth is the dual-grid *mean* of four
    // cells, so where dry ground meets deep water — the rim of a spawn pedestal,
    // or any steep coast — a corner three hundred units above the waterline
    // still reports a depth around fifty, and both the absorption and the
    // abyssal colour were being applied to it: dry rock painted as sea bed.
    //
    // Slope was tried as the gate first and does not work: the Laplacian spreads
    // a 312-unit step over two cells, which is a 26-degree face, nowhere near
    // the threshold that separates cliff from ground. Altitude is the honest
    // test anyway — whether this ground is under water is a question about its
    // height, not about its steepness.
    //
    // This is *not* the cause of the black ring around a spawn pedestal, which
    // was the reason it was investigated. That ring is a separate and older
    // defect: the terrain geometry is present there (confirmed in wireframe) and
    // the fragment output is exactly (0, 0, 0) for inputs that are dry, flat,
    // pure rock 300 units above sea level — the same pixels, exactly black, on
    // main. Something here produces a NaN or a hard zero for that case and this
    // gate does not touch it. Left as a known defect rather than a guess.
    // Depth from the vertex attribute — the sea surface over the smoothed,
    // warped ground, so it is continuous along a coast — floored by the exact
    // figure for the ocean, which is simply how far below the waterline this
    // pixel is. The attribute still matters for lakes, which stand above it.
    float depth = max(vAttrib.a * 255.0 * 8.0, -vAltitude * ${(1 / HEIGHT_TO_RADIUS).toFixed(1)});
    float submerged = 1.0 - above;
    albedo *= mix(1.0, exp(-depth * 0.0045), submerged);
    albedo = mix(albedo, vec3(0.04, 0.06, 0.05), smoothstep(12.0, 90.0, depth) * submerged);

    // The shadow is looked up from the smooth ground, not the bumped: a grain of
    // sand does not move where a hill's shade falls. Ground facing away from the
    // sun is dark already and asks for nothing.
    float facing = dot(smoothN, uSunDirection);
    float sunlit = facing > 0.0 ? dioShadow(vWorld, smoothN) : 1.0;
    float lambert = max(dot(n, uSunDirection), 0.0) * sunlit;
    // Cloud shadows, from the same noise the cloud shell draws (§7.3 tier 2),
    // fading out with the shell as the camera comes in (view.ts, cloudFade) —
    // a shadow whose cloud has dissolved would crawl over the ground alone.
    if (uTier > 1.5) {
      lambert *= 1.0 - dioClouds(up, uCloudTime) * 0.28 * uCloudFade;
    }
    // Soft camera-anchored fill so the night side stays readable (§7.2). Small:
    // it is there to keep the dark side legible, not to light the scene — and
    // kept below where it was, because a view-anchored term over matte ground
    // is precisely the sheen of plastic. The sky bounce picks up the slack.
    float fill = max(dot(n, viewDir), 0.0) * 0.13;
    float sky = clamp(dot(n, up) * 0.5 + 0.5, 0.0, 1.0) * 0.42;

    // The sun's colour follows its height over this ground, so the terminator
    // is a band of low amber light rather than noon cut off at a line.
    vec3 sun = dioSunColour(dot(up, uSunDirection));
    // A shadow also hides some of the sky from the ground under it, and what is
    // left there is the sky's blue.
    sky *= mix(0.80, 1.0, sunlit);
    vec3 lit = albedo * (lambert * sun * 1.12 + fill + sky * vec3(0.48, 0.65, 0.84));

    // Specular only where the material earns it — snow crust and the wet band
    // at the waterline. Land is otherwise matte; a uniform highlight on soil
    // and grass is the other precise signature of plastic, which is why there
    // is deliberately none.
    float wet = beach * (1.0 - smoothstep(0.0, 0.003, vAltitude));
    // The gloss follows the water up the beach rather than sitting at a fixed
    // altitude: a wet band that never moves is the tell that it is painted on.
    float glossMask = snow * 0.30 + max(wet, swash) * 0.35 + pool * 0.9;
    if (glossMask > 0.001) {
      vec3 h = normalize(uSunDirection + viewDir);
      float spec = pow(max(dot(n, h), 0.0), 56.0) * lambert;
      lit += spec * glossMask * sun;
      // Single crystals catching the sun, a different few with every step.
      if (snow * detail > 0.02) {
        vec4 c = dioNoise4(vWorld * 1300.0);
        float glint = smoothstep(0.86, 0.94, c.x) * pow(max(dot(normalize(n + (c.yzw - 0.5) * 1.6), h), 0.0), 24.0);
        lit += glint * 1.6 * snow * detail * detail * lambert * sun;
      }
    }

    // Lava, and it is emissive rather than lit: it *is* the light source, so it
    // is written over the shaded result instead of being multiplied by the sun.
    // That is also why it survives the night side and the cloud shadows, which is
    // the whole point of a volcano at night.
    //
    // Until now the renderer could not see lava at all — the field was mapped
    // into JavaScript and read by nothing — so §5.3's volcano produced no hot
    // lava anywhere, only ash-coloured ground once it had already cooled. The
    // ramp runs dark crust to yellow-white core by depth, and the peak lands
    // above the bloom threshold on purpose, so a flow glows into the air around
    // it.
    float lava = vAttrib2.r;
    if (lava > 0.002) {
      float heat = smoothstep(0.03, 0.60, lava);
      vec3 molten = mix(vec3(0.30, 0.035, 0.012), vec3(1.75, 0.80, 0.20), heat);
      lit = mix(lit, molten, smoothstep(0.008, 0.09, lava));
    }

    // The air between here and the eye (atmosphere.ts, SKY_GLSL). This is what
    // replaced the rim light that used to sit above: both exist to separate the
    // limb from space, but a rim term keyed on the surface normal brightens
    // every steep slope in the frame — including the pit the player is digging
    // right under the camera — whereas the haze brightens only ground the view
    // ray reaches through a lot of air, which is the limb and nothing else.
    //
    // Applied last, over the lava too: a distant flow seen through the whole
    // horizon column *is* dimmer and bluer than one at the player's feet, and
    // that is most of what tells the eye which one is far away.
    vec4 air = dioAerial(vWorld, uCameraPosition, uSunDirection, uWarning);
    // Limb-gated, and the gate is the whole invariant: overhead a full Chapman
    // mix is sky-coloured, so the working ground would disappear into the same
    // blue as the horizon. With the 32-degree tilt the ground under the cursor
    // sits at dot(up, viewDir) >= 0.70 even at the closest approach, so an
    // upper edge of 0.62 keeps the working area at exactly zero haze by
    // construction — which is what frees the gain at the limb to be a real
    // drown-into-air gradient (~0.6 at the tangent) instead of the 0.18 cap
    // that left the ground running crisp to the edge and the planet reading
    // as a disc.
    lit = mix(lit, air.rgb, air.a * limb * 0.75);

    gl_FragColor = vec4(lit, 1.0);
  }
`;

/**
 * `maxAnisotropy` is `renderer.capabilities.getMaxAnisotropy()`. The camera
 * looks at the ground at a slant whenever it is close (`camera.ts` tilts it),
 * and the sphere curves away everywhere else, so without anisotropic filtering
 * mipmapping picks a blurred level over most of the frame. `game.ts` asks for
 * eight: past that the slant is too steep for anyone to be reading the ground.
 */
export function createPlanet(sim: Sim, view: View, maxAnisotropy = 1): Planet {
  const group = new THREE.Group();

  // CC0 surface textures (docs/ASSETS.md), loaded behind the title card. The
  // shader multiplies them over the authored palette only once uTexMix flips
  // to 1, so a slow connection sees the procedural shading, never black — a
  // half-loaded set would tile some materials and not others, which is why
  // the flip waits for all five.
  const texMix = { value: 0 };
  const loader = new THREE.TextureLoader();
  let texPending = 5;
  const loadTex = (file: string): THREE.Texture => {
    const t = loader.load(
      `tex/${file}`,
      () => {
        texPending -= 1;
        if (texPending === 0) texMix.value = 1;
      },
      undefined,
      () => {
        // Staying at uTexMix = 0 is the correct outcome — an unloaded texture
        // samples black, so flipping with one map missing would paint that
        // material black — but it must not be a *silent* outcome, or a 404
        // here is undebuggable in the field.
        console.warn(`planet: texture tex/${file} failed to load; staying on procedural shading`);
      },
    );
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = maxAnisotropy;
    return t;
  };

  const material = new THREE.ShaderMaterial({
    defines: { ...view.defines },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      // Shared by reference with every other material — see `view.ts` for why
      // these three are not allowed to be private copies.
      uSunDirection: view.sunDirection,
      uCameraPosition: view.cameraPosition,
      uCloudTime: view.cloudTime,
      uTime: view.time,
      uSurge: view.surge,
      uNoise: NOISE,
      uShadowMap: view.shadowMap,
      uShadowMatrix: view.shadowMatrix,
      uShadowTexel: view.shadowTexel,
      uCloudFade: view.cloudFade,
      uWarning: view.warning,
      uSeaRadius: { value: BASE_RADIUS },
      uPeakRadius: { value: BASE_RADIUS },
      uPeakShow: { value: 0 },
      uFlood: { value: new THREE.Color(...floodColour(false)) },
      uGodA: { value: new THREE.Color(...TERRAIN_GOD[0]) },
      uGodB: { value: new THREE.Color(...TERRAIN_GOD[1]) },
      uTier: { value: 2 },
      uTexRock: { value: loadTex("rock.webp") },
      uTexGrass: { value: loadTex("grass.webp") },
      uTexSand: { value: loadTex("sand.webp") },
      uTexDirt: { value: loadTex("dirt.webp") },
      uTexSnow: { value: loadTex("snow.webp") },
      uTexMix: texMix,
    },
  });

  // ---------------------------------------------------------------------
  // One geometry for the whole planet, not one per chunk.
  //
  // §7.3 caps draw calls at 150 and 96 terrain chunks plus 96 water chunks
  // blows that on its own. The chunks do not need to be separate objects: Rust
  // already writes every chunk's vertices into *one contiguous* Float32Array,
  // so a single `BufferAttribute` spans the lot and one index buffer with a
  // per-chunk base offset draws them all in a single call.
  //
  // Dirty-chunk updates survive intact. `addUpdateRange` uploads only the byte
  // range a rebuilt chunk occupies, so a changed chunk still costs one small
  // upload rather than the whole 400 KB buffer.
  // ---------------------------------------------------------------------
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(sim.meshPositions, 3);
  const normal = new THREE.BufferAttribute(sim.meshNormals, 3);
  const attrib = new THREE.BufferAttribute(sim.meshAttribs, 4, true);
  const attrib2 = new THREE.BufferAttribute(sim.meshAttribs2, 4, true);
  const attrib3 = new THREE.BufferAttribute(sim.meshAttribs3, 4, true);
  position.setUsage(THREE.DynamicDrawUsage);
  normal.setUsage(THREE.DynamicDrawUsage);
  attrib.setUsage(THREE.DynamicDrawUsage);
  attrib2.setUsage(THREE.DynamicDrawUsage);
  attrib3.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute("position", position);
  geometry.setAttribute("normal", normal);
  geometry.setAttribute("attrib", attrib);
  geometry.setAttribute("attrib2", attrib2);
  geometry.setAttribute("attrib3", attrib3);
  geometry.setIndex(new THREE.BufferAttribute(buildPlanetIndices(sim), 1));
  // The terrain deforms constantly, so a bounding sphere computed from the
  // vertices would be stale within a second. One that always contains the
  // planet costs nothing and never culls geometry that should be drawn.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), BASE_RADIUS * 3);
  const ground = new THREE.Mesh(geometry, material);
  // Hills shade the valleys behind them, and are what everything else's shadow
  // is compared against.
  ground.layers.enable(SHADOW_LAYER);
  group.add(ground);
  /** Set by `refreshAll` until three has uploaded the whole buffer. */
  let fullUploadPending = false;
  position.onUpload(() => {
    fullUploadPending = false;
  });

  return {
    group,
    material,
    sync(seaLevel: number): void {
      // Only chunks Rust rebuilt are re-uploaded (§7.1 "only dirty chunks
      // re-meshed"). Uploading all 96 every frame would make the dirty tracking
      // pointless, so each rebuilt chunk contributes its own update range.
      material.uniforms.uSeaRadius!.value = BASE_RADIUS + seaLevel * HEIGHT_TO_RADIUS;
      // The flood forecast. Quiet while the sea is calm or recovering, loud and
      // pulsing through the telegraph, gone during the impact — the water
      // itself shows the peak then — and gone once no wave is left.
      const peak = sim.e.dio_next_peak_level();
      const phase = sim.e.dio_tide_phase();
      const pulse = settings.calm ? 1 : 0.75 + 0.25 * Math.sin(performance.now() / 260);
      material.uniforms.uPeakShow!.value =
        peak === NO_PEAK ? 0 : phase === TIDE_TELEGRAPH ? pulse : phase === TIDE_IMPACT ? 0 : 0.6;
      material.uniforms.uPeakRadius!.value =
        BASE_RADIUS + (peak === NO_PEAK ? seaLevel : peak) * HEIGHT_TO_RADIUS;
      // A pending `refreshAll` is a whole-buffer upload, and ranges would narrow
      // it to this tick's chunks — see `refreshAll`.
      if (fullUploadPending) {
        for (const a of [position, normal, attrib, attrib2, attrib3]) a.needsUpdate = true;
        return;
      }
      position.clearUpdateRanges();
      normal.clearUpdateRanges();
      attrib.clearUpdateRanges();
      attrib2.clearUpdateRanges();
      attrib3.clearUpdateRanges();
      let dirty = 0;
      for (let chunk = 0; chunk < sim.chunks; chunk++) {
        if (sim.meshDirty[chunk] === 0) continue;
        dirty += 1;
        const start = chunk * sim.vertsPerChunk;
        position.addUpdateRange(start * 3, sim.vertsPerChunk * 3);
        normal.addUpdateRange(start * 3, sim.vertsPerChunk * 3);
        attrib.addUpdateRange(start * 4, sim.vertsPerChunk * 4);
        attrib2.addUpdateRange(start * 4, sim.vertsPerChunk * 4);
        attrib3.addUpdateRange(start * 4, sim.vertsPerChunk * 4);
      }
      if (dirty > 0) {
        position.needsUpdate = true;
        normal.needsUpdate = true;
        attrib.needsUpdate = true;
        attrib2.needsUpdate = true;
        attrib3.needsUpdate = true;
      }
    },

    refreshAll(): void {
      for (const a of [position, normal, attrib, attrib2, attrib3]) {
        a.clearUpdateRanges();
        a.needsUpdate = true;
      }
      // Held until three has uploaded it. A tick between the reset and the
      // frame that renders it leaves dirty chunks, and `sync` used to add their
      // ranges — three then uploaded only those, and every other chunk kept
      // drawing the world from before the reset.
      fullUploadPending = true;
    },

    pick(dir: THREE.Vector3): { face: number; x: number; y: number } {
      return pickCell(dir, sim.N);
    },
  };
}

/**
 * The whole planet's index buffer: every chunk's shared topology, rebased.
 *
 * `Uint32Array` although 96 chunks x 361 vertices is 34,656 and would still fit
 * 16 bits: a larger `CHUNK` would not, and the cost of the wider type is 750 KB
 * uploaded exactly once against 95 draw calls saved every frame.
 */
function buildPlanetIndices(sim: Sim): Uint32Array {
  const out = new Uint32Array(sim.chunks * sim.indicesPerChunk);
  for (let chunk = 0; chunk < sim.chunks; chunk++) {
    const base = chunk * sim.vertsPerChunk;
    const at = chunk * sim.indicesPerChunk;
    for (let k = 0; k < sim.indicesPerChunk; k++) {
      out[at + k] = base + (sim.meshIndices[k] ?? 0);
    }
  }
  return out;
}

/**
 * Invert the tangent-adjusted cube-to-sphere projection.
 *
 * The forward map warps a face coordinate by `tan(a * pi/4)`; the inverse is
 * `atan(a) * 4/pi`. Skipping the inverse warp — just using the raw ratio — puts
 * the cursor up to a cell and a half off near face corners, which reads as "the
 * hand is inaccurate" rather than as a projection bug.
 */
export function pickCell(dir: THREE.Vector3, N: number): { face: number; x: number; y: number } {
  const v = dir.clone().normalize();
  const abs = [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)] as const;
  let axis = 0;
  if (abs[1]! > abs[axis]!) axis = 1;
  if (abs[2]! > abs[axis]!) axis = 2;
  const positive = (axis === 0 ? v.x : axis === 1 ? v.y : v.z) >= 0;
  const face = axis * 2 + (positive ? 0 : 1);

  const n = FACE_NORMAL[face]!;
  const r = FACE_RIGHT[face]!;
  const u = FACE_UP[face]!;
  const denom = v.x * n[0] + v.y * n[1] + v.z * n[2];
  if (denom <= 1e-6) return { face, x: 0, y: 0 };

  const a = (v.x * r[0] + v.y * r[1] + v.z * r[2]) / denom;
  const b = (v.x * u[0] + v.y * u[1] + v.z * u[2]) / denom;

  const unwarp = (t: number): number => (Math.atan(t) * 4) / Math.PI;
  const cx = Math.floor(((unwarp(a) + 1) * N) / 2);
  const cy = Math.floor(((unwarp(b) + 1) * N) / 2);
  return {
    face,
    x: Math.min(N - 1, Math.max(0, cx)),
    y: Math.min(N - 1, Math.max(0, cy)),
  };
}

/** Forward map: cell centre to a unit direction. The inverse of `pickCell`. */
export function cellDirection(face: number, x: number, y: number, N: number): THREE.Vector3 {
  return cellDirectionInto(new THREE.Vector3(), face, x + 0.5, y + 0.5, N);
}

/**
 * Forward map at a *continuous* face coordinate, writing into `out`.
 *
 * `fx`/`fy` are in cell units with cell `i` centred at `i + 0.5` — the same
 * convention `walkers.rs` spawns with (`(x << 16) + ONE / 2`), so a walker's
 * Q16.16 position can be passed straight in and drawn where the simulation
 * actually put it rather than snapped to the nearest cell centre.
 *
 * Takes an `out` vector because the callers are per-instance loops running every
 * tick; returning a fresh `Vector3` made this one of the largest sources of
 * garbage in the frame.
 */
export function cellDirectionInto(
  out: THREE.Vector3,
  face: number,
  fx: number,
  fy: number,
  N: number,
): THREE.Vector3 {
  const a = Math.tan((((fx * 2) / N - 1) * Math.PI) / 4);
  const b = Math.tan((((fy * 2) / N - 1) * Math.PI) / 4);
  const n = FACE_NORMAL[face] ?? FACE_NORMAL[0]!;
  const r = FACE_RIGHT[face] ?? FACE_RIGHT[0]!;
  const u = FACE_UP[face] ?? FACE_UP[0]!;
  return out
    .set(n[0] + r[0] * a + u[0] * b, n[1] + r[1] * a + u[1] * b, n[2] + r[2] * a + u[2] * b)
    .normalize();
}
