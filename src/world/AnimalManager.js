import * as THREE from 'three';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { isSpotOpen } from './CityPickupUtils.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const CLIP_KEYS = ['idle', 'walk', 'run', 'attack'];

const SPECIES_CONFIG = [
  {
    key: 'deer_lowpoly',
    assetKey: 'deerLowpoly',
    label: 'Wild Deer',
    predator: false,
    height: 0.82,
    rotY: 0,
    hp: 50,
    cruise: 2.05,
    sprint: 5.80,
    strideRef: 0.90,
    runStrideRef: 1.75,
    fleeDist: 23.0,
    radius: 0.22,
    copies: 3,
    alwaysRun: false,
    pauseChance: 0.10
  },
  {
    key: 'deer_walk',
    assetKey: 'deerWalk',
    label: 'Stag Deer',
    predator: false,
    height: 0.88,
    rotY: -Math.PI * 0.5,
    hp: 60,
    cruise: 1.40,
    sprint: 4.45,
    strideRef: 0.85,
    runStrideRef: 1.15,
    fleeDist: 23.0,
    radius: 0.23,
    copies: 3,
    alwaysRun: false,
    pauseChance: 0.10
  },
  {
    key: 'fox_run',
    assetKey: 'foxRun',
    label: 'Red Fox',
    predator: false,
    height: 0.40,
    rotY: -Math.PI * 0.5,
    hp: 35,
    cruise: 2.65,
    sprint: 6.20,
    strideRef: 2.05,
    runStrideRef: 2.50,
    fleeDist: 24.0,
    radius: 0.18,
    copies: 3,
    alwaysRun: true,
    pauseChance: 0.0
  },
  {
    key: 'tiger',
    assetKey: 'tiger',
    label: 'Bengal Tiger',
    deathTitle: 'MAULED BY A TIGER',
    predator: true,
    height: 0.56,
    rotY: 0,
    hp: 150,
    cruise: 1.75,
    sprint: 4.95,
    strideRef: 1.85,
    runStrideRef: 2.40,
    aggroDist: 28.0,
    attackDist: 1.40,
    attackDmg: 5,
    attackCd: 2.60,
    radius: 0.24,
    copies: 1,
    alwaysRun: true,
    pauseChance: 0.0
  },
  {
    key: 'bear',
    assetKey: 'bear',
    label: 'Grizzly Bear',
    deathTitle: 'MAULED BY A BEAR',
    predator: true,
    height: 0.72,
    rotY: 0,
    hp: 210,
    cruise: 1.15,
    sprint: 4.25,
    strideRef: 0.95,
    runStrideRef: 2.95,
    aggroDist: 26.0,
    attackDist: 1.50,
    attackDmg: 7,
    attackCd: 2.85,
    radius: 0.27,
    copies: 1,
    alwaysRun: false,
    pauseChance: 0.12
  }
];

const VISIBLE_RADIUS_SQ = 76 * 76;
const DETAIL_LOD_SQ = 38 * 38;
const SHADOW_LOD_SQ = 28 * 28;
const ANIM_FULL_LOD_SQ = 36 * 36;
const RECYCLE_RADIUS_SQ = 90 * 90;
const PREDATOR_RECYCLE_SQ = 165 * 165;
const GROUND_SAMPLE_STEP_SQ = 0.06;
const GUNSHOT_PANIC_SQ = 30 * 30;
const HARVEST_RADIUS_SQ = 1.50 * 1.50;
const CARCASS_PROMPT_SQ = 3.0 * 3.0;
const SAFE_CALM_DIST_SQ = 30 * 30;
const MAX_VISIBLE_PEACEFUL = 5;
const CARCASS_RESPAWN_SECONDS = 95.0;
const MIN_SPAWN_SEP_SQ = 20 * 20;
const MIN_PREDATOR_SEP_SQ = 120 * 120; // Rare predators patrol distant separate territories
const PREDATOR_RESPAWN_DELAY = 48.0;
const TWO_PI = Math.PI * 2;

