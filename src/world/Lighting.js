import * as THREE from 'three';

/**
 * Lighting
 * Manages outdoor abandoned-city daylight & shadows vs balanced indoor Safe House lighting
 * so interior rooms keep rich depth and natural window shadows instead of flat overexposure.
 */
export class Lighting {
  /**
   * @param {THREE.Scene} scene
   */
  constructor(scene) {
    this.scene = scene;

    this.hemiLight = null;
    this.ambientLight = null;
    this.sunLight = null;

    this.sunOffset = new THREE.Vector3(45, 120, 65);
    this.shadowDist = 48;
    this.shadowMapSize = 2048;
    this.shadowTexelSize = (this.shadowDist * 2) / this.shadowMapSize;
    this._snappedTarget = new THREE.Vector3();

    this.init();
  }

  init() {
    // 1. Hemisphere sky/ground bounce
    this.hemiLight = new THREE.HemisphereLight(0xd9e8f5, 0x999086, 1.3);
    this.hemiLight.position.set(0, 150, 0);
    this.scene.add(this.hemiLight);

    // 2. Subtle ambient fill
    this.ambientLight = new THREE.AmbientLight(0xe4edf5, 0.72);
    this.scene.add(this.ambientLight);

    // 3. Directional Sunlight with texel-stable shadow frustum
    this.sunLight = new THREE.DirectionalLight(0xfff1da, 2.05);
    this.sunLight.position.copy(this.sunOffset);
    this.sunLight.castShadow = true;

    this.sunLight.shadow.mapSize.width = this.shadowMapSize;
    this.sunLight.shadow.mapSize.height = this.shadowMapSize;
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 260;

    const d = this.shadowDist;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;

    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.035;

    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
  }

  /**
   * Tune global daylight balance for indoor Safe House vs outdoor City.
   * @param {'home'|'city'} zone
   */
  setZone(zone) {
    if (zone === 'home') {
      // Dial down outdoor flood lights & skip 2048x2048 exterior shadow pass indoors
      if (this.hemiLight) this.hemiLight.intensity = 0.32;
      if (this.ambientLight) this.ambientLight.intensity = 0.22;
      if (this.sunLight) {
        this.sunLight.intensity = 0.35;
        this.sunLight.castShadow = false;
      }
    } else {
      if (this.hemiLight) this.hemiLight.intensity = 1.3;
      if (this.ambientLight) this.ambientLight.intensity = 0.72;
      if (this.sunLight) {
        this.sunLight.intensity = 2.05;
        this.sunLight.castShadow = true;
      }
    }
  }

  /**
   * Follow target with world-texel snapping to prevent shadow edge shimmer during movement.
   * @param {THREE.Vector3} [targetPosition]
   */
  update(targetPosition) {
    if (!targetPosition || !this.sunLight) return;

    const t = this.shadowTexelSize;
    this._snappedTarget.set(
      Math.round(targetPosition.x / t) * t,
      Math.round(targetPosition.y / t) * t,
      Math.round(targetPosition.z / t) * t
    );

    if (this.sunLight.target.position.distanceToSquared(this._snappedTarget) > 1e-6) {
      this.sunLight.target.position.copy(this._snappedTarget);
      this.sunLight.position.copy(this._snappedTarget).add(this.sunOffset);
    }
  }

  dispose() {
    if (this.hemiLight) this.scene.remove(this.hemiLight);
    if (this.ambientLight) this.scene.remove(this.ambientLight);
    if (this.sunLight) {
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
      }
      this.scene.remove(this.sunLight.target);
      this.scene.remove(this.sunLight);
    }
  }
}
