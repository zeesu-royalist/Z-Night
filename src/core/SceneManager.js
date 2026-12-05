import * as THREE from 'three';

/**
 * SceneManager
 * Manages the Three.js scene, procedural atmospheric sky dome shader,
 * exponential distance fog, and outdoor daylight IBL environment map.
 */
export class SceneManager {
  constructor() {
    this.scene = new THREE.Scene();
    this.envRenderTarget = null;
    this.skyDome = null;
    this._homeBg = new THREE.Color(0x1b1d22);
    this._cityBg = new THREE.Color(0xcfd5da);
    this._cityFog = new THREE.FogExp2(0xcfd5da, 0.0038);
    this.activeZone = 'home';
    this.init();
  }

  init() {
    this.scene.background = this._cityBg;

    // Smooth atmospheric fog blending distant buildings into the horizon haze
    this.scene.fog = this._cityFog;

    this._createSkyDome();
  }

  /**
   * Build a lightweight single-draw-call procedural sky dome with dynamic horizon haze,
   * zenith gradient, Sun/Moon discs, sunset scatter, and twinkling night stars.
   */
  _createSkyDome() {
    const skyGeo = new THREE.SphereGeometry(740, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x5284b5) },
        midColor: { value: new THREE.Color(0x9ec1de) },
        horizonColor: { value: new THREE.Color(0xdce0d8) },
        sunDir: { value: new THREE.Vector3(45, 120, 65).normalize() },
        moonDir: { value: new THREE.Vector3(-45, -120, -65).normalize() },
        sunColor: { value: new THREE.Color(0xfff0cf) },
        moonColor: { value: new THREE.Color(0xcbdcff) },
        nightFactor: { value: 0.0 },
        starVisibility: { value: 0.0 },
        horizonWarmth: { value: 0.15 }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 topColor, midColor, horizonColor, sunDir, moonDir, sunColor, moonColor;
        uniform float nightFactor, starVisibility, horizonWarmth;
        varying vec3 vWorldDir;

