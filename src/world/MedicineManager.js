import * as THREE from 'three';
import { isSpotOpen } from './CityPickupUtils.js';

const POOL_SIZE = 2;
const HEAL_AMOUNT = 28;
const MIN_SPAWN_RADIUS = 18.0;
const MAX_SPAWN_RADIUS = 44.0;
const RECYCLE_RADIUS_SQ = 56.0 * 56.0;
const MIN_SEPARATION_SQ = 22.0 * 22.0;
const AUTO_COLLECT_RADIUS_SQ = 1.40 * 1.40;
const PROMPT_RADIUS_SQ = 2.4 * 2.4;
const TARGET_MODEL_SIZE = 0.34;
const COLLECT_RESPAWN_SECONDS = 55.0;
const GOLDEN_ANGLE = 2.399963229728653;

/**
 * MedicineManager
 * Zero-allocation Night-only medical scavenging system using compressed medicine.glb:
 * - Spawns up to 2 scarce First-Aid Medicine kits (18m - 44m radius, >= 22m apart) during Night.
 * - Despawns cleanly during Daylight / Dawn / Safe House transitions.
 * - Uses 1 InstancedMesh draw call, bounds-culled BVH placement, and 1.40m auto-pickup.
 */
export class MedicineManager {
  constructor(scene, city, carManager, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'CityMedicinesGroup';
    this.scene.add(this.group);

    this.geometry = null;
    this.material = null;
    this.instancedMesh = null;
    this.highlightRing = null;

    this.items = [];
    this.isSuspended = false;
    this.isNight = false;
    this.nearestItem = null;
    this.medkits = 0;
    this.collectedCount = 0;

    this._activeCount = 0;
    this._spawnCooldown = 0;

    // Reusable scratch structs for zero GC churn across frames
    this._hitScratch = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._pos = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._quat = new THREE.Quaternion();
    this._scale = new THREE.Vector3(1, 1, 1);
    this._mat4 = new THREE.Matrix4();
    this._collectDetail = {
      label: '',
      heal: HEAL_AMOUNT,
      healed: 0,
      storedMedkit: false,
      medkits: 0,
      collectedCount: 0
    };
    this._pickupListeners = new Set();
  }

  onCollect(cb) {
    if (typeof cb === 'function') this._pickupListeners.add(cb);
    return () => this._pickupListeners.delete(cb);
  }

  init(medicineGltf) {
    if (!medicineGltf?.scene) return;
    if (!this._extractTemplate(medicineGltf.scene)) return;

    this._initHighlightRing();
    this._initPool();
    console.log(`[MedicineManager] Night-only medicine spawner ready (pool ${POOL_SIZE}, 18m-44m spacing).`);
  }

  _extractTemplate(rootScene) {
    rootScene.updateMatrixWorld(true);
    let srcMesh = null;
    rootScene.traverse((node) => {
      if (!srcMesh && node.isMesh && node.geometry) {
        srcMesh = node;
      }
    });
    if (!srcMesh) return false;

    const geo = srcMesh.geometry.clone();
    geo.applyMatrix4(srcMesh.matrixWorld);
    geo.computeBoundingBox();

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    geo.boundingBox.getSize(size);
    geo.boundingBox.getCenter(center);

    const scale = TARGET_MODEL_SIZE / Math.max(size.x, size.y, size.z, 1e-4);
    geo.translate(-center.x, -geo.boundingBox.min.y, -center.z);
    geo.scale(scale, scale, scale);
    geo.computeBoundingSphere();

    const mat = srcMesh.material.clone();
    mat.side = THREE.FrontSide;
    mat.emissive.setHex(0x142028);
    mat.emissiveIntensity = 0.15;
    if (mat.map && mat.map.anisotropy < this.maxAnisotropy) {
      mat.map.anisotropy = Math.min(4, this.maxAnisotropy);
    }

    this.geometry = geo;
    this.material = mat;
    return true;
  }

