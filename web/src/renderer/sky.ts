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
import { NOISE, NOISE_GLSL } from "./noise";
import type { View } from "./view";

/** Inside the camera's far plane, outside everything else. */
const RADIUS = 40;

export function createSky(view: View): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uTime: view.cloudTime, uWarning: view.warning, uNoise: NOISE },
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
      ${NOISE_GLSL}
      /**
       * Cumulus: big soft masses with ever smaller billows on them. The billows
       * are noise folded at its midpoint, which is round where it is high and
       * creased where it is low — the other way up it draws cobwebs. Each octave
       * is turned against the last, or the lattice shows as straight edges.
       */
      float bank(vec3 p) {
        p = DIO_TURN * p;
        float v = dioNoise(p) * 0.52;
        p = DIO_TURN * p * 2.07 + 7.0;
        v += dioNoise(p) * 0.27;
        p = DIO_TURN * p * 2.11 + 3.0;
        v += abs(2.0 * dioNoise(p) - 1.0) * 0.16;
        p = DIO_TURN * p * 2.13 + 5.0;
        return v + abs(2.0 * dioNoise(p) - 1.0) * 0.09;
      }
      float wisps(vec3 p) {
        p = DIO_TURN * p;
        return dioNoise(p * 21.0) * 0.045 + dioNoise(p * 47.0) * 0.025;
      }
      void main() {
        float y = normalize(vView).y;
        vec3 colour = mix(vec3(0.50, 0.70, 0.80), vec3(0.055, 0.29, 0.66), smoothstep(-0.34, 0.46, y));
        vec3 squall = mix(vec3(0.30, 0.37, 0.35), vec3(0.07, 0.13, 0.15), smoothstep(-0.34, 0.46, y));
        colour = mix(colour, squall, uWarning * 0.85);
        vec3 p = normalize(vDir) * 3.4 + vec3(uTime * 0.004, 0.0, uTime * 0.002);
        float density = bank(p) + wisps(p);
        float cover = smoothstep(0.555, 0.640, density);
        if (cover > 0.0) {
          // How much cloud stands between here and the light: the top of a bank
          // is lit and its underside is not.
          float body = smoothstep(-0.10, 0.16, bank(p + vec3(0.10, 0.16, 0.06)) + 0.035 - density);
          float thick = smoothstep(0.60, 0.80, density);
          vec3 cloud = mix(vec3(1.00, 0.97, 0.91), vec3(0.50, 0.61, 0.74), clamp(body * 0.85 + thick * 0.45, 0.0, 1.0));
          cloud = mix(cloud, vec3(0.20, 0.24, 0.24), uWarning * 0.8);
          colour = mix(colour, cloud, cover * 0.92);
        }
        gl_FragColor = vec4(colour, 1.0);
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
