import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SpatialBVH } from '../systems/SpatialBVH.js';
import { createModernDoor } from './DoorBuilder.js';

/**
 * SafeHouse
 * Manages the starting interior apartment (interior_20.glb) with:
 * - Proportional scaling matching the 0.82m SWAT hero
 * - Flat Typed-Array SpatialBVH for interior floor & furniture/wall collision
 * - Warm indoor lighting & subtle doorway indicator to exit out into the city
 */
export class SafeHouse {
  /**
   * @param {THREE.Scene} scene
   * @param {object} gltf - Loaded interior_20.glb
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, gltf, maxAnisotropy = 4) {
    this.scene = scene;
    this.gltf = gltf;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'SafeHouseInterior';
    this.model = gltf.scene;

    // Proportional scale: interior_20 is ~2x architectural scale, hero is 0.455x -> 0.28 fits naturally
    this.interiorScale = 0.28;
    this.boundingBox = new THREE.Box3();
    this.floorBVH = null;
    this.obstacleBVH = null;

    // Spawn inside central open living room floor facing toward exit door
    this.spawnPoint = new THREE.Vector3(-0.35, 0.01, -0.25);
    this.spawnYaw = Math.PI / 2; // Face +X toward the doorway hall

    // Exit doorway position (flush against the right-side foyer wall)
    this.exitPosition = new THREE.Vector3(2.16, 0.0, 0.95);
    this.exitTriggerRadius = 0.9;
    this.doorMarker = null;

    // Warm indoor lights (only active when inside SafeHouse)
    this.lights = [];

    // Scratch hit struct
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };

    this.init();
  }

  init() {
    this.model.scale.setScalar(this.interiorScale);
    this.model.updateMatrixWorld(true);

    // Measure and place floor cleanly at Y = 0
    const box = new THREE.Box3().setFromObject(this.model);
    this.model.position.y = -box.min.y;
    this.model.updateMatrixWorld(true);
    this.boundingBox.setFromObject(this.model);

    const floorMeshes = [];
    const obstacleMeshes = [];

    this.model.traverse((child) => {
      child.matrixAutoUpdate = false;
      child.updateMatrix();

      if (!child.isMesh) return;

      const mesh = child;
      // Remove stray small placeholder boxes clustered at origin in interior_20.glb
      if (mesh.name.startsWith('node_0_') || mesh.name.startsWith('node_0013_') || mesh.name.startsWith('node_0014_')) {
        mesh.visible = false;
        return;
      }

      const b = new THREE.Box3().setFromObject(mesh);
      const sizeY = b.max.y - b.min.y;

      // Thin horizontal floor/rug surfaces near Y = 0..0.06 are walkable floor
      const isFloor = sizeY < 0.08 && b.max.y < 0.08 && b.min.y > -0.05;

      if (isFloor) {
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        floorMeshes.push(mesh);
      } else {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Skip ceiling plane from blocking overhead camera or upward checks unless needed
        const isCeiling = b.min.y > 1.3 && sizeY < 0.1;
        if (!isCeiling) {
          obstacleMeshes.push(mesh);
        }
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

    this.floorBVH = new SpatialBVH(floorMeshes);
    this.obstacleBVH = new SpatialBVH(obstacleMeshes);

    // Batch-merge static interior meshes by material to slash indoor draw calls (~310 -> ~65)
    this._batchStaticMeshes(floorMeshes, obstacleMeshes);

    this.group.add(this.model);
    this._setupLighting();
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

      const geo = child.geometry.clone();
      geo.applyMatrix4(child.matrixWorld);
      for (const attr of Object.keys(geo.attributes)) {
        if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
          geo.deleteAttribute(attr);
        }
      }
      bucket.geos.push(geo.index ? geo.toNonIndexed() : geo);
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
      const allUv = bucket.geos.every((g) => Boolean(g.attributes.uv));
      const allNorm = bucket.geos.every((g) => Boolean(g.attributes.normal));
      for (const g of bucket.geos) {
        if (!allUv && g.attributes.uv) g.deleteAttribute('uv');
        if (!allNorm && g.attributes.normal) g.deleteAttribute('normal');
      }
      const merged = mergeGeometries(bucket.geos, false);
      bucket.geos.forEach((g) => g.dispose());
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

  _setupLighting() {
    const hemi = new THREE.HemisphereLight(0xfff0db, 0x544535, 1.05);
    hemi.position.set(0, 2.5, 0);
    this.group.add(hemi);
    this.lights.push(hemi);

    const warmMain = new THREE.PointLight(0xffdcb2, 2.4, 11, 1.5);
    warmMain.position.set(0.2, 1.35, -0.35);
    this.group.add(warmMain);
    this.lights.push(warmMain);

    const warmLounge = new THREE.PointLight(0xffe4c2, 1.7, 9, 1.5);
    warmLounge.position.set(-1.1, 1.28, 0.55);
    this.group.add(warmLounge);
    this.lights.push(warmLounge);

    // Afternoon sunlight streaming through floor-to-ceiling loft windows with soft indoor shadows
    const windowSun = new THREE.DirectionalLight(0xeef6ff, 1.35);
    windowSun.position.set(-4.5, 2.6, 1.8);
    windowSun.castShadow = true;
    windowSun.shadow.mapSize.set(1024, 1024);
    windowSun.shadow.camera.near = 0.5;
    windowSun.shadow.camera.far = 12;
    windowSun.shadow.camera.left = -3.5;
    windowSun.shadow.camera.right = 3.5;
    windowSun.shadow.camera.top = 3.5;
    windowSun.shadow.camera.bottom = -3.5;
    windowSun.shadow.bias = -0.0004;
    windowSun.shadow.normalBias = 0.02;
    this.group.add(windowSun);
    this.lights.push(windowSun);
  }

  /**
   * Build modern architectural Exit Door flush against the foyer wall facing into the room.
   */
  _createExitDoorMarker() {
    const doorGroup = createModernDoor({
      width: 0.62,
      height: 1.14,
      isInteriorExit: true
    });
    doorGroup.position.copy(this.exitPosition);
    doorGroup.rotation.y = -Math.PI / 2; // Front (+Z) faces inward (-X) toward living area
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

  getSpawnPoint() {
    const y = this.getGroundHeight(this.spawnPoint.x, this.spawnPoint.z, 0.8);
    return new THREE.Vector3(this.spawnPoint.x, y !== null ? y : 0.01, this.spawnPoint.z);
  }

  getGroundHeight(x, z, referenceY = 0.85) {
    if (!this.floorBVH) return 0;
    const hit = this.floorBVH.raycast(x, referenceY, z, 0, -1, 0, 0, 3.0, this._hit);
    return hit ? this._hit.y : 0;
  }

  resolveHorizontalCollision(currentPos, moveDelta, radius = 0.22) {
    const moveLen = Math.hypot(moveDelta.x, moveDelta.z);
    if (moveLen < 1e-5) return moveDelta;

    if (this.obstacleBVH) {
      const dx = moveDelta.x / moveLen;
      const dz = moveDelta.z / moveLen;
      const hit = this.obstacleBVH.raycast(
        currentPos.x,
        currentPos.y + 0.42,
        currentPos.z,
        dx,
        0,
        dz,
        0,
        radius + moveLen,
        this._hit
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

    return moveDelta;
  }

  getCameraSafeDistance(origin, direction, maxDistance) {
    if (!this.obstacleBVH) return maxDistance;

    const hit = this.obstacleBVH.raycast(
      origin.x,
      origin.y,
      origin.z,
      direction.x,
      direction.y,
      direction.z,
      0.12,
      maxDistance,
      this._hit
    );

    return hit ? Math.max(0.45, this._hit.distance - 0.16) : maxDistance;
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
    if (this.obstacleBVH) {
      this.obstacleBVH.dispose();
      this.obstacleBVH = null;
    }
  }
}
