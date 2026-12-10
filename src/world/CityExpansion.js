import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const TARGET_COAST_Y = 0.88;

// Both districts placed side-by-side ("1 sath hi") along the South-East waterfront, well away from West Airport & Sanctuary Island
const INDUSTRIAL_SPEC = {
  key: 'industrial',
  centerX: 165,
  centerZ: 442,
  baseY: TARGET_COAST_Y,
  rawGroundY: -11.4,
  scale: 0.38,
  yaw: 0
};

const TRACK6_SPEC = {
  key: 'speedway',
  centerX: 345,
  centerZ: 448,
  // Lift lower coastal straightaways cleanly onto shoreline height (~1.45m) so OceanSystem builds golden beaches
  posY: 1.32,
  scale: 0.22,
  yaw: 0,
  minTerrainY: 0.78
};

function toFloat32Attr(attr, itemSize) {
  const count = attr.count;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const o = i * itemSize;
    out[o] = attr.getX(i);
    if (itemSize >= 2) out[o + 1] = attr.getY(i);
    if (itemSize >= 3) out[o + 2] = attr.getZ(i);
  }
  return new THREE.Float32BufferAttribute(out, itemSize);
}

function normalizeGeometryForMerge(srcGeo, worldMatrix) {
  const g = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone();
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }
  if (!(g.attributes.position.array instanceof Float32Array)) {
    g.setAttribute('position', toFloat32Attr(g.attributes.position, 3));
  }
  g.applyMatrix4(worldMatrix);
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  } else if (!(g.attributes.normal.array instanceof Float32Array)) {
    g.setAttribute('normal', toFloat32Attr(g.attributes.normal, 3));
  }
  const count = g.attributes.position.count;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  } else if (!(g.attributes.uv.array instanceof Float32Array)) {
    g.setAttribute('uv', toFloat32Attr(g.attributes.uv, 2));
  }
  return g;
}

