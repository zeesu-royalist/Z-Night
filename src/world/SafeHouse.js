import * as THREE from 'three';
import { prepareCleanGeometry, mergeCleanGeometries } from '../systems/AssetLoader.js';
import { SpatialBVH, clampCameraDistance } from '../systems/SpatialBVH.js';
import { createModernDoor } from './DoorBuilder.js';

const HOME_PRESETS = {
  main: {
    scale: 0.20,
    liftToBoxMin: true,
    spawn: [-0.25, 0.01, -0.18],
    spawnYaw: Math.PI / 2,
    exit: [1.54, 0.0, 0.68],
    exitYaw: -Math.PI / 2,
    entryOffset: [-0.42, 0],
    camPad: { minX: 0.20, maxX: 0.18, minY: 0.14, maxY: 0.88, minZ: 0.20, maxZ: 0.20 },
    lightA: [0.14, 0.96, -0.25],
    lightB: [-0.78, 0.91, 0.39],
    sunPos: [-3.2, 1.85, 1.3]
  },
  cobalt: {
    scale: 0.45,
    liftToBoxMin: false,
    spawn: [2.75, 0.01, 0.45],
    spawnYaw: -Math.PI * 0.62,
    exit: [3.46, 0.0, 0.45],
    exitYaw: -Math.PI / 2,
    entryOffset: [-0.55, 0],
    camBounds: { minX: -2.98, maxX: 3.30, minY: 0.14, maxY: 1.98, minZ: -1.04, maxZ: 2.98 },
    lightA: [1.6, 1.95, 0.2],
    lightB: [-1.4, 2.05, 1.2],
    sunPos: [2.5, 2.8, -3.2]
  }
};

/**
 * SafeHouse
 * Manages safe house interiors (main SafeHouse & Casa City Cobalt Loft) with:
 * - Proportional scaling matching the 0.82m SWAT hero
 * - Flat Typed-Array SpatialBVH for interior floor & furniture/wall collision
 * - Warm indoor lighting & subtle doorway indicator to exit out into the city
 */
export class SafeHouse {
  /**
   * @param {THREE.Scene} scene
   * @param {object} gltf - Loaded house GLB
   * @param {number} [maxAnisotropy=4]
   * @param {'main'|'cobalt'} [presetKey='main']
   */
  constructor(scene, gltf, maxAnisotropy = 4, presetKey = 'main') {
    this.scene = scene;
    this.gltf = gltf;
    this.maxAnisotropy = maxAnisotropy;
    this.presetKey = presetKey;
    const p = HOME_PRESETS[presetKey] || HOME_PRESETS.main;
    this._preset = p;

    this.group = new THREE.Group();
    this.group.name = presetKey === 'cobalt' ? 'CasaSafeHouseInterior' : 'SafeHouseInterior';
    this.model = gltf.scene;

    this.interiorScale = p.scale;
    this.boundingBox = new THREE.Box3();
    this.floorBVH = null;
    this.obstacleBVH = null;
    this._camBVH = null;

    this.spawnPoint = new THREE.Vector3(...p.spawn);
    this.spawnYaw = p.spawnYaw;
    this.exitPosition = new THREE.Vector3(...p.exit);
    this.exitTriggerRadius = 0.72;
    this.doorMarker = null;
    this.lights = [];
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };

