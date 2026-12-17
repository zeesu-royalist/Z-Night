import * as THREE from 'three';
import { createContactShadowMesh } from '../systems/ContactShadow.js';
// new 
const mkQ = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
const mkBasisQ = (ax, ay) => {
  const x = ax.clone().normalize(), y = ay.clone().normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  y.crossVectors(z, x).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
};
const syncNode = (n) => {
  if (!n) return;
  n.updateMatrix();
  if (n.parent) n.matrixWorld.multiplyMatrices(n.parent.matrixWorld, n.matrix);
  else n.matrixWorld.copy(n.matrix);
};

// Precomputed zero-allocation motorcycle rider poses & IK scratch workspace
const RIDER_POSES = {
  plantLUpLeg: mkQ(-0.95, 0.16, 0.34),
  plantLLeg: mkQ(0.92, 0, -0.04),
  plantLFoot: mkQ(-0.55, 0.08, 0),
  kneeOutLUpLeg: mkQ(-1.24, 0.22, 0.44),
  kneeOutLLeg: mkQ(1.36, 0, -0.08),
  kneeOutRUpLeg: mkQ(-1.24, -0.22, -0.44),
  kneeOutRLeg: mkQ(1.36, 0, 0.08),
  gripLUpLeg: mkQ(-1.38, 0.04, 0.16),
  gripRUpLeg: mkQ(-1.38, -0.04, -0.16),
  handL: mkBasisQ(new THREE.Vector3(0.20, 0.10, 0.97), new THREE.Vector3(0.04, 0.99, -0.10)),
  handR: mkBasisQ(new THREE.Vector3(0.20, -0.10, -0.97), new THREE.Vector3(-0.04, 0.99, -0.10))
};
const IK = {
  gripL: new THREE.Vector3(0.156, 0.422, 0.078),
  gripR: new THREE.Vector3(-0.156, 0.422, 0.078),
  poleL: new THREE.Vector3(0.56, -0.82, -0.35).normalize(),
  poleR: new THREE.Vector3(-0.56, -0.82, -0.35).normalize(),
  inv: new THREE.Matrix4(), mat: new THREE.Matrix4(),
  target: new THREE.Vector3(), toTarget: new THREE.Vector3(), dir: new THREE.Vector3(),
  poleProj: new THREE.Vector3(), upperDir: new THREE.Vector3(), foreDir: new THREE.Vector3(),
  fold: new THREE.Vector3(), bx: new THREE.Vector3(), by: new THREE.Vector3(), bz: new THREE.Vector3(),
  qChassis: new THREE.Quaternion(), qParent: new THREE.Quaternion(), qHand: new THREE.Quaternion(),
  euler: new THREE.Euler()
};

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
    this.oceanSystem = null;
    this.waterDepth = 0;
    this.isInWater = false;
    this.isSwimming = false;
    this.isSubmerged = false;
    this._swimBobTime = 0;
    this._settledOnLand = false;

    // Root container positioned in world space (origin at feet Y = 0)
    this.group = new THREE.Group();
    this.group.name = 'HeroRoot';
    this.model = gltf.scene;

    // Movement & physics configuration (proportionally scaled to city streets & vehicles)
    this.targetHeight = 0.68;
    this.collisionRadius = 0.26;
    this.runSpeed = 2.45;
    this.sprintSpeed = 3.75;
    this.steerSpeed = 2.65; // Heading turn rate (rad/s) for A/D steering
    this.turnSpeed = 10.0;  // Smooth U-turn alignment rate

    // State
    this.currentSpeed = 0;
    this.isMoving = false;
    this.isSprinting = false;
    this.isJumping = false;
    this.verticalVelocity = 0;
    this.jumpSpeed = 4.7;
    this.jumpGravity = 14;
    this._isGrounded = true;
    this._jumpGroundY = 0;
    this.inVehicle = false;
    this.facingYaw = -Math.PI / 2; // Face straight down the 86m main avenue (-X)
    this._wasBackward = false;
    this._reverseTargetYaw = this.facingYaw;
    this._sprintTimer = 0;
    this._sprintCooldown = 0;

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
    this._pushDelta = new THREE.Vector3();
    this._worldPos = new THREE.Vector3();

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
            mat.envMapIntensity = 1.65;
            if (mat.emissive) mat.emissive.setHex(0x161b24);
            mat.needsUpdate = true;
          });
        }
      }
    });

    this.group.add(this.model);

    // Subtle grounded contact shadow so boots never appear floating indoors or in shade
    this.contactShadow = createContactShadowMesh(0.38, 0.38, 0.62);
    this.group.add(this.contactShadow);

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

    // Build Ducati XDiavel S seated riding clip (butt in saddle pocket, hands wrapped on grips, boots on pegs)
    const rideClip = this.createBikeRideClip(runClip, 'ride', {
      hipY: 93.8,
      hipPitch: 0.16,
      spinePitch: 0.34,
      neckPitch: -0.30,
      armX: -1.15,
      armY: 0.70,
      armZ: 0.84,
      elbowY: 0.32,
      thighX: -1.36,
      thighZ: 0.23,
      kneeX: 1.28,
      ankleX: -0.20
    });
    const rideAction = this.mixer.clipAction(rideClip);
    rideAction.setLoop(THREE.LoopRepeat, Infinity);
    rideAction.enabled = true;
    this.actions.ride = rideAction;

    // Start in Idle state cleanly (evaluated immediately so no frame-1 T-pose)
    this.actions.idle.play();
    this.activeActionName = 'idle';
    this.mixer.update(0);

    // Cache rider bones & smooth state once for zero-allocation procedural kinematics
    const bone = (n) => this.model.getObjectByName(n);
    this._riderBones = {
      hips: bone('swatHips_01'), spine: bone('swatSpine_02'), spine1: bone('swatSpine1_03'),
      spine2: bone('swatSpine2_04'), neck: bone('swatNeck_05'), head: bone('swatHead_07'),
      lShoulder: bone('swatLeftShoulder_012'), lArm: bone('swatLeftArm_013'),
      lForeArm: bone('swatLeftForeArm_014'), lHand: bone('swatLeftHand_015'),
      rShoulder: bone('swatRightShoulder_036'), rArm: bone('swatRightArm_037'),
      rForeArm: bone('swatRightForeArm_038'), rHand: bone('swatRightHand_039'),
      lUpLeg: bone('swatLeftUpLeg_059'), lLeg: bone('swatLeftLeg_060'), lFoot: bone('swatLeftFoot_061'),
      rUpLeg: bone('swatRightUpLeg_064'), rLeg: bone('swatRightLeg_065')
    };
    this._riderState = { tuck: 0, lean: 0, look: 0, accel: 0, plant: 0, idleTime: 0 };
  }

  _copyFaceTracks(sourceClip, tracks, times2) {
    for (const srcTrack of sourceClip.tracks) {
      if ((srcTrack.name.includes('Eye') || srcTrack.name.includes('Jaw')) && srcTrack.name.endsWith('.quaternion')) {
        const q0 = srcTrack.values.slice(0, 4);
        tracks.push(new THREE.QuaternionKeyframeTrack(srcTrack.name, times2, [...q0, ...q0]));
      }
    }
  }

  /**
   * Create a natural standing tactical breathing AnimationClip for the SWAT Mixamo rig.
   * @param {THREE.AnimationClip} sourceClip
   * @returns {THREE.AnimationClip}
   */
  createTacticalIdleClip(sourceClip) {
    const duration = 2.6;
    const times2 = [0, duration];
    const times3 = [0, duration * 0.5, duration];
    const tracks = [];
    this._copyFaceTracks(sourceClip, tracks, times2);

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

    // Tight closed-fist motorcycle grip around both handlebars (curls fingers around grips instead of open hands)
    const addClosedHandGrip = (side, signZ) => {
      const fingers = side === 'Left'
        ? [['Index', 24], ['Middle', 20], ['Ring', 28], ['Pinky', 32]]
        : [['Index', 44], ['Middle', 48], ['Ring', 52], ['Pinky', 55]];
      for (const [fName, baseId] of fingers) {
        addQuatTrack(`swat${side}Hand${fName}1_0${baseId}`, [new THREE.Euler(0, 0, signZ * 0.95), new THREE.Euler(0, 0, signZ * 0.95)]);
        addQuatTrack(`swat${side}Hand${fName}2_0${baseId + 1}`, [new THREE.Euler(0, 0, signZ * 1.18), new THREE.Euler(0, 0, signZ * 1.18)]);
        addQuatTrack(`swat${side}Hand${fName}3_0${baseId + 2}`, [new THREE.Euler(0, 0, signZ * 0.88), new THREE.Euler(0, 0, signZ * 0.88)]);
      }
      const thumbIds = side === 'Left' ? [16, 17, 18] : [40, 41, 42];
      const ySgn = side === 'Left' ? 1 : -1;
      addQuatTrack(`swat${side}HandThumb1_0${thumbIds[0]}`, [new THREE.Euler(0.32, ySgn * 0.20, signZ * 0.45), new THREE.Euler(0.32, ySgn * 0.20, signZ * 0.45)]);
      addQuatTrack(`swat${side}HandThumb2_0${thumbIds[1]}`, [new THREE.Euler(0.15, ySgn * 0.10, signZ * 0.55), new THREE.Euler(0.15, ySgn * 0.10, signZ * 0.55)]);
      addQuatTrack(`swat${side}HandThumb3_0${thumbIds[2]}`, [new THREE.Euler(0.10, 0, signZ * 0.45), new THREE.Euler(0.10, 0, signZ * 0.45)]);
    };
    addClosedHandGrip('Left', -1);
    addClosedHandGrip('Right', 1);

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
   * Build a realistic seated motorcycle riding AnimationClip calibrated for Ducati XDiavel S.
   * @param {THREE.AnimationClip} sourceClip
   * @param {string} clipName
   * @param {object} p
   * @returns {THREE.AnimationClip}
   */
  createBikeRideClip(sourceClip, clipName, p) {
    const duration = 2.2;
    const times2 = [0, duration];
    const times3 = [0, duration * 0.5, duration];
    const tracks = [];
    this._copyFaceTracks(sourceClip, tracks, times2);

    const addQuatTrack = (boneName, eulers) => {
      const values = [];
      const q = new THREE.Quaternion();
      for (const e of eulers) {
        q.setFromEuler(e);
        values.push(q.x, q.y, q.z, q.w);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, eulers.length === 3 ? times3 : times2, values));
    };

    // Closed motorcycle grip fists for both hands (uniformly parameterized over Left & Right fingers)
    const fingerSpecs = [
      ['Left', -1, [['Index', 24], ['Middle', 20], ['Ring', 28], ['Pinky', 32]], [16, 17, 18]],
      ['Right', 1, [['Index', 44], ['Middle', 48], ['Ring', 52], ['Pinky', 55]], [40, 41, 42]]
    ];
    for (const [side, sz, fingers, thumbs] of fingerSpecs) {
      for (const [fn, id] of fingers) {
        [0.95, 1.18, 0.88].forEach((c, idx) => {
          const e = new THREE.Euler(0, 0, sz * c);
          addQuatTrack(`swat${side}Hand${fn}${idx + 1}_0${id + idx}`, [e, e]);
        });
      }
      [[0.32, 0.20, 0.45], [0.15, 0.10, 0.55], [0.10, 0, 0.45]].forEach(([rx, ry, rz], idx) => {
        const e = new THREE.Euler(rx, -sz * ry, sz * rz);
        addQuatTrack(`swat${side}HandThumb${idx + 1}_0${thumbs[idx]}`, [e, e]);
      });
    }

    tracks.push(
      new THREE.VectorKeyframeTrack('swatHips_01.position', times3, [
        0, p.hipY, 0,
        0, p.hipY + 0.35, 0,
        0, p.hipY, 0
      ])
    );
    addQuatTrack('swatHips_01', [
      new THREE.Euler(p.hipPitch, 0, 0),
      new THREE.Euler(p.hipPitch + 0.015, 0, 0),
      new THREE.Euler(p.hipPitch, 0, 0)
    ]);

    const s = p.spinePitch;
    addQuatTrack('swatSpine_02', [
      new THREE.Euler(s * 0.42, 0, 0),
      new THREE.Euler(s * 0.38, 0, 0),
      new THREE.Euler(s * 0.42, 0, 0)
    ]);
    addQuatTrack('swatSpine1_03', [
      new THREE.Euler(s * 0.34, 0, 0),
      new THREE.Euler(s * 0.30, 0, 0),
      new THREE.Euler(s * 0.34, 0, 0)
    ]);
    addQuatTrack('swatSpine2_04', [
      new THREE.Euler(s * 0.24, 0, 0),
      new THREE.Euler(s * 0.20, 0, 0),
      new THREE.Euler(s * 0.24, 0, 0)
    ]);

    addQuatTrack('swatNeck_05', [
      new THREE.Euler(p.neckPitch * 0.55, 0, 0),
      new THREE.Euler(p.neckPitch * 0.52, 0, 0),
      new THREE.Euler(p.neckPitch * 0.55, 0, 0)
    ]);
    addQuatTrack('swatHead_07', [
      new THREE.Euler(p.neckPitch * 0.55, 0, 0),
      new THREE.Euler(p.neckPitch * 0.52, 0, 0),
      new THREE.Euler(p.neckPitch * 0.55, 0, 0)
    ]);

    addQuatTrack('swatLeftShoulder_012', [
      new THREE.Euler(0.06, 0, -0.08),
      new THREE.Euler(0.06, 0, -0.08)
    ]);
    addQuatTrack('swatRightShoulder_036', [
      new THREE.Euler(0.06, 0, 0.08),
      new THREE.Euler(0.06, 0, 0.08)
    ]);
    addQuatTrack('swatLeftArm_013', [
      new THREE.Euler(p.armX, -p.armY, -p.armZ),
      new THREE.Euler(p.armX, -p.armY, -p.armZ)
    ]);
    addQuatTrack('swatRightArm_037', [
      new THREE.Euler(p.armX, p.armY, p.armZ),
      new THREE.Euler(p.armX, p.armY, p.armZ)
    ]);
    addQuatTrack('swatLeftForeArm_014', [
      new THREE.Euler(0, -p.elbowY, 0),
      new THREE.Euler(0, -p.elbowY, 0)
    ]);
    addQuatTrack('swatRightForeArm_038', [
      new THREE.Euler(0, p.elbowY, 0),
      new THREE.Euler(0, p.elbowY, 0)
    ]);

    addQuatTrack('swatLeftUpLeg_059', [
      new THREE.Euler(p.thighX, 0.08, p.thighZ),
      new THREE.Euler(p.thighX, 0.08, p.thighZ)
    ]);
    addQuatTrack('swatRightUpLeg_064', [
      new THREE.Euler(p.thighX, -0.08, -p.thighZ),
      new THREE.Euler(p.thighX, -0.08, -p.thighZ)
    ]);
    addQuatTrack('swatLeftLeg_060', [
      new THREE.Euler(p.kneeX, 0, 0),
      new THREE.Euler(p.kneeX, 0, 0)
    ]);
    addQuatTrack('swatRightLeg_065', [
      new THREE.Euler(p.kneeX, 0, 0),
      new THREE.Euler(p.kneeX, 0, 0)
    ]);
    addQuatTrack('swatLeftFoot_061', [
      new THREE.Euler(p.ankleX, 0, 0),
      new THREE.Euler(p.ankleX, 0, 0)
    ]);
    addQuatTrack('swatRightFoot_066', [
      new THREE.Euler(p.ankleX, 0, 0),
      new THREE.Euler(p.ankleX, 0, 0)
    ]);

    return new THREE.AnimationClip(clipName, duration, tracks);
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
    this.isSprinting = false;
    this.isJumping = false;
    this.verticalVelocity = 0;
    this._isGrounded = true;
    if (this.contactShadow) this.contactShadow.position.y = 0.012;
    this.facingYaw = yaw;
    this._wasBackward = false;
    this.group.position.copy(spawnPos);
    this.group.rotation.y = yaw;
    this._settledOnLand = false;
    this.transitionTo('idle', 0.05);
    if (this.mixer) this.mixer.update(0);
  }

  /**
   * Toggle hero visibility & movement lock when entering or exiting a vehicle.
   * Motorcycles keep Hero visibly seated on the saddle with the riding animation.
   * @param {boolean} inVehicle
   * @param {string|null} [rideClipName=null]
   */
  setInVehicle(inVehicle, rideClipName = null) {
    this.inVehicle = inVehicle;
    const rideVisible = Boolean(inVehicle && rideClipName);
    this.group.visible = !inVehicle || rideVisible;
    if (this.contactShadow) {
      this.contactShadow.visible = !inVehicle;
    }
    this.isMoving = false;
    this.currentSpeed = 0;
    this.isSprinting = false;
    if (this._sprintTimer > 0) {
      this._sprintTimer = 0;
      this._sprintCooldown = 10.0;
    }
    this.isJumping = false;
    this.verticalVelocity = 0;
    this._isGrounded = true;
    if (this.contactShadow) this.contactShadow.position.y = 0.012;
    this._settledOnLand = false;
    if (rideVisible) {
      this.isSwimming = false;
      this.isInWater = false;
      this.waterDepth = 0;
      this.isSubmerged = false;
      this.transitionTo(rideClipName, 0.02);
      if (this.mixer) this.mixer.update(0.05);
    } else if (!inVehicle) {
      this.transitionTo('idle', 0.05);
    }
  }

  /**
   * Advance seated rider breathing + realistic corner hang-off, inside-knee apex flare,
   * grounded stopped boot, speed aero tuck, horizon gaze & exact 2-bone handlebar Arm IK.
   * @param {number} dt
   * @param {object|null} [bikeState=null]
   */
  updateMountedMixer(dt, bikeState = null) {
    if (!this.mixer) return;
    this.mixer.update(dt);

    const b = this._riderBones;
    const rs = this._riderState;
    if (!b || !rs || !bikeState) return;

    const speed = bikeState.speed || 0;
    const absSpeed = Math.abs(speed);
    const moveWeight = THREE.MathUtils.clamp((absSpeed - 1.1) / 3.2, 0, 1);
    const leanNorm = THREE.MathUtils.clamp((bikeState.leanAngle || 0) / 0.64, -1, 1);
    const steerNorm = THREE.MathUtils.clamp((bikeState.steerAngle || 0) / 0.56, -1, 1);
    const kFast = 1 - Math.exp(-11 * dt);
    const kSmooth = 1 - Math.exp(-8.5 * dt);

    rs.tuck = THREE.MathUtils.lerp(rs.tuck, speed > 1.5 ? Math.min(1, absSpeed / 14.0) : 0, kSmooth);
    rs.lean = THREE.MathUtils.lerp(rs.lean, leanNorm, kFast);
    rs.look = THREE.MathUtils.lerp(rs.look, Math.abs(leanNorm) > 0.05 ? leanNorm : -steerNorm * 0.45, kFast);
    rs.accel = THREE.MathUtils.lerp(rs.accel, THREE.MathUtils.clamp(bikeState.accelNorm || 0, -1, 1), kFast);
    rs.plant = THREE.MathUtils.lerp(rs.plant, absSpeed < 0.78 ? 1 : 0, kSmooth);
    rs.idleTime += dt;

    if (b.hips) {
      b.hips.position.x += -rs.lean * 2.4 * moveWeight + rs.plant * 2.2;
      b.hips.position.y += -(rs.tuck * 2.0) - Math.max(0, rs.accel) * 0.8;
      b.hips.rotation.z += rs.lean * 0.08 * moveWeight - rs.plant * 0.04;
    }

    const torsoRoll = rs.lean * (0.20 + 0.05 * rs.tuck);
    const torsoPitch = rs.tuck * 0.25 - rs.accel * 0.11 - rs.plant * 0.05;
    if (b.spine)  { b.spine.rotation.z  += torsoRoll * 0.40; b.spine.rotation.x  += torsoPitch * 0.40; }
    if (b.spine1) { b.spine1.rotation.z += torsoRoll * 0.35; b.spine1.rotation.x += torsoPitch * 0.35; }
    if (b.spine2) { b.spine2.rotation.z += torsoRoll * 0.25; b.spine2.rotation.x += torsoPitch * 0.25; }

    // Legs: left boot on road when stopped; inside knee flare into fast corners
    if (rs.plant > 0.01) {
      if (b.lUpLeg) b.lUpLeg.quaternion.slerp(RIDER_POSES.plantLUpLeg, rs.plant);
      if (b.lLeg)   b.lLeg.quaternion.slerp(RIDER_POSES.plantLLeg, rs.plant);
      if (b.lFoot)  b.lFoot.quaternion.slerp(RIDER_POSES.plantLFoot, rs.plant);
    }
    const kneeW = Math.min(1, Math.abs(rs.lean) * 1.15) * moveWeight;
    if (kneeW > 0.01) {
      const leftCorner = rs.lean < 0;
      const inUp = leftCorner ? b.lUpLeg : b.rUpLeg;
      const inLeg = leftCorner ? b.lLeg : b.rLeg;
      const outUp = leftCorner ? b.rUpLeg : b.lUpLeg;
      const wIn = kneeW * (leftCorner ? 1 - rs.plant : 1);
      const wOut = kneeW * 0.65 * (leftCorner ? 1 : 1 - rs.plant);
      if (inUp)  inUp.quaternion.slerp(leftCorner ? RIDER_POSES.kneeOutLUpLeg : RIDER_POSES.kneeOutRUpLeg, wIn);
      if (inLeg) inLeg.quaternion.slerp(leftCorner ? RIDER_POSES.kneeOutLLeg : RIDER_POSES.kneeOutRLeg, wIn);
      if (outUp) outUp.quaternion.slerp(leftCorner ? RIDER_POSES.gripRUpLeg : RIDER_POSES.gripLUpLeg, wOut);
    }

    const idleScan = rs.plant > 0.25 ? Math.sin(rs.idleTime * 1.15) * 0.13 * rs.plant : 0;
    if (b.neck) {
      b.neck.rotation.y += -rs.look * 0.24 + idleScan * 0.45;
      b.neck.rotation.z += -rs.lean * 0.22;
      b.neck.rotation.x += -rs.tuck * 0.12 + rs.accel * 0.04;
    }
    if (b.head) {
      b.head.rotation.y += -rs.look * 0.34 + idleScan * 0.55;
      b.head.rotation.z += -rs.lean * 0.24;
      b.head.rotation.x += -rs.tuck * 0.14 + rs.accel * 0.04;
    }

    // Fast chain matrix sync (avoids full scene/skeleton traversal) before 2-bone handlebar Arm IK
    const cp = bikeState.chassisPivot;
    if (!cp || !b.hips) return;
    syncNode(bikeState.group);
    syncNode(bikeState.leanPivot);
    syncNode(cp);
    syncNode(bikeState.riderMount);
    syncNode(this.group);
    syncNode(this.model);
    syncNode(b.hips);
    syncNode(b.spine);
    syncNode(b.spine1);
    syncNode(b.spine2);

    cp.getWorldQuaternion(IK.qChassis);
    if (b.lShoulder && b.lArm && b.lForeArm && b.lHand) {
      IK.target.copy(IK.gripL).applyMatrix4(cp.matrixWorld);
      IK.qHand.multiplyQuaternions(IK.qChassis, RIDER_POSES.handL);
      this._solveArmIK(true, b.lShoulder, b.lArm, b.lForeArm, b.lHand);
    }
    if (b.rShoulder && b.rArm && b.rForeArm && b.rHand) {
      IK.target.copy(IK.gripR).applyMatrix4(cp.matrixWorld);
      IK.qHand.multiplyQuaternions(IK.qChassis, RIDER_POSES.handR);
      this._solveArmIK(false, b.rShoulder, b.rArm, b.rForeArm, b.rHand);
    }
  }

  /**
   * Analytic 2-bone Arm IK locking hands & wrists squarely onto Ducati grips (zero allocations).
   * @private
   */
  _solveArmIK(isLeft, shoulderBone, armBone, foreArmBone, handBone) {
    const L1 = 27.69;
    const L2 = 27.87;
    syncNode(shoulderBone);
    IK.inv.copy(shoulderBone.matrixWorld).invert();
    IK.toTarget.copy(IK.target).applyMatrix4(IK.inv).sub(armBone.position);

    const rawDist = IK.toTarget.length();
    if (rawDist < 1e-4) return;
    const dist = THREE.MathUtils.clamp(rawDist, 10.0, L1 + L2 - 1.2);
    IK.dir.copy(IK.toTarget).divideScalar(rawDist);

    const cosA = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -0.99, 0.99);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    const pole = isLeft ? IK.poleL : IK.poleR;

    IK.poleProj.copy(pole).addScaledVector(IK.dir, -IK.dir.dot(pole));
    if (IK.poleProj.lengthSq() < 1e-5) IK.poleProj.set(0, -1, 0);
    IK.poleProj.normalize();

    IK.upperDir.copy(IK.dir).multiplyScalar(cosA).addScaledVector(IK.poleProj, sinA).normalize();
    IK.foreDir.copy(IK.dir).multiplyScalar(dist).addScaledVector(IK.upperDir, -L1).normalize();
    IK.fold.copy(IK.foreDir).addScaledVector(IK.upperDir, -IK.foreDir.dot(IK.upperDir));
    if (IK.fold.lengthSq() < 1e-5) IK.fold.copy(IK.poleProj).negate();
    IK.fold.normalize();

    IK.bx.copy(IK.upperDir).multiplyScalar(isLeft ? 1 : -1);
    IK.bz.copy(IK.fold);
    IK.by.crossVectors(IK.bz, IK.bx).normalize();
    IK.mat.makeBasis(IK.bx, IK.by, IK.bz);
    armBone.quaternion.setFromRotationMatrix(IK.mat);

    const elbowBend = Math.acos(THREE.MathUtils.clamp(IK.upperDir.dot(IK.foreDir), -1, 1));
    foreArmBone.quaternion.setFromEuler(IK.euler.set(0, isLeft ? -elbowBend : elbowBend, 0));

    syncNode(armBone);
    syncNode(foreArmBone);
    foreArmBone.getWorldQuaternion(IK.qParent);
    handBone.quaternion.multiplyQuaternions(IK.qParent.invert(), IK.qHand);
  }

  /**
   * Place hero cleanly next to exited vehicle and restore foot control.
   * Ensures exits over open water automatically float at surface swim height.
   */
  exitVehicleAt(x, y, z, yaw) {
    if (this.group.parent !== this.scene) {
      this.scene.add(this.group);
    }
    this.group.scale.set(1, 1, 1);
    const os = this.oceanSystem;
    let safeY = Number.isFinite(y) ? y : 1.0;
    this.group.position.set(x, safeY, z);
    if (os?.mesh?.visible && os.isExteriorSeaPoint(x, z) && safeY < os.seaLevel + 0.12) {
      os.clampSwimmerBounds(this.group.position);
      const swimY = os.getSwimSurfaceY(this.group.position.x, this.group.position.z);
      if (this.group.position.y < swimY) {
        this.group.position.y = swimY;
      }
      this.isSwimming = true;
      this.isInWater = true;
    } else {
      this.isSwimming = false;
      this.isInWater = false;
    }
    this._settledOnLand = false;
    this.facingYaw = yaw;
    this.group.rotation.set(0, yaw, 0);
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
   * Bind OceanSystem for shallow wading, sinking, and submersion checks.
   * @param {import('../world/OceanSystem.js').OceanSystem|null} oceanSystem
   */
  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  /**
   * Compute speed scale factor in shallow wading / deep surface swimming without altering dry-land speed.
   * @returns {number}
   */
  _getWaterSpeedFactor() {
    if (this.isSwimming) return 0.62;
    if (this.isInWater) return 0.78;
    return 1.0;
  }

  /**
   * Sample ground height from active world provider (City already merges roads, beaches, mountains & patches).
   * Expands upward search range while in water so climbing back onto shore/seawalls never misses ground.
   * @returns {number|null}
   */
  _sampleWalkableGround() {
    const pos = this.group.position;
    const os = this.oceanSystem;
    const queryRefY = (this.isInWater || this.waterDepth > 0.05) && os
      ? Math.max(pos.y + 0.85, os.seaLevel + 1.8)
      : pos.y + 0.85;
    const worldY = this.world.getSupportHeight
      ? this.world.getSupportHeight(pos.x, pos.z, 0.24, queryRefY, pos.y)
      : this.world.getGroundHeight(pos.x, pos.z, queryRefY, true);
    if (worldY !== null) {
      if (!this.isInWater && this.world === os?.city && this.world.getGroundHeight) {
        const topY = this.world.getGroundHeight(pos.x, pos.z, pos.y + 1.45, false);
        if (topY !== null && topY > pos.y + 0.14 && topY - worldY >= 0.32 && topY - pos.y <= 1.25) {
          return topY;
        }
      }
      return worldY;
    }
    if (!this.isInWater && this.world.getGroundHeight) {
      const skyY = this.world.getGroundHeight(pos.x, pos.z, 60, false);
      if (skyY !== null && skyY > pos.y) return skyY;
    }
    return (os?.mesh?.visible && this.world !== os.city) ? os.getCoastalGroundY(pos.x, pos.z) : null;
  }

  /**
   * Apply shared speed lerp, wall-sliding collision, vehicle avoidance & terrain/swim settling.
   */
  _applyMovementStep(dt, targetSpeed, carManager, helicopterManager, planeManager, bikeManager = null) {
    this.currentSpeed = THREE.MathUtils.lerp(this.currentSpeed, targetSpeed, 1 - Math.exp(-14 * dt));
    this._moveDelta.copy(this._moveDir).multiplyScalar(this.currentSpeed * dt);
    this.world.resolveHorizontalCollision(this.group.position, this._moveDelta, this.collisionRadius);

    this.group.position.x += this._moveDelta.x;
    this.group.position.z += this._moveDelta.z;
    if (this.oceanSystem?.mesh?.visible && this.group.position.y < this.oceanSystem.seaLevel + 0.25) {
      this.oceanSystem.clampSwimmerBounds(this.group.position);
    }

    this._pushDelta.set(0, 0, 0);
    if (carManager) carManager.resolveCarCollisions(this.group.position, this.collisionRadius, null, this._pushDelta);
    if (bikeManager) bikeManager.resolveBikeCollisions(this.group.position, this.collisionRadius, null, this._pushDelta);
    if (this._pushDelta.x * this._pushDelta.x + this._pushDelta.z * this._pushDelta.z > 1e-8) {
      if (this.world.resolveHorizontalCollision) {
        this.world.resolveHorizontalCollision(this.group.position, this._pushDelta, this.collisionRadius);
      }
      this.group.position.x += this._pushDelta.x;
      this.group.position.z += this._pushDelta.z;
    }
    if (helicopterManager) helicopterManager.resolveCollisions(this.group.position, this.collisionRadius);
    if (planeManager) planeManager.resolveCollisions(this.group.position, this.collisionRadius);

    this._settledOnLand = false;
    if (!this.isJumping) {
      this._syncGroundAndWater(dt, this._sampleWalkableGround());
    }
  }

  _startJump(input) {
    if (!input.consumeKeyPress('KeyQ') || !this._isGrounded || this.isInWater || this.isSwimming) {
      return;
    }

    const groundY = this._sampleWalkableGround();
    if (groundY === null || this.group.position.y - groundY > 0.16) return;

    this.isJumping = true;
    this._isGrounded = false;
    this.verticalVelocity = this.jumpSpeed;
    this._jumpGroundY = groundY;
    this._settledOnLand = false;
  }

  _updateJumpPhysics(dt) {
    if (!this.isJumping) return;

    const pos = this.group.position;
    this.verticalVelocity -= this.jumpGravity * dt;
    pos.y += this.verticalVelocity * dt;

    const groundY = this._sampleWalkableGround();
    if (groundY !== null && this.verticalVelocity <= 0 && pos.y <= groundY) {
      pos.y = groundY;
      this.verticalVelocity = 0;
      this.isJumping = false;
      this._isGrounded = true;
      this._settledOnLand = !this.isMoving;
      if (this.contactShadow) this.contactShadow.position.y = 0.012;
      return;
    }

    if (this.contactShadow) {
      const shadowGroundY = groundY ?? this._jumpGroundY;
      this.contactShadow.position.y = shadowGroundY - pos.y + 0.012;
    }
  }

  /**
   * Settle hero onto dry terrain, wade smoothly on beaches, or float & swim buoyantly on the sea surface.
   * Never drowns or traps the hero—swimming onto shore lifts smoothly back up onto land.
   * @param {number} dt
   * @param {number|null} floorY
   */
  _syncGroundAndWater(dt, floorY) {
    const pos = this.group.position;
    const os = this.oceanSystem;
    if (os && os.mesh?.visible) {
      const waveH = os.getWaveHeight(pos.x, pos.z);
      const swimSurfaceY = waveH - 0.44;
      const inOuterSea = floorY === null
        ? os.isExteriorSeaPoint(pos.x, pos.z)
        : (floorY < swimSurfaceY - 0.04 && os.isExteriorSeaPoint(pos.x, pos.z));

      if (inOuterSea) {
        this._settledOnLand = false;
        const solidFloor = floorY !== null && Number.isFinite(floorY) ? floorY : os.seaFloorY;
        if (solidFloor < swimSurfaceY - 0.04) {
          this._swimBobTime += dt * (this.isMoving ? 4.2 : 2.1);
          const targetY = swimSurfaceY + Math.sin(this._swimBobTime) * 0.025;
          const rate = targetY > pos.y ? 6.5 : 5.2;
          pos.y = THREE.MathUtils.lerp(pos.y, targetY, 1 - Math.exp(-rate * dt));
          this.isSwimming = true;
          this.isInWater = true;
        } else {
          const climbingOut = solidFloor > pos.y + 0.08;
          const rate = climbingOut ? 11.5 : 18.0;
          pos.y = THREE.MathUtils.lerp(pos.y, solidFloor, 1 - Math.exp(-rate * dt));
          this.isSwimming = false;
          this.isInWater = solidFloor < waveH - 0.08;
        }
        this.waterDepth = os.getSubmersionDepth(pos.x, pos.y, pos.z);
        this.isSubmerged = os.getSubmersionDepth(pos.x, pos.y + 0.56, pos.z) > 0.05;
      } else {
        if (floorY !== null && Number.isFinite(floorY)) {
          const climbingOut = floorY > pos.y + 0.08;
          const rate = climbingOut ? 11.5 : 18.0;
          pos.y = THREE.MathUtils.lerp(pos.y, floorY, 1 - Math.exp(-rate * dt));
          if (pos.y < floorY) pos.y = floorY;
          this._settledOnLand = !this.isMoving && Math.abs(pos.y - floorY) < 0.002;
        }
        this.isSwimming = false;
        this.isInWater = false;
        this.waterDepth = 0;
        this.isSubmerged = false;
      }
    } else {
      if (floorY !== null && Number.isFinite(floorY)) {
        pos.y = THREE.MathUtils.lerp(pos.y, floorY, 1 - Math.exp(-18 * dt));
        this._settledOnLand = !this.isMoving && Math.abs(pos.y - floorY) < 0.002;
      }
      this.waterDepth = 0;
      this.isInWater = false;
      this.isSwimming = false;
      this.isSubmerged = false;
    }
    if (!Number.isFinite(pos.y)) pos.y = 1.0;
    this._isGrounded =
      !this.isInWater &&
      !this.isSwimming &&
      floorY !== null &&
      pos.y <= floorY + 0.06;
  }

  _resolveSprint(dt, wantsSprint, wantsMove) {
    if (this._sprintCooldown > 0) this._sprintCooldown = Math.max(0, this._sprintCooldown - dt);
    let active = false;
    if (wantsSprint && wantsMove) {
      if (this._sprintTimer > 0) {
        this._sprintTimer -= dt;
        if (this._sprintTimer <= 0) {
          this._sprintTimer = 0;
          this._sprintCooldown = 10.0;
        } else {
          active = true;
        }
      } else if (this._sprintCooldown <= 0) {
        this._sprintTimer = 3.8;
        active = true;
      }
    } else if (this._sprintTimer > 0) {
      this._sprintTimer = 0;
      this._sprintCooldown = 10.0;
    }
    this.isSprinting = active;
    return active;
  }

  /**
   * First-person WASD locomotion (W/S forward/back, A/D strafe) aligned to camera yaw.
   */
  updateFirstPerson(dt, input, cameraYaw, carManager = null, helicopterManager = null, planeManager = null, bikeManager = null) {
    if (this.inVehicle) return;

    this._startJump(input);
    this.facingYaw = cameraYaw;
    this.group.rotation.y = this.facingYaw;

    const moveInput = input.getMovementInput();
    const fwdAxis = (moveInput.forward ? 1 : 0) - (moveInput.backward ? 1 : 0);
    const strafeAxis = (moveInput.left ? 1 : 0) - (moveInput.right ? 1 : 0);
    const sprinting = this._resolveSprint(dt, moveInput.sprint, fwdAxis !== 0 || strafeAxis !== 0);

    if (fwdAxis !== 0 || strafeAxis !== 0) {
      const sinY = Math.sin(this.facingYaw);
      const cosY = Math.cos(this.facingYaw);
      const dirX = sinY * fwdAxis + cosY * strafeAxis;
      const dirZ = cosY * fwdAxis - sinY * strafeAxis;
      const len = Math.hypot(dirX, dirZ) || 1;
      this._moveDir.set(dirX / len, 0, dirZ / len);

      const speedBase = sprinting ? this.sprintSpeed : this.runSpeed;
      this.isMoving = true;
      this._applyMovementStep(
        dt,
        speedBase * this._getWaterSpeedFactor(),
        carManager,
        helicopterManager,
        planeManager,
        bikeManager
      );
    } else {
      this.isMoving = false;
      this.currentSpeed *= Math.exp(-16 * dt);
      if (this.currentSpeed < 0.05) this.currentSpeed = 0;
      if (!this.isJumping && (!this._settledOnLand || this.isInWater)) {
        this._syncGroundAndWater(dt, this._sampleWalkableGround());
      }
    }
    this._updateJumpPhysics(dt);
  }

  update(dt, input, carManager = null, helicopterManager = null, planeManager = null, cameraYaw = 0, useCameraHeading = false, bikeManager = null) {
    if (this.inVehicle) return;

    this._startJump(input);
    const moveInput = input.getMovementInput();
    const fwdAxis = (moveInput.forward ? 1 : 0) - (moveInput.backward ? 1 : 0);
    const steerAxis = (moveInput.left ? 1 : 0) - (moveInput.right ? 1 : 0);
    const hasInput = fwdAxis !== 0 || steerAxis !== 0;
    const sprinting = this._resolveSprint(dt, moveInput.sprint, hasInput);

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

      const targetSpeed = (sprinting ? this.sprintSpeed : this.runSpeed) * this._getWaterSpeedFactor();
      this.isMoving = true;
      this._applyMovementStep(dt, targetSpeed, carManager, helicopterManager, planeManager, bikeManager);

      // Trigger & sync Run / Swim animation speed
      this.transitionTo('run', 0.14);
      if (this.actions.run) {
        const moveScale = sprinting ? 1.42 : 1.0;
        this.actions.run.timeScale = this.isSwimming
          ? (sprinting ? 1.05 : 0.78)
          : moveScale * this._getWaterSpeedFactor();
      }
    } else {
      this._wasBackward = false;
      this.isMoving = false;
      if (!this.isJumping && (!this._settledOnLand || this.isInWater)) {
        this._syncGroundAndWater(dt, this._sampleWalkableGround());
      }

      // Decelerate smoothly to rest
      this.currentSpeed *= Math.exp(-16 * dt);
      if (this.currentSpeed < 0.05) this.currentSpeed = 0;

      if (this.isSwimming) {
        this.transitionTo('run', 0.22);
        if (this.actions.run) this.actions.run.timeScale = 0.45;
      } else {
        this.transitionTo('idle', 0.22);
      }
    }

    this._updateJumpPhysics(dt);

    if (this.mixer) {
      this.mixer.update(dt);
    }
  }

  /**
   * Current world position of the hero.
   * @returns {THREE.Vector3}
   */
  getPosition() {
    if (this.group.parent && this.group.parent !== this.scene) {
      return this.group.getWorldPosition(this._worldPos);
    }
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
