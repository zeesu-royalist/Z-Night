import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function _toFloat32Attr(attr, itemSize) {
  if (!attr) return null;
  if (attr.array instanceof Float32Array && !attr.normalized && attr.itemSize === itemSize) {
    return new THREE.Float32BufferAttribute(new Float32Array(attr.array), itemSize);
  }
  const count = attr.count;
  const arr = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const o = i * itemSize;
    arr[o] = attr.getX(i);
    if (itemSize >= 2) arr[o + 1] = attr.getY(i);
    if (itemSize >= 3) arr[o + 2] = attr.getZ(i);
  }
  return new THREE.Float32BufferAttribute(arr, itemSize);
}

/**
 * Decode quantized/normalized geometry into a clean non-indexed Float32 BufferGeometry before applying matrix.
 * @param {THREE.BufferGeometry} srcGeo
 * @param {THREE.Matrix4|null} [matrix=null]
 * @returns {THREE.BufferGeometry}
 */
export function prepareCleanGeometry(srcGeo, matrix = null) {
  const baseGeo = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo;
  const cleanGeo = new THREE.BufferGeometry();
  const pos = _toFloat32Attr(baseGeo.attributes.position, 3);
  const norm = _toFloat32Attr(baseGeo.attributes.normal, 3);
  const uv = _toFloat32Attr(baseGeo.attributes.uv, 2);
  if (pos) cleanGeo.setAttribute('position', pos);
  if (norm) cleanGeo.setAttribute('normal', norm);
  if (uv) cleanGeo.setAttribute('uv', uv);
  if (baseGeo !== srcGeo) baseGeo.dispose();
  if (matrix) cleanGeo.applyMatrix4(matrix);
  if (!cleanGeo.attributes.normal && cleanGeo.attributes.position) cleanGeo.computeVertexNormals();
  return cleanGeo;
}

/**
 * Normalize optional attribute presence across clean Float32 geometries and merge cleanly.
 * @param {THREE.BufferGeometry[]} geos
 * @returns {THREE.BufferGeometry|null}
 */
export function mergeCleanGeometries(geos) {
  if (!geos || geos.length === 0) return null;
  if (geos.length === 1) return geos[0];
  const allUv = geos.every((g) => Boolean(g.attributes.uv));
  const allNorm = geos.every((g) => Boolean(g.attributes.normal));
  for (const g of geos) {
    if (!allUv && g.attributes.uv) g.deleteAttribute('uv');
    if (!allNorm && g.attributes.normal) g.deleteAttribute('normal');
  }
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  return merged || null;
}

/**
 * Eliminate Three.js transmission double-scene render passes on ALL devices (big FPS win on A330/Lada),
 * and downgrade heavyweight MeshPhysicalMaterial clearcoat/ior shaders to crisp MeshStandardMaterial on mobile.
 */
export function sanitizeSceneMaterials(root, isMobile = false) {
  if (!root) return;
  const cache = new Map();
  const convert = (m) => {
    if (!m) return m;
    if (cache.has(m.uuid)) return cache.get(m.uuid);

    const hasTrans = typeof m.transmission === 'number' && m.transmission > 0;
    const isPhys = Boolean(m.isMeshPhysicalMaterial);

    if (hasTrans) {
      m.transmission = 0;
      m.transparent = false;
      m.opacity = 1.0;
      m.depthWrite = true;
      m.roughness = Math.min(m.roughness ?? 0.12, 0.14);
      m.metalness = Math.max(m.metalness ?? 0.25, 0.28);
      if (m.color && m.color.r > 0.7 && m.color.g > 0.7 && m.color.b > 0.7) {
        m.color.setHex(0x0c131c);
      }
      m.needsUpdate = true;
    }

    if (isMobile && isPhys) {
      const std = new THREE.MeshStandardMaterial({
        name: m.name,
        color: m.color ? m.color.clone() : new THREE.Color(1, 1, 1),
        map: m.map || null,
        normalMap: m.normalMap || null,
        roughnessMap: m.roughnessMap || null,
        metalnessMap: m.metalnessMap || null,
        emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0, 0, 0),
        emissiveMap: m.emissiveMap || null,
        emissiveIntensity: m.emissiveIntensity ?? 1,
        aoMap: m.aoMap || null,
        aoMapIntensity: m.aoMapIntensity ?? 1,
        alphaMap: m.alphaMap || null,
        alphaTest: m.alphaTest || 0,
        transparent: Boolean(m.transparent),
        opacity: m.opacity ?? 1,
        depthWrite: m.depthWrite !== false,
        depthTest: m.depthTest !== false,
        side: m.side ?? THREE.FrontSide,
        vertexColors: Boolean(m.vertexColors),
        roughness: m.roughness ?? 0.5,
        metalness: m.metalness ?? 0.0,
        envMapIntensity: m.envMapIntensity ?? 1.0
      });
      if (m.normalScale) std.normalScale.copy(m.normalScale);
      m.dispose?.();
      cache.set(m.uuid, std);
      return std;
    }

    cache.set(m.uuid, m);
    return m;
  };

  root.traverse((n) => {
    if (!n.isMesh || !n.material) return;
    if (Array.isArray(n.material)) {
      let changed = false;
      const next = n.material.map((mat) => {
        const res = convert(mat);
        if (res !== mat) changed = true;
        return res;
      });
      if (changed) n.material = next;
    } else {
      const res = convert(n.material);
      if (res !== n.material) n.material = res;
    }
  });
}

