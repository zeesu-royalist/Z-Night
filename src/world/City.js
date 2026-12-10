import * as THREE from 'three';
import { SpatialBVH } from '../systems/SpatialBVH.js';
import { createModernDoor } from './DoorBuilder.js';

/**
 * City
 * Integrates the abandoned-city 3D model into the world with:
 * - Frozen static world matrices (eliminates redundant per-frame matrix updates)
 * - Dual Flat Typed-Array Spatial BVHs (O(log N) ground raycasting, collision, and camera occlusion)
 * - Preserved PBR materials/textures with anisotropic filtering
 */
export class City {
  /**
   * @param {THREE.Scene} scene
   * @param {object} gltf - Loaded city GLTF
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, gltf, maxAnisotropy = 4, autoBuildBVH = true) {
    this.scene = scene;
    this.model = gltf.scene;
    this.maxAnisotropy = maxAnisotropy;
    this._autoBuildBVH = autoBuildBVH;

    this.boundingBox = new THREE.Box3();
    this.groundBVH = null;
    this.obstacleBVH = null;
    this._groundMeshes = [];
    this._obstacleMeshes = [];
    this._coastalHeightFn = null;
    this._dynamicSurfaceFn = null;
    this._isExteriorSeaFn = null;
    this._isIslandFn = null;
    this._isExpansionFn = null;

    // Reusable hit struct (zero per-frame allocations)
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };

    // Street spawn right outside the Safe House building entrance on main E-W avenue
    this.spawnCoords = { x: -0.8, z: 3.35 };
    this.returnCoords = { x: -0.8, z: 2.16 }; // Flush against blue building facade on sidewalk
    this.returnTriggerRadius = 1.25;
    this.returnMarker = null;

    this.init();
  }

  init() {
    this.model.name = 'CityEnvironment';
    this.model.updateMatrixWorld(true);
    this.boundingBox.setFromObject(this.model);

    const groundMeshes = [];
    const obstacleMeshes = [];
    let meshCount = 0;

    this.model.traverse((child) => {
      // Freeze static city transforms to skip per-frame matrix recomputations
      child.matrixAutoUpdate = false;
      child.updateMatrix();

      if (!child.isMesh) return;

      meshCount++;
      const mesh = child;
      const name = (mesh.name + ' ' + (mesh.parent?.name || '')).toLowerCase();
      const isGround =
        name.includes('street') ||
        name.includes('road') ||
        name.includes('pavement') ||
        name.includes('sidewalk') ||
        name.includes('concrete') ||
        name.includes('curb') ||
        name.includes('parking') ||
        name.includes('yard') ||
        name.includes('ground') ||
        name.includes('asphalt');

      if (isGround) {
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        groundMeshes.push(mesh);
      } else {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        obstacleMeshes.push(mesh);
      }

      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          mat.depthWrite = true;
          if (mat.map && mat.map.anisotropy < this.maxAnisotropy) {
            mat.map.anisotropy = this.maxAnisotropy;
          }
        }
      }
    });

    // Retain base lists cleanly so adjacent Airport expansion merges into one unified BVH
    this._groundMeshes = groundMeshes;
    this._obstacleMeshes = obstacleMeshes;
    if (this._autoBuildBVH) {
      this._rebuildBVH();
    }

    this._createSafeHouseReturnMarker();
    this.scene.add(this.model);
  }

  _rebuildBVH() {
    const t0 = performance.now();
    this.groundBVH?.dispose();
    this.obstacleBVH?.dispose();
    this.groundBVH = new SpatialBVH(this._groundMeshes);
    this.obstacleBVH = new SpatialBVH(this._obstacleMeshes);
    const buildMs = (performance.now() - t0).toFixed(1);
    console.log(
      `[City] BVH rebuilt (${this._groundMeshes.length} ground, ${this._obstacleMeshes.length} obstacles) in ${buildMs}ms`
    );
  }

  /**
   * Merge adjacent static world zone meshes (e.g. Airport) into City's single BVH & bounds.
   */
  attachExternalEnvironment(extraGroundMeshes, extraObstacleMeshes, extraBounds) {
    if (extraGroundMeshes?.length) this._groundMeshes.push(...extraGroundMeshes);
    if (extraObstacleMeshes?.length) this._obstacleMeshes.push(...extraObstacleMeshes);
    if (extraBounds && !extraBounds.isEmpty()) this.boundingBox.union(extraBounds);
    this._rebuildBVH();
  }

