import * as THREE from 'three';

/**
 * Lighting
 * Manages outdoor Day-Night directional orbit & sky/ground bounce vs balanced indoor Safe House lighting.
 */
export class Lighting {
  constructor(scene) {
    this.scene = scene;
    this.activeZone = 'home';

    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    this.sunOrbitRadius = 142;
    this.sunOffset = new THREE.Vector3(45, 120, 65);
    this.shadowDist = isMobile ? 18 : 44;
    this.shadowMapSize = isMobile ? 1024 : 1536;
    this.shadowTexelSize = (this.shadowDist * 2) / this.shadowMapSize;
    this._snappedTarget = new THREE.Vector3();
    this._sunMoved = false;

    this._homeHemiSky = new THREE.Color(0xd9e8f5);
    this._homeHemiGround = new THREE.Color(0x999086);
    this._homeAmbient = new THREE.Color(0xe4edf5);
    this._homeSun = new THREE.Color(0xfff1da);

    this.hemiLight = new THREE.HemisphereLight(0xd9e8f5, 0x999086, 1.3);
    this.hemiLight.position.set(0, 150, 0);
    scene.add(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight(0xe4edf5, 0.72);
    scene.add(this.ambientLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1da, 2.05);
    this.sunLight.position.copy(this.sunOffset);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 280;
    this.sunLight.shadow.camera.left = -this.shadowDist;
    this.sunLight.shadow.camera.right = this.shadowDist;
    this.sunLight.shadow.camera.top = this.shadowDist;
    this.sunLight.shadow.camera.bottom = -this.shadowDist;
    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.035;
    this.sunLight.shadow.radius = isMobile ? 1.6 : 2.2;
    scene.add(this.sunLight, this.sunLight.target);
  }

  setZone(zone, atmo = null) {
    this.activeZone = zone;
    if (zone === 'home' || zone === 'underground') {
      const hasWindowSun = zone === 'home';
      this.hemiLight.color.copy(this._homeHemiSky);
      this.hemiLight.groundColor.copy(this._homeHemiGround);
      this.hemiLight.intensity = hasWindowSun ? 0.42 : 0.32;
      this.ambientLight.color.copy(this._homeAmbient);
      this.ambientLight.intensity = 0.22;
      this.sunLight.color.copy(this._homeSun);
      this.sunLight.intensity = hasWindowSun ? 0.0 : 0.35;
      this.sunLight.visible = !hasWindowSun;
      this.sunLight.castShadow = false;
    } else {
      this.sunLight.visible = true;
      this.sunLight.castShadow = true;
      if (atmo) this.applyDayNight(atmo);
    }
  }

  applyDayNight(atmo) {
    if (!atmo || this.activeZone !== 'city') return;
    this.hemiLight.color.copy(atmo.hemiSky);
    this.hemiLight.groundColor.copy(atmo.hemiGround);
    this.hemiLight.intensity = atmo.hemiIntensity;
    this.ambientLight.color.copy(atmo.ambientColor);
    this.ambientLight.intensity = atmo.ambientIntensity;
    this.sunLight.color.copy(atmo.lightColor);
    this.sunLight.intensity = atmo.lightIntensity;
    this.sunOffset.copy(atmo.shadowLightDir).multiplyScalar(this.sunOrbitRadius);
    this._sunMoved = true;
  }

  update(targetPosition) {
    if (!targetPosition) return;
    const t = this.shadowTexelSize;
    this._snappedTarget.set(
      Math.round(targetPosition.x / t) * t,
      Math.round(targetPosition.y / t) * t,
      Math.round(targetPosition.z / t) * t
    );

    if (this._sunMoved || this.sunLight.target.position.distanceToSquared(this._snappedTarget) > 1e-6) {
      this.sunLight.target.position.copy(this._snappedTarget);
      this.sunLight.position.copy(this._snappedTarget).add(this.sunOffset);
      this._sunMoved = false;
    }
  }

  dispose() {
    this.scene.remove(this.hemiLight, this.ambientLight, this.sunLight.target, this.sunLight);
    if (this.sunLight.shadow.map) this.sunLight.shadow.map.dispose();
  }
}
