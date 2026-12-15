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

const MIXAMORIG_CHAIN = [
  'mixamorigHips_01',
  'mixamorigSpine_02', 'mixamorigSpine1_03', 'mixamorigSpine2_04',
  'mixamorigNeck_05', 'mixamorigHead_06',
  'mixamorigLeftShoulder_08', 'mixamorigLeftArm_09', 'mixamorigLeftForeArm_010', 'mixamorigLeftHand_011',
  'mixamorigRightShoulder_031', 'mixamorigRightArm_032', 'mixamorigRightForeArm_033', 'mixamorigRightHand_034',
  'mixamorigLeftUpLeg_055', 'mixamorigLeftLeg_056', 'mixamorigLeftFoot_057', 'mixamorigLeftToeBase_058',
  'mixamorigRightUpLeg_060', 'mixamorigRightLeg_061', 'mixamorigRightFoot_062', 'mixamorigRightToeBase_063'
];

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
    this._rideSettled = false;
    this._rideFadeTimer = 0;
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
    this.actions = { idle: null, run: null, ride: null, dance: null };
    this.activeActionName = null;
    this.isDancing = false;
    this._bindBones = new Map();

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
    this._qLocal = new THREE.Quaternion();
    this._qParent = new THREE.Quaternion();
    this._euler = new THREE.Euler();
    this._goalCandidates = [[0, 0], [0, 0], [0, 0], [0, 0]];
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
      console.warn('[HeroineManager] ag3.glb missing scene.');
      return;
    }

    this.model = gltf.scene;
    let widgetNodes = null;
    this.model.traverse((n) => {
      if (n.name?.startsWith('cs_')) (widgetNodes ||= []).push(n);
    });
    if (widgetNodes) {
      for (let i = 0; i < widgetNodes.length; i++) widgetNodes[i].parent?.remove(widgetNodes[i]);
    }

    // Extract Bind T-Pose matrices at raw unscaled coordinates FIRST so _buildPoseClipFromBind matches skeleton.boneInverses 1:1
    this.model.updateMatrixWorld(true);
    const m4 = new THREE.Matrix4();
    const invM4 = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const aniso = Math.min(this.maxAnisotropy, 4);
    this.model.traverse((child) => {
      if (child.isSkinnedMesh && child.skeleton) {
        const bones = child.skeleton.bones;
        const invs = child.skeleton.boneInverses;
        for (let i = 0; i < bones.length; i++) {
          const b = bones[i];
          if (this._bindBones.has(b.name) || !invs[i]) continue;
          invM4.copy(invs[i]).invert();
          m4.multiplyMatrices(child.bindMatrix, invM4);
          m4.decompose(p, q, s);
          this._bindBones.set(b.name, { node: b, bindWorldQ: q.clone() });
        }
      }
      if (child.isMesh) {
        child.castShadow = !this.isMobile;
        child.receiveShadow = !this.isMobile;
        child.frustumCulled = !child.isSkinnedMesh;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat) continue;
          if (mat.map && mat.map.anisotropy !== aniso) {
            mat.map.anisotropy = aniso;
          }
          mat.depthWrite = true;
          mat.shadowSide = THREE.FrontSide;
        }
      }
    });

    const rawBox = new THREE.Box3().setFromObject(this.model);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const scale = rawSize.y > 0.0001 ? this.targetHeight / rawSize.y : 1.0;
    this.model.scale.setScalar(scale);
    this.model.position.set(0, -rawBox.min.y * scale + 0.008, 0);
    this.model.updateMatrixWorld(true);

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

    const reg = (name, clip) => {
      if (!clip) return;
      const act = this.mixer.clipAction(clip);
      act.setLoop(THREE.LoopRepeat, Infinity);
      act.enabled = true;
      this.actions[name] = act;
    };

    const danceClip = clips.find((c) => /dance/i.test(c.name)) || null;
    const runClip = clips.find((c) => /run/i.test(c.name)) || clips.find((c) => c !== danceClip) || null;
    reg('dance', danceClip);
    reg('run', runClip);
    reg('idle', this._createIdleClip());
    reg('ride', this._createPillionRideClip());

    this._bindBones.clear();
    this._transitionTo('idle', 0.0);
    this.mixer.update(0);
  }

  /**
   * Build an anatomical clip from character-space Euler deltas around the model's exact Bind T-Pose
   * (zero gimbal/bone-roll distortion on Blender Mixamo rigs like ag3.glb).
   */
  _buildPoseClipFromBind(clipName, duration, times, keyPoses) {
    const hipInfo = this._bindBones.get('mixamorigHips_01');
    const tracks = [];
    if (!hipInfo?.node?.parent) return new THREE.AnimationClip(clipName, duration, tracks);

    const parentScaleY = hipInfo.node.parent.scale.y || 1;
    const rawHipLocal = hipInfo.node.position;
    hipInfo.node.parent.getWorldQuaternion(this._qParent);
    const hipPosVals = [];
    const perBoneQuats = new Map();
    for (let i = 0; i < MIXAMORIG_CHAIN.length; i++) {
      const bn = MIXAMORIG_CHAIN[i];
      if (this._bindBones.has(bn)) perBoneQuats.set(bn, []);
    }

    const frameWorldQ = new Map();
    for (let f = 0; f < times.length; f++) {
      const pose = keyPoses[f];
      const off = pose.hipOffset;
      hipPosVals.push(
        rawHipLocal.x + (off ? off[0] / parentScaleY : 0),
        rawHipLocal.y - (off ? off[2] / parentScaleY : 0),
        rawHipLocal.z + (off ? off[1] / parentScaleY : 0)
      );

      frameWorldQ.clear();
      for (let i = 0; i < MIXAMORIG_CHAIN.length; i++) {
        const bn = MIXAMORIG_CHAIN[i];
        const info = this._bindBones.get(bn);
        if (!info) continue;
        const e = pose[bn];
        if (e) {
          this._euler.set(e[0], e[1], e[2], 'YXZ');
          this._qDelta.setFromEuler(this._euler);
          this._qBase.copy(this._qDelta).multiply(info.bindWorldQ).normalize();
        } else {
          this._qBase.copy(info.bindWorldQ);
        }
        let fq = frameWorldQ.get(bn);
        if (!fq) { fq = new THREE.Quaternion(); frameWorldQ.set(bn, fq); }
        fq.copy(this._qBase);

        const pQuat = frameWorldQ.get(info.node.parent?.name) || this._qParent;
        this._qLocal.copy(pQuat).invert().multiply(this._qBase).normalize();
        perBoneQuats.get(bn).push(this._qLocal.x, this._qLocal.y, this._qLocal.z, this._qLocal.w);
      }
    }

    tracks.push(new THREE.VectorKeyframeTrack('mixamorigHips_01.position', times, hipPosVals));
    for (const [bn, vals] of perBoneQuats) {
      tracks.push(new THREE.QuaternionKeyframeTrack(`${bn}.quaternion`, times, vals));
    }
    return new THREE.AnimationClip(clipName, duration, tracks);
  }

  _createIdleClip() {
    const d = 4.8;
    const times = [0, d * 0.25, d * 0.5, d * 0.75, d];
    // Relaxed natural standing idle: drop A-pose arms comfortably down alongside hips & thighs
    const pA = {
      hipOffset: [-0.008, 0.012, 0],
      mixamorigHips_01: [0.02, -0.05, -0.03],
      mixamorigSpine_02: [-0.02, 0.03, 0.02],
      mixamorigSpine2_04: [0.04, 0.04, 0.01],
      mixamorigHead_06: [-0.02, 0.16, -0.02],
      mixamorigLeftShoulder_08: [0, 0, -0.08],
      mixamorigRightShoulder_031: [0, 0, 0.08],
      mixamorigLeftArm_09: [-0.04, -0.05, -0.44],
      mixamorigRightArm_032: [-0.04, 0.05, 0.44],
      mixamorigLeftForeArm_010: [-0.10, -0.16, 0],
      mixamorigRightForeArm_033: [-0.10, 0.16, 0],
      mixamorigLeftUpLeg_055: [-0.05, 0.06, 0.04],
      mixamorigRightUpLeg_060: [-0.02, -0.04, -0.04],
      mixamorigLeftLeg_056: [0.08, 0, 0],
      mixamorigRightLeg_061: [0.05, 0, 0]
    };
    const pMid = {
      ...pA,
      hipOffset: [0, 0.015, 0],
      mixamorigHips_01: [0.03, 0.0, 0.0],
      mixamorigSpine2_04: [0.01, 0.0, 0.0],
      mixamorigHead_06: [0.01, 0.0, 0.01],
      mixamorigLeftArm_09: [-0.07, -0.06, -0.42],
      mixamorigRightArm_032: [-0.07, 0.06, 0.42]
    };
    const pB = {
      ...pA,
      hipOffset: [0.008, 0.012, 0],
      mixamorigHips_01: [0.01, 0.05, 0.03],
      mixamorigSpine_02: [-0.02, -0.04, -0.02],
      mixamorigSpine2_04: [0.04, -0.04, -0.01],
      mixamorigHead_06: [-0.03, -0.16, 0.02],
      mixamorigLeftUpLeg_055: [-0.02, 0.04, 0.04],
      mixamorigRightUpLeg_060: [-0.05, -0.06, -0.04],
      mixamorigLeftLeg_056: [0.05, 0, 0],
      mixamorigRightLeg_061: [0.08, 0, 0]
    };
    return this._buildPoseClipFromBind('heroine_idle', d, times, [pA, pMid, pB, pMid, pA]);
  }

  _createPillionRideClip() {
    const pose = {
      hipOffset: [0, -0.012, 0.01],
      mixamorigHips_01: [0.22, 0, 0],
      mixamorigSpine_02: [0.12, 0, 0],
      mixamorigSpine2_04: [0.22, 0, 0],
      mixamorigHead_06: [-0.26, 0.06, 0],
      mixamorigLeftShoulder_08: [-0.04, 0, -0.06],
      mixamorigRightShoulder_031: [-0.04, 0, 0.06],
      // Tuck A-pose upper arms inward (-0.36/+0.36 Z) close to ribs, bend elbows forward onto Hero's waist
      mixamorigLeftArm_09: [-0.30, -0.04, -0.36],
      mixamorigRightArm_032: [-0.30, 0.04, 0.36],
      mixamorigLeftForeArm_010: [-1.02, -0.24, -0.38],
      mixamorigRightForeArm_033: [-1.02, 0.24, 0.38],
      // Keep wrists aligned in character space with forearms so hands never bend or twist awkwardly
      mixamorigLeftHand_011: [-1.02, -0.24, -0.38],
      mixamorigRightHand_034: [-1.02, 0.24, 0.38],
      mixamorigLeftUpLeg_055: [-1.18, 0.10, 0.24],
      mixamorigRightUpLeg_060: [-1.18, -0.10, -0.24],
      mixamorigLeftLeg_056: [1.22, 0, 0],
      mixamorigRightLeg_061: [1.22, 0, 0]
    };
    return this._buildPoseClipFromBind('heroine_ride', 1.0, [0, 1.0], [pose, pose]);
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
          const ang = Math.random() * TWO_PI;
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
    this.isDancing = false;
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
    this.facingYaw = Math.random() * TWO_PI;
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
    this.isDancing = false;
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
        const candidates = this._goalCandidates;
        candidates[0][0] = this._curFormAngle; candidates[0][1] = dist;
        candidates[1][0] = pullBackAngle;      candidates[1][1] = 0.68;
        candidates[2][0] = Math.PI;            candidates[2][1] = 0.72;
        candidates[3][0] = -this._curFormAngle; candidates[3][1] = dist;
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
      let worldAngle = Math.random() * TWO_PI;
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
      const fallbackAngle = Math.random() * TWO_PI;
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
    this._rideSettled = false;
    this._rideFadeTimer = 0;
    this._restoreHierarchyAutoUpdate();
    if (activeBike.riderMount) {
      activeBike.riderMount.add(this.group);
      this.group.position.set(0, 0.018, -0.102);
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

  canOfferDance(heroPos, activeZone, inVehicle = false, isAiming = false, isDead = false) {
    if (
      !this.model || !heroPos || isDead || inVehicle || isAiming ||
      this.state !== 'FOLLOWING' || this._mountedBike || this._inVehicleAttached || this.isSwimming ||
      (activeZone !== 'city' && activeZone !== 'home')
    ) return false;
    const dx = heroPos.x - this.group.position.x;
    const dz = heroPos.z - this.group.position.z;
    const maxD = this.isDancing ? 3.2 : 2.6;
    return dx * dx + dz * dz <= maxD * maxD && Math.abs(heroPos.y - this.group.position.y) <= 2.0;
  }

  toggleDance(heroPos = null) {
    if (!this.actions.dance || this.state !== 'FOLLOWING' || this._mountedBike || this._inVehicleAttached || this.isSwimming) {
      return false;
    }
    this.isDancing = !this.isDancing;
    if (this.isDancing) {
      this.isMoving = false;
      this.currentSpeed = 0;
      this._aiState = 'IDLE';
      if (heroPos) {
        this.facingYaw = Math.atan2(heroPos.x - this.group.position.x, heroPos.z - this.group.position.z);
        this.group.rotation.y = this.facingYaw;
      }
      this._transitionTo('dance', 0.22);
    } else {
      this._transitionTo('idle', 0.22);
    }
    return true;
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
      this.isDancing = false;
      this._updateLost(dt, heroPos, activeVehicle, activeZone);
      return;
    }

    const inVehicleNow = Boolean(activeZone === 'city' && (activeVehicle || activeBike));
    if (inVehicleNow) {
      this.isDancing = false;
      this._wasInVehicle = true;
      if (activeBike) {
        this._attachToBike(activeBike);
        if (this.mixer && !this._rideSettled) {
          this.mixer.update(dt);
          this._rideFadeTimer += dt;
          if (this._rideFadeTimer >= 0.14) this._rideSettled = true;
        }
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

    if (this.isDancing) {
      if (isAiming || this.isSwimming || heroDistSq > 3.5 * 3.5 || Math.abs(heroPos.y - gp.y) > 2.2) {
        this.isDancing = false;
      } else {
        this.isMoving = false;
        this.currentSpeed = 0;
        this.facingYaw = lerpAngle(this.facingYaw, Math.atan2(dxHero, dzHero), 1 - Math.exp(-5.0 * dt));
        this.group.rotation.y = this.facingYaw;
        this._syncGroundAndWater(dt, world);
        this._transitionTo('dance', 0.22);
        if (this.mixer) this.mixer.update(dt);
        return;
      }
    }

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
    this._bindBones.clear();
    if (this.model) {
      const seenMats = new Set();
      this.model.traverse((child) => {
        if (!child.isMesh) return;
        child.geometry?.dispose?.();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat || seenMats.has(mat)) continue;
          seenMats.add(mat);
          mat.map?.dispose?.();
          mat.normalMap?.dispose?.();
          mat.roughnessMap?.dispose?.();
          mat.metalnessMap?.dispose?.();
          mat.emissiveMap?.dispose?.();
          mat.aoMap?.dispose?.();
          mat.alphaMap?.dispose?.();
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