  _createSafeHouseReturnMarker() {
    const ry = this.getGroundHeight(this.returnCoords.x, this.returnCoords.z + 0.35, 60);
    const door = createModernDoor({
      width: 0.64,
      height: 1.18,
      isInteriorExit: false
    });
    door.position.set(this.returnCoords.x, ry !== null ? ry : 5.97, this.returnCoords.z);
    door.rotation.y = 0; // Face +Z directly toward street & sidewalk
    door.traverse((n) => { n.matrixAutoUpdate = false; n.updateMatrix(); });
    this.returnMarker = door;
    this.scene.add(door);
  }

  setIslandTester(fn) {
    this._isIslandFn = fn;
  }

  isIslandPoint(x, z) {
    return Boolean(this._isIslandFn && this._isIslandFn(x, z));
  }

  setExpansionTester(fn) {
    this._isExpansionFn = fn;
  }

  /**
   * Returns expansion subzone key ('industrial' | 'speedway') or null.
   */
  getExpansionZone(x, z) {
    return this._isExpansionFn ? this._isExpansionFn(x, z) : null;
  }

  isExpansionPoint(x, z) {
    return Boolean(this._isExpansionFn && this._isExpansionFn(x, z));
  }

  setActive(active) {
    this.model.visible = active;
    if (this.returnMarker) this.returnMarker.visible = active;
  }

  isNearSafeHouseReturn(heroPos) {
    const dx = heroPos.x - this.returnCoords.x;
    const dz = heroPos.z - this.returnCoords.z;
    return dx * dx + dz * dz <= this.returnTriggerRadius * this.returnTriggerRadius;
  }

  /**
   * Register an O(1) external coastal height sampler (avoids rebuilding full SpatialBVH).
   * @param {(x:number, z:number) => number|null} fn
   */
  setCoastalHeightSampler(fn) {
    this._coastalHeightFn = typeof fn === 'function' ? fn : null;
  }

  /**
   * Register an O(1) exterior ocean tester so narrow <2m road cracks bridge cleanly instead of returning null.
   * @param {(x:number, z:number) => boolean} fn
   */
  setExteriorSeaTester(fn) {
    this._isExteriorSeaFn = typeof fn === 'function' ? fn : null;
  }

  /**
   * Register an O(1) dynamic surface sampler (e.g. walkable ship decks & stairs).
   * @param {(x:number, z:number, refY:number) => number|null} fn
   */
  setDynamicSurfaceSampler(fn) {
    this._dynamicSurfaceFn = typeof fn === 'function' ? fn : null;
  }

  /**
   * O(log N) BVH raycast down to find ground elevation at (x, z).
   * Falls back seamlessly to O(1) coastal/hole heightfield, dynamic decks, and micro-bridges.
   * @param {number} x
   * @param {number} z
   * @param {number} [referenceY=58]
   * @returns {number|null}
   */
  /**
   * Sample top-most walkable horizontal rooftop surface (ny >= 0.72) from obstacleBVH,
   * skipping up to two thin vertical obstructions (parapets/antennas) along the downward ray.
   * @private
   */
  _sampleRooftopY(x, z, referenceY) {
    if (!this.obstacleBVH) return null;
    let cursorY = referenceY;
    for (let i = 0; i < 3; i++) {
      if (!this.obstacleBVH.raycast(x, cursorY, z, 0, -1, 0, 0, 120, this._hit)) return null;
      if (this._hit.ny >= 0.72) return this._hit.y;
      cursorY = this._hit.y - 0.06;
    }
    return null;
  }

  /**
   * Sample surface height beneath (x, z) from referenceY downward.
   * Pass includeRooftops=true for hero locomotion and aircraft landing so building roofs act as solid ground.
   * @param {number} x
   * @param {number} z
   * @param {number} [referenceY=58]
   * @param {boolean} [includeRooftops=false]
   * @returns {number|null}
   */
  getGroundHeight(x, z, referenceY = 58, includeRooftops = false) {
    let bvhY = null;
    if (this.groundBVH) {
      const hit = this.groundBVH.raycast(x, referenceY, z, 0, -1, 0, 0, 120, this._hit);
      if (hit) bvhY = this._hit.y;
    }
    if (includeRooftops) {
      const roofY = this._sampleRooftopY(x, z, referenceY);
      if (roofY !== null && (bvhY === null || roofY > bvhY)) {
        bvhY = roofY;
      }
    }
    if (this._coastalHeightFn) {
      const coastY = this._coastalHeightFn(x, z);
      if (coastY !== null && coastY <= referenceY + 0.95 && (bvhY === null || coastY > bvhY)) {
        bvhY = coastY;
      }
    }
    if (this._dynamicSurfaceFn) {
      const dynY = this._dynamicSurfaceFn(x, z, referenceY);
      if (dynY !== null && dynY <= referenceY + 0.15 && (bvhY === null || dynY > bvhY)) {
        return dynY;
      }
    }
    if (bvhY === null && this.groundBVH && this._isExteriorSeaFn && !this._isExteriorSeaFn(x, z)) {
      const radii = [1.45, 2.75];
      for (let r = 0; r < radii.length; r++) {
        const d = radii[r];
        let sum = 0;
        let cnt = 0;
        const offsX = [d, -d, 0, 0, d, -d, d, -d];
        const offsZ = [0, 0, d, -d, d, d, -d, -d];
        for (let i = 0; i < 8; i++) {
          if (this.groundBVH.raycast(x + offsX[i], referenceY, z + offsZ[i], 0, -1, 0, 0, 120, this._hit)) {
            sum += this._hit.y;
            cnt++;
          }
        }
        if (cnt > 0) return sum / cnt;
      }
    }
    return bvhY;
  }

