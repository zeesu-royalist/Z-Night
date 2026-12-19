import * as THREE from 'three';

const TAU = Math.PI * 2;
const wrapAngle = (a) => {
  let d = a % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
};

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

    this._isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    this._baseFar = this._isMobile ? 520 : 780;
    this.instance = new THREE.PerspectiveCamera(
      58,
      window.innerWidth / window.innerHeight,
      0.03,
      this._baseFar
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
    this.fpsMode = false;
    this._isInterior = false;
    this.fpsPitch = 0;
    this._bobPhase = 0;
    this._fpsEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._smoothDx = 0;
    this._smoothDy = 0;
    this._recoilRecovery = 0;
    this._shakeTime = 0;
    this._bankAngle = 0;
    this._shakeIntensity = 0;

    // Center focus offset on hero upper torso/shoulders
    this.targetOffset = new THREE.Vector3(0, 0.56, 0);
    this.currentPivot = new THREE.Vector3(2.5, 6.86, 3.8);
    this.desiredPivot = new THREE.Vector3();

    // Scratch vectors & occlusion dirty-cache (zero per-frame allocations)
    this._mouseDelta = { x: 0, y: 0 };
    this._rayDir = new THREE.Vector3();
    this._desiredCamPos = new THREE.Vector3();
    this._cachedSafeDist = this.distance;
    this._cachedCamGroundY = null;
    this._lastCamHash = '';
    this.manualAim = false;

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
    this._cachedCamGroundY = null;
    this.manualAim = false;
    this.applySphericalTransform(this.distance);
  }

  /**
   * Switch smoothly between cozy indoor framing and outdoor city third-person framing.
   * @param {boolean} isInterior
   */
  setInteriorMode(isInterior) {
    this._isInterior = Boolean(isInterior);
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

  setFirstPersonMode(enabled) {
    const next = Boolean(enabled);
    if (this.fpsMode === next) return;
    this.fpsMode = next;
    this._lWorld = null;
    this._smoothDx = 0;
    this._smoothDy = 0;
    this._recoilRecovery = 0;
    this._shakeTime = 0;
    this._bankAngle = 0;
    this._shakeIntensity = 0;
    if (next) {
      this.fpsPitch = THREE.MathUtils.clamp(-this.pitch * 0.4, -0.75, 0.75);
    } else {
      this.pitch = this.defaultPitch;
      if (Math.abs(this.instance.fov - 58) > 0.1) {
        this.instance.fov = 58;
        this.instance.updateProjectionMatrix();
      }
    }
  }

  /**
   * Apply subtle upward muzzle climb on shot that recovers smoothly.
   * @param {number} amount
   */
  addRecoilPitch(amount = 0.011) {
    this.fpsPitch = THREE.MathUtils.clamp(this.fpsPitch + amount, -1.15, 1.15);
    this._recoilRecovery = Math.min(0.06, this._recoilRecovery + amount * 0.72);
  }

  /**
   * Trigger a short decaying micro camera shake.
   * @param {number} intensity
   */
  addShake(intensity = 0.012) {
    this._shakeIntensity = Math.min(0.045, Math.max(this._shakeIntensity, intensity));
    this._shakeTime = 0.14;
  }

  /**
   * Switch smoothly between third-person on-foot framing, vehicle chase framing, or flight framing.
   * @param {boolean|'car'|'helicopter'|'plane'|'boat'} isVehicle
   * @param {THREE.Vector3} [targetPos]
   * @param {number} [yaw]
   * @param {{ distance?: number, offsetY?: number }|null} [opts]
   */
  setVehicleMode(isVehicle, targetPos, yaw, opts = null) {
    this.inVehicle = Boolean(isVehicle);
    if (isVehicle === 'boat') {
      const dist = opts?.distance || 6.4;
      const offY = opts?.offsetY || 1.45;
      this.minDistance = dist * 0.6;
      this.maxDistance = dist * 2.2;
      this.targetDistance = dist;
      this.defaultPitch = 0.24;
      this.targetOffset.set(0, offY, 0);
      this.autoAlignSpeed = 4.6;
    } else if (isVehicle === 'plane') {
      const dist = opts?.distance || 8.0;
      const offY = opts?.offsetY || 1.4;
      this.minDistance = dist * 0.65;
      this.maxDistance = dist * 2.2;
      this.targetDistance = dist;
      this.defaultPitch = 0.19;
      this.targetOffset.set(0, offY, 0);
      this.autoAlignSpeed = 5.4;
    } else if (isVehicle === 'helicopter') {
      this.minDistance = 3.5;
      this.maxDistance = 11.5;
      this.targetDistance = 5.5;
      this.defaultPitch = 0.25;
      this.targetOffset.set(0, 0.95, 0);
      this.autoAlignSpeed = 4.4;
    } else if (isVehicle === 'bike') {
      this.minDistance = 1.25;
      this.maxDistance = 4.6;
      this.targetDistance = 2.15;
      this.defaultPitch = 0.23;
      this.targetOffset.set(0, 0.44, 0);
      this.autoAlignSpeed = 5.6;
    } else if (isVehicle) {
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
    if (this.fpsMode && !activeCar && hero) {
      this._updateFirstPerson(dt, hero, input);
      return;
    }

    const targetFar = activeCar?.isAircraft ? 780 : this._baseFar;
    if (this.instance.far !== targetFar) {
      this.instance.far = targetFar;
      this.instance.updateProjectionMatrix();
    }
    const isBike = Boolean(activeCar?.leanPivot);
    const fovBoost = isBike ? 8.5 : (activeCar?.chassisPivot ? 6.0 : 0);
    const targetFov = fovBoost > 0
      ? 58 + Math.min(fovBoost, Math.abs(activeCar.speed || 0) * (fovBoost / 14.0))
      : 58;
    if (Math.abs(this.instance.fov - targetFov) > 0.15) {
      this.instance.fov = THREE.MathUtils.lerp(this.instance.fov, targetFov, 1 - Math.exp(-8 * Math.min(dt, 0.05)));
      this.instance.updateProjectionMatrix();
    }
    const targetBank = isBike ? (activeCar.leanAngle || 0) * 0.085 : 0;
    this._bankAngle = THREE.MathUtils.lerp(this._bankAngle, targetBank, 1 - Math.exp(-9 * Math.min(dt, 0.05)));

    // 1. Free mouse-drag orbit around centered target + wheel zoom
    if (input) {
      input.consumeMouseDelta(this._mouseDelta);
      if (input.isDragging) {
        this.yaw -= this._mouseDelta.x;
        this.pitch = THREE.MathUtils.clamp(this.pitch + this._mouseDelta.y, -0.18, 1.12);
        if (!activeCar && Math.abs(this._mouseDelta.x) > 1e-4) {
          this.manualAim = true;
        }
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
    const isMoving = activeCar
      ? (Math.abs(activeCar.speed) > 0.12 || Math.abs(activeCar.verticalSpeed || 0) > 0.12)
      : Boolean(hero && hero.isMoving);

    // 2. Auto-follow moving vehicle or keyboard-steered hero; hold yaw after manual mouse/touch camera aim
    if (activeCar) this.manualAim = false;
    if (isMoving && (!input || !input.isDragging) && (activeCar || !this.manualAim)) {
      this.yaw += wrapAngle(followYaw - this.yaw) * (1 - Math.exp(-this.autoAlignSpeed * dt));
      this.pitch = THREE.MathUtils.lerp(this.pitch, this.defaultPitch, 1 - Math.exp(-2.5 * dt));
    }

    // 3. Keep hero or active car centered at camera pivot (smooth vertical suspension tracking in vehicle mode)
    if (followPos) {
      this.desiredPivot.copy(followPos).add(this.targetOffset);
      const xzAlpha = 1 - Math.exp(-24 * dt);
      const yAlpha = activeCar
        ? (activeCar.isAircraft ? 1 - Math.exp(-12.5 * dt) : 1 - Math.exp(-9.5 * dt))
        : xzAlpha;
      this.currentPivot.x = THREE.MathUtils.lerp(this.currentPivot.x, this.desiredPivot.x, xzAlpha);
      this.currentPivot.y = THREE.MathUtils.lerp(this.currentPivot.y, this.desiredPivot.y, yAlpha);
      this.currentPivot.z = THREE.MathUtils.lerp(this.currentPivot.z, this.desiredPivot.z, xzAlpha);
    }

    // 4. Smooth zoom distance
    this.distance = THREE.MathUtils.lerp(this.distance, this.targetDistance, 1 - Math.exp(-12 * dt));

    // 5. Compute unobstructed camera position (single trig evaluation reused across raycast & transform)
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);
    this._rayDir.set(-sinY * cosP, sinP, -cosY * cosP);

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

        // Sample ground height at the camera XY position to prevent sinking beneath slopes/roads
        const probeDist = Math.min(this.distance, this._cachedSafeDist);
        const camX = this.currentPivot.x - sinY * cosP * probeDist;
        const camZ = this.currentPivot.z - cosY * cosP * probeDist;
        const gy = city.getGroundHeight(camX, camZ, this.currentPivot.y + (this._isInterior ? 0.22 : 1.3), true);
        const validGround = gy !== null && Number.isFinite(gy) && gy <= this.currentPivot.y + (this._isInterior ? 0.25 : 1.2);
        const oceanCamFloor = this.currentPivot.y < 0.05 ? 0.56 : 0.62;
        this._cachedCamGroundY = validGround
          ? (this._isInterior ? gy : Math.max(gy, oceanCamFloor))
          : (this._isInterior ? null : oceanCamFloor);
      }
      safeDistance = Math.min(this.distance, this._cachedSafeDist);
    } else {
      this._cachedCamGroundY = null;
    }

    this.applySphericalTransform(safeDistance, sinY, cosY, sinP, cosP);
  }

  /**
   * Position camera around centered hero pivot and clamp cleanly above terrain/floor.
   */
  applySphericalTransform(dist, sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw), sinP = Math.sin(this.pitch), cosP = Math.cos(this.pitch)) {
    this._desiredCamPos.set(
      this.currentPivot.x - sinY * cosP * dist,
      this.currentPivot.y + sinP * dist,
      this.currentPivot.z - cosY * cosP * dist
    );

    if (this._cachedCamGroundY !== null) {
      const minCamY = this._cachedCamGroundY + 0.11;
      if (this._desiredCamPos.y < minCamY) {
        this._desiredCamPos.y = minCamY;
      }
    }

    this.instance.position.copy(this._desiredCamPos);
    if (Math.abs(this._bankAngle) > 0.0008) {
      const sinB = Math.sin(this._bankAngle);
      this.instance.up.set(-sinB * cosY, Math.cos(this._bankAngle), sinB * sinY);
    } else if (this.instance.up.x !== 0 || this.instance.up.z !== 0) {
      this.instance.up.set(0, 1, 0);
    }
    this.instance.lookAt(this.currentPivot);
  }

  _updateFirstPerson(dt, hero, input) {
    this.instance.up.set(0, 1, 0);
    this._bankAngle = 0;
    const clampedDt = Math.min(dt, 0.05);
    if (input) {
      input.consumeMouseDelta(this._mouseDelta);
      const locked = Boolean(document.pointerLockElement);
      if (locked || input.isDragging || input.fpsPointerMode) {
        const alpha = 1 - Math.exp(-34 * clampedDt);
        this._smoothDx = THREE.MathUtils.lerp(this._smoothDx, this._mouseDelta.x, alpha);
        this._smoothDy = THREE.MathUtils.lerp(this._smoothDy, this._mouseDelta.y, alpha);

        const edgeTurn = input.getEdgeTurnSpeed ? input.getEdgeTurnSpeed() : 0;
        const edgePitch = input.getEdgePitchSpeed ? input.getEdgePitchSpeed() : 0;
        this.yaw -= this._smoothDx;
        this.yaw += edgeTurn * 2.2 * clampedDt;
        this.fpsPitch = THREE.MathUtils.clamp(this.fpsPitch - this._smoothDy + edgePitch * 1.45 * clampedDt, -1.15, 1.15);
      } else {
        this._smoothDx = 0;
        this._smoothDy = 0;
      }
      input.consumeWheelDelta();
    }

    if (this._recoilRecovery > 0.0001) {
      const recStep = this._recoilRecovery * (1 - Math.exp(-9.0 * clampedDt));
      this.fpsPitch = THREE.MathUtils.clamp(this.fpsPitch - recStep, -1.15, 1.15);
      this._recoilRecovery = Math.max(0, this._recoilRecovery - recStep);
    }

    let shakePitch = 0;
    let shakeYaw = 0;
    if (this._shakeTime > 0) {
      this._shakeTime = Math.max(0, this._shakeTime - clampedDt);
      const s = this._shakeIntensity * (this._shakeTime / 0.14);
      shakePitch = Math.sin(this._shakeTime * 195) * s;
      shakeYaw = Math.cos(this._shakeTime * 145) * s * 0.65;
    }

    const hPos = hero.getPosition();
    if (hero.isMoving) {
      this._bobPhase += clampedDt * (hero.currentSpeed > 3.1 ? 12.5 : 8.8);
    }
    const bobAmp = hero.isMoving ? 0.011 : 0;
    const bobY = Math.sin(this._bobPhase) * bobAmp;

    this.instance.position.set(hPos.x, hPos.y + 0.59 + bobY, hPos.z);

    this._fpsEuler.set(
      THREE.MathUtils.clamp(this.fpsPitch + shakePitch, -1.15, 1.15),
      this.yaw + Math.PI + shakeYaw,
      0,
      'YXZ'
    );
    this.instance.quaternion.setFromEuler(this._fpsEuler);

    if (Math.abs(this.instance.fov - 60) > 0.05) {
      this.instance.fov = THREE.MathUtils.lerp(this.instance.fov, 60, 1 - Math.exp(-18 * clampedDt));
      this.instance.updateProjectionMatrix();
    }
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