    this.init();
  }

  init() {
    const p = this._preset;
    this.model.scale.setScalar(this.interiorScale);
    this.model.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(this.model);
    this.model.position.y = p.liftToBoxMin ? -box.min.y : 0;
    this.model.updateMatrixWorld(true);
    this.boundingBox.setFromObject(this.model);
    if (p.camBounds) {
      this._camBounds = { ...p.camBounds };
    } else {
      const b = this.boundingBox;
      const c = p.camPad;
      this._camBounds = {
        minX: b.min.x + c.minX, maxX: b.max.x - c.maxX,
        minY: b.min.y + c.minY, maxY: Math.min(b.max.y - 0.28, c.maxY),
        minZ: b.min.z + c.minZ, maxZ: b.max.z - c.maxZ
      };
    }

    const floorMeshes = [];
    const obstacleMeshes = [];
    const ceilingMeshes = [];
    const isCobalt = this.presetKey === 'cobalt';
    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    const tmpBox = new THREE.Box3();
    if (isCobalt) {
      this.boundingBox.min.set(-3.22, 0, -1.16);
      this.boundingBox.max.set(3.50, 2.25, 3.18);
    }

    this.model.traverse((child) => {
      child.matrixAutoUpdate = false;
      child.updateMatrix();

      if (!child.isMesh) return;

      const mesh = child;
      if (!isCobalt && (mesh.name.startsWith('node_0_') || mesh.name.startsWith('node_0013_') || mesh.name.startsWith('node_0014_'))) {
        mesh.visible = false;
        return;
      }

      let isFloor = false;
      let isCeiling = false;
      if (isCobalt) {
        const tag = `${mesh.name || ''} ${mesh.parent?.name || ''}`;
        isFloor = tag.includes('LoftFloor');
        isCeiling = tag.includes('LoftCeiling');
      } else {
        tmpBox.setFromObject(mesh);
        const sizeY = tmpBox.max.y - tmpBox.min.y;
        isFloor = sizeY < 0.08 && tmpBox.max.y < 0.08 && tmpBox.min.y > -0.05;
        isCeiling = tmpBox.min.y > 0.92 && sizeY < 0.08;
      }

      if (isFloor) {
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        floorMeshes.push(mesh);
      } else {
        mesh.castShadow = !isCeiling;
        mesh.receiveShadow = true;
        if (isCeiling) ceilingMeshes.push(mesh);
        else obstacleMeshes.push(mesh);
      }

      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          mat.depthWrite = true;
          // Ensure interior walls remain visible from inside
          if (mat.side === THREE.FrontSide) {
            mat.side = THREE.DoubleSide;
          }
          if (mat.map && mat.map.anisotropy < this.maxAnisotropy) {
            mat.map.anisotropy = this.maxAnisotropy;
          }
        }
      }
    });

    if (isCobalt) {
      // Seal front exterior overhang (Z < -1.14) and L-cutout dark void (X > 2.66, Z > 1.32) for Hero & camera
      const seals = [
        [0.15, 1.2, -1.65, 7.2, 2.6, 1.02],
        [3.18, 1.2, 2.30, 1.06, 2.6, 1.98]
      ];
      for (const [x, y, z, w, h, d] of seals) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d));
        m.position.set(x, y, z);
        m.updateMatrixWorld(true);
        obstacleMeshes.push(m);
      }
    }

    this.floorBVH = new SpatialBVH(floorMeshes);
    this.obstacleBVH = new SpatialBVH(obstacleMeshes);
    this._camBVH = isCobalt
      ? new SpatialBVH([...floorMeshes, ...obstacleMeshes, ...ceilingMeshes])
      : this.obstacleBVH;
    if (isCobalt) {
      for (let i = obstacleMeshes.length - 2; i < obstacleMeshes.length; i++) {
        obstacleMeshes[i]?.geometry?.dispose();
      }
    }

    // Batch-merge static interior meshes by material to slash indoor draw calls (~310 -> ~65)
    this._batchStaticMeshes(floorMeshes, obstacleMeshes);

    this.group.add(this.model);
    this._setupLighting(isMobile);
    this._createExitDoorMarker();
    this.scene.add(this.group);

    console.log(
      `[SafeHouse] Interior mounted & batched | Floor: ${floorMeshes.length}, Obstacles: ${obstacleMeshes.length}`
    );
  }

  /**
   * Merge static interior meshes sharing the exact same material into unified GPU batches.
   */
  _batchStaticMeshes(floorMeshes, obstacleMeshes) {
    const floorSet = new Set(floorMeshes);
    const groups = new Map();
    const toRemove = [];

    this.model.traverse((child) => {
      if (!child.isMesh || !child.visible || !child.geometry || Array.isArray(child.material)) return;
      const mat = child.material;
      const isFloor = floorSet.has(child);
      const key = `${mat.uuid}_${isFloor ? 'F' : 'O'}`;

      let bucket = groups.get(key);
      if (!bucket) {
        bucket = {
          material: mat,
          geos: [],
          castShadow: child.castShadow,
          receiveShadow: child.receiveShadow
        };
        groups.set(key, bucket);
      }

      bucket.geos.push(prepareCleanGeometry(child.geometry, child.matrixWorld));
      toRemove.push(child);
    });

    if (toRemove.length <= groups.size) return;

    for (const m of toRemove) {
      m.parent?.remove(m);
    }

    const batchedGroup = new THREE.Group();
    batchedGroup.name = 'SafeHouseBatchedStatic';
    batchedGroup.matrixAutoUpdate = false;

    for (const bucket of groups.values()) {
      const merged = mergeCleanGeometries(bucket.geos);
      if (merged) {
        const batchMesh = new THREE.Mesh(merged, bucket.material);
        batchMesh.castShadow = bucket.castShadow;
        batchMesh.receiveShadow = bucket.receiveShadow;
        batchMesh.matrixAutoUpdate = false;
        batchMesh.updateMatrix();
        batchedGroup.add(batchMesh);
      }
    }

    this.group.add(batchedGroup);
  }

  _setupLighting(isMobile = false) {
    const p = this._preset;
    const hemi = new THREE.HemisphereLight(0xfff0db, 0x544535, 1.05);
    hemi.position.set(0, 2.5, 0);
    this.group.add(hemi);
    this.lights.push(hemi);

    const warmMain = new THREE.PointLight(0xffdcb2, 2.4, 8.5, 1.5);
    warmMain.position.set(...p.lightA);
    this.group.add(warmMain);
    this.lights.push(warmMain);

    const warmLounge = new THREE.PointLight(0xffe4c2, 1.7, 7.0, 1.5);
    warmLounge.position.set(...p.lightB);
    this.group.add(warmLounge);
    this.lights.push(warmLounge);

    // Afternoon sunlight streaming through floor-to-ceiling loft windows with soft indoor shadows
    const windowSun = new THREE.DirectionalLight(0xeef6ff, 1.45);
    windowSun.position.set(...p.sunPos);
    windowSun.castShadow = true;
    const sm = isMobile ? 512 : 1024;
    windowSun.shadow.mapSize.set(sm, sm);
    windowSun.shadow.camera.near = 0.5;
    windowSun.shadow.camera.far = 9;
    windowSun.shadow.camera.left = -2.5;
    windowSun.shadow.camera.right = 2.5;
    windowSun.shadow.camera.top = 2.5;
    windowSun.shadow.camera.bottom = -2.5;
    windowSun.shadow.bias = -0.0004;
    windowSun.shadow.normalBias = 0.02;
    windowSun.shadow.radius = isMobile ? 1.4 : 2.0;
    this.group.add(windowSun);
    this.lights.push(windowSun);
  }

  /**
   * Build modern architectural Exit Door flush against the foyer wall facing into the room.
   */
  _createExitDoorMarker() {
    const doorGroup = createModernDoor({
      width: 0.48,
      height: 0.88,
      isInteriorExit: true
    });
    doorGroup.position.copy(this.exitPosition);
    doorGroup.rotation.y = this._preset.exitYaw;
    doorGroup.traverse((n) => { n.matrixAutoUpdate = false; n.updateMatrix(); });

    this.doorMarker = doorGroup;
    this.group.add(doorGroup);
  }

  setActive(active) {
    this.group.visible = active;
    for (let i = 0; i < this.lights.length; i++) {
      this.lights[i].visible = active;
    }
  }

  getEntryPoint() {
    const [ox, oz] = this._preset.entryOffset;
    const ex = this.exitPosition.x + ox;
    const ez = this.exitPosition.z + oz;
    return new THREE.Vector3(ex, this.getGroundHeight(ex, ez, 0.8), ez);
  }

  getSpawnPoint() {
    const y = this.getGroundHeight(this.spawnPoint.x, this.spawnPoint.z, 0.8);
    return new THREE.Vector3(this.spawnPoint.x, y !== null ? y : 0.01, this.spawnPoint.z);
  }

  getGroundHeight(x, z, referenceY = 0.85) {
    if (!this.floorBVH) return 0;
    const hit = this.floorBVH.raycast(x, referenceY, z, 0, -1, 0, 0, 3.0, this._hit);
    return hit ? this._hit.y : 0;
  }

  getSupportHeight(x, z, _radius, referenceY, currentY = null) {
    const capY = currentY !== null ? Math.min(referenceY, currentY + 0.34) : referenceY;
    return this.getGroundHeight(x, z, capY);
  }

  resolveHorizontalCollision(currentPos, moveDelta, radius = 0.18) {
    const moveLen = Math.hypot(moveDelta.x, moveDelta.z);
    if (moveLen < 1e-5) return moveDelta;

    if (this.obstacleBVH) {
      const dx = moveDelta.x / moveLen;
      const dz = moveDelta.z / moveLen;
      const hit = this.obstacleBVH.raycast(
        currentPos.x, currentPos.y + 0.34, currentPos.z, dx, 0, dz, 0, radius + moveLen, this._hit
      ) || this.obstacleBVH.raycast(
        currentPos.x, currentPos.y + 0.65, currentPos.z, dx, 0, dz, 0, radius + moveLen, this._hit
      );

      if (hit) {
        let nx = this._hit.nx;
        let nz = this._hit.nz;
        const nLen = Math.hypot(nx, nz);
        if (nLen > 1e-5) {
          nx /= nLen;
          nz /= nLen;
          const dot = moveDelta.x * nx + moveDelta.z * nz;
          if (dot < 0) {
            moveDelta.x -= nx * dot;
            moveDelta.z -= nz * dot;
          }
        } else {
          moveDelta.set(0, 0, 0);
        }
      }
    }

    // Keep hero safely inside apartment interior walls
    const margin = 0.28;
    const nextX = currentPos.x + moveDelta.x;
    const nextZ = currentPos.z + moveDelta.z;
    if (nextX < this.boundingBox.min.x + margin || nextX > this.boundingBox.max.x - margin) {
      moveDelta.x = 0;
    }
    if (nextZ < this.boundingBox.min.z + margin || nextZ > this.boundingBox.max.z - margin) {
      moveDelta.z = 0;
    }
    if (this.presetKey === 'cobalt' && this.floorBVH) {
      const tx = currentPos.x + moveDelta.x, tz = currentPos.z + moveDelta.z;
      if ((tx > 2.48 && tz > 1.18) || !this.floorBVH.raycast(tx, currentPos.y + 0.65, tz, 0, -1, 0, 0, 1.4, this._hit)) {
        moveDelta.set(0, 0, 0);
      }
    }

    return moveDelta;
  }

  getCameraSafeDistance(origin, direction, maxDistance) {
    return clampCameraDistance(
      origin, direction, maxDistance, this._camBounds,
      this._camBVH || this.obstacleBVH, this._hit,
      this.presetKey === 'cobalt' ? 0.08 : 0.24
    );
  }

  /**
   * Check whether hero is near the SafeHouse exit door.
   * @param {THREE.Vector3} heroPos
   * @returns {boolean}
   */
  isNearExit(heroPos) {
    const dx = heroPos.x - this.exitPosition.x;
    const dz = heroPos.z - this.exitPosition.z;
    return dx * dx + dz * dz <= this.exitTriggerRadius * this.exitTriggerRadius;
  }

  dispose() {
    this.scene.remove(this.group);
    if (this.floorBVH) {
      this.floorBVH.dispose();
      this.floorBVH = null;
    }
    if (this._camBVH && this._camBVH !== this.obstacleBVH) {
      this._camBVH.dispose();
    }
    this._camBVH = null;
    if (this.obstacleBVH) {
      this.obstacleBVH.dispose();
      this.obstacleBVH = null;
    }
  }
}
