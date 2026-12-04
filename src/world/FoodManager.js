import * as THREE from 'three';

const FOOD_META = {
  bread: ['Rye Bread', 20, 0.11],
  bread1: ['Baton Loaf', 20, 0.12],
  apple: ['Fresh Apple', 14, 0.075],
  carrot: ['Carrot', 12, 0.10],
  banana: ['Banana', 15, 0.10],
  potato: ['Potato', 12, 0.075],
  pear: ['Pear', 14, 0.08],
  cheese: ['Cheese Wedge', 22, 0.095],
  meat: ['Smoked Meat', 28, 0.125],
  tea: ['Black Tea Pack', 10, 0.095],
  sausage: ['Doctor Sausage', 26, 0.13],
  milk: ['Milk Carton', 18, 0.115],
  curd: ['Sweet Curd', 16, 0.09],
  cofe: ['Instant Coffee', 10, 0.095],
  ice_cream: ['Ice Cream Cup', 15, 0.085],
  chocolate_1: ['Dark Chocolate', 16, 0.095],
  chocolate_2: ['Milk Chocolate', 16, 0.095],
  buckwheat: ['Buckwheat Pack', 24, 0.11],
  rice: ['Rice Pack', 24, 0.105],
  sprat: ['Canned Sprat', 22, 0.09],
  stew: ['Canned Beef Stew', 30, 0.10],
  condensed_milk: ['Condensed Milk', 22, 0.09],
  lemonade: ['Lemonade Bottle', 14, 0.125],
  atom_cola: ['Atom Cola', 14, 0.115]
};

const TARGET_FOODS = 225;
const VISIBLE_RADIUS_SQ = 52 * 52;
const STREAM_STEP_SQ = 10 * 10;
const WALL_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const gridHash = (x, z, cell) => (((Math.floor(x / cell) + 512) & 0x3ff) | (((Math.floor(z / cell) + 512) & 0x3ff) << 10));

/**
 * FoodManager
 * Lightweight survival scavenging system:
 * - Extracts 24 food prototypes sharing pack materials (normalized realistic scale).
 * - Uses O(1) partial-shuffle grid picking so food spawns randomly on every load & every Dawn.
 * - Streams only nearby items (<= 52m) via InstancedMesh.count for minimal GPU draw calls & triangles.
 */
export class FoodManager {
  constructor(scene, city, carManager, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'CityFoodsGroup';
    this.scene.add(this.group);

    this.templates = [];
    this.items = [];
    this.candidatePool = [];
    this.foodGrid = new Map();
    this.cellSize = 8;

    this.isSuspended = false;
    this.nearestItem = null;
    this.highlightRing = null;

    this.food = 75;
    this.maxFood = 100;
    this.rations = 0;
    this.collectedCount = 0;

    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._dummy = new THREE.Object3D();
    this._lastStreamPos = new THREE.Vector3(1e6, 0, 1e6);
    this._occupiedCells = new Set();
    this._pickupListeners = new Set();
  }

  onCollect(cb) {
    if (typeof cb === 'function') this._pickupListeners.add(cb);
    return () => this._pickupListeners.delete(cb);
  }

  init(foodGltf) {
    if (!foodGltf?.scene) return;
    this._extractTemplates(foodGltf.scene);
    this._initHighlightRing();
    this._buildCandidatePool();
    this._initPickups();
    console.log(`[FoodManager] ${this.templates.length} food types | ${this.items.length} randomized city pickups (streamed <=52m).`);
  }

