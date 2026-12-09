import * as THREE from 'three';
import { isSpotOpen } from './CityPickupUtils.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const SPECIES_CONFIG = [
  { key: 'Doe',       label: 'Wild Doe',       height: 0.54, hp: 45,  walk: 1.25, sprint: 5.5, fleeDist: 15.0, radius: 0.24, copies: 4 },
  { key: 'Pronghorn', label: 'Pronghorn',      height: 0.58, hp: 45,  walk: 1.30, sprint: 5.8, fleeDist: 16.0, radius: 0.24, copies: 4 },
  { key: 'Bighorn',   label: 'Bighorn Sheep',  height: 0.56, hp: 55,  walk: 1.15, sprint: 5.1, fleeDist: 14.0, radius: 0.26, copies: 4 },
  { key: 'Deer',      label: 'Stag Deer',      height: 0.78, hp: 55,  walk: 1.25, sprint: 5.6, fleeDist: 16.0, radius: 0.26, copies: 4 },
  { key: 'Elk',       label: 'Bull Elk',       height: 0.86, hp: 75,  walk: 1.20, sprint: 5.3, fleeDist: 15.0, radius: 0.28, copies: 4 },
  { key: 'Moose',     label: 'Bull Moose',     height: 0.94, hp: 90,  walk: 1.10, sprint: 4.9, fleeDist: 14.0, radius: 0.30, copies: 4 },
  { key: 'Bear',      label: 'Grizzly Bear',   height: 0.72, hp: 105, walk: 1.15, sprint: 4.8, fleeDist: 14.0, radius: 0.32, copies: 4 }
];

const VISIBLE_RADIUS_SQ = 95 * 95;
const DETAIL_LOD_SQ = 52 * 52;
const SHADOW_LOD_SQ = 34 * 34;
const RECYCLE_RADIUS_SQ = 115 * 115;
const GROUND_SAMPLE_STEP_SQ = 0.045;
const GUNSHOT_PANIC_SQ = 26 * 26;
const HARVEST_RADIUS_SQ = 1.50 * 1.50;
const CARCASS_PROMPT_SQ = 3.2 * 3.2;
const SAFE_CALM_DIST_SQ = 30 * 30;
const MAX_VISIBLE_TARGET = 11;
const CARCASS_RESPAWN_SECONDS = 45.0;
const TWO_PI = Math.PI * 2;

function wrapAngle(rad) {
  let diff = ((rad + Math.PI) % TWO_PI) - Math.PI;
  if (diff < -Math.PI) diff += TWO_PI;
  return diff;
}

function lerpAngle(current, target, alpha) {
  return current + wrapAngle(target - current) * alpha;
}

function raySphereDistance(ox, oy, oz, dx, dy, dz, sx, sy, sz, radiusSq, minDist, maxDist) {
  const vx = sx - ox;
  const vy = sy - oy;
  const vz = sz - oz;
  const tca = vx * dx + vy * dy + vz * dz;
  if (tca < 0) return -1;
  const d2 = vx * vx + vy * vy + vz * vz - tca * tca;
  if (d2 > radiusSq) return -1;
  const thc = Math.sqrt(radiusSq - d2);
  let t = tca - thc;
  if (t < minDist) t = tca + thc;
  if (t < minDist || t > maxDist) return -1;
  return t;
}

/**
 * AnimalManager
 * Optimized daytime wildlife controller backed by split templates from stylized_animals_big_pack.glb:
 * - Active strictly during daytime outside in the city (suspended at Night or inside SafeHouse).
 * - Shares BufferGeometries & Materials across all 28 pooled instances with frustum/distance LOD culling.
 * - Grazes/strolls naturally, bolts on sight or gunfire with obstacle & sea avoidance + herd fan-out.
 * - Supports bullet hitboxes & vehicle impacts; walking onto a carcass refills Hero food to 100%.
 */
export class AnimalManager {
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
    this.group.name = 'DaytimeAnimalsGroup';
    this.scene.add(this.group);