        float hash31(vec3 p) {
          p = fract(p * vec3(443.897, 441.423, 437.195));
          p += dot(p, p.yzx + 19.19);
          return fract((p.x + p.y) * p.z);
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 sky = mix(horizonColor, midColor, smoothstep(0.0, 0.26, h));
          sky = mix(sky, topColor, smoothstep(0.22, 0.86, h));

          // Fast squaring for Sun disc + warm horizon scatter (zero pow() ALU)
          float sunDot = max(dot(dir, sunDir), 0.0);
          float sunUp = smoothstep(-0.18, 0.08, sunDir.y);
          float s2 = sunDot * sunDot;
          float s8 = s2 * s2 * s2 * s2;
          float sHalo = s8 * s8 * sunDot;
          float sunCore = smoothstep(0.9985, 0.9994, sunDot);
          sky += sunColor * (sunCore + sHalo * (0.26 + horizonWarmth * 0.22)) * sunUp;

          // Moon disc & soft halo (skipped during daytime)
          if (nightFactor > 0.15) {
            float moonDot = max(dot(dir, moonDir), 0.0);
            float moonUp = smoothstep(-0.08, 0.12, moonDir.y);
            float m2 = moonDot * moonDot;
            float m8 = m2 * m2 * m2 * m2;
            float mHalo = m8 * m8 * m8 * 0.20;
            float moonCore = smoothstep(0.99925, 0.9995, moonDot);
            sky += moonColor * (moonCore * 1.1 + mHalo) * moonUp * nightFactor;
          }

          // Sparse, crisp procedural stars (skipped during daytime, zero sin/sqrt)
          if (starVisibility > 0.05 && h > 0.1) {
            vec3 cell = floor(dir * 60.0);
            if (hash31(cell) > 0.992) {
              vec3 f = fract(dir * 60.0) - 0.5;
              float core = 1.0 - smoothstep(0.0, 0.055, dot(f, f));
              sky += vec3(0.84, 0.90, 1.0) * core * smoothstep(0.1, 0.35, h) * starVisibility * 0.85;
            }
          }

          gl_FragColor = vec4(sky, 1.0);
        }
      `
    });

    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.name = 'ProceduralSkyDome';
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -10;
    this.scene.add(this.skyDome);
  }

  /**
   * Keep sky dome centered on camera so horizon never clips.
   * @param {THREE.Vector3} cameraPos
   */
  updateSkyPosition(cameraPos) {
    if (this.skyDome && this.skyDome.visible) {
      this.skyDome.position.copy(cameraPos);
    }
  }

  /**
   * Apply live DayNightCycle atmospheric sky, fog, and IBL state when outdoors.
   * Only pushes full color/direction uniforms when atmosphere is dirty.
   * @param {object} atmo
   * @param {number} elapsedSec
   */
  applyAtmosphere(atmo) {
    if (!atmo || !atmo.dirty || this.activeZone !== 'city') return;

    this._cityBg.copy(atmo.fogColor);
    this._cityFog.color.copy(atmo.fogColor);
    this._cityFog.density = atmo.fogDensity;
    this.scene.environmentIntensity = atmo.envIntensity;

    const u = this.skyDome?.material?.uniforms;
    if (u) {
      u.topColor.value.copy(atmo.skyTop);
      u.midColor.value.copy(atmo.skyMid);
      u.horizonColor.value.copy(atmo.skyHorizon);
      u.sunColor.value.copy(atmo.sunGlow);
      u.sunDir.value.copy(atmo.sunDir);
      u.moonDir.value.copy(atmo.moonDir);
      u.nightFactor.value = atmo.nightFactor;
      u.starVisibility.value = atmo.starVisibility;
      u.horizonWarmth.value = atmo.horizonWarmth;
    }
  }

  /**
   * Switch sky & fog mood cleanly between indoor SafeHouse and outdoor City.
   * @param {'home'|'city'} zone
   * @param {object} [atmo]
   */
  setZone(zone, atmo = null) {
    this.activeZone = zone;
    if (zone === 'home') {
      if (this.skyDome) this.skyDome.visible = false;
      this.scene.background = this._homeBg;
      this.scene.fog = null;
      this.scene.environmentIntensity = 0.45;
    } else {
      if (this.skyDome) this.skyDome.visible = true;
      this.scene.background = this._cityBg;
      this.scene.fog = this._cityFog;
      if (atmo) {
        this.applyAtmosphere(atmo);
      } else {
        this.scene.environmentIntensity = 0.88;
      }
    }
  }

  /**
   * Generate a lightweight procedural outdoor daylight IBL environment map
   * so PBR surfaces receive natural sky and ground bounce reflections.
   * @param {THREE.WebGLRenderer} webglRenderer
   */
  initEnvironment(webglRenderer) {
    const pmrem = new THREE.PMREMGenerator(webglRenderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x98afc4);

    // Rich sky-zenith -> pale horizon -> dark urban ground bounce for crisp PBR vehicle & glass reflections
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        void main() {
          float y = vDir.y;
          vec3 zenith = vec3(0.28, 0.46, 0.68);
          vec3 horizon = vec3(0.84, 0.87, 0.90);
          vec3 ground = vec3(0.22, 0.23, 0.25);
          vec3 col = y >= 0.0
            ? mix(horizon, zenith, smoothstep(0.0, 0.65, y))
            : mix(horizon * 0.72, ground, smoothstep(0.0, -0.32, y));
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const skyGeo = new THREE.SphereGeometry(20, 16, 12);
    envScene.add(new THREE.Mesh(skyGeo, skyMat));

    const sunDiscGeo = new THREE.CircleGeometry(2.8, 16);
    const sunDiscMat = new THREE.MeshBasicMaterial({ color: 0xfff6e0, side: THREE.DoubleSide });
    const sunDisc = new THREE.Mesh(sunDiscGeo, sunDiscMat);
    sunDisc.position.set(8, 14, 10);
    sunDisc.lookAt(0, 0, 0);
    envScene.add(sunDisc);

    this.envRenderTarget = pmrem.fromScene(envScene, 0.035);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.88;

    skyGeo.dispose();
    skyMat.dispose();
    sunDiscGeo.dispose();
    sunDiscMat.dispose();
    pmrem.dispose();
  }

  getScene() {
    return this.scene;
  }

  dispose() {
    this.scene.traverse((obj) => {
      if (obj.isMesh) {
        if (obj.geometry) obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat) continue;
          if (mat.map) mat.map.dispose();
          if (mat.normalMap) mat.normalMap.dispose();
          if (mat.roughnessMap) mat.roughnessMap.dispose();
          mat.dispose();
        }
      }
    });

    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    this.scene.clear();
  }
}
