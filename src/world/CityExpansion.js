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

// Casa Coastal Metropolis placed strictly West of Main City's NW waterfront & scaled for Hero/vehicle proportions
const CASACITY_SPEC = {
  key: 'casa',
  centerX: -785,
  centerZ: -725,
  baseY: 1.65,
  scale: 27.0,
  yaw: -0.45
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
    this.bridgeGroundMeshes = [];
    this.bridgeObstacleMeshes = [];
    this.casaStreetMeshes = [];
    this.bridgeBoundingBox = new THREE.Box3();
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
    this._mountStraitBridges(assets?.bridge1?.scene, assets?.bridge2?.scene);
    if (assets?.casa?.scene) {
      this._mountCasaCity(assets.casa.scene);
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
      const role = cls.roleTag || (cls.isGround ? 'G' : (cls.isVisualClutter ? 'V' : 'O'));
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
  /**
   * Compact cached 128x128 procedural textures (asphalt, grass, and striped connector highway).
   * Neutral average luminance (~0.855) preserves vertexColor & OceanSystem sand color alignment.
   */
  _getCitySurfaceTex(kind) {
    this._citySurfaceTexCache = this._citySurfaceTexCache || {};
    if (this._citySurfaceTexCache[kind]) return this._citySurfaceTexCache[kind];
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Organic, stripe-free tileable base (~218 avg luminance matches OceanSystem detailTex ~0.855)
    ctx.fillStyle = '#dadcd6';
    ctx.fillRect(0, 0, size, size);
    const nDots = kind === 'grass' ? 2200 : 2600;
    for (let i = 0; i < nDots; i++) {
      const hx = (((Math.sin(i * 12.9898 + 1.7) * 43758.5453) % 1) + 1) % 1;
      const hy = (((Math.sin(i * 78.233 + 3.1) * 24634.6345) % 1) + 1) % 1;
      const x = hx * size;
      const y = hy * size;
      const t = i % 4;
      if (kind === 'grass') {
        ctx.fillStyle =
          t === 0 ? 'rgba(182,196,162,0.42)' :
          t === 1 ? 'rgba(226,232,212,0.40)' :
          t === 2 ? 'rgba(162,174,142,0.36)' : 'rgba(208,214,192,0.38)';
        const w = 1 + (i % 3);
        const h = 1 + ((i >> 1) % 3);
        ctx.fillRect(x, y, w, h);
        if (x + w > size) ctx.fillRect(x - size, y, w, h);
        if (y + h > size) ctx.fillRect(x, y - size, w, h);
      } else {
        ctx.fillStyle =
          t === 0 ? 'rgba(176,180,186,0.42)' :
          t === 1 ? 'rgba(236,238,242,0.38)' :
          t === 2 ? 'rgba(154,158,165,0.34)' : 'rgba(206,208,214,0.36)';
        const s = 1 + (i % 2);
        ctx.fillRect(x, y, s, s);
      }
    }

    if (kind === 'highway') {
      // Crisp stone curbs along edges (v near 0/1), solid white shoulders, dashed yellow double centerline
      ctx.fillStyle = '#474c54';
      ctx.fillRect(0, 0, size, 10);
      ctx.fillRect(0, size - 10, size, 10);
      ctx.fillStyle = '#d4d9df';
      ctx.fillRect(0, 12, size, 3);
      ctx.fillRect(0, size - 15, size, 3);
      ctx.fillStyle = '#e0b34c';
      for (let sx = 8; sx < size; sx += 32) {
        ctx.fillRect(sx, size * 0.5 - 3, 18, 2);
        ctx.fillRect(sx, size * 0.5 + 1, 18, 2);
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = kind === 'highway' ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this._disposables.push(tex);
    this._citySurfaceTexCache[kind] = tex;
    return tex;
  }

  /**
   * Align and mount a strait bridge model smoothly between shore road endpoints `(pA -> pB)`.
   * Road/sidewalk decks register for City BVH attachment AFTER OceanSystem so water stays open below.
   */
  _mountStraitBridge(sceneObj, spec) {
    if (!sceneObj) return;
    const dxL = spec.bL[0] - spec.aL[0];
    const dzL = spec.bL[2] - spec.aL[2];
    const lenL = Math.hypot(dxL, dzL);
    const dxW = spec.pB[0] - spec.pA[0];
    const dzW = spec.pB[2] - spec.pA[2];
    const lenW = Math.hypot(dxW, dzW);
    const scale = lenW / lenL;

    // Smooth elevation shear keeping towers plumb vertical while matching asymmetric shore heights & keeping deep piers grounded
    if (spec.shearSpan) {
      sceneObj.updateMatrixWorld(true);
      const { startX, endX, endLiftWorld, groundThresholdLocal = -34 } = spec.shearSpan;
      const liftLocal = endLiftWorld / scale;
      sceneObj.traverse((child) => {
        if (!child.isMesh || !child.geometry?.attributes?.position) return;
        const pos = child.geometry.attributes.position;
        const n = (child.name || '').toLowerCase();
        // Keep only deep seabed concrete pier footings anchored below seabed while lifting full deck, railings & towers cleanly
        const keepFootings = n.includes('concrette');
        const m = child.matrixWorld;
        const inv = m.clone().invert();
        const v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m);
          if (!keepFootings || v.y >= groundThresholdLocal) {
            const t = THREE.MathUtils.clamp((v.x - startX) / (endX - startX), 0, 1);
            v.y += liftLocal * t;
            v.applyMatrix4(inv);
            pos.setXYZ(i, v.x, v.y, v.z);
          }
        }
        pos.needsUpdate = true;
        child.geometry.computeVertexNormals();
      });
    }

    const ry = Math.atan2(dzL, dxL) - Math.atan2(dzW, dxW);
    const cos = Math.cos(ry);
    const sin = Math.sin(ry);
    const axW = (spec.aL[0] * cos + spec.aL[2] * sin) * scale;
    const azW = (-spec.aL[0] * sin + spec.aL[2] * cos) * scale;
    const posY = spec.pA[1] - spec.aL[1] * scale;

    sceneObj.name = spec.name;
    sceneObj.scale.setScalar(scale);
    sceneObj.rotation.set(0, ry, 0);
    sceneObj.position.set(spec.pA[0] - axW, posY, spec.pA[2] - azW);
    sceneObj.updateMatrixWorld(true);

    // Parabolic arch headroom lift keeping shore ends locked at beach level while giving boats clean open channel passage
    if (spec.archLiftWorld) {
      const ux = dxW / lenW;
      const uz = dzW / lenW;
      const liftMax = spec.archLiftWorld;
      const v = new THREE.Vector3();
      const inv = new THREE.Matrix4();
      sceneObj.traverse((child) => {
        if (!child.isMesh || !child.geometry?.attributes?.position) return;
        const pos = child.geometry.attributes.position;
        const m = child.matrixWorld;
        inv.copy(m).invert();
        for (let i = 0; i < pos.count; i++) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m);
          const t = THREE.MathUtils.clamp(((v.x - spec.pA[0]) * ux + (v.z - spec.pA[2]) * uz) / lenW, 0, 1);
          const tSpan = THREE.MathUtils.clamp((t - 0.10) / 0.80, 0, 1);
          v.y += liftMax * Math.pow(Math.sin(tSpan * Math.PI), 0.82);
          v.applyMatrix4(inv);
          pos.setXYZ(i, v.x, v.y, v.z);
        }
        pos.needsUpdate = true;
        child.geometry.computeVertexNormals();
        child.geometry.computeBoundingBox();
        child.geometry.computeBoundingSphere();
      });
    }

    let deckSlices = null;
    if (spec.fullSuspensionSeal) {
      let roadMesh = null;
      sceneObj.traverse((c) => {
        if (!roadMesh && c.isMesh && (c.name || '').toLowerCase().includes('road')) roadMesh = c;
      });
      if (roadMesh) deckSlices = this._collectBridgeDeckSlices(roadMesh, spec);
    }

    sceneObj.traverse((child) => {
      child.matrixAutoUpdate = false;
      child.updateMatrix();
      if (!child.isMesh) return;
      const n = (child.name || '').toLowerCase();
      const isDeck = n.includes('road');
      const isSidewalkWall = n.includes('sidewalk');
      child.castShadow = !isDeck;
      child.receiveShadow = true;
      child.frustumCulled = true;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m) continue;
        if (isDeck || isSidewalkWall) {
          m.side = THREE.DoubleSide;
          if (isDeck && spec.roadMatTweaks) Object.assign(m, spec.roadMatTweaks);
          else if (spec.archMatTweaks) Object.assign(m, spec.archMatTweaks);
        } else if (spec.archMatTweaks) {
          Object.assign(m, spec.archMatTweaks);
        }
        if (m.map && m.map.anisotropy < 4) m.map.anisotropy = Math.min(4, this.maxAnisotropy);
      }
      if (isDeck || (isSidewalkWall && spec.fullSuspensionSeal)) {
        this.bridgeGroundMeshes.push(child);
      } else if (spec.fullSuspensionSeal && deckSlices) {
        const obsMesh = this._buildBridgeCarvedObstacle(child, spec, deckSlices);
        if (obsMesh) this.bridgeObstacleMeshes.push(obsMesh);
      } else {
        this.bridgeObstacleMeshes.push(child);
      }
      this.bridgeBoundingBox.expandByObject(child);
    });

    // Seal center median slot, widened Main junction, sidewalks, and outer barriers cleanly
    if (spec.fullSuspensionSeal && deckSlices) {
      const roadMesh = this.bridgeGroundMeshes.find((m) => (m.name || '').toLowerCase().includes('road') && sceneObj.getObjectById(m.id));
      if (roadMesh) this._buildFullSuspensionDeckAndBarriers(roadMesh, spec, deckSlices);
    } else if (spec.fillMedianSlot) {
      const roadMesh = this.bridgeGroundMeshes.find((m) => (m.name || '').toLowerCase().includes('road') && sceneObj.getObjectById(m.id));
      if (roadMesh?.geometry?.attributes?.position) {
        const pos = roadMesh.geometry.attributes.position;
        const v = new THREE.Vector3();
        const buckets = new Map();
        const zMidW = spec.fillMedianSlot.zMidLocal;
        for (let i = 0; i < pos.count; i++) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(roadMesh.matrixWorld);
          const bx = Math.round(v.x * 0.5) * 2;
          const prev = buckets.get(bx);
          if (!prev || v.y > prev.y) buckets.set(bx, { x: v.x, y: v.y, z: v.z });
        }
        const pts = Array.from(buckets.values()).sort((a, b) => a.x - b.x);
        if (pts.length >= 2) {
          const ux = (spec.pB[0] - spec.pA[0]) / lenW;
          const uz = (spec.pB[2] - spec.pA[2]) / lenW;
          const nx = -uz, nz = ux;
          const halfW = spec.fillMedianSlot.halfWidthWorld;
          const mPos = [], mIdx = [];
          for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            const tChord = ((p.x - spec.pA[0]) * ux + (p.z - spec.pA[2]) * uz) / lenW;
            const cz = spec.pA[2] + (spec.pB[2] - spec.pA[2]) * tChord + zMidW * scale;
            const cx = spec.pA[0] + (spec.pB[0] - spec.pA[0]) * tChord;
            mPos.push(cx - nx * halfW, p.y - 0.01, cz - nz * halfW);
            mPos.push(cx + nx * halfW, p.y - 0.01, cz + nz * halfW);
            if (i < pts.length - 1) {
              const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
              mIdx.push(a, c, b, b, c, d);
            }
          }
          // Cap cleanly onto shore road edge without intruding into cross-highway traffic
          const baseM = mPos.length / 3 - 2;
          mPos.push(spec.pB[0] + ux * 0.4 - nx * halfW, spec.pB[1] + 0.01, spec.pB[2] + uz * 0.4 - nz * halfW);
          mPos.push(spec.pB[0] + ux * 0.4 + nx * halfW, spec.pB[1] + 0.01, spec.pB[2] + uz * 0.4 + nz * halfW);
          mIdx.push(baseM, baseM + 2, baseM + 1, baseM + 1, baseM + 2, baseM + 3);
          const mGeo = new THREE.BufferGeometry();
          mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mPos, 3));
          mGeo.setIndex(mIdx);
          mGeo.computeVertexNormals();
          const mMat = new THREE.MeshStandardMaterial({ color: 0x565a62, roughness: 0.9, side: THREE.DoubleSide });
          const mMesh = new THREE.Mesh(mGeo, mMat);
          mMesh.name = `${spec.name}_MedianDeck`;
          mMesh.receiveShadow = true;
          mMesh.matrixAutoUpdate = false;
          mMesh.updateMatrix();
          this.group.add(mMesh);
          this.bridgeGroundMeshes.push(mMesh);
          this.bridgeBoundingBox.expandByObject(mMesh);
          this._disposables.push(mGeo, mMat);
        }
      }
    }

    if (spec.caissonLocal) {
      let cx = (spec.caissonLocal[0] * cos + spec.caissonLocal[2] * sin) * scale + sceneObj.position.x;
      let cz = (-spec.caissonLocal[0] * sin + spec.caissonLocal[2] * cos) * scale + sceneObj.position.z;
      const ux = dxW / lenW, uz = dzW / lenW;
      const rx = -uz, rz = ux;
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, minLegY = Infinity;
      const v = new THREE.Vector3();
      for (const m of this.bridgeObstacleMeshes) {
        if (!sceneObj.getObjectById(m.id) || !m.geometry?.attributes?.position) continue;
        const pos = m.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m.matrixWorld);
          const u = (v.x - cx) * ux + (v.z - cz) * uz;
          const w = (v.x - cx) * rx + (v.z - cz) * rz;
          if (Math.abs(u) > 3.6 || Math.abs(w) > 12.0 || v.y > 9.2) continue;
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (w < minV) minV = w;
          if (w > maxV) maxV = w;
          if (v.y < minLegY) minLegY = v.y;
        }
      }
      const pierL = Number.isFinite(minU) ? THREE.MathUtils.clamp((maxU - minU) + 1.2, 3.6, 5.4) : 4.2;
      const pierW = Number.isFinite(minV) ? THREE.MathUtils.clamp((maxV - minV) + 1.6, 12.5, 17.5) : 14.5;
      const midU = Number.isFinite(minU) ? (minU + maxU) * 0.5 : 0;
      const midV = Number.isFinite(minV) ? (minV + maxV) * 0.5 : 0;
      cx += ux * midU + rx * midV;
      cz += uz * midU + rz * midV;
      const botY = -4.5;
      const topY = Number.isFinite(minLegY) ? THREE.MathUtils.clamp(minLegY + 1.8, 7.6, 9.4) : 8.4;
      const caissonH = topY - botY;
      const yawChord = Math.atan2(-uz, ux);

      const cGeo = new THREE.BoxGeometry(pierL, caissonH, pierW);
      const cMat = new THREE.MeshStandardMaterial({ color: 0x3b4047, roughness: 0.94, metalness: 0.04 });
      const cMesh = new THREE.Mesh(cGeo, cMat);
      cMesh.name = `${spec.name}_CaissonPier`;
      cMesh.position.set(cx, botY + caissonH * 0.5, cz);
      cMesh.rotation.y = yawChord;
      cMesh.castShadow = true;
      cMesh.receiveShadow = true;
      cMesh.matrixAutoUpdate = false;
      cMesh.updateMatrix();
      this.group.add(cMesh);
      this.bridgeObstacleMeshes.push(cMesh);
      this.bridgeBoundingBox.expandByObject(cMesh);

      // Stepped heavy marine footing collar around waterline
      const fGeo = new THREE.BoxGeometry(pierL + 1.6, 4.2, pierW + 1.8);
      const fMesh = new THREE.Mesh(fGeo, cMat);
      fMesh.name = `${spec.name}_CaissonFooting`;
      fMesh.position.set(cx, -2.5, cz);
      fMesh.rotation.y = yawChord;
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      fMesh.matrixAutoUpdate = false;
      fMesh.updateMatrix();
      this.group.add(fMesh);
      this.bridgeObstacleMeshes.push(fMesh);
      this.bridgeBoundingBox.expandByObject(fMesh);
      this._disposables.push(cGeo, fGeo, cMat);
    }

    const deckMeshForWall = this.bridgeGroundMeshes.find((m) => (m.name || '').toLowerCase().includes('road') && sceneObj.getObjectById(m.id));
    if (deckMeshForWall && !spec.fullSuspensionSeal) {
      this._buildBridgeSideBarriers(deckMeshForWall, spec);
    }

    this.group.add(sceneObj);
  }

  /**
   * Builds invisible solid side-curtain barriers tracing exact topological outer deck edges
   * of straight or S-curved bridges so hero/bikes never enter side troughs or phase under spans,
   * while keeping shore road mouths and center boat channels open.
   */
  _buildBridgeSideBarriers(roadMesh, spec) {
    const geom = roadMesh?.geometry;
    const pos = geom?.attributes?.position;
    if (!pos) return;
    const dx = spec.pB[0] - spec.pA[0];
    const dz = spec.pB[2] - spec.pA[2];
    const len = Math.hypot(dx, dz);
    if (len < 1) return;
    const ux = dx / len, uz = dz / len;

    const index = geom.index;
    const triCount = index ? index.count / 3 : pos.count / 3;
    const worldPts = new Float32Array(pos.count * 3);
    const vKeys = new Array(pos.count);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(roadMesh.matrixWorld);
      worldPts[i * 3] = v.x;
      worldPts[i * 3 + 1] = v.y;
      worldPts[i * 3 + 2] = v.z;
      vKeys[i] = `${Math.round(v.x * 10)},${Math.round(v.y * 10)},${Math.round(v.z * 10)}`;
    }

    // Count edges by quantized world position so UV-split outer road borders are detected cleanly
    const edgeMap = new Map();
    const addEdge = (a, b) => {
      const ka = vKeys[a], kb = vKeys[b];
      if (ka === kb) return;
      const eKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const prev = edgeMap.get(eKey);
      if (prev) prev.count++;
      else edgeMap.set(eKey, { a, b, count: 1 });
    };
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      addEdge(i0, i1);
      addEdge(i1, i2);
      addEdge(i2, i0);
    }

    // Precompute flat XZ triangles of roadMesh for O(N) exact outer-border vs interior-seam classification
    const triBoxes = new Float32Array(triCount * 4);
    const triPts = new Float32Array(triCount * 6);
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      const x0 = worldPts[i0 * 3], z0 = worldPts[i0 * 3 + 2];
      const x1 = worldPts[i1 * 3], z1 = worldPts[i1 * 3 + 2];
      const x2 = worldPts[i2 * 3], z2 = worldPts[i2 * 3 + 2];
      triPts[t * 6] = x0; triPts[t * 6 + 1] = z0;
      triPts[t * 6 + 2] = x1; triPts[t * 6 + 3] = z1;
      triPts[t * 6 + 4] = x2; triPts[t * 6 + 5] = z2;
      triBoxes[t * 4] = Math.min(x0, x1, x2);
      triBoxes[t * 4 + 1] = Math.max(x0, x1, x2);
      triBoxes[t * 4 + 2] = Math.min(z0, z1, z2);
      triBoxes[t * 4 + 3] = Math.max(z0, z1, z2);
    }
    const pointOnRoadXZ = (px, pz) => {
      for (let t = 0; t < triCount; t++) {
        const b = t * 4;
        if (px < triBoxes[b] || px > triBoxes[b + 1] || pz < triBoxes[b + 2] || pz > triBoxes[b + 3]) continue;
        const p = t * 6;
        const ax = triPts[p], az = triPts[p + 1];
        const bx = triPts[p + 2], bz = triPts[p + 3];
        const cx = triPts[p + 4], cz = triPts[p + 5];
        const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
        const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz);
        const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az);
        if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
      }
      return false;
    };

    const wPos = [], wIdx = [];
    if (spec.railHalfWidth) {
      // Straight suspension bridge: continuous inner-curb guardrails using actual per-slice deck Y
      const rx = -uz, rz = ux;
      const latCenter = spec.railCenterOffset || 0;
      // Collect sorted slice Y points directly from road vertices so arch deck height never has gaps
      const slicePts = [];
      for (let i = 0; i < pos.count; i++) {
        const vx = worldPts[i * 3], vy = worldPts[i * 3 + 1], vz = worldPts[i * 3 + 2];
        const ts = THREE.MathUtils.clamp(((vx - spec.pA[0]) * ux + (vz - spec.pA[2]) * uz) / len, 0, 1);
        const bi = Math.round(ts * 24);
        const existing = slicePts[bi];
        if (!existing || vy > existing.y) slicePts[bi] = { t: ts, y: vy };
      }
      const railSlices = slicePts.filter(Boolean).sort((a, b) => a.t - b.t);
      if (railSlices.length >= 2) {
        for (const sideSign of [-1, 1]) {
          const startV = wPos.length / 3;
          for (let s = 0; s < railSlices.length; s++) {
            const { t, y: yDeck } = railSlices[s];
            const cx = spec.pA[0] + dx * t + rx * (latCenter + sideSign * spec.railHalfWidth);
            const cz = spec.pA[2] + dz * t + rz * (latCenter + sideSign * spec.railHalfWidth);
            const isShore = t < 0.14 || t > 0.86;
            wPos.push(cx, isShore ? yDeck - 3.0 : yDeck - 1.4, cz, cx, yDeck + 2.4, cz);
            if (s < railSlices.length - 1) {
              const p0 = startV + s * 2;
              wIdx.push(p0, p0 + 1, p0 + 2, p0 + 1, p0 + 3, p0 + 2);
            }
          }
        }
      }
    } else {
      // Detect exact full-width angled mouth centers & tangents using deck elevation near each shore landing
      let aSumX = 0, aSumZ = 0, aCnt = 0;
      let a2SumX = 0, a2SumZ = 0, a2Cnt = 0;
      let bSumX = 0, bSumZ = 0, bCnt = 0;
      let b2SumX = 0, b2SumZ = 0, b2Cnt = 0;
      for (let i = 0; i < pos.count; i++) {
        const vx = worldPts[i * 3], vy = worldPts[i * 3 + 1], vz = worldPts[i * 3 + 2];
        const ts = ((vx - spec.pA[0]) * ux + (vz - spec.pA[2]) * uz) / len;
        if (ts < 0.12) {
          if (vy <= spec.pA[1] + 0.14) { aSumX += vx; aSumZ += vz; aCnt++; }
          else if (vy >= spec.pA[1] + 0.35 && vy <= spec.pA[1] + 1.25) { a2SumX += vx; a2SumZ += vz; a2Cnt++; }
        }
        if (ts > 0.88) {
          if (vy <= spec.pB[1] + 0.14) { bSumX += vx; bSumZ += vz; bCnt++; }
          else if (vy >= spec.pB[1] + 0.35 && vy <= spec.pB[1] + 1.25) { b2SumX += vx; b2SumZ += vz; b2Cnt++; }
        }
      }
      let dirAx = ux, dirAz = uz;
      if (aCnt > 0 && a2Cnt > 0) {
        const vx = a2SumX / a2Cnt - aSumX / aCnt;
        const vz = a2SumZ / a2Cnt - aSumZ / aCnt;
        const vL = Math.hypot(vx, vz) || 1;
        dirAx = vx / vL; dirAz = vz / vL;
      }
      let dirBx = ux, dirBz = uz;
      if (bCnt > 0 && b2Cnt > 0) {
        const vx = bSumX / bCnt - b2SumX / b2Cnt;
        const vz = bSumZ / bCnt - b2SumZ / b2Cnt;
        const vL = Math.hypot(vx, vz) || 1;
        dirBx = vx / vL; dirBz = vz / vL;
      }

      // Build flush beveled entry aprons at both shore mouths so bikes/hero glide above any under-slab lip
      if (spec.addApproachAprons) {
        this._buildBridgeApproachAprons(roadMesh, worldPts, spec, len, ux, uz, dirAx, dirAz, dirBx, dirBz);
      }

      for (const edge of edgeMap.values()) {
        if (edge.count !== 1) continue;
        const ax = worldPts[edge.a * 3], ay = worldPts[edge.a * 3 + 1], az = worldPts[edge.a * 3 + 2];
        const bx = worldPts[edge.b * 3], by = worldPts[edge.b * 3 + 1], bz = worldPts[edge.b * 3 + 2];
        const eLen = Math.hypot(bx - ax, bz - az);
        if (eLen < 0.25) continue;
        const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5, mz = (az + bz) * 0.5;
        const tChord = THREE.MathUtils.clamp(((mx - spec.pA[0]) * ux + (mz - spec.pA[2]) * uz) / len, 0, 1);

        const enx = -(bz - az) / eLen;
        const enz = (bx - ax) / eLen;
        const hasPlus = pointOnRoadXZ(mx + enx * 1.15, mz + enz * 1.15);
        const hasMinus = pointOnRoadXZ(mx - enx * 1.15, mz - enz * 1.15);
        // Skip interior UV seams, cross-road joints, and narrow median slots
        if (hasPlus === hasMinus) continue;

        // Outward normal points OFF the bridge road edge; skip entire ~15m entrance/exit mouth caps
        const outSign = hasPlus ? -1 : 1;
        const outX = enx * outSign;
        const outZ = enz * outSign;
        if (tChord < 0.08 && my <= spec.pA[1] + 0.28 && (outX * dirAx + outZ * dirAz) < -0.45) continue;
        if (tChord > 0.92 && my <= spec.pB[1] + 0.28 && (outX * dirBx + outZ * dirBz) > 0.45) continue;

        const inward = hasPlus ? 0.40 : -0.40;
        const ox = enx * inward, oz = enz * inward;
        const isShoreApproach = tChord < 0.20 || tChord > 0.80;
        const botA = isShoreApproach ? -1.5 : ay - 1.3;
        const botB = isShoreApproach ? -1.5 : by - 1.3;
        const topA = ay + 1.85;
        const topB = by + 1.85;
        const p0 = wPos.length / 3;
        wPos.push(ax + ox, botA, az + oz, ax + ox, topA, az + oz, bx + ox, botB, bz + oz, bx + ox, topB, bz + oz);
        wIdx.push(p0, p0 + 1, p0 + 2, p0 + 1, p0 + 3, p0 + 2);
      }
    }
    if (!wIdx.length) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
    geo.setIndex(wIdx);
    const mat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `${spec.name}_SideBarrierCollider`;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    this.bridgeObstacleMeshes.push(mesh);
    this._disposables.push(geo, mat);
  }

  _buildBridgeApproachAprons(roadMesh, worldPts, spec, len, ux, uz, dirAx, dirAz, dirBx, dirBz) {
    const pos = roadMesh?.geometry?.attributes?.position;
    if (!pos) return;
    const pPos = [], pIdx = [];
    const buildEndApron = (isStart, dxIn, dzIn) => {
      let cx = 0, cz = 0, cnt = 0;
      const baseY = isStart ? spec.pA[1] : spec.pB[1];
      const pts = [];
      for (let i = 0; i < pos.count; i++) {
        const vx = worldPts[i * 3], vy = worldPts[i * 3 + 1], vz = worldPts[i * 3 + 2];
        const ts = ((vx - spec.pA[0]) * ux + (vz - spec.pA[2]) * uz) / len;
        if ((isStart ? ts < 0.12 : ts > 0.88) && vy <= baseY + 0.14) {
          cx += vx; cz += vz; cnt++;
          pts.push(vx, vz);
        }
      }
      if (!cnt) return;
      cx /= cnt; cz /= cnt;
      // Find actual outer left/right corners of the angled bridge mouth
      const lx = -dzIn, lz = dxIn;
      let minL = Infinity, maxL = -Infinity, ax0 = cx, az0 = cz, ax1 = cx, az1 = cz;
      for (let i = 0; i < pts.length; i += 2) {
        const lat = (pts[i] - cx) * lx + (pts[i + 1] - cz) * lz;
        if (lat < minL) { minL = lat; ax0 = pts[i]; az0 = pts[i + 1]; }
        if (lat > maxL) { maxL = lat; ax1 = pts[i]; az1 = pts[i + 1]; }
      }
      if (maxL - minL < 2.0) return;
      // Inset slightly (0.4m) inside curbs so aprons stay strictly inside carriageway width
      const s0x = ax0 + lx * 0.4, s0z = az0 + lz * 0.4;
      const s1x = ax1 - lx * 0.4, s1z = az1 - lz * 0.4;

      const ox = isStart ? -dxIn : dxIn;
      const oz = isStart ? -dzIn : dzIn;
      const baseV = pPos.length / 3;
      const topY = baseY + 0.02;
      const botY = baseY - 0.55;
      pPos.push(
        s0x - ox * 0.6, topY, s0z - oz * 0.6,
        s1x - ox * 0.6, topY, s1z - oz * 0.6,
        s0x + ox * 6.5, botY, s0z + oz * 6.5,
        s1x + ox * 6.5, botY, s1z + oz * 6.5
      );
      pIdx.push(baseV, baseV + 2, baseV + 1, baseV + 1, baseV + 2, baseV + 3);
    };

    buildEndApron(true, dirAx, dirAz);
    buildEndApron(false, dirBx, dirBz);
    if (!pIdx.length) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pPos, 3));
    geo.setIndex(pIdx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `${spec.name}_ApproachAprons`;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    // Registered strictly as walkable/drivable ground (never an obstacle)
    this.bridgeGroundMeshes.push(mesh);
    this.bridgeBoundingBox.expandByObject(mesh);
    this._disposables.push(geo, mat);
  }

  _collectBridgeDeckSlices(roadMesh, spec, numSlices = 48) {
    const pos = roadMesh?.geometry?.attributes?.position;
    if (!pos) return null;
    const dx = spec.pB[0] - spec.pA[0];
    const dz = spec.pB[2] - spec.pA[2];
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len;
    const rx = -uz, rz = ux;

    const raw = Array.from({ length: numSlices + 1 }, () => null);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(roadMesh.matrixWorld);
      const ts = THREE.MathUtils.clamp(((v.x - spec.pA[0]) * ux + (v.z - spec.pA[2]) * uz) / len, 0, 1);
      const bi = Math.min(numSlices, Math.max(0, Math.round(ts * numSlices)));
      const lat = (v.x - spec.pA[0]) * rx + (v.z - spec.pA[2]) * rz;
      let b = raw[bi];
      if (!b) b = raw[bi] = { t: bi / numSlices, y: v.y, minLat: lat, maxLat: lat, lats: [] };
      if (v.y > b.y) b.y = v.y;
      if (lat < b.minLat) b.minLat = lat;
      if (lat > b.maxLat) b.maxLat = lat;
      b.lats.push(lat);
    }

    const slices = raw.map((b, i) => {
      if (!b) return null;
      const mid = (b.minLat + b.maxLat) * 0.5;
      let innerLeft = mid - 1.4;
      let innerRight = mid + 1.4;
      if (b.maxLat - b.minLat >= 5.5) {
        innerLeft = -Infinity;
        innerRight = Infinity;
        for (let k = 0; k < b.lats.length; k++) {
          const l = b.lats[k];
          if (l <= mid - 0.15 && l > innerLeft) innerLeft = l;
          if (l >= mid + 0.15 && l < innerRight) innerRight = l;
        }
        if (!Number.isFinite(innerLeft)) innerLeft = mid - 1.5;
        if (!Number.isFinite(innerRight)) innerRight = mid + 1.5;
      }
      return { t: i / numSlices, y: b.y, minLat: b.minLat, maxLat: b.maxLat, innerLeft, innerRight, valid: b.maxLat - b.minLat >= 5.5 };
    });

    // Linearly interpolate missing/partial slices smoothly between consecutive full dual-lane cross-sections
    const validIdx = [];
    for (let i = 0; i <= numSlices; i++) {
      if (slices[i]?.valid) validIdx.push(i);
    }
    if (!validIdx.length) return null;
    for (let i = 0; i <= numSlices; i++) {
      if (slices[i]?.valid) continue;
      let prevIdx = validIdx[0], nextIdx = validIdx[validIdx.length - 1];
      for (let k = 0; k < validIdx.length; k++) {
        if (validIdx[k] < i) prevIdx = validIdx[k];
        if (validIdx[k] > i) { nextIdx = validIdx[k]; break; }
      }
      const span = nextIdx - prevIdx;
      const a = span > 0 ? THREE.MathUtils.clamp((i - prevIdx) / span, 0, 1) : 0;
      const pRef = slices[prevIdx], nRef = slices[nextIdx];
      const interpY = span > 0
        ? THREE.MathUtils.lerp(pRef.y, nRef.y, a)
        : THREE.MathUtils.lerp(spec.pA[1], spec.pB[1], i / numSlices);
      const y = slices[i] ? slices[i].y : interpY;
      slices[i] = {
        t: i / numSlices,
        y: i === 0 ? spec.pA[1] : (i === numSlices ? Math.max(y, 30.39) : y),
        minLat: THREE.MathUtils.lerp(pRef.minLat, nRef.minLat, a),
        maxLat: THREE.MathUtils.lerp(pRef.maxLat, nRef.maxLat, a),
        innerLeft: THREE.MathUtils.lerp(pRef.innerLeft, nRef.innerLeft, a),
        innerRight: THREE.MathUtils.lerp(pRef.innerRight, nRef.innerRight, a)
      };
    }
    slices[0].y = spec.pA[1];
    slices[numSlices].y = Math.max(slices[numSlices].y, 30.39);
    return slices;
  }

  _buildBridgeCarvedObstacle(mesh, spec, slices) {
    const geom = mesh?.geometry;
    const pos = geom?.attributes?.position;
    if (!pos) return null;
    mesh.updateMatrixWorld(true);
    const idx = geom.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    const dx = spec.pB[0] - spec.pA[0];
    const dz = spec.pB[2] - spec.pA[2];
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len;
    const rx = -uz, rz = ux;
    const nS = slices.length - 1;

    const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
    const outPos = [];
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      v0.set(pos.getX(i0), pos.getY(i0), pos.getZ(i0)).applyMatrix4(mesh.matrixWorld);
      v1.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(mesh.matrixWorld);
      v2.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(mesh.matrixWorld);

      const cx = (v0.x + v1.x + v2.x) / 3;
      const cy = (v0.y + v1.y + v2.y) / 3;
      const cz = (v0.z + v1.z + v2.z) / 3;
      const ts = ((cx - spec.pA[0]) * ux + (cz - spec.pA[2]) * uz) / len;
      if (ts >= -0.04 && ts <= 1.04) {
        const s = slices[Math.min(nS, Math.max(0, Math.round(ts * nS)))];
        const lat = (cx - spec.pA[0]) * rx + (cz - spec.pA[2]) * rz;
        const isMouth = ts < 0.05 || ts > 0.95;
        const latPad = isMouth ? 0.65 : 0.35;
        const topPad = isMouth ? 2.45 : 2.15;
        if (lat >= s.minLat - latPad && lat <= s.maxLat + latPad && cy >= s.y - 0.85 && cy <= s.y + topPad) {
          continue;
        }
      }
      outPos.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
    }
    if (!outPos.length) return null;
    const oGeo = new THREE.BufferGeometry();
    oGeo.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
    const oMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    const oMesh = new THREE.Mesh(oGeo, oMat);
    oMesh.name = `${mesh.name}_ObstacleCollider`;
    oMesh.matrixAutoUpdate = false;
    oMesh.updateMatrix();
    this.group.add(oMesh);
    this._disposables.push(oGeo, oMat);
    return oMesh;
  }

  _buildFullSuspensionDeckAndBarriers(roadMesh, spec, slices) {
    const dx = spec.pB[0] - spec.pA[0];
    const dz = spec.pB[2] - spec.pA[2];
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len;
    const rx = -uz, rz = ux;
    const first = slices[0], last = slices[slices.length - 1];

    // 1. Dark asphalt split-approach filler strictly inside Main V-split (t >= 0.76); center grate stays clean
    const medSlices = [
      ...slices.filter((s) => s.t >= 0.76).map((s) => ({
        t: s.t,
        y: s.y - 0.04,
        left: s.innerLeft + 0.35,
        right: s.innerRight - 0.35
      })),
      { t: 1.004, y: 30.36, left: last.minLat, right: last.maxLat }
    ];
    const mPos = [], mIdx = [];
    for (let i = 0; i < medSlices.length; i++) {
      const s = medSlices[i];
      const bx = spec.pA[0] + dx * s.t, bz = spec.pA[2] + dz * s.t;
      mPos.push(bx + rx * s.left, s.y, bz + rz * s.left, bx + rx * s.right, s.y, bz + rz * s.right);
      if (i < medSlices.length - 1) {
        const a = i * 2;
        mIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mPos, 3));
    mGeo.setIndex(mIdx);
    mGeo.computeVertexNormals();
    const mMat = new THREE.MeshStandardMaterial({ color: 0x353940, roughness: 0.92, side: THREE.DoubleSide });
    const mMesh = new THREE.Mesh(mGeo, mMat);
    mMesh.name = `${spec.name}_MedianDeck`;
    mMesh.receiveShadow = true;
    mMesh.matrixAutoUpdate = false;
    mMesh.updateMatrix();
    this.group.add(mMesh);
    this.bridgeGroundMeshes.push(mMesh);
    this.bridgeBoundingBox.expandByObject(mMesh);
    this._disposables.push(mGeo, mMat);

    // 2. Invisible full-width support deck collider (-1.35..+1.35 outside road edges + entry aprons)
    const deckSlices = [
      { t: -0.025, y: spec.pA[1] - 0.35, minLat: first.minLat, maxLat: first.maxLat },
      ...slices,
      { t: 1.028, y: 30.39, minLat: last.minLat, maxLat: last.maxLat }
    ];
    const dPos = [], dIdx = [];
    for (let i = 0; i < deckSlices.length; i++) {
      const s = deckSlices[i];
      const bx = spec.pA[0] + dx * s.t, bz = spec.pA[2] + dz * s.t;
      const yFloor = s.y - 0.015;
      dPos.push(
        bx + rx * (s.minLat - 1.35), yFloor, bz + rz * (s.minLat - 1.35),
        bx + rx * (s.maxLat + 1.35), yFloor, bz + rz * (s.maxLat + 1.35)
      );
      if (i < deckSlices.length - 1) {
        const a = i * 2;
        dIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute('position', new THREE.Float32BufferAttribute(dPos, 3));
    dGeo.setIndex(dIdx);
    dGeo.computeVertexNormals();
    const dMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    const dMesh = new THREE.Mesh(dGeo, dMat);
    dMesh.name = `${spec.name}_FullDeckCollider`;
    dMesh.matrixAutoUpdate = false;
    dMesh.updateMatrix();
    this.group.add(dMesh);
    this.bridgeGroundMeshes.push(dMesh);
    this.bridgeBoundingBox.expandByObject(dMesh);
    this._disposables.push(dGeo, dMat);

    // 3. Outer parapet side barriers tracking true lane edges cleanly from t=0.02..0.98 (mouths open!)
    const wPos = [], wIdx = [];
    const nEnd = slices.length - 1;
    for (const isRight of [false, true]) {
      const baseV = wPos.length / 3;
      let countS = 0;
      for (let i = 1; i <= nEnd - 1; i++) {
        const s = slices[i];
        const bx = spec.pA[0] + dx * s.t, bz = spec.pA[2] + dz * s.t;
        const lat = isRight ? s.maxLat + 0.15 : s.minLat - 0.15;
        const cx = bx + rx * lat, cz = bz + rz * lat;
        const isShore = s.t < 0.14 || s.t > 0.86;
        wPos.push(cx, isShore ? s.y - 3.0 : s.y - 1.5, cz, cx, s.y + 2.5, cz);
        if (countS > 0) {
          const p0 = baseV + (countS - 1) * 2;
          wIdx.push(p0, p0 + 1, p0 + 2, p0 + 1, p0 + 3, p0 + 2);
        }
        countS++;
      }
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
    wGeo.setIndex(wIdx);
    const wMat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    const wMesh = new THREE.Mesh(wGeo, wMat);
    wMesh.name = `${spec.name}_SideBarrierCollider`;
    wMesh.matrixAutoUpdate = false;
    wMesh.updateMatrix();
    this.group.add(wMesh);
    this.bridgeObstacleMeshes.push(wMesh);
    this._disposables.push(wGeo, wMat);
  }

  _mountStraitBridges(bridge1Scene, bridge2Scene) {
    // 1. South Crossing (`bridge_road_lowpoly.glb`):
    // Real bridge ends tuck cleanly into natural golden beach sand berms hugging Main SW highway (-428, -163) & Casa SE road (-564, -133)
    this._mountStraitBridge(bridge1Scene, {
      name: 'South_Strait_Arch_Bridge',
      aL: [-178.7, 0.22, 72.5],
      bL: [208.5, 0.24, 0.0],
      pA: [-660.5, 1.66, -3.5],
      pB: [-428, 1.66, -163],
      archLiftWorld: 6.8,
      addApproachAprons: true,
      caissonLocal: [0, 0, 0],
      archMatTweaks: { color: new THREE.Color(0xd2b5b0), roughness: 0.72 },
      roadMatTweaks: { color: new THREE.Color(0xffffff), emissive: new THREE.Color(0x1b1e24), emissiveIntensity: 0.45, roughness: 0.86 }
    });

    // 2. Far-North Crossing (~460m North, `bridge_road_lowpoly_2.glb`):
    // Casa NE coastal sand-hugged street (-305.75, -631.85) <-> outer West edge of Main City North 4-lane highway (-36.2, 30.48, -600)
    this._mountStraitBridge(bridge2Scene, {
      name: 'North_Strait_Suspension_Bridge',
      aL: [-421.24, -16.56, -2.18],
      bL: [407.25, -16.56, 0.22],
      pA: [-305.75, 1.66, -631.85],
      pB: [-36.2, 30.48, -600],
      shearSpan: { startX: -421.24, endX: 407.25, endLiftWorld: 32.31, groundThresholdLocal: -34 },
      fullSuspensionSeal: true
    });
  }

  /**
   * Attach strait bridge decks and piers into City's unified SpatialBVH after OceanSystem finishes beach carving.
   */
  attachBridgesToCity(city) {
    if (!city || (!this.bridgeGroundMeshes.length && !this.bridgeObstacleMeshes.length)) return;
    city.attachExternalEnvironment(this.bridgeGroundMeshes, this.bridgeObstacleMeshes, this.bridgeBoundingBox);
  }

  /**
   * Mount Casa City West of Main City (`(-650, 1.65, -655)`).
   * Assigns world-XZ UVs + procedural asphalt/grass textures, refines `Casa_urban_base` greenery
   * & color-matched sand beaches so Casa City stands cleanly across the ocean channel via twin bridges.
   */
  _mountCasaCity(sceneObj) {
    const tmpWrap = new THREE.Group();
    tmpWrap.position.set(CASACITY_SPEC.centerX, CASACITY_SPEC.baseY, CASACITY_SPEC.centerZ);
    tmpWrap.rotation.y = CASACITY_SPEC.yaw;
    tmpWrap.scale.setScalar(CASACITY_SPEC.scale);
    tmpWrap.add(sceneObj);
    tmpWrap.updateMatrixWorld(true);

    const asphaltTex = this._getCitySurfaceTex('asphalt');
    const grassTex = this._getCitySurfaceTex('grass');
    const makeMat = (color, roughness, doubleSide = false, map = null) => {
      const m = new THREE.MeshStandardMaterial({
        color,
        map,
        roughness,
        metalness: 0.03,
        side: doubleSide ? THREE.DoubleSide : THREE.FrontSide
      });
      this._disposables.push(m);
      return m;
    };
    const matStreet = makeMat(0x3b4048, 0.87, true, asphaltTex);
    matStreet.name = 'casa_street';
    const matLot = makeMat(0x525760, 0.91, true, asphaltTex);
    const matYard = makeMat(0x52623c, 0.94, true, grassTex);
    const matRoof = makeMat(0x61554b, 0.88, false, null);

    // Fine 224x224 urban base grid: flat olive green lawns inside blocks, clean 1-step drop under OceanSystem's 2m beach skirt
    const uMinX = -12.0, uMaxX = 21.5, uMinZ = -23.5, uMaxZ = 25.5;
    const gN = 224;
    const occ = new Float32Array(gN * gN);
    const invWrap = tmpWrap.matrixWorld.clone().invert();
    const tmpM = new THREE.Matrix4();
    const tmpV = new THREE.Vector3();
    const tmpWorld = new THREE.Vector3();

    sceneObj.traverse((child) => {
      if (!child.isMesh || !child.material) return;
      const n = (child.name || '').toLowerCase();
      const isGroundMesh =
        n.includes('yard') || n.includes('parking') || n.includes('concrete') || n.includes('street');
      if (!n.includes('plane001') && child.geometry?.attributes?.position) {
        const pAttr = child.geometry.attributes.position;
        if (n.includes('facade') || n.includes('roof') || isGroundMesh) {
          tmpM.copy(invWrap).multiply(child.matrixWorld);
          for (let i = 0; i < pAttr.count; i += 2) {
            tmpV.set(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i)).applyMatrix4(tmpM);
            const ix = Math.floor(((tmpV.x - uMinX) / (uMaxX - uMinX)) * (gN - 1));
            const iz = Math.floor(((tmpV.z - uMinZ) / (uMaxZ - uMinZ)) * (gN - 1));
            if (ix >= 0 && ix < gN && iz >= 0 && iz < gN) occ[iz * gN + ix] = 1;
          }
        }
        // Populate clean world-XZ planar UVs (~7.1m tile) on UV-less Street/Yard/Parking meshes
        if (isGroundMesh && !child.geometry.attributes.uv) {
          const uvs = new Float32Array(pAttr.count * 2);
          for (let i = 0; i < pAttr.count; i++) {
            tmpWorld.set(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i)).applyMatrix4(child.matrixWorld);
            uvs[i * 2] = tmpWorld.x * 0.14;
            uvs[i * 2 + 1] = tmpWorld.z * 0.14;
          }
          child.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        }
      }
      const m = Array.isArray(child.material) ? child.material[0] : child.material;
      if (!m || m.map || m.color.r > 0.02 || m.color.g > 0.02) return;
      if (n.includes('yard')) child.material = matYard;
      else if (n.includes('parking') || n.includes('concrete')) child.material = matLot;
      else if (n.includes('street')) child.material = matStreet;
      else if (n.includes('roof')) child.material = matRoof;
    });

    // 6 dilation passes + 12 smooth diffusion passes keep same world lawn perimeter at 2x smoother 4m contour
    let occA = occ, occB = new Float32Array(gN * gN);
    for (let pass = 0; pass < 18; pass++) {
      for (let iz = 1; iz < gN - 1; iz++) {
        for (let ix = 1; ix < gN - 1; ix++) {
          const idx = iz * gN + ix;
          if (pass < 6) {
            occB[idx] = Math.max(occA[idx], occA[idx - 1] * 0.94, occA[idx + 1] * 0.94, occA[idx - gN] * 0.94, occA[idx + gN] * 0.94);
          } else {
            const avg = (occA[idx - 1] + occA[idx + 1] + occA[idx - gN] + occA[idx + gN]) * 0.25;
            occB[idx] = Math.max(occA[idx] * 0.45 + avg * 0.55, occ[idx]);
          }
        }
      }
      const t = occA; occA = occB; occB = t;
    }

    const baseGeo = new THREE.PlaneGeometry(uMaxX - uMinX, uMaxZ - uMinZ, gN - 1, gN - 1);
    baseGeo.rotateX(-Math.PI / 2);
    const bPos = baseGeo.attributes.position;
    const bUv = baseGeo.attributes.uv;
    const bColors = new Float32Array(bPos.count * 3);
    const vertMask = new Float32Array(bPos.count);
    const colGrassA = new THREE.Color(0x4d5d39);
    const colGrassB = new THREE.Color(0x596842);
    const colGrassMix = new THREE.Color();
    const midX = (uMinX + uMaxX) * 0.5;
    const midZ = (uMinZ + uMaxZ) * 0.5;
    for (let i = 0; i < bPos.count; i++) {
      const lx = bPos.getX(i) + midX;
      const lz = bPos.getZ(i) + midZ;
      const ix = Math.round(((lx - uMinX) / (uMaxX - uMinX)) * (gN - 1));
      const iz = Math.round(((lz - uMinZ) / (uMaxZ - uMinZ)) * (gN - 1));
      const rawMask = occA[iz * gN + ix];
      tmpV.set(lx, 0, lz).applyMatrix4(tmpWrap.matrixWorld);
      const wx = tmpV.x;
      const wz = tmpV.z;
      const coastWave = (Math.sin(wx * 0.032 + wz * 0.025) * 0.045 + Math.cos(wx * 0.051 - wz * 0.041) * 0.035) * (1 - rawMask);
      const mask = THREE.MathUtils.clamp(rawMask + coastWave, 0, 1);
      vertMask[i] = mask;

      // Stay flat 1.595m green turf inside city blocks (mask >= 0.72), then tuck steeply (-2.2m) right underneath OceanSystem's 2m beach
      const dropY = mask >= 0.72 ? -0.002 : (mask >= 0.64 ? -0.002 - ((0.72 - mask) / 0.08) * 0.145 : -0.147);
      tmpV.set(lx, dropY, lz).applyMatrix4(tmpWrap.matrixWorld);
      bPos.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
      bUv.setXY(i, wx * 0.08, wz * 0.08);

      const turfVar = Math.sin(wx * 0.09 + wz * 0.07) * 0.5 + 0.5;
      colGrassMix.copy(colGrassA).lerp(colGrassB, turfVar);
      bColors[i * 3] = colGrassMix.r;
      bColors[i * 3 + 1] = colGrassMix.g;
      bColors[i * 3 + 2] = colGrassMix.b;
    }
    // Trim far offshore submerged triangles (all 3 vertices well below CoastalTerrainSkirt)
    const oldIdx = baseGeo.index;
    const keptIdx = [];
    for (let i = 0; i < oldIdx.count; i += 3) {
      const a = oldIdx.getX(i), b = oldIdx.getX(i + 1), c = oldIdx.getX(i + 2);
      if (vertMask[a] >= 0.56 || vertMask[b] >= 0.56 || vertMask[c] >= 0.56) {
        keptIdx.push(a, b, c);
      }
    }
    baseGeo.setIndex(keptIdx);
    bPos.needsUpdate = true;
    bUv.needsUpdate = true;
    baseGeo.setAttribute('color', new THREE.BufferAttribute(bColors, 3));
    baseGeo.computeVertexNormals();
    const matBase = makeMat(0xffffff, 0.94, true, grassTex);
    matBase.vertexColors = true;
    const baseMesh = new THREE.Mesh(baseGeo, matBase);
    baseMesh.name = 'Casa_urban_base';
    baseMesh.receiveShadow = true;
    baseMesh.matrixAutoUpdate = false;
    baseMesh.updateMatrix();
    this.group.add(baseMesh);
    this.groundMeshes.push(baseMesh);
    this._disposables.push(baseGeo);

    const created = this._ingestMergedDistrict(sceneObj, 'Casa', (_matName, _mat, child) => {
      const n = (child.name || '').toLowerCase();
      if (n.includes('plane001')) return { skip: true };
      const isStreet = n.includes('street');
      const isGround =
        isStreet || n.includes('pavement') || n.includes('curb') ||
        n.includes('concrete') || n.includes('yard') || n.includes('parking');
      return {
        isGround,
        isCasaStreet: isStreet,
        roleTag: isStreet ? 'S' : undefined,
        isVisualClutter: false,
        isShadowCaster: !isGround,
        isDoubleSided: isGround
      };
    });
    for (const entry of created) {
      if (entry.cls.isCasaStreet) {
        entry.mesh.userData.isCasaStreet = true;
        this.casaStreetMeshes.push(entry.mesh);
      }
    }

    this._districtBoxes.casa = {
      cx: CASACITY_SPEC.centerX,
      cz: CASACITY_SPEC.centerZ,
      cos: Math.cos(-CASACITY_SPEC.yaw),
      sin: Math.sin(-CASACITY_SPEC.yaw),
      minX: -305,
      maxX: 535,
      minZ: -615,
      maxZ: 675
    };
  }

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
    const cs = this._districtBoxes.casa;
    if (cs) {
      const dx = pos.x - cs.cx;
      const dz = pos.z - cs.cz;
      const lx = dx * cs.cos + dz * cs.sin;
      const lz = -dx * cs.sin + dz * cs.cos;
      if (lx >= cs.minX && lx <= cs.maxX && lz >= cs.minZ && lz <= cs.maxZ) return 'casa';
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
