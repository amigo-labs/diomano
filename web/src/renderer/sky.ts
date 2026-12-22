/**
 * The sky behind the planet: a bright day with weather in it.
 *
 * It used to be nine hundred stars on black. The world's story is a warm small
 * planet with something waiting in its water (`docs/specs/world.md`), and that
 * only works in daylight: what is dark is in the sea, not around it. It is also
 * simply easier to read — a lit coast against blue, not against nothing.
 *
 * The gradient runs up the *screen* rather than up any axis of the world. The
 * camera orbits a ball, so there is no world direction that is always "up", and
 * a horizon that tilted while the player turned the planet would say the sky
 * had fallen over. The clouds are fixed in the world, so turning still moves
 * them past, which is what makes the turning readable.
 *
 * The tide telegraph (§5.5) lives here too: as the wave nears the blue goes the
 * green-grey of a squall, the whole background at once, so nobody has to be
 * looking at the right coast.
 */

import * as THREE from "three";
import { CLOUD_NOISE_GLSL } from "./atmosphere";
import type { View } from "./view";

/** Inside the camera's far plane, outside everything else. */
const RADIUS = 40;

export function createSky(view: View): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uTime: view.cloudTime, uWarning: view.warning },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      varying vec3 vView;
      void main() {
        vDir = position;
        vView = mat3(viewMatrix) * position;
        // The camera's rotation only: a sky has no parallax.
        gl_Position = projectionMatrix * vec4(vView, 1.0);
        // On the far plane, so everything solid is in front of it.
        gl_Position.z = gl_Position.w * 0.99999;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vDir;
      varying vec3 vView;
      uniform float uTime;
      uniform float uWarning;
      ${CLOUD_NOISE_GLSL}
      float bank(vec3 p) {
        return dioNoise(p) * 0.5 + dioNoise(p * 2.1 + 7.0) * 0.27
             + dioNoise(p * 4.3 + 3.0) * 0.15 + dioNoise(p * 8.9) * 0.08;
      }
      void main() {
        float y = normalize(vView).y;
        vec3 colour = mix(vec3(0.50, 0.70, 0.80), vec3(0.055, 0.29, 0.66), smoothstep(-0.34, 0.46, y));
        vec3 squall = mix(vec3(0.30, 0.37, 0.35), vec3(0.07, 0.13, 0.15), smoothstep(-0.34, 0.46, y));
        colour = mix(colour, squall, uWarning * 0.85);
        vec3 p = normalize(vDir) * 3.4 + vec3(uTime * 0.004, 0.0, uTime * 0.002);
        float cover = smoothstep(0.52, 0.72, bank(p));
        // A second sample a little way up the screen's own light: the top of a
        // bank is lit and its underside is not.
        float body = smoothstep(0.46, 0.86, bank(p + vec3(0.10, 0.16, 0.06)));
        vec3 cloud = mix(vec3(0.95, 0.94, 0.90), vec3(0.52, 0.62, 0.72), body);
        cloud = mix(cloud, vec3(0.20, 0.24, 0.24), uWarning * 0.8);
        gl_FragColor = vec4(mix(colour, cloud, cover * 0.85), 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(RADIUS, 32, 16), material);
  mesh.name = "sky";
  // After everything solid and before everything transparent: the depth test
  // then throws away the half of it the planet covers, noise and all. Never
  // culled: it follows the camera's rotation in its own vertex shader, so its
  // bounds mean nothing.
  mesh.renderOrder = 100;
  mesh.frustumCulled = false;
  return mesh;
}