function smoothSharedVertexNormals(geo) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  if (!pos || !norm) return;
  const accum = new Map();
  const keys = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 10)}_${Math.round(pos.getY(i) * 10)}_${Math.round(pos.getZ(i) * 10)}`;
    keys[i] = k;
    let acc = accum.get(k);
    if (!acc) {
      acc = [0, 0, 0];
      accum.set(k, acc);
    }
    acc[0] += norm.getX(i);
    acc[1] += norm.getY(i);
    acc[2] += norm.getZ(i);
  }
  for (let i = 0; i < pos.count; i++) {
    const acc = accum.get(keys[i]);
    const ax = acc[0];
    const ay = acc[1];
    const az = acc[2];
    const len = Math.hypot(ax, ay, az);
    if (len > 1e-5) {
      const inv = 1 / len;
      norm.setXYZ(i, ax * inv, ay * inv, az * inv);
    }
  }
  norm.needsUpdate = true;
}

/**
 * Extract steep terrain triangles (|faceNy| < maxWalkableNy) into a collider-only BufferGeometry
 * so cars, bikes, and hero slide along steep mountains instead of passing through them.
 */
function buildSteepCliffColliderGeometry(geo, maxWalkableNy = 0.72) {
  const pos = geo.attributes.position;
  if (!pos) return null;
  const idx = geo.index;
  const count = idx ? idx.count : pos.count;
  const out = [];
  for (let i = 0; i < count; i += 3) {
    const a = idx ? idx.getX(i) : i;
    const b = idx ? idx.getX(i + 1) : i + 1;
    const c = idx ? idx.getX(i + 2) : i + 2;
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6 && Math.abs(ny / len) < maxWalkableNy) {
      out.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    }
  }
  if (!out.length) return null;
  const cGeo = new THREE.BufferGeometry();
  cGeo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return cGeo;
}

/**
 * Strips perimeter boundary fence triangles falling inside defined gate boxes so Hero & cars can enter freely.
 */
function carvePerimeterGates(geo, gateBoxes) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  if (!pos || !gateBoxes?.length) return geo;

  const outPos = [];
  const outNorm = [];
  const outUv = [];
  const count = pos.count;
  for (let i = 0; i < count; i += 3) {
    const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    let drop = false;
    for (let g = 0; g < gateBoxes.length; g++) {
      const b = gateBoxes[g];
      if (cx >= b.minX && cx <= b.maxX && cz >= b.minZ && cz <= b.maxZ) {
        drop = true;
        break;
      }
    }
    if (drop) continue;
    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      outPos.push(pos.getX(idx), pos.getY(idx), pos.getZ(idx));
      if (norm) outNorm.push(norm.getX(idx), norm.getY(idx), norm.getZ(idx));
      if (uv) outUv.push(uv.getX(idx), uv.getY(idx));
    }
  }
  geo.dispose();
  if (!outPos.length) return null;
  const next = new THREE.BufferGeometry();
  next.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  if (outNorm.length) next.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  if (outUv.length) next.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  return next;
}

/**
 * CityExpansion
 * Seamlessly expands Z-Night's metropolis with two optimized, coastal districts:
 * 1) South-West Industrial Harbor District (linked to City SW & Airport South)
 * 2) North-West Coastal Speedway & Hillside Town (linked to City NW highway)
 * Merges geometry per material into minimal draw calls & exposes clean BVH/Ocean coastlines.
 */
const PERSIAN_SPEC = {
  key: 'persian',
  centerX: 462,
  centerZ: 460,
  baseY: 1.65,
  rawCenterX: 743,
  rawGroundTopY: -6,
  rawCenterZ: -271,
  scale: 0.0115,
  yaw: -Math.PI * 0.5
};

export class CityExpansion {
  /**
   * @param {THREE.Scene} scene
   * @param {object} assets - { industrial, track6 }
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, assets, maxAnisotropy = 4) {
    this.scene = scene;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'CityExpansionDistricts';

    this.groundMeshes = [];
    this.obstacleMeshes = [];
    this.boundingBox = new THREE.Box3();
    this._districtBoxes = {};
    this._disposables = [];

    this._init(assets);
  }

  _init(assets) {
    if (assets?.industrial?.scene) {
      this._mountIndustrial(assets.industrial.scene);
    }
    let sandMat = null;
    if (assets?.track6?.scene) {
      sandMat = this._mountTrack6(assets.track6.scene, assets.treeModel?.scene || null);
    }
    if (assets?.persian?.scene) {
      this._mountPersianCity(assets.persian.scene, sandMat);
    }
    // Natural sandy beach paths connecting districts are built directly into OceanSystem's 2m terrain skirt
    // to eliminate saw-tooth intersections and texture seams.

    this.group.updateMatrixWorld(true);
    for (let i = 0; i < this.groundMeshes.length; i++) {
      this.groundMeshes[i].updateMatrixWorld(true);
      this.boundingBox.expandByObject(this.groundMeshes[i]);
    }
    this.boundingBox.expandByObject(this.group);
    this.scene.add(this.group);

    console.log(
      `[CityExpansion] Mounted Industrial + Speedway | Ground: ${this.groundMeshes.length} | Obstacles: ${this.obstacleMeshes.length} | Total draw calls: ${this.group.children.length}`
    );
  }

  _mountIndustrial(sceneObj) {
    const posY = INDUSTRIAL_SPEC.baseY - INDUSTRIAL_SPEC.rawGroundY * INDUSTRIAL_SPEC.scale;
    const tmpWrap = new THREE.Group();
    tmpWrap.position.set(INDUSTRIAL_SPEC.centerX, posY, INDUSTRIAL_SPEC.centerZ);
    tmpWrap.rotation.y = INDUSTRIAL_SPEC.yaw;
    tmpWrap.scale.setScalar(INDUSTRIAL_SPEC.scale);
    tmpWrap.add(sceneObj);
    tmpWrap.updateMatrixWorld(true);

    const industrialGateOpenings = [
      { minX: 128, maxX: 148, minZ: 372, maxZ: 380 }, // North Front Gate (Causeway #1 entrance)
      { minX: 238, maxX: 248, minZ: 386, maxZ: 405 }, // North-East Harbor Yard Gate
      { minX: 238, maxX: 248, minZ: 438, maxZ: 456 }, // East Causeway Gate (Registan <-> Industrial)
      { minX: 124, maxX: 146, minZ: 486, maxZ: 496 }  // South Beach Gate
    ];

    const shackMats = new Set([
      'wood_planks', 'wooden_floor', 'soft_wood', 'corrugate', 'barrel', 'barrel2',
      'bulb_off', 'wire', 'push_glow', 'switch', 'button', 'model_table_mt_basecolor',
      'default_material', 'rubber', 'body', 'material', 'power', 'display_2',
      'backcolor', 'backcolor_1', 'sponge', 'plastic', 'leather'
    ]);
    const shackScale = { px: 116.8, py: 0.87, pz: 386.1, s: 0.40 };

    this._ingestMergedDistrict(sceneObj, 'Ind', (name) => {
      const isGround =
        name.includes('seamless_asphalt') ||
        name.includes('road_with_pavements') ||
        name.includes('wooden_floor');

      const isVisualClutter =
        name.includes('wire') ||
        name.includes('lattice') ||
        name.includes('palet') ||
        name.includes('bags_on_pallet') ||
        name.includes('wooden_box') ||
        name.includes('barrel') ||
        name.includes('conditioner') ||
        name.includes('fan_v') ||
        name.includes('electric_box');

      const isShadowCaster =
        !isGround &&
        (name.includes('hangar') ||
          name.includes('cargo_container') ||
          name.includes('oil_tank') ||
          name.includes('soft_wood') ||
          name.includes('wood_planks'));

      return {
        isGround,
        isVisualClutter,
        isShadowCaster,
        isThinSheet: isVisualClutter,
        scalePivot: shackMats.has(name) ? shackScale : null,
        carveGates: name.includes('concrete_fence_v1') ? industrialGateOpenings : null
      };
    });

    this._districtBoxes.industrial = {
      minX: INDUSTRIAL_SPEC.centerX - 88,
      maxX: INDUSTRIAL_SPEC.centerX + 88,
      minZ: INDUSTRIAL_SPEC.centerZ - 78,
      maxZ: INDUSTRIAL_SPEC.centerZ + 78
    };
  }

  _mountTrack6(sceneObj, treeModelScene = null) {
    const tmpWrap = new THREE.Group();
    tmpWrap.position.set(TRACK6_SPEC.centerX, TRACK6_SPEC.posY, TRACK6_SPEC.centerZ);
    tmpWrap.rotation.y = TRACK6_SPEC.yaw;
    tmpWrap.scale.setScalar(TRACK6_SPEC.scale);
    tmpWrap.add(sceneObj);
    tmpWrap.updateMatrixWorld(true);

    let terrainMat = null;
    const rawHillGeos = [];
    const foliageSeeds = [];
    const windmillGeos = [];
    const seedBox = new THREE.Box3();
    const seedSize = new THREE.Vector3();
    const trackResults = this._ingestMergedDistrict(sceneObj, 'Track6', (name, mat, child) => {
      const vCount = child.geometry?.attributes?.position?.count || 0;
      const isHill = name.includes('terrain') || name.includes('gravel');
      if (isHill) {
        if (name.includes('terrain') && !terrainMat) terrainMat = mat;
        const baked = normalizeGeometryForMerge(child.geometry, child.matrixWorld);
        const pos = baked.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          if (pos.getY(i) < TRACK6_SPEC.minTerrainY) pos.setY(i, TRACK6_SPEC.minTerrainY);
        }
        pos.needsUpdate = true;
        rawHillGeos.push(baked);
        // Replace sliced low-poly mountain shells with a single seamless smoothed sand-dune heightfield
        return { skip: true };
      }

      if (name.includes('alpha_atlas') && vCount <= 20) {
        // Extract old floating billboard tree/shrub positions to re-ground as real 3D Spruce trees
        seedBox.setFromObject(child);
        seedBox.getSize(seedSize);
        foliageSeeds.push({
          x: (seedBox.min.x + seedBox.max.x) * 0.5,
          z: (seedBox.min.z + seedBox.max.z) * 0.5,
          isTree: seedSize.y >= 1.55 || vCount >= 10
        });
        return { skip: true };
      }

      // Detach windmills ("pawan chakki", vCount === 1403) so each can be grounded on dunes & fitted with a climb ramp
      if (name.includes('house') && vCount === 1403) {
        windmillGeos.push({ mat, geo: normalizeGeometryForMerge(child.geometry, child.matrixWorld) });
        return { skip: true };
      }

      const isRoundHouse = name.includes('tracks_props') && vCount === 528;
      const isGround =
        name.includes('pavement') ||
        name.includes('pianos') ||
        name.includes('road_dirt') ||
        isRoundHouse;

      const isVisualClutter =
        name.includes('alpha_atlas') ||
        (name.includes('tracks_props') && !isRoundHouse) ||
        name.includes('goal');

      const isShadowCaster =
        !isGround &&
        (name.includes('house') || name.includes('goal'));

      return {
        isGround,
        isVisualClutter,
        isShadowCaster,
        isThinSheet: name.includes('alpha_atlas') || name.includes('fence'),
        isDoubleSided: name.includes('alpha_atlas') || name.includes('fence'),
        clampMinY: isGround && !isRoundHouse ? TRACK6_SPEC.minTerrainY : null
      };
    });

    const roadGeos = trackResults.filter((r) => r.cls.isGround && r.matName !== 'tracks_props_04').map((r) => r.geo);
    const { dunesMesh, queryRoadY } = this._buildNaturalRegistanDunes(rawHillGeos, roadGeos, terrainMat);
    for (let i = 0; i < rawHillGeos.length; i++) rawHillGeos[i].dispose();

    const clearZones = this._mountClimbableWindmillsAndRoofs(windmillGeos, trackResults, dunesMesh, queryRoadY);
    this._mountGroundedRealTrees(foliageSeeds, dunesMesh, queryRoadY, treeModelScene, clearZones);

    this._districtBoxes.speedway = {
      minX: TRACK6_SPEC.centerX - 98,
      maxX: 429,
      minZ: TRACK6_SPEC.centerZ - 90,
      maxZ: TRACK6_SPEC.centerZ + 92
    };
    return dunesMesh?.material || terrainMat;
  }

  /**
   * Generates a single continuous, cut-free desert sand-dune heightfield over Track 6:
   * preserves roads/bridges & tall dune peaks while smoothly relaxing every sharp cliff edge
   * and empty terrain gap into natural wind-sculpted sand hills.
   */
  _buildNaturalRegistanDunes(hillGeos, roadGeos, terrainMat) {
    const buildGridSampler = (geos) => {
      const cellSize = 8;
      const triCells = new Map();
      const allTris = [];
      for (let g = 0; g < geos.length; g++) {
        const pos = geos[g].attributes.position;
        const idx = geos[g].index;
        const count = idx ? idx.count : pos.count;
        for (let i = 0; i < count; i += 3) {
          const i0 = idx ? idx.getX(i) : i;
          const i1 = idx ? idx.getX(i + 1) : i + 1;
          const i2 = idx ? idx.getX(i + 2) : i + 2;
          const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
          const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
          const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
          const tIdx = (allTris.length / 9) | 0;
          allTris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
          const minCx = Math.floor(Math.min(ax, bx, cx) / cellSize);
          const maxCx = Math.floor(Math.max(ax, bx, cx) / cellSize);
          const minCz = Math.floor(Math.min(az, bz, cz) / cellSize);
          const maxCz = Math.floor(Math.max(az, bz, cz) / cellSize);
          for (let x = minCx; x <= maxCx; x++) {
            for (let z = minCz; z <= maxCz; z++) {
              const k = (x + 512) | ((z + 512) << 10);
              let b = triCells.get(k);
              if (!b) triCells.set(k, (b = []));
              b.push(tIdx);
            }
          }
        }
      }
      return (px, pz) => {
        const cx = Math.floor(px / cellSize);
        const cz = Math.floor(pz / cellSize);
        const bucket = triCells.get((cx + 512) | ((cz + 512) << 10));
        if (!bucket) return null;
        let maxY = -Infinity;
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i] * 9;
          const ax = allTris[b], ay = allTris[b + 1], az = allTris[b + 2];
          const v0x = allTris[b + 6] - ax, v0z = allTris[b + 8] - az;
          const v1x = allTris[b + 3] - ax, v1z = allTris[b + 5] - az;
          const v2x = px - ax, v2z = pz - az;
          const d00 = v0x * v0x + v0z * v0z;
          const d01 = v0x * v1x + v0z * v1z;
          const d11 = v1x * v1x + v1z * v1z;
          const d20 = v2x * v0x + v2z * v0z;
          const d21 = v2x * v1x + v2z * v1z;
          const denom = d00 * d11 - d01 * d01;
          if (Math.abs(denom) < 1e-6) continue;
          const u = (d11 * d20 - d01 * d21) / denom;
          const v = (d00 * d21 - d01 * d20) / denom;
          if (u >= -0.02 && v >= -0.02 && u + v <= 1.02) {
            const y = ay + u * (allTris[b + 7] - ay) + v * (allTris[b + 4] - ay);
            if (y > maxY) maxY = y;
          }
        }
        return maxY > -1e5 ? maxY : null;
      };
    };

    const queryHillY = buildGridSampler(hillGeos);
    const queryRoadY = buildGridSampler(roadGeos);

    const minX = 246;
    const maxX = 434;
    const minZ = 358;
    const maxZ = 538;
    const width = maxX - minX;
    const depth = maxZ - minZ;
    const midX = (minX + maxX) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;
    const segs = 96;
    const nx = segs + 1;
    const nz = segs + 1;
    const total = nx * nz;

    const origHill = new Float32Array(total);
    const roadCap = new Float32Array(total).fill(1e6);
    const locked = new Uint8Array(total);
    const hA = new Float32Array(total);
    const hB = new Float32Array(total);

    for (let iz = 0; iz < nz; iz++) {
      const wz = minZ + (iz / segs) * depth;
      for (let ix = 0; ix < nx; ix++) {
        const wx = minX + (ix / segs) * width;
        const i = iz * nx + ix;
        const ry = queryRoadY(wx, wz);
        const hy = queryHillY(wx, wz);
        origHill[i] = hy !== null ? hy : 1.40;

        // Keep road corridors exact & below bridges open
        if (ry !== null) {
          if (hy !== null && hy < ry - 1.5) {
            hA[i] = Math.max(1.38, hy);
            locked[i] = 1;
          } else {
            hA[i] = ry - 0.06;
            roadCap[i] = ry - 0.04;
            locked[i] = 1;
          }
          continue;
        }

        // Smooth shoreline edge perimeter & causeway touchdown zones
        const dCauseNW = Math.hypot(wx - 268, wz - 382);
        const dCauseW = Math.hypot(wx - 268, wz - 448);
        const dPersGate = Math.hypot(wx - 420, wz - 466);
        if (dCauseNW < 7.5 || dCauseW < 7.5) {
          hA[i] = 1.40;
          locked[i] = 1;
          continue;
        }
        if (dPersGate < 6.5) {
          hA[i] = hy !== null ? Math.min(hy, 4.4) : 2.8;
          continue;
        }

        const isOuterWestNorthSouth = wx <= 253 || wz <= 365 || wz >= 531;
        if (isOuterWestNorthSouth) {
          // Drop outer dune skirt cleanly below sea floor so OceanSystem's organic beaches draw the curved shoreline
          hA[i] = -1.20;
          locked[i] = 1;
          continue;
        }
        if (wx >= 428) {
          // Join seamlessly into Persian City western desert slope (Z=420..500) & beach flanks
          hA[i] = (wz >= 420 && wz <= 505) ? Math.min(origHill[i], 3.6) : 1.15;
          locked[i] = 1;
          continue;
        }

        hA[i] = origHill[i];
      }
    }

    // Clamp 1-ring road shoulders so diffused dunes never spill over road edges
    const roadBaseCap = Float32Array.from(roadCap);
    for (let iz = 1; iz < nz - 1; iz++) {
      for (let ix = 1; ix < nx - 1; ix++) {
        const i = iz * nx + ix;
        if (roadBaseCap[i] < 1e5) continue;
        let minNeighborRoad = 1e6;
        for (let oz = -1; oz <= 1; oz++) {
          for (let ox = -1; ox <= 1; ox++) {
            const nb = roadBaseCap[(iz + oz) * nx + (ix + ox)];
            if (nb < minNeighborRoad) minNeighborRoad = nb;
          }
        }
        if (minNeighborRoad < 1e5) {
          roadCap[i] = minNeighborRoad + 0.35;
          hA[i] = Math.min(hA[i], roadCap[i]);
        }
      }
    }

    // 18 passes of smooth sand-dune diffusion: melts vertical cuts & sharp ridges into natural slopes
    let cur = hA;
    let nxt = hB;
    for (let pass = 0; pass < 18; pass++) {
      for (let iz = 1; iz < nz - 1; iz++) {
        for (let ix = 1; ix < nx - 1; ix++) {
          const i = iz * nx + ix;
          if (locked[i]) {
            nxt[i] = cur[i];
            continue;
          }
          const avg =
            (cur[i - 1] + cur[i + 1] + cur[i - nx] + cur[i + nx]) * 0.16 +
            (cur[i - nx - 1] + cur[i - nx + 1] + cur[i + nx - 1] + cur[i + nx + 1]) * 0.09;
          let y = cur[i] * 0.42 + avg * 0.58;
          // Retain tall desert summits while fanning their lower flanks smoothly outward
          if (origHill[i] > 14.0 && pass < 12) {
            y += (origHill[i] - y) * 0.14;
          }
          const wx = minX + (ix / segs) * width;
          const wz = minZ + (iz / segs) * depth;
          const minYFloor = (wx < 264 || wz < 376 || wz > 520) ? -1.20 : TRACK6_SPEC.minTerrainY;
          if (y > roadCap[i]) y = roadCap[i];
          if (y < minYFloor) y = minYFloor;
          nxt[i] = y;
        }
      }
      const tmp = cur;
      cur = nxt;
      nxt = tmp;
    }

    // Build PlaneGeometry & apply diffused natural sand-dune heights + subtle wind ripples
    const geo = new THREE.PlaneGeometry(width, depth, segs, segs);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let iz = 0; iz < nz; iz++) {
      const wz = minZ + (iz / segs) * depth;
      for (let ix = 0; ix < nx; ix++) {
        const wx = minX + (ix / segs) * width;
        const i = iz * nx + ix;
        let y = cur[i];
        if (!locked[i] && y > 2.2) {
          y += 0.18 * Math.sin(wx * 0.14 + wz * 0.09) * Math.cos(wz * 0.16 - wx * 0.11);
        }
        pos.setXYZ(i, wx - midX, y, wz - midZ);
        uv.setXY(i, (wx - minX) / 14, (wz - minZ) / 14);
      }
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    geo.computeVertexNormals();

    let mat;
    if (terrainMat) {
      mat = terrainMat.clone();
      if (mat.map) {
        mat.map = terrainMat.map.clone();
        mat.map.wrapS = THREE.RepeatWrapping;
        mat.map.wrapT = THREE.RepeatWrapping;
        mat.map.anisotropy = Math.min(2, this.maxAnisotropy);
        mat.map.needsUpdate = true;
      }
      mat.roughness = 0.94;
      mat.metalness = 0.02;
      mat.side = THREE.FrontSide;
      mat.needsUpdate = true;
    } else {
      mat = new THREE.MeshStandardMaterial({ color: 0xa58258, roughness: 0.94, metalness: 0.02 });
    }

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'Track6_natural_sand_dunes';
    mesh.position.set(midX, 0, midZ);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.updateMatrixWorld(true);
    this.group.add(mesh);
    this.groundMeshes.push(mesh);
    this._disposables.push(geo, mat);
    if (mat.map) this._disposables.push(mat.map);

    // Extract any remaining steep upper-peak slopes into obstacleBVH so vehicles never clip inside peaks
    const bakedWorld = geo.clone();
    bakedWorld.translate(midX, 0, midZ);
    const cliffGeo = buildSteepCliffColliderGeometry(bakedWorld, 0.72);
    bakedWorld.dispose();
    if (cliffGeo) {
      const cliffCollider = new THREE.Mesh(cliffGeo);
      cliffCollider.name = 'Track6_natural_sand_dunes_cliffCollider';
      cliffCollider.matrixAutoUpdate = false;
      cliffCollider.updateMatrix();
      cliffCollider.updateMatrixWorld(true);
      this.obstacleMeshes.push(cliffCollider);
      this._disposables.push(cliffGeo);
    }

    return { dunesMesh: mesh, queryRoadY };
  }

  /**
   * Slices 1 real photo-textured 3D Spruce tree (trunk + branches) from the already-loaded diorama GLB
   * and grounds it cleanly across Registan dunes as 2 instanced draw calls + 1 merged trunk collider.
   */
  _mountGroundedRealTrees(seeds, dunesMesh, queryRoadY, treeModelScene, clearZones = []) {
    if (!seeds?.length || !dunesMesh || !treeModelScene) return;

    const sliceTreePart = (srcGeo, matrixWorld, isCanopy) => {
      const baked = normalizeGeometryForMerge(srcGeo, matrixWorld);
      const pos = baked.attributes.position;
      const norm = baked.attributes.normal;
      const uv = baked.attributes.uv;
      const keptPos = [], keptNorm = [], keptUv = [];
      const minY = isCanopy ? 6.2 : 5.10;

      for (let i = 0; i + 2 < pos.count; i += 3) {
        const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
        const cy = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
        const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
        if (Math.hypot(cx + 7.90, cz + 9.53) >= 2.2 || cy < minY) continue;
        for (let k = 0; k < 3; k++) {
          keptPos.push(pos.getX(i + k) + 7.90, pos.getY(i + k) - 5.16, pos.getZ(i + k) + 9.53);
          keptNorm.push(norm.getX(i + k), norm.getY(i + k), norm.getZ(i + k));
          keptUv.push(uv ? uv.getX(i + k) : 0, uv ? uv.getY(i + k) : 0);
        }
      }
      baked.dispose();
      if (!keptPos.length) return null;
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(keptPos, 3));
      out.setAttribute('normal', new THREE.Float32BufferAttribute(keptNorm, 3));
      out.setAttribute('uv', new THREE.Float32BufferAttribute(keptUv, 2));
      return out;
    };

    treeModelScene.updateMatrixWorld(true);
    let trunkPart = null;
    let canopyPart = null;
    treeModelScene.traverse((child) => {
      if (!child.isMesh || !child.geometry) return;
      const mat = Array.isArray(child.material) ? child.material[0] : child.material;
      const key = `${child.name} ${mat?.name || ''}`.toLowerCase();
      if (!trunkPart && key.includes('sprucetree')) {
        const geo = sliceTreePart(child.geometry, child.matrixWorld, false);
        if (geo) {
          const clonedMat = mat.clone();
          clonedMat.side = THREE.FrontSide;
          clonedMat.roughness = 0.92;
          clonedMat.metalness = 0.0;
          trunkPart = { geo, mat: clonedMat };
        }
      } else if (!canopyPart && (key.includes('spruceplants') || key.includes('material.011'))) {
        const geo = sliceTreePart(child.geometry, child.matrixWorld, true);
        if (geo) {
          const clonedMat = mat.clone();
          clonedMat.transparent = false;
          clonedMat.alphaTest = 0.34;
          clonedMat.side = THREE.DoubleSide;
          clonedMat.roughness = 0.90;
          clonedMat.metalness = 0.0;
          canopyPart = { geo, mat: clonedMat };
        }
      }
    });
    if (!trunkPart || !canopyPart) {
      trunkPart?.geo?.dispose(); trunkPart?.mat?.dispose();
      canopyPart?.geo?.dispose(); canopyPart?.mat?.dispose();
      return;
    }

    const raycaster = new THREE.Raycaster();
    const origin = new THREE.Vector3();
    const down = new THREE.Vector3(0, -1, 0);
    const orderedSeeds = [...seeds].sort((a, b) => Number(b.isTree) - Number(a.isTree));
    const offsets = [[0, 0], [2.6, 0], [-2.6, 0], [0, 2.6], [0, -2.6]];
    const placed = [];

    for (let i = 0; i < orderedSeeds.length && placed.length < 75; i++) {
      const s = orderedSeeds[i];
      for (let o = 0; o < offsets.length; o++) {
        const px = s.x + offsets[o][0];
        const pz = s.z + offsets[o][1];
        if (Math.hypot(px - 268, pz - 382) < 9 || Math.hypot(px - 268, pz - 448) < 9 || Math.hypot(px - 420, pz - 466) < 9) continue;
        if (clearZones.some((cz) => (cz.x - px) ** 2 + (cz.z - pz) ** 2 < 34)) continue;
        if (queryRoadY && (queryRoadY(px, pz) !== null || queryRoadY(px + 2.8, pz) !== null || queryRoadY(px - 2.8, pz) !== null || queryRoadY(px, pz + 2.8) !== null || queryRoadY(px, pz - 2.8) !== null)) continue;

        origin.set(px, 85, pz);
        raycaster.set(origin, down);
        const hits = raycaster.intersectObject(dunesMesh, false);
        if (!hits.length) continue;
        const h = hits[0];
        if (h.point.y < 1.15 || h.point.y > 14.5 || (h.face && h.face.normal.y < 0.78)) continue;
        if (placed.some((p) => (p.x - px) ** 2 + (p.z - pz) ** 2 < 24)) continue;

        const rnd = (salt) => {
          const v = Math.sin(px * 12.9898 + pz * 78.233 + salt * 37.719) * 43758.5453;
          return v - Math.floor(v);
        };
        placed.push({
          x: px,
          y: h.point.y - 0.14,
          z: pz,
          yaw: rnd(1) * Math.PI * 2,
          scale: s.isTree ? (0.30 + rnd(2) * 0.10) : (0.23 + rnd(2) * 0.08)
        });
        break;
      }
    }
    if (!placed.length) {
      trunkPart.geo.dispose(); trunkPart.mat.dispose();
      canopyPart.geo.dispose(); canopyPart.mat.dispose();
      return;
    }

    const trunkInst = new THREE.InstancedMesh(trunkPart.geo, trunkPart.mat, placed.length);
    const canopyInst = new THREE.InstancedMesh(canopyPart.geo, canopyPart.mat, placed.length);
    trunkInst.name = 'Track6_real_trees_trunk';
    canopyInst.name = 'Track6_real_trees_canopy';
    trunkInst.castShadow = canopyInst.castShadow = true;
    trunkInst.receiveShadow = canopyInst.receiveShadow = true;
    trunkInst.matrixAutoUpdate = canopyInst.matrixAutoUpdate = false;

    const m4 = new THREE.Matrix4();
    const posV = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const sclV = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const colliders = [];

    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      posV.set(p.x, p.y, p.z);
      quat.setFromAxisAngle(yAxis, p.yaw);
      sclV.setScalar(p.scale);
      m4.compose(posV, quat, sclV);
      trunkInst.setMatrixAt(i, m4);
      canopyInst.setMatrixAt(i, m4);

      const cyl = new THREE.CylinderGeometry(0.14, 0.18, 2.2, 6);
      const nonIdx = cyl.toNonIndexed();
      cyl.dispose();
      for (const a of Object.keys(nonIdx.attributes)) if (a !== 'position') nonIdx.deleteAttribute(a);
      nonIdx.translate(p.x, p.y + 1.1, p.z);
      colliders.push(nonIdx);
    }
    trunkInst.instanceMatrix.needsUpdate = canopyInst.instanceMatrix.needsUpdate = true;
    trunkInst.computeBoundingSphere(); canopyInst.computeBoundingSphere();
    trunkInst.updateMatrix(); canopyInst.updateMatrix();
    this.group.add(trunkInst, canopyInst);
    this._disposables.push(trunkPart.geo, trunkPart.mat, canopyPart.geo, canopyPart.mat);

    const colGeo = colliders.length === 1 ? colliders[0] : mergeGeometries(colliders, false);
    if (colliders.length > 1) colliders.forEach((c) => c.dispose());
    if (colGeo) {
      const colMesh = new THREE.Mesh(colGeo);
      colMesh.name = 'Track6_desert_tree_colliders';
      colMesh.visible = false;
      colMesh.matrixAutoUpdate = false;
      colMesh.updateMatrix();
      colMesh.updateMatrixWorld(true);
      this.obstacleMeshes.push(colMesh);
      this._disposables.push(colGeo);
    }
    console.log(`[CityExpansion] Grounded ${placed.length} real 3D Spruce trees (2 instanced draw calls).`);
  }

  /**
   * Grounds floating Registan windmills onto dunes and builds 1 lightweight invisible walkable ramp/platform
   * mesh in groundMeshes so Hero can walk straight up windmills and round dome houses with W.
   */
  _mountClimbableWindmillsAndRoofs(windmillGeos, trackResults, dunesMesh, queryRoadY) {
    if (!dunesMesh) return;
    const raycaster = new THREE.Raycaster();
    const origin = new THREE.Vector3();
    const down = new THREE.Vector3(0, -1, 0);
    const sampleY = (x, z) => {
      origin.set(x, 85, z);
      raycaster.set(origin, down);
      return Math.max(1.12, raycaster.intersectObject(dunesMesh, false)[0]?.point.y ?? -99);
    };
    const stripGeo = (g) => {
      const n = g.toNonIndexed();
      g.dispose();
      for (const a of Object.keys(n.attributes)) if (a !== 'position') n.deleteAttribute(a);
      return n;
    };
    const addRamp = (x1, y1, z1, x2, y2, z2, outGeos) => {
      const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1;
      const lenXZ = Math.hypot(dx, dz), fullLen = Math.hypot(lenXZ, dy);
      const r = stripGeo(new THREE.BoxGeometry(1.45, 0.14, fullLen + 0.6));
      r.rotateX(-Math.atan2(dy, lenXZ));
      r.rotateY(Math.atan2(dx, dz));
      r.translate((x1 + x2) * 0.5, (y1 + y2) * 0.5 - 0.05, (z1 + z2) * 0.5);
      outGeos.push(r);
    };

    const climbGeos = [];
    const groundedVisual = [];
    const windmillStarts = [];
    const clearZones = [];
    const obsRay = new THREE.Raycaster();
    const pFrom = new THREE.Vector3();
    const pTo = new THREE.Vector3();
    const rDir = new THREE.Vector3();
    const dirs = [[5.0, 0], [-5.0, 0], [0, 5.0], [0, -5.0], [3.6, 3.6], [-3.6, 3.6], [3.6, -3.6], [-3.6, -3.6]];

    for (const w of windmillGeos) {
      w.geo.computeBoundingBox();
      const bb = w.geo.boundingBox;
      const cx = (bb.min.x + bb.max.x) * 0.5;
      const cz = (bb.min.z + bb.max.z) * 0.5;
      const gy = sampleY(cx, cz);
      const deltaY = (gy - 0.16) - bb.min.y;
      w.geo.translate(0, deltaY, 0);
      groundedVisual.push(w.geo);
      clearZones.push({ x: cx, z: cz });

      const standY = bb.min.y + deltaY + 5.00;
      const pad = stripGeo(new THREE.CylinderGeometry(0.75, 0.75, 0.14, 8));
      pad.translate(cx, standY - 0.07, cz);
      climbGeos.push(pad);

      // Pick off-road, obstacle-free, lowest-slope side (checks forward & reverse rays so backfaces can't hide cliffs)
      let bestDir = dirs[0];
      let bestScore = Infinity;
      for (const [dx, dz] of dirs) {
        if (queryRoadY && (queryRoadY(cx + dx, cz + dz) !== null || queryRoadY(cx + dx * 0.5, cz + dz * 0.5) !== null)) continue;
        const sy = sampleY(cx + dx, cz + dz);
        let blocked = false;
        for (const hOff of [0.45, 0.85]) {
          pFrom.set(cx + dx, sy + hOff, cz + dz);
          pTo.set(cx, standY + hOff, cz);
          rDir.subVectors(pTo, pFrom);
          const dist = rDir.length();
          rDir.normalize();
          obsRay.set(pFrom, rDir);
          obsRay.far = dist;
          if (obsRay.intersectObjects(this.obstacleMeshes, false).length) { blocked = true; break; }
          rDir.negate();
          obsRay.set(pTo, rDir);
          if (obsRay.intersectObjects(this.obstacleMeshes, false).length) { blocked = true; break; }
        }
        const score = (blocked ? 1000 : 0) + sy;
        if (score < bestScore) { bestScore = score; bestDir = [dx, dz]; }
      }
      const [ox, oz] = bestDir;
      const len = Math.hypot(ox, oz) || 1;
      const startY = sampleY(cx + ox, cz + oz);
      addRamp(cx + ox, startY, cz + oz, cx + (ox / len) * 0.55, standY, cz + (oz / len) * 0.55, climbGeos);
      windmillStarts.push({ x: cx + ox, y: startY, z: cz + oz, cx, cz, standY });
    }

    if (groundedVisual.length) {
      const mat = windmillGeos[0].mat;
      const merged = groundedVisual.length === 1 ? groundedVisual[0] : mergeGeometries(groundedVisual, false);
      if (groundedVisual.length > 1) groundedVisual.forEach((g) => g.dispose());
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = 'Track6_windmills_grounded';
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        this.group.add(mesh);
        this._disposables.push(merged);
      }
    }

    // Add gentle balcony->dome-peak climb slopes for the 4 Round Houses ("gol gol ghar")
    const roundMesh = trackResults.find((r) => r.cls.isGround && r.matName === 'tracks_props_04')?.mesh;
    if (roundMesh) {
      const pos = roundMesh.geometry.attributes.position;
      const buckets = [];
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
        let b = buckets.find((it) => Math.hypot(it.px - vx, it.pz - vz) < 8.5);
        if (!b) { b = { px: vx, py: vy, pz: vz, minY: vy }; buckets.push(b); }
        if (vy > b.py) { b.py = vy; b.px = vx; b.pz = vz; }
        if (vy < b.minY) b.minY = vy;
      }
      for (const b of buckets) {
        clearZones.push({ x: b.px, z: b.pz });
        addRamp(b.px + 2.3, b.minY + 1.85, b.pz, b.px, b.py - 0.06, b.pz, climbGeos);
      }
    }

    if (climbGeos.length) {
      const climbMerged = climbGeos.length === 1 ? climbGeos[0] : mergeGeometries(climbGeos, false);
      if (climbGeos.length > 1) climbGeos.forEach((g) => g.dispose());
      if (climbMerged) {
        const climbMesh = new THREE.Mesh(climbMerged);
        climbMesh.name = 'Track6_climbable_ramps';
        climbMesh.visible = false;
        climbMesh.userData.windmillStarts = windmillStarts;
        climbMesh.matrixAutoUpdate = false;
        climbMesh.updateMatrix();
        this.group.add(climbMesh);
        this.groundMeshes.push(climbMesh);
        this._disposables.push(climbMerged);
      }
    }
    return clearZones;
  }

  _mountPersianCity(sceneObj, sandMat = null) {
    const { scale, yaw, centerX, baseY, centerZ, rawCenterX, rawGroundTopY, rawCenterZ } = PERSIAN_SPEC;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const rx = (rawCenterX * cosY + rawCenterZ * sinY) * scale;
    const rz = (-rawCenterX * sinY + rawCenterZ * cosY) * scale;
    const tmpWrap = new THREE.Group();
    tmpWrap.position.set(
      centerX - rx,
      baseY - rawGroundTopY * scale,
      centerZ - rz
    );
    tmpWrap.rotation.y = yaw;
    tmpWrap.scale.setScalar(scale);
    tmpWrap.add(sceneObj);
    tmpWrap.updateMatrixWorld(true);

    let desertMat = null;
    this._ingestMergedDistrict(sceneObj, 'PersianCity', (name, mat) => {
      if (name.includes('dubai_desert') || name.includes('aerial_view')) {
        if (!desertMat) desertMat = mat;
        // Skip the stiff rectangular base slab; replaced below by an organic desert terrain blending into Track 6
        return { skip: true };
      }
      const isThinSheet = name.includes('fencing_lattice');
      // Keep heavy dense plank trims & lattice screens visual-only so ObstacleBVH stays lean and streets drive smoothly
      const isVisualClutter =
        isThinSheet ||
        name.includes('planksnew') ||
        name.includes('planksold');
      const isShadowCaster =
        name.includes('loamwalls') || name.includes('brickoldsharp');

      return { isGround: false, isVisualClutter, isShadowCaster, isThinSheet };
    });

    this._buildMergedDesertTerrain(sandMat || desertMat);

    this._districtBoxes.persian = {
      minX: 429,
      maxX: 504,
      minZ: 422,
      maxZ: 500
    };
  }

  /**
   * Builds a rounded desert sand terrain that keeps the Persian city courtyard flat at baseY
   * while sloping seamlessly west into Track 6's East dune valley & curving gently down into the sea.
   */
  _buildMergedDesertTerrain(desertMat) {
    const minX = 398;
    const maxX = 516;
    const minZ = 386;
    const maxZ = 536;
    const width = maxX - minX;
    const depth = maxZ - minZ;
    const midX = (minX + maxX) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;
    const baseY = PERSIAN_SPEC.baseY;

    const geo = new THREE.PlaneGeometry(width, depth, 44, 44);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + midX;
      const wz = pos.getZ(i) + midZ;

      let y = baseY;
      const inCityZ = wz >= 426 && wz <= 496;
      if (wx < 429) {
        // West seam tucked into Track 6 East slopes & gateway valley at Z=466
        const tx = THREE.MathUtils.clamp((429 - wx) / 17, 0, 1);
        const sx = tx * tx * (3 - 2 * tx);
        const passW = Math.exp(-((wz - 466) * (wz - 466)) / (14 * 14));
        const passY = baseY + (4.84 - baseY) * sx;
        const flankY = baseY + 2.35 * sx + 0.35 * sx * Math.sin(wx * 0.21) * Math.cos(wz * 0.17);
        y = flankY + (passY - flankY) * passW;

        const dzEdge = wz < 394 ? (394 - wz) : (wz > 530 ? wz - 530 : 0);
        if (dzEdge > 0) {
          const tc = THREE.MathUtils.clamp(dzEdge / 10, 0, 1);
          const sc = tc * tc * (3 - 2 * tc);
          y = y * (1 - sc) + (-1.9) * sc;
        } else if (!inCityZ) {
          // Keep South & North wing shorelines above water across the seam so Registan-Persian bay edge stays continuous
          const dWing = wz < 426 ? (426 - wz) : (wz - 496);
          const tw = THREE.MathUtils.clamp(dWing / 28, 0, 1);
          const sw = tw * tw * (3 - 2 * tw);
          y = Math.max(1.32, y * (1 - sw * 0.35) + 1.35 * (sw * 0.35));
        }
      } else if (wx > 498 || !inCityZ) {
        // Rounded, wind-sculpted N/E/S outer dune skirt curving organically below sea level (no boxy edge)
        const shoreNoise = 3.6 * Math.sin(wx * 0.08 + wz * 0.06) + 2.4 * Math.cos(wz * 0.10 - wx * 0.07);
        const dx = Math.max(0, wx - (496 + shoreNoise));
        const dz = wz < 426 ? Math.max(0, (426 + shoreNoise * 0.6) - wz) : (wz > 496 ? Math.max(0, wz - (496 + shoreNoise * 0.6)) : 0);
        const dist = Math.hypot(dx, dz);
        const td = THREE.MathUtils.clamp(dist / 20, 0, 1);
        const sd = td * td * (3 - 2 * td);
        const ripple = 0.14 * Math.sin(wx * 0.21) * Math.cos(wz * 0.23) * (1 - td);
        y = baseY * (1 - sd) + (-1.95) * sd + ripple;
      }

      pos.setY(i, y);
      uv.setXY(i, wx / 14, wz / 14);
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    geo.computeVertexNormals();

    let groundMat;
    if (desertMat) {
      groundMat = desertMat;
    } else {
      groundMat = new THREE.MeshStandardMaterial({ color: 0xa58359, roughness: 0.94, metalness: 0.02 });
      this._disposables.push(groundMat);
    }

    const mesh = new THREE.Mesh(geo, groundMat);
    mesh.name = 'PersianCity_merged_desert';
    mesh.position.set(midX, 0, midZ);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    this.groundMeshes.push(mesh);
    this._disposables.push(geo);
  }

  _ingestMergedDistrict(sceneObj, tag, classifyFn) {
    const buckets = new Map();
    const created = [];

    sceneObj.traverse((child) => {
      if (!child.isMesh || !child.geometry) return;
      child.updateMatrixWorld(true);

      const mat = Array.isArray(child.material) ? child.material[0] : child.material;
      if (!mat) return;

      const matName = (mat.name || child.name || '').toLowerCase();
      const cls = classifyFn(matName, mat, child);
      if (cls?.skip) return;
      const role = cls.isGround ? 'G' : (cls.isVisualClutter ? 'V' : 'O');
      const key = `${mat.uuid}_${role}`;

      let baked = normalizeGeometryForMerge(child.geometry, child.matrixWorld);
      if (cls.carveGates) {
        baked = carvePerimeterGates(baked, cls.carveGates);
        if (!baked || !baked.attributes.position.count) return;
      }

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { mat, matName, cls, geos: [] };
        buckets.set(key, bucket);
      }
      if (cls.scalePivot) {
        const { px, py, pz, s } = cls.scalePivot;
        const pos = baked.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          pos.setXYZ(i, px + (pos.getX(i) - px) * s, py + (pos.getY(i) - py) * s, pz + (pos.getZ(i) - pz) * s);
        }
        pos.needsUpdate = true;
      }
      if (cls.clampMinY !== null && cls.clampMinY !== undefined) {
        const pos = baked.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          if (pos.getY(i) < cls.clampMinY) {
            pos.setY(i, cls.clampMinY);
          }
        }
        pos.needsUpdate = true;
        baked.computeVertexNormals();
      }
      bucket.geos.push(baked);
    });

    for (const bucket of buckets.values()) {
      this._emitMergedBucket(tag, bucket, created);
    }
    return created;
  }

  _emitMergedBucket(tag, bucket, created = null) {
    if (!bucket.geos.length) return;
    const mergedGeo = bucket.geos.length === 1
      ? bucket.geos[0]
      : mergeGeometries(bucket.geos, false);

    if (bucket.geos.length > 1) {
      for (let i = 0; i < bucket.geos.length; i++) bucket.geos[i].dispose();
    }
    if (!mergedGeo) return;
    if (bucket.cls.smoothNormals) {
      smoothSharedVertexNormals(mergedGeo);
    }

    const { mat, matName, cls } = bucket;
    mat.depthWrite = true;
    mat.transparent = false;
    if (matName.includes('alpha_atlas') || matName.includes('fence') || matName.includes('wire') || matName.includes('lattice')) {
      mat.alphaTest = Math.max(mat.alphaTest || 0, 0.36);
    }
    mat.side = (cls.isThinSheet || cls.isDoubleSided) ? THREE.DoubleSide : THREE.FrontSide;
    mat.roughness = Math.max(mat.roughness ?? 0.85, 0.72);
    if (mat.map && mat.map.anisotropy > 2) mat.map.anisotropy = 2;
    else if (mat.map && mat.map.anisotropy < Math.min(2, this.maxAnisotropy)) {
      mat.map.anisotropy = Math.min(2, this.maxAnisotropy);
    }
    mat.needsUpdate = true;

    const mesh = new THREE.Mesh(mergedGeo, mat);
    mesh.name = `${tag}_${matName || 'part'}`;
    mesh.castShadow = cls.isShadowCaster;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    this.group.add(mesh);
    this._disposables.push(mergedGeo);
    if (created) created.push({ mesh, geo: mergedGeo, matName, cls });
    if (cls.isGround) {
      this.groundMeshes.push(mesh);
      if (cls.extractCliffCollider) {
        const cliffGeo = buildSteepCliffColliderGeometry(mergedGeo, 0.72);
        if (cliffGeo) {
          const cliffCollider = new THREE.Mesh(cliffGeo);
          cliffCollider.name = `${mesh.name}_cliffCollider`;
          cliffCollider.matrixAutoUpdate = false;
          cliffCollider.updateMatrix();
          cliffCollider.updateMatrixWorld(true);
          this.obstacleMeshes.push(cliffCollider);
          this._disposables.push(cliffGeo);
        }
      }
    } else if (!cls.isVisualClutter) {
      this.obstacleMeshes.push(mesh);
    }
  }

  /**
   * Returns 'industrial' | 'speedway' | 'persian' | null for HUD subzone badge & vehicle density filtering.
   * @param {{ x: number, z: number }} pos
   */
  containsPoint(pos) {
    if (!pos) return null;
    const ind = this._districtBoxes.industrial;
    if (ind && pos.x >= ind.minX && pos.x <= ind.maxX && pos.z >= ind.minZ && pos.z <= ind.maxZ) {
      return 'industrial';
    }
    const sp = this._districtBoxes.speedway;
    if (sp && pos.x >= sp.minX && pos.x <= sp.maxX && pos.z >= sp.minZ && pos.z <= sp.maxZ) {
      return 'speedway';
    }
    const pr = this._districtBoxes.persian;
    if (pr && pos.x >= pr.minX && pos.x <= pr.maxX && pos.z >= pr.minZ && pos.z <= pr.maxZ) {
      return 'persian';
    }
    return null;
  }

  setActive(visible) {
    this.group.visible = Boolean(visible);
  }

  dispose() {
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i].dispose();
    }
    this._disposables.length = 0;
    this.groundMeshes.length = 0;
    this.obstacleMeshes.length = 0;
  }
}
