import * as THREE from 'three';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

/**
 * Hero
 * Playable tactical SWAT character controller powered by swat_running.glb.
 * Handles normalized scale, ground clamping, wall-sliding collision,
 * camera-relative locomotion, and smooth AnimationMixer crossfading (Idle <-> Run).
 */
export class Hero {
  /**
   * Initialize Hero with active world (SafeHouse or City).
   */
  constructor(scene, gltf, initialWorld) {
    this.scene = scene;
    this.gltf = gltf;
    this.world = initialWorld;

    // Root container positioned in world space (origin at feet Y = 0)
    this.group = new THREE.Group();
    this.group.name = 'HeroRoot';
    this.model = gltf.scene;

    // Movement & physics configuration (proportionally scaled to city streets & vehicles)
    this.targetHeight = 0.68;
    this.collisionRadius = 0.18;
    this.runSpeed = 2.45;
    this.sprintSpeed = 3.75;
    this.steerSpeed = 2.65; // Heading turn rate (rad/s) for A/D steering
    this.turnSpeed = 10.0;  // Smooth U-turn alignment rate

    // State
    this.currentSpeed = 0;
    this.isMoving = false;
    this.inVehicle = false;
    this.facingYaw = -Math.PI / 2; // Face straight down the 86m main avenue (-X)
    this._wasBackward = false;
    this._reverseTargetYaw = this.facingYaw;

    // Animation system
    this.mixer = null;
    this.actions = {
      idle: null,
      run: null
    };
    this.activeActionName = null;

    // Pre-allocated scratch objects (zero per-frame allocations)
    this._moveDir = new THREE.Vector3();
    this._moveDelta = new THREE.Vector3();

    this.init();
  }

  init() {
    // 1. Measure rest-pose height and normalize character scale to 1.82m
    this.model.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(this.model);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);

    const normalizedScale = rawSize.y > 0 ? this.targetHeight / rawSize.y : 1.0;
    this.model.scale.setScalar(normalizedScale);

    // Keep feet flush at local Y = 0
    this.model.position.set(0, 0, 0);

    // 2. Configure shadows & prevent skinned mesh culling glitches near camera
    let meshCount = 0;
    this.model.traverse((child) => {
      if (child.isMesh) {
        meshCount++;
        child.castShadow = true;
        child.receiveShadow = true;
        child.frustumCulled = false;

        if (child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((mat) => {
            mat.depthWrite = true;
            mat.needsUpdate = true;
          });
        }
      }
    });

    this.group.add(this.model);

    // Subtle grounded contact shadow so boots never appear floating indoors or in shade
    const contactShadow = createContactShadowMesh(0.38, 0.38, 0.62);
    this.group.add(contactShadow);

    // 3. Position hero at initial world spawn
    const spawnPoint = this.world.getSpawnPoint
      ? this.world.getSpawnPoint()
      : this.world.getStreetSpawnPoint();
    if (this.world.spawnYaw !== undefined) {
      this.facingYaw = this.world.spawnYaw;
    }
    this.group.position.copy(spawnPoint);
    this.group.rotation.y = this.facingYaw;
    this.scene.add(this.group);

    // 4. Setup AnimationMixer with native Run clip + tactical standing Idle clip
    this.setupAnimations();