  _extractTemplates(rootScene) {
    rootScene.updateMatrixWorld(true);
    const matCache = new Map();
    const seen = new Set();
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();

    rootScene.traverse((node) => {
      const meta = FOOD_META[node.name];
      if (!meta || seen.has(node.name)) return;
      seen.add(node.name);

      let srcMesh = null;
      node.traverse((c) => { if (!srcMesh && c.isMesh) srcMesh = c; });
      if (!srcMesh?.geometry) return;

      const geo = srcMesh.geometry.clone();
      geo.applyMatrix4(srcMesh.matrixWorld);
      geo.computeBoundingBox();
      geo.boundingBox.getSize(size);
      geo.boundingBox.getCenter(center);

      const scale = meta[2] / Math.max(size.x, size.y, size.z, 1e-4);
      geo.translate(-center.x, -geo.boundingBox.min.y, -center.z);
      geo.scale(scale, scale, scale);
      geo.computeBoundingSphere();

      let mat = matCache.get(srcMesh.material.uuid);
      if (!mat) {
        mat = srcMesh.material.clone();
        mat.side = THREE.FrontSide;
        mat.emissive.setHex(0x20180e);
        mat.emissiveIntensity = 0.15;
        if (mat.map && mat.map.anisotropy < this.maxAnisotropy) mat.map.anisotropy = this.maxAnisotropy;
        matCache.set(srcMesh.material.uuid, mat);
      }

      this.templates.push({
        id: node.name,
        label: meta[0],
        nutrition: meta[1],
        geometry: geo,
        material: mat,
        instancedMesh: null,
        visibleCount: 0
      });
    });
  }

