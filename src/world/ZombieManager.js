import * as THREE from 'three';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';

const IS_MOBILE_Z = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
// Pool & horde cap: zombies knocked by vehicles lie flat temporarily then revive cleanly
const POOL_SIZE = 18;
const MAX_ALIVE_NIGHT = 10;
const MAX_ALIVE_PERSIAN = 18;
const MIN_SPAWN_RADIUS = 9.0;
const MAX_SPAWN_RADIUS = 26.0;
const DESPAWN_RADIUS = 42.0;
const ZOMBIE_COLLISION_RADIUS = 0.22;
const TARGET_HEIGHTS = [0.71, 0.69, 0.67, 0.72, 0.70];
const MIN_CAR_RAM_SPEED = 4.6;
const KNOCKDOWN_HOLD_SECONDS = 3.6;
const KNOCKDOWN_RISE_SECONDS = 1.1;
const DEAD_HOLD_SECONDS = 2.8;
const DEAD_FADE_SECONDS = 1.3;
const GROUND_SAMPLE_DIST_SQ = 0.015; // Tight terrain re-sampling on sand dunes & steps

const HITBOX_TIERS = [
  { yOffset: 0.60, radiusSq: 0.14 * 0.14, isHeadshot: true },
  { yOffset: 0.41, radiusSq: 0.22 * 0.22, isHeadshot: false },
  { yOffset: 0.21, radiusSq: 0.21 * 0.21, isHeadshot: false }
];

function raySphereDistance(ox, oy, oz, dx, dy, dz, sx, sy, sz, radiusSq, minDist, maxDist) {
  const ocx = ox - sx;
  const ocy = oy - sy;
  const ocz = oz - sz;
  const b = ocx * dx + ocy * dy + ocz * dz;
  const c = ocx * ocx + ocy * ocy + ocz * ocz - radiusSq;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const sqrtD = Math.sqrt(disc);
  let t = -b - sqrtD;
  if (t < minDist) t = -b + sqrtD;
  return t >= minDist && t <= maxDist ? t : -1;
}

function lerpAngle(current, target, alpha) {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

function createContactShadowTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.55)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.24)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function stripRootMotionZ(clip, bonePattern) {
  const cloned = clip.clone();
  for (const track of cloned.tracks) {
    if (!bonePattern.test(track.name) || !track.name.endsWith('.position')) continue;
    const values = track.values;
    if (values.length < 3) continue;
    // Pin horizontal Z travel to frame 0 so Mixamo walk stays cleanly in-place
    const baseZ = values[2];
    for (let i = 2; i < values.length; i += 3) {
      values[i] = baseZ;
    }
  }
  return cloned;
}

/**
 * High-performance Pooled Night Zombie AI & Combat Manager.
 * Uses pre-compiled archetype clones, 1 batched InstancedMesh for all contact shadows,
 * movement-gated ground raycasting, and distance-adaptive animation LOD for steady 60 FPS.
 */
export class ZombieManager {
  constructor(scene, city, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'ZombieHordeGroup';
    this.scene.add(this.group);

    this.pool = [];
    this.prototypes = [];
    this.suspended = false;
    this.isNight = false;
    this.spawnCooldown = 0;
    this._frameCounter = 0;
    this._elapsed = 0;
    this._activeCount = 0;
    this._tunedMaterials = new WeakSet();

    // Scratch math objects reused across frames for zero GC churn
    this._delta = new THREE.Vector3();
    this._probe = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._rayHitPoint = new THREE.Vector3();
    this._rayHit = { zombie: null, distance: 0, isHeadshot: false, hitPoint: this._rayHitPoint };
    this._roofHit = { distance: 0, x: 0, y: 0, z: 0 };
    this._shadowMat4 = new THREE.Matrix4();
    this._shadowPos = new THREE.Vector3();
    this._shadowScale = new THREE.Vector3();
    this._identityQuat = new THREE.Quaternion();

    // Single InstancedMesh batches all 20 contact shadows into 1 draw call
    this._shadowGeo = new THREE.CircleGeometry(0.24, 12);
    this._shadowGeo.rotateX(-Math.PI / 2);
    this._shadowTex = createContactShadowTexture();
    this._shadowMat = new THREE.MeshBasicMaterial({
      map: this._shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72
    });
    this._shadowMesh = new THREE.InstancedMesh(this._shadowGeo, this._shadowMat, POOL_SIZE);
    this._shadowMesh.name = 'ZombieContactShadows';
    this._shadowMesh.frustumCulled = false;
    this._shadowMesh.count = 0;
    this.group.add(this._shadowMesh);
  }

  /**
   * Build 5 normalized zombie archetypes (4 from zombies_pack + 1 from zombie_walker)
   * and populate the pre-allocated object pool.
   */
  init(assets) {
    const prototypes = [];

    const packGltf = assets.zombies_pack;
    if (packGltf?.scene && packGltf.animations?.length) {
      const baseClip = packGltf.animations[0];
      const container = packGltf.scene.getObjectByName('GLTF_SceneRootNode');
      const packCount = container ? container.children.length : 0;
      for (let i = 0; i < packCount; i++) {
        const proto = this._buildPackPrototype(
          packGltf.scene,
          baseClip,
          i,
          TARGET_HEIGHTS[i % TARGET_HEIGHTS.length]
        );
        if (proto) prototypes.push(proto);
      }
    }

    const walkerGltf = assets.zombie_walker;
    if (walkerGltf?.scene && walkerGltf.animations?.length) {
      const proto = this._buildWalkerPrototype(walkerGltf.scene, walkerGltf.animations[0], TARGET_HEIGHTS[4]);
      if (proto) prototypes.push(proto);
    }

    this.prototypes = prototypes;
    if (prototypes.length === 0) {
      console.warn('ZombieManager: No zombie assets available.');
      return;
    }

    for (let i = 0; i < POOL_SIZE; i++) {
      const variantIndex = i % prototypes.length;
      const entity = this._instantiatePooledZombie(prototypes[variantIndex], i, variantIndex);
      this.pool.push(entity);
      this.group.add(entity.root);
    }

    // Release temporary prototype graphs now that the pool clones own their instances
    this.prototypes = [];
  }

