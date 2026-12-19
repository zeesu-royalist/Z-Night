import * as THREE from 'three';

const IS_MOBILE = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
const TARGET_CORPSES = IS_MOBILE ? 3200 : 5000;
const VISIBLE_RADIUS_SQ = IS_MOBILE ? 52 * 52 : 66 * 66;
const STREAM_STEP_SQ = 6 * 6;
const GRID_CELL = 32;
const TARGET_BODY_LENGTH = 0.60;

/**
 * Generate a 128x128 irregular dark dried blood pool & contact shadow decal texture.
 */
function createCorpseStainTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const drawLobe = (cx, cy, r, c0, c1) => {
    const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
    g.addColorStop(0.0, c0);
    g.addColorStop(0.55, c1);
    g.addColorStop(1.0, 'rgba(12, 2, 3, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  };

  drawLobe(64, 64, 52, 'rgba(14, 3, 4, 0.86)', 'rgba(38, 4, 7, 0.52)');
  drawLobe(46, 52, 32, 'rgba(62, 6, 10, 0.82)', 'rgba(34, 4, 6, 0.38)');
  drawLobe(82, 74, 26, 'rgba(54, 5, 8, 0.74)', 'rgba(26, 3, 5, 0.32)');
  drawLobe(56, 86, 20, 'rgba(48, 4, 7, 0.65)', 'rgba(20, 3, 5, 0.22)');

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * CorpseManager
 * Scatters 520 realistic dead bodies across the entire city:
 * - Zero Z-roll / tilt lifting so every body lies 100% flat & grounded on the road/sidewalk.
 * - Rejects curb drop-off edges so bodies never hang off steps.
 * - Relaxes upward-pointing arms down flush to the pavement.
 * - Streams <=58m instances via InstancedMesh.count (~7 draw calls total, 60 FPS).
 */
export class CorpseManager {
  constructor(scene, city, carManager, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'CityCorpsesGroup';
    this.scene.add(this.group);

    this.variants = [];
    this.corpses = [];
    this.corpseGrid = new Map();
    this.stainMesh = null;
    this.stainTex = null;
    this.isSuspended = false;

    this._seed = 20101031;
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._dummy = new THREE.Object3D();
    this._up = new THREE.Vector3(0, 1, 0);
    this._vFwd = new THREE.Vector3();
    this._vRight = new THREE.Vector3();
    this._normal = new THREE.Vector3();
    this._slopeQ = new THREE.Quaternion();
    this._yawQ = new THREE.Quaternion();
    this._lastStreamPos = new THREE.Vector3(1e6, 0, 1e6);
  }

  _rand() {
    let t = (this._seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  static async createAsync(scene, city, carManager, maxAnisotropy = 4, assets, yieldFn = null) {
    const mgr = new CorpseManager(scene, city, carManager, maxAnisotropy);
    await mgr.initAsync(assets, yieldFn);
    return mgr;
  }

  init(assets) {
    const sources = [
      { key: 'corpse_hl2', label: 'Fallen Victim', tint: 0xb8aca5 },
      { key: 'corpse_mummy', label: 'Burned Corpse', tint: 0x947e78 },
      { key: 'corpse_zombie', label: 'Decayed Corpse', tint: 0xc2b6ad }
    ];

    for (const src of sources) {
      const gltf = assets.get(src.key);
      if (gltf?.scene) this._extractVariants(src.key, src.label, gltf.scene, src.tint);
    }

    if (this.variants.length === 0) return;
    this._scatterAcrossCitySync();

    console.log(
      `[CorpseManager] Built ${this.variants.length} natural ground-draped poses | Scattered ${this.corpses.length} bodies citywide.`
    );
  }

  async initAsync(assets, yieldFn = null) {
    const next = yieldFn || (() => Promise.resolve());
    const sources = [
      { key: 'corpse_hl2', label: 'Fallen Victim', tint: 0xb8aca5 },
      { key: 'corpse_mummy', label: 'Burned Corpse', tint: 0x947e78 },
      { key: 'corpse_zombie', label: 'Decayed Corpse', tint: 0xc2b6ad }
    ];

    for (const src of sources) {
      const gltf = assets.get(src.key);
      if (gltf?.scene) {
        this._extractVariants(src.key, src.label, gltf.scene, src.tint);
        await next();
      }
    }

    if (this.variants.length === 0) return;
    await this._scatterAcrossCityAsync(next);

    console.log(
      `[CorpseManager] Built ${this.variants.length} natural ground-draped poses | Scattered ${this.corpses.length} bodies citywide.`
    );
  }

  _extractVariants(id, label, rootScene, tintHex) {
    rootScene.updateMatrixWorld(true);
    let srcMesh = null;
    rootScene.traverse((c) => {
      if (!srcMesh && c.isMesh && c.geometry) srcMesh = c;
    });
    if (!srcMesh) return;

    const baseGeo = srcMesh.geometry.clone();
    baseGeo.applyMatrix4(srcMesh.matrixWorld);
    for (const attr of Object.keys(baseGeo.attributes)) {
      if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') baseGeo.deleteAttribute(attr);
    }
    baseGeo.computeBoundingBox();

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    baseGeo.boundingBox.getSize(size);
    baseGeo.boundingBox.getCenter(center);

    const mat = srcMesh.material.clone();
    if (mat.color) mat.color.multiply(new THREE.Color(tintHex));
    if (mat.roughness !== undefined) mat.roughness = Math.max(mat.roughness, 0.84);
    if (mat.metalness !== undefined) mat.metalness = Math.min(mat.metalness, 0.05);
    if (mat.map && mat.map.anisotropy < this.maxAnisotropy) mat.map.anisotropy = this.maxAnisotropy;

    const bodySpan = Math.max(size.x, size.y, size.z, 1e-4);
    const scale = TARGET_BODY_LENGTH / bodySpan;

    // 3 full-volume collapsed poses (prone + supine) with folded natural arms
    const poses = [
      { rx: -Math.PI / 2, leftDrop: 1.05, rightDrop: 0.86 }, // Back on ground, face up
      { rx: Math.PI / 2, leftDrop: 0.92, rightDrop: 1.12 },  // Face down on ground
      { rx: -Math.PI / 2, leftDrop: 0.78, rightDrop: 1.08 }  // Back on ground, asymmetric arms
    ];

    for (let r = 0; r < poses.length; r++) {
      const p = poses[r];
      const g = baseGeo.clone();
      g.translate(-center.x, -baseGeo.boundingBox.min.y, -center.z);
      g.scale(scale, scale, scale);

      const posAttr = g.attributes.position;
      const shX = 0.070;
      const shY = 0.465;

      // Step 1: Fold stiff arms beside torso & relax perpendicular toes in standing space
      for (let i = 0; i < posAttr.count; i++) {
        let vx = posAttr.getX(i);
        let vy = posAttr.getY(i);
        let vz = posAttr.getZ(i);

        if (vy < 0.068) {
          const footT = 1.0 - vy / 0.068;
          vz *= 1.0 - 0.72 * footT;
        }

        const ax = Math.abs(vx);
        if (ax > shX && vy > 0.23) {
          const sign = vx > 0 ? 1 : -1;
          const dx = ax - shX;
          const dy = vy - shY;
          const blend = Math.min(1, dx / 0.04);
          const ang = (sign > 0 ? p.rightDrop : p.leftDrop) * blend;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          vx = sign * (shX + dx * ca + dy * sa);
          vy = shY - dx * sa + dy * ca;
        }

        posAttr.setXYZ(i, vx, vy, vz);
      }

      // Step 2: Lay horizontally along Z
      g.rotateX(p.rx);
      g.computeBoundingBox();

      // Step 3: Smooth Z-slice ground draping so calves, thighs, hips, chest & head
      // ALL press flush onto Y = 0 while preserving real 3D body volume (zero pancake squash).
      const minZ = g.boundingBox.min.z;
      const maxZ = g.boundingBox.max.z;
      const spanZ = Math.max(maxZ - minZ, 1e-4);
      const SLICES = 20;
      const buckets = Array.from({ length: SLICES }, () => []);

      for (let i = 0; i < posAttr.count; i++) {
        const vx = posAttr.getX(i);
        if (Math.abs(vx) > 0.13) continue; // Sample core body only, not outer fingertips
        const s = Math.min(SLICES - 1, Math.max(0, Math.floor(((posAttr.getZ(i) - minZ) / spanZ) * SLICES)));
        buckets[s].push(posAttr.getY(i));
      }

      const sliceFloor = new Float32Array(SLICES).fill(1e9);
      for (let s = 0; s < SLICES; s++) {
        const arr = buckets[s];
        if (arr.length === 0) continue;
        arr.sort((a, b) => a - b);
        sliceFloor[s] = arr[Math.floor(arr.length * 0.12)];
      }

      for (let pass = 0; pass < 4; pass++) {
        for (let s = 0; s < SLICES; s++) {
          if (sliceFloor[s] > 1e8) {
            const l = s > 0 ? sliceFloor[s - 1] : 1e9;
            const rt = s < SLICES - 1 ? sliceFloor[s + 1] : 1e9;
            const v = Math.min(l, rt);
            if (v < 1e8) sliceFloor[s] = v;
          }
        }
      }

      const smoothFloor = new Float32Array(sliceFloor);
      for (let pass = 0; pass < 3; pass++) {
        for (let s = 0; s < SLICES; s++) {
          let sum = smoothFloor[s], cnt = 1;
          if (s > 0) { sum += smoothFloor[s - 1]; cnt++; }
          if (s < SLICES - 1) { sum += smoothFloor[s + 1]; cnt++; }
          sliceFloor[s] = sum / cnt;
        }
        smoothFloor.set(sliceFloor);
      }

      for (let i = 0; i < posAttr.count; i++) {
        const vx = posAttr.getX(i);
        const vy = posAttr.getY(i);
        const vz = posAttr.getZ(i);
        const t = THREE.MathUtils.clamp((vz - minZ) / spanZ, 0, 1) * (SLICES - 1);
        const s0 = Math.floor(t);
        const s1 = Math.min(SLICES - 1, s0 + 1);
        const floorY = THREE.MathUtils.lerp(smoothFloor[s0], smoothFloor[s1], t - s0);

        let ny = vy - floorY - 0.003;
        if (ny < 0.0) {
          ny = 0.002; // Press lower protruding fingertips/nose cleanly onto road plane
        }
        if (Math.abs(vx) > 0.11 && ny > 0.075) {
          ny = 0.075 + (ny - 0.075) * 0.25; // Keep arms resting near ground too
        }
        posAttr.setY(i, ny);
      }

      posAttr.needsUpdate = true;
      g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();

      this.variants.push({
        id: `${id}_${r}`,
        label,
        geometry: g,
        material: mat,
        instancedMesh: null,
        visibleCount: 0
      });
    }

    baseGeo.dispose();
  }

  _scatterAcrossCitySync() {
    return this._runScatter(null);
  }

  _scatterAcrossCityAsync(yieldFn) {
    return this._runScatter(yieldFn);
  }

  _runScatter(yieldFn) {
    const spots = [];
    const heroSpawn = this.city.getStreetSpawnPoint();
    const occSet = new Set();
    const occHash = (x, z) => (((Math.floor(x / 1.1) + 4096) & 0x1fff) | (((Math.floor(z / 1.1) + 4096) & 0x1fff) << 13));

    const tryAddSpot = (x, z) => {
      const dxDoor = x - this.city.returnCoords.x;
      const dzDoor = z - this.city.returnCoords.z;
      if (dxDoor * dxDoor + dzDoor * dzDoor < 14) return false;

      const k = occHash(x, z);
      if (occSet.has(k)) return false;

      const gy = this.city.getGroundHeight(x, z, 80);
      if (gy === null || !this._isFlatOpenSpot(x, gy, z)) return false;

      occSet.add(k);
      spots.push({
        x,
        y: gy,
        z,
        yaw: this._rand() * Math.PI * 2,
        scale: 0.90 + this._rand() * 0.16
      });
      return true;
    };

    const earlySpots = [
      { x: heroSpawn.x - 5.8, z: heroSpawn.z - 0.6 },
      { x: heroSpawn.x - 9.2, z: heroSpawn.z - 0.5 },
      { x: heroSpawn.x - 10.4, z: heroSpawn.z + 0.55 },
      { x: heroSpawn.x - 14.2, z: heroSpawn.z + 0.25 },
      { x: heroSpawn.x - 16.5, z: heroSpawn.z - 0.8 },
      { x: heroSpawn.x - 21.5, z: heroSpawn.z + 0.9 },
      { x: heroSpawn.x - 27.0, z: heroSpawn.z - 0.3 },
      { x: heroSpawn.x + 8.5, z: heroSpawn.z - 0.4 },
      { x: heroSpawn.x + 14.0, z: heroSpawn.z + 0.65 }
    ];
    for (const es of earlySpots) tryAddSpot(es.x, es.z);

    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(this._rand() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    };

    const spawnCarClusters = (carList, quota) => {
      for (let i = 0; i < carList.length && spots.length < quota; i++) {
        const c = carList[i];
        const cp = c.group.position;
        const r = this._rand();
        const clusterSize = r > 0.78 ? 3 : (r > 0.35 ? 2 : 1);
        for (let m = 0; m < clusterSize && spots.length < quota; m++) {
          const side = this._rand() > 0.5 ? 1 : -1;
          const offsetSide = c.halfWidth + 0.36 + this._rand() * 0.60;
          const offsetFwd = (this._rand() - 0.5) * (c.halfLength * 1.5);
          const sinY = Math.sin(c.yaw);
          const cosY = Math.cos(c.yaw);
          tryAddSpot(
            cp.x + cosY * offsetSide * side + sinY * offsetFwd,
            cp.z - sinY * offsetSide * side + cosY * offsetFwd
          );
        }
      }
    };

    const prepareSpotCands = () => {
      if (this.carManager?.cars?.length) {
        const cars = this.carManager.cars;
        const casaCars = [];
        const otherCars = [];
        for (let i = 0; i < cars.length; i++) {
          const p = cars[i].group.position;
          if (this.city.getExpansionZone?.(p.x, p.z) === 'casa') casaCars.push(cars[i]);
          else otherCars.push(cars[i]);
        }
        shuffle(casaCars);
        shuffle(otherCars);

        spawnCarClusters(casaCars, spots.length + (IS_MOBILE ? 380 : 600));
        const carBodyQuota = Math.floor(TARGET_CORPSES * 0.44);
        spawnCarClusters(otherCars, carBodyQuota);
      }

      const b = this.city.boundingBox;
      const coreBox = {
        minX: Math.max(b.min.x + 8, -220),
        maxX: Math.min(b.max.x - 8, 220),
        minZ: Math.max(b.min.z + 8, -300),
        maxZ: Math.min(b.max.z - 8, 200)
      };
      const cands = [];
      for (let gx = coreBox.minX; gx <= coreBox.maxX; gx += 4.6) {
        for (let gz = coreBox.minZ; gz <= coreBox.maxZ; gz += 4.6) {
          cands.push({ x: gx + (this._rand() - 0.5) * 3.8, z: gz + (this._rand() - 0.5) * 3.8 });
        }
      }
      shuffle(cands);
      return { b, coreBox, cands };
    };

    const casaInnerCands = [], casaEdgeCands = [], casaOpenCands = [];
    const scanCasaRow = (gx, b, casaZ0, casaZ1, bvh) => {
      for (let gz = casaZ0; gz <= casaZ1; gz += 3.0) {
        const x = gx + (this._rand() - 0.5) * 2.2;
        const z = gz + (this._rand() - 0.5) * 2.2;
        if (this.city.getExpansionZone?.(x, z) !== 'casa') continue;
        let nearWalls = 0;
        if (bvh) {
          if (bvh.raycast(x, 1.8, z, 1, 0, 0, 0, 22, this._hit)) nearWalls++;
          if (bvh.raycast(x, 1.8, z, -1, 0, 0, 0, 22, this._hit)) nearWalls++;
          if (bvh.raycast(x, 1.8, z, 0, 0, 1, 0, 22, this._hit)) nearWalls++;
          if (bvh.raycast(x, 1.8, z, 0, 0, -1, 0, 22, this._hit)) nearWalls++;
        }
        if (nearWalls >= 2) casaInnerCands.push({ x, z });
        else if (nearWalls === 1) casaEdgeCands.push({ x, z });
        else casaOpenCands.push({ x, z });
      }
    };

    const collectOuterCands = (b, coreBox) => {
      const outerCands = [];
      for (let gx = b.min.x + 8; gx <= b.max.x - 8; gx += 7.5) {
        for (let gz = b.min.z + 8; gz <= b.max.z - 8; gz += 7.5) {
          const x = gx + (this._rand() - 0.5) * 5.0;
          const z = gz + (this._rand() - 0.5) * 5.0;
          if (x >= coreBox.minX && x <= coreBox.maxX && z >= coreBox.minZ && z <= coreBox.maxZ) continue;
          if (this.city.isIslandPoint?.(x, z)) continue;
          if (this.city.getExpansionZone?.(x, z) === 'casa') continue;
          outerCands.push({ x, z });
        }
      }
      shuffle(outerCands);
      return outerCands;
    };

    const addCandGroup = (base) => {
      if (tryAddSpot(base.x, base.z) && this._rand() > 0.45) {
        const extras = this._rand() > 0.62 ? 2 : 1;
        for (let e = 0; e < extras; e++) {
          const ang = this._rand() * Math.PI * 2;
          const dist = 0.85 + this._rand() * 1.15;
          tryAddSpot(base.x + Math.cos(ang) * dist, base.z + Math.sin(ang) * dist);
        }
      }
    };

    const addSpotMatrix = (i) => {
      const sp = spots[i];
      const varIdx = Math.floor(this._rand() * this.variants.length);
      const { bodyMatrix, stainMatrix } = this._computeMatrices(sp);
      const item = { varIdx, x: sp.x, y: sp.y, z: sp.z, matrix: bodyMatrix, stainMatrix };
      this.corpses.push(item);

      const gk = (((Math.floor(sp.x / GRID_CELL) + 512) & 0x3ff) | (((Math.floor(sp.z / GRID_CELL) + 512) & 0x3ff) << 10));
      let bucket = this.corpseGrid.get(gk);
      if (!bucket) this.corpseGrid.set(gk, (bucket = []));
      bucket.push(item);
    };

    const finalizeMeshes = () => {
      const perVariantCap = 240;
      for (let v = 0; v < this.variants.length; v++) {
        const variant = this.variants[v];
        const mesh = new THREE.InstancedMesh(variant.geometry, variant.material, perVariantCap);
        mesh.castShadow = false;
        mesh.receiveShadow = !IS_MOBILE;
        mesh.frustumCulled = false;
        mesh.count = 0;
        mesh.visible = false;
        variant.instancedMesh = mesh;
        this.group.add(mesh);
      }

      this.stainTex = createCorpseStainTexture();
      const stainGeo = new THREE.PlaneGeometry(0.74, 0.90);
      stainGeo.rotateX(-Math.PI / 2);
      const stainMat = new THREE.MeshBasicMaterial({
        map: this.stainTex,
        transparent: true,
        opacity: 0.90,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3
      });
      this.stainMesh = new THREE.InstancedMesh(stainGeo, stainMat, 360);
      this.stainMesh.frustumCulled = false;
      this.stainMesh.renderOrder = 2;
      this.stainMesh.count = 0;
      this.stainMesh.visible = false;
      this.group.add(this.stainMesh);

      this._streamVisible(heroSpawn, true);
    };

    if (!yieldFn) {
      const { b, coreBox, cands } = prepareSpotCands();
      const casaX0 = Math.max(b.min.x + 8, -1380), casaX1 = Math.min(b.max.x - 8, -40);
      const casaZ0 = Math.max(b.min.z + 8, -1440), casaZ1 = Math.min(b.max.z - 8, 140);
      for (let gx = casaX0; gx <= casaX1; gx += 3.0) scanCasaRow(gx, b, casaZ0, casaZ1, this.city.obstacleBVH);
      shuffle(casaInnerCands); shuffle(casaEdgeCands); shuffle(casaOpenCands);
      const outerCands = collectOuterCands(b, coreBox);
      const fillSync = (list, quota) => { for (let i = 0; i < list.length && spots.length < quota; i++) addCandGroup(list[i]); };
      fillSync(casaInnerCands, spots.length + (IS_MOBILE ? 800 : 1250));
      fillSync(casaEdgeCands, spots.length + (IS_MOBILE ? 140 : 220));
      fillSync(casaOpenCands, spots.length + (IS_MOBILE ? 75 : 110));
      fillSync(cands, Math.floor(TARGET_CORPSES * 0.78));
      fillSync(outerCands, TARGET_CORPSES);
      fillSync(cands, TARGET_CORPSES);
      for (let i = 0; i < spots.length; i++) addSpotMatrix(i);
      finalizeMeshes();
      return;
    }

    return (async () => {
      let lastYield = performance.now();
      const maybeYield = async () => {
        if (performance.now() - lastYield >= 6) {
          await yieldFn();
          lastYield = performance.now();
        }
      };
      const { b, coreBox, cands } = prepareSpotCands();
      await yieldFn();
      lastYield = performance.now();
      const casaX0 = Math.max(b.min.x + 8, -1380), casaX1 = Math.min(b.max.x - 8, -40);
      const casaZ0 = Math.max(b.min.z + 8, -1440), casaZ1 = Math.min(b.max.z - 8, 140);
      for (let gx = casaX0; gx <= casaX1; gx += 3.0) {
        scanCasaRow(gx, b, casaZ0, casaZ1, this.city.obstacleBVH);
        await maybeYield();
      }
      shuffle(casaInnerCands); shuffle(casaEdgeCands); shuffle(casaOpenCands);
      const outerCands = collectOuterCands(b, coreBox);
      await yieldFn();
      lastYield = performance.now();
      const fillAsync = async (list, quota) => {
        for (let i = 0; i < list.length && spots.length < quota; i++) {
          addCandGroup(list[i]);
          if ((i & 63) === 63) await maybeYield();
        }
      };
      await fillAsync(casaInnerCands, spots.length + (IS_MOBILE ? 800 : 1250));
      await fillAsync(casaEdgeCands, spots.length + (IS_MOBILE ? 140 : 220));
      await fillAsync(casaOpenCands, spots.length + (IS_MOBILE ? 75 : 110));
      await fillAsync(cands, Math.floor(TARGET_CORPSES * 0.78));
      await fillAsync(outerCands, TARGET_CORPSES);
      await fillAsync(cands, TARGET_CORPSES);
      for (let i = 0; i < spots.length; i++) {
        addSpotMatrix(i);
        if ((i & 63) === 63) await maybeYield();
      }
      finalizeMeshes();
    })();
  }

  _computeMatrices(sp) {
    const { x, y, z, yaw, scale = 1 } = sp;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const d = 0.30;
    const refY = y + 0.45;

    const yF = this.city.getGroundHeight(x + sinY * d, z + cosY * d, refY);
    const yB = this.city.getGroundHeight(x - sinY * d, z - cosY * d, refY);
    const yL = this.city.getGroundHeight(x + cosY * d, z - sinY * d, refY);
    const yR = this.city.getGroundHeight(x - cosY * d, z + sinY * d, refY);

    this._vFwd.set(sinY * d * 2, yF !== null && yB !== null ? THREE.MathUtils.clamp(yF - yB, -0.18, 0.18) : 0, cosY * d * 2);
    this._vRight.set(cosY * d * 2, yL !== null && yR !== null ? THREE.MathUtils.clamp(yL - yR, -0.18, 0.18) : 0, -sinY * d * 2);

    this._normal.crossVectors(this._vFwd, this._vRight).normalize();
    if (this._normal.y < 0) this._normal.negate();
    if (this._normal.y < 0.85) this._normal.set(0, 1, 0);

    this._slopeQ.setFromUnitVectors(this._up, this._normal);
    this._yawQ.setFromAxisAngle(this._up, yaw);

    // Pure surface-normal alignment + yaw rotation (zero artificial roll/pitch lifting)
    this._dummy.position.set(x, y, z);
    this._dummy.quaternion.multiplyQuaternions(this._slopeQ, this._yawQ);
    this._dummy.scale.setScalar(scale);
    this._dummy.updateMatrix();
    const bodyMatrix = this._dummy.matrix.clone();

    this._yawQ.setFromAxisAngle(this._up, yaw + 0.4);
    this._dummy.position.set(x, y + 0.010, z);
    this._dummy.quaternion.multiplyQuaternions(this._slopeQ, this._yawQ);
    this._dummy.scale.set(scale, 1, scale);
    this._dummy.updateMatrix();
    const stainMatrix = this._dummy.matrix.clone();

    return { bodyMatrix, stainMatrix };
  }

  _isFlatOpenSpot(x, groundY, z) {
    if (groundY < 0.72) return false;
    // Reject car footprint overlaps
    if (this.carManager?.carGrid) {
      const cx = Math.floor(x / this.carManager.carCellSize);
      const cz = Math.floor(z / this.carManager.carCellSize);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cars = this.carManager.carGrid.get((((cx + ox + 512) & 0x3ff) | (((cz + oz + 512) & 0x3ff) << 10)));
          if (!cars) continue;
          for (let i = 0; i < cars.length; i++) {
            const cp = cars[i].group.position;
            const r = cars[i].radius + 0.28;
            const dx = x - cp.x;
            const dz = z - cp.z;
            if (dx * dx + dz * dz < r * r) return false;
          }
        }
      }
    }

    // Reject curb edges & sharp drops so the entire 0.68m body rests flush on one surface
    const r = 0.34;
    const refY = groundY + 0.35;
    const h1 = this.city.getGroundHeight(x + r, z, refY);
    const h2 = this.city.getGroundHeight(x - r, z, refY);
    const h3 = this.city.getGroundHeight(x, z + r, refY);
    const h4 = this.city.getGroundHeight(x, z - r, refY);
    if (h1 === null || h2 === null || h3 === null || h4 === null) return false;
    if (
      Math.abs(h1 - groundY) > 0.055 ||
      Math.abs(h2 - groundY) > 0.055 ||
      Math.abs(h3 - groundY) > 0.055 ||
      Math.abs(h4 - groundY) > 0.055
    ) {
      return false;
    }

    const bvh = this.city.obstacleBVH;
    if (!bvh) return true;
    if (bvh.raycast(x, 80, z, 0, -1, 0, 0, 80 - (groundY + 0.12), this._hit)) return false;
    const py = groundY + 0.2;
    if (bvh.raycast(x, py, z, 1, 0, 0, 0, 0.42, this._hit)) return false;
    if (bvh.raycast(x, py, z, -1, 0, 0, 0, 0.42, this._hit)) return false;
    if (bvh.raycast(x, py, z, 0, 0, 1, 0, 0.42, this._hit)) return false;
    if (bvh.raycast(x, py, z, 0, 0, -1, 0, 0.42, this._hit)) return false;
    return true;
  }

  setSuspended(suspended) {
    this.isSuspended = suspended;
    this.group.visible = !suspended;
    if (!suspended) this._lastStreamPos.set(1e6, 0, 1e6);
  }

  update(focusPos) {
    if (this.isSuspended || !focusPos || this.variants.length === 0) return;
    this._streamVisible(focusPos, false);
  }

  _streamVisible(focusPos, force) {
    const dxL = focusPos.x - this._lastStreamPos.x;
    const dzL = focusPos.z - this._lastStreamPos.z;
    const stepSq = dxL * dxL + dzL * dzL;
    if (!force && stepSq < STREAM_STEP_SQ) return;

    // Look ahead up to 24m along travel vector so corpses stream in before reaching the block
    let leadX = focusPos.x;
    let leadZ = focusPos.z;
    if (stepSq < 1e4 && stepSq > 0.04) {
      const stepDist = Math.sqrt(stepSq);
      const lead = Math.min(24, stepDist * 3.0);
      leadX += (dxL / stepDist) * lead;
      leadZ += (dzL / stepDist) * lead;
    }

    this._lastStreamPos.copy(focusPos);
    for (let v = 0; v < this.variants.length; v++) this.variants[v].visibleCount = 0;

    let stainCount = 0;
    const stainCap = this.stainMesh ? this.stainMesh.instanceMatrix.count : 0;
    const gx = Math.floor(leadX / GRID_CELL);
    const gz = Math.floor(leadZ / GRID_CELL);
    const cellSpan = 3; // Covers +/-96m in O(1) buckets

    for (let ox = -cellSpan; ox <= cellSpan; ox++) {
      for (let oz = -cellSpan; oz <= cellSpan; oz++) {
        const bucket = this.corpseGrid.get(((gx + ox + 512) & 0x3ff) | (((gz + oz + 512) & 0x3ff) << 10));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          const dx = c.x - leadX;
          const dz = c.z - leadZ;
          if (dx * dx + dz * dz > VISIBLE_RADIUS_SQ) continue;

          const variant = this.variants[c.varIdx];
          const mesh = variant.instancedMesh;
          if (mesh && variant.visibleCount < mesh.instanceMatrix.count) {
            mesh.setMatrixAt(variant.visibleCount++, c.matrix);
          }
          if (this.stainMesh && stainCount < stainCap) {
            this.stainMesh.setMatrixAt(stainCount++, c.stainMatrix);
          }
        }
      }
    }

    for (let v = 0; v < this.variants.length; v++) {
      const mesh = this.variants[v].instancedMesh;
      if (!mesh) continue;
      mesh.count = this.variants[v].visibleCount;
      mesh.visible = mesh.count > 0;
      if (mesh.visible) mesh.instanceMatrix.needsUpdate = true;
    }

    if (this.stainMesh) {
      this.stainMesh.count = stainCount;
      this.stainMesh.visible = stainCount > 0;
      if (this.stainMesh.visible) this.stainMesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    for (const v of this.variants) {
      v.instancedMesh?.dispose();
      v.geometry.dispose();
      v.material.dispose();
    }
    if (this.stainMesh) {
      this.stainMesh.geometry.dispose();
      this.stainMesh.material.dispose();
    }
    if (this.stainTex) this.stainTex.dispose();
    this.scene.remove(this.group);
    this.variants = [];
    this.corpses = [];
    this.corpseGrid.clear();
  }
}