    this.isSuspended = true;
    this.isNight = false;
    this.activeCount = 0;
    this.nearestDeadCarcass = null;

    /** @type {Map<string, object>} */
    this._templates = new Map();
    this._sharedMaterials = [];
    this._sharedGeometries = [];
    /** @type {Array<object>} */
    this.pool = [];
    /** @type {Array<THREE.Mesh>} */
    this._lootRings = [];
    this._sharedShadowGeo = null;
    this._sharedShadowMat = null;
    this._lootRingGeo = null;
    this._lootRingMat = null;

    /** @type {Array<{x:number,y:number,z:number}>} */
    this.spawnSpots = [];
    /** @type {Array<{x:number,y:number,z:number}>} */
    this._nearSpawnSpots = [];
    this._onHarvestCallback = null;

    // Pre-allocated scratch helpers (zero GC churn per frame)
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

  /**
   * Extract normalized per-species prototypes, pooled loot rings, city street spots, and pooled entities.
   * @param {object} animalsGltf
   */
  init(animalsGltf) {
    if (!animalsGltf?.scene) {
      console.warn('[AnimalManager] Missing stylized_animals_big_pack.glb scene.');
      return;
    }

    this._extractSpeciesPrototypes(animalsGltf.scene);
    this._initLootRings();
    this._collectSpawnSpots();
    this._createPool();
    this._syncGroupVisibility();
  }

