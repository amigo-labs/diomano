/**
 * A column of light over each god's home, in that god's colour.
 *
 * The planet is round and the peoples are a few pixels tall from orbit, so
 * people new to the game could not say which island was theirs. The home core
 * is the one place that never moves; this marks it from any distance: the
 * column from the side, the ring on the ground from straight above, where a
 * column is seen end-on.
 */

import * as THREE from "three";
import type { Sim } from "../main";
import { SETTLEMENT_TEAM, teamColour } from "./palette";
import { cellDirection } from "./planet";
import { BASE_RADIUS, HEIGHT_TO_RADIUS } from "./scale";

const HEIGHT = 0.34;

export interface Beacons {
  readonly group: THREE.Group;
  /** Find the two home cores again. Called on the first tick of every match. */
  reset(): void;
  sync(): void;
}

const VERTEX = /* glsl */ `
  varying float vUp;
  void main() {
    vUp = uv.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform vec3 uColour;
  uniform float uGain;
  varying float vUp;
  void main() {
    float fade = (1.0 - vUp) * (1.0 - vUp);
    gl_FragColor = vec4(uColour * fade * uGain, 1.0);
  }
`;

export function createBeacons(sim: Sim): Beacons {
  const group = new THREE.Group();
  const cell = (Math.PI * 0.5 * BASE_RADIUS) / sim.N;
  const geometry = new THREE.CylinderGeometry(cell * 0.3, cell * 0.55, HEIGHT, 12, 1, true);
  geometry.translate(0, HEIGHT / 2, 0);
  const ringGeometry = new THREE.RingGeometry(cell * 3.2, cell * 3.38, 48);
  ringGeometry.rotateX(-Math.PI / 2);
  const up = new THREE.Vector3(0, 1, 0);
  const homes: { face: number; x: number; y: number }[] = [];
  const beams = [0, 1].map((owner) => {
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        uColour: { value: new THREE.Color(...teamColour(SETTLEMENT_TEAM, owner)) },
        uGain: { value: 0.3 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(geometry, material);
    beam.renderOrder = 5;
    const ring = new THREE.Mesh(
      ringGeometry,
      new THREE.MeshBasicMaterial({
        color: material.uniforms.uColour!.value as THREE.Color,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    // Clear of the ground: a terrace is a twentieth of a cell.
    ring.position.y = cell * 0.35;
    ring.renderOrder = 5;
    beam.add(ring);
    group.add(beam);
    return { beam, ring };
  });

  const reset = (): void => {
    const towns = sim.settlements();
    for (const owner of [0, 1]) {
      // The simulation seeds each god's core before anything else of theirs.
      const home = towns.find((s) => s.owner === owner);
      if (home) homes[owner] = { face: home.face, x: home.x, y: home.y };
    }
  };
  reset();

  return {
    group,
    reset,
    sync(): void {
      beams.forEach(({ beam, ring }, owner) => {
        const home = homes[owner];
        beam.visible = home !== undefined;
        if (!home) return;
        const colour = beam.material.uniforms.uColour!.value as THREE.Color;
        colour.setRGB(...teamColour(SETTLEMENT_TEAM, owner));
        ring.material.color.copy(colour);
        const dir = cellDirection(home.face, home.x, home.y, sim.N);
        const ground = sim.height[sim.idx(home.face, home.x, home.y)] ?? 0;
        beam.position.copy(dir).multiplyScalar(BASE_RADIUS + ground * HEIGHT_TO_RADIUS);
        beam.quaternion.setFromUnitVectors(up, dir);
      });
    },
  };
}
