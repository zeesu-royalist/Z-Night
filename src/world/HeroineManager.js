import * as THREE from 'three';
import { isSpotOpen } from './CityPickupUtils.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const TWO_PI = Math.PI * 2;
const LOST_BEACON_RADIUS = 0.42;
const RESCUE_RADIUS = 3.15;
const FOLLOW_TRIGGER_SQ = 1.28 * 1.28;
const GOAL_STOP_SQ = 0.16 * 0.16;
const WARP_THRESHOLD_SQ = 14.0 * 14.0;
const GROUND_SAMPLE_STEP_SQ = 0.025;
const LOST_MODEL_LOD_SQ = 90.0 * 90.0;
const LOST_ANIM_LOD_SQ = 36.0 * 36.0;

const RESCUE_LINES = [
  'Please help me! Mujhe apne saath le chalo... yahan bahut khatra hai!',
  'Thank God aap aa gaye! Please mujhe akela mat chhodna, apne saath le chalo!'
];

function wrapAngle(rad) {
  let diff = ((rad + Math.PI) % TWO_PI) - Math.PI;
  if (diff < -Math.PI) diff += TWO_PI;
  return diff;
}

function lerpAngle(current, target, alpha) {
  return current + wrapAngle(target - current) * alpha;
}

/**
 * Extract the cleanest in-place real mocap stride cycle from anime-girl_running_panic.glb
 * (t = 2.033s -> 2.633s: genuine human female run stride with hair/coat sway, zero panic-ducking)
 * and feather tail frames smoothly into frame 0 for a 100% seamless loop.
 */
function buildCleanMocapRunClip(sourceClip, tStart = 2.033, tEnd = 2.633) {
  const duration = Math.max(0.25, tEnd - tStart);
  const tracks = [];
  const qA = new THREE.Quaternion();
  const qB = new THREE.Quaternion();

  for (const track of sourceClip.tracks) {
    if (track.name.endsWith('.scale')) continue;
    const isQuat = track.name.endsWith('.quaternion');
    const isPos = track.name.endsWith('.position');
    if (!isQuat && !isPos) continue;

    const stride = isQuat ? 4 : 3;
    const srcTimes = track.times;
    const srcVals = track.values;
    const interp = track.createInterpolant();

    const pickedTimes = [];
    const pickedVals = [];

    // Sample exact tStart via interpolant so even resampled/deduplicated tracks start cleanly
    const vStart = interp.evaluate(tStart);
    pickedTimes.push(0);
    for (let k = 0; k < stride; k++) pickedVals.push(vStart[k]);

    for (let i = 0; i < srcTimes.length; i++) {
      const t = srcTimes[i];
      if (t > tStart + 1e-4 && t < tEnd - 1e-4) {
        pickedTimes.push(t - tStart);
        for (let k = 0; k < stride; k++) pickedVals.push(srcVals[i * stride + k]);
      }
    }

    const vEnd = interp.evaluate(tEnd);
    pickedTimes.push(duration);
    for (let k = 0; k < stride; k++) pickedVals.push(vEnd[k]);

    if (isPos && (track.name.includes('CC_Base_Hip') || track.name.includes('BoneRoot'))) {
      const baseX = pickedVals[0];
      const baseY = pickedVals[1];
      for (let i = 0; i < pickedTimes.length; i++) {
        pickedVals[i * 3] = baseX;
        pickedVals[i * 3 + 1] = baseY;
      }
    }

    const n = pickedTimes.length;
    const blendTail = Math.min(4, Math.floor(n / 4));
    for (let b = 0; b < blendTail; b++) {
      const idx = n - 1 - b;
      const alpha = 1 - b / blendTail;
      if (isQuat) {
        qA.set(pickedVals[idx * 4], pickedVals[idx * 4 + 1], pickedVals[idx * 4 + 2], pickedVals[idx * 4 + 3]).normalize();
        qB.set(pickedVals[0], pickedVals[1], pickedVals[2], pickedVals[3]).normalize();
        qA.slerp(qB, alpha);
        pickedVals[idx * 4] = qA.x;
        pickedVals[idx * 4 + 1] = qA.y;
        pickedVals[idx * 4 + 2] = qA.z;
        pickedVals[idx * 4 + 3] = qA.w;
      } else {
        for (let k = 0; k < 3; k++) {
          pickedVals[idx * 3 + k] = THREE.MathUtils.lerp(pickedVals[idx * 3 + k], pickedVals[k], alpha);
        }
      }
    }

    tracks.push(
      isQuat
        ? new THREE.QuaternionKeyframeTrack(track.name, pickedTimes, pickedVals)
        : new THREE.VectorKeyframeTrack(track.name, pickedTimes, pickedVals)
    );
  }

  return new THREE.AnimationClip('heroine_run', duration, tracks);
}

/**
 * HeroineManager
 * Spawns one lost companion heroine randomly inside the Abandoned City.
 * Once rescued on approach, she asks for help and follows the Hero everywhere—
 * on foot, swimming, inside Safe House, pillion on Ducati, and alongside cars/aircraft/boats.
 * Resets to a fresh random city location whenever the Hero dies and respawns.
 */
export class HeroineManager {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./City.js').City} city
   * @param {import('./CarManager.js').CarManager|null} [carManager]
   * @param {number} [maxAnisotropy=4]
   * @param {boolean} [isMobile=false]
   */
  constructor(scene, city, carManager = null, maxAnisotropy = 4, isMobile = false) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.oceanSystem = null;
    this.maxAnisotropy = maxAnisotropy;
    this.isMobile = Boolean(isMobile);

    this.group = new THREE.Group();
    this.group.name = 'HeroineRoot';
    this.model = null;
    this.contactShadow = null;
    this.beaconMesh = null;

    /** @type {'LOST'|'FOLLOWING'} */
    this.state = 'LOST';
    this.isSuspended = true;
    this.currentWorld = city;
    this.targetHeight = 0.63;
    this.collisionRadius = 0.16;
    this.walkSpeed = 3.05;
    this.sprintSpeed = 4.65;

    this.facingYaw = 0;
    this.currentSpeed = 0;
    this.isMoving = false;
    this.isInWater = false;
    this.isSwimming = false;
    this._swimBobTime = 0;
    this._settledOnLand = false;
    this._inVehicleAttached = false;
    this._mountedBike = null;
    this._wasInVehicle = false;
    this._beaconPulse = 0;
    this._lastGroundSampleX = 1e6;
    this._lastGroundSampleZ = 1e6;
    this._stuckTimer = 0;
    this._avoidSign = 1;
    /** @type {'IDLE'|'STROLL'|'FOLLOW'} */
    this._aiState = 'IDLE';
    this._aiTimer = 2.4;
    this._goalPos = new THREE.Vector3();
    this._hasGoal = false;
    this._goalRefreshTimer = 0;
    this._goalCheckTimer = 0;
    this._cachedGoalAngleOffset = 1.45;
    this._cachedGoalDist = 0.72;
    this._idleAnimAccum = 0;
    this._prevHeroX = null;
    this._prevHeroZ = null;
    this._heroVelX = 0;
    this._heroVelZ = 0;
    this._idleLookYaw = 0;
    this._modeSwitchTimer = 3.8;
    this._lastSlotMode = 1;
    this._formSide = 1;
    this._curFormAngle = 1.45;
    this._targetFormAngle = 1.45;
    this._curFormDist = 0.72;
    this._targetFormDist = 0.72;

    this.mixer = null;
    this.actions = { idle: null, run: null, ride: null };
    this.activeActionName = null;
    this._restBones = new Map();

    /** @type {Array<{x:number,y:number,z:number}>} */
    this.citySpots = [];
    this.lostPosition = new THREE.Vector3();
    this._onRescueDialogue = null;

