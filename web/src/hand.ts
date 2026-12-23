/**
 * The hand — the entire interface. HANDOFF §8, §4.2.
 *
 * > No HUD. The god has no body, only a hand — cursor, matter carrier and
 * > influence indicator in one.
 *
 * So there is no bar for held matter and no number for mana. The hand *visibly
 * fills and empties* as matter moves, which is the diegetic budget display §4.2
 * asks for, and it glows brighter with mana.
 *
 * # The pointer aims, a held button acts
 *
 * Raise/lower is the constant verb — roughly 90% of playtime — and it must stay
 * frictionless (§8). It used to be a left-drag, and a drag is the wrong shape
 * for it: vertical travel decided *how much* while the pointer decided *where*,
 * both at once. One terrace was 14 px and a cell is about 20 at the default
 * zoom, so three terraces smeared across two cells and a hill came out a ridge.
 *
 * Now the pointer only aims the hand and a held button does the work under it,
 * paced by the simulation's clock: the left button (or `R`) raises, the right
 * button (or `F`) lowers. A tap is exactly one terrace, a hold is a hill, and
 * moving the mouse *while* holding is the deliberate way to draw a ridge. How
 * far the pointer travels decides nothing, which was the drag's defect. The
 * magnet lives in the power menu with the other powers, so there is no
 * click-versus-hold test to get wrong — that test, comparing a residue of the
 * drag accumulator, is what once made nearly every stroke end by teleporting
 * the population.
 *
 * # The hand takes what it is dipped into
 *
 * There is no material key. An empty hand lowered over the sea comes up with
 * water, over a vent with lava, over ground with earth — the simulation decides
 * from the cell under the hand (`World::material_under`), and the fill and the
 * footprint ring show what *this* cell would give before the key is pressed. A
 * hand that holds something keeps holding it until it has put it all down: earth
 * in the hand over the sea digs the seabed, water in the hand over dry ground
 * moves nothing and the palm says so. `1` / `2` / `3` used to switch the
 * material by command; the player asked, reasonably, why the position of the
 * hand did not decide that — and nothing in the design said it should not.
 */

import * as THREE from "three";
import type { OrbitCamera } from "./camera";
import type { Keys } from "./keys";
import type { Sim } from "./main";
import { handGeometry, handSkin } from "./renderer/handModel";
import { cellDirection, pickCell } from "./renderer/planet";
import { BASE_RADIUS, HEIGHT_TO_RADIUS } from "./renderer/scale";
import { MOD, POWER, VERB } from "./verbs";

/**
 * Ticks between terrace steps while `R` or `F` is held: 15 steps a second
 * against the 30 Hz simulation.
 *
 * Fast enough that a hold reads as a continuous motion, slow enough that a
 * player who wanted two terraces does not get four. There is no press-repeat
 * delay in front of it — the first step is immediate, so a tap and the start of
 * a hold feel identical.
 */
const HOLD_TICKS = 2;

/** How many cells one unit of the hand model spans: about four from heel to tip. */
const HAND_CELLS = 2.7;
/** The most clods that hang under a full hand. */
const CLODS = 22;

export interface Target {
  face: number;
  x: number;
  y: number;
}

/** The hand fades between these eye distances, in radii, down to `FADED`. */
const FADE_NEAR = 1.4;
const FADE_FAR = 2.0;
const FADED = 0.34;

export interface Hand {
  readonly group: THREE.Group;
  /** Point the hand at a place on screen, in CSS pixels. A tap, or a gamepad's centre. */
  aim(clientX: number, clientY: number): void;
  /** Where on screen it is pointed, in CSS pixels. */
  aimPoint(): { x: number; y: number };
  /** Which way it is sculpting right now: 1 raises, -1 lowers, 0 rests. */
  working(): number;
  /** The cell currently under the hand, or `null` if it is off the planet. */
  target(): Target | null;
  /**
   * Emit this tick's sculpt step, if a key owes one. Called before `sim.tick()`,
   * so the step goes into the same tick's command buffer.
   */
  beforeTick(): void;
  /** Update the visual. `alpha` is the sub-tick interpolation factor. */
  sync(alpha: number): void;
  /** Briefly dim the palm to a dull red: the diegetic "no". */
  flash(): void;
  /**
   * Hide the hand outright, for as long as something else owns the screen.
   *
   * The radial menu opens *on* the ground the hand is working, and the palm and
   * footprint ring are the two brightest things the renderer draws — cream and
   * pale gold, scaled with the camera, so at close range they fill the middle of
   * the frame precisely where the labels go. Dimming them was not enough: the
   * menu has already snapshotted its target cell, so the hand has nothing left
   * to say until the menu closes.
   */
  setSuppressed(on: boolean): void;
  /**
   * Forget the match in progress: held keys, the pending tap and the refusal
   * flash. A restart re-initialises the world in place, and a key still down
   * across it would keep sculpting the new world from the old one's press.
   */
  reset(): void;
}