    console.log('[Hero] SWAT running model mounted:', {
      meshes: meshCount,
      normalizedScale: normalizedScale.toFixed(4),
      spawn: [spawnPoint.x.toFixed(2), spawnPoint.y.toFixed(2), spawnPoint.z.toFixed(2)],
      clips: Object.keys(this.actions)
    });
  }

  /**
   * Initialize AnimationMixer, map native mixamo running clip,
   * and build a natural tactical Idle clip using the skeleton's bones.
   */
  setupAnimations() {
    this.mixer = new THREE.AnimationMixer(this.model);

    const clips = this.gltf.animations || [];
    const runClip = clips[0];
    if (!runClip) {
      console.warn('[Hero] No animations found in swat_running.glb.');
      return;
    }

    // Native running animation
    const runAction = this.mixer.clipAction(runClip);
    runAction.setLoop(THREE.LoopRepeat, Infinity);
    runAction.enabled = true;
    this.actions.run = runAction;

    // Build tactical Idle clip matching skeleton bones and relaxed hand curl
    const idleClip = this.createTacticalIdleClip(runClip);
    const idleAction = this.mixer.clipAction(idleClip);
    idleAction.setLoop(THREE.LoopRepeat, Infinity);
    idleAction.enabled = true;
    this.actions.idle = idleAction;

    // Start in Idle state cleanly (evaluated immediately so no frame-1 T-pose)
    this.actions.idle.play();
    this.activeActionName = 'idle';
    this.mixer.update(0);
  }

  /**
   * Create a natural standing tactical breathing AnimationClip for the SWAT Mixamo rig.
   * Preserves relaxed finger curls from the source animation and eliminates T-pose rest angles.
   * @param {THREE.AnimationClip} sourceClip
   * @returns {THREE.AnimationClip}
   */
  createTacticalIdleClip(sourceClip) {
    const duration = 2.6;
    const times2 = [0, duration];
    const times3 = [0, duration * 0.5, duration];
    const tracks = [];

    // Copy relaxed hand/finger/face quaternions from frame 0 of the source clip
    for (const srcTrack of sourceClip.tracks) {
      if (
        (srcTrack.name.includes('Hand') || srcTrack.name.includes('Eye') || srcTrack.name.includes('Jaw')) &&
        srcTrack.name.endsWith('.quaternion')
      ) {
        const q0 = srcTrack.values.slice(0, 4);
        tracks.push(
          new THREE.QuaternionKeyframeTrack(srcTrack.name, times2, [...q0, ...q0])
        );
      }
    }

    const addQuatTrack = (boneName, eulers) => {
      const values = [];
      const q = new THREE.Quaternion();
      for (const e of eulers) {
        q.setFromEuler(e);
        values.push(q.x, q.y, q.z, q.w);
      }
      const times = eulers.length === 3 ? times3 : times2;
      tracks.push(new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values));
    };

    // Subtle grounded hips bob + slight alert turn
    tracks.push(
      new THREE.VectorKeyframeTrack('swatHips_01.position', times3, [
        0, 96.1, 0,
        0, 96.5, 0,
        0, 96.1, 0
      ])
    );
    addQuatTrack('swatHips_01', [
      new THREE.Euler(0.02, -0.08, 0),
      new THREE.Euler(0.03, -0.06, 0),
      new THREE.Euler(0.02, -0.08, 0)
    ]);

    // Gentle spine breathing cycle
    addQuatTrack('swatSpine_02', [
      new THREE.Euler(0.04, 0.03, 0),
      new THREE.Euler(0.02, 0.03, 0),
      new THREE.Euler(0.04, 0.03, 0)
    ]);
    addQuatTrack('swatSpine1_03', [
      new THREE.Euler(0.03, 0.02, 0),
      new THREE.Euler(0.005, 0.02, 0),
      new THREE.Euler(0.03, 0.02, 0)
    ]);
    addQuatTrack('swatSpine2_04', [
      new THREE.Euler(0.02, 0.02, 0),
      new THREE.Euler(-0.01, 0.02, 0),
      new THREE.Euler(0.02, 0.02, 0)
    ]);

    // Neck & head looking level straight ahead
    addQuatTrack('swatNeck_05', [
      new THREE.Euler(-0.02, 0.03, 0),
      new THREE.Euler(0.0, 0.02, 0),
      new THREE.Euler(-0.02, 0.03, 0)
    ]);
    addQuatTrack('swatHead_07', [
      new THREE.Euler(-0.03, 0.05, 0),
      new THREE.Euler(-0.01, 0.03, 0),
      new THREE.Euler(-0.03, 0.05, 0)
    ]);

    // Relaxed shoulders & arms down from T-pose with slight tactical elbow bend
    addQuatTrack('swatLeftShoulder_012', [
      new THREE.Euler(0, 0, -0.08),
      new THREE.Euler(0, 0, -0.06),
      new THREE.Euler(0, 0, -0.08)
    ]);
    addQuatTrack('swatRightShoulder_036', [
      new THREE.Euler(0, 0, 0.08),
      new THREE.Euler(0, 0, 0.06),
      new THREE.Euler(0, 0, 0.08)
    ]);

    addQuatTrack('swatLeftArm_013', [
      new THREE.Euler(0.08, 0.14, -1.29),
      new THREE.Euler(0.10, 0.14, -1.26),
      new THREE.Euler(0.08, 0.14, -1.29)
    ]);
    addQuatTrack('swatRightArm_037', [
      new THREE.Euler(0.08, -0.14, 1.29),
      new THREE.Euler(0.10, -0.14, 1.26),
      new THREE.Euler(0.08, -0.14, 1.29)
    ]);

    addQuatTrack('swatLeftForeArm_014', [
      new THREE.Euler(0, -0.44, 0),
      new THREE.Euler(0, -0.40, 0),
      new THREE.Euler(0, -0.44, 0)
    ]);
    addQuatTrack('swatRightForeArm_038', [
      new THREE.Euler(0, 0.44, 0),
      new THREE.Euler(0, 0.40, 0),
      new THREE.Euler(0, 0.44, 0)
    ]);

    // Planted legs in relaxed athletic stance
    addQuatTrack('swatLeftUpLeg_059', [
      new THREE.Euler(-0.06, 0.05, 0.03),
      new THREE.Euler(-0.06, 0.05, 0.03)
    ]);
    addQuatTrack('swatLeftLeg_060', [
      new THREE.Euler(0.08, 0, 0),
      new THREE.Euler(0.08, 0, 0)
    ]);
    addQuatTrack('swatLeftFoot_061', [
      new THREE.Euler(-0.02, 0, 0),
      new THREE.Euler(-0.02, 0, 0)
    ]);

    addQuatTrack('swatRightUpLeg_064', [
      new THREE.Euler(-0.02, -0.05, -0.03),
      new THREE.Euler(-0.02, -0.05, -0.03)
    ]);
    addQuatTrack('swatRightLeg_065', [
      new THREE.Euler(0.05, 0, 0),
      new THREE.Euler(0.05, 0, 0)
    ]);
    addQuatTrack('swatRightFoot_066', [
      new THREE.Euler(-0.03, 0, 0),
      new THREE.Euler(-0.03, 0, 0)
    ]);

    return new THREE.AnimationClip('Idle', duration, tracks);
  }

  /**
   * Crossfade cleanly between animation states ('idle' | 'run').
   * @param {'idle'|'run'} targetName
   * @param {number} [fadeDuration=0.16]
   */
  transitionTo(targetName, fadeDuration = 0.16) {
    if (this.activeActionName === targetName) return;
    const nextAction = this.actions[targetName];
    const prevAction = this.actions[this.activeActionName];
    if (!nextAction) return;

    nextAction.reset();
    nextAction.setEffectiveWeight(1);
    nextAction.play();

    if (prevAction && prevAction !== nextAction) {
      prevAction.crossFadeTo(nextAction, fadeDuration, true);
    }

    this.activeActionName = targetName;
  }

  /**
   * Switch active world collision/ground provider (SafeHouse <-> City) and place hero cleanly.
   * @param {object} world
   * @param {THREE.Vector3} spawnPos
   * @param {number} yaw
   */
  setWorld(world, spawnPos, yaw) {
    this.world = world;
    this.currentSpeed = 0;
    this.isMoving = false;
    this.facingYaw = yaw;
    this._wasBackward = false;
    this.group.position.copy(spawnPos);
    this.group.rotation.y = yaw;
    this.transitionTo('idle', 0.05);
    if (this.mixer) this.mixer.update(0);
  }

  /**
   * Toggle hero visibility & movement lock when entering or exiting a vehicle.
   * @param {boolean} inVehicle
   */
  setInVehicle(inVehicle) {
    this.inVehicle = inVehicle;
    this.group.visible = !inVehicle;
    this.isMoving = false;
    this.currentSpeed = 0;
    if (!inVehicle) {
      this.transitionTo('idle', 0.05);
    }
  }

  /**
   * Place hero cleanly next to exited vehicle and restore foot control.
   */
  exitVehicleAt(x, y, z, yaw) {
    this.group.position.set(x, y, z);
    this.facingYaw = yaw;
    this.group.rotation.y = yaw;
    this.setInVehicle(false);
    if (this.mixer) this.mixer.update(0);
  }

  /**
   * Per-frame hero update: heading-based running & turning (WASD + Shift),
   * wall-sliding & vehicle collision, ground elevation clamping, and animation blending.
   * @param {number} dt - Clamped frame delta in seconds
   * @param {import('../core/InputManager.js').InputManager} input
   * @param {import('../world/CarManager.js').CarManager|null} [carManager]
   */
  /**
   * First-person WASD locomotion (W/S forward/back, A/D strafe) aligned to camera yaw.
   */
  updateFirstPerson(dt, input, cameraYaw, carManager = null, helicopterManager = null, planeManager = null) {
    if (this.inVehicle) return;

    this.facingYaw = cameraYaw;
    this.group.rotation.y = this.facingYaw;

    const moveInput = input.getMovementInput();
    const fwdAxis = (moveInput.forward ? 1 : 0) - (moveInput.backward ? 1 : 0);
    const strafeAxis = (moveInput.left ? 1 : 0) - (moveInput.right ? 1 : 0);

    if (fwdAxis !== 0 || strafeAxis !== 0) {
      const sinY = Math.sin(this.facingYaw);
      const cosY = Math.cos(this.facingYaw);
      const dirX = sinY * fwdAxis + cosY * strafeAxis;
      const dirZ = cosY * fwdAxis - sinY * strafeAxis;
      const len = Math.hypot(dirX, dirZ) || 1;
      this._moveDir.set(dirX / len, 0, dirZ / len);

      const targetSpeed = moveInput.sprint ? this.sprintSpeed : this.runSpeed;
      this.currentSpeed = THREE.MathUtils.lerp(this.currentSpeed, targetSpeed, 1 - Math.exp(-14 * dt));

      this._moveDelta.copy(this._moveDir).multiplyScalar(this.currentSpeed * dt);
      this.world.resolveHorizontalCollision(this.group.position, this._moveDelta, this.collisionRadius);
      this.group.position.x += this._moveDelta.x;
      this.group.position.z += this._moveDelta.z;

      if (carManager) {
        carManager.resolveCarCollisions(this.group.position, this.collisionRadius);
      }
      if (helicopterManager) {
        helicopterManager.resolveCollisions(this.group.position, this.collisionRadius);
      }
      if (planeManager) {
        planeManager.resolveCollisions(this.group.position, this.collisionRadius);
      }

      const groundY = this.world.getGroundHeight(
        this.group.position.x,
        this.group.position.z,
        this.group.position.y + 0.85
      );
      if (groundY !== null) {
        this.group.position.y = THREE.MathUtils.lerp(this.group.position.y, groundY, 1 - Math.exp(-18 * dt));
      }
      this.isMoving = true;
    } else {
      this.currentSpeed *= Math.exp(-16 * dt);
      if (this.currentSpeed < 0.05) this.currentSpeed = 0;
      this.isMoving = false;
    }
  }

  update(dt, input, carManager = null, helicopterManager = null, planeManager = null, cameraYaw = 0, useCameraHeading = false) {
    if (this.inVehicle) return;

    const moveInput = input.getMovementInput();
    const fwdAxis = (moveInput.forward ? 1 : 0) - (moveInput.backward ? 1 : 0);
    const steerAxis = (moveInput.left ? 1 : 0) - (moveInput.right ? 1 : 0);
    const hasInput = fwdAxis !== 0 || steerAxis !== 0;

    if (hasInput) {
      if (useCameraHeading && fwdAxis !== 0 && steerAxis === 0) {
        // Mobile camera-steered locomotion: Hero runs in exact direction camera faces (or opposite on Back)
        this._wasBackward = false;
        const targetYaw = fwdAxis > 0 ? cameraYaw : cameraYaw + Math.PI;
        const angleDiff = Math.atan2(
          Math.sin(targetYaw - this.facingYaw),
          Math.cos(targetYaw - this.facingYaw)
        );
        this.facingYaw += angleDiff * (1 - Math.exp(-22 * dt));
        this.facingYaw = Math.atan2(Math.sin(this.facingYaw), Math.cos(this.facingYaw));
        this.group.rotation.y = this.facingYaw;
        this._moveDir.set(Math.sin(cameraYaw) * fwdAxis, 0, Math.cos(cameraYaw) * fwdAxis);
      } else {
        // Desktop WASD tank-steer: S U-turns relative to heading, A/D turns left/right
        if (moveInput.backward && !moveInput.forward) {
          if (!this._wasBackward) {
            this._reverseTargetYaw = this.facingYaw + Math.PI;
            this._wasBackward = true;
          }
          if (steerAxis !== 0) {
            this._reverseTargetYaw += steerAxis * this.steerSpeed * dt;
          }
          const angleDiff = Math.atan2(
            Math.sin(this._reverseTargetYaw - this.facingYaw),
            Math.cos(this._reverseTargetYaw - this.facingYaw)
          );
          this.facingYaw += angleDiff * (1 - Math.exp(-this.turnSpeed * dt));
        } else {
          this._wasBackward = false;
          if (steerAxis !== 0) {
            this.facingYaw += steerAxis * this.steerSpeed * dt;
          }
        }

        this.facingYaw = Math.atan2(Math.sin(this.facingYaw), Math.cos(this.facingYaw));
        this.group.rotation.y = this.facingYaw;
        this._moveDir.set(Math.sin(this.facingYaw), 0, Math.cos(this.facingYaw));
      }

      const targetSpeed = moveInput.sprint ? this.sprintSpeed : this.runSpeed;
      const accelLerp = 1 - Math.exp(-14 * dt);
      this.currentSpeed = THREE.MathUtils.lerp(this.currentSpeed, targetSpeed, accelLerp);

      // Horizontal displacement + wall-sliding collision against active world
      this._moveDelta.copy(this._moveDir).multiplyScalar(this.currentSpeed * dt);
      this.world.resolveHorizontalCollision(this.group.position, this._moveDelta, this.collisionRadius);

      this.group.position.x += this._moveDelta.x;
      this.group.position.z += this._moveDelta.z;

      if (carManager) {
        carManager.resolveCarCollisions(this.group.position, this.collisionRadius);
      }
      if (helicopterManager) {
        helicopterManager.resolveCollisions(this.group.position, this.collisionRadius);
      }
      if (planeManager) {
        planeManager.resolveCollisions(this.group.position, this.collisionRadius);
      }

      // Ground height follow
      const groundY = this.world.getGroundHeight(
        this.group.position.x,
        this.group.position.z,
        this.group.position.y + 0.85
      );
      if (groundY !== null) {
        const yLerp = 1 - Math.exp(-18 * dt);
        this.group.position.y = THREE.MathUtils.lerp(this.group.position.y, groundY, yLerp);
      }

      // Trigger & sync Run animation speed
      this.transitionTo('run', 0.14);
      if (this.actions.run) {
        this.actions.run.timeScale = moveInput.sprint ? 1.42 : 1.0;
      }
      this.isMoving = true;
    } else {
      this._wasBackward = false;

      // Decelerate smoothly to rest
      this.currentSpeed *= Math.exp(-16 * dt);
      if (this.currentSpeed < 0.05) this.currentSpeed = 0;

      this.transitionTo('idle', 0.22);
      this.isMoving = false;
    }

    if (this.mixer) {
      this.mixer.update(dt);
    }
  }

  /**
   * Current world position of the hero.
   * @returns {THREE.Vector3}
   */
  getPosition() {
    return this.group.position;
  }

  /**
   * Release hero animation mixer and scene nodes.
   */
  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.model);
    }
    this.scene.remove(this.group);
  }
}
