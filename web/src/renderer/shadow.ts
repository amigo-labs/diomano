/**
 * The sun's shadow map: hills on valleys, trees and roofs on the ground.
 *
 * Without it nothing stood on anything. A hut and the grass under it were lit
 * by the same sun and neither knew about the other, so from the air a village
 * was a set of stickers.
 *
 * One orthographic map, fitted to the part of the ball the camera can see. That
 * part is a cap, and it shrinks as the camera comes in, so the map gets finer
 * exactly when the player looks closer.
 *
 * Read by everything through the uniforms on `View`, for the reason `view.ts`
 * gives for the sun itself. Tier 2 only: at tier 1 the pass is never drawn and
 * `dioShadow` is compiled to "lit" (`View.defines`).
 */

import * as THREE from "three";
import { BASE_RADIUS } from "./scale";
import type { View } from "./view";

/** Objects on this layer throw a shadow. They stay on layer 0 to be seen. */
export const SHADOW_LAYER = 1;

const MAP_SIZE = 2048;
/** Relief above the base radius that the map must still contain, in radii. */
const HEADROOM = 0.09;
/** How far the light's camera stands off, in radii: clear of the whole planet. */
const STANDOFF = 3;

export const SHADOW_GLSL = /* glsl */ `
#ifdef DIO_SHADOWS
  uniform highp sampler2DShadow uShadowMap;
  uniform mat4 uShadowMatrix;
  /** World size of one texel. */
  uniform float uShadowTexel;

  /**
   * 1 in the sun, 0 in shadow. 'n' pushes the lookup off the surface, which is
   * what keeps a slope from shading itself. Four taps, each filtered by the
   * comparison hardware, so sixteen texels take part.
   */
  float dioShadow(vec3 world, vec3 n) {
    vec3 p = (uShadowMatrix * vec4(world + n * uShadowTexel * 1.5, 1.0)).xyz;
    vec2 e = abs(p.xy - 0.5);
    if (max(e.x, e.y) > 0.498 || p.z >= 1.0) return 1.0;
    const float r = 0.9 / ${MAP_SIZE.toFixed(1)};
    return 0.25 * (
      textureLod(uShadowMap, p + vec3(-r, -0.4 * r, 0.0), 0.0) +
      textureLod(uShadowMap, p + vec3(0.4 * r, -r, 0.0), 0.0) +
      textureLod(uShadowMap, p + vec3(r, 0.4 * r, 0.0), 0.0) +
      textureLod(uShadowMap, p + vec3(-0.4 * r, r, 0.0), 0.0));
  }
#else
  float dioShadow(vec3 world, vec3 n) {
    return 1.0;
  }
#endif
`;

export interface SunShadow {
  /** Redraw the map if the world or the view moved. Before the scene is drawn. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, tick: number): void;
}

export function createSunShadow(view: View): SunShadow {
  const depth = new THREE.DepthTexture(MAP_SIZE, MAP_SIZE, THREE.UnsignedIntType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.minFilter = THREE.LinearFilter;
  depth.magFilter = THREE.LinearFilter;
  // The colour half is never written; one byte a texel is the least there is.
  const target = new THREE.WebGLRenderTarget(MAP_SIZE, MAP_SIZE, {
    format: THREE.RedFormat,
    depthTexture: depth,
    generateMipmaps: false,
  });

  const material = new THREE.MeshBasicMaterial({
    colorWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: 1.5,
    polygonOffsetUnits: 2,
  });
  const light = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, STANDOFF * 2);
  light.layers.set(SHADOW_LAYER);

  const centre = new THREE.Vector3();
  /** Clip space to texture space. */
  const bias = new THREE.Matrix4()
    .makeTranslation(0.5, 0.5, 0.5)
    .scale(new THREE.Vector3(0.5, 0.5, 0.5));
  const drawnFrom = new THREE.Vector3();
  const drawnSun = new THREE.Vector3();
  let drawnTick = -1;

  return {
    render(renderer, scene, tick): void {
      const eye = view.cameraPosition.value;
      const sun = view.sunDirection.value;
      // The map carries its own matrix, so one that is a frame old is still
      // right about where things are. A still picture costs no second one.
      if (
        tick === drawnTick &&
        eye.distanceToSquared(drawnFrom) < 1e-7 &&
        sun.distanceToSquared(drawnSun) < 1e-7
      ) {
        return;
      }
      drawnTick = tick;
      drawnFrom.copy(eye);
      drawnSun.copy(sun);

      // The visible cap: its rim is where the line of sight grazes the ball.
      const cos = BASE_RADIUS / Math.max(eye.length(), BASE_RADIUS * 1.05);
      const radius = Math.sqrt(1 - cos * cos) + HEADROOM;
      centre.copy(eye).setLength(BASE_RADIUS * cos);
      light.position.copy(centre).addScaledVector(sun, STANDOFF);
      // Any axis the sun is not on.
      if (Math.abs(sun.y) < 0.95) light.up.set(0, 1, 0);
      else light.up.set(1, 0, 0);
      light.lookAt(centre);
      light.left = -radius;
      light.right = radius;
      light.top = radius;
      light.bottom = -radius;
      light.updateProjectionMatrix();
      light.updateMatrixWorld();

      const before = renderer.getRenderTarget();
      scene.overrideMaterial = material;
      renderer.setRenderTarget(target);
      renderer.render(scene, light);
      renderer.setRenderTarget(before);
      scene.overrideMaterial = null;

      view.shadowMatrix.value
        .copy(bias)
        .multiply(light.projectionMatrix)
        .multiply(light.matrixWorldInverse);
      view.shadowMap.value = depth;
      view.shadowTexel.value = (2 * radius) / MAP_SIZE;
    },
  };
}
