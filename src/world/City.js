import * as THREE from 'three';
import { SpatialBVH } from '../systems/SpatialBVH.js';
import { buildSpatialChunksAsync } from '../systems/AssetLoader.js';
import { createModernDoor } from './DoorBuilder.js';

const CARDINAL_X = [1, -1, 0, 0];
const CARDINAL_Z = [0, 0, 1, -1];
const ORIGINS_3 = [0, 1, -1];
const PROBE_HEIGHTS = [0.24, 0.45, 0.65, 0.95];
const GUARD_HEIGHTS = [0.30, 0.72, 1.05];
// Indices 0..3 form 4 unique 45-deg axes (0/45/90/135 deg); 0..7 form the full 8-direction ring
const RING8_X = [1, 0.70710678, 0, -0.70710678, -1, -0.70710678, 0, 0.70710678];
const RING8_Z = [0, 0.70710678, 1, 0.70710678, 0, -0.70710678, -1, -0.70710678];
const ROAD_SCAN_RADII = [0, 3, 6, 11, 18, 28, 42];
const FALLBACK_RADII = [1.45, 2.75];
const FALLBACK_OFFS_X = [1, -1, 0, 0, 1, -1, 1, -1];
const FALLBACK_OFFS_Z = [0, 0, 1, -1, 1, 1, -1, -1];
const SUPPORT_OFFS_X = [1, -1, 0, 0];
const SUPPORT_OFFS_Z = [0, 0, 1, -1];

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
    this._chunkGroups = [];
    this._chunkDisposables = [];
    this._coastalHeightFn = null;
    this._dynamicSurfaceFn = null;
    this._isExteriorSeaFn = null;
    this._isIslandFn = null;
    this._isExpansionFn = null;
    this._mapSystem = null;

    // Reusable hit struct & scratch vectors (zero per-frame allocations)
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._roadSpot = { x: 0, y: 0, z: 0 };
    this._pushDelta = new THREE.Vector3();
    this._stepResult = { wallBlocked: false, vehiclePushed: false };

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
    const tunedMats = new Set();
    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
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

      if (name.includes('underlaygapseal')) {
        mesh.castShadow = false;
        mesh.receiveShadow = true;
      } else if (isGround) {
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        groundMeshes.push(mesh);
      } else {
        mesh.castShadow = !isMobile;
        mesh.receiveShadow = !(isMobile && (name.includes('birch') || name.includes('tree')));
        obstacleMeshes.push(mesh);
      }

      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat || tunedMats.has(mat)) continue;
          tunedMats.add(mat);
          mat.depthWrite = true;
          if (mat.map) {
            if (mat.map.anisotropy < this.maxAnisotropy) {
              mat.map.anisotropy = this.maxAnisotropy;
            }
            mat.map.minFilter = THREE.LinearMipmapLinearFilter;
            mat.map.magFilter = THREE.LinearFilter;
          }
          if (mat.normalMap || mat.roughnessMap || name.includes('underlaygapseal')) continue;

          if (name.includes('street') || name.includes('road') || name.includes('asphalt')) {
            mat.roughness = 0.72;
            mat.metalness = 0.04;
            mat.envMapIntensity = 0.52;
          } else if (name.includes('parking')) {
            mat.roughness = 0.78;
            mat.metalness = 0.02;
            mat.envMapIntensity = 0.45;
          } else if (name.includes('pavement') || name.includes('sidewalk') || name.includes('curb') || name.includes('concrete')) {
            mat.roughness = 0.86;
            mat.metalness = 0.0;
            mat.envMapIntensity = 0.42;
          } else if (name.includes('yard') || name.includes('birch') || name.includes('tree')) {
            mat.roughness = 0.92;
            mat.metalness = 0.0;
            mat.envMapIntensity = 0.34;
          } else if (name.includes('flatroof') || name.includes('roofplane')) {
            mat.roughness = 0.82;
            mat.metalness = 0.02;
            mat.envMapIntensity = 0.48;
          } else if (name.includes('facade')) {
            mat.roughness = 0.66;
            mat.metalness = 0.04;
            mat.envMapIntensity = 0.58;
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

  async rebuildBVHAsync(yieldFn) {
    const t0 = performance.now();
    this.groundBVH?.dispose();
    this.obstacleBVH?.dispose();
    this.groundBVH = await SpatialBVH.createAsync(this._groundMeshes, 12, yieldFn);
    if (yieldFn) await yieldFn();
    this.obstacleBVH = await SpatialBVH.createAsync(this._obstacleMeshes, 12, yieldFn);
    const buildMs = (performance.now() - t0).toFixed(1);
    console.log(
      `[City] BVH rebuilt (${this._groundMeshes.length} ground, ${this._obstacleMeshes.length} obstacles) in ${buildMs}ms`
    );
  }

  async optimizeRenderChunksAsync(yieldFn = null, chunkSize = 128) {
    if (this._chunkGroups.length) return;
    const entries = [];
    const oldMeshes = [];

    this.model.updateMatrixWorld(true);
    this.model.traverse((child) => {
      if (!child.isMesh || !child.visible || !child.geometry || Array.isArray(child.material) || !child.material) return;
      entries.push({
        geo: child.geometry,
        mat: child.material,
        castShadow: child.castShadow,
        receiveShadow: child.receiveShadow,
        matrixWorld: child.matrixWorld
      });
      oldMeshes.push(child);
    });

    if (entries.length < 16) return;
    const { chunks, disposables } = await buildSpatialChunksAsync(entries, {
      chunkSize,
      minSplitTris: 900,
      yieldFn
    });

    for (let i = 0; i < oldMeshes.length; i++) {
      oldMeshes[i].parent?.remove(oldMeshes[i]);
      oldMeshes[i].geometry?.dispose?.();
    }
    this.model.clear();
    for (let i = 0; i < chunks.length; i++) {
      this.model.add(chunks[i].group);
    }
    this._chunkGroups = chunks;
    this._chunkDisposables = disposables;
    console.log(`[City] Spatial chunked ${oldMeshes.length} meshes -> ${chunks.length} frustum cells.`);
  }

  updateVisibility(focusPos, maxDist = 320) {
    if (!focusPos || !this._chunkGroups.length) return;
    for (let i = 0; i < this._chunkGroups.length; i++) {
      const c = this._chunkGroups[i];
      const dx = focusPos.x - c.cx;
      const dz = focusPos.z - c.cz;
      const r = maxDist + c.radius;
      c.group.visible = dx * dx + dz * dz <= r * r;
    }
  }

  /**
   * Merge adjacent static world zone meshes (e.g. Airport) into City's single BVH & bounds.
   */
  attachExternalEnvironment(extraGroundMeshes, extraObstacleMeshes, extraBounds, rebuildNow = true) {
    if (extraGroundMeshes?.length) this._groundMeshes.push(...extraGroundMeshes);
    if (extraObstacleMeshes?.length) this._obstacleMeshes.push(...extraObstacleMeshes);
    if (extraBounds && !extraBounds.isEmpty()) this.boundingBox.union(extraBounds);
    if (rebuildNow) this._rebuildBVH();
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

  setRoadQuery(mapSystem) {
    this._mapSystem = mapSystem || null;
  }

  /**
   * Returns expansion subzone key ('industrial' | 'lakeside') or null.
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
    if (active) {
      for (let i = 0; i < this._chunkGroups.length; i++) {
        this._chunkGroups[i].group.visible = true;
      }
    }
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
      for (let r = 0; r < FALLBACK_RADII.length; r++) {
        const d = FALLBACK_RADII[r];
        let sum = 0;
        let cnt = 0;
        for (let i = 0; i < 8; i++) {
          if (this.groundBVH.raycast(x + FALLBACK_OFFS_X[i] * d, referenceY, z + FALLBACK_OFFS_Z[i] * d, 0, -1, 0, 0, 120, this._hit)) {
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
    if (radius <= 0 || (currentY !== null && centerY !== null && centerY >= currentY - 0.35)) {
      return centerY;
    }
    const maxAllowedY = currentY !== null ? currentY + 0.35 : referenceY;
    let bestY = centerY;
    for (let i = 0; i < 4; i++) {
      const py = this.getGroundHeight(x + SUPPORT_OFFS_X[i] * radius, z + SUPPORT_OFFS_Z[i] * radius, maxAllowedY, true);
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
    if (this.getExpansionZone(currentPos.x, currentPos.z) === 'persian') radius = Math.min(radius, 0.44);
    const moveLen = Math.hypot(moveDelta.x, moveDelta.z);
    if (moveLen < 1e-5) return moveDelta;

    if (this.obstacleBVH) {
      const sideOffset = Math.max(0.14, radius * 0.65);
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

        for (let oi = 0; oi < 3; oi++) {
          const ox = currentPos.x + px * ORIGINS_3[oi];
          const oz = currentPos.z + pz * ORIGINS_3[oi];
          for (let hi = 0; hi < 4; hi++) {
            const hit = this.obstacleBVH.raycast(
              ox,
              currentPos.y + PROBE_HEIGHTS[hi],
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
   * Anti-tunneling segment check + 4-way radial wall buffer & interior-roof lock.
   * Ensures fast speed or parked-car pinches never push a mover across exterior building walls.
   * @private
   */
  _guardWallCrossing(prevX, prevZ, pos, radius, wasOpenSky, thorough = true) {
    if (!this.obstacleBVH) return false;
    let blocked = false;
    const minBuf = Math.max(0.28, radius * 0.56);

    // 1. Continuous segment check along prev -> pos (full wings only when fast/pinched, lean center otherwise)
    const dx = pos.x - prevX;
    const dz = pos.z - prevZ;
    const segLen = Math.hypot(dx, dz);
    if (segLen > 1e-4) {
      const dirX = dx / segLen;
      const dirZ = dz / segLen;
      const wing = thorough ? Math.min(0.24, radius * 0.42) : 0;
      const px = -dirZ * wing;
      const pz = dirX * wing;
      const probeLen = segLen + minBuf;
      let earliest = Infinity;
      const oMin = thorough ? -1 : 0;
      const oMax = thorough ? 1 : 0;
      const hCount = thorough ? 3 : 2;
      for (let oi = oMin; oi <= oMax; oi++) {
        const ox = prevX + px * oi;
        const oz = prevZ + pz * oi;
        for (let hi = 0; hi < hCount; hi++) {
          if (this.obstacleBVH.raycast(ox, pos.y + GUARD_HEIGHTS[hi], oz, dirX, 0, dirZ, 0, probeLen, this._hit)) {
            if (this._hit.distance < earliest) earliest = this._hit.distance;
          }
        }
      }
      if (earliest < probeLen) {
        const safe = Math.max(0, earliest - minBuf);
        pos.x = safe < 0.02 ? prevX : prevX + dirX * safe;
        pos.z = safe < 0.02 ? prevZ : prevZ + dirZ * safe;
        blocked = true;
      }
    }

    // 2. 4-way radial skin depenetration at bumper height
    const py = pos.y + 0.50;
    for (let i = 0; i < 4; i++) {
      if (this.obstacleBVH.raycast(pos.x, py, pos.z, CARDINAL_X[i], 0, CARDINAL_Z[i], 0, minBuf, this._hit)) {
        const push = Math.min(0.30, minBuf - this._hit.distance);
        if (push > 1e-4) {
          pos.x -= CARDINAL_X[i] * push;
          pos.z -= CARDINAL_Z[i] * push;
          blocked = true;
        }
      }
    }

    // 3. Reject crossing from open street under a building roof (<3.2m)
    if (wasOpenSky && this.obstacleBVH.raycast(pos.x, pos.y + 0.35, pos.z, 0, 1, 0, 0, 3.2, this._hit)) {
      pos.x = prevX;
      pos.z = prevZ;
      return true;
    }
    return blocked;
  }

  /**
   * Coupled wall-sliding + wall-constrained vehicle push solver with swept anti-tunneling.
   */
  resolveConstrainedStep(pos, moveDelta, radius, collectVehiclePushFn = null, boundsClampFn = null) {
    const res = this._stepResult;
    res.wallBlocked = false;
    res.vehiclePushed = false;

    const inPersian = this.getExpansionZone(pos.x, pos.z) === 'persian';
    if (inPersian) radius = Math.min(radius, 0.44);
    const prevX = pos.x;
    const prevZ = pos.z;
    const wasOpenSky = !inPersian && (!this.obstacleBVH || !this.obstacleBVH.raycast(prevX, pos.y + 0.35, prevZ, 0, 1, 0, 0, 3.2, this._hit));

    // 1. Sub-step fast motion (> 0.65 * radius) so high speed never jumps past walls
    const reqLen = Math.hypot(moveDelta.x, moveDelta.z);
    let fastSteps = 1;
    if (reqLen > 1e-5) {
      fastSteps = reqLen > Math.max(0.26, radius * 0.65) ? 2 : 1;
      const inv = 1 / fastSteps;
      const stepX = moveDelta.x * inv;
      const stepZ = moveDelta.z * inv;
      for (let s = 0; s < fastSteps; s++) {
        moveDelta.set(stepX, 0, stepZ);
        this.resolveHorizontalCollision(pos, moveDelta, radius);
        if (Math.hypot(moveDelta.x, moveDelta.z) < reqLen * inv * 0.45) res.wallBlocked = true;
        pos.x += moveDelta.x;
        pos.z += moveDelta.z;
      }
    }
    if (boundsClampFn) boundsClampFn(pos);

    // 2. Coupled parked car/bike separation constrained against walls BEFORE applying (up to 2 iterations when squeezed)
    if (collectVehiclePushFn) {
      const maxPush = Math.max(0.35, radius * 0.85);
      for (let iter = 0; iter < 2; iter++) {
        this._pushDelta.set(0, 0, 0);
        collectVehiclePushFn(pos, this._pushDelta);
        const pLen = Math.hypot(this._pushDelta.x, this._pushDelta.z);
        if (pLen < 1e-4) break;
        res.vehiclePushed = true;
        if (pLen > maxPush) {
          const k = maxPush / pLen;
          this._pushDelta.x *= k;
          this._pushDelta.z *= k;
        }
        this.resolveHorizontalCollision(pos, this._pushDelta, radius);
        pos.x += this._pushDelta.x;
        pos.z += this._pushDelta.z;
        if (boundsClampFn) boundsClampFn(pos);
      }
    }

    if (this._guardWallCrossing(prevX, prevZ, pos, radius, wasOpenSky, fastSteps > 1 || res.vehiclePushed || res.wallBlocked)) {
      res.wallBlocked = true;
    }
    return res;
  }

  /**
   * Pick a clear ground exit point around a car/bike (driver -> passenger -> front -> rear -> open road).
   */
  resolveGroundExitPoint(cx, cy, cz, yaw, sideOffset, endOffset, isSpotClearFn, oceanSystem = null) {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const pts = [
      cx + cosY * sideOffset, cz - sinY * sideOffset,
      cx - cosY * sideOffset, cz + sinY * sideOffset,
      cx + sinY * endOffset,  cz + cosY * endOffset,
      cx - sinY * endOffset,  cz - cosY * endOffset
    ];
    for (let i = 0; i < 8; i += 2) {
      if (isSpotClearFn(pts[i], cy, pts[i + 1], 0.34)) return { x: pts[i], z: pts[i + 1] };
    }
    return this.findNearestOpenRoad(cx, cy, cz, 0.55, oceanSystem);
  }

  /**
   * Verify (x, y, z) has open sky overhead and no nearby building/obstacle walls within clearRadius.
   */
  isOpenExteriorSpot(x, y, z, clearRadius = 1.0, oceanSystem = null) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    if (x < this.boundingBox.min.x + 5 || x > this.boundingBox.max.x - 5 ||
        z < this.boundingBox.min.z + 5 || z > this.boundingBox.max.z - 5) {
      return false;
    }
    if (oceanSystem?.mesh?.visible && oceanSystem.isExteriorSeaPoint(x, z)) return false;
    if (!this.obstacleBVH) return true;
    if (this.obstacleBVH.raycast(x, 80, z, 0, -1, 0, 0, Math.max(1, 80 - (y + 0.14)), this._hit)) return false;

    const py = y + 0.45;
    for (let i = 0; i < 8; i++) {
      if (this.obstacleBVH.raycast(x, py, z, RING8_X[i], 0, RING8_Z[i], 0, clearRadius, this._hit)) return false;
    }
    return true;
  }

  /** Coarse 1m ray-step + 0.5m midpoint bisect to find nearest curb/wall/drop edge. */
  _measureRoadEdge(ox, oy, oz, dx, dz, maxD = 18.0, oceanSystem = null) {
    let wallD = maxD;
    if (this.obstacleBVH?.raycast(ox, oy + 0.45, oz, dx, 0, dz, 0, maxD, this._hit)) {
      wallD = Math.min(wallD, this._hit.distance);
    }
    const sea = Boolean(oceanSystem?.mesh?.visible);
    const isEdge = (d) => {
      const px = ox + dx * d, pz = oz + dz * d;
      if (sea && oceanSystem.isExteriorSeaPoint(px, pz)) return true;
      return Boolean(this.groundBVH && (!this.groundBVH.raycast(px, oy + 1.5, pz, 0, -1, 0, 0, 4.0, this._hit) || Math.abs(this._hit.y - oy) > 0.065));
    };
    for (let d = 1.0; d <= wallD; d += 1.0) {
      if (isEdge(d)) return isEdge(d - 0.5) ? d - 0.75 : d - 0.25;
    }
    return wallD;
  }

  /** Step off any sidewalk lip, center across narrowest bounded axis, and clear parked cars along tangent. */
  _snapToRoadCenter(spot, clearRadius, seaLevel, oceanSystem, isVehicleClearFn) {
    let { x: cx, y: cy, z: cz } = spot;
    const ms = this._mapSystem;
    if (ms) {
      for (let d = 1.6; d <= 3.2; d += 1.6) {
        for (let i = 0; i < 8; i++) {
          const sx = cx + RING8_X[i] * d, sz = cz + RING8_Z[i] * d;
          if (!ms.getRoadDepthAt(sx, sz)) continue;
          const sy = this.getGroundHeight(sx, sz, cy + 0.5, false);
          if (sy !== null && sy >= seaLevel + 0.12 && sy <= cy - 0.06 && sy >= cy - 0.40 &&
              this.isOpenExteriorSpot(sx, sy, sz, clearRadius * 0.85, oceanSystem)) {
            cx = sx; cy = sy; cz = sz; d = 99; break;
          }
        }
      }
    }

    let tangX = 1, tangZ = 0, bestSpan = Infinity, bestDx = 0, bestDz = 0, bestShift = 0;
    const minW = Math.max(1.8, clearRadius * 1.6);
    for (let k = 0; k < 4; k++) {
      const dx = RING8_X[k], dz = RING8_Z[k];
      const dPos = this._measureRoadEdge(cx, cy, cz, dx, dz, 18.0, oceanSystem);
      const dNeg = this._measureRoadEdge(cx, cy, cz, -dx, -dz, 18.0, oceanSystem);
      const span = dPos + dNeg;
      if (dPos < 17.5 && dNeg < 17.5 && span >= minW && span < bestSpan) {
        bestSpan = span; bestDx = dx; bestDz = dz; bestShift = (dPos - dNeg) * 0.5;
      }
    }
    if (bestSpan < Infinity) {
      tangX = -bestDz; tangZ = bestDx;
      if (Math.abs(bestShift) > 0.08) {
        const nx = cx + bestDx * bestShift, nz = cz + bestDz * bestShift;
        const ny = this.getGroundHeight(nx, nz, cy + 1.5, false);
        if (ny !== null && ny >= seaLevel + 0.08 && Math.abs(ny - cy) <= 0.14 &&
            this.isOpenExteriorSpot(nx, ny, nz, clearRadius, oceanSystem)) {
          cx = nx; cy = ny; cz = nz;
        }
      }
    }

    if (!isVehicleClearFn || isVehicleClearFn(cx, cy, cz)) {
      spot.x = cx; spot.y = cy; spot.z = cz;
      return spot;
    }
    for (let i = 0; i < 10; i++) {
      const off = ((i & 1) ? -2.2 : 2.2) * ((i >> 1) + 1);
      const tx = cx + tangX * off, tz = cz + tangZ * off;
      const ty = this.getGroundHeight(tx, tz, cy + 1.5, false);
      if (ty !== null && ty >= seaLevel + 0.08 && Math.abs(ty - cy) <= 0.45 &&
          (!ms || ms.getRoadDepthAt(tx, tz) > 0) &&
          this.isOpenExteriorSpot(tx, ty, tz, clearRadius, oceanSystem) && isVehicleClearFn(tx, ty, tz)) {
        spot.x = tx; spot.y = ty; spot.z = tz;
        return spot;
      }
    }
    return null;
  }

  /** Find the exact center of the nearest real road from (originX, originY, originZ). */
  findNearestRoadCenter(originX, originY, originZ, clearRadius = 1.25, oceanSystem = null, isVehicleClearFn = null) {
    if (this._mapSystem?._roadGrid) {
      const seaLevel = oceanSystem?.mesh?.visible ? oceanSystem.seaLevel : -999;
      for (let pass = 0; pass < 2; pass++) {
        const maxDy = pass === 0 ? 18 : Infinity;
        const reqClear = pass === 0 ? Math.max(clearRadius, 1.35) : clearRadius;
        const cand = this._mapSystem.findNearestRoadPoint(originX, originZ, (wx, wz) => {
          const gy = this.getGroundHeight(wx, wz, 60, false);
          return (gy !== null && gy >= seaLevel + 0.08 && Math.abs(gy - originY) <= maxDy &&
            this.isOpenExteriorSpot(wx, gy, wz, reqClear, oceanSystem)) ? gy : null;
        }, this._roadSpot);
        if (cand) {
          const centered = this._snapToRoadCenter(cand, clearRadius, seaLevel, oceanSystem, isVehicleClearFn);
          if (centered) return centered;
          if (!isVehicleClearFn || isVehicleClearFn(cand.x, cand.y, cand.z)) return cand;
        }
      }
    }
    return this.findNearestOpenRoad(originX, originY, originZ, clearRadius, oceanSystem, isVehicleClearFn);
  }

  /**
   * Find the nearest guaranteed open road position around (originX, originY, originZ).
   */
  findNearestOpenRoad(originX, originY, originZ, clearRadius = 1.25, oceanSystem = null, isVehicleClearFn = null) {
    const seaLevel = oceanSystem?.mesh?.visible ? oceanSystem.seaLevel : -999;
    const angles = 12;
    for (let pIdx = 0; pIdx < 2; pIdx++) {
      const reqWallClear = pIdx === 0 ? Math.max(clearRadius, 2.35) : clearRadius;
      for (let rIdx = 0; rIdx < ROAD_SCAN_RADII.length; rIdx++) {
        const r = ROAD_SCAN_RADII[rIdx];
        for (let aIdx = 0; aIdx < angles; aIdx++) {
          if (r === 0 && aIdx > 0) break;
          const ang = (aIdx / angles) * Math.PI * 2;
          const tx = originX + Math.cos(ang) * r;
          const tz = originZ + Math.sin(ang) * r;
          const gy = this.getGroundHeight(tx, tz, 60, false);
          if (gy === null || gy < seaLevel + 0.08 || Math.abs(gy - originY) > 18) continue;
          if (!this.isOpenExteriorSpot(tx, gy, tz, reqWallClear, oceanSystem)) continue;
          if (isVehicleClearFn && !isVehicleClearFn(tx, gy, tz)) continue;
          return { x: tx, y: gy, z: tz };
        }
      }
    }
    const street = this.getStreetSpawnPoint();
    return { x: street.x, y: street.y, z: street.z };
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
    if (this.returnMarker) this.scene.remove(this.returnMarker);
    for (let i = 0; i < this._chunkDisposables.length; i++) {
      this._chunkDisposables[i]?.dispose?.();
    }
    this._chunkDisposables.length = 0;
    this._chunkGroups.length = 0;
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

/**
 * Push a circle (px, pz, rad) cleanly out of a 2D Oriented Bounding Box (bx, bz, bYaw, bHw, bHl).
 * Zero allocations; eliminates giant circular side-forcefields on narrow car/bike doors.
 */
export function resolveCircleVsBox(pos, rad, bx, bz, bYaw, bHw, bHl, outDelta = null) {
  const dx = pos.x - bx;
  const dz = pos.z - bz;
  const maxR = bHw + bHl + rad;
  if (dx * dx + dz * dz >= maxR * maxR) return;

  const sinY = Math.sin(bYaw);
  const cosY = Math.cos(bYaw);
  const lat = dx * cosY - dz * sinY;
  const fwd = dx * sinY + dz * cosY;
  const cLat = Math.max(-bHw, Math.min(bHw, lat));
  const cFwd = Math.max(-bHl, Math.min(bHl, fwd));
  const nLat = lat - cLat;
  const nFwd = fwd - cFwd;
  const dSq = nLat * nLat + nFwd * nFwd;
  if (dSq >= rad * rad) return;

  let lpx = 0;
  let lpz = 0;
  if (dSq > 1e-8) {
    const d = Math.sqrt(dSq);
    const push = rad - d;
    lpx = (nLat / d) * push;
    lpz = (nFwd / d) * push;
  } else {
    const penLat = bHw - Math.abs(lat);
    const penFwd = bHl - Math.abs(fwd);
    if (penLat <= penFwd) lpx = (lat >= 0 ? 1 : -1) * (penLat + rad);
    else lpz = (fwd >= 0 ? 1 : -1) * (penFwd + rad);
  }
  const wx = lpx * cosY + lpz * sinY;
  const wz = -lpx * sinY + lpz * cosY;
  if (outDelta) {
    outDelta.x += wx;
    outDelta.z += wz;
  } else {
    pos.x += wx;
    pos.z += wz;
  }
}

/**
 * Exact 2D OBB Separating Axis Theorem separation push of box A out of box B.
 */
export function resolveBoxVsBox(posA, aYaw, aHw, aHl, bx, bz, bYaw, bHw, bHl, outDelta = null) {
  const dx = posA.x - bx;
  const dz = posA.z - bz;
  const maxR = aHw + aHl + bHw + bHl;
  if (dx * dx + dz * dz >= maxR * maxR) return;

  const sA = Math.sin(aYaw), cA = Math.cos(aYaw);
  const sB = Math.sin(bYaw), cB = Math.cos(bYaw);
  // Side (r) & Forward (f) axes for A and B
  const axesX0 = cA, axesZ0 = -sA, axesX1 = sA, axesZ1 = cA;
  const axesX2 = cB, axesZ2 = -sB, axesX3 = sB, axesZ3 = cB;

  let minOverlap = Infinity;
  let minAx = 0;
  let minAz = 0;

  for (let k = 0; k < 4; k++) {
    const ux = k === 0 ? axesX0 : (k === 1 ? axesX1 : (k === 2 ? axesX2 : axesX3));
    const uz = k === 0 ? axesZ0 : (k === 1 ? axesZ1 : (k === 2 ? axesZ2 : axesZ3));
    const extA = aHw * Math.abs(cA * ux - sA * uz) + aHl * Math.abs(sA * ux + cA * uz);
    const extB = bHw * Math.abs(cB * ux - sB * uz) + bHl * Math.abs(sB * ux + cB * uz);
    const ov = extA + extB - Math.abs(dx * ux + dz * uz);
    if (ov <= 0) return;
    if (ov < minOverlap) {
      minOverlap = ov;
      minAx = ux;
      minAz = uz;
    }
  }

  if (dx * minAx + dz * minAz < 0) {
    minAx = -minAx;
    minAz = -minAz;
  }
  const wx = minAx * minOverlap;
  const wz = minAz * minOverlap;
  if (outDelta) {
    outDelta.x += wx;
    outDelta.z += wz;
  } else {
    posA.x += wx;
    posA.z += wz;
  }
}