  _initHighlightRing() {
    this.highlightRing = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.25, 22),
      new THREE.MeshBasicMaterial({
        color: 0xfb7185,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      })
    );
    this.highlightRing.rotation.x = -Math.PI / 2;
    this.highlightRing.visible = false;
    this.group.add(this.highlightRing);
  }

  _initPool() {
    for (let i = 0; i < POOL_SIZE; i++) {
      this.items.push({
        id: `med_${i}`,
        label: 'First-Aid Medicine',
        heal: HEAL_AMOUNT,
        active: false,
        respawnTimer: 0,
        x: 0,
        y: 0,
        z: 0,
        matrix: new THREE.Matrix4()
      });
    }

    if (!this.geometry || !this.material) return;

    const mesh = new THREE.InstancedMesh(this.geometry, this.material, POOL_SIZE);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.visible = false;
    this.instancedMesh = mesh;
    this.group.add(mesh);
  }

  /**
   * Expose pooled mesh & ring during load-time WebGL compilation to eliminate Nightfall hitches.
   * @param {boolean} active
   */
  setShaderWarmup(active) {
    if (this.instancedMesh) {
      this.instancedMesh.visible = Boolean(active) || this._activeCount > 0;
      this.instancedMesh.count = active ? 1 : this._activeCount;
    }
    if (this.highlightRing) {
      this.highlightRing.visible = Boolean(active);
    }
  }

  _tryPlaceItem(item, centerPos) {
    if (!centerPos || !this.city) return false;
    const b = this.city.boundingBox;
    const baseAngle = Math.random() * Math.PI * 2;

    for (let attempt = 0; attempt < 12; attempt++) {
      // Golden-angle stratified sampling covers 360° evenly for reliable alley placement
      const angle = baseAngle + attempt * GOLDEN_ANGLE;
      const radius = MIN_SPAWN_RADIUS + Math.random() * (MAX_SPAWN_RADIUS - MIN_SPAWN_RADIUS);
      const sx = centerPos.x + Math.cos(angle) * radius;
      const sz = centerPos.z + Math.sin(angle) * radius;

      if (b && (sx < b.min.x + 4 || sx > b.max.x - 4 || sz < b.min.z + 4 || sz > b.max.z - 4)) {
        continue;
      }

      const gy = this.city.getGroundHeight(sx, sz, centerPos.y + 3.0);
      if (gy === null || !Number.isFinite(gy) || Math.abs(gy - centerPos.y) > 3.0) continue;
      if (!isSpotOpen(this.city, this.carManager, sx, gy, sz, this._hitScratch)) continue;

      let crowded = false;
      for (let i = 0; i < this.items.length; i++) {
        const other = this.items[i];
        if (!other.active || other === item) continue;
        const dx = other.x - sx;
        const dz = other.z - sz;
        if (dx * dx + dz * dz < MIN_SEPARATION_SQ) {
          crowded = true;
          break;
        }
      }
      if (crowded) continue;

      item.active = true;
      item.respawnTimer = 0;
      item.x = sx;
      item.y = gy + 0.02;
      item.z = sz;

      this._pos.set(item.x, item.y, item.z);
      this._quat.setFromAxisAngle(this._up, Math.random() * Math.PI * 2);
      this._mat4.compose(this._pos, this._quat, this._scale);
      item.matrix.copy(this._mat4);
      return true;
    }
    return false;
  }

  respawnAround(centerPos) {
    if (!centerPos || this.items.length === 0) return;
    this.nearestItem = null;
    if (this.highlightRing) this.highlightRing.visible = false;

    for (let i = 0; i < this.items.length; i++) {
      this.items[i].active = false;
      this.items[i].respawnTimer = 0;
      if (this.isNight) {
        this._tryPlaceItem(this.items[i], centerPos);
      }
    }
    this._syncInstances();
  }

  clearAll() {
    this.nearestItem = null;
    if (this.highlightRing) this.highlightRing.visible = false;
    for (let i = 0; i < this.items.length; i++) {
      this.items[i].active = false;
      this.items[i].respawnTimer = 0;
    }
    this._syncInstances();
  }

  resetForRespawn() {
    this.medkits = 0;
    this._spawnCooldown = 0;
    this.clearAll();
  }

  _syncInstances() {
    if (!this.instancedMesh) return;
    let count = 0;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (!it.active) continue;
      this.instancedMesh.setMatrixAt(count++, it.matrix);
    }
    this._activeCount = count;
    this.instancedMesh.count = count;
    this.instancedMesh.visible = count > 0;
    if (count > 0) this.instancedMesh.instanceMatrix.needsUpdate = true;
  }

  setSuspended(suspended) {
    this.isSuspended = Boolean(suspended);
    this.group.visible = !this.isSuspended;
    if (this.isSuspended) {
      this.clearAll();
    }
  }

  _notifyPickup(label, healed, storedMedkit) {
    this._collectDetail.label = label;
    this._collectDetail.heal = HEAL_AMOUNT;
    this._collectDetail.healed = healed;
    this._collectDetail.storedMedkit = storedMedkit;
    this._collectDetail.medkits = this.medkits;
    this._collectDetail.collectedCount = this.collectedCount;
    for (const cb of this._pickupListeners) {
      cb(this._collectDetail);
    }
  }

  collectItem(item, currentHealth, maxHealth) {
    if (!item || !item.active) return false;
    item.active = false;
    item.respawnTimer = COLLECT_RESPAWN_SECONDS;
    this.collectedCount++;

    let healed = 0;
    let storedMedkit = false;
    if (currentHealth < maxHealth) {
      healed = Math.max(1, Math.round(Math.min(maxHealth, currentHealth + item.heal) - currentHealth));
    } else {
      this.medkits++;
      storedMedkit = true;
    }

    if (this.nearestItem === item) {
      this.nearestItem = null;
      if (this.highlightRing) this.highlightRing.visible = false;
    }

    this._syncInstances();
    this._notifyPickup(item.label, healed, storedMedkit);
    return true;
  }

  tryAutoHealReserve(currentHealth, maxHealth) {
    if (this.medkits <= 0 || currentHealth > maxHealth * 0.75) return 0;
    this.medkits--;
    const restored = Math.min(maxHealth - currentHealth, HEAL_AMOUNT);
    this._notifyPickup('Reserve Medicine', Math.round(restored), false);
    return restored;
  }

  /**
   * Maintain up to 2 Night-only medicines near Hero/Car, clear in Day, & auto-collect <= 1.40m.
   */
  update(dt, hero, input, currentHealth, maxHealth, allowManualKeyE = true, focusPos = null, isNight = false) {
    const nightNow = Boolean(isNight);
    const justBecameNight = !this.isNight && nightNow;
    const justLeftNight = this.isNight && !nightNow;
    this.isNight = nightNow;

    if (this.isSuspended || !hero || !this.isNight) {
      if (justLeftNight || this._activeCount > 0) {
        this.clearAll();
      } else if (this.highlightRing?.visible) {
        this.nearestItem = null;
        this.highlightRing.visible = false;
      }
      return null;
    }

    const clampedDt = Math.min(dt, 0.05);
    const center = focusPos || hero.getPosition();

    if (justBecameNight) {
      this._spawnCooldown = 0;
    }
    this._spawnCooldown = Math.max(0, this._spawnCooldown - clampedDt);

    let dirty = false;
    let triedSpawn = false;
    let spawnedThisTick = 0;
    const maxSpawnBurst = justBecameNight ? POOL_SIZE : 1;

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.active) {
        const dx = it.x - center.x;
        const dz = it.z - center.z;
        if (dx * dx + dz * dz > RECYCLE_RADIUS_SQ) {
          it.active = false;
          it.respawnTimer = 0;
          dirty = true;
        }
      } else if (it.respawnTimer > 0) {
        it.respawnTimer = Math.max(0, it.respawnTimer - clampedDt);
      }

      if (!it.active && it.respawnTimer <= 0 && this._spawnCooldown <= 0 && spawnedThisTick < maxSpawnBurst) {
        triedSpawn = true;
        if (this._tryPlaceItem(it, center)) {
          spawnedThisTick++;
          dirty = true;
        }
      }
    }

    if (spawnedThisTick > 0 && !justBecameNight) {
      this._spawnCooldown = 8.0;
    } else if (triedSpawn && spawnedThisTick === 0) {
      this._spawnCooldown = 0.75;
    }
    if (dirty) {
      this._syncInstances();
    }

    if (hero.inVehicle || this._activeCount === 0) {
      this.nearestItem = null;
      if (this.highlightRing?.visible) this.highlightRing.visible = false;
      return null;
    }

    const hp = hero.getPosition();
    let closest = null;
    let closestDistSq = PROMPT_RADIUS_SQ;

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (!it.active || Math.abs(hp.y - it.y) > 1.8) continue;

      const dx = hp.x - it.x;
      const dz = hp.z - it.z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= AUTO_COLLECT_RADIUS_SQ) {
        this.collectItem(it, currentHealth, maxHealth);
        currentHealth = Math.min(maxHealth, currentHealth + it.heal);
        continue;
      }
      if (dSq < closestDistSq) {
        closestDistSq = dSq;
        closest = it;
      }
    }

    this.nearestItem = closest;
    if (closest) {
      if (this.highlightRing) {
        this.highlightRing.position.set(closest.x, closest.y + 0.012, closest.z);
        this.highlightRing.visible = true;
      }
      if (allowManualKeyE && input.consumeKeyPress('KeyE')) {
        this.collectItem(closest, currentHealth, maxHealth);
        return null;
      }
    } else if (this.highlightRing?.visible) {
      this.highlightRing.visible = false;
    }

    return closest;
  }

  dispose() {
    this.instancedMesh?.dispose();
    this.geometry?.dispose();
    this.material?.dispose();
    if (this.highlightRing) {
      this.highlightRing.geometry.dispose();
      this.highlightRing.material.dispose();
    }
    this.scene.remove(this.group);
    this.items = [];
    this._pickupListeners.clear();
  }
}
