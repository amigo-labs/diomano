/**
 * One small volume of random numbers, on the graphics card.
 *
 * Every procedural texture in the client is value noise: the ground's grain,
 * the edges between materials, the clouds and their shadows, the sea's ripple,
 * the skin of the hand. It used to be computed, eight hashes and seven blends
 * per lookup, and a ground fragment made about thirty lookups. A filtered
 * volume texture does the same blend in fixed function hardware, so a lookup
 * is one fetch — and because the texture has four channels, one fetch is four
 * independent fields, which is what the material edges and the ripple need.
 *
 * That is where the budget for the sun's shadows came from
 * (`docs/specs/rendering.md`, "What a fragment costs").
 *
 * The volume repeats every `NOISE_SIZE` lattice cells. No mipmaps: every caller
 * already fades its fine octaves out with distance.
 *
 * Like `scale.ts`, this imports nothing of the renderer's, so that anything may
 * import it.
 */

import * as THREE from "three";

/** Lattice cells per side. 64^3 x 4 bytes is one megabyte, uploaded once. */
const NOISE_SIZE = 64;

function createVolume(): THREE.Data3DTexture {
  const data = new Uint8Array(NOISE_SIZE ** 3 * 4);
  // xorshift32, seeded: the same world has the same grain on every machine.
  let s = 0x1d872b41;
  const words = new Uint32Array(data.buffer);
  for (let i = 0; i < words.length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    words[i] = s >>> 0;
  }
  const t = new THREE.Data3DTexture(data, NOISE_SIZE, NOISE_SIZE, NOISE_SIZE);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** The uniform every material that includes `NOISE_GLSL` binds as `uNoise`. */
export const NOISE: { readonly value: THREE.Data3DTexture } = { value: createVolume() };

export const NOISE_GLSL = /* glsl */ `
  uniform highp sampler3D uNoise;
  /// Four independent value-noise fields, each 0..1, for the price of one.
  vec4 dioNoise4(vec3 x) {
    vec3 i = floor(x);
    vec3 f = x - i;
    // The hardware blends linearly; easing the fraction first makes the blend
    // smooth, so the lattice does not show as creases.
    f = f * f * (3.0 - 2.0 * f);
    return textureLod(uNoise, (i + f + 0.5) / ${NOISE_SIZE.toFixed(1)}, 0.0);
  }
  /// A turn off every axis. Octaves of one sum are turned against each other
  /// with it, or their lattices line up and the pattern shows as squares.
  const mat3 DIO_TURN = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
  float dioNoise(vec3 x) {
    return dioNoise4(x).x;
  }
`;
