import * as THREE from 'three';

/**
 * Renderer
 * Wraps Three.js WebGLRenderer with ACES tone mapping, PCF shadows,
 * anisotropy support, and zero-allocation render stats readout.
 */
export class Renderer {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;

    this.instance = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
      alpha: false
    });

    this.stats = { calls: 0, triangles: 0 };
    this.maxAnisotropy = 4;

    this.init();
  }

  init() {
    this.instance.outputColorSpace = THREE.SRGBColorSpace;
    // Cinematic ACES Filmic Tone Mapping with controlled exposure to avoid washed-out highlights
    this.instance.toneMapping = THREE.ACESFilmicToneMapping;
    this.instance.toneMappingExposure = 0.91;

    this.instance.shadowMap.enabled = true;
    this.instance.shadowMap.type = THREE.PCFShadowMap;

    // Cap pixel ratio conservatively (1.25x on touch/mobile, 1.5x desktop) to keep frame times fast on phones & Retina laptops
    const isTouchDevice = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    const maxDpr = isTouchDevice ? 1.25 : 1.5;
    this.instance.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));

    // Cache capped anisotropic filtering level
    this.maxAnisotropy = Math.min(this.instance.capabilities.getMaxAnisotropy(), 8);

    this.resize(window.innerWidth, window.innerHeight);
  }

  /**
   * Resize renderer canvas.
   * @param {number} width
   * @param {number} height
   */
  resize(width, height) {
    this.instance.setSize(width, height, false);
  }

  /**
   * Render active scene with camera.
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   */
  render(scene, camera) {
    this.instance.render(scene, camera);
  }

  /**
   * Populate and return reusable render statistics object (zero allocations).
   * @returns {{ calls: number, triangles: number }}
   */
  getStats() {
    const renderInfo = this.instance.info.render;
    this.stats.calls = renderInfo.calls;
    this.stats.triangles = renderInfo.triangles;
    return this.stats;
  }

  /**
   * Dispose renderer resources.
   */
  dispose() {
    this.instance.dispose();
  }
}