/**
 * Partition a static BufferGeometry into spatial XZ grid cells via two-pass typed-array scatter
 * (zero dynamic JS Array.push GC churn). Applies optional matrixWorld directly while copying.
 * Disposes srcGeo only when disposeSource is true.
 * @param {THREE.BufferGeometry} srcGeo
 * @param {number} cellSize
 * @param {number} [minSplitTris=900]
 * @param {THREE.Matrix4|null} [matrixWorld=null]
 * @param {boolean} [disposeSource=true]
 * @returns {Map<string, THREE.BufferGeometry>}
 */
export function splitGeometryIntoSpatialCells(srcGeo, cellSize = 132, minSplitTris = 900, matrixWorld = null, disposeSource = true) {
  const cells = new Map();
  const posAttr = srcGeo?.attributes?.position;
  if (!posAttr || posAttr.count < 3) return cells;

  const idxAttr = srcGeo.index;
  const vertCount = idxAttr ? idxAttr.count : posAttr.count;
  const triCount = Math.floor(vertCount / 3);

  if (triCount < minSplitTris) {
    const clean = matrixWorld || idxAttr ? prepareCleanGeometry(srcGeo, matrixWorld) : srcGeo;
    if (!clean.boundingBox) clean.computeBoundingBox();
    const bb = clean.boundingBox;
    const cx = Math.floor(((bb.min.x + bb.max.x) * 0.5) / cellSize);
    const cz = Math.floor(((bb.min.z + bb.max.z) * 0.5) / cellSize);
    cells.set(`${cx}_${cz}`, clean);
    if (disposeSource && clean !== srcGeo) srcGeo.dispose();
    return cells;
  }

  const normAttr = srcGeo.attributes.normal || null;
  const uvAttr = srcGeo.attributes.uv || null;
  const fastPos = (!posAttr.isInterleavedBufferAttribute && !posAttr.normalized && posAttr.itemSize === 3) ? posAttr.array : null;
  const fastNorm = (normAttr && !normAttr.isInterleavedBufferAttribute && !normAttr.normalized && normAttr.itemSize === 3) ? normAttr.array : null;
  const fastUv = (uvAttr && !uvAttr.isInterleavedBufferAttribute && !uvAttr.normalized && uvAttr.itemSize === 2) ? uvAttr.array : null;
  const idxArr = idxAttr?.array || null;

  const me = matrixWorld?.elements || null;
  let n0 = 1, n1 = 0, n2 = 0, n3 = 0, n4 = 1, n5 = 0, n6 = 0, n7 = 0, n8 = 1;
  if (me && normAttr) {
    const nm = new THREE.Matrix3().getNormalMatrix(matrixWorld).elements;
    n0 = nm[0]; n1 = nm[1]; n2 = nm[2];
    n3 = nm[3]; n4 = nm[4]; n5 = nm[5];
    n6 = nm[6]; n7 = nm[7]; n8 = nm[8];
  }

  // Pass 1: Assign each triangle to a spatial cell ID & count exact triangles per cell
  const triCellIds = new Int32Array(triCount);
  const cellKeyToId = new Map();
  const cellKeys = [];
  const cellCounts = [];
  const invThreeCell = 1 / (3 * cellSize);

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = idxArr ? idxArr[i0] : (idxAttr ? idxAttr.getX(i0) : i0);
    const v1 = idxArr ? idxArr[i0 + 1] : (idxAttr ? idxAttr.getX(i0 + 1) : i0 + 1);
    const v2 = idxArr ? idxArr[i0 + 2] : (idxAttr ? idxAttr.getX(i0 + 2) : i0 + 2);

    const o0 = v0 * 3, o1 = v1 * 3, o2 = v2 * 3;
    let ax = fastPos ? fastPos[o0] : posAttr.getX(v0);
    let ay = fastPos ? fastPos[o0 + 1] : posAttr.getY(v0);
    let az = fastPos ? fastPos[o0 + 2] : posAttr.getZ(v0);
    let bx = fastPos ? fastPos[o1] : posAttr.getX(v1);
    let by = fastPos ? fastPos[o1 + 1] : posAttr.getY(v1);
    let bz = fastPos ? fastPos[o1 + 2] : posAttr.getZ(v1);
    let cxp = fastPos ? fastPos[o2] : posAttr.getX(v2);
    let cyp = fastPos ? fastPos[o2 + 1] : posAttr.getY(v2);
    let czp = fastPos ? fastPos[o2 + 2] : posAttr.getZ(v2);

    let wx, wz;
    if (me) {
      wx = (me[0] * (ax + bx + cxp) + me[4] * (ay + by + cyp) + me[8] * (az + bz + czp)) * invThreeCell + me[12] / cellSize;
      wz = (me[2] * (ax + bx + cxp) + me[6] * (ay + by + cyp) + me[10] * (az + bz + czp)) * invThreeCell + me[14] / cellSize;
    } else {
      wx = (ax + bx + cxp) * invThreeCell;
      wz = (az + bz + czp) * invThreeCell;
    }

    const hash = ((Math.floor(wx) + 2048) & 0xfff) | (((Math.floor(wz) + 2048) & 0xfff) << 12);
    let cid = cellKeyToId.get(hash);
    if (cid === undefined) {
      cid = cellKeys.length;
      cellKeyToId.set(hash, cid);
      cellKeys.push(`${Math.floor(wx)}_${Math.floor(wz)}`);
      cellCounts.push(0);
    }
    triCellIds[t] = cid;
    cellCounts[cid]++;
  }

  // Allocate exact-sized typed arrays once per cell (0 resizing, 0 JS Array.push)
  const numCells = cellKeys.length;
  const outPos = new Array(numCells);
  const outNorm = normAttr ? new Array(numCells) : null;
  const outUv = uvAttr ? new Array(numCells) : null;
  const cursors = new Int32Array(numCells);

  for (let c = 0; c < numCells; c++) {
    const cnt = cellCounts[c];
    outPos[c] = new Float32Array(cnt * 9);
    if (outNorm) outNorm[c] = new Float32Array(cnt * 9);
    if (outUv) outUv[c] = new Float32Array(cnt * 6);
  }

  // Pass 2: Scatter triangles directly into exact typed arrays
  for (let t = 0; t < triCount; t++) {
    const cid = triCellIds[t];
    const dst = cursors[cid]++;
    const pDst = outPos[cid];
    const nDst = outNorm ? outNorm[cid] : null;
    const uDst = outUv ? outUv[cid] : null;
    const i0 = t * 3;
    let pOff = dst * 9;
    let uOff = dst * 6;

    for (let k = 0; k < 3; k++) {
      const vi = idxArr ? idxArr[i0 + k] : (idxAttr ? idxAttr.getX(i0 + k) : i0 + k);
      const o3 = vi * 3;
      const px = fastPos ? fastPos[o3] : posAttr.getX(vi);
      const py = fastPos ? fastPos[o3 + 1] : posAttr.getY(vi);
      const pz = fastPos ? fastPos[o3 + 2] : posAttr.getZ(vi);
      if (me) {
        pDst[pOff] = me[0] * px + me[4] * py + me[8] * pz + me[12];
        pDst[pOff + 1] = me[1] * px + me[5] * py + me[9] * pz + me[13];
        pDst[pOff + 2] = me[2] * px + me[6] * py + me[10] * pz + me[14];
      } else {
        pDst[pOff] = px;
        pDst[pOff + 1] = py;
        pDst[pOff + 2] = pz;
      }

      if (nDst) {
        let nx = fastNorm ? fastNorm[o3] : normAttr.getX(vi);
        let ny = fastNorm ? fastNorm[o3 + 1] : normAttr.getY(vi);
        let nz = fastNorm ? fastNorm[o3 + 2] : normAttr.getZ(vi);
        if (me) {
          const rx = n0 * nx + n3 * ny + n6 * nz;
          const ry = n1 * nx + n4 * ny + n7 * nz;
          const rz = n2 * nx + n5 * ny + n8 * nz;
          const invL = 1 / (Math.hypot(rx, ry, rz) || 1);
          nDst[pOff] = rx * invL;
          nDst[pOff + 1] = ry * invL;
          nDst[pOff + 2] = rz * invL;
        } else {
          nDst[pOff] = nx;
          nDst[pOff + 1] = ny;
          nDst[pOff + 2] = nz;
        }
      }

      if (uDst) {
        const o2 = vi * 2;
        uDst[uOff] = fastUv ? fastUv[o2] : uvAttr.getX(vi);
        uDst[uOff + 1] = fastUv ? fastUv[o2 + 1] : uvAttr.getY(vi);
        uOff += 2;
      }
      pOff += 3;
    }
  }

  if (disposeSource) srcGeo.dispose();

  for (let c = 0; c < numCells; c++) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(outPos[c], 3));
    if (outNorm) g.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm[c], 3));
    else g.computeVertexNormals();
    if (outUv) g.setAttribute('uv', new THREE.Float32BufferAttribute(outUv[c], 2));
    cells.set(cellKeys[c], g);
  }
  return cells;
}

