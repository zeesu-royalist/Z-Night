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
    this.init();
  }

  init() {
    const horizonColor = new THREE.Color(0xcfd5da);
    this.scene.background = horizonColor;

    // Smooth atmospheric fog blending distant buildings into the horizon haze
    this.scene.fog = new THREE.FogExp2(0xcfd5da, 0.0038);

    this._createSkyDome();
  }

  /**
   * Build a lightweight single-draw-call procedural sky dome with horizon haze,
   * zenith sky gradient, and soft afternoon sun glow.
   */
  _createSkyDome() {
    const skyGeo = new THREE.SphereGeometry(460, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x5b84ac) },
        midColor: { value: new THREE.Color(0xa6bfd4) },
        horizonColor: { value: new THREE.Color(0xd7d6cf) },
        sunDir: { value: new THREE.Vector3(45, 120, 65).normalize() },
        sunColor: { value: new THREE.Color(0xfff2d6) }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 horizonColor;
        uniform vec3 sunDir;
        uniform vec3 sunColor;
        varying vec3 vWorldDir;
        void main() {
          float h = clamp(vWorldDir.y, 0.0, 1.0);
          vec3 sky = mix(horizonColor, midColor, smoothstep(0.0, 0.25, h));
          sky = mix(sky, topColor, smoothstep(0.22, 0.85, h));
          float sunDot = max(dot(normalize(vWorldDir), sunDir), 0.0);
          sky += sunColor * (pow(sunDot, 24.0) * 0.28 + pow(sunDot, 220.0) * 0.65);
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
   * Switch sky & fog mood cleanly between indoor SafeHouse and outdoor City.
   * @param {'home'|'city'} zone
   */
  setZone(zone) {
    if (zone === 'home') {
      if (this.skyDome) this.skyDome.visible = false;
      this.scene.background = new THREE.Color(0x1b1d22);
      this.scene.fog = null;
      this.scene.environmentIntensity = 0.45;
    } else {
      if (this.skyDome) this.skyDome.visible = true;
      this.scene.background = new THREE.Color(0xcfd5da);
      this.scene.fog = new THREE.FogExp2(0xcfd5da, 0.0038);
      this.scene.environmentIntensity = 0.88;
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
    envScene.background = new THREE.Color(0xc8d4de);

    const skyGeo = new THREE.SphereGeometry(20, 12, 8);
    const skyMat = new THREE.MeshBasicMaterial({ color: 0xdce8f2, side: THREE.BackSide });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));

    const groundGeo = new THREE.PlaneGeometry(40, 40);
    const groundMat = new THREE.MeshBasicMaterial({ color: 0x76726a, side: THREE.DoubleSide });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.rotation.x = Math.PI / 2;
    groundMesh.position.y = -4;
    envScene.add(groundMesh);

    const sunDiscGeo = new THREE.CircleGeometry(3.5, 12);
    const sunDiscMat = new THREE.MeshBasicMaterial({ color: 0xfff3db, side: THREE.DoubleSide });
    const sunDisc = new THREE.Mesh(sunDiscGeo, sunDiscMat);
    sunDisc.position.set(8, 14, 10);
    sunDisc.lookAt(0, 0, 0);
    envScene.add(sunDisc);

    this.envRenderTarget = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.88;

    skyGeo.dispose();
    skyMat.dispose();
    groundGeo.dispose();
    groundMat.dispose();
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