export function createHand(
  sim: Sim,
  camera: OrbitCamera,
  canvas: HTMLCanvasElement,
  player: number,
  keys: Keys,
  /**
   * Called for every command pushed from here, so the feedback tracker can
   * confirm it against the simulation's applied-verb ring — or refuse it.
   *
   * Sculpt steps report only their *first* one per keypress: the simulation
   * refuses an empty hand raise silently, and one red flash per press says so
   * where a flash every other tick would strobe.
   */
  onCast?: (verb: number) => void,
  /**
   * Whether the match is running. Every key here is inert until it is: `R`
   * pressed on the title card would otherwise queue work that fires at the
   * match's first tick.
   */
  active: () => boolean = () => true,
  /**
   * The diegetic "no", for a refusal the client can see coming without asking
   * the simulation: a held key whose hand ran empty or full mid-stroke. The
   * first step of every press still goes through `onCast` and the simulation's
   * own verdict; this is for the steps after it, which are not tracked.
   */
  onRefuse?: () => void,
): Hand {
  const group = new THREE.Group();

  // The hand itself: `renderer/handModel.ts`. It touches nothing. A god does
  // not dig: the open hand hovers behind and above the cell it works, and the
  // earth comes up to it. Drawn after everything on the ground, so that what it
  // covers shows through when it fades close in.
  const skin = handSkin();
  const palm = new THREE.Mesh(handGeometry(), skin.material);
  const palmDepth = new THREE.Mesh(palm.geometry, handSkin(skin.grip, true).material);
  palm.add(palmDepth);
  palmDepth.renderOrder = 11;
  palm.renderOrder = 12;

  // What the hand carries, as clods hanging in the air under the palm — more of
  // them the more it holds. The matter budget of §4.2, shown as matter.
  const fill = new THREE.InstancedMesh(
    clodGeometry(),
    new THREE.MeshLambertMaterial({ color: 0xc9a06a }),
    CLODS,
  );
  fill.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  fill.frustumCulled = false;
  fill.count = 0;
  // A ring on the ground showing the brush footprint, so the player knows what
  // a drag will touch before it touches it.
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.9, 1.0, 48),
    new THREE.MeshBasicMaterial({
      color: 0xffe9c0,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  // Collected pickup charges, shown as gold motes orbiting the palm. Without
  // these the free-single-use mechanic (§5.3) is entirely invisible: the sim
  // grants the charge and nothing anywhere tells the player they hold one.
  const motes: THREE.Mesh[] = [];
  const moteMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd75e,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  for (let i = 0; i < 3; i++) {
    const mote = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), moteMaterial);
    mote.visible = false;
    motes.push(mote);
    group.add(mote);
  }

  // Named for the tools: the beacons over the homes draw rings too.
  ring.name = "footprint";
  group.add(palm, fill, ring);
  // After the sea. The ring is transparent like the sea, three sorts the two by
  // distance from the *object's* origin, and the sea's is the planet's centre:
  // over water the ring was drawn first and the ocean painted over it.
  for (const part of [ring, ...motes]) part.renderOrder = 10;

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2(0, 0);
  let current: Target | null = null;

  // Mana at which the palm starts its "the big one is affordable" pulse: the
  // armageddon price from the live manifest, not a mirrored 2500. A manifest
  // that makes armageddon free (the corpus's `free_powers`) would keep the
  // glow saturated for the whole match, so the threshold then falls back to the
  // dearest power that is enabled and still costs something, and to 500 if none
  // does.
  const pulseThreshold = ((): number => {
    const armageddon = sim.e.dio_power_cost(POWER.ARMAGEDDON);
    if (armageddon > 0) return armageddon;
    let dearest = 0;
    for (const power of Object.values(POWER)) {
      if (sim.e.dio_power_enabled(power) !== 0) {
        dearest = Math.max(dearest, sim.e.dio_power_cost(power));
      }
    }
    return dearest > 0 ? dearest : 500;
  })();

  /**
   * One step owed to a keypress, so a tap shorter than a tick is never lost.
   *
   * A press at 60 fps can arrive and be released between two ticks: the held
   * check in `beforeTick` would find nothing down and the terrace the player
   * asked for would simply not happen. `+1` raises, `-1` lowers, and it is
   * consumed by the next tick that has a target.
   */
  let pendingTap = 0;
  let clodPhase = 0;
  const clod = new THREE.Object3D();
  /** Ticks until the held key may take its next step. */
  let holdCooldown = 0;
  /** Whether the current sculpt run has already sent its one tracked step. */
  let reported = false;
  /**
   * Whether the current run has hit the hand's budget — empty on a raise, full
   * on a lower — and said so. One "no" per stall, not one per step: a key held
   * against an empty hand would otherwise flash the palm fifteen times a second.
   */
  let stalled = false;
  /** `HAND_CAPACITY`, a constant of the build; read once. */
  const capacity = sim.e.dio_hand_capacity();
  /**
   * The mouse buttons as sculpt keys: left raises, right lowers. Held, like
   * `R` and `F`, and paced by the same tick — the pointer still only aims, so
   * a hold on one spot is a hill and a hold while moving is a ridge.
   */
  let mouseRaise = false;
  let mouseLower = false;
  /** `performance.now()` until which the palm shows the refusal flash. */
  let flashUntil = 0;
  /** Set while the radial menu is open; see `setSuppressed`. */
  let suppressed = false;

  const raiseHeld = (): boolean => mouseRaise || keys.held("raise");
  const lowerHeld = (): boolean => mouseLower || keys.held("lower");

  /** Whether a sculpt key or button is down, and which way it goes. */
  const sculptDirection = (): number => {
    const raise = raiseHeld();
    const lower = lowerHeld();
    // Both down cancels rather than picking one: the player is between keys.
    if (raise === lower) return 0;
    return raise ? 1 : -1;
  };

  /**
   * The radii of the highest and the lowest surface on the planet, as of the
   * tick `shellTick`: the shell every ray's contact with the ground lies in.
   */
  let shellTick = -1;
  let shellOuter = BASE_RADIUS;
  let shellInner = BASE_RADIUS;
  const refreshShell = (): void => {
    const tick = sim.e.dio_tick_count();
    if (tick === shellTick) return;
    shellTick = tick;
    let hi = 0;
    let lo = 0;
    for (let c = 0; c < sim.height.length; c++) {
      const top = (sim.height[c] ?? 0) + Math.max(sim.water[c] ?? 0, 0);
      if (top > hi) hi = top;
      if (top < lo) lo = top;
    }
    shellOuter = BASE_RADIUS + hi * HEIGHT_TO_RADIUS;
    shellInner = BASE_RADIUS + lo * HEIGHT_TO_RADIUS;
  };
  const marchPoint = new THREE.Vector3();
  /** Whether a point on the ray is at or under the surface of its cell. */
  const underground = (t: number): boolean => {
    marchPoint.copy(raycaster.ray.origin).addScaledVector(raycaster.ray.direction, t);
    const cell = pickCell(marchPoint, sim.N);
    const c = sim.idx(cell.face, cell.x, cell.y);
    const top = (sim.height[c] ?? 0) + Math.max(sim.water[c] ?? 0, 0);
    return marchPoint.length() <= BASE_RADIUS + top * HEIGHT_TO_RADIUS;
  };

  /**
   * Which cell the pointer is over: the ray's **first** contact with the
   * ground.
   *
   * It used to intersect the mean sphere and then re-intersect twice against
   * the surface radius of whatever cell that found. That fixed point is the
   * right answer only while the slope under it is small against the ray's
   * descent, and zoomed in — where the camera tilts toward the horizon and the
   * upper half of the frame meets the ground at a glancing angle — it is not:
   * relief reaches several cells' worth of radius, the pick converged onto
   * ground *behind* the hill the pointer was on, and a ray that grazed a peak
   * above the mean sphere found nothing at all. `verify-boot` caught both.
   *
   * So the ray is marched, a 25th of a cell at a time (`PICK_STEP_CELLS`),
   * through the shell between the highest and the lowest surface, and the
   * first step that lands underground is bisected down to the cell. A few
   * thousand cell lookups at worst, which is nothing next to a raycast against
   * 96 chunks of moving vertex data. A ray that clips a peak for less than a
   * step at the silhouette passes over it, and lands on what is behind if
   * anything is. At an eighth of a cell that was one pick in a few hundred.
   *
   * The original reason for picking against cells rather than the drawn mesh —
   * that raising ground would otherwise drag the cursor with it — still holds:
   * one terrace is 16 height units, 0.05 of a cell.
   */
  const updateTarget = (): void => {
    raycaster.setFromCamera(pointer, camera.camera);
    refreshShell();
    const ray = raycaster.ray;
    const outer = sphereSpan(ray, shellOuter);
    if (!outer) {
      current = null;
      return;
    }
    // A ray that reaches the lowest surface is underground there by
    // definition, so the march never needs to go further. Taken a hair inside
    // it: the intersection lands on the sphere to within rounding, and a cell
    // whose surface *is* that sphere read as just above ground there, so the
    // march stopped one ulp short and picked nothing.
    const inner = sphereSpan(ray, shellInner - 1e-4);
    const end = inner ? inner[0] : outer[1];
    const step = PICK_STEP_CELLS * (Math.PI / 2 / sim.N) * BASE_RADIUS;
    let before = outer[0];
    let hit = -1;
    for (let t = outer[0]; ; t = Math.min(t + step, end)) {
      if (underground(t)) {
        hit = t;
        break;
      }
      before = t;
      if (t >= end) break;
    }
    if (hit < 0) {
      current = null;
      return;
    }
    let above = before;
    for (let k = 0; k < 10 && hit > above; k++) {
      const mid = (above + hit) / 2;
      if (underground(mid)) hit = mid;
      else above = mid;
    }
    marchPoint.copy(ray.origin).addScaledVector(ray.direction, hit);
    current = pickCell(marchPoint, sim.N);
  };

  // The aim follows the pointer wherever it is, not only over the canvas. The
  // radial menu's backdrop covers the canvas while it is open, and the hand
  // came back from the menu aimed at the cell where it had opened, until the
  // pointer next crossed the canvas — so a key pressed right after closing it
  // acted on ground the pointer had left.
  //
  // Not a finger: a finger on the planet turns it (`touch.ts`), and the hand
  // stays where the last tap put it.
  const aim = (clientX: number, clientY: number): void => {
    pointer.x = (clientX / innerWidth) * 2 - 1;
    pointer.y = -(clientY / innerHeight) * 2 + 1;
    updateTarget();
  };
  addEventListener("pointermove", (ev) => {
    if (ev.pointerType !== "touch") aim(ev.clientX, ev.clientY);
  });
  // The sculpt keys. A press owes one step immediately — see `pendingTap` — and
  // `beforeTick` takes over for as long as the key stays down.
  const press = (direction: number): void => {
    if (!active() || suppressed) return;
    pendingTap = direction;
    holdCooldown = 0;
    reported = false;
    stalled = false;
  };
  keys.onPress("raise", () => press(1));
  keys.onPress("lower", () => press(-1));

  // The same two verbs on the mouse: left builds, right digs. The magnet moved
  // into the power menu with every other power, so neither button has a click
  // to tell apart from a hold — the test that once ended strokes by teleporting
  // the population has nothing to decide here.
  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch" || (ev.button !== 0 && ev.button !== 2)) return;
    if (ev.button === 0) mouseRaise = true;
    else mouseLower = true;
    canvas.setPointerCapture(ev.pointerId);
    press(ev.button === 0 ? 1 : -1);
  });
  // Read off `buttons` rather than off which button the event names: a release
  // that happened where the page could not see it shows up in the next move,
  // and a button never seen going up would dig until it was pressed again.
  const readButtons = (ev: PointerEvent): void => {
    const gone = ev.type === "pointercancel";
    mouseRaise = mouseRaise && !gone && (ev.buttons & 1) !== 0;
    mouseLower = mouseLower && !gone && (ev.buttons & 2) !== 0;
    if (ev.type !== "pointermove" && ev.buttons === 0 && canvas.hasPointerCapture(ev.pointerId)) {
      canvas.releasePointerCapture(ev.pointerId);
    }
  };
  canvas.addEventListener("pointermove", readButtons);
  canvas.addEventListener("pointerup", readButtons);
  canvas.addEventListener("pointercancel", readButtons);

  // A tap owed at the moment the keyboard goes away is a tap nobody is
  // waiting for. `keys.ts` releases the held set on blur and on the tab going
  // hidden; the owed step lives here, and left alone it fired at the match's
  // next tick — minutes later, in a tab the player had just come back to, on
  // whatever cell the pointer happened to be over. Both events, because a
  // browser can hide a tab without blurring its window.
  const forgetTap = (): void => {
    pendingTap = 0;
    mouseRaise = false;
    mouseLower = false;
  };
  addEventListener("blur", forgetTap);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) forgetTap();
  });

  const position = new THREE.Vector3();
  const targetPosition = new THREE.Vector3();
  /** Scratch for the hand's basis, hoisted off the frame loop. */
  const reach = new THREE.Vector3();
  const handX = new THREE.Vector3();
  const handZ = new THREE.Vector3();
  const handBasis = new THREE.Matrix4();
  /** How closed the fingers are, 0 open to 1 fist. Eased in `sync`. */
  let grip = 0;
  /** `RingGeometry` lies in the XY plane, so its normal is +Z. Hoisted. */
  const ringNormal = new THREE.Vector3(0, 0, 1);
  /** Scratch for the mote orbit, hoisted off the frame loop. */
  const moteOffset = new THREE.Vector3();

  return {
    group,
    target: () => current,
    aim,
    aimPoint: () => ({
      x: ((pointer.x + 1) / 2) * innerWidth,
      y: ((1 - pointer.y) / 2) * innerHeight,
    }),
    working: () => (active() && !suppressed ? sculptDirection() : 0),

    beforeTick(): void {
      if (!active() || suppressed) return;
      const held = sculptDirection();
      if (holdCooldown > 0) holdCooldown -= 1;
      // Both sculpt keys down is "between keys", and it cancels a tap owed to
      // either: a player rolling from `R` onto `F` did not ask for one terrace
      // down on the way. Read off the keys themselves rather than off
      // `sculptDirection()`, which is also 0 when *neither* is held — and that
      // is exactly when a tap shorter than a tick still has to happen.
      if (raiseHeld() && lowerHeld()) pendingTap = 0;
      // The tap owed by a keypress goes first and unconditionally: it is what
      // makes a press shorter than a tick still worth one terrace.
      let step = pendingTap;
      if (step === 0) {
        if (held === 0) {
          // Nothing down and nothing owed: the run is over, however it ended.
          // Cleared here as well as on the press, because a press that landed
          // while the menu was open was never seen by `press`, and the key may
          // still be down when the menu closes.
          reported = false;
          stalled = false;
          return;
        }
        if (holdCooldown > 0) return;
        step = held;
      }
      // Under the hand, wherever the hand now is. There is no accumulator and
      // nothing banked: a key held while the pointer moves *means* a ridge, and
      // a key held still means a hill.
      if (!current) {
        // Off the planet there is nothing to sculpt. The tap is dropped rather
        // than saved for whichever cell the pointer next crosses.
        pendingTap = 0;
        return;
      }
      pendingTap = 0;
      holdCooldown = HOLD_TICKS;
      const verb = step > 0 ? VERB.RAISE : VERB.LOWER;

      // The one limit the client can see for itself: an empty hand cannot
      // build and a full one cannot dig (§4.2), for every material alike.
      // Everything else the simulation may refuse — a water hand over dry
      // ground, a cell at `HEIGHT_MAX`, lava piled a full byte deep — it alone
      // knows about, and it says so through the tracked step below.
      const amount = sim.e.dio_hand_amount(player);
      const blocked = step > 0 ? amount === 0 : amount >= capacity;

      // One tracked cast per run of steps. The simulation refuses a raise with
      // an empty hand (and a lower with a full one) without a sound of its own,
      // so the client owes the player a "no" — but a flash every second tick
      // for as long as the key is down would be a strobe, not an answer. The
      // first step is sent whatever the budget says, so the verdict is the
      // simulation's and the "no" arrives once, through the tracker; `stalled`
      // remembers that it has, so the steps below do not add a second.
      if (!reported) {
        reported = true;
        stalled = blocked;
        sim.push(player, verb, current.face, current.x, current.y, keys.modifier());
        onCast?.(verb);
        return;
      }
      // Later steps are not tracked, so a hand that runs empty or full
      // *during* a hold used to go silent: the ground stopped moving and
      // nothing said why. Now the stall is the one refusal of the run.
      if (blocked) {
        if (!stalled) {
          stalled = true;
          onRefuse?.();
        }
        return;
      }
      stalled = false;
      sim.push(player, verb, current.face, current.x, current.y, keys.modifier());
    },

    sync(alpha: number): void {
      // Re-pick every frame, not only on `pointermove`. Orbiting or zooming with
      // the pointer held still used to leave the target on the cell it had been
      // over before the planet turned, and a click then acted on that stale
      // cell. This is two sphere intersections and a projection inverse.
      updateTarget();
      // Visible whenever it is over the planet, including while orbiting. The
      // page sets `cursor: none`, so hiding the hand during a camera drag left
      // the screen with no pointer of any kind. The radial menu is the one
      // exception, and it restores the system cursor while it is open.
      group.visible = current !== null && !suppressed;
      if (!current || suppressed) return;

      const dir = cellDirection(current.face, current.x, current.y, sim.N);
      const c = sim.idx(current.face, current.x, current.y);
      const height = sim.height[c] ?? 0;
      const water = sim.water[c] ?? 0;
      const surface = BASE_RADIUS + (height + Math.max(water, 0)) * HEIGHT_TO_RADIUS;

      // The hand hovers a little above the ground it is working.
      targetPosition.copy(dir).multiplyScalar(surface + 0.035);
      // Interpolated towards, so the hand glides rather than snapping between
      // cell centres — the only place `alpha` is used, and purely cosmetic.
      position.lerp(targetPosition, 0.25 + alpha * 0.25);
      const cellScale = (Math.PI * 0.5 * BASE_RADIUS) / sim.N;
      const size = cellScale * HAND_CELLS;
      palm.scale.setScalar(size);

      // Close in, the hand is bigger on screen than what it is working on.
      const away = (camera.camera.position.length() - FADE_NEAR) / (FADE_FAR - FADE_NEAR);
      const seen = Math.min(Math.max(away, 0), 1);
      skin.material.opacity = FADED + (1 - FADED) * seen * seen * (3 - 2 * seen);

      // Which way the hand points.
      //
      // A sphere needed no answer to this; a hand does, and "along the surface
      // normal" is only two thirds of one. The fingers reach *away from the
      // viewer*, so the hand is always seen from the back and never from the
      // fingertips — which is the one angle at which a hand reads as a hand
      // rather than as a cluster of boxes.
      //
      // Built as an explicit basis rather than a `setFromUnitVectors` plus a
      // corrective spin: local +Y is the surface normal, local -Z is the view
      // direction flattened into the tangent plane, and local X completes a
      // right-handed set. Degenerate only where the view ray is exactly the
      // normal — looking straight down the hand's own axis — and there the
      // fallback keeps the previous heading rather than snapping.
      reach.copy(position).sub(camera.camera.position);
      reach.addScaledVector(dir, -reach.dot(dir)).normalize();
      if (reach.lengthSq() > 0.25) {
        handZ.copy(reach).negate();
        handX.crossVectors(dir, handZ).normalize();
        handBasis.makeBasis(handX, dir, handZ);
        palm.quaternion.setFromRotationMatrix(handBasis);
      }
      // Above the ring and towards the viewer, so the fingers end over the cell
      // instead of the hand covering it.
      palm.position
        .copy(position)
        .addScaledVector(dir, size * 0.62)
        .addScaledVector(handZ, size * 0.5);

      // How full the hand is, straight from the simulation. This is the matter
      // budget of pillar 4, shown as a volume rather than as a number — and now
      // it is held *in the palm*, which is where a hand holds things.
      const amount = sim.e.dio_hand_amount(player);
      const carried = amount / capacity;
      // The fingers bend while the hand works and open again when it stops.
      // Eased rather than set, so a drag does not snap them.
      const working = sculptDirection() !== 0;
      grip += ((working ? 1 : 0.12) - grip) * (0.18 + alpha * 0.12);
      skin.grip.value = grip;
      // What the hand holds — or, while it holds nothing, what `F` would take
      // from the cell it is over. The same rule the simulation applies on the
      // press, read from the simulation, so the preview cannot disagree with
      // the pickup.
      const material =
        amount > 0
          ? sim.e.dio_hand_material(player)
          : sim.e.dio_material_under(current.face, current.x, current.y);
      const materialColour = material === 1 ? 0x4fa8d8 : material === 2 ? 0xff6a2a : 0xc9a06a;
      const mat = fill.material as THREE.MeshLambertMaterial;
      mat.color.setHex(material === 0 ? 0x7a5232 : materialColour);
      // And on the footprint ring, which is the only place it can be read with
      // an *empty* hand: there are no clods to colour then. Over the sea the ring turns blue before anything is
      // pressed — that is how the player learns the hand is a pipette.
      (ring.material as THREE.MeshBasicMaterial).color.setHex(materialColour);

      // Mana as a glow on the palm: more mana, brighter hand. Diegetic, and it
      // reads peripherally without ever being a number (§8). The sqrt curve is
      // anchored to the cost tiers — the old linear /800 saturated at 8% of
      // the mana range, so "can afford an earthquake" and "can afford
      // armageddon" looked identical. Above the armageddon price the palm
      // pulses gently: the big one is affordable, still without a number.
      const now = performance.now();
      const mana = sim.e.dio_mana(player);
      const glow = Math.min(Math.sqrt(mana / pulseThreshold), 1);
      const pulse = mana >= pulseThreshold ? Math.sin(now / 240) * 0.06 : 0;
      if (now < flashUntil) {
        // The refusal: a dull red dip, unmistakably "no" without a toast.
        skin.material.color.setHex(0xd8513a);
        skin.material.emissive.setHex(0x5a1408);
      } else {
        skin.material.color.setHex(0xffffff);
        skin.material.emissive.setHex(0x000000);
      }
      // The mana runs in the cracks of the hand.
      skin.glow.value = glow * glow * 1.5 + pulse * 4;

      // The clods: a loose column between the ground and the palm. They drift
      // up while the hand digs and down while it pours.
      const count = amount > 0 ? Math.max(2, Math.round(Math.sqrt(carried) * CLODS)) : 0;
      fill.count = count;
      clodPhase += (working ? sculptDirection() * -0.03 : 0.002) * (1 + alpha);
      for (let i = 0; i < count; i++) {
        const u = (((i * 0.618 + clodPhase) % 1) + 1) % 1;
        const turn = i * 2.4 + now / 2600;
        const reachOut = size * (0.1 + 0.24 * u * (0.5 + (((i * 7) % 5) / 5) * 0.8));
        // Small where they come and go, so none of them pops.
        const s = size * 0.075 * (0.6 + ((i * 3) % 4) * 0.2) * Math.min(1, 6 * u, 6 * (1 - u));
        clod.position
          .copy(position)
          .addScaledVector(dir, size * (0.02 + 0.5 * u))
          .addScaledVector(handX, Math.cos(turn) * reachOut)
          .addScaledVector(handZ, Math.sin(turn) * reachOut + size * 0.1);
        clod.quaternion.copy(palm.quaternion);
        clod.rotateY(turn * 1.7);
        clod.rotateX(Math.sin(turn + i) * 0.5);
        clod.scale.setScalar(Math.max(s, 1e-6));
        clod.updateMatrix();
        fill.setMatrixAt(i, clod.matrix);
      }
      fill.instanceMatrix.needsUpdate = true;

      // Collected pickup charges orbit the palm.
      let charges = 0;
      for (let p = 0; p < 8; p++) charges += sim.e.dio_free_uses(player, p);
      for (let i = 0; i < motes.length; i++) {
        const mote = motes[i];
        if (!mote) continue;
        mote.visible = i < charges;
        if (!mote.visible) continue;
        const phase = now / 800 + (i * Math.PI * 2) / 3;
        mote.scale.setScalar(cellScale * 0.25);
        moteOffset
          .set(Math.cos(phase), Math.sin(phase * 0.7), Math.sin(phase))
          .normalize()
          .multiplyScalar(cellScale * 2.2);
        mote.position
          .copy(position)
          .addScaledVector(dir, Math.sin(phase * 2.7) * cellScale * 0.4)
          .add(moteOffset);
      }

      // Footprint ring, lying flat on the surface. The radius mirrors
      // `brush_radius` in world.rs exactly: thrown widens the base to 2, and
      // extreme (+3) wins over increased (+1) rather than stacking.
      ring.position.copy(dir).multiplyScalar(surface + 0.002);
      ring.quaternion.setFromUnitVectors(ringNormal, dir);
      const modifier = keys.modifier();
      const radius =
        (modifier & MOD.THROWN ? 2 : 1) +
        (modifier & MOD.EXTREME ? 3 : modifier & MOD.INCREASED ? 1 : 0);
      // The ring geometry has unit outer radius, so its scale *is* the
      // footprint's radius in world units: `radius` whole cells past the centre
      // cell plus half of that cell — the disc `effects.ts` scatters its
      // particles over. A stray factor of two used to draw it twice as wide as
      // the ground the brush actually touched.
      ring.scale.setScalar(cellScale * (radius + 0.5));
    },

    flash(): void {
      flashUntil = performance.now() + 180;
    },

    setSuppressed(on: boolean): void {
      suppressed = on;
      if (on) {
        group.visible = false;
        // A tap that raced the menu opening must not fire the moment it
        // closes, on whatever the pointer is over by then.
        pendingTap = 0;
      }
    },

    reset(): void {
      // Including the keys themselves: a key still down across a restart would
      // otherwise keep sculpting the new world on the old world's press, with
      // no keypress of its own to have started it.
      keys.release();
      pendingTap = 0;
      holdCooldown = 0;
      reported = false;
      stalled = false;
      mouseRaise = false;
      mouseLower = false;
      flashUntil = 0;
    },
  };
}