/**
 * Spatial-grid + same-material batcher for static hierarchies.
 * Splits giant meshes across cells directly from source attributes (zero extra Float32 clone).
 */
export async function buildSpatialChunksAsync(entries, { chunkSize = 132, minSplitTris = 900, yieldFn = null } = {}) {
  const cellMap = new Map();
  let lastYield = typeof performance !== 'undefined' ? performance.now() : 0;
  const maybeYield = async () => {
    if (yieldFn && performance.now() - lastYield >= 6) {
      await yieldFn();
      lastYield = performance.now();
    }
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const split = splitGeometryIntoSpatialCells(entry.geo, chunkSize, minSplitTris, entry.matrixWorld || null, false);
    for (const [cellKey, cellGeo] of split) {
      let matMap = cellMap.get(cellKey);
      if (!matMap) cellMap.set(cellKey, (matMap = new Map()));
      const bKey = `${entry.mat.uuid}_${entry.castShadow ? 1 : 0}_${entry.receiveShadow ? 1 : 0}`;
      let b = matMap.get(bKey);
      if (!b) matMap.set(bKey, (b = { mat: entry.mat, castShadow: entry.castShadow, receiveShadow: entry.receiveShadow, geos: [] }));
      b.geos.push(cellGeo);
    }
    await maybeYield();
  }

  const chunks = [];
  const disposables = [];
  const box = new THREE.Box3();
  const center = new THREE.Vector3();

  for (const [cellKey, matMap] of cellMap) {
    const grp = new THREE.Group();
    grp.name = `CityChunk_${cellKey}`;
    grp.matrixAutoUpdate = false;
    grp.updateMatrix();
    box.makeEmpty();

    for (const b of matMap.values()) {
      const merged = mergeCleanGeometries(b.geos);
      if (!merged) continue;
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      if (merged.boundingBox) box.union(merged.boundingBox);
      const mesh = new THREE.Mesh(merged, b.mat);
      mesh.castShadow = b.castShadow;
      mesh.receiveShadow = b.receiveShadow;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      grp.add(mesh);
      disposables.push(merged);
    }

    if (grp.children.length > 0 && !box.isEmpty()) {
      box.getCenter(center);
      const radius = Math.hypot(box.max.x - center.x, box.max.z - center.z);
      chunks.push({ group: grp, cx: center.x, cz: center.z, radius });
    }
    await maybeYield();
  }

  return { chunks, disposables };
}