    // Pre-allocated scratch math objects (zero GC churn per frame)
    this._moveDelta = new THREE.Vector3();
    this._worldPos = new THREE.Vector3();
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._qBase = new THREE.Quaternion();
    this._qDelta = new THREE.Quaternion();
    this._euler = new THREE.Euler();
    this._hudSnapshot = {
      state: 'LOST',
      inVehicle: false,
      distanceM: 0,
      angleRad: 0,
      worldPos: this._worldPos
    };
  }

  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  onRescueDialogue(callback) {
    this._onRescueDialogue = typeof callback === 'function' ? callback : null;
  }

  /**
   * Initialize the heroine model, procedural idle/pillion clips, rescue beacon, and random city spawn.
   * @param {object} gltf
   */
  init(gltf) {
    if (!gltf?.scene) {
      console.warn('[HeroineManager] anime-girl_running_panic.glb missing scene.');
      return;
    }

    this.model = gltf.scene;
    this.model.updateMatrixWorld(true);

    // Measure full visual height cleanly via skinned/mesh bounds
    const rawBox = new THREE.Box3().setFromObject(this.model);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const scale = rawSize.y > 0.0001 ? this.targetHeight / rawSize.y : 1.0;
    this.model.scale.setScalar(scale);
    this.model.position.set(0, -rawBox.min.y * scale - 0.01, 0);
    this.model.updateMatrixWorld(true);

    this.model.traverse((child) => {
      if (child.isBone || child.name?.startsWith('CC_Base_') || child.name === 'RL_BoneRoot_100') {
        this._restBones.set(child.name, {
          position: child.position.clone(),
          quaternion: child.quaternion.clone()
        });
      }
      if (child.isMesh) {
        child.castShadow = !this.isMobile;
        child.receiveShadow = !this.isMobile;
        // Enable GPU frustum culling with accurate world-scale-adjusted local sphere (~1.45m radius)
        if (child.geometry) {
          if (!child.geometry.boundingSphere) child.geometry.computeBoundingSphere();
          if (child.geometry.boundingSphere) {
            child.getWorldScale(this._worldPos);
            const maxS = Math.max(this._worldPos.x, this._worldPos.y, this._worldPos.z, 1e-4);
            child.geometry.boundingSphere.radius = Math.max(child.geometry.boundingSphere.radius, 1.45 / maxS);
          }
        }
        child.frustumCulled = true;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        const aniso = Math.min(this.maxAnisotropy, 4);
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat) continue;
          if (mat.map && mat.map.anisotropy !== aniso) {
            mat.map.anisotropy = aniso;
          }
          mat.depthWrite = true;
          mat.alphaTest = Math.max(mat.alphaTest || 0, 0.35);
          mat.shadowSide = THREE.FrontSide;
          mat.needsUpdate = true;
        }
      }
    });

    this.group.add(this.model);

    this.contactShadow = createContactShadowMesh(0.34, 0.34, 0.56);
    this.group.add(this.contactShadow);

    this._createRescueBeacon();
    this._setupAnimations(gltf.animations || []);

    this.scene.add(this.group);

    // Lazy O(1) city spawn avoids scanning thousands of BVH points synchronously on boot
    this.spawnRandomLost();
  }

  _createRescueBeacon() {
    const ringGeo = new THREE.RingGeometry(LOST_BEACON_RADIUS * 0.68, LOST_BEACON_RADIUS, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfb7185,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.beaconMesh = new THREE.Mesh(ringGeo, ringMat);
    this.beaconMesh.name = 'HeroineRescueRing';
    this.beaconMesh.position.y = 0.025;
    this.group.add(this.beaconMesh);
  }

  _setupAnimations(clips = []) {
    this.mixer = new THREE.AnimationMixer(this.model);

    const srcRun = clips[0];
    const isPrebaked = Boolean(srcRun && (srcRun.name === 'heroine_run' || srcRun.duration <= 0.85));
    if (srcRun) {
      const runClip = isPrebaked ? srcRun : buildCleanMocapRunClip(srcRun, 2.033, 2.633);
      const runAction = this.mixer.clipAction(runClip);
      runAction.setLoop(THREE.LoopRepeat, Infinity);
      runAction.enabled = true;
      this.actions.run = runAction;
    }

    const idleClip = this._createIdleClip(isPrebaked ? null : srcRun);
    const idleAction = this.mixer.clipAction(idleClip);
    idleAction.setLoop(THREE.LoopRepeat, Infinity);
    idleAction.enabled = true;
    this.actions.idle = idleAction;

    const rideClip = this._createPillionRideClip(isPrebaked ? null : srcRun);
    const rideAction = this.mixer.clipAction(rideClip);
    rideAction.setLoop(THREE.LoopRepeat, Infinity);
    rideAction.enabled = true;
    this.actions.ride = rideAction;

    // Rest bone table is only needed once to author idle & pillion clips
    this._restBones.clear();

    this._transitionTo('idle', 0.0);
    this.mixer.update(0);
  }

  _copyRelaxedFingersAndFace(sourceClip, tracks, times2) {
    if (!sourceClip) return;
    for (const srcTrack of sourceClip.tracks) {
      if (!srcTrack.name.endsWith('.quaternion')) continue;
      if (
        srcTrack.name.includes('Index') ||
        srcTrack.name.includes('Mid') ||
        srcTrack.name.includes('Ring') ||
        srcTrack.name.includes('Pinky') ||
        srcTrack.name.includes('Thumb') ||
        srcTrack.name.includes('Eye')
      ) {
        const q0 = srcTrack.values.slice(0, 4);
        tracks.push(new THREE.QuaternionKeyframeTrack(srcTrack.name, times2, [...q0, ...q0]));
      }
    }
  }

  _addAdditiveBoneTrack(tracks, boneName, times, eulerDeltas) {
    const rest = this._restBones.get(boneName);
    if (!rest) return;
    const values = new Float32Array(eulerDeltas.length * 4);
    for (let i = 0; i < eulerDeltas.length; i++) {
      const [rx, ry, rz] = eulerDeltas[i];
      this._euler.set(rx, ry, rz, 'XYZ');
      this._qDelta.setFromEuler(this._euler);
      this._qBase.copy(rest.quaternion).multiply(this._qDelta);
      values[i * 4] = this._qBase.x;
      values[i * 4 + 1] = this._qBase.y;
      values[i * 4 + 2] = this._qBase.z;
      values[i * 4 + 3] = this._qBase.w;
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values));
  }

  _createIdleClip(sourceClip = null) {
    const d = 5.2;
    const times2 = [0, d];
    const times5 = [0, d * 0.25, d * 0.5, d * 0.75, d];
    const tracks = [];
    this._copyRelaxedFingersAndFace(sourceClip, tracks, times2);

    const hipRest = this._restBones.get('CC_Base_Hip_99');
    if (hipRest) {
      const p = hipRest.position;
      tracks.push(new THREE.VectorKeyframeTrack('CC_Base_Hip_99.position', times5, [
        p.x - 0.35, p.y, p.z - 0.2,
        p.x, p.y, p.z + 0.15,
        p.x + 0.35, p.y, p.z - 0.2,
        p.x, p.y, p.z + 0.15,
        p.x - 0.35, p.y, p.z - 0.2
      ]));
    }

    // Living weight shift & gentle hip/torso counter-sway (never looks like a stiff statue)
    this._addAdditiveBoneTrack(tracks, 'CC_Base_Hip_99', times5, [
      [0.02, -0.06, -0.03],
      [0.03, 0.02, 0.0],
      [0.01, 0.06, 0.03],
      [0.03, -0.02, 0.0],
      [0.02, -0.06, -0.03]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_Waist_98', times5, [
      [-0.04, 0.04, 0.02],
      [-0.07, -0.01, 0.0],
      [-0.04, -0.05, -0.02],
      [-0.06, 0.01, 0.0],
      [-0.04, 0.04, 0.02]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_Spine02_96', times5, [
      [0.10, 0.05, 0.01],
      [0.06, 0.0, 0.0],
      [0.10, -0.05, -0.01],
      [0.07, 0.0, 0.0],
      [0.10, 0.05, 0.01]
    ]);

    // Natural curious/cautious head movement looking around the street & toward Hero
    this._addAdditiveBoneTrack(tracks, 'CC_Base_Head_41', times5, [
      [-0.04, 0.22, -0.03],
      [-0.01, 0.03, 0.02],
      [-0.05, -0.24, 0.04],
      [0.02, -0.04, -0.02],
      [-0.04, 0.22, -0.03]
    ]);

    // Relaxed natural asymmetric stance with soft knees & flat planted boots
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Thigh_14', times5, [
      [0.06, 0.09, -0.06],
      [0.04, 0.08, -0.07],
      [0.02, 0.06, -0.08],
      [0.04, 0.08, -0.07],
      [0.06, 0.09, -0.06]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Thigh_29', times5, [
      [0.01, -0.06, 0.08],
      [0.03, -0.08, 0.07],
      [0.06, -0.09, 0.06],
      [0.03, -0.08, 0.07],
      [0.01, -0.06, 0.08]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Calf_11', times5, [
      [-0.10, 0, 0],
      [-0.07, 0, 0],
      [-0.04, 0, 0],
      [-0.07, 0, 0],
      [-0.10, 0, 0]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Calf_28', times5, [
      [-0.04, 0, 0],
      [-0.07, 0, 0],
      [-0.10, 0, 0],
      [-0.07, 0, 0],
      [-0.04, 0, 0]
    ]);

    // Natural breathing shoulders + relaxed expressive arms & hands
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Clavicle_67', times5, [
      [-0.36, 0, -0.26],
      [-0.39, 0, -0.22],
      [-0.36, 0, -0.26],
      [-0.39, 0, -0.22],
      [-0.36, 0, -0.26]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Clavicle_91', times5, [
      [-0.36, 0, 0.26],
      [-0.39, 0, 0.22],
      [-0.36, 0, 0.26],
      [-0.39, 0, 0.22],
      [-0.36, 0, 0.26]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Upperarm_66', times5, [
      [0.10, 0.14, -1.03],
      [0.18, 0.16, -0.98],
      [0.08, 0.12, -1.04],
      [0.14, 0.14, -1.00],
      [0.10, 0.14, -1.03]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Upperarm_90', times5, [
      [0.06, -0.10, 1.04],
      [0.14, -0.14, 1.00],
      [0.24, -0.18, 0.96],
      [0.12, -0.12, 1.02],
      [0.06, -0.10, 1.04]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Forearm_63', times5, [
      [0.28, 0.14, 0],
      [0.44, 0.18, 0],
      [0.26, 0.12, 0],
      [0.36, 0.16, 0],
      [0.28, 0.14, 0]
    ]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Forearm_89', times5, [
      [0.24, -0.12, 0],
      [0.38, -0.16, 0],
      [0.58, -0.22, 0],
      [0.32, -0.14, 0],
      [0.24, -0.12, 0]
    ]);

    return new THREE.AnimationClip('heroine_idle', d, tracks);
  }

  _createPillionRideClip(sourceClip = null) {
    const d = 2.0;
    const times2 = [0, d];
    const tracks = [];
    this._copyRelaxedFingersAndFace(sourceClip, tracks, times2);

    const hipRest = this._restBones.get('CC_Base_Hip_99');
    if (hipRest) {
      const p = hipRest.position;
      tracks.push(new THREE.VectorKeyframeTrack('CC_Base_Hip_99.position', times2, [
        p.x, p.y, p.z - 0.8,
        p.x, p.y, p.z - 0.8
      ]));
    }

    this._addAdditiveBoneTrack(tracks, 'CC_Base_Hip_99', times2, [[0.18, 0, 0], [0.18, 0, 0]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_Spine02_96', times2, [[0.24, 0, 0], [0.24, 0, 0]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_Head_41', times2, [[-0.22, 0.08, 0], [-0.22, 0.08, 0]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Thigh_14', times2, [[1.22, 0.09, -0.30], [1.22, 0.09, -0.30]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Thigh_29', times2, [[1.22, -0.09, 0.30], [1.22, -0.09, 0.30]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Calf_11', times2, [[-1.24, 0, 0], [-1.24, 0, 0]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Calf_28', times2, [[-1.24, 0, 0], [-1.24, 0, 0]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Clavicle_67', times2, [[-0.44, 0.06, -0.24], [-0.44, 0.06, -0.24]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Clavicle_91', times2, [[-0.44, -0.06, 0.24], [-0.44, -0.06, 0.24]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Upperarm_66', times2, [[1.10, 0.26, -0.52], [1.10, 0.26, -0.52]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Upperarm_90', times2, [[1.10, -0.26, 0.52], [1.10, -0.26, 0.52]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_L_Forearm_63', times2, [[1.06, 0.22, 0], [1.06, 0.22, 0]]);
    this._addAdditiveBoneTrack(tracks, 'CC_Base_R_Forearm_89', times2, [[1.06, -0.22, 0], [1.06, -0.22, 0]]);

    return new THREE.AnimationClip('heroine_ride', d, tracks);
  }

  _transitionTo(name, fadeDuration = 0.2) {
    if (this.activeActionName === name || !this.actions[name]) return;
    const nextAction = this.actions[name];
    const prevAction = this.activeActionName ? this.actions[this.activeActionName] : null;
    if (nextAction.getEffectiveWeight() < 0.05) {
      nextAction.reset();
    }
    nextAction.enabled = true;
    nextAction.setEffectiveWeight(1.0);
    nextAction.play();
    if (prevAction && fadeDuration > 0) {
      prevAction.crossFadeTo(nextAction, fadeDuration, false);
    } else if (prevAction) {
      prevAction.stop();
    }
    this.activeActionName = name;
  }

  /**
   * Temporarily unhide model during initial WebGL shader compilation to prevent first-meet stutter.
   */
  setShaderWarmup(active) {
    if (!this.group) return;
    if (active) {
      this.group.visible = true;
      if (this.beaconMesh) this.beaconMesh.visible = true;
    } else {
      this._syncVisibility();
    }
  }

  setSuspended(suspended) {
    this.isSuspended = Boolean(suspended);
    this._syncVisibility();
  }

  _syncVisibility() {
    if (!this.group) return;
    if (this._mountedBike) {
      this.group.visible = !this.isSuspended || this.state === 'FOLLOWING';
      if (this.model) this.model.visible = true;
      if (this.contactShadow) this.contactShadow.visible = false;
      if (this.beaconMesh) this.beaconMesh.visible = false;
      return;
    }
    if (this._inVehicleAttached) {
      this.group.visible = false;
      if (this.contactShadow) this.contactShadow.visible = false;
      if (this.beaconMesh) this.beaconMesh.visible = false;
      return;
    }
    const visible = !this.isSuspended || this.state === 'FOLLOWING';
    this.group.visible = visible;
    if (this.model) this.model.visible = true;
    if (this.contactShadow) this.contactShadow.visible = visible;
    if (this.beaconMesh) this.beaconMesh.visible = visible && this.state === 'LOST';
  }

  _isFlatOpenCityPoint(x, z, checkSea = true) {
    if (!this.city) return null;
    if (checkSea && this.oceanSystem?.isExteriorSeaPoint(x, z)) return null;
    const gy = this.city.getGroundHeight(x, z, 80);
    if (gy === null || gy < 0.08 || gy > 1.85) return null;
    const gN = this.city.getGroundHeight(x, z + 0.7, gy + 0.8);
    const gS = this.city.getGroundHeight(x, z - 0.7, gy + 0.8);
    const gE = this.city.getGroundHeight(x + 0.7, z, gy + 0.8);
    const gW = this.city.getGroundHeight(x - 0.7, z, gy + 0.8);
    if (
      gN === null || gS === null || gE === null || gW === null ||
      Math.abs(gN - gy) > 0.25 || Math.abs(gS - gy) > 0.25 ||
      Math.abs(gE - gy) > 0.25 || Math.abs(gW - gy) > 0.25
    ) {
      return null;
    }
    if (!isSpotOpen(this.city, this.carManager, x, gy, z, this._hit)) return null;
    return gy;
  }

  _findRandomOpenCitySpot(refPos) {
    const b = this.city?.boundingBox;
    const hasPrevLost = this.citySpots.length > 0;
    const prevX = this.lostPosition.x;
    const prevZ = this.lostPosition.z;
    if (b) {
      const minX = b.min.x + 12;
      const spanX = Math.max(20, (b.max.x - 12) - minX);
      const minZ = b.min.z + 12;
      const spanZ = Math.max(20, (b.max.z - 12) - minZ);

      // Prefer clean radial band 48m–165m from refPos first (stops immediately on 1st valid hit)
      for (let attempt = 0; attempt < 180; attempt++) {
        let x, z;
        if (attempt < 110) {
          const ang = Math.random() * Math.PI * 2;
          const r = 48 + Math.random() * 117;
          x = refPos.x + Math.sin(ang) * r;
          z = refPos.z + Math.cos(ang) * r;
          if (x < minX || x > minX + spanX || z < minZ || z > minZ + spanZ) continue;
        } else {
          x = minX + Math.random() * spanX;
          z = minZ + Math.random() * spanZ;
          const dx = x - refPos.x;
          const dz = z - refPos.z;
          if (dx * dx + dz * dz < 48 * 48) continue;
        }
        if (hasPrevLost && (x - prevX) * (x - prevX) + (z - prevZ) * (z - prevZ) < 16 * 16) continue;
        const gy = this._isFlatOpenCityPoint(x, z, true);
        if (gy !== null) {
          const spot = { x, y: gy, z };
          if (this.citySpots.length < 24) this.citySpots.push(spot);
          return spot;
        }
      }
    }

    if (this.citySpots.length > 0) {
      return this.citySpots[Math.floor(Math.random() * this.citySpots.length)];
    }
    const streetBase = this.city.getStreetSpawnPoint();
    for (let k = 1; k <= 12; k++) {
      const tx = streetBase.x - k * 14;
      const tz = streetBase.z;
      const gy = this._isFlatOpenCityPoint(tx, tz, true);
      if (gy !== null) {
        const spot = { x: tx, y: gy, z: tz };
        this.citySpots.push(spot);
        return spot;
      }
    }
    return { x: streetBase.x - 42, y: streetBase.y, z: streetBase.z };
  }

  /**
   * Spawn the heroine at a fresh random street/plaza spot in the city in LOST state.
   * @param {THREE.Vector3|null} [avoidPos=null]
   */
  spawnRandomLost(avoidPos = null) {
    if (!this.model || !this.city) return;

    if (this.group.parent !== this.scene) {
      this.scene.add(this.group);
    }
    this._mountedBike = null;
    this._inVehicleAttached = false;
    this._wasInVehicle = false;
    this.state = 'LOST';
    this.currentWorld = this.city;
    this.isMoving = false;
    this.currentSpeed = 0;
    this.isInWater = false;
    this.isSwimming = false;
    this._settledOnLand = false;

    const refPos = avoidPos || this.city.getStreetSpawnPoint();
    const chosen = this._findRandomOpenCitySpot(refPos);

    this.lostPosition.set(chosen.x, chosen.y, chosen.z);
    this.group.position.copy(this.lostPosition);
    this.facingYaw = Math.random() * Math.PI * 2;
    this.group.rotation.set(0, this.facingYaw, 0);
    this.group.scale.set(1, 1, 1);
    this._restoreHierarchyAutoUpdate();
    this._lastGroundSampleX = chosen.x;
    this._lastGroundSampleZ = chosen.z;
    this._aiState = 'IDLE';
    this._hasGoal = false;
    this._goalCheckTimer = 0;
    this._prevHeroX = null;
    this._prevHeroZ = null;

    this._transitionTo('idle', 0.05);
    if (this.mixer) this.mixer.update(0);
    this._syncVisibility();
  }

  /**
   * Reset rescue state cleanly when Hero dies & respawns so she must be found again.
   */
  resetForNewRun(avoidPos = null) {
    this.spawnRandomLost(avoidPos);
  }

  _isGoalOpen(world, activeZone, x, gy, z, heroPos) {
    if (activeZone === 'city') {
      return !this.city || isSpotOpen(this.city, this.carManager, x, gy, z, this._hit);
    }
    const b = world?.boundingBox;
    if (b && !b.isEmpty()) {
      const m = 0.30;
      if (x < b.min.x + m || x > b.max.x - m || z < b.min.z + m || z > b.max.z - m) {
        return false;
      }
    }
    const bvh = world?.obstacleBVH;
    if (!bvh) return true;
    const ry = gy + 0.32;
    if (
      bvh.raycast(x, ry, z, 1, 0, 0, 0, 0.22, this._hit) ||
      bvh.raycast(x, ry, z, -1, 0, 0, 0, 0.22, this._hit) ||
      bvh.raycast(x, ry, z, 0, 0, 1, 0, 0.22, this._hit) ||
      bvh.raycast(x, ry, z, 0, 0, -1, 0, 0.22, this._hit)
    ) {
      return false;
    }
    if (heroPos) {
      const dx = x - heroPos.x;
      const dz = z - heroPos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.15 && bvh.raycast(heroPos.x, heroPos.y + 0.34, heroPos.z, dx / d, 0, dz / d, 0, d - 0.08, this._hit)) {
        return false;
      }
    }
    return true;
  }

  _placeNearHero(world, heroPos, heroYaw, checkCityObstacles = true) {
    const sinY = Math.sin(heroYaw);
    const cosY = Math.cos(heroYaw);
    const isHome = world !== this.city;
    // In SafeHouse, Hero spawns just inside the wall facing inward (+sinY/+cosY),
    // so place Heroine inward inside the room rather than behind the foyer wall.
    const offsets = isHome
      ? [
          [sinY * 0.48 + cosY * 0.24, cosY * 0.48 - sinY * 0.24],
          [sinY * 0.48 - cosY * 0.24, cosY * 0.48 + sinY * 0.24],
          [sinY * 0.62, cosY * 0.62],
          [-sinY * 0.36 + cosY * 0.22, -cosY * 0.36 - sinY * 0.22]
        ]
      : [
          [-sinY * 0.72 + cosY * 0.56, -cosY * 0.72 - sinY * 0.56],
          [-sinY * 0.72 - cosY * 0.56, -cosY * 0.72 + sinY * 0.56],
          [cosY * 0.55, -sinY * 0.55],
          [-sinY * 0.85, -cosY * 0.85]
        ];

    let placed = false;
    for (let i = 0; i < offsets.length; i++) {
      const tx = heroPos.x + offsets[i][0];
      const tz = heroPos.z + offsets[i][1];
      const gy = world.getGroundHeight
        ? world.getGroundHeight(tx, tz, heroPos.y + 1.15, !isHome)
        : heroPos.y;
      if (gy !== null && Math.abs(gy - heroPos.y) <= 1.35) {
        if ((!checkCityObstacles && !isHome) || this._isGoalOpen(world, isHome ? 'home' : 'city', tx, gy, tz, heroPos)) {
          this.group.position.set(tx, gy, tz);
          placed = true;
          break;
        }
      }
    }
    if (!placed && isHome && world?.spawnPoint) {
      const sx = world.spawnPoint.x;
      const sz = world.spawnPoint.z;
      const gy = world.getGroundHeight ? world.getGroundHeight(sx, sz, 0.85) : heroPos.y;
      this.group.position.set(sx, gy ?? heroPos.y, sz);
      placed = true;
    }
    if (!placed) {
      this.group.position.set(heroPos.x, heroPos.y, heroPos.z);
    }

    this.facingYaw = heroYaw;
    this.group.rotation.set(0, heroYaw, 0);
    this.group.scale.set(1, 1, 1);
    this._restoreHierarchyAutoUpdate();
    this.isMoving = false;
    this.currentSpeed = 0;
    this.isInWater = false;
    this.isSwimming = false;
    this._settledOnLand = false;
    this._stuckTimer = 0;
    this._lastGroundSampleX = this.group.position.x;
    this._lastGroundSampleZ = this.group.position.z;
    this._aiState = 'IDLE';
    this._aiTimer = 1.8 + Math.random() * 1.8;
    this._goalPos.copy(this.group.position);
    this._hasGoal = true;
    this._goalCheckTimer = 0;
    this._prevHeroX = heroPos.x;
    this._prevHeroZ = heroPos.z;
    this._heroVelX = 0;
    this._heroVelZ = 0;
    this._idleLookYaw = Math.atan2(heroPos.x - this.group.position.x, heroPos.z - this.group.position.z);
    this._transitionTo('idle', 0.05);
    if (this.mixer) this.mixer.update(0);
    this._syncVisibility();
  }

  /**
   * Keep rescued heroine synced cleanly across SafeHouse <-> City door transitions.
   * @param {'home'|'city'} zone
   * @param {object} world
   * @param {THREE.Vector3} heroPos
   * @param {number} heroYaw
   */
  onZoneTransition(zone, world, heroPos, heroYaw) {
    if (this.state === 'LOST') {
      this.setSuspended(zone === 'home');
      return;
    }
    this.currentWorld = world;
    this.isSuspended = false;
    this._mountedBike = null;
    this._inVehicleAttached = false;
    this._wasInVehicle = false;
    if (this.group.parent !== this.scene) {
      this.scene.add(this.group);
    }
    this._placeNearHero(world, heroPos, heroYaw, zone === 'city');
  }

  _triggerRescue(heroPos) {
    this.state = 'FOLLOWING';
    this.facingYaw = Math.atan2(
      heroPos.x - this.group.position.x,
      heroPos.z - this.group.position.z
    );
    this.group.rotation.y = this.facingYaw;
    this._syncVisibility();

    const line = RESCUE_LINES[Math.floor(Math.random() * RESCUE_LINES.length)];
    if (this._onRescueDialogue) {
      this._onRescueDialogue(line);
    }
  }

  _restoreHierarchyAutoUpdate() {
    this.group.traverse((n) => {
      if (!n.matrixAutoUpdate) {
        n.matrixAutoUpdate = true;
        n.updateMatrix();
      }
    });
  }

  /**
   * Shift smooth persistent companion formation (ahead-side / beside / close-behind).
   * Smoothly interpolated so she never zig-zags left/right frame-to-frame.
   */
  _pickFormationTarget() {
    this._lastSlotMode = (this._lastSlotMode + 1 + Math.floor(Math.random() * 2)) % 3;
    if (Math.random() < 0.35) this._formSide = -this._formSide;

    if (this._lastSlotMode === 0) {
      this._targetFormAngle = this._formSide * (0.52 + Math.random() * 0.28);
      this._targetFormDist = 0.68 + Math.random() * 0.20;
    } else if (this._lastSlotMode === 1) {
      this._targetFormAngle = this._formSide * (1.28 + Math.random() * 0.35);
      this._targetFormDist = 0.64 + Math.random() * 0.18;
    } else {
      this._targetFormAngle = this._formSide * (2.05 + Math.random() * 0.38);
      this._targetFormDist = 0.68 + Math.random() * 0.20;
    }
    this._modeSwitchTimer = 3.8 + Math.random() * 2.4;
  }

  /**
   * Compute smooth world-space target while running along Hero's travel vector,
   * or pick a single calm world stroll spot when hanging out near Hero.
   */
  _pickIndependentGoal(heroPos, activeZone, isAiming, heroSpeedSq, moveYaw, dt = 0.016, forceProbe = false) {
    const world = this.currentWorld || this.city;
    if (heroSpeedSq > 0.16 && !isAiming) {
      const dist = activeZone === 'home' ? Math.min(this._curFormDist, 0.70) : this._curFormDist;
      this._goalCheckTimer -= dt;

      let chosenAngOffset = this._cachedGoalAngleOffset;
      let chosenDist = this._cachedGoalDist;
      let tx = heroPos.x + Math.sin(moveYaw + chosenAngOffset) * chosenDist;
      let ty = heroPos.y;
      let tz = heroPos.z + Math.cos(moveYaw + chosenAngOffset) * chosenDist;

      // Validate obstacles via BVH only at ~8Hz (or on block), avoiding 1000+ raycasts/sec
      if (forceProbe || this._goalCheckTimer <= 0 || !this._hasGoal) {
        this._goalCheckTimer = 0.12;
        const sideSign = this._curFormAngle >= 0 ? 1 : -1;
        const pullBackAngle = sideSign * Math.min(Math.PI * 0.92, Math.abs(this._curFormAngle) + 0.72);
        const candidates = [
          [this._curFormAngle, dist],
          [pullBackAngle, 0.68],
          [Math.PI, 0.72],
          [-this._curFormAngle, dist]
        ];
        chosenAngOffset = Math.PI;
        chosenDist = activeZone === 'home' ? 0.38 : 0.68;
        tx = activeZone === 'home' ? heroPos.x : heroPos.x - Math.sin(moveYaw) * 0.68;
        tz = activeZone === 'home' ? heroPos.z : heroPos.z - Math.cos(moveYaw) * 0.68;
        for (let i = 0; i < candidates.length; i++) {
          const offset = candidates[i][0];
          const d = candidates[i][1];
          const gx = heroPos.x + Math.sin(moveYaw + offset) * d;
          const gz = heroPos.z + Math.cos(moveYaw + offset) * d;
          const gy = this._sampleWalkableGround(world, gx, gz, heroPos.y);
          const validY = gy !== null && Math.abs(gy - heroPos.y) <= 1.35;
          if (validY && this._isGoalOpen(world, activeZone, gx, gy, gz, heroPos)) {
            chosenAngOffset = offset;
            chosenDist = d;
            tx = gx;
            ty = gy;
            tz = gz;
            break;
          }
        }
        this._cachedGoalAngleOffset = chosenAngOffset;
        this._cachedGoalDist = chosenDist;
      }

      const jumpDistSq = (tx - this._goalPos.x) * (tx - this._goalPos.x) + (tz - this._goalPos.z) * (tz - this._goalPos.z);
      if (this._hasGoal && jumpDistSq < 12.0 * 12.0) {
        const gAlpha = 1 - Math.exp(-10.0 * dt);
        this._goalPos.x = THREE.MathUtils.lerp(this._goalPos.x, tx, gAlpha);
        this._goalPos.y = THREE.MathUtils.lerp(this._goalPos.y, ty, gAlpha);
        this._goalPos.z = THREE.MathUtils.lerp(this._goalPos.z, tz, gAlpha);
      } else {
        this._goalPos.set(tx, ty, tz);
        this._hasGoal = true;
      }
      return;
    }

    const minDist = activeZone === 'home' ? 0.52 : 0.60;
    const maxDist = activeZone === 'home' ? 0.84 : 1.02;

    for (let attempt = 0; attempt < 8; attempt++) {
      let worldAngle = Math.random() * Math.PI * 2;
      const dist = minDist + Math.random() * (maxDist - minDist);

      if (isAiming) {
        worldAngle = moveYaw + (Math.random() < 0.5 ? 1 : -1) * (2.15 + Math.random() * 0.60);
      }

      const gx = heroPos.x + Math.sin(worldAngle) * dist;
      const gz = heroPos.z + Math.cos(worldAngle) * dist;
      const gy = this._sampleWalkableGround(this.currentWorld || this.city, gx, gz, heroPos.y);
      if (gy !== null && Math.abs(gy - heroPos.y) <= 1.35) {
        if (this._isGoalOpen(this.currentWorld || this.city, activeZone, gx, gy, gz, heroPos)) {
          this._goalPos.set(gx, gy, gz);
          this._hasGoal = true;
          return;
        }
      }
    }

    if (activeZone === 'home') {
      this._goalPos.copy(this.group.position);
    } else {
      const fallbackAngle = Math.random() * Math.PI * 2;
      this._goalPos.set(
        heroPos.x + Math.sin(fallbackAngle) * 0.68,
        heroPos.y,
        heroPos.z + Math.cos(fallbackAngle) * 0.68
      );
    }
    this._hasGoal = true;
  }

  _attachToBike(activeBike) {
    if (this._mountedBike === activeBike) return;
    this._mountedBike = activeBike;
    this._inVehicleAttached = true;
    this._restoreHierarchyAutoUpdate();
    if (activeBike.riderMount) {
      activeBike.riderMount.add(this.group);
      this.group.position.set(0, 0.058, -0.118);
      this.group.rotation.set(0, 0, 0);
      this.group.scale.set(1, 1, 1);
    }
    this.isMoving = false;
    this.isInWater = false;
    this.isSwimming = false;
    this._transitionTo('ride', 0.08);
    if (this.mixer) this.mixer.update(0.04);
    this._syncVisibility();
  }

  _attachToEnclosedVehicle(vehicle) {
    if (this._mountedBike) {
      this.scene.add(this.group);
      this._mountedBike = null;
      this._restoreHierarchyAutoUpdate();
    }
    this._inVehicleAttached = true;
    this.group.position.copy(vehicle.group.position);
    this.facingYaw = vehicle.yaw ?? this.facingYaw;
    this.isMoving = false;
    this.isInWater = false;
    this.isSwimming = false;
    this._syncVisibility();
  }

  _detachFromVehicleNearHero(hero) {
    const wasAttached = this._inVehicleAttached || Boolean(this._mountedBike);
    if (this.group.parent !== this.scene) {
      this.scene.add(this.group);
    }
    this._mountedBike = null;
    this._inVehicleAttached = false;
    this.group.scale.set(1, 1, 1);
    this._restoreHierarchyAutoUpdate();

    if (!wasAttached) return;
    this._placeNearHero(this.currentWorld || this.city, hero.getPosition(), hero.facingYaw, true);
  }

  _sampleWalkableGround(world, x, z, refY) {
    if (!world?.getGroundHeight) return null;
    if (this.currentWorld === this.city) {
      return world.getGroundHeight(x, z, refY + 0.95, true);
    }
    return world.getGroundHeight(x, z, 0.85);
  }

  _syncGroundAndWater(dt, world) {
    const pos = this.group.position;
    const dx = pos.x - this._lastGroundSampleX;
    const dz = pos.z - this._lastGroundSampleZ;
    const movedEnough = dx * dx + dz * dz > GROUND_SAMPLE_STEP_SQ;

    if (!movedEnough && this._settledOnLand && !this.isInWater) {
      return;
    }

    this._lastGroundSampleX = pos.x;
    this._lastGroundSampleZ = pos.z;
    const floorY = this._sampleWalkableGround(world, pos.x, pos.z, pos.y);
    const os = this.currentWorld === this.city ? this.oceanSystem : null;

    if (os && os.mesh?.visible) {
      const waveH = os.getWaveHeight(pos.x, pos.z);
      const swimSurfaceY = waveH - 0.41;
      const inOuterSea = floorY === null
        ? os.isExteriorSeaPoint(pos.x, pos.z)
        : (floorY < swimSurfaceY - 0.04 && os.isExteriorSeaPoint(pos.x, pos.z));

      if (inOuterSea) {
        this._settledOnLand = false;
        const solidFloor = floorY !== null && Number.isFinite(floorY) ? floorY : os.seaFloorY;
        if (solidFloor < swimSurfaceY - 0.04) {
          this._swimBobTime += dt * (this.isMoving ? 4.2 : 2.1);
          const targetY = swimSurfaceY + Math.sin(this._swimBobTime) * 0.025;
          pos.y = THREE.MathUtils.lerp(pos.y, targetY, 1 - Math.exp(-6.0 * dt));
          this.isSwimming = true;
          this.isInWater = true;
        } else {
          pos.y = THREE.MathUtils.lerp(pos.y, solidFloor, 1 - Math.exp(-15.0 * dt));
          this.isSwimming = false;
          this.isInWater = solidFloor < waveH - 0.08;
        }
        return;
      }
    }

    if (floorY !== null && Number.isFinite(floorY)) {
      const rate = floorY > pos.y + 0.08 ? 11.5 : 18.0;
      pos.y = THREE.MathUtils.lerp(pos.y, floorY, 1 - Math.exp(-rate * dt));
      this._settledOnLand = !this.isMoving && Math.abs(pos.y - floorY) < 0.002;
    }
    this.isSwimming = false;
    this.isInWater = false;
    if (!Number.isFinite(pos.y)) pos.y = 1.0;
  }

  /**
   * Handle LOST state discovery, rescue ring pulse, look-at, and distance LOD.
   */
  _updateLost(dt, heroPos, activeVehicle, activeZone) {
    if (activeZone === 'home') {
      this.setSuspended(true);
      return;
    }
    if (this.isSuspended) {
      this.setSuspended(false);
    }

    const focus = activeVehicle ? activeVehicle.group.position : heroPos;
    const gp = this.group.position;
    const dx = focus.x - gp.x;
    const dz = focus.z - gp.z;
    const distSq = dx * dx + dz * dz;

    if (distSq <= RESCUE_RADIUS * RESCUE_RADIUS && Math.abs(focus.y - gp.y) <= 2.4) {
      this._triggerRescue(focus);
      return;
    }

    if (this.beaconMesh) {
      this._beaconPulse += dt * 3.8;
      const pulse = 0.88 + Math.sin(this._beaconPulse) * 0.16;
      this.beaconMesh.scale.setScalar(pulse);
      this.beaconMesh.material.opacity = 0.48 + Math.sin(this._beaconPulse) * 0.24;
    }

    const showLostModel = distSq < LOST_MODEL_LOD_SQ;
    if (this.model && this.model.visible !== showLostModel) {
      this.model.visible = showLostModel;
      if (this.contactShadow) this.contactShadow.visible = showLostModel;
    }

    if (distSq < 18 * 18) {
      const lookYaw = Math.atan2(dx, dz);
      this.facingYaw = lerpAngle(this.facingYaw, lookYaw, 1 - Math.exp(-5.0 * dt));
      this.group.rotation.y = this.facingYaw;
    }

    if (distSq < LOST_ANIM_LOD_SQ && this.mixer) {
      this._transitionTo('idle', 0.2);
      this.mixer.update(dt);
    }
  }

  /**
   * Estimate Hero's smoothed world displacement velocity without coupling to A/D pure turns.
   * @returns {number} Smoothed squared horizontal speed.
   */
  _updateHeroVelocity(dt, heroPos) {
    if (this._prevHeroX === null || dt <= 1e-5) {
      this._prevHeroX = heroPos.x;
      this._prevHeroZ = heroPos.z;
    }
    const safeDt = Math.max(dt, 0.008);
    const rawVx = (heroPos.x - this._prevHeroX) / safeDt;
    const rawVz = (heroPos.z - this._prevHeroZ) / safeDt;
    this._prevHeroX = heroPos.x;
    this._prevHeroZ = heroPos.z;

    const rawSpeedSq = rawVx * rawVx + rawVz * rawVz;
    const velAlpha = 1 - Math.exp(-(rawSpeedSq < 0.04 ? 14.0 : 7.5) * dt);
    this._heroVelX = THREE.MathUtils.lerp(this._heroVelX, rawVx, velAlpha);
    this._heroVelZ = THREE.MathUtils.lerp(this._heroVelZ, rawVz, velAlpha);
    return this._heroVelX * this._heroVelX + this._heroVelZ * this._heroVelZ;
  }

  /**
   * Resolve building/city obstacles and active vehicle hull collisions cleanly around gp.
   */
  _resolveAllCollisions(world, activeZone, gp, bikeManager, helicopterManager, planeManager, boatManager) {
    if (activeZone !== 'city') return;
    if (this.carManager) this.carManager.resolveCarCollisions(gp, this.collisionRadius);
    if (bikeManager) bikeManager.resolveBikeCollisions(gp, this.collisionRadius);
    if (helicopterManager) helicopterManager.resolveCollisions(gp, this.collisionRadius);
    if (planeManager) planeManager.resolveCollisions(gp, this.collisionRadius);
    if (boatManager) boatManager.resolveHeroCollision(gp, this.collisionRadius);
  }

  /**
   * Advance independent world-space companion state machine (FOLLOW / IDLE / STROLL).
   */
  _updateAutonomousAI(dt, heroPos, hYaw, activeZone, isAiming, dxHero, dzHero, heroDistSq, heroSpeedSq, heroTravelYaw, heroWorldMoving, blockedAimCone) {
    if (heroDistSq > FOLLOW_TRIGGER_SQ || (heroWorldMoving && heroDistSq > 0.82 * 0.82) || blockedAimCone) {
      this._aiState = 'FOLLOW';
      if (heroWorldMoving && !isAiming) {
        this._pickIndependentGoal(heroPos, activeZone, false, heroSpeedSq, heroTravelYaw, dt);
        return;
      }
      this._goalRefreshTimer -= dt;
      const gx = this._goalPos.x - heroPos.x;
      const gz = this._goalPos.z - heroPos.z;
      if (this._goalRefreshTimer <= 0 || gx * gx + gz * gz > 1.15 * 1.15 || blockedAimCone) {
        this._pickIndependentGoal(heroPos, activeZone, isAiming, heroSpeedSq, isAiming ? hYaw : heroTravelYaw, dt);
        this._goalRefreshTimer = 0.45;
      }
      return;
    }

    if (this._aiState === 'FOLLOW' && heroWorldMoving) {
      this._pickIndependentGoal(heroPos, activeZone, isAiming, heroSpeedSq, isAiming ? hYaw : heroTravelYaw, dt);
      return;
    }

    if (this._aiState === 'IDLE') {
      this._aiTimer -= dt;
      if (this._aiTimer <= 0) {
        if (Math.random() < 0.72) {
          this._pickIndependentGoal(heroPos, activeZone, isAiming, 0, this.facingYaw);
          this._aiState = 'STROLL';
          this._aiTimer = 2.4 + Math.random() * 1.6;
        } else {
          this._idleLookYaw = Math.random() < 0.65
            ? Math.atan2(dxHero, dzHero)
            : this.facingYaw + (Math.random() - 0.5) * 1.4;
          this._aiTimer = 2.6 + Math.random() * 2.4;
        }
      }
    } else if (this._aiState === 'STROLL') {
      this._aiTimer -= dt;
      if (this._aiTimer <= 0) {
        this._aiState = 'IDLE';
        this._aiTimer = 3.0 + Math.random() * 3.0;
        this._idleLookYaw = Math.atan2(dxHero, dzHero);
      }
    }
  }

  /**
   * Step running/strolling movement toward _goalPos with obstacle avoidance and Hero spacing.
   */
  _stepLocomotion(dt, world, activeZone, heroPos, dxHero, dzHero, heroDistSq, heroSpeedSq, heroTravelYaw, isAiming, heroWorldMoving, keepRunningAlongHero, goalDistSq, bikeManager, helicopterManager, planeManager, boatManager) {
    const gp = this.group.position;
    const dist = Math.sqrt(goalDistSq);
    const nearSyncedGoal = keepRunningAlongHero && dist < 0.14;
    let dirX = nearSyncedGoal ? Math.sin(heroTravelYaw) : (dist > 1e-4 ? (this._goalPos.x - gp.x) / dist : Math.sin(heroTravelYaw));
    let dirZ = nearSyncedGoal ? Math.cos(heroTravelYaw) : (dist > 1e-4 ? (this._goalPos.z - gp.z) / dist : Math.cos(heroTravelYaw));

    // Tangential detour around Hero's personal space when straight path crosses through Hero
    const hRelLen = Math.sqrt(heroDistSq);
    if (!nearSyncedGoal && hRelLen < 0.62 && hRelLen > 1e-4 && (dirX * dxHero + dirZ * dzHero) > 0.22 * hRelLen) {
      const perpX = (-dzHero / hRelLen) * this._avoidSign;
      const perpZ = (dxHero / hRelLen) * this._avoidSign;
      dirX = dirX * 0.25 + perpX * 0.95;
      dirZ = dirZ * 0.25 + perpZ * 0.95;
      const nLen = Math.hypot(dirX, dirZ) || 1;
      dirX /= nLen;
      dirZ /= nLen;
    }

    let desiredSpeed;
    if (this._aiState === 'STROLL') {
      desiredSpeed = 1.65;
    } else if (heroWorldMoving) {
      const catchup = Math.sqrt(heroSpeedSq) + THREE.MathUtils.clamp((dist - 0.14) * 2.0, -0.25, 1.45);
      desiredSpeed = THREE.MathUtils.clamp(catchup, 1.85, this.sprintSpeed);
    } else {
      desiredSpeed = heroDistSq > 2.2 * 2.2 ? this.sprintSpeed : this.walkSpeed;
    }

    const speed = desiredSpeed * (this.isSwimming ? 0.65 : (this.isInWater ? 0.78 : 1.0));
    this.currentSpeed = THREE.MathUtils.lerp(this.currentSpeed, speed, 1 - Math.exp(-12 * dt));
    this.isMoving = true;

    const preX = gp.x;
    const preZ = gp.z;
    const stepDist = nearSyncedGoal ? (this.currentSpeed * dt) : Math.min(dist, this.currentSpeed * dt);
    this._moveDelta.set(dirX * stepDist, 0, dirZ * stepDist);
    world?.resolveHorizontalCollision?.(gp, this._moveDelta, this.collisionRadius);
    gp.x += this._moveDelta.x;
    gp.z += this._moveDelta.z;
    this._resolveAllCollisions(world, activeZone, gp, bikeManager, helicopterManager, planeManager, boatManager);

    const actualMoved = Math.hypot(gp.x - preX, gp.z - preZ);
    const goalProgress = dist - Math.hypot(this._goalPos.x - gp.x, this._goalPos.z - gp.z);
    const blocked = stepDist > 0.015 && (actualMoved < stepDist * 0.35 || (!keepRunningAlongHero && goalProgress < stepDist * 0.25));

    if (blocked && dist > 0.28) {
      this._stuckTimer += dt;
      const sideStep = this.currentSpeed * dt * 0.85;
      this._moveDelta.set(-dirZ * sideStep * this._avoidSign, 0, dirX * sideStep * this._avoidSign);
      world?.resolveHorizontalCollision?.(gp, this._moveDelta, this.collisionRadius);
      gp.x += this._moveDelta.x;
      gp.z += this._moveDelta.z;
      this._resolveAllCollisions(world, activeZone, gp, bikeManager, helicopterManager, planeManager, boatManager);

      if (this._stuckTimer > 0.35 && Math.hypot(gp.x - preX, gp.z - preZ) < stepDist * 0.25) {
        this._avoidSign = -this._avoidSign;
      }
      if ((this._aiState === 'STROLL' || (!heroWorldMoving && heroDistSq <= FOLLOW_TRIGGER_SQ)) && this._stuckTimer > 0.32) {
        this._aiState = 'IDLE';
        this._aiTimer = 2.8 + Math.random() * 2.4;
        this._idleLookYaw = Math.atan2(dxHero, dzHero);
        this._stuckTimer = 0;
      } else if (this._stuckTimer > 1.15) {
        this._pickIndependentGoal(heroPos, activeZone, isAiming, heroSpeedSq, heroTravelYaw, dt, true);
        if (heroDistSq > 4.0 * 4.0) {
          gp.copy(this._goalPos);
        } else {
          this._aiState = 'IDLE';
          this._aiTimer = 2.0;
        }
        this._stuckTimer = 0;
      }
    } else {
      this._stuckTimer = 0;
    }

    // Soft separation from Hero
    const hdx = gp.x - heroPos.x;
    const hdz = gp.z - heroPos.z;
    const minSep = activeZone === 'home' ? 0.34 : 0.44;
    const hDistSq = hdx * hdx + hdz * hdz;
    if (hDistSq < minSep * minSep && hDistSq > 1e-6) {
      const hDist = Math.sqrt(hDistSq);
      const push = minSep - hDist;
      gp.x += (hdx / hDist) * push;
      gp.z += (hdz / hDist) * push;
    }

    const moveYaw = (keepRunningAlongHero && dist < 0.28) ? heroTravelYaw : Math.atan2(dirX, dirZ);
    const desiredDelta = wrapAngle(moveYaw - this.facingYaw) * (1 - Math.exp(-6.5 * dt));
    const maxYawStep = Math.min(0.16, 3.6 * dt);
    this.facingYaw += THREE.MathUtils.clamp(desiredDelta, -maxYawStep, maxYawStep);
    this.group.rotation.y = this.facingYaw;

    this._settledOnLand = false;
    this._syncGroundAndWater(dt, world);
    this._transitionTo('run', 0.16);
    if (this.actions.run) {
      this.actions.run.timeScale = THREE.MathUtils.clamp(this.currentSpeed / 2.75, 0.56, 1.36);
    }
  }

  /**
   * Decelerate cleanly and play living idle (or water tread if swimming) while stationary.
   */
  _settleToIdle(dt, world) {
    this._stuckTimer = 0;
    this.isMoving = false;
    this.currentSpeed *= Math.exp(-14 * dt);
    if (this.currentSpeed < 0.05) this.currentSpeed = 0;

    this.facingYaw = lerpAngle(this.facingYaw, this._idleLookYaw, 1 - Math.exp(-4.5 * dt));
    this.group.rotation.y = this.facingYaw;
    this._syncGroundAndWater(dt, world);

    if (this.isSwimming) {
      this._transitionTo('run', 0.22);
      if (this.actions.run) this.actions.run.timeScale = 0.48;
    } else {
      this._transitionTo('idle', 0.22);
    }
  }

  /**
   * Per-frame discovery, follow AI, vehicle accompaniment, and animation LOD.
   * @param {number} dt
   * @param {object} ctx
   */
  update(dt, {
    hero,
    world,
    activeZone,
    isAiming = false,
    activeVehicle = null,
    activeBike = null,
    helicopterManager = null,
    planeManager = null,
    bikeManager = null,
    boatManager = null,
    isDead = false
  }) {
    if (!this.model || !hero || isDead) return;

    this.currentWorld = world || this.city;
    const heroPos = hero.getPosition();

    if (this.state === 'LOST') {
      this._updateLost(dt, heroPos, activeVehicle, activeZone);
      return;
    }

    const inVehicleNow = Boolean(activeZone === 'city' && (activeVehicle || activeBike));
    if (inVehicleNow) {
      this._wasInVehicle = true;
      if (activeBike) {
        this._attachToBike(activeBike);
        if (this.mixer) this.mixer.update(dt);
      } else if (activeVehicle) {
        this._attachToEnclosedVehicle(activeVehicle);
      }
      return;
    }

    if (this._wasInVehicle) {
      this._wasInVehicle = false;
      this._detachFromVehicleNearHero(hero);
    }

    const gp = this.group.position;
    const hYaw = hero.facingYaw;
    const heroSpeedSq = this._updateHeroVelocity(dt, heroPos);
    const heroTravelYaw = heroSpeedSq > 0.16 ? Math.atan2(this._heroVelX, this._heroVelZ) : this.facingYaw;

    const dxHero = heroPos.x - gp.x;
    const dzHero = heroPos.z - gp.z;
    const heroDistSq = dxHero * dxHero + dzHero * dzHero;

    const warpThresholdSq = activeZone === 'home' ? 4.5 * 4.5 : WARP_THRESHOLD_SQ;
    if (heroDistSq > warpThresholdSq || Math.abs(heroPos.y - gp.y) > 8.0) {
      this._pickIndependentGoal(heroPos, activeZone, isAiming, heroSpeedSq, isAiming ? hYaw : heroTravelYaw, dt, true);
      gp.copy(this._goalPos);
      if (activeZone === 'city' && this.oceanSystem?.isExteriorSeaPoint(gp.x, gp.z)) {
        gp.y = Math.max(gp.y, this.oceanSystem.getWaveHeight(gp.x, gp.z) - 0.41);
      }
      this.facingYaw = Math.atan2(heroPos.x - gp.x, heroPos.z - gp.z);
      this.group.rotation.y = this.facingYaw;
      this._lastGroundSampleX = gp.x;
      this._lastGroundSampleZ = gp.z;
      this._settledOnLand = false;
      this.isMoving = false;
      this.currentSpeed = 0;
      this._aiState = 'IDLE';
      this._aiTimer = 2.0;
      this._transitionTo('idle', 0.12);
      if (this.mixer) this.mixer.update(dt);
      return;
    }

    if (!this._hasGoal) {
      this._goalPos.copy(gp);
      this._hasGoal = true;
    }

    this._modeSwitchTimer -= dt;
    if (this._modeSwitchTimer <= 0) {
      this._pickFormationTarget();
    }
    this._curFormAngle = lerpAngle(this._curFormAngle, this._targetFormAngle, 1 - Math.exp(-1.15 * dt));
    this._curFormDist = THREE.MathUtils.lerp(this._curFormDist, this._targetFormDist, 1 - Math.exp(-1.6 * dt));

    let blockedAimCone = false;
    if (isAiming && heroDistSq < 1.15 * 1.15) {
      const relDot = (-dxHero * Math.sin(hYaw)) + (-dzHero * Math.cos(hYaw));
      if (relDot > 0.35) blockedAimCone = true;
    }

    const heroWorldMoving = heroSpeedSq >= 0.22;
    this._updateAutonomousAI(
      dt, heroPos, hYaw, activeZone, isAiming, dxHero, dzHero,
      heroDistSq, heroSpeedSq, heroTravelYaw, heroWorldMoving, blockedAimCone
    );

    const toGoalX = this._goalPos.x - gp.x;
    const toGoalZ = this._goalPos.z - gp.z;
    const goalDistSq = toGoalX * toGoalX + toGoalZ * toGoalZ;

    if (this._aiState === 'FOLLOW' && !heroWorldMoving && (goalDistSq <= GOAL_STOP_SQ || heroDistSq <= 0.96 * 0.96) && heroDistSq <= FOLLOW_TRIGGER_SQ) {
      this._aiState = 'IDLE';
      this._aiTimer = 2.8 + Math.random() * 2.8;
      this._idleLookYaw = Math.atan2(dxHero, dzHero);
    } else if (this._aiState === 'STROLL' && goalDistSq <= GOAL_STOP_SQ) {
      this._aiState = 'IDLE';
      this._aiTimer = 3.2 + Math.random() * 3.0;
      this._idleLookYaw = Math.random() < 0.7 ? Math.atan2(dxHero, dzHero) : this.facingYaw;
    }

    const keepRunningAlongHero = this._aiState === 'FOLLOW' && heroWorldMoving;
    if (this._aiState !== 'IDLE' && (goalDistSq > GOAL_STOP_SQ || keepRunningAlongHero)) {
      this._stepLocomotion(
        dt, world, activeZone, heroPos, dxHero, dzHero, heroDistSq, heroSpeedSq,
        heroTravelYaw, isAiming, heroWorldMoving, keepRunningAlongHero, goalDistSq,
        bikeManager, helicopterManager, planeManager, boatManager
      );
    } else {
      this._settleToIdle(dt, world);
    }

    if (this.mixer) {
      if (!this.isMoving && heroDistSq > 64) {
        this._idleAnimAccum += dt;
        if (this._idleAnimAccum >= 0.04) {
          this.mixer.update(this._idleAnimAccum);
          this._idleAnimAccum = 0;
        }
      } else {
        this._idleAnimAccum = 0;
        this.mixer.update(dt);
      }
    }
  }

  /**
   * Compute lightweight HUD tracker info (distance & camera-relative directional angle).
   * Zero allocations.
   */
  getHudStatus(hero, cameraYaw = 0, activeVehicle = null) {
    const refPos = activeVehicle ? activeVehicle.group.position : (hero ? hero.getPosition() : null);
    if (!refPos || !this.model) {
      this._hudSnapshot.state = this.state;
      this._hudSnapshot.distanceM = 0;
      this._hudSnapshot.angleRad = 0;
      return this._hudSnapshot;
    }

    if (this._mountedBike) {
      this.group.getWorldPosition(this._worldPos);
    } else {
      this._worldPos.copy(this.group.position);
    }

    const dx = this._worldPos.x - refPos.x;
    const dz = this._worldPos.z - refPos.z;
    const dist = Math.hypot(dx, dz);

    // Direction angle relative to camera forward (+sin(yaw), +cos(yaw)) and screen right (-cos(yaw), +sin(yaw))
    const fwdX = Math.sin(cameraYaw);
    const fwdZ = Math.cos(cameraYaw);
    const rightX = -Math.cos(cameraYaw);
    const rightZ = Math.sin(cameraYaw);
    const forwardDot = dx * fwdX + dz * fwdZ;
    const rightDot = dx * rightX + dz * rightZ;

    this._hudSnapshot.state = this.state;
    this._hudSnapshot.inVehicle = this._inVehicleAttached;
    this._hudSnapshot.distanceM = Math.round(dist * 1.8); // Match vehicle km/h human scale
    this._hudSnapshot.angleRad = Math.atan2(rightDot, forwardDot);
    return this._hudSnapshot;
  }

  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      if (this.model) this.mixer.uncacheRoot(this.model);
    }
    this._restBones.clear();
    if (this.model) {
      this.model.traverse((child) => {
        if (!child.isMesh) return;
        child.geometry?.dispose?.();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat) continue;
          mat.map?.dispose?.();
          mat.dispose?.();
        }
      });
    }
    if (this.contactShadow) {
      this.contactShadow.geometry?.dispose?.();
      this.contactShadow.material?.dispose?.();
    }
    if (this.beaconMesh) {
      this.beaconMesh.geometry.dispose();
      this.beaconMesh.material.dispose();
    }
    this.scene.remove(this.group);
  }
}
