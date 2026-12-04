import * as THREE from 'three';

/**
 * Camera
 * Third-person follow & orbit camera:
 * - Always keeps the hero centered in view.
 * - Supports free mouse-drag orbit around the hero (with visible mouse cursor).
 * - Smoothly auto-aligns behind the hero's back whenever the hero moves or turns.
 * - Prevents building occlusion via spring-arm raycasting.
 */
export class Camera {
  /**
   * @param {HTMLCanvasElement} domElement
   */
  constructor(domElement) {
    this.domElement = domElement;

    this.instance = new THREE.PerspectiveCamera(
      58,
      window.innerWidth / window.innerHeight,
      0.08,
      480 // Matches 450m atmospheric fog cutoff to frustum-cull distant unseen geometry
    );

    // Spherical follow parameters (proportional to city & 0.68m hero scale)
    this.yaw = -Math.PI / 2; // Start behind hero looking down main avenue (-X)
    this.pitch = 0.22;       // Over-the-shoulder vertical angle
    this.defaultPitch = 0.22;
    this.distance = 2.05;
    this.targetDistance = 2.05;
    this.minDistance = 1.1;
    this.maxDistance = 4.4;

    // Smooth auto-follow speed when returning behind active entity's back
    this.autoAlignSpeed = 6.0;
    this.inVehicle = false;

    // Center focus offset on hero upper torso/shoulders
    this.targetOffset = new THREE.Vector3(0, 0.56, 0);
    this.currentPivot = new THREE.Vector3(2.5, 6.86, 3.8);
    this.desiredPivot = new THREE.Vector3();

    // Scratch vectors & occlusion dirty-cache (zero per-frame allocations)
    this._mouseDelta = { x: 0, y: 0 };
    this._rayDir = new THREE.Vector3();
    this._desiredCamPos = new THREE.Vector3();
    this._cachedSafeDist = this.distance;
    this._lastCamHash = '';

    this.instance.position.set(7.0, 8.7, 3.8);
    this.instance.lookAt(this.currentPivot);
  }

  /**
   * Snap camera pivot & yaw immediately behind hero (used on initial spawn).
   * @param {THREE.Vector3} targetPosition
   * @param {number} [heroYaw]
   */
  snapTo(targetPosition, heroYaw) {
    if (!targetPosition) return;
    if (heroYaw !== undefined) {
      this.yaw = heroYaw;
    }
    this.currentPivot.copy(targetPosition).add(this.targetOffset);
    this._lWorld = null;
    this.applySphericalTransform(this.distance);
  }

  /**
   * Switch smoothly between cozy indoor framing and outdoor city third-person framing.
   * @param {boolean} isInterior
   */
  setInteriorMode(isInterior) {
    if (isInterior) {
      this.minDistance = 0.72;
      this.maxDistance = 2.1;
      this.distance = 1.38;
      this.targetDistance = 1.38;
      this.defaultPitch = 0.20;
      this.pitch = 0.20;
      this.targetOffset.set(0, 0.50, 0);
    } else {
      this.minDistance = 1.1;
      this.maxDistance = 4.4;
      this.distance = 2.05;
      this.targetDistance = 2.05;
      this.defaultPitch = 0.22;
      this.pitch = 0.22;
      this.targetOffset.set(0, 0.56, 0);
    }
  }

  /**
   * Switch smoothly between third-person on-foot framing and vehicle chase framing.
   * @param {boolean} isVehicle
   * @param {THREE.Vector3} [targetPos]
   * @param {number} [yaw]
   */
  setVehicleMode(isVehicle, targetPos, yaw) {
    this.inVehicle = isVehicle;
    if (isVehicle) {
      this.minDistance = 1.75;
      this.maxDistance = 6.5;
      this.targetDistance = 3.1;
      this.defaultPitch = 0.24;
      this.targetOffset.set(0, 0.46, 0);
      this.autoAlignSpeed = 5.0;
    } else {
      this.minDistance = 1.1;
      this.maxDistance = 4.4;
      this.targetDistance = 2.05;
      this.defaultPitch = 0.22;
      this.targetOffset.set(0, 0.56, 0);
      this.autoAlignSpeed = 6.0;
    }
    if (yaw !== undefined) this.yaw = yaw;
    if (targetPos) this.desiredPivot.copy(targetPos).add(this.targetOffset);
    this._lastCamHash = '';
  }