  _buildPackPrototype(packScene, baseClip, childIndex, targetHeight) {
    const sceneClone = skeletonClone(packScene);
    const keepNames = new Set();
    const container = sceneClone.getObjectByName('GLTF_SceneRootNode');
    const targetChild = container && container.children[childIndex] ? container.children[childIndex] : null;
    if (!targetChild || !targetChild.parent) return null;

    // Remove sibling characters cleanly so each zombie evaluates only its own skeleton
    const siblings = [...container.children];
    for (const sib of siblings) {
      if (sib !== targetChild) container.remove(sib);
    }
    targetChild.position.set(0, 0, 0);

    targetChild.traverse((obj) => {
      if (obj.name) keepNames.add(obj.name);
      this._prepareMesh(obj);
    });

    const filteredTracks = baseClip.tracks.filter((track) => keepNames.has(track.name.split('.')[0]));
    const clip = new THREE.AnimationClip(`walk_pack_${childIndex}`, baseClip.duration, filteredTracks);
    return this._normalizePrototype(sceneClone, clip, targetHeight);
  }

  _buildWalkerPrototype(walkerScene, rawClip, targetHeight) {
    const sceneClone = skeletonClone(walkerScene);
    sceneClone.traverse((obj) => this._prepareMesh(obj));
    const clip = stripRootMotionZ(rawClip, /hips/i);
    return this._normalizePrototype(sceneClone, clip, targetHeight);
  }

