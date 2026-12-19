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
    this._cityBg = new THREE.Color(0x709ec9);
    this._cityFog = new THREE.FogExp2(0x709ec9, 0.0016);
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
   * directional sun scatter, soft drifting procedural clouds, Sun/Moon discs, and night stars.
   */
  _createSkyDome() {
    const skyGeo = new THREE.SphereGeometry(200, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
      fog: false,
      toneMapped: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x154896) },
        midColor: { value: new THREE.Color(0x3474c4) },
        horizonColor: { value: new THREE.Color(0x80add9) },
        uFogColor: { value: new THREE.Color(0x709ec9) },
        sunDir: { value: new THREE.Vector3(45, 120, 65).normalize() },
        moonDir: { value: new THREE.Vector3(-45, -120, -65).normalize() },
        sunColor: { value: new THREE.Color(0xfff3dc) },
        moonColor: { value: new THREE.Color(0xcbdcff) },
        cloudColor: { value: new THREE.Color(0xfafcff) },
        cloudOpacity: { value: 0.32 },
        uCloudTime: { value: 0.0 },
        nightFactor: { value: 0.0 },
        starVisibility: { value: 0.0 },
        horizonWarmth: { value: 0.08 }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vWorldDir = normalize(position);
          vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = clipPos.xyww;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor, midColor, horizonColor, uFogColor, sunDir, moonDir, sunColor, moonColor, cloudColor;
        uniform float cloudOpacity, uCloudTime, nightFactor, starVisibility, horizonWarmth;
        varying vec3 vWorldDir;

        float hash31(vec3 p) {
          p = fract(p * vec3(443.897, 441.423, 437.195));
          p += dot(p, p.yzx + 19.19);
          return fract((p.x + p.y) * p.z);
        }

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float ridgeN(vec2 p) {
          float r = 1.0 - abs(vnoise(p) * 2.0 - 1.0);
          return r * r;
        }

        float mtnHeight(vec2 p, float seed) {
          float env = smoothstep(0.12, 0.54, vnoise(p * 1.45 + seed));
          float h = ridgeN(p * 5.6 + seed) * 0.54
                  + ridgeN(p * 14.0 - seed * 1.3) * 0.28
                  + ridgeN(p * 36.0 + seed * 2.1) * 0.12
                  + vnoise(p * 88.0 + seed) * 0.06;
          return env * h;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 sky = mix(horizonColor, midColor, smoothstep(0.0, 0.16, h));
          sky = mix(sky, topColor, smoothstep(0.12, 0.58, h));

          // Directional sunrise / golden-hour / sunset horizon scatter (zero pow() ALU)
          float sunDot = max(dot(dir, sunDir), 0.0);
          float sunUp = smoothstep(-0.16, 0.12, sunDir.y);
          if (horizonWarmth > 0.01 && h < 0.55 && dir.y > -0.05) {
            vec2 dXZ = dir.xz / max(length(dir.xz), 1e-4);
            vec2 sXZ = sunDir.xz / max(length(sunDir.xz), 1e-4);
            float az = max(dot(dXZ, sXZ), 0.0);
            float lowBand = 1.0 - smoothstep(0.0, 0.52, h);
            sky += sunColor * (az * az * lowBand * horizonWarmth * 0.32);
          }

          // Fast squaring for Sun disc + warm atmospheric corona
          float s2 = sunDot * sunDot;
          float s8 = s2 * s2 * s2 * s2;
          float sHalo = s8 * s8 * sunDot;
          float sunCore = smoothstep(0.9985, 0.99945, sunDot);
          sky += sunColor * (sunCore * 1.1 + sHalo * (0.24 + horizonWarmth * 0.20)) * sunUp;

          // Moon disc & soft halo (skipped during daytime)
          if (nightFactor > 0.12) {
            float moonDot = max(dot(dir, moonDir), 0.0);
            float moonUp = smoothstep(-0.08, 0.14, moonDir.y);
            float m2 = moonDot * moonDot;
            float m8 = m2 * m2 * m2 * m2;
            float mHalo = m8 * m8 * m8 * 0.22;
            float moonCore = smoothstep(0.99925, 0.9995, moonDot);
            sky += moonColor * (moonCore * 1.1 + mHalo) * moonUp * nightFactor;
          }

          // Subtle drifting layered procedural clouds with sunlit rim & soft shaded undersides
          float cloudAlpha = 0.0;
          if (h > 0.02 && cloudOpacity > 0.01) {
            vec2 proj = dir.xz / (h + 0.22);
            vec2 cloudUv = proj * 1.32 + vec2(uCloudTime * 0.010, uCloudTime * 0.004);
            float n1 = vnoise(cloudUv);
            float n2 = vnoise(cloudUv * 2.25 + vec2(n1 * 0.45, uCloudTime * 0.006));
            float cirrus = vnoise(proj * vec2(0.85, 2.35) + vec2(uCloudTime * 0.007, -uCloudTime * 0.003));

            float puff = smoothstep(0.47, 0.81, n1 * 0.65 + n2 * 0.35);
            float wisp = smoothstep(0.58, 0.88, cirrus) * 0.38;
            float horizonFade = smoothstep(0.02, 0.24, h);
            cloudAlpha = clamp(puff + wisp * (1.0 - puff), 0.0, 1.0) * horizonFade * cloudOpacity;

            float topLit = clamp((n1 - n2) * 1.35 + 0.54, 0.0, 1.0);
            float rimGlow = (sHalo * 0.55 + sunDot * 0.38) * sunUp;
            vec3 cloudBase = mix(cloudColor * 0.78, cloudColor * 1.04, topLit);
            vec3 cloudLit = mix(cloudBase, mix(cloudColor, sunColor, 0.55), clamp(rimGlow * (0.45 + horizonWarmth * 0.55), 0.0, 0.92));
            sky = mix(sky, cloudLit, cloudAlpha);
          }

          // Sparse, crisp stars with natural cool/warm tint (attenuated behind clouds)
          if (starVisibility > 0.05 && h > 0.09) {
            vec3 cell = floor(dir * 64.0);
            float starRand = hash31(cell);
            if (starRand > 0.991) {
              vec3 f = fract(dir * 64.0) - 0.5;
              float core = 1.0 - smoothstep(0.0, 0.052, dot(f, f));
              float cloudOcclude = 1.0 - cloudAlpha * 0.92;
              vec3 starTint = mix(vec3(0.80, 0.89, 1.0), vec3(1.0, 0.94, 0.84), fract(starRand * 73.0));
              float starBright = 0.65 + 0.35 * fract(starRand * 191.0);
              sky += starTint * core * starBright * smoothstep(0.09, 0.35, h) * starVisibility * cloudOcclude;
            }
          }

          // Seamless horizon dissolve into exact fogColor before drawing infinity-far mountains
          float horizonFog = 1.0 - smoothstep(-0.025, 0.02, dir.y);
          sky = mix(sky, uFogColor, horizonFog);

          // Crisp, multi-octave 360-degree distant alpine silhouettes grounded at horizon (0 extra draw calls)
          if (dir.y > -0.004 && dir.y < 0.028) {
            vec2 pH = dir.xz * inversesqrt(max(dot(dir.xz, dir.xz), 1e-4));
            float hFar = mtnHeight(pH, 1.3) * 0.024;
            float hNear = mtnHeight(pH, 7.9) * 0.015;
            if (dir.y < max(hFar, hNear) + 0.0015) {
              vec2 tang = vec2(-pH.y, pH.x);
              vec2 sXZ = sunDir.xz * inversesqrt(max(dot(sunDir.xz, sunDir.xz), 1e-4));
              float sunSide = dot(tang, sXZ);
              float baseFade = smoothstep(-0.003, 0.007, dir.y);
              vec3 shadeCol = mix(uFogColor * 0.86, midColor * 0.80, 0.22);
              vec3 litCol = mix(horizonColor, uFogColor, 0.68) + sunColor * (0.06 * horizonWarmth * sunUp);

              float farMask = smoothstep(dir.y - 0.0012, dir.y + 0.0010, hFar);
              if (farMask > 0.001) {
                float slopeF = (mtnHeight(pH + tang * 0.006, 1.3) * 0.024 - hFar) * 180.0;
                float litF = clamp(0.45 + slopeF * sunSide * 0.35, 0.05, 1.0);
                vec3 farRock = mix(mix(shadeCol, litCol, litF), uFogColor * 0.84, nightFactor * 0.85);
                sky = mix(sky, farRock, farMask * baseFade * 0.30);
              }

              float nearMask = smoothstep(dir.y - 0.0011, dir.y + 0.0009, hNear);
              if (nearMask > 0.001) {
                float slopeN = (mtnHeight(pH + tang * 0.006, 7.9) * 0.015 - hNear) * 220.0;
                float litN = clamp(0.45 + slopeN * sunSide * 0.35, 0.05, 1.0);
                vec3 nearRock = mix(mix(shadeCol * 0.94, litCol * 0.98, litN), uFogColor * 0.78, nightFactor * 0.88);
                sky = mix(sky, nearRock, nearMask * baseFade * 0.38);
              }
            }
          }

          gl_FragColor = vec4(sky, 1.0);
          #include <colorspace_fragment>
        }
      `
    });

    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.name = 'ProceduralSkyDome';
    this.skyDome.frustumCulled = false;
    // Draw at the end of opaque pass at far depth (z == w) so Early-Z skips all occluded pixels behind city & ocean
    this.skyDome.renderOrder = 5;
    this.scene.add(this.skyDome);
  }

  /**
   * Keep sky dome centered on camera and advance subtle cloud drift.
   * @param {THREE.Vector3} cameraPos
   * @param {number} [dt=0]
   */
  updateSkyPosition(cameraPos, dt = 0) {
    if (this.skyDome && this.skyDome.visible) {
      this.skyDome.position.copy(cameraPos);
      if (dt > 0 && this.skyDome.material?.uniforms?.uCloudTime) {
        this.skyDome.material.uniforms.uCloudTime.value =
          (this.skyDome.material.uniforms.uCloudTime.value + dt) % 10000;
      }
    }
  }

  /**
   * Apply live DayNightCycle atmospheric sky, fog, and IBL state when outdoors.
   * Only pushes full color/direction uniforms when atmosphere is dirty.
   * @param {object} atmo
   */
  applyAtmosphere(atmo, force = false) {
    if (!atmo || (!force && !atmo.dirty) || this.activeZone !== 'city') return;

    this._cityBg.copy(atmo.fogColor);
    this._cityFog.color.copy(atmo.fogColor);
    this._cityFog.density = atmo.fogDensity;
    this.scene.environmentIntensity = atmo.envIntensity;

    const u = this.skyDome?.material?.uniforms;
    if (u) {
      u.topColor.value.copy(atmo.skyTop);
      u.midColor.value.copy(atmo.skyMid);
      u.horizonColor.value.copy(atmo.skyHorizon);
      u.uFogColor.value.copy(atmo.fogColor);
      u.sunColor.value.copy(atmo.sunGlow);
      u.sunDir.value.copy(atmo.sunDir);
      u.moonDir.value.copy(atmo.moonDir);
      if (atmo.cloudColor) u.cloudColor.value.copy(atmo.cloudColor);
      if (atmo.cloudOpacity !== undefined) u.cloudOpacity.value = atmo.cloudOpacity;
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
        this.applyAtmosphere(atmo, true);
      } else {
        this.scene.environmentIntensity = 0.40;
      }
    }
  }

  /**
   * Generate a lightweight procedural outdoor daylight IBL environment map
   * so PBR surfaces receive natural sky and ground bounce reflections.
   * @param {THREE.WebGLRenderer} webglRenderer
   */
  initEnvironment(webglRenderer) {
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    const pmrem = new THREE.PMREMGenerator(webglRenderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x98afc4);

    // Photoreal procedural city-skyline + sunlit cloud HDR reflection cube (runs once at boot; zero per-frame cost)
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      toneMapped: false,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        float hash11(float p) { return fract(sin(p * 127.1) * 43758.5453); }
        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          float az = atan(d.z, d.x);

          vec3 zenith = vec3(0.08, 0.24, 0.58);
          vec3 midSky = vec3(0.24, 0.48, 0.84);
          vec3 col = y >= 0.0
            ? mix(midSky, zenith, smoothstep(0.0, 0.72, y))
            : mix(vec3(0.06, 0.07, 0.09), vec3(0.02, 0.024, 0.03), smoothstep(0.0, -0.25, y));

          // Sculpted sunlit clouds reflected smoothly along car roofs, hoods & windshields
          if (y > 0.06) {
            float cl = smoothstep(0.25, 0.88, sin(az * 3.0 + y * 5.0) * sin(d.x * 4.5 + d.z * 3.5) * 0.5 + 0.5);
            col += vec3(1.55, 1.62, 1.75) * cl * smoothstep(0.08, 0.35, y) * (1.0 - smoothstep(0.55, 0.92, y));
          }

          // Stepped 360-deg skyscraper skyline silhouette so car doors & glass reflect real buildings
          float bId = floor((az + 3.14159265) * 3.8);
          float bH = 0.05 + 0.16 * hash11(bId);
          if (y >= -0.02 && y < bH) {
            float winLit = step(0.68, hash11(bId * 13.0 + floor(y * 42.0)));
            vec3 bldg = mix(vec3(0.035, 0.045, 0.065), vec3(0.55, 0.62, 0.74), winLit * 0.45);
            col = bldg;
          }

          // Razor-sharp street horizon & dual HDR sun/sky highlights
          col += vec3(1.45, 1.54, 1.70) * exp(-abs(y) * 32.0);
          float s1 = max(0.0, dot(d, normalize(vec3(0.45, 0.78, 0.56))));
          float s2 = max(0.0, dot(d, normalize(vec3(-0.62, 0.54, -0.44))));
          col += vec3(12.0, 11.2, 9.6) * pow(s1, 240.0) + vec3(1.5, 1.4, 1.2) * pow(s1, 18.0);
          col += vec3(4.0, 4.5, 5.4) * pow(s2, 90.0);
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const skyGeo = new THREE.SphereGeometry(20, 64, 40);
    envScene.add(new THREE.Mesh(skyGeo, skyMat));

    this.envRenderTarget = pmrem.fromScene(envScene, 0);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.88;

    skyGeo.dispose();
    skyMat.dispose();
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