  /**
   * Sample rooftop-aware support height across a gear/skid/foot radius so aircraft
   * and hero stay supported cleanly over narrow roof seams or skylights without snapping up side obstacles.
   * @param {number} x
   * @param {number} z
   * @param {number} radius
   * @param {number} referenceY
   * @param {number|null} [currentY=null]
   * @returns {number|null}
   */
  getSupportHeight(x, z, radius, referenceY, currentY = null) {
    const centerY = this.getGroundHeight(x, z, referenceY, true);
    if (radius <= 0 || (currentY !== null && centerY !== null && centerY >= currentY - 1.25)) {
      return centerY;
    }
    const maxAllowedY = currentY !== null ? currentY + 0.35 : referenceY;
    let bestY = centerY;
    const offsX = [radius, -radius, 0, 0];
    const offsZ = [0, 0, radius, -radius];
    for (let i = 0; i < 4; i++) {
      const py = this.getGroundHeight(x + offsX[i], z + offsZ[i], maxAllowedY, true);
      if (py !== null && (bestY === null || py > bestY)) {
        bestY = py;
      }
    }
    return bestY;
  }

  /**
   * Pick a clear exit position on either side of an aircraft that stays on the same rooftop/ground level.
   * @returns {{ x: number, y: number, z: number }}
   */
  resolveAircraftExitPoint(cx, cy, cz, yaw, sideOffset, spotClearFn, actorRadius = 0.35) {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const candidates = [
      [cx + cosY * sideOffset, cz - sinY * sideOffset],
      [cx - cosY * sideOffset, cz + sinY * sideOffset],
      [cx, cz]
    ];
    let fallback = null;
    for (let i = 0; i < candidates.length; i++) {
      const [ex, ez] = candidates[i];
      if (!spotClearFn(ex, cy, ez, actorRadius)) continue;
      const ey = this.getGroundHeight(ex, ez, cy + 1.5, true) ?? cy;
      if (Math.abs(ey - cy) <= 1.5) return { x: ex, y: ey, z: ez };
      if (!fallback) fallback = { x: ex, y: ey, z: ez };
    }
    return fallback ?? { x: cx, y: cy, z: cz };
  }

  /**
   * Get verified open-street spawn coordinates.
   * @returns {THREE.Vector3}
   */
  getStreetSpawnPoint() {
    const groundY = this.getGroundHeight(this.spawnCoords.x, this.spawnCoords.z, 60);
    return new THREE.Vector3(
      this.spawnCoords.x,
      groundY !== null ? groundY : 6.18,
      this.spawnCoords.z
    );
  }

