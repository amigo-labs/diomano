/**
 * Post-processing. HANDOFF §7.3.
 *
 * Scene (multisampled, half float) → bloom, at quarter size and down → one pass
 * that adds the bloom, tone maps, grades and dithers.
 *
 * # Why not `EffectComposer`
 *
 * It was `RenderPass → UnrealBloomPass → OutputPass → SMAAPass`: sixteen
 * full-screen draws, most of them at full or half resolution, half of them
 * copying a picture from one buffer to the next. Bloom exists here for lava,
 * eyes and the glint on the sea, all of them small; a chain of small blurs is
 * the same glow. What that saved pays for real multisampling, which resolves
 * a treeline from geometry where SMAA could only guess at it from the picture
 * — and leaves the ground's grain alone, which was the reason tier 2 had left
 * FXAA in the first place.
 *
 * Tier 1 keeps FXAA: one cheap pass, no multisampled memory. It thresholds on
 * luma and wants sRGB input, so it runs last.
 */

import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import type { QualityTier } from "../main";

export interface Post {
  render(): void;
  resize(width: number, height: number): void;
}

const SAMPLES = 4;
/** Bloom levels, each half the size of the one before; the first is a quarter. */
const LEVELS = 4;

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const pass = (
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
  additive = false,
): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NoBlending,
  });

export function createPost(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  tier: QualityTier,
): Post {
  const frame = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: tier >= 2 ? SAMPLES : 0,
  });
  const levels = Array.from(
    { length: LEVELS },
    () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }),
  );
  // FXAA reads the finished picture, so tier 1 needs somewhere to put it.
  const finished = tier >= 2 ? null : new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });

  // Threshold at 1.0: the sky and the limb never reach it, lava's 1.75 core
  // clears it with margin. The weight keeps a single blazing pixel of glitter
  // from flashing a disc of light around itself.
  const bright = pass(
    /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tMap;
      uniform vec2 uTexel;
      vec4 tap(vec2 o) {
        vec3 c = min(texture2D(tMap, vUv + o * uTexel).rgb, vec3(8.0));
        float peak = max(c.r, max(c.g, c.b));
        c *= max(peak - 1.0, 0.0) / max(peak, 1e-4);
        return vec4(c, 1.0) / (1.0 + peak);
      }
      void main() {
        vec4 s = tap(vec2(-1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0));
        gl_FragColor = vec4(s.rgb / s.a, 1.0);
      }
    `,
    { tMap: { value: frame.texture }, uTexel: { value: new THREE.Vector2() } },
  );
  const down = pass(
    /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tMap;
      uniform vec2 uTexel;
      void main() {
        vec3 s = texture2D(tMap, vUv).rgb * 4.0;
        s += texture2D(tMap, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(1.0, -1.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(1.0, 1.0)).rgb;
        gl_FragColor = vec4(s / 8.0, 1.0);
      }
    `,
    { tMap: { value: null }, uTexel: { value: new THREE.Vector2() } },
  );
  const up = pass(
    /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tMap;
      uniform vec2 uTexel;
      void main() {
        vec3 s = vec3(0.0);
        s += texture2D(tMap, vUv + uTexel * vec2(-2.0, 0.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(2.0, 0.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(0.0, -2.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(0.0, 2.0)).rgb;
        s += texture2D(tMap, vUv + uTexel * vec2(-1.0, -1.0)).rgb * 2.0;
        s += texture2D(tMap, vUv + uTexel * vec2(1.0, -1.0)).rgb * 2.0;
        s += texture2D(tMap, vUv + uTexel * vec2(-1.0, 1.0)).rgb * 2.0;
        s += texture2D(tMap, vUv + uTexel * vec2(1.0, 1.0)).rgb * 2.0;
        gl_FragColor = vec4(s / 12.0, 1.0);
      }
    `,
    { tMap: { value: null }, uTexel: { value: new THREE.Vector2() } },
    true,
  );

  const grade = pass(
    /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tMap;
      uniform sampler2D tBloom;
      uniform float uBloom;
      #include <tonemapping_pars_fragment>
      void main() {
        vec3 c = texture2D(tMap, vUv).rgb + texture2D(tBloom, vUv).rgb * uBloom;
        // The corners fall off a little, so the planet is where the eye goes.
        vec2 q = vUv - 0.5;
        c *= 1.0 - smoothstep(0.18, 0.62, dot(q, q)) * 0.42;
        c = ACESFilmicToneMapping(c);
        // ACES drains colour from what it brightens; this gives it back.
        c = max(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.10), 0.0);
        c = sRGBTransferOETF(vec4(c, 1.0)).rgb;
        // Half a step of noise: eight bits are too few for a sky this smooth,
        // and without it the gradient shows its bands.
        float d = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        gl_FragColor = vec4(c + (d - 0.5) / 255.0, 1.0);
      }
    `,
    {
      tMap: { value: frame.texture },
      tBloom: { value: levels[0]?.texture ?? null },
      uBloom: { value: tier >= 2 ? 0.16 : 0.1 },
      toneMappingExposure: { value: renderer.toneMappingExposure },
    },
  );
  const fxaa = finished
    ? new THREE.ShaderMaterial({
        ...FXAAShader,
        uniforms: {
          tDiffuse: { value: finished.texture },
          resolution: { value: new THREE.Vector2() },
        },
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      })
    : null;

  const quad = new FullScreenQuad();
  const draw = (material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void => {
    quad.material = material;
    renderer.setRenderTarget(to);
    quad.render(renderer);
  };
  const from = (material: THREE.ShaderMaterial, source: THREE.WebGLRenderTarget): void => {
    material.uniforms.tMap!.value = source.texture;
    material.uniforms.uTexel!.value.set(1 / source.width, 1 / source.height);
  };

  return {
    render(): void {
      renderer.setRenderTarget(frame);
      renderer.render(scene, camera);

      // Every quad below covers its target, so a clear would be a second write.
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      from(bright, frame);
      draw(bright, levels[0]!);
      for (let i = 1; i < LEVELS; i++) {
        from(down, levels[i - 1]!);
        draw(down, levels[i]!);
      }
      for (let i = LEVELS - 1; i > 0; i--) {
        from(up, levels[i]!);
        draw(up, levels[i - 1]!);
      }
      draw(grade, finished);
      if (fxaa) draw(fxaa, null);
      renderer.autoClear = autoClear;
    },
    /** CSS pixels; the buffers are those times the renderer's pixel ratio. */
    resize(width: number, height: number): void {
      const ratio = renderer.getPixelRatio();
      const w = Math.max(Math.floor(width * ratio), 1);
      const h = Math.max(Math.floor(height * ratio), 1);
      frame.setSize(w, h);
      finished?.setSize(w, h);
      fxaa?.uniforms.resolution?.value.set(1 / w, 1 / h);
      levels.forEach((level, i) => {
        const div = 4 << i;
        level.setSize(Math.max(Math.ceil(w / div), 1), Math.max(Math.ceil(h / div), 1));
      });
    },
  };
}
