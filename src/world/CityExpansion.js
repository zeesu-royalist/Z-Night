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
  minTerrainY: 0.56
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
    if (assets?.track6?.scene) {
      this._mountTrack6(assets.track6.scene);
    }
    if (assets?.persian?.scene) {
      this._mountPersianCity(assets.persian.scene);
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

  _mountTrack6(sceneObj) {
    const tmpWrap = new THREE.Group();
    tmpWrap.position.set(TRACK6_SPEC.centerX, TRACK6_SPEC.posY, TRACK6_SPEC.centerZ);
    tmpWrap.rotation.y = TRACK6_SPEC.yaw;
    tmpWrap.scale.setScalar(TRACK6_SPEC.scale);
    tmpWrap.add(sceneObj);
    tmpWrap.updateMatrixWorld(true);

    let terrainMat = null;
    const rawHillGeos = [];
    const trackResults = this._ingestMergedDistrict(sceneObj, 'Track6', (name, mat, child) => {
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

      const isGround =
        name.includes('pavement') ||
        name.includes('pianos') ||
        name.includes('road_dirt');

      const isVisualClutter =
        name.includes('alpha_atlas') ||
        name.includes('tracks_props') ||
        name.includes('goal');

      const isShadowCaster =
        !isGround &&
        (name.includes('house') || name.includes('alpha_atlas') || name.includes('goal'));

      return {
        isGround,
        isVisualClutter,
        isShadowCaster,
        isThinSheet: name.includes('alpha_atlas') || name.includes('fence'),
        isDoubleSided: name.includes('alpha_atlas') || name.includes('fence'),
        clampMinY: isGround ? TRACK6_SPEC.minTerrainY : null
      };
    });

    const roadGeos = trackResults.filter((r) => r.cls.isGround).map((r) => r.geo);
    this._buildNaturalRegistanDunes(rawHillGeos, roadGeos, terrainMat);
    for (let i = 0; i < rawHillGeos.length; i++) rawHillGeos[i].dispose();

    this._districtBoxes.speedway = {
      minX: TRACK6_SPEC.centerX - 98,
      maxX: 429,
      minZ: TRACK6_SPEC.centerZ - 90,
      maxZ: TRACK6_SPEC.centerZ + 92
    };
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
  }

  _mountPersianCity(sceneObj) {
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

    this._buildMergedDesertTerrain(desertMat);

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
        // Rounded N/E/S outer dune skirt curving smoothly down below sea level
        const dx = Math.max(0, wx - 498);
        const dz = wz < 426 ? (426 - wz) : (wz > 496 ? wz - 496 : 0);
        const dist = Math.hypot(dx, dz);
        const td = THREE.MathUtils.clamp(dist / 18, 0, 1);
        const sd = td * td * (3 - 2 * td);
        const ripple = 0.14 * Math.sin(wx * 0.21) * Math.cos(wz * 0.23) * (1 - td);
        y = baseY * (1 - sd) + (-1.95) * sd + ripple;
      }

      pos.setY(i, y);
      uv.setXY(i, (wx - minX) / 28, (wz - minZ) / 28);
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    geo.computeVertexNormals();

    let groundMat;
    if (desertMat) {
      groundMat = desertMat.clone();
      if (groundMat.map) {
        groundMat.map = desertMat.map.clone();
        groundMat.map.wrapS = THREE.RepeatWrapping;
        groundMat.map.wrapT = THREE.RepeatWrapping;
        groundMat.map.repeat.set(1, 1);
        groundMat.map.offset.set(0, 0);
        groundMat.map.anisotropy = Math.min(2, this.maxAnisotropy);
        groundMat.map.needsUpdate = true;
      }
      groundMat.roughness = 0.94;
      groundMat.metalness = 0.02;
      groundMat.side = THREE.FrontSide;
      groundMat.needsUpdate = true;
    } else {
      groundMat = new THREE.MeshStandardMaterial({ color: 0xa58359, roughness: 0.94, metalness: 0.02 });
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
    this._disposables.push(geo, groundMat);
    if (groundMat.map) this._disposables.push(groundMat.map);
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
      if (!bucket.geos.length) continue;
      const mergedGeo = bucket.geos.length === 1
        ? bucket.geos[0]
        : mergeGeometries(bucket.geos, false);

      if (bucket.geos.length > 1) {
        for (let i = 0; i < bucket.geos.length; i++) bucket.geos[i].dispose();
      }
      if (!mergedGeo) continue;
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
      created.push({ mesh, geo: mergedGeo, matName, cls });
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
    return created;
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