  /**
   * O(log N) BVH waist-height raycast wall-sliding collision.
   * @param {THREE.Vector3} currentPos
   * @param {THREE.Vector3} moveDelta
   * @param {number} [radius=0.42]
   * @returns {THREE.Vector3}
   */
  resolveHorizontalCollision(currentPos, moveDelta, radius = 0.22) {
    const moveLen = Math.hypot(moveDelta.x, moveDelta.z);
    if (moveLen < 1e-5) return moveDelta;

    if (this.obstacleBVH) {
      const sideOffset = Math.max(0.14, radius * 0.65);
      const probeHeights = [0.24, 0.45, 0.65, 0.95];
      for (let pass = 0; pass < 2; pass++) {
        const curLen = Math.hypot(moveDelta.x, moveDelta.z);
        if (curLen < 1e-5) break;
        const dx = moveDelta.x / curLen;
        const dz = moveDelta.z / curLen;
        const px = -dz * sideOffset;
        const pz = dx * sideOffset;
        const maxProbe = radius + curLen;

        let bestDist = Infinity;
        let bestNx = 0;
        let bestNz = 0;
        const origins = [0, 1, -1];

        for (let oi = 0; oi < origins.length; oi++) {
          const ox = currentPos.x + px * origins[oi];
          const oz = currentPos.z + pz * origins[oi];
          for (let hi = 0; hi < probeHeights.length; hi++) {
            const hit = this.obstacleBVH.raycast(
              ox,
              currentPos.y + probeHeights[hi],
              oz,
              dx,
              0,
              dz,
              0,
              maxProbe,
              this._hit
            );
            if (hit && this._hit.distance < bestDist) {
              bestDist = this._hit.distance;
              bestNx = this._hit.nx;
              bestNz = this._hit.nz;
            }
          }
        }

        if (bestDist < Infinity) {
          const nLen = Math.hypot(bestNx, bestNz);
          if (nLen > 1e-5) {
            bestNx /= nLen;
            bestNz /= nLen;
            // Ensure wall normal always faces BACK toward mover (blocks single-sided & DoubleSide backfaces alike)
            if (bestNx * dx + bestNz * dz > 0) {
              bestNx = -bestNx;
              bestNz = -bestNz;
            }
            if (bestDist < radius - 0.01) {
              const push = Math.min(0.08, radius - bestDist);
              currentPos.x += bestNx * push;
              currentPos.z += bestNz * push;
            }
            const dot = moveDelta.x * bestNx + moveDelta.z * bestNz;
            if (dot < 0) {
              moveDelta.x -= bestNx * dot;
              moveDelta.z -= bestNz * dot;
            }
          } else {
            moveDelta.set(0, 0, 0);
            break;
          }
        } else {
          break;
        }
      }
    }

    // Steep-terrain anti-tunnel guard: block stepping horizontally underneath a rising hill/cliff wall
    if (this.groundBVH) {
      const remLen = Math.hypot(moveDelta.x, moveDelta.z);
      if (remLen > 1e-5) {
        const dirX = moveDelta.x / remLen;
        const dirZ = moveDelta.z / remLen;
        const probeFwd = Math.max(remLen, radius * 0.72);
        const noseX = currentPos.x + dirX * probeFwd;
        const noseZ = currentPos.z + dirZ * probeFwd;
        const hasSkyHit = this.groundBVH.raycast(noseX, 60, noseZ, 0, -1, 0, 0, 120, this._hit);
        if (hasSkyHit && this._hit.y > currentPos.y + 1.05) {
          const skyY = this._hit.y;
          const canStep = this.groundBVH.raycast(noseX, currentPos.y + 1.05, noseZ, 0, -1, 0, 0, 120, this._hit);
          if (!canStep || skyY - this._hit.y > 1.05) {
            const slideX = this.groundBVH.raycast(currentPos.x + dirX * probeFwd, 60, currentPos.z, 0, -1, 0, 0, 120, this._hit)
              ? this._hit.y
              : currentPos.y;
            const slideZ = this.groundBVH.raycast(currentPos.x, 60, currentPos.z + dirZ * probeFwd, 0, -1, 0, 0, 120, this._hit)
              ? this._hit.y
              : currentPos.y;
            if (slideX > currentPos.y + 1.05) moveDelta.x = 0;
            if (slideZ > currentPos.y + 1.05) moveDelta.z = 0;
          }
        }
      }
    }

    // Clamp within outer city boundaries
    const nextX = currentPos.x + moveDelta.x;
    const nextZ = currentPos.z + moveDelta.z;
    if (nextX < this.boundingBox.min.x + 4 || nextX > this.boundingBox.max.x - 4) {
      moveDelta.x = 0;
    }
    if (nextZ < this.boundingBox.min.z + 4 || nextZ > this.boundingBox.max.z - 4) {
      moveDelta.z = 0;
    }

    return moveDelta;
  }

  /**
   * O(log N) BVH camera occlusion check between pivot and desired camera position.
   * @param {THREE.Vector3} origin
   * @param {THREE.Vector3} direction
   * @param {number} maxDistance
   * @returns {number}
   */
  getCameraSafeDistance(origin, direction, maxDistance) {
    if (!this.obstacleBVH) return maxDistance;

    const hit = this.obstacleBVH.raycast(
      origin.x,
      origin.y,
      origin.z,
      direction.x,
      direction.y,
      direction.z,
      0.15,
      maxDistance,
      this._hit
    );

    return hit ? Math.max(0.5, this._hit.distance - 0.22) : maxDistance;
  }

  /**
   * Dispose BVHs and scene attachment.
   */
  dispose() {
    this.scene.remove(this.model);
    if (this.groundBVH) {
      this.groundBVH.dispose();
      this.groundBVH = null;
    }
    if (this.obstacleBVH) {
      this.obstacleBVH.dispose();
      this.obstacleBVH = null;
    }
  }
}
