import * as THREE from 'three';

const TRACER_POOL_SIZE = 16;
const PARTICLE_POOL_SIZE = 28;
const SHELL_POOL_SIZE = 20;
const MAG_SIZE = 30;
const INITIAL_RESERVE = 180;
const FIRE_INTERVAL = 0.098;
const RELOAD_SECONDS = 1.45;
const BODY_DAMAGE = 35;
const HEADSHOT_DAMAGE = 85;
const MAX_RANGE = 68.0;

/**
 * Frame-rate independent exponential smoothing factor (identical feel at 30/60/120/240 Hz).
 */
function damp(current, target, lambda, dt) {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

/**
 * First-Person M4 Carbine Combat System.
 * Mounts the full FPS arms + gloved hands + M4 rifle model directly in camera view space
 * matching FPS_Camera_j_01 alignment, with ready hold, iron-sight ADS aiming,
 * Fire/Reload animations, analytical zombie hitboxes, tracers, and blood bursts.
 */
export class WeaponSystem {
  constructor(scene, camera, maxAnisotropy = 4) {
    this.scene = scene;
    this.camera = camera;
    this.maxAnisotropy = maxAnisotropy;

    // Ensure PerspectiveCamera is in the scene graph so camera-locked FPS viewmodel renders cleanly
    this.scene.add(this.camera.instance);

    this.root = new THREE.Group();
    this.root.name = 'M4FPSViewModel';
    this.root.visible = false;
    this.camera.instance.add(this.root);

    // Flip model's +Z forward to camera's -Z view direction
    this.viewPivot = new THREE.Group();
    this.viewPivot.rotation.y = Math.PI;
    this.root.add(this.viewPivot);

    this.rifleModel = null;
    this.mixer = null;
    this.actions = {};
    this._hipOffset = new THREE.Vector3(0.055, -0.02, -0.15);
    this._adsOffset = new THREE.Vector3(0.001, 0.012, -0.05);

    // Weapon state
    this.equipped = false;
    this.magAmmo = MAG_SIZE;
    this.magSize = MAG_SIZE;
    this.reserveAmmo = INITIAL_RESERVE;
    this.kills = 0;
    this.isReloading = false;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.recoilKick = 0;
    this.aimWeight = 0;
    this.flashTimer = 0;
    this._bobTimer = 0;
    this._lagX = 0;
    this._lagY = 0;

    this._audioCtx = null;
    this._gunshotNoiseBuffer = null;
    this._lastAudioShotTime = 0;
    this._hoverCooldown = 0;
    this._cachedHover = null;

    // Pool activity counters & cursors for O(1) idle updates and zero closure allocations
    this._activeTracers = 0;
    this._activeParticles = 0;
    this._activeShells = 0;
    this._tracerCursor = 0;
    this._shellCursor = 0;

    // Reusable math temporaries
    this._rayOrigin = new THREE.Vector3();
    this._rayDir = new THREE.Vector3();
    this._aimPoint = new THREE.Vector3();
    this._muzzleWorld = new THREE.Vector3();
    this._shotDir = new THREE.Vector3();
    this._lookMat = new THREE.Matrix4();
    this._up = new THREE.Vector3(0, 1, 0);
    this._bvhHit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._rayQueryResult = { zombieHit: null, animalHit: null, worldHitPoint: null, bestDist: MAX_RANGE };
    this._hoverResult = { zombie: null, animal: null, hp: 0, maxHp: 0, isHeadshot: false, distance: 0 };
    this._mat4 = new THREE.Matrix4();
    this._quat = new THREE.Quaternion();
    this._scale = new THREE.Vector3();
    this._pos = new THREE.Vector3();
    this._color = new THREE.Color();

    // Subtle tactical fill light so gloved arms & M4 sights stay clear at midnight
    this._vmLight = new THREE.PointLight(0xdbeafe, 0.55, 2.4, 1.4);
    this._vmLight.position.set(0.14, 0.18, -0.05);
    this.root.add(this._vmLight);

    // Underbarrel tactical flashlight (illuminates zombies & dark streets at Night)
    this._tacticalTorch = new THREE.SpotLight(0xf1f5ff, 0, 26, Math.PI / 5.4, 0.58, 1.35);
    this._tacticalTorch.castShadow = false;
    this._tacticalTorch.position.set(0.03, -0.04, -0.45);
    this._tacticalTorch.target.position.set(0, -0.06, -12.0);
    this.root.add(this._tacticalTorch);
    this.root.add(this._tacticalTorch.target);

    // Muzzle flash star + gunshot night flash
    this._flashGroup = new THREE.Group();
    this._flashGeo = new THREE.PlaneGeometry(0.11, 0.11);
    this._flashMat = new THREE.MeshBasicMaterial({
      color: 0xffd27d,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const planeA = new THREE.Mesh(this._flashGeo, this._flashMat);
    const planeB = new THREE.Mesh(this._flashGeo, this._flashMat);
    planeB.rotation.y = Math.PI / 2;
    const planeC = new THREE.Mesh(this._flashGeo, this._flashMat);
    planeC.rotation.x = Math.PI / 2;
    this._flashGroup.add(planeA, planeB, planeC);
    this._flashGroup.visible = false;
    this.root.add(this._flashGroup);

    this._flashLight = new THREE.PointLight(0xffb44c, 0, 8.0, 1.8);
    this._flashLight.position.set(0, -0.04, -0.58);
    this.root.add(this._flashLight);

    // Instanced bullet tracers (1 draw call)
    this._tracerGeo = new THREE.CylinderGeometry(0.0045, 0.002, 1.0, 5);
    this._tracerGeo.rotateX(Math.PI / 2);
    this._tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffe49e,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this._tracerMesh = new THREE.InstancedMesh(this._tracerGeo, this._tracerMat, TRACER_POOL_SIZE);
    this._tracerMesh.frustumCulled = false;
    this._tracerMesh.count = 0;
    this.scene.add(this._tracerMesh);
    this._tracers = Array.from({ length: TRACER_POOL_SIZE }, () => ({
      active: false,
      age: 0,
      maxAge: 0.075,
      origin: new THREE.Vector3(),
      dir: new THREE.Vector3(),
      length: 1
    }));

    // Instanced blood & wall-spark bursts (1 draw call)
    this._particleGeo = new THREE.BoxGeometry(0.022, 0.022, 0.022);
    this._particleMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this._particleMesh = new THREE.InstancedMesh(this._particleGeo, this._particleMat, PARTICLE_POOL_SIZE);
    this._particleMesh.frustumCulled = false;
    this._particleMesh.count = 0;
    this.scene.add(this._particleMesh);
    this._particles = Array.from({ length: PARTICLE_POOL_SIZE }, () => ({
      active: false,
      age: 0,
      maxAge: 0.35,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      color: new THREE.Color(0x991111),
      size: 1
    }));

    // Instanced 5.56mm brass shell casings ejected from bolt port (1 draw call)
    this._shellGeo = new THREE.CylinderGeometry(0.005, 0.005, 0.032, 6);
    this._shellMat = new THREE.MeshStandardMaterial({
      color: 0xd4a438,
      metalness: 0.72,
      roughness: 0.28
    });
    this._shellMesh = new THREE.InstancedMesh(this._shellGeo, this._shellMat, SHELL_POOL_SIZE);
    this._shellMesh.frustumCulled = false;
    this._shellMesh.count = 0;
    this.scene.add(this._shellMesh);
    this._shells = Array.from({ length: SHELL_POOL_SIZE }, () => ({
      active: false,
      age: 0,
      maxAge: 0.9,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      spinX: 0,
      spinZ: 0,
      rotX: 0,
      rotZ: 0
    }));
    this._shellEjectLocal = new THREE.Vector3(0.055, -0.02, -0.22);
    this._rightVec = new THREE.Vector3();
    this._shellEuler = new THREE.Euler();
  }

  /**
   * Mount the full M4 FPS viewmodel (arms + gloves + M4 rifle) calibrated to FPS_Camera_j_01.
   */
  init(m4Gltf) {
    if (!m4Gltf?.scene) return;

    this.rifleModel = m4Gltf.scene;
    this.rifleModel.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.frustumCulled = false;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.anisotropy = Math.min(4, this.maxAnisotropy);
        if (m.roughness !== undefined) m.roughness = Math.min(0.85, Math.max(0.36, m.roughness));
      }
    });

    this.viewPivot.add(this.rifleModel);

    if (m4Gltf.animations?.length) {
      this.mixer = new THREE.AnimationMixer(this.rifleModel);
      for (const clip of m4Gltf.animations) {
        const key = clip.name.toLowerCase();
        const act = this.mixer.clipAction(clip);
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
        this.actions[key] = act;
      }
    }

    // Calibrate using Fire pose at t=0 so arms & gun match FPS_Camera_j_01 cleanly
    const readyAct = this.actions.fire || this.actions.reload || Object.values(this.actions)[0];
    if (readyAct) {
      readyAct.play();
      this.mixer.update(0.01);
    }

    this.root.updateMatrixWorld(true);
    const fpsCamJoint = this.rifleModel.getObjectByName('FPS_Camera_j_01');
    const mainJoint = this.rifleModel.getObjectByName('Main_j_049');

    if (fpsCamJoint) {
      const jLocal = new THREE.Vector3();
      fpsCamJoint.getWorldPosition(jLocal);
      this.viewPivot.worldToLocal(jLocal);
      this.rifleModel.position.sub(jLocal);
    } else {
      this.rifleModel.position.set(-0.011, -1.539, 0.101);
    }

    // Center M4 rear peep sight & front post dead-center on ADS
    if (mainJoint) {
      this.root.updateMatrixWorld(true);
      const mPos = new THREE.Vector3();
      mainJoint.getWorldPosition(mPos);
      this.root.worldToLocal(mPos);
      this._adsOffset.set(-mPos.x, -mPos.y - 0.028, -0.05);
    }

    this._flashGroup.position.set(0.0, -0.025, -0.58);
    this._setReadyHoldPose();
  }

  _setReadyHoldPose() {
    if (!this.actions.fire) return;
    for (const act of Object.values(this.actions)) {
      if (act !== this.actions.fire) act.stop();
    }
    this.actions.fire.reset();
    this.actions.fire.play();
    this.actions.fire.paused = true;
    this.actions.fire.time = 0;
    if (this.mixer) this.mixer.update(0);
  }

  setEquipped(equipped) {
    const next = Boolean(equipped);
    if (this.equipped === next) return;
    this.equipped = next;
    this.root.visible = this.equipped && Boolean(this.rifleModel);
    if (this.equipped) {
      this._hoverCooldown = 0;
      this.prewarmAudio();
      this._setReadyHoldPose();
    } else {
      this.flashTimer = 0;
      this.aimWeight = 0;
      this.fireCooldown = 0;
      this.recoilKick = 0;
      this._lagX = 0;
      this._lagY = 0;
      this._hoverCooldown = 0;
      this._cachedHover = null;
      this._flashGroup.visible = false;
      this._flashLight.intensity = 0;
      this._tacticalTorch.intensity = 0;
      this.isReloading = false;
      this.reloadTimer = 0;
      this._setReadyHoldPose();
    }
  }

  /**
   * Temporarily expose hidden FPS meshes, SpotLight, and InstancedMeshes during initial
   * WebGL compilation so first Aim toggle and first gunshot suffer zero shader-compile stutter.
   * @param {boolean} active
   */
  setShaderWarmup(active) {
    if (active) {
      this.root.visible = Boolean(this.rifleModel);
      this._flashGroup.visible = true;
      this._tacticalTorch.intensity = 1.0;
      this._flashLight.intensity = 1.0;
      this._tracerMesh.count = 1;
      this._particleMesh.count = 1;
      this._shellMesh.count = 1;
      this.root.updateMatrixWorld(true);
    } else {
      this.root.visible = this.equipped && Boolean(this.rifleModel);
      this._flashGroup.visible = false;
      this._tacticalTorch.intensity = 0;
      this._flashLight.intensity = 0;
      this._tracerMesh.count = 0;
      this._particleMesh.count = 0;
      this._shellMesh.count = 0;
    }
  }

  /**
   * Initialize and resume WebAudio + pre-bake gunshot noise buffer before first trigger pull.
   */
  prewarmAudio() {
    const ctx = this._getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    this._ensureGunshotNoiseBuffer(ctx);
  }

  /**
   * Shared BVH + zombie + animal ray query returning nearest obstacle distance and entity hit (zero allocations).
   */
  _traceAimRay(world, zombieManager, includeGround = false, animalManager = null) {
    this._rayOrigin.copy(this.camera.instance.position);
    this.camera.instance.getWorldDirection(this._rayDir);

    let bestDist = MAX_RANGE;
    let worldHitPoint = null;
    const ox = this._rayOrigin.x;
    const oy = this._rayOrigin.y;
    const oz = this._rayOrigin.z;
    const dx = this._rayDir.x;
    const dy = this._rayDir.y;
    const dz = this._rayDir.z;

    const obstacleBVH = world?.weaponObstacleBVH || world?.obstacleBVH;
    if (obstacleBVH) {
      const hitWall = obstacleBVH.raycast(ox, oy, oz, dx, dy, dz, 0.25, bestDist, this._bvhHit);
      if (hitWall && this._bvhHit.distance < bestDist) {
        bestDist = this._bvhHit.distance;
        worldHitPoint = this._aimPoint.set(this._bvhHit.x, this._bvhHit.y, this._bvhHit.z);
      }
    }

    const groundBVH = world?.groundBVH || world?.floorBVH;
    if (includeGround && groundBVH) {
      const hitGround = groundBVH.raycast(ox, oy, oz, dx, dy, dz, 0.25, bestDist, this._bvhHit);
      if (hitGround && this._bvhHit.distance < bestDist) {
        bestDist = this._bvhHit.distance;
        worldHitPoint = this._aimPoint.set(this._bvhHit.x, this._bvhHit.y, this._bvhHit.z);
      }
    }

    const zombieHit = zombieManager
      ? zombieManager.raycastBulletHit(this._rayOrigin, this._rayDir, 0.25, bestDist)
      : null;
    const animalMaxDist = zombieHit ? zombieHit.distance : bestDist;
    const animalHit = animalManager
      ? animalManager.raycastBulletHit(this._rayOrigin, this._rayDir, 0.25, animalMaxDist)
      : null;

    if (animalHit) {
      this._rayQueryResult.zombieHit = null;
      this._rayQueryResult.animalHit = animalHit;
    } else {
      this._rayQueryResult.zombieHit = zombieHit;
      this._rayQueryResult.animalHit = null;
    }
    this._rayQueryResult.worldHitPoint = worldHitPoint;
    this._rayQueryResult.bestDist = bestDist;
    return this._rayQueryResult;
  }

  /**
   * Probe what the center crosshair aims at (rate-limited at ~30Hz for steady HUD performance).
   */
  getHoverTarget(world, zombieManager, force = false, animalManager = null) {
    if (!this.equipped || (!zombieManager && !animalManager)) return null;
    if (!force && this._hoverCooldown > 0) {
      return this._cachedHover;
    }
    this._hoverCooldown = 0.032;
    const { zombieHit, animalHit } = this._traceAimRay(world, zombieManager, false, animalManager);
    const activeHit = zombieHit || animalHit;
    if (!activeHit) {
      this._cachedHover = null;
      return null;
    }
    const entity = zombieHit ? zombieHit.zombie : animalHit.animal;
    this._hoverResult.zombie = zombieHit ? entity : null;
    this._hoverResult.animal = animalHit ? entity : null;
    this._hoverResult.hp = entity.hp;
    this._hoverResult.maxHp = entity.maxHp;
    this._hoverResult.isHeadshot = activeHit.isHeadshot;
    this._hoverResult.distance = activeHit.distance;
    this._cachedHover = this._hoverResult;
    return this._cachedHover;
  }

  refillAmmo(amount = 60) {
    this.reserveAmmo = Math.min(240, this.reserveAmmo + amount);
  }

  resetForRespawn() {
    this.magAmmo = MAG_SIZE;
    this.reserveAmmo = INITIAL_RESERVE;
    this.isReloading = false;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.recoilKick = 0;
  }

  startReload() {
    if (!this.equipped || this.isReloading) return false;
    if (this.magAmmo >= this.magSize || this.reserveAmmo <= 0) return false;

    this.isReloading = true;
    this.reloadTimer = RELOAD_SECONDS;
    const reloadClip = this.magAmmo === 0
      ? (this.actions.reload_empty || this.actions.reload)
      : (this.actions.reload || this.actions.reload_empty);
    if (reloadClip) {
      for (const act of Object.values(this.actions)) {
        if (act !== reloadClip) act.stop();
      }
      reloadClip.paused = false;
      reloadClip.reset();
      reloadClip.setEffectiveTimeScale(reloadClip.getClip().duration / RELOAD_SECONDS);
      reloadClip.play();
    }
    this._playReloadSound();
    return true;
  }

  update(dt, {
    hero,
    world,
    zombieManager,
    animalManager = null,
    firePressed = false,
    aimPressed = false,
    reloadPressed = false,
    isNight = true,
    onHitFeedback = null
  }) {
    const clampedDt = Math.min(dt, 0.05);

    if (this._activeTracers > 0) this._updateTracers(clampedDt);
    if (this._activeParticles > 0) this._updateParticles(clampedDt);
    if (this._activeShells > 0) this._updateShells(clampedDt);

    if (!this.equipped || !hero || !this.rifleModel) {
      this._tacticalTorch.intensity = 0;
      return;
    }

    if (this._hoverCooldown > 0) {
      this._hoverCooldown = Math.max(0, this._hoverCooldown - clampedDt);
    }

    const targetTorch = isNight ? (aimPressed ? 3.8 : 3.2) : 0.35;
    this._tacticalTorch.intensity = damp(this._tacticalTorch.intensity, targetTorch, 14, clampedDt);

    this.fireCooldown = Math.max(0, this.fireCooldown - clampedDt);
    this.recoilKick = damp(this.recoilKick, 0, 20, clampedDt);

    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - clampedDt);
      const t = this.flashTimer / 0.048;
      this._flashLight.intensity = 3.4 * t;
      this._flashGroup.visible = t > 0.05;
      this._flashGroup.rotation.z += clampedDt * 45;
      this._flashGroup.scale.setScalar(0.75 + 0.5 * t);
    } else if (this._flashGroup.visible) {
      this._flashGroup.visible = false;
      this._flashLight.intensity = 0;
    }

    if (this.mixer) {
      this.mixer.update(clampedDt);
    }

    if (reloadPressed) {
      this.startReload();
    }

    if (this.isReloading) {
      this.reloadTimer -= clampedDt;
      if (this.reloadTimer <= 0) {
        this.isReloading = false;
        const needed = this.magSize - this.magAmmo;
        const take = Math.min(needed, this.reserveAmmo);
        this.magAmmo += take;
        this.reserveAmmo -= take;
        this._setReadyHoldPose();
      }
    }

    // Smoothly blend between two-handed FPS ready carry & centered iron-sight ADS
    const wantAds = aimPressed && !this.isReloading;
    this.aimWeight = damp(this.aimWeight, wantAds ? 1.0 : 0.0, 16, clampedDt);

    if (hero.isMoving) {
      this._bobTimer += clampedDt * (hero.currentSpeed > 3.1 ? 12.5 : 8.8);
    } else {
      this._bobTimer += clampedDt * 1.6;
    }
    const bobScale = hero.isMoving ? (1 - 0.65 * this.aimWeight) : 0.15;
    const swayX = Math.cos(this._bobTimer * 0.5) * 0.005 * bobScale;
    const swayY = Math.sin(this._bobTimer) * 0.004 * bobScale;

    // Weapon inertia lag & subtle roll from camera mouse panning
    const lagTargetX = THREE.MathUtils.clamp((this.camera._smoothDx || 0) * -0.22, -0.024, 0.024) * (1 - 0.55 * this.aimWeight);
    const lagTargetY = THREE.MathUtils.clamp((this.camera._smoothDy || 0) * 0.18, -0.018, 0.018) * (1 - 0.55 * this.aimWeight);
    this._lagX = damp(this._lagX, lagTargetX, 17, clampedDt);
    this._lagY = damp(this._lagY, lagTargetY, 17, clampedDt);

    const aw = this.aimWeight;
    this.root.position.set(
      THREE.MathUtils.lerp(this._hipOffset.x, this._adsOffset.x, aw) + swayX + this._lagX,
      THREE.MathUtils.lerp(this._hipOffset.y, this._adsOffset.y, aw) + swayY + this._lagY + this.recoilKick * 0.005,
      THREE.MathUtils.lerp(this._hipOffset.z, this._adsOffset.z, aw) + this.recoilKick * 0.036
    );
    this.root.rotation.set(
      THREE.MathUtils.lerp(-0.04, 0.0, aw) + this.recoilKick * 0.032 - this._lagY * 0.85,
      THREE.MathUtils.lerp(0.08, 0.0, aw) + this._lagX * 0.9,
      -this._lagX * 1.4
    );

    if (firePressed && !this.isReloading && this.fireCooldown <= 0) {
      if (this.magAmmo <= 0) {
        this.startReload();
      } else {
        this._fireShot(world, zombieManager, onHitFeedback, animalManager);
      }
    }
  }

  _fireShot(world, zombieManager, onHitFeedback, animalManager = null) {
    this.magAmmo--;
    this.fireCooldown = FIRE_INTERVAL;
    this.recoilKick = 1.0;
    this.flashTimer = 0.048;

    if (this.actions.fire) {
      for (const act of Object.values(this.actions)) {
        if (act !== this.actions.fire) act.stop();
      }
      this.actions.fire.paused = false;
      this.actions.fire.reset();
      this.actions.fire.setEffectiveTimeScale(1.65);
      this.actions.fire.play();
    }
    this._playGunshotSound();
    if (this.camera.addRecoilPitch) {
      this.camera.addRecoilPitch(this.aimWeight > 0.5 ? 0.0075 : 0.012);
    }
    if (this.camera.addShake) {
      this.camera.addShake(this.aimWeight > 0.5 ? 0.006 : 0.01);
    }

    const { zombieHit, animalHit, worldHitPoint } = this._traceAimRay(world, zombieManager, true, animalManager);
    const entityHit = zombieHit || animalHit;

    if (entityHit) {
      this._aimPoint.copy(entityHit.hitPoint);
    } else if (!worldHitPoint) {
      this._aimPoint.copy(this._rayOrigin).addScaledVector(this._rayDir, MAX_RANGE);
    }

    this.root.updateMatrixWorld(true);
    this._muzzleWorld.copy(this._flashGroup.position).applyMatrix4(this.root.matrixWorld);
    this._shotDir.subVectors(this._aimPoint, this._muzzleWorld);
    const traceLen = Math.max(0.2, this._shotDir.length());
    this._shotDir.divideScalar(traceLen);

    this._spawnTracer(this._muzzleWorld, this._shotDir, Math.min(traceLen, MAX_RANGE));
    this._spawnShellCasing();
    animalManager?.onGunshotHeard(this._rayOrigin);

    if (zombieHit) {
      const dmg = zombieHit.isHeadshot ? HEADSHOT_DAMAGE : BODY_DAMAGE;
      const result = zombieManager.damageZombie(
        zombieHit.zombie,
        dmg,
        this._shotDir.x,
        this._shotDir.z,
        zombieHit.isHeadshot
      );
      if (result.killed) this.kills++;
      this._spawnImpactBurst(zombieHit.hitPoint, true);
      this._playHitConfirmSound(result.killed, zombieHit.isHeadshot);
      if (onHitFeedback) {
        onHitFeedback({ hit: true, headshot: zombieHit.isHeadshot, killed: result.killed });
      }
    } else if (animalHit) {
      const dmg = animalHit.isHeadshot ? HEADSHOT_DAMAGE : BODY_DAMAGE;
      const result = animalManager.damageAnimal(
        animalHit.animal,
        dmg,
        this._shotDir.x,
        this._shotDir.z,
        animalHit.isHeadshot
      );
      if (result.killed) this.kills++;
      this._spawnImpactBurst(animalHit.hitPoint, true);
      this._playHitConfirmSound(result.killed, animalHit.isHeadshot);
      if (onHitFeedback) {
        onHitFeedback({ hit: true, headshot: animalHit.isHeadshot, killed: result.killed });
      }
    } else if (worldHitPoint) {
      this._spawnImpactBurst(worldHitPoint, false);
      if (onHitFeedback) onHitFeedback({ hit: false, headshot: false, killed: false });
    } else if (onHitFeedback) {
      onHitFeedback({ hit: false, headshot: false, killed: false });
    }

    if (this.magAmmo === 0 && this.reserveAmmo > 0) {
      this.startReload();
    }
  }

  _nextPoolSlot(pool, cursorKey) {
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].active) return pool[i];
    }
    const idx = this[cursorKey] % pool.length;
    this[cursorKey] = (idx + 1) % pool.length;
    return pool[idx];
  }

  _spawnTracer(origin, dir, length) {
    const slot = this._nextPoolSlot(this._tracers, '_tracerCursor');
    if (!slot.active) this._activeTracers++;
    slot.active = true;
    slot.age = 0;
    slot.origin.copy(origin);
    slot.dir.copy(dir);
    slot.length = Math.min(length, 38.0);
  }

  _spawnImpactBurst(point, isBlood) {
    const burstCount = isBlood ? 7 : 5;
    let spawned = 0;
    this._color.setHex(isBlood ? 0x991111 : 0xffcc66);

    for (let i = 0; i < this._particles.length && spawned < burstCount; i++) {
      const p = this._particles[i];
      if (p.active) continue;
      p.active = true;
      this._activeParticles++;
      p.age = 0;
      p.maxAge = isBlood ? 0.36 : 0.22;
      p.pos.copy(point);
      p.vel.set(
        (Math.random() - 0.5) * (isBlood ? 2.4 : 3.2),
        0.5 + Math.random() * (isBlood ? 1.8 : 2.5),
        (Math.random() - 0.5) * (isBlood ? 2.4 : 3.2)
      );
      p.size = isBlood ? (0.85 + Math.random() * 0.7) : 0.65;
      p.color.copy(this._color);
      spawned++;
    }
  }

  _spawnShellCasing() {
    const slot = this._nextPoolSlot(this._shells, '_shellCursor');
    if (!slot.active) this._activeShells++;
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.85;
    slot.pos.copy(this._shellEjectLocal).applyMatrix4(this.root.matrixWorld);

    this._rightVec.set(1, 0, 0).applyQuaternion(this.camera.instance.quaternion);
    slot.vel.copy(this._rightVec).multiplyScalar(1.35 + Math.random() * 0.65);
    slot.vel.y += 1.45 + Math.random() * 0.55;
    slot.vel.addScaledVector(this._rayDir, -0.35 + Math.random() * 0.2);

    slot.rotX = Math.random() * Math.PI;
    slot.rotZ = Math.random() * Math.PI;
    slot.spinX = (Math.random() > 0.5 ? 1 : -1) * (16 + Math.random() * 12);
    slot.spinZ = (Math.random() > 0.5 ? 1 : -1) * (14 + Math.random() * 12);
  }

  _updateShells(dt) {
    let count = 0;
    for (let i = 0; i < this._shells.length; i++) {
      const s = this._shells[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this._activeShells = Math.max(0, this._activeShells - 1);
        continue;
      }
      s.vel.y -= 9.8 * dt;
      s.pos.addScaledVector(s.vel, dt);
      s.rotX += s.spinX * dt;
      s.rotZ += s.spinZ * dt;

      const fade = s.age > 0.65 ? Math.max(0.05, 1 - (s.age - 0.65) / 0.2) : 1;
      this._scale.setScalar(fade);
      this._shellEuler.set(s.rotX, 0, s.rotZ);
      this._quat.setFromEuler(this._shellEuler);
      this._mat4.compose(s.pos, this._quat, this._scale);
      this._shellMesh.setMatrixAt(count++, this._mat4);
    }
    this._shellMesh.count = count;
    if (count > 0) this._shellMesh.instanceMatrix.needsUpdate = true;
  }

  _updateTracers(dt) {
    let count = 0;
    for (let i = 0; i < this._tracers.length; i++) {
      const tr = this._tracers[i];
      if (!tr.active) continue;
      tr.age += dt;
      if (tr.age >= tr.maxAge) {
        tr.active = false;
        this._activeTracers = Math.max(0, this._activeTracers - 1);
        continue;
      }

      const lifeT = 1 - tr.age / tr.maxAge;
      const segLen = Math.max(0.25, tr.length * 0.45);
      const travel = tr.length * (tr.age / tr.maxAge) * 0.65;

      this._pos.copy(tr.origin).addScaledVector(tr.dir, travel + segLen * 0.5);
      this._aimPoint.copy(this._pos).add(tr.dir);
      this._lookMat.lookAt(this._aimPoint, this._pos, this._up);
      this._quat.setFromRotationMatrix(this._lookMat);
      this._scale.set(lifeT, lifeT, segLen);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._tracerMesh.setMatrixAt(count++, this._mat4);
    }
    this._tracerMesh.count = count;
    if (count > 0) this._tracerMesh.instanceMatrix.needsUpdate = true;
  }

  _updateParticles(dt) {
    let count = 0;
    this._quat.identity();
    for (let i = 0; i < this._particles.length; i++) {
      const p = this._particles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this._activeParticles = Math.max(0, this._activeParticles - 1);
        continue;
      }
      p.vel.y -= 9.8 * dt;
      p.pos.addScaledVector(p.vel, dt);
      const s = p.size * (1 - p.age / p.maxAge);
      this._scale.setScalar(s);
      this._mat4.compose(p.pos, this._quat, this._scale);
      this._particleMesh.setMatrixAt(count, this._mat4);
      this._particleMesh.setColorAt(count, p.color);
      count++;
    }
    this._particleMesh.count = count;
    if (count > 0) {
      this._particleMesh.instanceMatrix.needsUpdate = true;
      if (this._particleMesh.instanceColor) this._particleMesh.instanceColor.needsUpdate = true;
    }
  }

  _getAudioContext() {
    if (this._audioCtx) return this._audioCtx;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      this._audioCtx = new AudioCtx();
    } catch {
      return null;
    }
    return this._audioCtx;
  }

  _ensureGunshotNoiseBuffer(ctx) {
    if (this._gunshotNoiseBuffer) return this._gunshotNoiseBuffer;
    const len = Math.floor(ctx.sampleRate * 0.11);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.24));
    }
    this._gunshotNoiseBuffer = buf;
    return buf;
  }

  _playGunshotSound() {
    const ctx = this._getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    if (now - this._lastAudioShotTime < 0.035) return;
    this._lastAudioShotTime = now;

    const noise = ctx.createBufferSource();
    noise.buffer = this._ensureGunshotNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1150, now);
    filter.Q.value = 0.85;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);
  }

  _playTone(type, startFreq, endFreq, duration, peakGain) {
    const ctx = this._getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    gain.gain.setValueAtTime(peakGain, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration + 0.008);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  _playReloadSound() {
    this._playTone('triangle', 240, 520, 0.08, 0.08);
  }

  _playHitConfirmSound(killed, headshot) {
    const startFreq = headshot ? 980 : (killed ? 720 : 540);
    this._playTone('sine', startFreq, killed ? 1280 : 410, 0.055, killed ? 0.11 : 0.07);
  }

  dispose() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.rifleModel);
    }
    this._flashGeo.dispose();
    this._flashMat.dispose();
    this._tracerGeo.dispose();
    this._tracerMat.dispose();
    this._particleGeo.dispose();
    this._particleMat.dispose();
    this._shellGeo.dispose();
    this._shellMat.dispose();
    this._gunshotNoiseBuffer = null;
    if (this._audioCtx) this._audioCtx.close().catch(() => {});
    this.camera.instance.remove(this.root);
    this.scene.remove(this._tracerMesh);
    this.scene.remove(this._particleMesh);
    this.scene.remove(this._shellMesh);
  }
}