  /**
   * Update third-person camera orbit, auto-follow behind active entity, zoom, and occlusion.
   * @param {number} dt
   * @param {import('../player/Hero.js').Hero|null} hero
   * @param {import('./InputManager.js').InputManager} input
   * @param {import('../world/City.js').City} city
   * @param {object|null} [activeCar=null]
   */
  update(dt, hero, input, city, activeCar = null) {
    // 1. Free mouse-drag orbit around centered target + wheel zoom
    if (input) {
      input.consumeMouseDelta(this._mouseDelta);
      if (input.isDragging) {
        this.yaw -= this._mouseDelta.x;
        this.pitch = THREE.MathUtils.clamp(this.pitch + this._mouseDelta.y, -0.22, 1.12);
      }

      const wheel = input.consumeWheelDelta();
      if (wheel !== 0) {
        this.targetDistance = THREE.MathUtils.clamp(
          this.targetDistance + wheel,
          this.minDistance,
          this.maxDistance
        );
      }
    }

    const followPos = activeCar ? activeCar.group.position : (hero ? hero.getPosition() : null);
    const followYaw = activeCar ? activeCar.yaw : (hero ? hero.facingYaw : this.yaw);
    const isMoving = activeCar ? Math.abs(activeCar.speed) > 0.12 : Boolean(hero && hero.isMoving);

    // 2. Smoothly swing camera behind hero/car back whenever moving/turning
    //    (yields while user is actively dragging the mouse to look around)
    if (isMoving && (!input || !input.isDragging)) {
      const yawDiff = Math.atan2(
        Math.sin(followYaw - this.yaw),
        Math.cos(followYaw - this.yaw)
      );
      const alignAlpha = 1 - Math.exp(-this.autoAlignSpeed * dt);
      this.yaw += yawDiff * alignAlpha;

      // Gently restore comfortable chase pitch while moving
      const pitchAlpha = 1 - Math.exp(-2.5 * dt);
      this.pitch = THREE.MathUtils.lerp(this.pitch, this.defaultPitch, pitchAlpha);
    }

    // 3. Keep hero or active car centered at camera pivot (smooth vertical suspension tracking in vehicle mode)
    if (followPos) {
      this.desiredPivot.copy(followPos).add(this.targetOffset);
      const xzAlpha = 1 - Math.exp(-24 * dt);
      const yAlpha = activeCar ? 1 - Math.exp(-9.5 * dt) : xzAlpha;
      this.currentPivot.x = THREE.MathUtils.lerp(this.currentPivot.x, this.desiredPivot.x, xzAlpha);
      this.currentPivot.y = THREE.MathUtils.lerp(this.currentPivot.y, this.desiredPivot.y, yAlpha);
      this.currentPivot.z = THREE.MathUtils.lerp(this.currentPivot.z, this.desiredPivot.z, xzAlpha);
    }

    // 4. Smooth zoom distance
    const distAlpha = 1 - Math.exp(-12 * dt);
    this.distance = THREE.MathUtils.lerp(this.distance, this.targetDistance, distAlpha);

    // 5. Compute unobstructed camera position (only re-raycast when pivot/orbit/distance changed)
    const cosP = Math.cos(this.pitch);
    this._rayDir.set(
      -Math.sin(this.yaw) * cosP,
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * cosP
    ).normalize();

    let safeDistance = this.distance;
    if (city) {
      const moved =
        Math.abs(this.currentPivot.x - (this._lx || 0)) > 0.005 ||
        Math.abs(this.currentPivot.y - (this._ly || 0)) > 0.005 ||
        Math.abs(this.currentPivot.z - (this._lz || 0)) > 0.005 ||
        Math.abs(this.yaw - (this._lyaw || 0)) > 0.002 ||
        Math.abs(this.pitch - (this._lpitch || 0)) > 0.002 ||
        Math.abs(this.distance - (this._ldist || 0)) > 0.005 ||
        this._lWorld !== city;

      if (moved) {
        this._lx = this.currentPivot.x;
        this._ly = this.currentPivot.y;
        this._lz = this.currentPivot.z;
        this._lyaw = this.yaw;
        this._lpitch = this.pitch;
        this._ldist = this.distance;
        this._lWorld = city;
        this._cachedSafeDist = city.getCameraSafeDistance(this.currentPivot, this._rayDir, this.distance);
      }
      safeDistance = Math.min(this.distance, this._cachedSafeDist);
    }

    this.applySphericalTransform(safeDistance);
  }

  /**
   * Position camera around centered hero pivot and look at hero.
   * @param {number} dist
   */
  applySphericalTransform(dist) {
    const cosP = Math.cos(this.pitch);
    this._desiredCamPos.set(
      this.currentPivot.x - Math.sin(this.yaw) * cosP * dist,
      this.currentPivot.y + Math.sin(this.pitch) * dist,
      this.currentPivot.z - Math.cos(this.yaw) * cosP * dist
    );

    this.instance.position.copy(this._desiredCamPos);
    this.instance.lookAt(this.currentPivot);
  }

  /**
   * Handle canvas resize.
   * @param {number} width
   * @param {number} height
   */
  resize(width, height) {
    this.instance.aspect = width / height;
    this.instance.updateProjectionMatrix();
  }

  dispose() {
    // No external DOM listeners owned by Camera
  }
}