function wrapAngle(rad) {
  let d = ((rad + Math.PI) % TWO_PI) - Math.PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

function lerpAngle(current, target, alpha) {
  return current + wrapAngle(target - current) * alpha;
}

function raySphereDistance(ox, oy, oz, dx, dy, dz, sx, sy, sz, rSq, minDist, maxDist) {
  const vx = sx - ox, vy = sy - oy, vz = sz - oz;
  const tca = vx * dx + vy * dy + vz * dz;
  if (tca < 0) return -1;
  const d2 = vx * vx + vy * vy + vz * vz - tca * tca;
  if (d2 > rSq) return -1;
  const thc = Math.sqrt(rSq - d2);
  let t = tca - thc;
  if (t < minDist) t = tca + thc;
  return (t >= minDist && t <= maxDist) ? t : -1;
}

/**
 * AnimalManager
 * Optimized, zero-GC daytime wildlife & territory-separated predator controller:
 * - Wild Deer, Stag Deer, Red Fox: stride-matched roaming & herd fleeing.
 * - Bengal Tiger & Grizzly Bear: strictly separated territories (>=44m) & 1-on-1 active attack lock
 *   so both predators never gang up together; relentless fast pursuit & lethal attacks on foot/Bike,
 *   while armored Cars stay protected and can ram predators at speed.
 */
export class AnimalManager {
  constructor(scene, city, carManager = null, maxAnisotropy = 4, isMobile = false) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.oceanSystem = null;
    this.maxAnisotropy = maxAnisotropy;
    this.isMobile = Boolean(isMobile);

    this.group = new THREE.Group();
    this.group.name = 'DaytimeAnimalsGroup';
    this.scene.add(this.group);

    this.isSuspended = true;
    this.isNight = false;
    this.activeCount = 0;
    this.nearestDeadCarcass = null;
    this._activePredatorId = null;
    this._predatorCooldown = 25.0;

    this._templates = new Map();
    this._speciesReps = [];
    this._sharedMaterials = [];
    this._sharedGeometries = [];
    this.pool = [];
    this._lootRings = [];
    this._sharedShadowGeo = null;
    this._sharedShadowMat = null;
    this._lootRingGeo = null;
    this._lootRingMat = null;

    this.spawnSpots = [];
    this._nearSpawnSpots = [];
    this._onHarvestCallback = null;

    this._delta = new THREE.Vector3();
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._rayHitPoint = new THREE.Vector3();
    this._rayHit = { animal: null, distance: 0, isHeadshot: false, hitPoint: this._rayHitPoint };
    this._tmpBox = new THREE.Box3();
    this._tmpSize = new THREE.Vector3();
    this._tmpCenter = new THREE.Vector3();
  }

  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  onHarvest(callback) {
    this._onHarvestCallback = typeof callback === 'function' ? callback : null;
  }

  init(animalAssets) {
    if (!animalAssets) return;
    this._extractSpeciesPrototypes(animalAssets);
    if (this._templates.size === 0) return;
    this._initLootRings();
    this._collectSpawnSpots();
    this._createPool();
    this._syncGroupVisibility();
  }

  _buildClipSet(cfg, gltf) {
    const anims = gltf.animations || [];
    const rawClip = anims[0] || null;
    if (!rawClip) return { idle: null, walk: null, run: null, attack: null, death: null };

    if (cfg.key === 'deer_lowpoly' && rawClip.duration >= 12.0) {
      return {
        idle: THREE.AnimationUtils.subclip(rawClip, 'deer_idle', 60, 190, 30),
        walk: THREE.AnimationUtils.subclip(rawClip, 'deer_walk', 306, 340, 30),
        run: THREE.AnimationUtils.subclip(rawClip, 'deer_run', 0, 28, 30),
        attack: null,
        death: null
      };
    }

    if (cfg.key === 'bear') {
      const find = (n) => anims.find((a) => a.name === n) || null;
      const rawDeath = find('death');
      const cleanDeath = rawDeath ? THREE.AnimationUtils.subclip(rawDeath, 'bear_death', 0, 62, 30) : null;
      return {
        idle: find('idle_01') || find('walk') || rawClip,
        walk: find('walk') || rawClip,
        run: find('run_fast') || find('walk') || rawClip,
        attack: find('attack_01') || find('run_fast') || rawClip,
        death: cleanDeath
      };
    }

    return { idle: rawClip, walk: rawClip, run: rawClip, attack: rawClip, death: null };
  }

  _extractSpeciesPrototypes(animalAssets) {
    const seenMats = new Set();
    const seenGeos = new Set();
    const aniso = Math.min(this.maxAnisotropy, 4);

    for (let i = 0; i < SPECIES_CONFIG.length; i++) {
      const cfg = SPECIES_CONFIG[i];
      const gltf = animalAssets[cfg.assetKey];
      if (!gltf?.scene) continue;

      const templateRoot = new THREE.Group();
      templateRoot.name = `AnimalTpl_${cfg.key}`;

      const modelClone = skeletonClone(gltf.scene);
      modelClone.position.set(0, 0, 0);
      modelClone.rotation.set(0, cfg.rotY, 0);
      modelClone.scale.setScalar(1);
      templateRoot.add(modelClone);

      const clips = this._buildClipSet(cfg, gltf);
      const sampleClip = clips.walk || clips.run;
      let tempMixer = null;
      if (sampleClip) {
        tempMixer = new THREE.AnimationMixer(modelClone);
        tempMixer.clipAction(sampleClip).play();
        tempMixer.update(0);
      }

      templateRoot.updateMatrixWorld(true);
      modelClone.traverse((n) => { if (n.isSkinnedMesh) n.computeBoundingBox(); });
      this._tmpBox.setFromObject(templateRoot, true);
      this._tmpBox.getSize(this._tmpSize);
      this._tmpBox.getCenter(this._tmpCenter);

      const scale = this._tmpSize.y > 1e-4 ? cfg.height / this._tmpSize.y : 1;
      modelClone.scale.setScalar(scale);
      modelClone.position.set(-this._tmpCenter.x * scale, -this._tmpBox.min.y * scale, -this._tmpCenter.z * scale);
      templateRoot.updateMatrixWorld(true);
      modelClone.traverse((n) => { if (n.isSkinnedMesh) n.computeBoundingBox(); });
      this._tmpBox.setFromObject(templateRoot, true);
      this._tmpBox.getSize(this._tmpSize);
      tempMixer?.stopAllAction();

      modelClone.traverse((child) => {
        if (!child.isMesh) return;
        child.frustumCulled = false;
        child.castShadow = !this.isMobile;
        child.receiveShadow = !this.isMobile;
        if (child.geometry && !seenGeos.has(child.geometry)) {
          seenGeos.add(child.geometry);
          this._sharedGeometries.push(child.geometry);
        }
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let m = 0; m < mats.length; m++) {
          const mat = mats[m];
          if (!mat || seenMats.has(mat)) continue;
          seenMats.add(mat);
          if (mat.map && mat.map.anisotropy !== aniso) mat.map.anisotropy = aniso;
          mat.shadowSide = THREE.FrontSide;
          mat.needsUpdate = true;
          this._sharedMaterials.push(mat);
        }
      });

      const bodyY = Math.max(0.14, this._tmpSize.y * 0.45);
      const bodyRadius = Math.max(0.16, cfg.radius * 0.95);
      const headY = Math.max(0.20, this._tmpSize.y * 0.72);
      const headZ = Math.max(0.14, this._tmpSize.z * 0.32);
      const headRadius = Math.max(0.10, bodyRadius * 0.65);

      this._templates.set(cfg.key, {
        cfg,
        templateRoot,
        clips,
        halfWidth: Math.max(0.12, this._tmpSize.x * 0.5),
        bodyY,
        bodyRadiusSq: bodyRadius * bodyRadius,
        headY,
        headZ,
        headRadiusSq: headRadius * headRadius
      });
    }
  }

  _initLootRings() {
    this._lootRingGeo = new THREE.RingGeometry(0.26, 0.36, 20);
    this._lootRingGeo.rotateX(-Math.PI / 2);
    this._lootRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(this._lootRingGeo, this._lootRingMat);
      ring.visible = false;
      ring.frustumCulled = true;
      this.group.add(ring);
      this._lootRings.push(ring);
    }
  }

  _isOpenDryGround(x, z, refH = 80, maxStreetY = 6.2, minStreetY = 0.08) {
    if (this.oceanSystem?.isExteriorSeaPoint(x, z)) return null;
    const gy = this.city.getGroundHeight(x, z, refH, true);
    if (gy === null || gy < minStreetY || gy > maxStreetY) return null;
    const gA = this.city.getGroundHeight(x + 0.65, z + 0.65, gy + 0.65, true);
    const gB = this.city.getGroundHeight(x - 0.65, z - 0.65, gy + 0.65, true);
    if (gA === null || gB === null || Math.abs(gA - gy) > 0.25 || Math.abs(gB - gy) > 0.25) return null;
    if (!isSpotOpen(this.city, this.carManager, x, gy, z, this._hit)) return null;
    return gy;
  }

  _collectSpawnSpots() {
    const b = this.city?.boundingBox;
    if (!b) return;
    const heroSpawn = this.city.getStreetSpawnPoint();
    const maxStreetY = Math.max(2.5, heroSpawn.y + 0.6);

    for (let dist = 20; dist <= 72; dist += 14) {
      for (let zOff = -1.2; zOff <= 1.3; zOff += 1.2) {
        const x = heroSpawn.x - dist + (Math.random() - 0.5) * 2.0;
        const z = heroSpawn.z + zOff;
        const gy = this._isOpenDryGround(x, z, heroSpawn.y + 1.8, maxStreetY);
        if (gy === null) continue;
        const spot = { x, y: gy, z };
        this._nearSpawnSpots.push(spot);
        this.spawnSpots.push(spot);
      }
    }

    const step = 28.0;
    for (let gx = b.min.x + 14; gx <= b.max.x - 14; gx += step) {
      for (let gz = b.min.z + 14; gz <= b.max.z - 14; gz += step) {
        const x = gx + (Math.random() - 0.5) * 9.0;
        const z = gz + (Math.random() - 0.5) * 9.0;
        const dx = x - heroSpawn.x;
        const dz = z - heroSpawn.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < 22 * 22) continue;
        const gy = this._isOpenDryGround(x, z, 80, maxStreetY);
        if (gy === null) continue;
        const spot = { x, y: gy, z };
        this.spawnSpots.push(spot);
        if (dSq <= 82 * 82) this._nearSpawnSpots.push(spot);
      }
    }

    if (this.spawnSpots.length === 0) {
      for (let k = 1; k <= 6; k++) {
        const spot = { x: heroSpawn.x - k * 20, y: heroSpawn.y, z: heroSpawn.z };
        this.spawnSpots.push(spot);
        this._nearSpawnSpots.push(spot);
      }
    }
  }

  _createPool() {
    const shadowSample = createContactShadowMesh(0.38, 0.48, 0.42);
    this._sharedShadowGeo = shadowSample.geometry;
    this._sharedShadowMat = shadowSample.material;

    for (let i = 0; i < SPECIES_CONFIG.length; i++) {
      const cfg = SPECIES_CONFIG[i];
      const tpl = this._templates.get(cfg.key);
      if (!tpl) continue;

      for (let c = 0; c < cfg.copies; c++) {
        const root = new THREE.Group();
        root.name = `Animal_${cfg.key}_${c}`;

        const visual = skeletonClone(tpl.templateRoot);
        const scaleVar = 0.94 + (((c * 37 + i * 19) % 5) / 4) * 0.12;
        visual.scale.setScalar(scaleVar);
        root.add(visual);

        const mixer = new THREE.AnimationMixer(visual);
        const hasMultiClips = tpl.clips.idle !== tpl.clips.run || tpl.clips.walk !== tpl.clips.run || Boolean(tpl.clips.death);
        const actions = {
          idle: tpl.clips.idle ? mixer.clipAction(tpl.clips.idle) : null,
          walk: tpl.clips.walk ? mixer.clipAction(tpl.clips.walk) : null,
          run: tpl.clips.run ? mixer.clipAction(tpl.clips.run) : null,
          attack: (tpl.clips.attack && tpl.clips.attack !== tpl.clips.run) ? mixer.clipAction(tpl.clips.attack) : null,
          death: tpl.clips.death ? mixer.clipAction(tpl.clips.death) : null
        };

        if (actions.death) {
          actions.death.setLoop(THREE.LoopOnce, 1);
          actions.death.clampWhenFinished = true;
        }

        if (hasMultiClips) {
          for (let kIdx = 0; kIdx < CLIP_KEYS.length; kIdx++) {
            const k = CLIP_KEYS[kIdx];
            const act = actions[k];
            if (!act) continue;
            act.play();
            act.setEffectiveWeight(k === 'walk' ? 1 : 0);
            act.enabled = (k === 'walk');
            if (k === 'walk' && act.getClip()) act.time = Math.random() * act.getClip().duration;
          }
        } else if (actions.walk) {
          actions.walk.play();
          if (tpl.clips.walk) actions.walk.time = Math.random() * tpl.clips.walk.duration;
        }

        const shadow = new THREE.Mesh(this._sharedShadowGeo, this._sharedShadowMat);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.008;
        shadow.scale.setScalar(scaleVar * (cfg.predator ? 1.25 : 1.0));
        shadow.renderOrder = 2;
        root.add(shadow);

        root.visible = false;
        this.group.add(root);

        const shadowMeshes = [];
        if (!this.isMobile) {
          visual.traverse((n) => { if (n.isMesh) shadowMeshes.push(n); });
        }

        const entity = {
          id: this.pool.length,
          tpl,
          cfg,
          root,
          visual,
          shadow,
          shadowMeshes,
          shadowsEnabled: !this.isMobile,
          scaleVar,
          mixer,
          actions,
          multiClip: hasMultiClips,
          weights: { idle: 0, walk: 1, run: 0, attack: 0 },
          animAccum: Math.random() * 0.03,
          pos: new THREE.Vector3(),
          targetY: 0,
          yaw: 0,
          hp: cfg.hp,
          maxHp: cfg.hp,
          state: 'roam',
          active: false,
          harvested: false,
          respawnTimer: 0,
          speed: cfg.cruise,
          targetSpeed: cfg.cruise,
          actualSpeed: cfg.cruise,
          carBreakoffTimer: 0,
          prowlSign: (this.pool.length % 2 === 0 ? 1 : -1),
          steerTimer: Math.random() * 0.25,
          aiTimer: 2.0 + Math.random() * 3.5,
          wanderYaw: Math.random() * TWO_PI,
          panicTimer: 0,
          attackCooldown: 0,
          attackAnimTimer: 0,
          flinchTimer: 0,
          bankAngle: 0,
          pitchAngle: 0,
          deadAge: 0,
          rollSign: (this.pool.length % 2 === 0 ? 1 : -1),
          herdSpreadYaw: ((this.pool.length % 5) - 2) * 0.16,
          lastGroundX: 1e6,
          lastGroundZ: 1e6
        };

        if (c === 0) this._speciesReps.push(entity);
        this.pool.push(entity);
      }
    }

    // Release source template clones now that all pooled animals are built
    this._templates.clear();
    this.spawnAllForDaytime();
  }

  _resetAnimalAtSpot(a, spot) {
    a.pos.set(spot.x, spot.y, spot.z);
    a.targetY = spot.y;
    a.yaw = Math.random() * TWO_PI;
    a.wanderYaw = a.yaw;
    a.hp = a.maxHp;
    a.state = 'roam';
    a.active = true;
    a.harvested = false;
    a.respawnTimer = 0;
    const initSpeed = a.cfg.alwaysRun ? a.cfg.cruise * (0.92 + Math.random() * 0.2) : a.cfg.cruise;
    a.speed = initSpeed;
    a.targetSpeed = initSpeed;
    a.actualSpeed = initSpeed;
    a.carBreakoffTimer = 0;
    a.panicTimer = 0;
    a.attackCooldown = 0;
    a.attackAnimTimer = 0;
    a.flinchTimer = 0;
    a.bankAngle = 0;
    a.pitchAngle = 0;
    a.deadAge = 0;
    a.animAccum = 0;
    a.steerTimer = Math.random() * 0.15;
    a.aiTimer = 2.5 + Math.random() * 4.0;
    a.lastGroundX = spot.x;
    a.lastGroundZ = spot.z;

    a.root.position.copy(a.pos);
    a.root.rotation.set(0, a.yaw, 0);
    a.visual.position.set(0, 0, 0);
    a.visual.rotation.set(0, 0, 0);
    a.shadow.visible = true;
    a.root.visible = false;

    a.mixer.timeScale = 1;
    a.weights.idle = 0;
    a.weights.walk = 1;
    a.weights.run = 0;
    a.weights.attack = 0;
    if (a.actions.death) {
      a.actions.death.stop();
      a.actions.death.enabled = false;
    }
    if (a.multiClip) {
      for (let kIdx = 0; kIdx < CLIP_KEYS.length; kIdx++) {
        const k = CLIP_KEYS[kIdx];
        const act = a.actions[k];
        if (!act) continue;
        act.enabled = (k === 'walk');
        act.setEffectiveWeight(k === 'walk' ? 1 : 0);
        if (k === 'walk') act.play();
      }
    } else if (a.actions.walk) {
      a.actions.walk.enabled = true;
      a.actions.walk.play();
    }
    a.mixer.update(0);
  }

  _isFarFromPredators(x, z, ignoreId = -1) {
    for (let j = 0; j < this.pool.length; j++) {
      const o = this.pool[j];
      if (!o.active || !o.cfg.predator || o.id === ignoreId) continue;
      const dx = x - o.pos.x;
      const dz = z - o.pos.z;
      if (dx * dx + dz * dz < MIN_PREDATOR_SEP_SQ) return false;
    }
    return true;
  }

  spawnAllForDaytime() {
    if (this.spawnSpots.length === 0 || this.pool.length === 0) return;
    this._activePredatorId = null;
    const heroSpawn = this.city.getStreetSpawnPoint();
    const placed = [];
    const placedPreds = [];

    const pickSpot = (candidates, fallbackPool, isPred, minSepSq) => {
      const src = candidates.length > 0 ? candidates : fallbackPool;
      let bestSpot = src[Math.floor(Math.random() * src.length)];
      let bestMinSq = -1;
      const offset = Math.floor(Math.random() * src.length);
      const limit = Math.min(src.length, 64);

      for (let t = 0; t < limit; t++) {
        const s = src[(offset + t * 7) % src.length];
        if (isPred) {
          const hdx = s.x - heroSpawn.x;
          const hdz = s.z - heroSpawn.z;
          // Keep rare predators far out from SafeHouse (>= 75m)
          if (hdx * hdx + hdz * hdz < 75 * 75) continue;
        }
        const compareList = isPred ? placedPreds : placed;
        let minSq = Infinity;
        for (let p = 0; p < compareList.length; p++) {
          const dx = s.x - compareList[p].x;
          const dz = s.z - compareList[p].z;
          const dSq = dx * dx + dz * dz;
          if (dSq < minSq) minSq = dSq;
        }
        if (minSq >= minSepSq) {
          placed.push(s);
          if (isPred) placedPreds.push(s);
          return s;
        }
        if (minSq > bestMinSq) {
          bestMinSq = minSq;
          bestSpot = s;
        }
      }
      if (bestMinSq < minSepSq * 0.5 && src !== fallbackPool && fallbackPool.length > 0) {
        return pickSpot(fallbackPool, fallbackPool, isPred, minSepSq);
      }
      placed.push(bestSpot);
      if (isPred) placedPreds.push(bestSpot);
      return bestSpot;
    };

    const repIds = new Set(this._speciesReps.map((e) => e.id));
    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (a.cfg.predator) {
        // Keep Tiger & Bear strictly >= 44m apart in separate territories across the world
        const spot = pickSpot(this.spawnSpots, this.spawnSpots, true, MIN_PREDATOR_SEP_SQ);
        this._resetAnimalAtSpot(a, spot);
      } else {
        const useNear = this._nearSpawnSpots.length > 0 && repIds.has(a.id);
        const spot = pickSpot(useNear ? this._nearSpawnSpots : this.spawnSpots, this.spawnSpots, false, MIN_SPAWN_SEP_SQ);
        this._resetAnimalAtSpot(a, spot);
      }
    }

    this.activeCount = this.pool.length;
    this.nearestDeadCarcass = null;
  }

  setShaderWarmup(active) {
    if (active) {
      this.group.visible = true;
      for (let i = 0; i < this._speciesReps.length; i++) this._speciesReps[i].root.visible = true;
    } else {
      this._syncGroupVisibility();
    }
  }

  setSuspended(suspended) {
    this.isSuspended = Boolean(suspended);
    this._syncGroupVisibility();
  }

  setNightState(isNight) {
    const nightNow = Boolean(isNight);
    if (this.isNight === nightNow) return;
    this.isNight = nightNow;
    if (!nightNow) this.spawnAllForDaytime();
    this._syncGroupVisibility();
  }

  resetForNewRun() {
    this.spawnAllForDaytime();
    this._syncGroupVisibility();
  }

  _syncGroupVisibility() {
    const canShow = !this.isSuspended && !this.isNight;
    this.group.visible = canShow;
    if (!canShow) {
      this.nearestDeadCarcass = null;
      this._activePredatorId = null;
      for (let i = 0; i < this._lootRings.length; i++) this._lootRings[i].visible = false;
    }
  }

  onGunshotHeard(origin) {
    if (!origin || this.isSuspended || this.isNight || this.activeCount === 0) return;
    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active || a.state === 'dead') continue;
      const dx = a.pos.x - origin.x;
      const dz = a.pos.z - origin.z;
      if (dx * dx + dz * dz <= GUNSHOT_PANIC_SQ) {
        if (a.cfg.predator) {
          if (this._activePredatorId === null || this._activePredatorId === a.id) {
            this._activePredatorId = a.id;
            a.state = 'chase';
            a.panicTimer = 9.0;
          }
        } else {
          a.state = 'flee';
          a.panicTimer = 5.0 + Math.random() * 2.5;
          a.wanderYaw = Math.atan2(dx, dz) + a.herdSpreadYaw;
        }
      }
    }
  }

  raycastBulletHit(rayOrigin, rayDir, minDist = 0.25, maxDist = 68.0) {
    if (this.isSuspended || this.isNight || this.activeCount === 0) return null;

    let bestT = maxDist;
    let bestAnimal = null;
    let bestHeadshot = false;
    const ox = rayOrigin.x, oy = rayOrigin.y, oz = rayOrigin.z;
    const dx = rayDir.x, dy = rayDir.y, dz = rayDir.z;

    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active || a.state === 'dead' || !a.root.visible) continue;
      const ax = a.pos.x, ay = a.pos.y, az = a.pos.z;
      const proj = (ax - ox) * dx + (az - oz) * dz;
      if (proj < minDist - 0.6 || proj > bestT + 0.6) continue;

      const tpl = a.tpl;
      const s = a.scaleVar;
      const tb = raySphereDistance(ox, oy, oz, dx, dy, dz, ax, ay + tpl.bodyY * s, az, tpl.bodyRadiusSq * s * s, minDist, bestT);
      if (tb > 0 && tb < bestT) {
        bestT = tb;
        bestAnimal = a;
        bestHeadshot = false;
      }
      const hx = ax + Math.sin(a.yaw) * tpl.headZ * s;
      const hz = az + Math.cos(a.yaw) * tpl.headZ * s;
      const th = raySphereDistance(ox, oy, oz, dx, dy, dz, hx, ay + tpl.headY * s, hz, tpl.headRadiusSq * s * s, minDist, bestT);
      if (th > 0 && th < bestT) {
        bestT = th;
        bestAnimal = a;
        bestHeadshot = true;
      }
    }

    if (!bestAnimal) return null;
    this._rayHitPoint.set(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT);
    this._rayHit.animal = bestAnimal;
    this._rayHit.distance = bestT;
    this._rayHit.isHeadshot = bestHeadshot;
    return this._rayHit;
  }

  damageAnimal(animal, damage, dirX = 0, dirZ = 0, isHeadshot = false) {
    if (!animal || !animal.active || animal.state === 'dead') {
      return { killed: false, isHeadshot: false };
    }

    animal.hp = Math.max(0, animal.hp - damage);
    if (animal.hp <= 0) {
      if (this._activePredatorId === animal.id) this._activePredatorId = null;
      animal.state = 'dead';
      animal.deadAge = 0;
      animal.speed = 0;
      animal.targetSpeed = 0;
      animal.flinchTimer = 0;
      animal.attackAnimTimer = 0;
      if (animal.actions.death) {
        for (let kIdx = 0; kIdx < CLIP_KEYS.length; kIdx++) {
          const act = animal.actions[CLIP_KEYS[kIdx]];
          if (act) { act.setEffectiveWeight(0); act.enabled = false; }
        }
        animal.actions.death.enabled = true;
        animal.actions.death.reset().setEffectiveWeight(1).play();
        animal.mixer.timeScale = 1.0;
      } else {
        animal.mixer.timeScale = 0;
      }
      this._delta.set(dirX * 0.14, 0, dirZ * 0.14);
      this.city.resolveHorizontalCollision(animal.pos, this._delta, animal.cfg.radius);
      animal.pos.add(this._delta);
      animal.root.position.copy(animal.pos);
      return { killed: true, isHeadshot };
    }

    animal.flinchTimer = 0.22;
    if (animal.cfg.predator) {
      this._activePredatorId = animal.id;
      animal.state = 'chase';
      animal.panicTimer = 9.0;
    } else {
      animal.state = 'flee';
      animal.panicTimer = 6.5;
      if (dirX * dirX + dirZ * dirZ > 0.01) {
        animal.wanderYaw = Math.atan2(dirX, dirZ) + animal.herdSpreadYaw;
      }
    }
    this._delta.set(dirX * 0.10, 0, dirZ * 0.10);
    this.city.resolveHorizontalCollision(animal.pos, this._delta, animal.cfg.radius);
    animal.pos.add(this._delta);
    return { killed: false, isHeadshot };
  }

  _collectCarcass(a) {
    if (!a.active || a.harvested) return;
    a.harvested = true;
    // Keep the dead animal body lying visibly on the ground; recycle only after long cooldown out of sight
    a.respawnTimer = CARCASS_RESPAWN_SECONDS;
    if (this.nearestDeadCarcass === a) this.nearestDeadCarcass = null;
    if (this._onHarvestCallback) this._onHarvestCallback(a);
  }

  _sampleGroundAndSlope(a, nearDetail) {
    const dx = a.pos.x - a.lastGroundX;
    const dz = a.pos.z - a.lastGroundZ;
    if (dx * dx + dz * dz <= GROUND_SAMPLE_STEP_SQ) return;

    a.lastGroundX = a.pos.x;
    a.lastGroundZ = a.pos.z;
    const gy = this.city.getGroundHeight(a.pos.x, a.pos.z, a.pos.y + 0.9, true);
    if (gy !== null && Number.isFinite(gy) && gy >= -0.05) a.targetY = gy;

    if (nearDetail && a.speed > 0.25) {
      const fx = Math.sin(a.yaw) * 0.45;
      const fz = Math.cos(a.yaw) * 0.45;
      const gFront = this.city.getGroundHeight(a.pos.x + fx, a.pos.z + fz, a.targetY + 0.8, true);
      if (gFront !== null && Math.abs(gFront - a.targetY) < 0.45) {
        a.pitchAngle = THREE.MathUtils.clamp(-Math.atan2(gFront - a.targetY, 0.45), -0.26, 0.26);
      } else {
        a.pitchAngle = 0;
      }
    } else {
      a.pitchAngle = 0;
    }
  }

  _isHeadingClear(a, yaw, lookDist = 2.6) {
    const sx = Math.sin(yaw);
    const sz = Math.cos(yaw);
    const px = a.pos.x + sx * lookDist;
    const pz = a.pos.z + sz * lookDist;
    if (this.oceanSystem?.isExteriorSeaPoint(px, pz)) return false;

    const gy = this.city.getGroundHeight(px, pz, a.pos.y + 0.85, true);
    if (gy === null || Math.abs(gy - a.pos.y) > 0.65) return false;

    if (this.city.obstacleBVH?.raycast(a.pos.x, a.pos.y + 0.45, a.pos.z, sx, 0, sz, 0.1, lookDist, this._hit)) {
      return false;
    }
    return true;
  }

  _steerAroundObstacles(a, dt, desiredYaw = a.wanderYaw) {
    a.steerTimer -= dt;
    if (a.steerTimer > 0) return;
    a.steerTimer = 0.14;

    if (this._isHeadingClear(a, desiredYaw, 2.5)) {
      a.wanderYaw = desiredYaw;
      return;
    }

    const s = a.rollSign;
    const offsets = [0.45 * s, -0.45 * s, 0.95 * s, -0.95 * s, 1.65 * s, -1.65 * s, Math.PI * 0.85 * s];
    for (let i = 0; i < offsets.length; i++) {
      const candidate = desiredYaw + offsets[i];
      if (this._isHeadingClear(a, candidate, 2.3)) {
        a.wanderYaw = candidate;
        return;
      }
    }
    a.wanderYaw = desiredYaw + Math.PI;
  }

  _stepDeadCarcass(a, dt, heroPos, heroDistSq, inAnyVehicle) {
    a.deadAge += dt;
    a.shadow.visible = false;

    if (a.actions.death) {
      a.mixer.update(dt);
    } else {
      const fallT = Math.min(1, a.deadAge / 0.28);
      const ease = 1 - (1 - fallT) * (1 - fallT);
      a.visual.rotation.set(0, 0, a.rollSign * (Math.PI * 0.48) * ease);
      a.visual.position.set(0, a.tpl.halfWidth * a.scaleVar * 0.45 * ease, 0);
    }

    if (!a.harvested && !inAnyVehicle && heroDistSq <= HARVEST_RADIUS_SQ && Math.abs(heroPos.y - a.pos.y) <= 1.35) {
      this._collectCarcass(a);
      return true;
    }
    return false;
  }

  _updatePredatorAI(a, dt, targetPos, dxTarget, dzTarget, targetDistSq, inProtectedVeh, inBike, lowVeh, vehSpeed, moveX, moveZ, onAttackHero) {
    const cfg = a.cfg;

    if (lowVeh) {
      const ramThreshold = inProtectedVeh ? 4.8 : 9.0;
      const vdx = a.pos.x - lowVeh.group.position.x;
      const vdz = a.pos.z - lowVeh.group.position.z;
      const impactR = (lowVeh.radius || 1.0) + cfg.radius;
      if (Math.abs(vehSpeed) >= ramThreshold && vdx * vdx + vdz * vdz < impactR * impactR && Math.abs(a.pos.y - lowVeh.group.position.y) < 1.35) {
        this.damageAnimal(a, inProtectedVeh ? 110 : 75, moveX, moveZ, false);
        return a.state === 'dead';
      }
    }

    if (a.flinchTimer > 0) a.flinchTimer = Math.max(0, a.flinchTimer - dt);
    if (a.attackCooldown > 0) a.attackCooldown = Math.max(0, a.attackCooldown - dt);
    if (a.attackAnimTimer > 0) a.attackAnimTimer = Math.max(0, a.attackAnimTimer - dt);
    if (a.carBreakoffTimer > 0) a.carBreakoffTimer = Math.max(0, a.carBreakoffTimer - dt);

    // Exiting protected Car clears breakoff immediately so predator engages on foot/bike
    if (!inProtectedVeh && a.carBreakoffTimer > 0) a.carBreakoffTimer = 0;

    const detectR = lowVeh ? cfg.aggroDist + 6.0 : cfg.aggroDist;
    const vehOuterR = lowVeh ? (lowVeh.radius || (inBike ? 0.75 : 1.5)) : 0;
    const attackReach = lowVeh ? (vehOuterR + cfg.radius + (inProtectedVeh ? 0.55 : 0.45)) : cfg.attackDist;
    const targetDist = Math.sqrt(targetDistSq);
    const inAggro = targetDist <= detectR && Math.abs(targetPos.y - a.pos.y) <= 4.5 && a.carBreakoffTimer <= 0;

    // 1-on-1 lock: only ONE predator actively hunts/attacks Hero at any moment; other predators keep territorial distance
    const isMyTurn = (this._activePredatorId === null || this._activePredatorId === a.id);

    if ((inAggro || a.panicTimer > 0) && isMyTurn && a.carBreakoffTimer <= 0) {
      this._activePredatorId = a.id;
      if (!inAggro) a.panicTimer = Math.max(0, a.panicTimer - dt);
      const toTargetYaw = Math.atan2(-dxTarget, -dzTarget);

      if (targetDist <= attackReach) {
        if (inProtectedVeh) {
          // Inside an armored Car: swipe once then break off & trot away cleanly instead of standing behind the bumper!
          a.carBreakoffTimer = 7.0;
          if (this._activePredatorId === a.id) this._activePredatorId = null;
          const awayYaw = Math.atan2(dxTarget, dzTarget) + a.prowlSign * 0.75;
          this._steerAroundObstacles(a, dt, awayYaw);
          a.state = 'roam';
          a.targetSpeed = cfg.cruise * 1.35;
        } else {
          a.state = 'attack';
          a.targetSpeed = 0;
          a.wanderYaw = toTargetYaw;
          a.yaw = lerpAngle(a.yaw, toTargetYaw, 1 - Math.exp(-13 * dt));

          if (a.attackCooldown <= 0) {
            a.attackCooldown = cfg.attackCd;
            a.attackAnimTimer = a.actions.attack ? a.actions.attack.getClip().duration : 0.45;
            a.speed *= 0.25;
            if (a.actions.attack) a.actions.attack.time = 0;
            if (onAttackHero) {
              onAttackHero(cfg.attackDmg, a);
            }
          }
        }
      } else if (a.attackAnimTimer > 0.15) {
        // Brief follow-through pause after striking so Hero can dodge/sprint away instead of glue-chasing
        a.state = 'attack';
        a.targetSpeed = 0;
      } else {
        a.state = 'chase';
        const flankBias = (cfg.key === 'tiger' && targetDist > 5.0 && targetDist < 14.0)
          ? a.rollSign * 0.22
          : 0;
        this._steerAroundObstacles(a, dt, toTargetYaw + flankBias);
        a.targetSpeed = cfg.sprint;
      }
    } else {
      if (this._activePredatorId === a.id) this._activePredatorId = null;
      a.state = 'roam';

      // If breaking off from a Car or yielding to another predator, smoothly patrol away from the vehicle
      if ((a.carBreakoffTimer > 0 && targetDist < 14.0) || (!isMyTurn && targetDist < 28.0)) {
        const awayYaw = Math.atan2(dxTarget, dzTarget) + a.prowlSign * 0.65;
        this._steerAroundObstacles(a, dt, awayYaw);
        a.targetSpeed = cfg.cruise * 1.25;
      } else {
        a.aiTimer -= dt;
        if (a.aiTimer <= 0) {
          if (!cfg.alwaysRun && Math.random() < cfg.pauseChance) {
            a.aiTimer = 1.6 + Math.random() * 2.0;
            a.targetSpeed = 0;
          } else {
            a.wanderYaw = a.yaw + (Math.random() - 0.5) * 0.95;
            a.aiTimer = 3.0 + Math.random() * 3.5;
            a.targetSpeed = cfg.cruise * (0.9 + Math.random() * 0.2);
          }
        }
      }
    }

    a.speed = THREE.MathUtils.lerp(a.speed, a.targetSpeed, 1 - Math.exp(-9.0 * dt));
    return false;
  }

  _updateThreatAndSpeed(a, dt, heroPos, dxHero, dzHero, heroDistSq, isVehFast, vehPos, moveX, moveZ) {
    const cfg = a.cfg;

    if (isVehFast && vehPos) {
      const vdx = a.pos.x - vehPos.x;
      const vdz = a.pos.z - vehPos.z;
      const minR = 0.82 + cfg.radius;
      if (vdx * vdx + vdz * vdz < minR * minR && Math.abs(a.pos.y - vehPos.y) < 1.3) {
        this.damageAnimal(a, a.maxHp + 10, moveX, moveZ, false);
        return true;
      }
    }

    if (a.flinchTimer > 0) a.flinchTimer = Math.max(0, a.flinchTimer - dt);

    const detectR = isVehFast ? cfg.fleeDist + 6.0 : cfg.fleeDist;
    if (heroDistSq <= detectR * detectR && Math.abs(heroPos.y - a.pos.y) <= 3.5) {
      if (a.state !== 'flee') a.steerTimer = 0;
      a.state = 'flee';
      a.panicTimer = 5.2;
      const awayYaw = Math.atan2(dxHero, dzHero) + a.herdSpreadYaw;
      this._steerAroundObstacles(a, dt, awayYaw);
    } else if (a.state === 'flee') {
      a.panicTimer -= dt;
      if (a.panicTimer <= 0 && heroDistSq > SAFE_CALM_DIST_SQ) {
        a.state = 'roam';
        a.targetSpeed = cfg.cruise;
        a.aiTimer = 2.5 + Math.random() * 3.0;
      }
    }

    if (a.state === 'flee') {
      a.targetSpeed = a.panicTimer > 4.2 ? cfg.sprint * 1.08 : cfg.sprint;
    } else {
      a.aiTimer -= dt;
      if (a.aiTimer <= 0) {
        if (!cfg.alwaysRun && Math.random() < cfg.pauseChance) {
          a.aiTimer = 1.4 + Math.random() * 1.6;
          a.targetSpeed = 0;
        } else {
          a.wanderYaw = a.yaw + (Math.random() - 0.5) * 0.95;
          a.aiTimer = 3.0 + Math.random() * 3.6;
          a.targetSpeed = cfg.key === 'deer_lowpoly' && Math.random() < 0.65
            ? cfg.sprint * 0.82
            : cfg.cruise * (0.95 + Math.random() * 0.22);
        }
      }
    }

    const accel = a.state === 'flee' ? 12.0 : 6.5;
    a.speed = THREE.MathUtils.lerp(a.speed, a.targetSpeed, 1 - Math.exp(-accel * dt));
    return false;
  }

  _moveAndSteerAnimal(a, dt, nearDetail) {
    const cfg = a.cfg;
    if (a.state !== 'chase' && a.state !== 'flee') this._steerAroundObstacles(a, dt, a.wanderYaw);

    const step = a.speed * dt;
    const preX = a.pos.x;
    const preZ = a.pos.z;

    this._delta.set(Math.sin(a.wanderYaw) * step, 0, Math.cos(a.wanderYaw) * step);
    this.city.resolveHorizontalCollision(a.pos, this._delta, cfg.radius);
    a.pos.x += this._delta.x;
    a.pos.z += this._delta.z;
    this.carManager?.resolveCarCollisions(a.pos, cfg.radius);

    if (this.oceanSystem?.isExteriorSeaPoint(a.pos.x, a.pos.z)) {
      a.pos.x = preX;
      a.pos.z = preZ;
      a.wanderYaw += Math.PI * 0.82;
    }

    const moved = Math.hypot(a.pos.x - preX, a.pos.z - preZ);
    a.actualSpeed = dt > 1e-4 ? Math.min(a.speed, (moved / dt) * 1.1) : a.speed;
    if (moved < step * 0.35 && step > 0.01) {
      a.wanderYaw += a.rollSign * 0.72;
    }

    const yawRate = (a.state === 'flee' || a.state === 'chase') ? 11.5 : 5.2;
    const yawDiff = wrapAngle(a.wanderYaw - a.yaw);
    a.yaw += yawDiff * (1 - Math.exp(-yawRate * dt));

    const targetBank = THREE.MathUtils.clamp(-yawDiff * (a.state === 'chase' || a.state === 'flee' ? 0.13 : 0.05), -0.11, 0.11);
    a.bankAngle = THREE.MathUtils.lerp(a.bankAngle, targetBank, 1 - Math.exp(-8 * dt));

    if (nearDetail || moved > 0.04) this._sampleGroundAndSlope(a, nearDetail);
    a.pos.y = THREE.MathUtils.lerp(a.pos.y, a.targetY, 1 - Math.exp(-14 * dt));
  }

  _updateSkeletalAnimation(a, dt, distSq = 0) {
    const cfg = a.cfg;
    const blend = 1 - Math.exp(-9.5 * dt);
    const scaleComp = 1 / a.scaleVar;

    if (a.multiClip) {
      let tIdle = 0, tWalk = 0, tRun = 0, tAtk = 0;
      if (a.state === 'attack' && a.actions.attack) {
        tAtk = 1;
        a.mixer.timeScale = 1.30;
      } else if (a.actualSpeed < 0.22) {
        tIdle = 1;
        a.mixer.timeScale = 1.0;
      } else if (a.actualSpeed > cfg.cruise * 1.25 || a.state === 'flee' || a.state === 'chase') {
        tRun = 1;
        a.mixer.timeScale = THREE.MathUtils.clamp((a.actualSpeed * scaleComp) / cfg.runStrideRef, 0.85, 2.25);
      } else {
        tWalk = 1;
        a.mixer.timeScale = THREE.MathUtils.clamp((a.actualSpeed * scaleComp) / cfg.strideRef, 0.80, 1.85);
      }

      a.weights.idle += (tIdle - a.weights.idle) * blend;
      a.weights.walk += (tWalk - a.weights.walk) * blend;
      a.weights.run += (tRun - a.weights.run) * blend;
      a.weights.attack += (tAtk - a.weights.attack) * blend;

      for (let kIdx = 0; kIdx < CLIP_KEYS.length; kIdx++) {
        const k = CLIP_KEYS[kIdx];
        const act = a.actions[k];
        if (!act) continue;
        const w = a.weights[k];
        act.enabled = w > 0.005;
        if (act.enabled) act.setEffectiveWeight(w);
      }
    } else if (cfg.alwaysRun) {
      if (a.state === 'attack' && a.attackAnimTimer > 0.05) {
        a.mixer.timeScale = 1.45;
      } else if (a.state === 'attack' || a.actualSpeed < 0.28) {
        // Planted low crouch stance when watching a stopped car or blocked (never run in place on a treadmill!)
        a.mixer.timeScale = 0;
        if (cfg.key === 'tiger' && a.actions.walk) {
          a.actions.walk.time = 0.10;
        }
      } else {
        const ref = (a.state === 'flee' || a.state === 'chase') ? cfg.runStrideRef : cfg.strideRef;
        a.mixer.timeScale = THREE.MathUtils.clamp((a.actualSpeed * scaleComp) / ref, 0.68, 1.80);
      }
    } else {
      if (a.actualSpeed < 0.14) {
        const phase = a.actions.walk ? (a.actions.walk.time % 1.316) : 0;
        a.mixer.timeScale = (phase > 0.12 && phase < 1.20) ? 0.65 : 0;
      } else {
        a.mixer.timeScale = THREE.MathUtils.clamp((a.actualSpeed * scaleComp) / cfg.strideRef, 0.65, 2.65);
      }
    }

    if (distSq <= ANIM_FULL_LOD_SQ || a.state === 'chase' || a.state === 'attack') {
      a.mixer.update(dt + a.animAccum);
      a.animAccum = 0;
    } else {
      a.animAccum += dt;
      if (a.animAccum >= 0.033) {
        a.mixer.update(a.animAccum);
        a.animAccum = 0;
      }
    }

    const flinchRoll = a.flinchTimer > 0 ? a.rollSign * Math.sin(a.flinchTimer * 26) * 0.14 : 0;
    const attackLunge = (a.cfg.predator && !a.actions.attack && a.attackAnimTimer > 0)
      ? Math.sin((a.attackAnimTimer / 0.45) * Math.PI) * 0.28
      : 0;
    a.visual.rotation.x = THREE.MathUtils.lerp(a.visual.rotation.x, a.pitchAngle + attackLunge, 1 - Math.exp(-8 * dt));
    a.visual.rotation.z = a.bankAngle + flinchRoll;
    a.root.position.copy(a.pos);
    a.root.rotation.y = a.yaw;
  }

  _tryRecycleSpotAroundHero(a, heroPos, minDist, maxDist) {
    if (a.cfg.predator) {
      const heroOnLand = !this.oceanSystem?.isExteriorSeaPoint(heroPos.x, heroPos.z);
      if (heroOnLand) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const ang = Math.random() * TWO_PI;
          const dist = minDist + Math.random() * (maxDist - minDist);
          const px = heroPos.x + Math.sin(ang) * dist;
          const pz = heroPos.z + Math.cos(ang) * dist;
          if (!this._isFarFromPredators(px, pz, a.id)) continue;
          const gy = this._isOpenDryGround(px, pz, heroPos.y + 3.2, heroPos.y + 2.6, Math.max(0.08, heroPos.y - 3.5));
          if (gy === null) continue;
          const wasInactive = !a.active;
          this._resetAnimalAtSpot(a, { x: px, y: gy, z: pz });
          if (wasInactive) this.activeCount++;
          return true;
        }
      }
    }

    const count = this.spawnSpots.length;
    if (count === 0) return false;
    const minSq = minDist * minDist;
    const maxSq = maxDist * maxDist;

    for (let attempt = 0; attempt < 8; attempt++) {
      const spot = this.spawnSpots[Math.floor(Math.random() * count)];
      const dx = spot.x - heroPos.x;
      const dz = spot.z - heroPos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minSq && dSq <= maxSq && Math.abs(spot.y - heroPos.y) <= 6.5) {
        if (a.cfg.predator && !this._isFarFromPredators(spot.x, spot.z, a.id)) continue;
        let tooCloseSame = false;
        for (let j = 0; j < this.pool.length; j++) {
          const other = this.pool[j];
          if (!other.active || other.id === a.id || other.cfg.key !== a.cfg.key) continue;
          const odx = spot.x - other.pos.x;
          const odz = spot.z - other.pos.z;
          if (odx * odx + odz * odz < MIN_SPAWN_SEP_SQ) {
            tooCloseSame = true;
            break;
          }
        }
        if (tooCloseSame) continue;

        const wasInactive = !a.active;
        this._resetAnimalAtSpot(a, spot);
        if (wasInactive) this.activeCount++;
        return true;
      }
    }
    return false;
  }

  update(dt, { hero, activeZone = 'home', isNight = false, activeVehicle = null, activeBike = null, onAttackHero = null } = {}) {
    if (!hero || activeZone !== 'city') {
      if (!this.isSuspended) this.setSuspended(true);
      return;
    }
    if (this.isSuspended) this.setSuspended(false);
    this.setNightState(isNight);
    if (this.isNight) return;

    const heroPos = hero.getPosition();
    const inProtectedVeh = Boolean(activeVehicle);
    const inBike = Boolean(activeBike);
    const lowVeh = activeVehicle || activeBike || null;
    const inAnyVehicle = Boolean(lowVeh);
    const targetPos = lowVeh ? lowVeh.group.position : heroPos;
    const vehSpeed = lowVeh ? Math.abs(lowVeh.speed || 0) : 0;
    const isVehFast = vehSpeed >= 4.2;
    const vehYaw = lowVeh ? (lowVeh.yaw || 0) : 0;
    const moveX = Math.sin(vehYaw);
    const moveZ = Math.cos(vehYaw);
    const heroOnLand = !this.oceanSystem?.isExteriorSeaPoint(heroPos.x, heroPos.z);
    if (this._predatorCooldown > 0) this._predatorCooldown = Math.max(0, this._predatorCooldown - dt);

    let ringSlot = 0;
    let visiblePeaceful = 0;
    let recycledOne = false;
    let closestCarcass = null;
    let closestCarcassSq = CARCASS_PROMPT_SQ;
    const timeSec = performance.now() * 0.004;

    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];

      if (!a.active) {
        if (a.harvested) {
          a.respawnTimer -= dt;
          if (!recycledOne && heroOnLand && a.respawnTimer <= 0) {
            if (a.cfg.predator && this._predatorCooldown > 0) continue;
            recycledOne = this._tryRecycleSpotAroundHero(a, heroPos, a.cfg.predator ? 52 : 36, a.cfg.predator ? 82 : 68);
            if (recycledOne && a.cfg.predator) this._predatorCooldown = PREDATOR_RESPAWN_DELAY;
          }
        }
        continue;
      }

      const dx = a.pos.x - targetPos.x;
      const dz = a.pos.z - targetPos.z;
      const distSq = dx * dx + dz * dz;
      const recycleSq = a.cfg.predator ? PREDATOR_RECYCLE_SQ : RECYCLE_RADIUS_SQ;

      if (distSq > VISIBLE_RADIUS_SQ) {
        if (a.root.visible) a.root.visible = false;
        if (this._activePredatorId === a.id) this._activePredatorId = null;
        if (a.state === 'dead') {
          if (a.harvested) a.respawnTimer -= dt;
          const minDeadAge = a.cfg.predator ? 150.0 : 120.0;
          if (!recycledOne && heroOnLand && a.deadAge > minDeadAge && (!a.harvested || a.respawnTimer <= 0)) {
            if (a.cfg.predator && this._predatorCooldown > 0) continue;
            recycledOne = this._tryRecycleSpotAroundHero(a, heroPos, a.cfg.predator ? 54 : 28, a.cfg.predator ? 84 : 64);
            if (recycledOne && a.cfg.predator) this._predatorCooldown = PREDATOR_RESPAWN_DELAY;
          }
          continue;
        }
        const needMore = a.cfg.predator ? (this._predatorCooldown <= 0) : (visiblePeaceful < MAX_VISIBLE_PEACEFUL);
        if (!recycledOne && heroOnLand && needMore && distSq > recycleSq) {
          recycledOne = this._tryRecycleSpotAroundHero(a, heroPos, a.cfg.predator ? 52 : 24, a.cfg.predator ? 82 : 68);
          if (recycledOne && a.cfg.predator) this._predatorCooldown = PREDATOR_RESPAWN_DELAY;
        }
        continue;
      }

      if (!a.cfg.predator) visiblePeaceful++;
      if (!a.root.visible) a.root.visible = true;
      const nearShadow = a.state !== 'dead' && distSq < SHADOW_LOD_SQ;
      a.shadow.visible = nearShadow;
      if (!this.isMobile && a.shadowsEnabled !== nearShadow) {
        a.shadowsEnabled = nearShadow;
        for (let s = 0; s < a.shadowMeshes.length; s++) a.shadowMeshes[s].castShadow = nearShadow;
      }

      if (a.state === 'dead') {
        this._stepDeadCarcass(a, dt, heroPos, distSq, inAnyVehicle);
        if (!a.harvested) {
          if (!inAnyVehicle && distSq < closestCarcassSq && Math.abs(heroPos.y - a.pos.y) <= 1.35) {
            closestCarcassSq = distSq;
            closestCarcass = a;
          }
          if (ringSlot < this._lootRings.length && distSq < 42 * 42) {
            const ring = this._lootRings[ringSlot++];
            ring.visible = true;
            ring.position.set(a.pos.x, a.pos.y + 0.025, a.pos.z);
            ring.scale.setScalar(0.88 + Math.sin(timeSec + i) * 0.14);
          }
        }
        continue;
      }

      if (a.cfg.predator) {
        const killedNow = this._updatePredatorAI(
          a, dt, targetPos, dx, dz, distSq, inProtectedVeh, inBike, lowVeh, vehSpeed, moveX, moveZ, onAttackHero
        );
        if (killedNow) continue;
      } else {
        const killedNow = this._updateThreatAndSpeed(
          a, dt, heroPos, dx, dz, distSq, isVehFast, targetPos, moveX, moveZ
        );
        if (killedNow) continue;
      }

      const nearDetail = distSq <= DETAIL_LOD_SQ;
      if (a.speed > 0.08) {
        this._moveAndSteerAnimal(a, dt, nearDetail);
      } else {
        a.actualSpeed = 0;
      }
      this._updateSkeletalAnimation(a, dt, distSq);
    }

    this.nearestDeadCarcass = closestCarcass;
    for (let r = ringSlot; r < this._lootRings.length; r++) this._lootRings[r].visible = false;
  }

  dispose() {
    for (let i = 0; i < this.pool.length; i++) this.pool[i]?.mixer?.stopAllAction?.();
    for (let i = 0; i < this._sharedGeometries.length; i++) this._sharedGeometries[i]?.dispose?.();
    for (let i = 0; i < this._sharedMaterials.length; i++) {
      const m = this._sharedMaterials[i];
      m?.map?.dispose?.();
      m?.dispose?.();
    }
    this._sharedShadowGeo?.dispose?.();
    this._sharedShadowMat?.dispose?.();
    this._lootRingGeo?.dispose?.();
    this._lootRingMat?.dispose?.();
    this.scene.remove(this.group);
    this._templates.clear();
    this._speciesReps = [];
    this.pool = [];
    this.spawnSpots = [];
    this._nearSpawnSpots = [];
    this._onHarvestCallback = null;
    this.nearestDeadCarcass = null;
  }
}
