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
 * Partition a static Float32 BufferGeometry into spatial XZ grid cells (disposes srcGeo only when split).
 * Preserves all vertex positions, normals, UVs, and triangle windings identically.
 * @param {THREE.BufferGeometry} srcGeo
 * @param {number} cellSize
 * @param {number} [minSplitTris=900]
 * @returns {Map<string, THREE.BufferGeometry>}
 */
export function splitGeometryIntoSpatialCells(srcGeo, cellSize = 132, minSplitTris = 900) {
  const cells = new Map();
  const posAttr = srcGeo?.attributes?.position;
  if (!posAttr || posAttr.count < 3) return cells;

  const cleanGeo = srcGeo.index ? prepareCleanGeometry(srcGeo, null) : srcGeo;
  const pos = cleanGeo.attributes.position;
  const triCount = Math.floor(pos.count / 3);

  if (triCount < minSplitTris) {
    if (!cleanGeo.boundingBox) cleanGeo.computeBoundingBox();
    const bb = cleanGeo.boundingBox;
    const cx = Math.floor(((bb.min.x + bb.max.x) * 0.5) / cellSize);
    const cz = Math.floor(((bb.min.z + bb.max.z) * 0.5) / cellSize);
    cells.set(`${cx}_${cz}`, cleanGeo);
    if (cleanGeo !== srcGeo) srcGeo.dispose();
    return cells;
  }

  const pArr = pos.array;
  const nArr = cleanGeo.attributes.normal?.array || null;
  const uArr = cleanGeo.attributes.uv?.array || null;
  const buckets = new Map();
  const invThreeCell = 1 / (3 * cellSize);

  for (let t = 0; t < triCount; t++) {
    const pOff = t * 9;
    const cx = Math.floor((pArr[pOff] + pArr[pOff + 3] + pArr[pOff + 6]) * invThreeCell);
    const cz = Math.floor((pArr[pOff + 2] + pArr[pOff + 5] + pArr[pOff + 8]) * invThreeCell);
    const key = `${cx}_${cz}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { pos: [], norm: nArr ? [] : null, uv: uArr ? [] : null }));
    for (let k = 0; k < 9; k++) b.pos.push(pArr[pOff + k]);
    if (b.norm) {
      for (let k = 0; k < 9; k++) b.norm.push(nArr[pOff + k]);
    }
    if (b.uv) {
      const uOff = t * 6;
      for (let k = 0; k < 6; k++) b.uv.push(uArr[uOff + k]);
    }
  }

  if (cleanGeo !== srcGeo) cleanGeo.dispose();
  srcGeo.dispose();

  for (const [key, b] of buckets) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(b.pos), 3));
    if (b.norm) g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(b.norm), 3));
    if (b.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(b.uv), 2));
    cells.set(key, g);
  }
  return cells;
}

/**
 * Spatial-grid + same-material batcher for static hierarchies.
 * Splits giant meshes across cells, merges matching materials per cell, and builds tight chunk culling data.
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
    const clean = prepareCleanGeometry(entry.geo, entry.matrixWorld || null);
    const split = splitGeometryIntoSpatialCells(clean, chunkSize, minSplitTris);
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
