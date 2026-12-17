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
    const isTouchDevice = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    this._isTouchDevice = isTouchDevice;
    this._shadowFrame = 0;

    this.instance = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: !isTouchDevice,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
      alpha: false
    });

    this.maxAnisotropy = 4;
    this._onContextLost = (e) => {
      e.preventDefault();
      console.warn('[Renderer] WebGL context lost under memory pressure.');
    };
    this.canvas?.addEventListener('webglcontextlost', this._onContextLost, false);

    this.init();
  }

  init() {
    this.instance.outputColorSpace = THREE.SRGBColorSpace;
    // Cinematic ACES Filmic Tone Mapping with controlled exposure to avoid washed-out highlights
    this.instance.toneMapping = THREE.ACESFilmicToneMapping;
    this.instance.toneMappingExposure = 0.91;

    this.instance.shadowMap.enabled = true;
    this.instance.shadowMap.type = THREE.PCFShadowMap;
    if (this._isTouchDevice) {
      this.instance.shadowMap.autoUpdate = false;
      this.instance.shadowMap.needsUpdate = true;
    }

    // Cap pixel ratio conservatively on touch/mobile (1.0x mobile saves 40%+ fragment work, 1.5x desktop)
    const maxDpr = this._isTouchDevice ? 1.0 : 1.5;
    this.instance.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));

    // Cache capped anisotropic filtering level (2x mobile saves texture bandwidth; up to 8x desktop)
    this.maxAnisotropy = Math.min(this.instance.capabilities.getMaxAnisotropy(), this._isTouchDevice ? 2 : 8);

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
    if (this._isTouchDevice && (++this._shadowFrame & 1) === 0) {
      this.instance.shadowMap.needsUpdate = true;
    }
    this.instance.render(scene, camera);
  }

  /**
   * Dispose renderer resources.
   */
  dispose() {
    this.canvas?.removeEventListener('webglcontextlost', this._onContextLost, false);
    this.instance.dispose();
  }
}