  _prepareMesh(obj) {
    if (!obj.isMesh) return;
    obj.castShadow = false;
    obj.receiveShadow = false;
    // SkinnedMesh local bounding boxes don't track displaced bones reliably
    obj.frustumCulled = false;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || this._tunedMaterials.has(m)) continue;
      this._tunedMaterials.add(m);
      if (m.map) m.map.anisotropy = Math.min(2, this.maxAnisotropy);
      if (m.roughness !== undefined) m.roughness = Math.max(0.78, m.roughness);
      if (m.metalness !== undefined) m.metalness = Math.min(0.08, m.metalness);
      if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.42;
      if (m.color) m.color.multiplyScalar(0.76);
    }
  }

  _normalizePrototype(rawNode, clip, targetHeight) {
    const tempMixer = new THREE.AnimationMixer(rawNode);
    const tempAction = tempMixer.clipAction(clip);
    tempAction.play();
    tempMixer.update(0.01);
    rawNode.updateMatrixWorld(true);

    // Sample actual worst-case lowest foot Y across the walk clip so animated feet never clip into ground
    let minAnimY = Infinity;
    let maxAnimY = -Infinity;
    const duration = Math.max(0.1, clip.duration || 1);
    const vPos = new THREE.Vector3();
    for (let s = 0; s < 6; s++) {
      tempAction.time = (s / 6) * duration;
      tempMixer.update(0);
      rawNode.updateMatrixWorld(true);
      rawNode.traverse((o) => {
        if (o.isSkinnedMesh) {
          o.skeleton?.update();
          const posAttr = o.geometry.attributes.position;
          const step = Math.max(1, Math.floor(posAttr.count / 350));
          for (let vi = 0; vi < posAttr.count; vi += step) {
            vPos.fromBufferAttribute(posAttr, vi);
            if (typeof o.applyBoneTransform === 'function') {
              o.applyBoneTransform(vi, vPos);
            }
            vPos.applyMatrix4(o.matrixWorld);
            if (vPos.y < minAnimY) minAnimY = vPos.y;
            if (vPos.y > maxAnimY) maxAnimY = vPos.y;
          }
        } else if (o.isMesh && o.geometry) {
          o.geometry.computeBoundingBox();
          const b = o.geometry.boundingBox;
          if (b) {
            minAnimY = Math.min(minAnimY, b.min.y);
            maxAnimY = Math.max(maxAnimY, b.max.y);
          }
        }
      });
    }
    const box = new THREE.Box3().setFromObject(rawNode);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const spanY = Number.isFinite(minAnimY) && maxAnimY > minAnimY ? (maxAnimY - minAnimY) : Math.max(0.1, size.y);
    const footMinY = Number.isFinite(minAnimY) ? minAnimY : box.min.y;

    tempAction.stop();
    tempMixer.uncacheRoot(rawNode);

    const scale = targetHeight / Math.max(0.1, spanY);
    return {
      rawNode,
      clip,
      scale,
      offsetX: -center.x * scale,
      offsetY: -footMinY * scale,
      offsetZ: -center.z * scale
    };
  }

  _instantiatePooledZombie(proto, index, variantIndex = 0) {
    const root = new THREE.Group();
    root.name = `Zombie_${index}_v${variantIndex}`;
    root.visible = false;

    const visualRoot = new THREE.Group();
    root.add(visualRoot);

    const model = skeletonClone(proto.rawNode);
    model.scale.multiplyScalar(proto.scale);
    model.position.set(proto.offsetX, proto.offsetY, proto.offsetZ);
    visualRoot.add(model);

    const mixer = new THREE.AnimationMixer(model);
    const action = mixer.clipAction(proto.clip);
    action.play();
    action.paused = true;
    action.time = (index * 0.37) % Math.max(0.2, proto.clip.duration);

    const speedJitter = 0.88 + ((index * 37) % 100) / 310;
    return {
      index,
      variantIndex,
      root,
      visualRoot,
      mixer,
      action,
      active: false,
      state: 'inactive',
      hp: 100,
      maxHp: 100,
      deadAge: 0,
      pos: new THREE.Vector3(),
      yaw: 0,
      lastGroundX: Infinity,
      lastGroundZ: Infinity,
      targetGroundY: 0,
      chaseSpeed: 1.52 * speedJitter,
      wanderSpeed: 0.62 * speedJitter,
      detectBias: 0.92 + ((index * 19) % 10) * 0.025,
      attackCooldown: 0,
      attackAnimTimer: 0,
      stumbleTimer: 0,
      knockdownAge: 0,
      knockdownFactor: 0,
      hitCooldown: 0,
      stunVel: new THREE.Vector3(),
      avoidSign: index % 2 === 0 ? 1 : -1,
      avoidTimer: 0,
      stuckTimer: 0,
      animAccum: 0,
      wanderAngle: (index * 1.1) % (Math.PI * 2),
      wanderTimer: 1.5 + (index % 4),
      scaleBlend: 1,
      retreatTimer: 0,
      retreatDuration: 2.6 + (index % 5) * 0.45
    };
  }

  setSuspended(suspended) {
    this.suspended = Boolean(suspended);
    this.group.visible = !this.suspended;
    if (this.suspended) this.deactivateAll();
  }

  deactivateAll() {
    for (let i = 0; i < this.pool.length; i++) {
      this._deactivateZombie(this.pool[i]);
    }
    this._activeCount = 0;
    this._shadowMesh.count = 0;
  }

  /**
   * Main per-frame update. Handles smooth dawn retreat, night spawning, sensory AI,
   * distance-adaptive animation LOD, and batched shadow updates.
   */
  update(dt, {
    heroPos,
    heroMoving = false,
    heroSprinting = false,
    inVehicle = false,
    inBike = false,
    carPos = null,
    carSpeed = 0,
    carYaw = 0,
    carRadius = 1.05,
    isNight = false,
    nightFactor = 0,
    onAttackHero = null
  }) {
    const justBecameNight = !this.isNight && Boolean(isNight);
    this.isNight = Boolean(isNight);

    if (this.suspended) {
      if (this._activeCount > 0) this.deactivateAll();
      return;
    }

    const clampedDt = Math.min(dt, 0.05);
    this._frameCounter++;
    this._elapsed += clampedDt;
    const focusPos = inVehicle && carPos ? carPos : heroPos;
    const heroOnIsland = Boolean(this.city?.isIslandPoint?.(focusPos.x, focusPos.z));

    if (!this.isNight) {
      if (this._activeCount > 0) {
        this._updateDawnRetreat(clampedDt, focusPos);
      }
      return;
    }

    // 1. Spawn moderate night horde on Nightfall (denser street horde in Persian City, never on Sanctuary Island)
    const inPersian = this.city?.getExpansionZone?.(focusPos.x, focusPos.z) === 'persian';
    const desiredCount = inPersian
      ? Math.min(MAX_ALIVE_PERSIAN, Math.round(13 + 5 * nightFactor))
      : Math.min(MAX_ALIVE_NIGHT, Math.round(7 + 3 * nightFactor));
    if (justBecameNight) this.spawnCooldown = 0;
    this.spawnCooldown -= clampedDt;
    if (!heroOnIsland && this.spawnCooldown <= 0 && this._activeCount < desiredCount) {
      const batch = justBecameNight ? Math.min(inPersian ? 6 : 5, desiredCount) : Math.min(3, desiredCount - this._activeCount);
      const spawned = this._spawnWave(focusPos, batch, inPersian);
      this.spawnCooldown = spawned > 0 ? (inPersian ? 0.65 : 1.1) : 0.4;
    }

    // 2. Hero noise/detection radius & car impact constants
    let heroNoiseRadius = 11.5;
    if (inVehicle) {
      heroNoiseRadius = Math.abs(carSpeed) > 0.8 ? 35.0 : 20.0;
    } else if (heroSprinting && heroMoving) {
      heroNoiseRadius = 26.5;
    } else if (heroMoving) {
      heroNoiseRadius = 17.5;
    }

    const carBodyRadius = Math.max(inBike ? 0.65 : 0.95, carRadius * 0.92);
    const attackReach = inVehicle ? (carBodyRadius + 0.38) : 0.60;
    const speedMag = Math.abs(carSpeed);
    const moveDirSign = carSpeed >= 0 ? 1 : -1;
    const carMoveX = Math.sin(carYaw) * moveDirSign;
    const carMoveZ = Math.cos(carYaw) * moveDirSign;

    // 3. Single-pass AI, physics, separation, and shadow instancing
    let shadowCount = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const z = this.pool[i];
      if (!z.active) continue;

      if (this._isBlockedSafeGround(z.pos.x, z.pos.z, z.pos.y)) {
        this._deactivateZombie(z);
        continue;
      }

      const dx = focusPos.x - z.pos.x;
      const dz = focusPos.z - z.pos.z;
      const dist = Math.hypot(dx, dz);

      if (dist > DESPAWN_RADIUS) {
        this._deactivateZombie(z);
        continue;
      }

      if (z.state === 'retreat') {
        z.state = 'wander';
        z.retreatTimer = 0;
      }
      if (z.scaleBlend < 1) {
        z.scaleBlend = Math.min(1, z.scaleBlend + clampedDt * 1.8);
        z.root.scale.setScalar(z.scaleBlend);
      }

      z.hitCooldown = Math.max(0, z.hitCooldown - clampedDt);

      // Shot dead: collapse flat onto asphalt, rest briefly, then fade smoothly back to pool
      if (z.state === 'dead') {
        this._updateDeadFade(z, clampedDt);
        if (z.active) shadowCount = this._writeShadowInstance(shadowCount, z, dist);
        continue;
      }

      // Knocked down by high-speed bumper hit: slide, lie flat, then get back up cleanly
      if (z.state === 'knockdown') {
        this._updateKnockdown(z, clampedDt);
        shadowCount = this._writeShadowInstance(shadowCount, z, dist);
        continue;
      }

      z.attackCooldown = Math.max(0, z.attackCooldown - clampedDt);
      z.stumbleTimer = Math.max(0, z.stumbleTimer - clampedDt);

      if (inVehicle && dist <= carBodyRadius + 0.22) {
        if (this._handleVehicleContact(z, i, dx, dz, dist, carBodyRadius, speedMag, carMoveX, carMoveZ)) {
          shadowCount = this._writeShadowInstance(shadowCount, z, dist);
          continue;
        }
      }

      const sensesHero = !heroOnIsland && (dist <= heroNoiseRadius * z.detectBias || i < (inPersian ? 12 : 8));

      if (dist <= attackReach) {
        z.state = 'attack';
        z.stuckTimer = 0;
        z.yaw = lerpAngle(z.yaw, Math.atan2(dx, dz), Math.min(1, clampedDt * 12));

        if (z.attackCooldown <= 0) {
          z.attackCooldown = inBike ? 2.15 : (inVehicle ? 1.55 : 1.45);
          z.attackAnimTimer = 0.42;
          if ((!inVehicle || inBike) && onAttackHero) onAttackHero(inBike ? 5 : 9, z);
        }
      } else if (sensesHero) {
        z.state = 'chase';
        const moved = this._moveTowardTarget(z, dx, dz, dist, z.chaseSpeed, clampedDt, i);
        // Relocate zombies stuck behind distant alley walls so horde stays active near Hero
        if (moved < z.chaseSpeed * clampedDt * 0.25 && dist > 14.0) {
          z.stuckTimer += clampedDt;
          if (z.stuckTimer > 2.6) {
            this._deactivateZombie(z);
            continue;
          }
        } else {
          z.stuckTimer = 0;
        }
      } else {
        z.state = 'wander';
        z.wanderTimer -= clampedDt;
        if (z.wanderTimer <= 0) {
          z.wanderAngle += (Math.random() - 0.5) * 1.9;
          z.wanderTimer = 2.0 + Math.random() * 2.5;
        }
        this._moveTowardTarget(z, Math.sin(z.wanderAngle), Math.cos(z.wanderAngle), 1.0, z.wanderSpeed, clampedDt, i);
      }

      // Upper-body lean: stumble flinch vs attack lunge vs chase lean
      if (z.stumbleTimer > 0) {
        const flinch = Math.sin((z.stumbleTimer / 0.35) * Math.PI);
        z.visualRoot.rotation.x = -0.26 * flinch;
        z.action.timeScale = 0.65;
      } else if (z.attackAnimTimer > 0) {
        z.attackAnimTimer = Math.max(0, z.attackAnimTimer - clampedDt);
        const lungePhase = Math.sin((z.attackAnimTimer / 0.42) * Math.PI);
        z.visualRoot.rotation.x = lungePhase * 0.42;
        z.action.timeScale = 1.65;
      } else {
        z.visualRoot.rotation.x = THREE.MathUtils.lerp(
          z.visualRoot.rotation.x,
          z.state === 'chase' ? 0.08 : 0.0,
          Math.min(1, clampedDt * 8)
        );
        z.action.timeScale = z.state === 'chase' ? 1.18 : 0.72;
      }

      this._applySeparation(z, i, clampedDt);
      this._snapGroundHeight(z);

      z.root.position.copy(z.pos);
      z.root.rotation.y = z.yaw;
      this._updateAnimationLOD(z, dist, clampedDt);
      shadowCount = this._writeShadowInstance(shadowCount, z, dist);
    }

    this._shadowMesh.count = shadowCount;
    if (shadowCount > 0) this._shadowMesh.instanceMatrix.needsUpdate = true;
  }

  _updateDawnRetreat(clampedDt, focusPos) {
    let shadowCount = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const z = this.pool[i];
      if (!z.active) continue;

      const dx = z.pos.x - focusPos.x;
      const dz = z.pos.z - focusPos.z;
      const dist = Math.hypot(dx, dz);

      if (dist > DESPAWN_RADIUS) {
        this._deactivateZombie(z);
        continue;
      }

      z.retreatTimer += clampedDt;

      if (z.state === 'dead') {
        this._updateDeadFade(z, clampedDt);
        if (z.active) shadowCount = this._writeShadowInstance(shadowCount, z, dist);
        continue;
      }

      if (z.state === 'knockdown') {
        z.knockdownFactor = Math.max(0, z.knockdownFactor - clampedDt * 2.2);
        this._applyKnockdownPose(z, 0.90);
        z.action.paused = false;
        if (z.knockdownFactor <= 0.05) {
          z.state = 'retreat';
          z.action.setEffectiveWeight(1);
        } else {
          this._updateAnimationLOD(z, dist, clampedDt);
          shadowCount = this._writeShadowInstance(shadowCount, z, dist);
          continue;
        }
      }

      if (z.state !== 'retreat') {
        z.state = 'retreat';
        z.action.paused = false;
      }

      const fleeX = dist > 0.1 ? dx : Math.sin(z.yaw);
      const fleeZ = dist > 0.1 ? dz : Math.cos(z.yaw);
      this._moveTowardTarget(z, fleeX, fleeZ, Math.max(0.1, dist), z.chaseSpeed * 1.65, clampedDt, i);

      z.visualRoot.rotation.x = THREE.MathUtils.lerp(z.visualRoot.rotation.x, 0.14, Math.min(1, clampedDt * 8));
      z.action.timeScale = 1.6;
      this._snapGroundHeight(z);
      z.root.position.copy(z.pos);
      z.root.rotation.y = z.yaw;
      this._updateAnimationLOD(z, dist, clampedDt);

      const fadeWindow = 0.9;
      const timeRemaining = z.retreatDuration - z.retreatTimer;
      if (timeRemaining < fadeWindow) {
        z.scaleBlend = Math.max(0, timeRemaining / fadeWindow);
        z.root.scale.setScalar(Math.max(0.001, z.scaleBlend));
      } else if (z.scaleBlend < 1) {
        z.scaleBlend = Math.min(1, z.scaleBlend + clampedDt * 2.0);
        z.root.scale.setScalar(z.scaleBlend);
      }

      if (timeRemaining <= 0) {
        this._deactivateZombie(z);
      } else {
        shadowCount = this._writeShadowInstance(shadowCount, z, dist);
      }
    }

    this._shadowMesh.count = shadowCount;
    if (shadowCount > 0) this._shadowMesh.instanceMatrix.needsUpdate = true;
  }

  _updateKnockdown(z, clampedDt) {
    z.knockdownAge += clampedDt;

    if (z.stunVel.lengthSq() > 0.01) {
      this._delta.copy(z.stunVel).multiplyScalar(clampedDt);
      z.stunVel.multiplyScalar(0.84);
      this.city.resolveHorizontalCollision(z.pos, this._delta, ZOMBIE_COLLISION_RADIUS);
      z.pos.add(this._delta);
      this._snapGroundHeight(z);
      z.root.position.copy(z.pos);
    }

    const totalKnockTime = KNOCKDOWN_HOLD_SECONDS + KNOCKDOWN_RISE_SECONDS;
    if (z.knockdownAge < 0.38) {
      z.knockdownFactor = Math.min(1, z.knockdownAge / 0.38);
      z.action.timeScale = 0.25;
      z.action.paused = false;
    } else if (z.knockdownAge < KNOCKDOWN_HOLD_SECONDS) {
      z.knockdownFactor = 1;
      z.action.paused = true;
    } else if (z.knockdownAge < totalKnockTime) {
      const riseT = (z.knockdownAge - KNOCKDOWN_HOLD_SECONDS) / KNOCKDOWN_RISE_SECONDS;
      const easeRise = riseT * riseT * (3 - 2 * riseT);
      z.knockdownFactor = 1 - easeRise;
      z.action.paused = false;
      z.action.timeScale = 0.45 + 0.65 * easeRise;
    } else {
      z.state = 'chase';
      z.knockdownFactor = 0;
      z.hitCooldown = 0.9;
      z.attackCooldown = 0.6;
      z.action.paused = false;
      z.action.setEffectiveWeight(1);
      z.visualRoot.rotation.set(0, 0, 0);
      z.visualRoot.position.set(0, 0, 0);
      return;
    }

    this._applyKnockdownPose(z, 0.92);
    // Skip skeletal evaluation entirely while zombie lies motionless flat on the asphalt
    if (!z.action.paused) {
      z.mixer.update(clampedDt);
    }
  }

  _applyKnockdownPose(z, maxWeightDrop) {
    const f = z.knockdownFactor;
    z.action.setEffectiveWeight(1 - maxWeightDrop * f);
    z.visualRoot.rotation.x = -1.52 * f;
    z.visualRoot.position.y = 0.10 * f;
    z.visualRoot.position.z = 0.26 * f;
  }

  _updateDeadFade(z, clampedDt) {
    z.deadAge += clampedDt;

    if (z.stunVel.lengthSq() > 0.01) {
      this._delta.copy(z.stunVel).multiplyScalar(clampedDt);
      z.stunVel.multiplyScalar(0.82);
      this.city.resolveHorizontalCollision(z.pos, this._delta, ZOMBIE_COLLISION_RADIUS);
      z.pos.add(this._delta);
      this._snapGroundHeight(z);
      z.root.position.copy(z.pos);
    }

    if (z.deadAge < 0.36) {
      z.knockdownFactor = Math.min(1, z.deadAge / 0.36);
      z.action.paused = false;
      z.action.timeScale = 0.22;
      this._applyKnockdownPose(z, 0.92);
      z.mixer.update(clampedDt);
    } else if (!z.action.paused) {
      z.knockdownFactor = 1;
      this._applyKnockdownPose(z, 0.92);
      z.action.paused = true;
    }

    if (z.deadAge >= DEAD_HOLD_SECONDS) {
      const fadeT = (z.deadAge - DEAD_HOLD_SECONDS) / DEAD_FADE_SECONDS;
      z.scaleBlend = Math.max(0, 1 - fadeT);
      z.root.scale.setScalar(Math.max(0.001, z.scaleBlend));
      if (fadeT >= 1.0) {
        this._deactivateZombie(z);
      }
    }
  }

  /**
   * Analytical bullet ray-vs-hitbox check (head + torso spheres) across active zombies.
   * Uses forward XZ projection broad-phase culling and pre-allocated hit output (0 GC/frame).
   */
  raycastBulletHit(rayOrigin, rayDir, minDist = 0.25, maxDist = 68.0) {
    if (this._activeCount === 0) return null;
    let bestT = maxDist;
    let bestZombie = null;
    let bestIsHeadshot = false;

    const ox = rayOrigin.x;
    const oy = rayOrigin.y;
    const oz = rayOrigin.z;
    const dx = rayDir.x;
    const dy = rayDir.y;
    const dz = rayDir.z;

    for (let i = 0; i < this.pool.length; i++) {
      const z = this.pool[i];
      if (!z.active || z.state === 'dead') continue;

      const zx = z.pos.x;
      const zy = z.pos.y;
      const zz = z.pos.z;

      // Fast broad-phase projection reject along ray direction
      const proj = (zx - ox) * dx + (zz - oz) * dz;
      if (proj < minDist - 0.35 || proj > bestT + 0.35) continue;

      const crouchFactor = z.state === 'knockdown' ? (1 - 0.72 * z.knockdownFactor) : 1.0;

      for (let k = 0; k < HITBOX_TIERS.length; k++) {
        const tier = HITBOX_TIERS[k];
        const t = raySphereDistance(
          ox, oy, oz, dx, dy, dz,
          zx, zy + tier.yOffset * crouchFactor, zz,
          tier.radiusSq, minDist, bestT
        );
        if (t > 0 && t < bestT) {
          bestT = t;
          bestZombie = z;
          bestIsHeadshot = tier.isHeadshot;
        }
      }
    }

    if (!bestZombie) return null;
    this._rayHitPoint.set(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT);
    this._rayHit.zombie = bestZombie;
    this._rayHit.distance = bestT;
    this._rayHit.isHeadshot = bestIsHeadshot;
    return this._rayHit;
  }

  /**
   * Apply gunshot damage to a zombie; triggers stagger or fatal collapse + smooth fade-out.
   */
  damageZombie(z, damage, dirX = 0, dirZ = 0, isHeadshot = false) {
    if (!z || !z.active || z.state === 'dead') {
      return { killed: false, isHeadshot: false };
    }

    z.hp = Math.max(0, z.hp - damage);
    if (z.hp <= 0) {
      z.state = 'dead';
      z.deadAge = 0;
      z.knockdownAge = 0;
      z.knockdownFactor = 0;
      z.stumbleTimer = 0;
      z.attackAnimTimer = 0;
      const push = isHeadshot ? 3.8 : 2.8;
      z.stunVel.set(dirX * push, 0, dirZ * push);
      return { killed: true, isHeadshot };
    }

    if (z.state !== 'knockdown') {
      z.stumbleTimer = 0.26;
      this._delta.set(dirX * 0.12, 0, dirZ * 0.12);
      this.city.resolveHorizontalCollision(z.pos, this._delta, ZOMBIE_COLLISION_RADIUS);
      if (!this._isBlockedSafeGround(z.pos.x + this._delta.x, z.pos.z + this._delta.z, null, z.pos.y + 1.25)) {
        z.pos.add(this._delta);
      }
      if (z.state === 'wander') z.state = 'chase';
    }
    return { killed: false, isHeadshot };
  }

  _handleVehicleContact(z, index, dx, dz, dist, carBodyRadius, speedMag, carMoveX, carMoveZ) {
    const len = Math.max(0.01, dist);
    const awayX = -dx / len;
    const awayZ = -dz / len;
    const impactDot = awayX * carMoveX + awayZ * carMoveZ;

    if (z.hitCooldown <= 0 && speedMag >= MIN_CAR_RAM_SPEED && impactDot >= 0.42) {
      const sideSign = (index % 2 === 0 ? 1 : -1);
      const pushX = awayX * 0.72 + (-awayZ * sideSign) * 0.68;
      const pushZ = awayZ * 0.72 + (awayX * sideSign) * 0.68;
      const pushLen = Math.hypot(pushX, pushZ) || 1;
      const pushSpeed = Math.min(8.5, speedMag * 1.15);

      z.stunVel.set((pushX / pushLen) * pushSpeed, 0, (pushZ / pushLen) * pushSpeed);
      z.state = 'knockdown';
      z.knockdownAge = 0;
      z.knockdownFactor = 0;
      z.attackAnimTimer = 0;
      z.stumbleTimer = 0;
      z.root.visible = true;
      return true;
    }

    if (dist < carBodyRadius) {
      const pushOut = Math.max(0.02, (carBodyRadius + 0.06) - dist);
      this._delta.set(awayX * pushOut, 0, awayZ * pushOut);
      this.city.resolveHorizontalCollision(z.pos, this._delta, ZOMBIE_COLLISION_RADIUS);
      if (!this._isBlockedSafeGround(z.pos.x + this._delta.x, z.pos.z + this._delta.z, null, z.pos.y + 1.25)) {
        z.pos.add(this._delta);
      }
      if (speedMag >= 1.3 && impactDot >= 0.25 && z.stumbleTimer <= 0) {
        z.stumbleTimer = 0.35;
      }
    }
    return false;
  }

  /**
   * Distant zombies (> 20m) step skeletal mixers at half rate (~30 Hz) to cut CPU skinning overhead.
   */
  _updateAnimationLOD(z, dist, clampedDt) {
    if (z.action.paused) return;
    const nearCut = IS_MOBILE_Z ? 14.0 : 20.0;
    if (dist <= nearCut) {
      if (z.animAccum > 0) {
        z.mixer.update(clampedDt + z.animAccum);
        z.animAccum = 0;
      } else {
        z.mixer.update(clampedDt);
      }
      return;
    }
    z.animAccum += clampedDt;
    const step = (IS_MOBILE_Z && dist > 23.0) ? 3 : 2;
    if (((z.index + this._frameCounter) % step) === 0) {
      z.mixer.update(z.animAccum);
      z.animAccum = 0;
    }
  }

  _writeShadowInstance(shadowIndex, z, dist) {
    if (dist > 34.0 || shadowIndex >= POOL_SIZE) return shadowIndex;
    const s = z.scaleBlend * (1 - 0.15 * z.knockdownFactor);
    this._shadowPos.set(z.pos.x, z.pos.y + 0.012, z.pos.z);
    this._shadowScale.set(s, 1, s * (1 + 0.55 * z.knockdownFactor));
    this._shadowMat4.compose(this._shadowPos, this._identityQuat, this._shadowScale);
    this._shadowMesh.setMatrixAt(shadowIndex, this._shadowMat4);
    return shadowIndex + 1;
  }

  _isBlockedSafeGround(x, z, groundY = null, referenceY = 60) {
    if (this.city?.isIslandPoint?.(x, z)) return true;
    if (Number.isFinite(groundY)) return groundY < 0.56;
    if (!this.city?._isExteriorSeaFn?.(x, z)) return false;
    // Allow dry coastal sandy beaches (height >= 0.56m) while blocking surf/ocean water (< 0.56m)
    const coastY = this.city._coastalHeightFn ? this.city._coastalHeightFn(x, z) : null;
    if (Number.isFinite(coastY) && coastY >= 0.56) return false;
    const deckY = this.city.getGroundHeight(x, z, referenceY, false);
    return !Number.isFinite(deckY) || deckY < 0.56;
  }

  _moveTowardTarget(z, dx, dz, dist, speed, dt, indexSeed) {
    const dirX = dx / Math.max(0.001, dist);
    const dirZ = dz / Math.max(0.001, dist);

    let desiredX = dirX;
    let desiredZ = dirZ;

    if (z.avoidTimer > 0) {
      z.avoidTimer = Math.max(0, z.avoidTimer - dt);
      desiredX = dirX * 0.45 + (-dirZ * z.avoidSign) * 0.85;
      desiredZ = dirZ * 0.45 + (dirX * z.avoidSign) * 0.85;
      const nLen = Math.hypot(desiredX, desiredZ) || 1;
      desiredX /= nLen;
      desiredZ /= nLen;
    }

    const stepDist = speed * dt;
    this._delta.set(desiredX * stepDist, 0, desiredZ * stepDist);
    this.city.resolveHorizontalCollision(z.pos, this._delta, ZOMBIE_COLLISION_RADIUS);

    const nextX = z.pos.x + this._delta.x;
    const nextZ = z.pos.z + this._delta.z;
    if (this._isBlockedSafeGround(nextX, nextZ, null, z.pos.y + 1.25)) {
      z.wanderAngle += Math.PI * 0.75;
      z.avoidSign = -z.avoidSign;
      z.avoidTimer = 0.85;
      return 0;
    }

    const moved = Math.hypot(this._delta.x, this._delta.z);
    z.pos.x = nextX;
    z.pos.z = nextZ;

    if (moved < stepDist * 0.35 && z.avoidTimer <= 0) {
      z.avoidSign = ((indexSeed + Math.floor(this._elapsed)) % 2 === 0) ? 1 : -1;
      z.avoidTimer = 0.85;
    }

    z.yaw = lerpAngle(z.yaw, Math.atan2(desiredX, desiredZ), Math.min(1, dt * 7.5));
    return moved;
  }

  _applySeparation(z, index, dt) {
    const minSepSq = 0.52 * 0.52;
    for (let j = index + 1; j < this.pool.length; j++) {
      const other = this.pool[j];
      if (!other.active || other.state === 'knockdown') continue;
      const sdx = z.pos.x - other.pos.x;
      const sdz = z.pos.z - other.pos.z;
      const d2 = sdx * sdx + sdz * sdz;
      if (d2 > 0.0001 && d2 < minSepSq) {
        const d = Math.sqrt(d2);
        const push = (0.52 - d) * 0.5 * Math.min(1, dt * 10);
        const nx = sdx / d;
        const nz = sdz / d;
        z.pos.x += nx * push;
        z.pos.z += nz * push;
        other.pos.x -= nx * push;
        other.pos.z -= nz * push;
      }
    }
  }

  _snapGroundHeight(z) {
    const movedX = z.pos.x - z.lastGroundX;
    const movedZ = z.pos.z - z.lastGroundZ;
    if (movedX * movedX + movedZ * movedZ >= GROUND_SAMPLE_DIST_SQ) {
      // Sample strictly walkable ground/terrain (includeRooftops=false) so zombies never walk on roofs or hang mid-air
      const gy = this.city.getGroundHeight(z.pos.x, z.pos.z, z.pos.y + 1.25, false);
      z.lastGroundX = z.pos.x;
      z.lastGroundZ = z.pos.z;
      if (Number.isFinite(gy) && gy >= 0.56 && gy <= z.pos.y + 1.5) {
        z.targetGroundY = gy;
      }
    }
    const alpha = z.targetGroundY > z.pos.y ? 0.90 : 0.68;
    z.pos.y = THREE.MathUtils.lerp(z.pos.y, z.targetGroundY, alpha);
  }

  _isSpawnSpotClear(x, y, z) {
    this._probe.set(x, y, z);
    const radius = ZOMBIE_COLLISION_RADIUS + 0.14;
    for (let s = 0.28; s >= -0.28; s -= 0.56) {
      this._side.set(s, 0, s);
      this.city.resolveHorizontalCollision(this._probe, this._side, radius);
      if (Math.hypot(this._side.x - s, this._side.z - s) > 0.08) return false;
    }
    return true;
  }

  _spawnWave(focusPos, maxCount, inPersian = false) {
    const refY = this.city.getGroundHeight(focusPos.x, focusPos.z, 60, false);
    let spawned = 0;
    for (let i = 0; i < this.pool.length && spawned < maxCount; i++) {
      const z = this.pool[i];
      if (!z.active && this._tryPlaceZombie(z, focusPos, refY, inPersian)) {
        spawned++;
      }
    }
    return spawned;
  }

  _tryPlaceZombie(z, focusPos, refY = null, inPersian = false) {
    const hasValidRef = Number.isFinite(refY) && refY >= 0.56;
    const minR = inPersian ? 6.5 : MIN_SPAWN_RADIUS;
    const minSpacingSq = inPersian ? 1.8 : 3.0;
    const obstacleBVH = inPersian ? this.city?.obstacleBVH : null;
    for (let attempt = 0; attempt < 24; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const maxR = inPersian ? (attempt < 14 ? 22.0 : 16.0) : (attempt < 14 ? MAX_SPAWN_RADIUS : 20.0);
      const radius = minR + Math.random() * (maxR - minR);
      const sx = focusPos.x + Math.cos(angle) * radius;
      const sz = focusPos.z + Math.sin(angle) * radius;

      if (this.city?.isIslandPoint?.(sx, sz)) continue;

      let crowded = false;
      for (let i = 0; i < this.pool.length; i++) {
        const other = this.pool[i];
        if (!other.active) continue;
        const odx = other.pos.x - sx;
        const odz = other.pos.z - sz;
        if (odx * odx + odz * odz < minSpacingSq) {
          crowded = true;
          break;
        }
      }
      if (crowded) continue;

      // Ground-only raycast from sky (includeRooftops=false) catches all dunes/beaches/courtyards while never hitting rooftops
      const gy = this.city.getGroundHeight(sx, sz, 60, false);
      if (!Number.isFinite(gy) || gy < 0.56 || gy > 24.0) continue;
      if (hasValidRef && Math.abs(gy - refY) > 12.0) continue;
      // In Persian City, skip roofed house interiors so every spawned zombie appears on open streets/courtyards
      if (obstacleBVH && obstacleBVH.raycast(sx, gy + 0.45, sz, 0, 1, 0, 0, 8.0, this._roofHit)) continue;
      if (!this._isSpawnSpotClear(sx, gy, sz)) continue;

      z.active = true;
      this._activeCount++;
      z.state = 'wander';
      z.hp = 100;
      z.maxHp = 100;
      z.deadAge = 0;
      z.pos.set(sx, gy, sz);
      z.lastGroundX = sx;
      z.lastGroundZ = sz;
      z.targetGroundY = gy;
      z.yaw = Math.atan2(focusPos.x - sx, focusPos.z - sz);
      z.attackCooldown = 0.8;
      z.attackAnimTimer = 0;
      z.stumbleTimer = 0;
      z.knockdownAge = 0;
      z.knockdownFactor = 0;
      z.hitCooldown = 0;
      z.avoidTimer = 0;
      z.stuckTimer = 0;
      z.animAccum = 0;
      z.retreatTimer = 0;
      z.scaleBlend = 0.02;
      z.root.scale.setScalar(0.02);
      z.visualRoot.rotation.set(0, 0, 0);
      z.visualRoot.position.set(0, 0, 0);
      z.action.setEffectiveWeight(1);
      z.root.position.copy(z.pos);
      z.root.rotation.y = z.yaw;
      z.root.visible = !this.suspended;
      z.action.paused = false;
      return true;
    }
    return false;
  }

  _deactivateZombie(z) {
    if (z.active) {
      this._activeCount = Math.max(0, this._activeCount - 1);
    }
    z.active = false;
    z.state = 'inactive';
    z.hp = 100;
    z.deadAge = 0;
    z.lastGroundX = Infinity;
    z.lastGroundZ = Infinity;
    z.knockdownAge = 0;
    z.knockdownFactor = 0;
    z.stumbleTimer = 0;
    z.hitCooldown = 0;
    z.stuckTimer = 0;
    z.animAccum = 0;
    z.retreatTimer = 0;
    z.scaleBlend = 1;
    z.root.scale.setScalar(1);
    z.visualRoot.rotation.set(0, 0, 0);
    z.visualRoot.position.set(0, 0, 0);
    z.action.setEffectiveWeight(1);
    z.root.visible = false;
    z.action.paused = true;
  }

  dispose() {
    for (const z of this.pool) {
      z.mixer.stopAllAction();
      z.mixer.uncacheRoot(z.root);
    }
    this._shadowGeo.dispose();
    this._shadowTex.dispose();
    this._shadowMat.dispose();
    this.scene.remove(this.group);
  }
}