  _extractSpeciesPrototypes(rootScene) {
    rootScene.updateMatrixWorld(true);
    const seenMats = new Set();
    const seenGeos = new Set();
    const aniso = Math.min(this.maxAnisotropy, 4);

    for (let i = 0; i < SPECIES_CONFIG.length; i++) {
      const cfg = SPECIES_CONFIG[i];
      const srcNode = rootScene.getObjectByName(cfg.key);
      if (!srcNode) continue;

      const templateRoot = new THREE.Group();
      templateRoot.name = `AnimalTpl_${cfg.key}`;
      const modelClone = srcNode.clone(true);
      modelClone.position.set(0, 0, 0);
      modelClone.rotation.set(0, 0, 0);
      modelClone.scale.setScalar(1);
      templateRoot.add(modelClone);
      templateRoot.updateMatrixWorld(true);

      this._tmpBox.setFromObject(templateRoot);
      this._tmpBox.getSize(this._tmpSize);
      this._tmpBox.getCenter(this._tmpCenter);

      const scale = this._tmpSize.y > 1e-4 ? cfg.height / this._tmpSize.y : 1;
      modelClone.scale.setScalar(scale);
      modelClone.position.set(
        -this._tmpCenter.x * scale,
        -this._tmpBox.min.y * scale,
        -this._tmpCenter.z * scale
      );
      templateRoot.updateMatrixWorld(true);

      this._tmpBox.setFromObject(templateRoot);
      this._tmpBox.getSize(this._tmpSize);

      modelClone.traverse((child) => {
        if (!child.isMesh) return;
        child.matrixAutoUpdate = false;
        child.updateMatrix();
        child.frustumCulled = true;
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
          if (mat.map && mat.map.anisotropy !== aniso) {
            mat.map.anisotropy = aniso;
          }
          mat.shadowSide = THREE.FrontSide;
          mat.needsUpdate = true;
          this._sharedMaterials.push(mat);
        }
      });

      const bodyY = Math.max(0.16, this._tmpSize.y * 0.48);
      const bodyRadius = Math.max(0.18, cfg.radius * 0.92);
      const headY = Math.max(0.24, this._tmpSize.y * 0.72);
      const headZ = Math.max(0.16, this._tmpSize.z * 0.30);
      const headRadius = Math.max(0.12, bodyRadius * 0.62);

      this._templates.set(cfg.key, {
        cfg,
        templateRoot,
        halfWidth: Math.max(0.14, this._tmpSize.x * 0.5),
        bodyY,
        bodyRadiusSq: bodyRadius * bodyRadius,
        headY,
        headZ,
        headRadiusSq: headRadius * headRadius
      });
    }
  }

  _initLootRings() {
    this._lootRingGeo = new THREE.RingGeometry(0.32, 0.44, 24);
    this._lootRingGeo.rotateX(-Math.PI / 2);
    this._lootRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    for (let i = 0; i < 4; i++) {
      const ring = new THREE.Mesh(this._lootRingGeo, this._lootRingMat);
      ring.visible = false;
      ring.frustumCulled = true;
      this.group.add(ring);
      this._lootRings.push(ring);
    }
  }

  _isOpenDryGround(x, z, refH = 80) {
    if (this.oceanSystem?.isExteriorSeaPoint(x, z)) return null;
    const gy = this.city.getGroundHeight(x, z, refH, true);
    if (gy === null || gy < 0.08 || gy > 8.5) return null;
    // Single diagonal probe avoids narrow curbs/ledges with half the startup raycasts
    const gDiag = this.city.getGroundHeight(x + 0.65, z + 0.65, gy + 0.8, true);
    if (gDiag === null || Math.abs(gDiag - gy) > 0.35) return null;
    if (!isSpotOpen(this.city, this.carManager, x, gy, z, this._hit)) return null;
    return gy;
  }

  _collectSpawnSpots() {
    const b = this.city?.boundingBox;
    if (!b) return;
    const heroSpawn = this.city.getStreetSpawnPoint();

    // 1. Starter street points straight along Main Avenue ahead of SafeHouse door (18m–46m)
    for (let dist = 18; dist <= 46; dist += 6) {
      for (let zOff = -2.2; zOff <= 2.4; zOff += 2.2) {
        const x = heroSpawn.x - dist + (Math.random() - 0.5) * 1.4;
        const z = heroSpawn.z + zOff;
        const gy = this._isOpenDryGround(x, z, heroSpawn.y + 4.0);
        if (gy === null) continue;
        const spot = { x, y: gy, z };
        this._nearSpawnSpots.push(spot);
        this.spawnSpots.push(spot);
      }
    }

    // 2. Nearby intersections & avenues around SafeHouse (22m–68m)
    for (let ox = -64; ox <= 44; ox += 12) {
      for (let oz = -44; oz <= 44; oz += 12) {
        const dSq = ox * ox + oz * oz;
        if (dSq < 22 * 22 || dSq > 68 * 68) continue;
        const x = heroSpawn.x + ox + (Math.random() - 0.5) * 3.0;
        const z = heroSpawn.z + oz + (Math.random() - 0.5) * 3.0;
        const gy = this._isOpenDryGround(x, z, heroSpawn.y + 4.0);
        if (gy === null) continue;
        const spot = { x, y: gy, z };
        this._nearSpawnSpots.push(spot);
        this.spawnSpots.push(spot);
      }
    }

    // 3. Coarse city-wide grid across all street & plaza elevations (fast ~2.2k ray budget)
    const step = 24.0;
    const minX = b.min.x + 14;
    const maxX = b.max.x - 14;
    const minZ = b.min.z + 14;
    const maxZ = b.max.z - 14;

    for (let gx = minX; gx <= maxX; gx += step) {
      for (let gz = minZ; gz <= maxZ; gz += step) {
        const x = gx + (Math.random() - 0.5) * 8.0;
        const z = gz + (Math.random() - 0.5) * 8.0;
        const dx = x - heroSpawn.x;
        const dz = z - heroSpawn.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < 15 * 15) continue;
        const gy = this._isOpenDryGround(x, z, 80);
        if (gy === null) continue;
        const spot = { x, y: gy, z };
        this.spawnSpots.push(spot);
        if (dSq <= 75 * 75) this._nearSpawnSpots.push(spot);
      }
    }

    if (this.spawnSpots.length === 0) {
      for (let k = 1; k <= 8; k++) {
        const spot = { x: heroSpawn.x - k * 14, y: heroSpawn.y, z: heroSpawn.z + 2 };
        this.spawnSpots.push(spot);
        this._nearSpawnSpots.push(spot);
      }
    }
  }

  _createPool() {
    const shadowSample = createContactShadowMesh(0.46, 0.58, 0.44);
    this._sharedShadowGeo = shadowSample.geometry;
    this._sharedShadowMat = shadowSample.material;

    for (let i = 0; i < SPECIES_CONFIG.length; i++) {
      const cfg = SPECIES_CONFIG[i];
      const tpl = this._templates.get(cfg.key);
      if (!tpl) continue;

      for (let c = 0; c < cfg.copies; c++) {
        const root = new THREE.Group();
        root.name = `Animal_${cfg.key}_${c}`;

        const visual = tpl.templateRoot.clone(true);
        // Share exact BufferGeometry & Material references from template so GPU VRAM stays flat
        const srcMeshes = [];
        tpl.templateRoot.traverse((n) => { if (n.isMesh) srcMeshes.push(n); });
        let mIdx = 0;
        visual.traverse((n) => {
          if (n.isMesh && srcMeshes[mIdx]) {
            n.geometry = srcMeshes[mIdx].geometry;
            n.material = srcMeshes[mIdx].material;
            n.matrixAutoUpdate = false;
            n.updateMatrix();
            mIdx++;
          }
        });
        root.add(visual);

        const shadow = new THREE.Mesh(this._sharedShadowGeo, this._sharedShadowMat);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.008;
        shadow.renderOrder = 2;
        root.add(shadow);

        root.visible = false;
        this.group.add(root);

        this.pool.push({
          id: this.pool.length,
          tpl,
          cfg,
          root,
          visual,
          shadow,
          pos: new THREE.Vector3(),
          yaw: 0,
          hp: cfg.hp,
          maxHp: cfg.hp,
          /** @type {'graze'|'flee'|'dead'} */
          state: 'graze',
          active: false,
          harvested: false,
          respawnTimer: 0,
          speed: 0,
          phase: Math.random() * TWO_PI,
          aiTimer: 1.5 + Math.random() * 3.0,
          wanderYaw: Math.random() * TWO_PI,
          panicTimer: 0,
          flinchTimer: 0,
          bankAngle: 0,
          deadAge: 0,
          rollSign: (this.pool.length % 2 === 0 ? 1 : -1),
          herdSpreadYaw: ((this.pool.length % 5) - 2) * 0.14,
          lastGroundX: 1e6,
          lastGroundZ: 1e6
        });
      }
    }

    this.spawnAllForDaytime();
  }

  _resetAnimalAtSpot(a, spot) {
    a.pos.set(spot.x, spot.y, spot.z);
    a.yaw = Math.random() * TWO_PI;
    a.hp = a.maxHp;
    a.state = 'graze';
    a.active = true;
    a.harvested = false;
    a.respawnTimer = 0;
    a.speed = 0;
    a.panicTimer = 0;
    a.flinchTimer = 0;
    a.bankAngle = 0;
    a.deadAge = 0;
    a.aiTimer = 1.0 + Math.random() * 3.5;
    a.wanderYaw = a.yaw;
    a.lastGroundX = spot.x;
    a.lastGroundZ = spot.z;

    a.root.position.copy(a.pos);
    a.root.rotation.set(0, a.yaw, 0);
    a.visual.position.set(0, 0, 0);
    a.visual.rotation.set(0, 0, 0);
    a.shadow.visible = true;
    a.root.visible = false;
  }

  /**
   * Place all pooled wildlife species across scattered open dry city areas for daytime.
   */
  spawnAllForDaytime() {
    if (this.spawnSpots.length === 0 || this.pool.length === 0) return;
    const spotCount = this.spawnSpots.length;
    const nearCount = this._nearSpawnSpots.length;
    const startIdx = Math.floor(Math.random() * spotCount);
    const copiesPerSpecies = SPECIES_CONFIG[0].copies;
    let nearSlot = 0;

    for (let i = 0; i < this.pool.length; i++) {
      let spot;
      if (nearCount > 0 && i % copiesPerSpecies === 0) {
        const slotIdx = nearSlot < 4
          ? Math.min(nearSlot, nearCount - 1)
          : Math.floor(Math.random() * nearCount);
        spot = this._nearSpawnSpots[slotIdx];
        nearSlot++;
      } else {
        spot = this.spawnSpots[(startIdx + i * Math.max(1, Math.floor(spotCount / this.pool.length))) % spotCount];
      }
      this._resetAnimalAtSpot(this.pool[i], spot);
    }
    this.activeCount = this.pool.length;
    this.nearestDeadCarcass = null;
  }

  /**
   * Temporarily expose representative meshes during WebGL shader pre-compilation on load.
   */
  setShaderWarmup(active) {
    if (active) {
      this.group.visible = true;
      for (let i = 0; i < SPECIES_CONFIG.length && i < this.pool.length; i++) {
        this.pool[i * SPECIES_CONFIG[0].copies].root.visible = true;
      }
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
    if (!nightNow) {
      this.spawnAllForDaytime();
    }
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
      for (let i = 0; i < this._lootRings.length; i++) {
        this._lootRings[i].visible = false;
      }
    }
  }

  /**
   * Alert nearby daytime animals to bolt away when shots are fired.
   * @param {THREE.Vector3} origin
   */
  onGunshotHeard(origin) {
    if (!origin || this.isSuspended || this.isNight || this.activeCount === 0) return;
    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active || a.state === 'dead') continue;
      const dx = a.pos.x - origin.x;
      const dz = a.pos.z - origin.z;
      if (dx * dx + dz * dz <= GUNSHOT_PANIC_SQ) {
        a.state = 'flee';
        a.panicTimer = 4.5 + Math.random() * 2.5;
        a.wanderYaw = Math.atan2(dx, dz) + a.herdSpreadYaw;
      }
    }
  }

  /**
   * Analytical two-sphere (body + forward head) bullet raycast across visible daytime animals.
   * Zero allocations.
   */
  raycastBulletHit(rayOrigin, rayDir, minDist = 0.25, maxDist = 68.0) {
    if (this.isSuspended || this.isNight || this.activeCount === 0) return null;

    let bestT = maxDist;
    let bestAnimal = null;
    let bestHeadshot = false;

    const ox = rayOrigin.x;
    const oy = rayOrigin.y;
    const oz = rayOrigin.z;
    const dx = rayDir.x;
    const dy = rayDir.y;
    const dz = rayDir.z;

    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active || a.state === 'dead' || !a.root.visible) continue;

      const ax = a.pos.x;
      const ay = a.pos.y;
      const az = a.pos.z;

      const proj = (ax - ox) * dx + (az - oz) * dz;
      if (proj < minDist - 0.6 || proj > bestT + 0.6) continue;

      const tpl = a.tpl;
      const tb = raySphereDistance(ox, oy, oz, dx, dy, dz, ax, ay + tpl.bodyY, az, tpl.bodyRadiusSq, minDist, bestT);
      if (tb > 0 && tb < bestT) {
        bestT = tb;
        bestAnimal = a;
        bestHeadshot = false;
      }

      const hx = ax + Math.sin(a.yaw) * tpl.headZ;
      const hz = az + Math.cos(a.yaw) * tpl.headZ;
      const th = raySphereDistance(ox, oy, oz, dx, dy, dz, hx, ay + tpl.headY, hz, tpl.headRadiusSq, minDist, bestT);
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

  /**
   * Apply gunshot or vehicle impact damage to an animal.
   */
  damageAnimal(animal, damage, dirX = 0, dirZ = 0, isHeadshot = false) {
    if (!animal || !animal.active || animal.state === 'dead') {
      return { killed: false, isHeadshot: false };
    }

    animal.hp = Math.max(0, animal.hp - damage);
    if (animal.hp <= 0) {
      animal.state = 'dead';
      animal.deadAge = 0;
      animal.speed = 0;
      animal.flinchTimer = 0;
      this._delta.set(dirX * 0.14, 0, dirZ * 0.14);
      this.city.resolveHorizontalCollision(animal.pos, this._delta, animal.cfg.radius);
      animal.pos.add(this._delta);
      animal.root.position.copy(animal.pos);
      return { killed: true, isHeadshot };
    }

    animal.state = 'flee';
    animal.panicTimer = 6.5;
    animal.flinchTimer = 0.24;
    if (dirX * dirX + dirZ * dirZ > 0.01) {
      animal.wanderYaw = Math.atan2(dirX, dirZ) + animal.herdSpreadYaw;
    }
    this._delta.set(dirX * 0.12, 0, dirZ * 0.12);
    this.city.resolveHorizontalCollision(animal.pos, this._delta, animal.cfg.radius);
    animal.pos.add(this._delta);
    return { killed: false, isHeadshot };
  }

  _collectCarcass(a) {
    if (!a.active || a.harvested) return;
    a.harvested = true;
    a.active = false;
    a.respawnTimer = CARCASS_RESPAWN_SECONDS;
    a.root.visible = false;
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.nearestDeadCarcass === a) {
      this.nearestDeadCarcass = null;
    }
    if (this._onHarvestCallback) {
      this._onHarvestCallback(a);
    }
  }

  _sampleGroundY(a) {
    const dx = a.pos.x - a.lastGroundX;
    const dz = a.pos.z - a.lastGroundZ;
    if (dx * dx + dz * dz <= GROUND_SAMPLE_STEP_SQ) return;

    a.lastGroundX = a.pos.x;
    a.lastGroundZ = a.pos.z;
    const gy = this.city.getGroundHeight(a.pos.x, a.pos.z, a.pos.y + 1.1, true);
    if (gy !== null && Number.isFinite(gy) && gy >= -0.05) {
      a.pos.y = THREE.MathUtils.lerp(a.pos.y, gy, 0.55);
    }
  }

  _stepDeadCarcass(a, dt, heroPos, heroDistSq, inVehicle) {
    a.deadAge += dt;
    const fallT = Math.min(1, a.deadAge / 0.28);
    const ease = 1 - (1 - fallT) * (1 - fallT);
    a.visual.rotation.set(0, 0, a.rollSign * (Math.PI * 0.48) * ease);
    a.visual.position.set(0, a.tpl.halfWidth * 0.45 * ease, 0);
    a.shadow.visible = false;

    if (!inVehicle && heroDistSq <= HARVEST_RADIUS_SQ && Math.abs(heroPos.y - a.pos.y) <= 1.35) {
      this._collectCarcass(a);
      return true;
    }
    return false;
  }

  _updateThreatAndSpeed(a, dt, heroPos, dxHero, dzHero, heroDistSq, isVehFast, vehPos, moveX, moveZ) {
    const cfg = a.cfg;

    if (isVehFast && vehPos) {
      const vdx = a.pos.x - vehPos.x;
      const vdz = a.pos.z - vehPos.z;
      const minR = 0.85 + cfg.radius;
      if (vdx * vdx + vdz * vdz < minR * minR && Math.abs(a.pos.y - vehPos.y) < 1.3) {
        this.damageAnimal(a, a.maxHp + 10, moveX, moveZ, false);
        return true;
      }
    }

    if (a.flinchTimer > 0) {
      a.flinchTimer = Math.max(0, a.flinchTimer - dt);
    }

    const detectR = isVehFast ? cfg.fleeDist + 4.0 : cfg.fleeDist;
    if (heroDistSq <= detectR * detectR && Math.abs(heroPos.y - a.pos.y) <= 3.0) {
      a.state = 'flee';
      a.panicTimer = 4.2;
      const awayYaw = Math.atan2(dxHero, dzHero) + a.herdSpreadYaw;
      a.wanderYaw = lerpAngle(a.wanderYaw, awayYaw, 1 - Math.exp(-5.0 * dt));
    } else if (a.state === 'flee') {
      a.panicTimer -= dt;
      if (a.panicTimer <= 0 && heroDistSq > SAFE_CALM_DIST_SQ) {
        a.state = 'graze';
        a.speed = 0;
        a.aiTimer = 1.8 + Math.random() * 2.5;
      }
    }

    let targetSpeed = 0;
    if (a.state === 'flee') {
      targetSpeed = a.panicTimer > 5.0 ? cfg.sprint * 1.12 : cfg.sprint;
    } else {
      a.aiTimer -= dt;
      if (a.aiTimer <= 0) {
        if (Math.random() < 0.55) {
          a.wanderYaw = a.yaw + (Math.random() - 0.5) * 2.1;
          a.aiTimer = 2.5 + Math.random() * 2.5;
          targetSpeed = cfg.walk;
        } else {
          a.aiTimer = 2.0 + Math.random() * 2.5;
          targetSpeed = 0;
        }
      } else if (a.speed > 0.3) {
        targetSpeed = cfg.walk;
      }
    }

    a.speed = THREE.MathUtils.lerp(a.speed, targetSpeed, 1 - Math.exp(-8.5 * dt));
    return false;
  }

  _moveAndSteerAnimal(a, dt, nearDetail) {
    const cfg = a.cfg;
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
      a.wanderYaw += Math.PI * 0.72;
    }

    const moved = Math.hypot(a.pos.x - preX, a.pos.z - preZ);
    if (moved < step * 0.35) {
      a.wanderYaw += a.rollSign * (0.9 + Math.random() * 0.6);
    }

    const yawDiff = wrapAngle(a.wanderYaw - a.yaw);
    a.yaw += yawDiff * (1 - Math.exp(-9.0 * dt));
    const targetBank = THREE.MathUtils.clamp(-yawDiff * (a.state === 'flee' ? 0.16 : 0.05), -0.14, 0.14);
    a.bankAngle = THREE.MathUtils.lerp(a.bankAngle, targetBank, 1 - Math.exp(-10 * dt));

    if (nearDetail || moved > 0.04) {
      this._sampleGroundY(a);
    }
  }

  _updateProceduralGait(a, dt, nearDetail) {
    if (a.speed > 0.08) {
      a.phase += dt * (a.state === 'flee' ? 14.5 : 6.2);
      const bounce = a.state === 'flee' ? 0.048 : 0.018;
      const flinchRoll = a.flinchTimer > 0 ? a.rollSign * Math.sin(a.flinchTimer * 26) * 0.18 : 0;
      a.visual.position.y = Math.abs(Math.sin(a.phase)) * bounce;
      a.visual.rotation.x = Math.cos(a.phase) * (a.state === 'flee' ? 0.14 : 0.05);
      a.visual.rotation.z = a.bankAngle + Math.sin(a.phase * 0.5) * 0.03 + flinchRoll;
    } else if (nearDetail) {
      a.phase += dt * 2.4;
      a.visual.position.y = 0;
      a.visual.rotation.x = 0.06 + Math.sin(a.phase) * 0.045;
      a.visual.rotation.z = 0;
    }

    a.root.position.copy(a.pos);
    a.root.rotation.y = a.yaw;
  }

  _tryRecycleSpotAroundHero(a, heroPos, minDist, maxDist) {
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
        const wasInactive = !a.active;
        this._resetAnimalAtSpot(a, spot);
        if (wasInactive) this.activeCount++;
        return true;
      }
    }
    return false;
  }

  /**
   * Per-frame daytime wildlife update (fleeing AI, visibility streaming, and carcass harvest).
   */
  update(dt, { hero, activeZone = 'home', isNight = false, activeVehicle = null, activeBike = null } = {}) {
    if (!hero || activeZone !== 'city') {
      if (!this.isSuspended) this.setSuspended(true);
      return;
    }
    if (this.isSuspended) this.setSuspended(false);
    this.setNightState(isNight);
    if (this.isNight) return;

    const heroPos = hero.getPosition();
    const veh = activeVehicle || activeBike || null;
    const inVehicle = Boolean(veh);
    const vehPos = veh ? veh.group.position : null;
    const vehSpeed = veh ? Math.abs(veh.speed || 0) : 0;
    const isVehFast = vehSpeed >= 4.2;
    const vehYaw = veh ? (veh.yaw || 0) : 0;
    const moveX = Math.sin(vehYaw);
    const moveZ = Math.cos(vehYaw);
    const heroOnLand = !this.oceanSystem?.isExteriorSeaPoint(heroPos.x, heroPos.z) && heroPos.y <= 9.5;

    let ringSlot = 0;
    let visibleCount = 0;
    let recycledOne = false;
    let closestCarcass = null;
    let closestCarcassSq = CARCASS_PROMPT_SQ;
    const timeSec = performance.now() * 0.004;

    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];

      // Sustain daytime ecosystem by respawning harvested slots out of sight after cooldown
      if (!a.active) {
        if (a.harvested) {
          a.respawnTimer -= dt;
          if (!recycledOne && heroOnLand && a.respawnTimer <= 0) {
            recycledOne = this._tryRecycleSpotAroundHero(a, heroPos, 48, 86);
          }
        }
        continue;
      }

      const dx = a.pos.x - heroPos.x;
      const dz = a.pos.z - heroPos.z;
      const distSq = dx * dx + dz * dz;

      if (distSq > VISIBLE_RADIUS_SQ) {
        if (a.root.visible) a.root.visible = false;
        if (!recycledOne && heroOnLand && visibleCount < MAX_VISIBLE_TARGET && a.state !== 'dead' && distSq > RECYCLE_RADIUS_SQ) {
          recycledOne = this._tryRecycleSpotAroundHero(a, heroPos, 26, 84);
        }
        continue;
      }

      visibleCount++;
      if (!a.root.visible) a.root.visible = true;
      a.shadow.visible = a.state !== 'dead' && distSq < SHADOW_LOD_SQ;

      if (a.state === 'dead') {
        const collected = this._stepDeadCarcass(a, dt, heroPos, distSq, inVehicle);
        if (!collected && a.active) {
          if (!inVehicle && distSq < closestCarcassSq && Math.abs(heroPos.y - a.pos.y) <= 1.35) {
            closestCarcassSq = distSq;
            closestCarcass = a;
          }
          if (ringSlot < this._lootRings.length && distSq < 46 * 46) {
            const ring = this._lootRings[ringSlot++];
            ring.visible = true;
            ring.position.set(a.pos.x, a.pos.y + 0.025, a.pos.z);
            ring.scale.setScalar(0.88 + Math.sin(timeSec + i) * 0.14);
          }
        }
        continue;
      }

      const killedNow = this._updateThreatAndSpeed(a, dt, heroPos, dx, dz, distSq, isVehFast, vehPos, moveX, moveZ);
      if (killedNow) continue;

      const nearDetail = distSq <= DETAIL_LOD_SQ;
      if (a.speed > 0.08) {
        this._moveAndSteerAnimal(a, dt, nearDetail);
      }
      this._updateProceduralGait(a, dt, nearDetail);
    }

    this.nearestDeadCarcass = closestCarcass;
    for (let r = ringSlot; r < this._lootRings.length; r++) {
      this._lootRings[r].visible = false;
    }
  }

  dispose() {
    for (let i = 0; i < this._sharedGeometries.length; i++) {
      this._sharedGeometries[i]?.dispose?.();
    }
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
    this.pool = [];
    this.spawnSpots = [];
    this._nearSpawnSpots = [];
    this._onHarvestCallback = null;
    this.nearestDeadCarcass = null;
  }
}
