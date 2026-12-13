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

const LAKESIDE_SPEC = {
  key: 'lakeside',
  centerX: 343.5,
  centerZ: 448,
  baseY: TARGET_COAST_Y,
  sourceWaterY: 1.27412,
  scale: 0.8,
  yaw: Math.PI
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
 * 2) Lakeside Exterior District (linked to the City NW shoreline)
 * Merges geometry per material into minimal draw calls & exposes clean BVH/Ocean coastlines.
 */
const PERSIAN_SPEC = {
  key: 'persian',
  centerX: 464,
  centerZ: 460,
  baseY: 1.65,
  rawCenterX: 743,
  rawGroundTopY: -6,
  rawCenterZ: -271,
  scale: 0.0133,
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
   * @param {object} assets - { industrial, lakeside, persian, bridges, casa }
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
    if (assets?.lakeside?.scene) {
      this._mountLakeside(assets.lakeside.scene);
    }
    if (assets?.persian?.scene) {
      this._mountPersianCity(assets.persian.scene);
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
      `[CityExpansion] Mounted Industrial + Lakeside | Ground: ${this.groundMeshes.length} | Obstacles: ${this.obstacleMeshes.length} | Total draw calls: ${this.group.children.length}`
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

  _mountLakeside(sceneObj) {
    const spec = LAKESIDE_SPEC;
    sceneObj.updateMatrixWorld(true);
    const sourceBounds = new THREE.Box3();
    sceneObj.traverse((child) => {
      if (!child.isMesh || !child.geometry) return;
      child.updateWorldMatrix(true, false);
      sourceBounds.expandByObject(child);
    });
    const sourceSize = sourceBounds.getSize(new THREE.Vector3());
    if (
      !Number.isFinite(sourceSize.x) || !Number.isFinite(sourceSize.y) || !Number.isFinite(sourceSize.z) ||
      sourceSize.x <= 0 || sourceSize.y <= 0 || sourceSize.z <= 0
    ) {
      throw new Error('The lakeside model has invalid dimensions.');
    }

    const sourceCenter = sourceBounds.getCenter(new THREE.Vector3());
    const yaw = spec.yaw ?? 0;
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const rotatedCenterX = (sourceCenter.x * cosYaw + sourceCenter.z * sinYaw) * spec.scale;
    const rotatedCenterZ = (-sourceCenter.x * sinYaw + sourceCenter.z * cosYaw) * spec.scale;
    const transform = new THREE.Group();
    transform.name = 'LakesideExteriorTransform';
    transform.position.set(
      spec.centerX - rotatedCenterX,
      spec.baseY - spec.sourceWaterY * spec.scale,
      spec.centerZ - rotatedCenterZ
    );
    transform.rotation.y = yaw;
    transform.scale.setScalar(spec.scale);
    transform.add(sceneObj);
    transform.updateMatrixWorld(true);

    const materialClones = new Map();
    const textureClones = new Map();
    sceneObj.traverse((child) => {
      if (!child.isMesh || !child.material) return;
      const cloneMaterial = (sourceMaterial) => {
        if (!materialClones.has(sourceMaterial)) {
          const material = sourceMaterial.clone();
          material.roughness = Math.max(material.roughness ?? 0.9, 0.88);
          material.metalness = 0;
          if (sourceMaterial.map) {
            let texture = textureClones.get(sourceMaterial.map);
            if (!texture) {
              texture = sourceMaterial.map.clone();
              texture.anisotropy = Math.min(8, this.maxAnisotropy);
              textureClones.set(sourceMaterial.map, texture);
              this._disposables.push(texture);
            }
            material.map = texture;
          }
          materialClones.set(sourceMaterial, material);
          this._disposables.push(material);
        }
        return materialClones.get(sourceMaterial);
      };
      child.material = Array.isArray(child.material)
        ? child.material.map(cloneMaterial)
        : cloneMaterial(child.material);
      child.castShadow = false;
      child.receiveShadow = true;
    });

    const mergedMeshes = this._ingestMergedDistrict(
      sceneObj,
      'Lakeside',
      (materialName, material) => {
        const name = (material?.name || materialName).toLowerCase();

        const isGround =
          name.includes('landscape') ||
          name.includes('neige') ||
          name.includes('fond-lac') ||
          name.includes('pierre') ||
          name.includes('herbe');

        return {
          isGround,
          isVisualClutter: !isGround,
          isShadowCaster: false,
          isDoubleSided: true,
          extractCliffCollider: name.includes('pierre'),
          maxAnisotropy: Math.min(8, this.maxAnisotropy)
        };
      }
    );
    transform.remove(sceneObj);

    const districtBounds = new THREE.Box3();
    for (const entry of mergedMeshes) {
      if (entry.cls.isGround) districtBounds.expandByObject(entry.mesh);
    }
    if (districtBounds.isEmpty()) {
      throw new Error('The lakeside model does not contain usable terrain.');
    }
    this._districtBoxes[spec.key] = {
      minX: districtBounds.min.x,
      maxX: districtBounds.max.x,
      minZ: districtBounds.min.z,
      maxZ: districtBounds.max.z
    };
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
    const cityMeshes = this._ingestMergedDistrict(sceneObj, 'PersianCity', (name, mat) => {
      if (name.includes('dubai_desert') || name.includes('aerial_view')) {
        if (!desertMat) desertMat = mat;
        // Replace the source slab with a fitted terrain skirt.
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

    const districtBounds = new THREE.Box3();
    for (const entry of cityMeshes) districtBounds.expandByObject(entry.mesh);
    if (districtBounds.isEmpty()) {
      throw new Error('The Persian City model does not contain usable buildings.');
    }
    this._districtBoxes.persian = {
      minX: districtBounds.min.x,
      maxX: districtBounds.max.x,
      minZ: districtBounds.min.z,
      maxZ: districtBounds.max.z
    };
  }

  /**
   * Builds a compact flat city pad with a shoreline skirt blended against Lakeside's terrain.
   */
  _buildMergedDesertTerrain(desertMat) {
    const minX = 415;
    const maxX = 507;
    const minZ = 417;
    const maxZ = 505;
    const width = maxX - minX;
    const depth = maxZ - minZ;
    const midX = (minX + maxX) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;
    const baseY = PERSIAN_SPEC.baseY;
    const coastY = -1.95;
    const coastStartX = 418;
    const cityMinX = 428;
    const cityMaxX = 504;
    const cityMinZ = 422;
    const cityMaxZ = 500;
    const seamX = (this._districtBoxes.lakeside?.maxX ?? 428) - 0.05;
    const lakesideMeshes = this.groundMeshes.filter((mesh) => mesh.name.startsWith('Lakeside_'));
    const raycaster = new THREE.Raycaster();
    raycaster.ray.direction.set(0, -1, 0);
    const profileStep = 2;
    const profileCount = Math.ceil((maxZ - minZ) / profileStep) + 1;
    const shoreProfile = new Float32Array(profileCount);
    for (let i = 0; i < profileCount; i++) {
      const z = Math.min(maxZ, minZ + i * profileStep);
      raycaster.ray.origin.set(seamX, 100, z);
      const hit = raycaster.intersectObjects(lakesideMeshes, false)[0];
      shoreProfile[i] = hit
        ? THREE.MathUtils.clamp(hit.point.y, TARGET_COAST_Y, baseY)
        : TARGET_COAST_Y;
    }

    const sampleShoreHeight = (z) => {
      const index = THREE.MathUtils.clamp((z - minZ) / profileStep, 0, profileCount - 1);
      const low = Math.floor(index);
      const high = Math.min(low + 1, profileCount - 1);
      return THREE.MathUtils.lerp(shoreProfile[low], shoreProfile[high], index - low);
    };

    const geo = new THREE.PlaneGeometry(width, depth, 44, 44);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + midX;
      const wz = pos.getZ(i) + midZ;

      let y = baseY;
      if (wx < cityMinX) {
        const shoreHeight = sampleShoreHeight(wz);
        const coastBlend = THREE.MathUtils.clamp((wx - minX) / (coastStartX - minX), 0, 1);
        const coastSmooth = coastBlend * coastBlend * (3 - 2 * coastBlend);
        const edgeY = coastY + (shoreHeight - coastY) * coastSmooth;
        const inlandBlend = THREE.MathUtils.clamp((wx - coastStartX) / (cityMinX - coastStartX), 0, 1);
        const inlandSmooth = inlandBlend * inlandBlend * (3 - 2 * inlandBlend);
        y = edgeY + (baseY - edgeY) * inlandSmooth;
      }

      const outsideZ = Math.max(0, cityMinZ - wz, wz - cityMaxZ);
      const outsideX = Math.max(0, wx - cityMaxX);
      const skirtDistance = Math.hypot(outsideX, outsideZ);
      if (skirtDistance > 0) {
        const skirtBlend = THREE.MathUtils.clamp(skirtDistance / 9, 0, 1);
        const skirtSmooth = skirtBlend * skirtBlend * (3 - 2 * skirtBlend);
        const ripple = 0.08 * Math.sin(wx * 0.21) * Math.cos(wz * 0.23) * (1 - skirtSmooth);
        y = baseY * (1 - skirtSmooth) + coastY * skirtSmooth + ripple;
      }

      pos.setY(i, y);
      uv.setXY(i, wx / 14, wz / 14);
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    geo.computeVertexNormals();

    let groundMat;
    if (desertMat) {
      groundMat = desertMat.clone();
      groundMat.color.setRGB(0.8, 0.97, 1.18);
      groundMat.roughness = 0.96;
      groundMat.metalness = 0;
      this._disposables.push(groundMat);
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
   * Returns 'industrial' | 'lakeside' | 'persian' | null for HUD subzone badge & vehicle density filtering.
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
    const lakeside = this._districtBoxes.lakeside;
    if (
      lakeside &&
      pos.x >= lakeside.minX && pos.x <= lakeside.maxX &&
      pos.z >= lakeside.minZ && pos.z <= lakeside.maxZ
    ) {
      return 'lakeside';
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