/**
 * KHRMaterialsPbrSpecularGlossinessPlugin
 * Converts legacy glTF KHR_materials_pbrSpecularGlossiness materials
 * into standard Three.js MeshStandardMaterial so diffuse, specular/glossiness,
 * and normal textures render faithfully in modern Three.js.
 */
class KHRMaterialsPbrSpecularGlossinessPlugin {
  constructor(parser) {
    this.parser = parser;
    this.name = 'KHR_materials_pbrSpecularGlossiness';
  }

  getMaterialType() {
    return THREE.MeshStandardMaterial;
  }

  extendMaterialParams(materialIndex, materialParams) {
    const parser = this.parser;
    const materialDef = parser.json.materials[materialIndex];
    if (!materialDef.extensions || !materialDef.extensions[this.name]) {
      return Promise.resolve();
    }

    const ext = materialDef.extensions[this.name];
    const pending = [];

    if (Array.isArray(ext.diffuseFactor)) {
      materialParams.color = new THREE.Color().fromArray(ext.diffuseFactor);
      if (ext.diffuseFactor[3] !== undefined && ext.diffuseFactor[3] < 1) {
        materialParams.opacity = ext.diffuseFactor[3];
      }
    } else {
      materialParams.color = new THREE.Color(1, 1, 1);
    }

    const glossiness = ext.glossinessFactor !== undefined ? ext.glossinessFactor : 1.0;
    materialParams.roughness = THREE.MathUtils.clamp(1.0 - glossiness, 0.2, 0.95);
    materialParams.metalness = 0.08;

    if (ext.diffuseTexture) {
      pending.push(
        parser.assignTexture(materialParams, 'map', ext.diffuseTexture, THREE.SRGBColorSpace)
      );
    }

    if (ext.specularGlossinessTexture) {
      pending.push(
        parser.assignTexture(materialParams, 'roughnessMap', ext.specularGlossinessTexture)
      );
    }

    return Promise.all(pending);
  }
}

