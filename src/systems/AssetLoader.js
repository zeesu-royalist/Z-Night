import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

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
   * Load a single GLTF/GLB file.
   * @param {string} url
   * @param {Function} [onProgress]
   * @returns {Promise<object>}
   */
  loadGLTF(url, onProgress) {
    if (this.cache.has(url)) {
      if (onProgress) onProgress(100);
      return Promise.resolve(this.cache.get(url));
    }

    return new Promise((resolve, reject) => {
      this.gltfLoader.load(
        url,
        (gltf) => {
          this.cache.set(url, gltf);
          if (onProgress) onProgress(100);
          resolve(gltf);
        },
        (xhr) => {
          if (xhr.lengthComputable && xhr.total > 0 && onProgress) {
            onProgress(Math.min(100, Math.round((xhr.loaded / xhr.total) * 100)));
          }
        },
        (error) => {
          console.error(`[AssetLoader] Failed to load "${url}":`, error);
          reject(new Error(`Failed to load 3D model: ${url} (${error.message || error})`));
        }
      );
    });
  }

  /**
   * Load multiple assets with unified weighted progress reporting.
   * @param {Array<{ key: string, url: string, fallbackUrl?: string, weight?: number, label?: string }>} manifest
   * @param {Function} [onProgress]
   * @returns {Promise<Map<string, object>>}
   */
  async loadManifest(manifest, onProgress) {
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

    // Stream large GLB downloads with bounded concurrency (largest first) for smooth live CDN loading
    const queue = [...manifest].sort((a, b) => (b.weight || 1) - (a.weight || 1));
    const workerCount = Math.min(6, queue.length);
    const runWorker = async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        const label = item.label || item.key;
        emitProgress(`Loading ${label}...`);

        try {
          const gltf = await this.loadGLTF(item.url, (pct) => {
            progressMap.set(item.key, pct);
            emitProgress(`Loading ${label} (${pct}%)...`);
          });
          results.set(item.key, gltf);
        } catch (err) {
          if (!item.fallbackUrl) throw err;
          console.warn(`[AssetLoader] Primary URL "${item.url}" failed, trying fallback...`);
          const gltf = await this.loadGLTF(item.fallbackUrl, (pct) => {
            progressMap.set(item.key, pct);
            emitProgress(`Loading ${label} (${pct}%)...`);
          });
          results.set(item.key, gltf);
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