  _initHighlightRing() {
    this.highlightRing = new THREE.Mesh(
      new THREE.RingGeometry(0.09, 0.13, 18),
      new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthWrite: false })
    );
    this.highlightRing.rotation.x = -Math.PI / 2;
    this.highlightRing.visible = false;
    this.group.add(this.highlightRing);
  }

  _buildCandidatePool() {
    const b = this.city.boundingBox;
    const heroSpawn = this.city.getStreetSpawnPoint();
    const step = 9.5;

    for (let gx = b.min.x + 8; gx <= b.max.x - 8; gx += step) {
      for (let gz = b.min.z + 8; gz <= b.max.z - 8; gz += step) {
        const x = gx + (Math.random() - 0.5) * 7.5;
        const z = gz + (Math.random() - 0.5) * 7.5;
        const dx = x - heroSpawn.x;
        const dz = z - heroSpawn.z;
        if (dx * dx + dz * dz < 14 * 14) continue;

        const gy = this.city.getGroundHeight(x, z, 80);
        if (gy !== null && this._isSpotOpen(x, gy, z)) {
          this.candidatePool.push({ x, y: gy, z });
        }
      }
    }
  }

  _isSpotOpen(x, groundY, z) {
    // Check cheap spatial car grid first before BVH raycasts
    if (this.carManager?.carGrid) {
      const cx = Math.floor(x / this.carManager.carCellSize);
      const cz = Math.floor(z / this.carManager.carCellSize);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cars = this.carManager.carGrid.get((((cx + ox + 512) & 0x3ff) | (((cz + oz + 512) & 0x3ff) << 10)));
          if (!cars) continue;
          for (let i = 0; i < cars.length; i++) {
            const cp = cars[i].group.position;
            const r = cars[i].radius + 0.35;
            const dx = x - cp.x;
            const dz = z - cp.z;
            if (dx * dx + dz * dz < r * r) return false;
          }
        }
      }
    }

    const bvh = this.city.obstacleBVH;
    if (!bvh) return true;
    if (bvh.raycast(x, 80, z, 0, -1, 0, 0, 80 - (groundY + 0.12), this._hit)) return false;

    const py = groundY + 0.28;
    for (let i = 0; i < 4; i++) {
      if (bvh.raycast(x, py, z, WALL_DIRS[i][0], 0, WALL_DIRS[i][1], 0, 0.45, this._hit)) return false;
    }
    return true;
  }

  /**
   * Partial Fisher-Yates + O(1) 14m occupancy hash picking (~0.1ms).
   */
  _assignRandomLocations() {
    const pool = this.candidatePool;
    const count = Math.min(TARGET_FOODS, pool.length);
    if (count === 0) return;

    this._occupiedCells.clear();
    this.foodGrid.clear();
    this.nearestItem = null;
    if (this.highlightRing) this.highlightRing.visible = false;

    let placed = 0;
    let remaining = pool.length;
    while (remaining > 0 && placed < count) {
      const j = Math.floor(Math.random() * remaining);
      remaining--;
      const spot = pool[j];
      pool[j] = pool[remaining];
      pool[remaining] = spot;

      const cellKey = gridHash(spot.x, spot.z, 11);
      if (this._occupiedCells.has(cellKey)) continue;
      this._occupiedCells.add(cellKey);

      let item = this.items[placed];
      if (!item) {
        const tplIdx = placed % this.templates.length;
        const tpl = this.templates[tplIdx];
        item = { id: `food_${placed}`, tplIdx, label: tpl.label, nutrition: tpl.nutrition, x: 0, y: 0, z: 0, yaw: 0, collected: false, matrix: new THREE.Matrix4() };
        this.items.push(item);
      }

      item.x = spot.x;
      item.y = spot.y + 0.015;
      item.z = spot.z;
      item.yaw = Math.random() * Math.PI * 2;
      item.collected = false;

      this._dummy.position.set(item.x, item.y, item.z);
      this._dummy.rotation.set(0, item.yaw, 0);
      this._dummy.scale.setScalar(1);
      this._dummy.updateMatrix();
      item.matrix.copy(this._dummy.matrix);

      const gk = gridHash(item.x, item.z, this.cellSize);
      let bucket = this.foodGrid.get(gk);
      if (!bucket) { bucket = []; this.foodGrid.set(gk, bucket); }
      bucket.push(item);
      placed++;
    }

    this._lastStreamPos.set(1e6, 0, 1e6);
  }

  _initPickups() {
    if (this.templates.length === 0) return;
    this._assignRandomLocations();

    const perTplCapacity = Math.ceil(TARGET_FOODS / this.templates.length) + 2;
    for (let t = 0; t < this.templates.length; t++) {
      const tpl = this.templates[t];
      const mesh = new THREE.InstancedMesh(tpl.geometry, tpl.material, perTplCapacity);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.visible = false;
      tpl.instancedMesh = mesh;
      this.group.add(mesh);
    }

    this._streamVisible(this.city.getStreetSpawnPoint(), true);
  }

  respawnRandomly() {
    if (this.candidatePool.length === 0 || this.items.length === 0) return;
    this._assignRandomLocations();
    this._streamVisible(this._lastStreamPos.x > 1e5 ? this.city.getStreetSpawnPoint() : this._lastStreamPos, true);
  }

  /**
   * Stream ONLY food pickups within 52m into InstancedMesh.count (zero hidden geometry cost).
   */
  _streamVisible(focusPos, force = false) {
    if (!focusPos || this.templates.length === 0) return;
    const dxL = focusPos.x - this._lastStreamPos.x;
    const dzL = focusPos.z - this._lastStreamPos.z;
    if (!force && dxL * dxL + dzL * dzL < STREAM_STEP_SQ) return;

    this._lastStreamPos.copy(focusPos);
    for (let t = 0; t < this.templates.length; t++) this.templates[t].visibleCount = 0;

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.collected) continue;
      const dx = it.x - focusPos.x;
      const dz = it.z - focusPos.z;
      if (dx * dx + dz * dz > VISIBLE_RADIUS_SQ) continue;

      const tpl = this.templates[it.tplIdx];
      const mesh = tpl.instancedMesh;
      if (mesh && tpl.visibleCount < mesh.instanceMatrix.count) {
        mesh.setMatrixAt(tpl.visibleCount++, it.matrix);
      }
    }

    for (let t = 0; t < this.templates.length; t++) {
      const tpl = this.templates[t];
      const mesh = tpl.instancedMesh;
      if (!mesh) continue;
      mesh.count = tpl.visibleCount;
      mesh.visible = tpl.visibleCount > 0;
      if (mesh.visible) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  setSuspended(suspended) {
    this.isSuspended = suspended;
    this.group.visible = !suspended;
    if (suspended) {
      this.nearestItem = null;
      if (this.highlightRing) this.highlightRing.visible = false;
    } else {
      this._lastStreamPos.set(1e6, 0, 1e6);
    }
  }

  _emitCollect(label, nutrition, gained, storedRation) {
    const detail = { label, nutrition, gained, storedRation, food: this.food, rations: this.rations, collectedCount: this.collectedCount };
    this._pickupListeners.forEach((cb) => cb(detail));
  }

  collectItem(item) {
    if (!item || item.collected) return false;
    item.collected = true;
    this.collectedCount++;

    let gained = 0;
    let storedRation = false;
    if (this.food < this.maxFood - 0.5) {
      const before = this.food;
      this.food = Math.min(this.maxFood, this.food + item.nutrition);
      gained = Math.round(this.food - before);
    } else {
      this.rations++;
      storedRation = true;
    }

    if (this.nearestItem === item) {
      this.nearestItem = null;
      if (this.highlightRing) this.highlightRing.visible = false;
    }

    this._streamVisible(this._lastStreamPos, true);
    this._emitCollect(item.label, item.nutrition, gained, storedRation);
    return true;
  }

  update(dt, hero, input, activeZone, allowManualKeyE = true) {
    if (hero) {
      const drain = activeZone === 'home' ? 0.14 : (hero.inVehicle ? 0.20 : (hero.isMoving ? (hero.currentSpeed > 3.3 ? 0.62 : 0.34) : 0.18));
      this.food = Math.max(0, this.food - drain * dt);

      if (this.rations > 0 && this.food <= 72) {
        this.rations--;
        this.food = Math.min(this.maxFood, this.food + 25);
        this._emitCollect('Reserve Ration', 25, 25, false);
      }
      hero.sprintSpeed = this.food <= 0.5 ? 2.45 : 3.75;
    }

    if (this.isSuspended || !hero || hero.inVehicle) {
      this.nearestItem = null;
      if (this.highlightRing) this.highlightRing.visible = false;
      return null;
    }

    const hp = hero.getPosition();
    this._streamVisible(hp);

    const cx = Math.floor(hp.x / this.cellSize);
    const cz = Math.floor(hp.z / this.cellSize);
    let closest = null;
    let closestDistSq = 1.6 * 1.6;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.foodGrid.get((((cx + ox + 512) & 0x3ff) | (((cz + oz + 512) & 0x3ff) << 10)));
        if (!bucket) continue;

        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          if (item.collected || Math.abs(hp.y - item.y) > 1.2) continue;

          const dx = hp.x - item.x;
          const dz = hp.z - item.z;
          const dSq = dx * dx + dz * dz;
          if (dSq <= 0.72 * 0.72) {
            this.collectItem(item);
            continue;
          }
          if (dSq < closestDistSq) {
            closestDistSq = dSq;
            closest = item;
          }
        }
      }
    }

    this.nearestItem = closest;
    if (closest) {
      if (this.highlightRing) {
        this.highlightRing.position.set(closest.x, closest.y + 0.008, closest.z);
        this.highlightRing.visible = true;
      }
      if (allowManualKeyE && input.consumeKeyPress('KeyE')) {
        this.collectItem(closest);
        return null;
      }
    } else if (this.highlightRing) {
      this.highlightRing.visible = false;
    }

    return closest;
  }

  dispose() {
    for (const tpl of this.templates) {
      tpl.instancedMesh?.dispose();
      tpl.geometry.dispose();
      tpl.material.dispose();
    }
    if (this.highlightRing) {
      this.highlightRing.geometry.dispose();
      this.highlightRing.material.dispose();
    }
    this.scene.remove(this.group);
    this.templates = [];
    this.items = [];
    this.candidatePool = [];
    this.foodGrid.clear();
    this._occupiedCells.clear();
  }
}