/**
 * AssetLoader
 * Asynchronous GLB asset loader with weighted progress reporting,
 * KHR_materials_pbrSpecularGlossiness support, and fallback paths.
 */
export class AssetLoader {
  constructor() {
    this.loadingManager = new THREE.LoadingManager();
    this.gltfLoader = new GLTFLoader(this.loadingManager);
    this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
    this.gltfLoader.register((parser) => new KHRMaterialsPbrSpecularGlossinessPlugin(parser));
    this.cache = new Map();
  }

  /**
   * Fetch an ArrayBuffer with streaming byte progress, per-chunk stall detection, and retries.
   * Falls back seamlessly if chunked/gzipped CDN responses omit Content-Length.
   * @private
   */
  async _fetchBufferWithRetry(url, onProgress, estimatedBytes = 0, maxRetries = 3) {
    const STALL_MS = 18000;
    let lastError = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const controller = new AbortController();
      let stallTimer = null;
      const bumpStallTimer = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => controller.abort(new Error(`Stalled downloading ${url}`)), STALL_MS);
      };

      try {
        bumpStallTimer();
        const requestUrl = attempt === 0
          ? url
          : `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`;
        const res = await fetch(requestUrl, {
          signal: controller.signal,
          cache: attempt === 0 ? 'default' : 'no-store'
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} (${res.statusText || 'Failed'})`);
        }

        const headerLen = Number(res.headers.get('content-length')) || 0;
        const expectedTotal = headerLen > 0 ? headerLen : estimatedBytes;

        if (!res.body?.getReader) {
          const buf = await res.arrayBuffer();
          if (onProgress) onProgress(100);
          return buf;
        }

        const reader = res.body.getReader();
        let merged = headerLen > 0 ? new Uint8Array(headerLen) : null;
        const chunks = merged ? null : [];
        let received = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bumpStallTimer();
          if (merged && received + value.byteLength <= merged.byteLength) {
            merged.set(value, received);
          } else {
            if (merged) {
              const prev = merged.subarray(0, received);
              merged = null;
              chunks.push(prev);
            }
            chunks.push(value);
          }
          received += value.byteLength;
          if (expectedTotal > 0 && onProgress) {
            onProgress(Math.min(99, Math.round((received / expectedTotal) * 100)));
          }
        }

        if (merged) {
          return received === merged.byteLength ? merged.buffer : merged.slice(0, received).buffer;
        }
        const out = new Uint8Array(received);
        let offset = 0;
        for (let i = 0; i < chunks.length; i++) {
          out.set(chunks[i], offset);
          offset += chunks[i].byteLength;
        }
        chunks.length = 0;
        return out.buffer;
      } catch (err) {
        lastError = err;
        console.warn(`[AssetLoader] Attempt ${attempt + 1}/${maxRetries} failed for "${url}":`, err?.message || err);
        if (attempt + 1 < maxRetries) {
          await new Promise((r) => setTimeout(r, 450 * Math.pow(3, attempt)));
        }
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
      }
    }

    throw new Error(`Failed to load 3D model: ${url} (${lastError?.message || lastError})`);
  }

  /**
   * Load a single GLTF/GLB file.
   * @param {string} url
   * @param {Function} [onProgress]
   * @param {number} [estimatedBytes=0]
   * @returns {Promise<object>}
   */
  async loadGLTF(url, onProgress, estimatedBytes = 0, cacheResult = true) {
    if (this.cache.has(url)) {
      if (onProgress) onProgress(100);
      return this.cache.get(url);
    }

    let buffer = await this._fetchBufferWithRetry(url, onProgress, estimatedBytes);
    const resourcePath = url.slice(0, url.lastIndexOf('/') + 1);

    return new Promise((resolve, reject) => {
      const bufRef = buffer;
      buffer = null;
      this.gltfLoader.parse(
        bufRef,
        resourcePath,
        (gltf) => {
          const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
          sanitizeSceneMaterials(gltf?.scene, isMobile);
          if (cacheResult) this.cache.set(url, gltf);
          if (onProgress) onProgress(100);
          resolve(gltf);
        },
        (error) => {
          console.error(`[AssetLoader] Failed to parse "${url}":`, error);
          reject(new Error(`Failed to parse 3D model: ${url} (${error?.message || error})`));
        }
      );
    });
  }

  /**
   * Load multiple assets with unified weighted progress reporting.
   * @param {Array<{ key: string, url: string, fallbackUrl?: string, weight?: number, bytes?: number, label?: string }>} manifest
   * @param {Function} [onProgress]
   * @returns {Promise<Map<string, object>>}
   */
  async loadManifest(manifest, onProgress, yieldBetweenFn = null) {
    const results = new Map();
    const progressMap = new Map();
    const totalWeight = manifest.reduce((acc, item) => acc + (item.weight || 1), 0);

    const emitProgress = (statusText = '') => {
      if (!onProgress) return;
      let accumulated = 0;
      for (let i = 0; i < manifest.length; i++) {
        const item = manifest[i];
        accumulated += (progressMap.get(item.key) || 0) * (item.weight || 1);
      }
      onProgress(Math.min(100, Math.round(accumulated / totalWeight)), statusText);
    };

    for (const item of manifest) {
      progressMap.set(item.key, 0);
    }
    emitProgress('Initializing asset loader...');

    // Stream compressed GLBs cleanly; serialize parse on mobile to halve peak JS/WebGL heap spikes
    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    const maxWorkers = isMobile ? 1 : 4;
    const queue = [...manifest].sort((a, b) => (b.weight || 1) - (a.weight || 1));
    const workerCount = Math.min(maxWorkers, queue.length);
    const runWorker = async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        const label = item.label || item.key;
        const estBytes = item.bytes || (item.weight || 1) * 1024 * 1024;
        emitProgress(`Loading ${label}...`);

        try {
          const gltf = await this.loadGLTF(
            item.url,
            (pct) => {
              progressMap.set(item.key, pct);
              emitProgress(`Loading ${label} (${pct}%)...`);
            },
            estBytes,
            false
          );
          results.set(item.key, gltf);
          if (yieldBetweenFn) await yieldBetweenFn();
        } catch (err) {
          if (!item.fallbackUrl) throw err;
          console.warn(`[AssetLoader] Primary URL "${item.url}" failed, trying fallback...`);
          const gltf = await this.loadGLTF(
            item.fallbackUrl,
            (pct) => {
              progressMap.set(item.key, pct);
              emitProgress(`Loading ${label} (${pct}%)...`);
            },
            estBytes,
            false
          );
          results.set(item.key, gltf);
          if (yieldBetweenFn) await yieldBetweenFn();
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, runWorker));

    emitProgress('All assets loaded successfully.');
    return results;
  }

  /**
   * Release cached asset map references once scene setup is complete.
   */
  dispose() {
    this.cache.clear();
  }
}