/**
 * The hand's ray-march step, in cells. `verify-boot` marches the same ray at a
 * fiftieth of a cell and accepts another answer only where the ray clips the
 * ground for less than this step.
 */
export const PICK_STEP_CELLS = 0.04;

/**
 * Where a ray is inside a sphere about the origin, as `[enter, exit]` distances
 * along it, clamped to start at the ray's origin; `null` if it never is.
 */
function sphereSpan(ray: THREE.Ray, radius: number): [number, number] | null {
  const o = ray.origin;
  const d = ray.direction;
  const b = 2 * o.dot(d);
  const c = o.dot(o) - radius * radius;
  const disc = b * b - 4 * c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const exit = (-b + root) / 2;
  if (exit < 0) return null;
  return [Math.max((-b - root) / 2, 0), exit];
}

/** A clod of earth: a cube knocked out of true. */
function clodGeometry(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1.5, 1.1, 1.3, 2, 2, 2).toNonIndexed();
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    // By position, not by index: shared corners have to move together.
    const n = Math.sin(p.getX(i) * 12.9 + p.getY(i) * 78.2 + p.getZ(i) * 37.7) * 0.16;
    p.setXYZ(i, p.getX(i) * (1 + n), p.getY(i) * (1 - n), p.getZ(i) * (1 + n * 0.7));
  }
  g.computeVertexNormals();
  return g;
}
