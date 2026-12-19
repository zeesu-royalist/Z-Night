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
    this._baseDpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, isTouchDevice ? 1.15 : 1.5);
    this._curDpr = this._baseDpr;
    this._emaFrameMs = 16.6;
    this._dprCooldown = 0;
    this._vpW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    this._vpH = typeof window !== 'undefined' ? window.innerHeight : 720;

    this.instance = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: !isTouchDevice,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
      alpha: false
    });

    this.maxAnisotropy = 4;
    this.isContextLost = false;
    this.onContextLost = null;
    this.onContextRestored = null;
    this._onContextLost = (e) => {
      e.preventDefault();
      this.isContextLost = true;
      console.warn('[Renderer] WebGL context lost under memory pressure.');
      this.onContextLost?.();
    };
    this._onContextRestored = () => {
      this.isContextLost = false;
      console.info('[Renderer] WebGL context restored.');
      this.onContextRestored?.();
    };
    this.canvas?.addEventListener('webglcontextlost', this._onContextLost, false);
    this.canvas?.addEventListener('webglcontextrestored', this._onContextRestored, false);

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

    // Cap pixel ratio at 1.25x on touch/mobile (crisp textures without 4x MSAA stall) and 1.5x desktop
    this.instance.setPixelRatio(this._curDpr);

    // Cache capped anisotropic filtering level (4x mobile keeps roads & walls sharp; 8x desktop)
    this.maxAnisotropy = Math.min(this.instance.capabilities.getMaxAnisotropy(), this._isTouchDevice ? 4 : 8);

    this.resize(window.innerWidth, window.innerHeight);
  }

  invalidateShadows() {
    this.instance.shadowMap.needsUpdate = true;
  }

  /**
   * Avoid mid-gameplay WebGL backbuffer resizing on mobile (setSize stalls Chrome/Safari GPUs for 100-300ms).
   * Static 1.15x DPR keeps textures crisp via 4x anisotropy with zero frame hitching.
   */
  recordFramePacing(_deltaMs) {
    // Intentionally no-op: keep stable allocated backbuffer to eliminate mobile compositor stalls.
  }

  /**
   * Resize renderer canvas.
   * @param {number} width
   * @param {number} height
   */
  resize(width, height) {
    this._vpW = width;
    this._vpH = height;
    this.instance.setSize(width, height, false);
  }

  /**
   * Render active scene with camera.
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   */
  render(scene, camera) {
    if (this.isContextLost) return;
    if (this._isTouchDevice && (++this._shadowFrame % 3) === 0) {
      this.instance.shadowMap.needsUpdate = true;
    }
    this.instance.render(scene, camera);
  }

  /**
   * Dispose renderer resources.
   */
  dispose() {
    this.canvas?.removeEventListener('webglcontextlost', this._onContextLost, false);
    this.canvas?.removeEventListener('webglcontextrestored', this._onContextRestored, false);
    this.instance.dispose();
  }
}
