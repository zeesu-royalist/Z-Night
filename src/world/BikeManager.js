import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const DUCATI_SPEC = {
  assetKey: 'bike_ducati',
  label: 'Ducati XDiavel S',
  targetLength: 0.90,
  topSpeed: 15.0,
  accel: 12.2,
  turnRate: 3.6,
  leanMax: 0.36,
  seatY: -0.048,
  seatZ: -0.146
};

/**
 * BikeManager
 * Lightweight 2-bike Ducati XDiavel S pool that auto-spawns on flat roadside lanes near the Hero
 * without displacing city cars, with dynamic corner lean, accel pitch, and smooth slope tracking.
 */
export class BikeManager {
  constructor(scene, city, maxAnisotropy = 4, carManager = null) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.oceanSystem = null;
    this.maxAnisotropy = maxAnisotropy;

    this.template = null;
    this.bikes = [];
    this.activeBike = null;
    this.nearestBike = null;
    this.isSuspended = false;
    this._spawnCooldown = 0;

    // Reusable scratch vectors & quaternions (zero per-frame allocations)
    this._moveDelta = new THREE.Vector3();
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._up = new THREE.Vector3(0, 1, 0);
    this._slopeQuat = new THREE.Quaternion();
    this._yawQuat = new THREE.Quaternion();
    this._slopeNormal = new THREE.Vector3();
    this._vA = new THREE.Vector3();
    this._vB = new THREE.Vector3();
  }

  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  init(assets) {
    const gltf = assets.get(DUCATI_SPEC.assetKey);
    if (!gltf?.scene) return;
    this.template = this._normalizeDucati(gltf.scene);

    for (let i = 0; i < 2; i++) {
      this.bikes.push(this._createPooledBike(i));
    }

    const heroSpawn = this.city.getStreetSpawnPoint();
    if (!this._placeBikeNear(this.bikes[0], heroSpawn, -Math.PI / 2)) {
      const gy = this.city.getGroundHeight(-1.8, 3.35, 80);
      if (gy !== null) this._placeAt(this.bikes[0], -1.8, gy, 3.35, -Math.PI / 2 - 0.10);
    }
    this.bikes[1].group.visible = false;
    this.bikes[1].placed = false;
  }

  _normalizeDucati(rawScene) {
    const rawClone = rawScene.clone(true);
    rawClone.updateMatrixWorld(true);

    // Strip oversized Sketchfab glow planes cleanly
    const toRemove = [];
    rawClone.traverse((n) => {
      const l = (n.name || '').toLowerCase();
      if (l.includes('lights_position') || l.includes('lights_headlights') || l.includes('lights_brakes')) {
        toRemove.push(n);
      }
    });
    for (const n of toRemove) n.parent?.remove(n);

    rawClone.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(rawClone);
    const rawSize = rawBox.getSize(new THREE.Vector3());
    const rawCenter = rawBox.getCenter(new THREE.Vector3());
    const scale = DUCATI_SPEC.targetLength / (Math.max(rawSize.x, rawSize.z) || 1);

    const templateGroup = new THREE.Group();
    const leanPivot = new THREE.Group();
    leanPivot.name = '__leanPivot';
    templateGroup.add(leanPivot);

    const modelWrap = new THREE.Group();
    modelWrap.scale.setScalar(scale);
    modelWrap.position.set(-rawCenter.x * scale, -rawBox.min.y * scale, -rawCenter.z * scale);
    modelWrap.add(rawClone);
    leanPivot.add(modelWrap);
    templateGroup.updateMatrixWorld(true);

    // Extract Wheel_F & Wheel_B into steer/spin pivots
    const wheelNodes = [];
    const wheelSubSet = new Set();
    rawClone.traverse((n) => {
      const l = (n.name || '').toLowerCase();
      if (l === 'wheel_f' || l === 'wheel_b') {
        wheelNodes.push({ node: n, isFront: l === 'wheel_f' });
        n.traverse((sub) => wheelSubSet.add(sub));
      }
    });

    let wheelRadius = 0.13;
    const wBox = new THREE.Box3();
    const wCenter = new THREE.Vector3();
    const wSize = new THREE.Vector3();
    for (const wt of wheelNodes) {
      wt.node.traverse((sub) => {
        if (sub.isMesh) sub.castShadow = sub.receiveShadow = true;
      });
      wBox.setFromObject(wt.node);
      wBox.getCenter(wCenter);
      wBox.getSize(wSize);
      wheelRadius = Math.max(0.10, wSize.y * 0.5);

      const steerPivot = new THREE.Group();
      steerPivot.name = wt.isFront ? '__steerPivot' : '__axlePivot';
      steerPivot.position.copy(wCenter);
      const spinPivot = new THREE.Group();
      spinPivot.name = '__spinWheel';
      steerPivot.add(spinPivot);
      leanPivot.add(steerPivot);
      spinPivot.attach(wt.node);
    }

    // Group static chassis meshes by material; merge multi-mesh buckets cleanly
    const batches = new Map();
    rawClone.traverse((n) => {
      if (!n.isMesh || wheelSubSet.has(n)) return;
      if (Array.isArray(n.material) || !n.geometry) {
        n.castShadow = n.receiveShadow = true;
        return;
      }
      const mat = n.material;
      if (mat.map && mat.map.anisotropy < this.maxAnisotropy) mat.map.anisotropy = this.maxAnisotropy;
      if ('clearcoat' in mat) mat.clearcoat = Math.min(mat.clearcoat || 0, 0.55);

      let bucket = batches.get(mat.uuid);
      if (!bucket) batches.set(mat.uuid, (bucket = { material: mat, meshes: [] }));
      bucket.meshes.push(n);
    });

    const toF32 = (geo, key) => {
      const a = geo.attributes[key];
      if (!a || a.array instanceof Float32Array) return;
      const arr = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) {
        const idx = i * a.itemSize;
        arr[idx] = a.getX(i);
        if (a.itemSize > 1) arr[idx + 1] = a.getY(i);
        if (a.itemSize > 2) arr[idx + 2] = a.getZ(i);
      }
      geo.setAttribute(key, new THREE.BufferAttribute(arr, a.itemSize, false));
    };

    for (const bucket of batches.values()) {
      if (bucket.meshes.length === 1) {
        const m = bucket.meshes[0];
        m.castShadow = m.receiveShadow = true;
        leanPivot.attach(m);
        continue;
      }
      const geos = bucket.meshes.map((m) => {
        const g = m.geometry.clone();
        g.applyMatrix4(m.matrixWorld);
        for (const attr of Object.keys(g.attributes)) {
          if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') g.deleteAttribute(attr);
        }
        return g.index ? g.toNonIndexed() : g;
      });
      const hasUv = geos.every((g) => Boolean(g.attributes.uv));
      const hasNorm = geos.every((g) => Boolean(g.attributes.normal));
      for (const g of geos) {
        toF32(g, 'position');
        if (hasUv) toF32(g, 'uv'); else if (g.attributes.uv) g.deleteAttribute('uv');
        if (hasNorm) toF32(g, 'normal'); else if (g.attributes.normal) g.deleteAttribute('normal');
      }
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (merged) {
        for (const m of bucket.meshes) m.parent?.remove(m);
        const batch = new THREE.Mesh(merged, bucket.material);
        batch.castShadow = batch.receiveShadow = true;
        leanPivot.add(batch);
      } else {
        for (const m of bucket.meshes) m.castShadow = m.receiveShadow = true;
      }
    }

    templateGroup.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(templateGroup).getSize(new THREE.Vector3());

    const riderMount = new THREE.Group();
    riderMount.name = '__riderMount';
    riderMount.position.set(0, DUCATI_SPEC.seatY, DUCATI_SPEC.seatZ);
    leanPivot.add(riderMount);

    const contactShadow = createContactShadowMesh(Math.max(0.32, size.x * 1.25), size.z * 1.04, 0.68);
    contactShadow.name = '__contactShadow';
    templateGroup.add(contactShadow);

    return {
      templateGroup,
      halfWidth: size.x * 0.5,
      halfLength: size.z * 0.5,
      radius: Math.max(0.24, Math.max(size.x, size.z) * 0.44),
      wheelRadius
    };
  }

  _createPooledBike(idx) {
    const tpl = this.template;
    const group = tpl.templateGroup.clone(true);
    let leanPivot = null;
    let riderMount = null;
    const spinPivots = [];
    const steerPivots = [];

    group.traverse((n) => {
      if (n.name === '__leanPivot') leanPivot = n;
      else if (n.name === '__riderMount') riderMount = n;
      else if (n.name === '__spinWheel') spinPivots.push(n);
      else if (n.name === '__steerPivot') steerPivots.push(n);
    });

    this.scene.add(group);
    return {
      id: `bike_${idx}`,
      label: DUCATI_SPEC.label,
      group,
      leanPivot,
      riderMount,
      spinPivots,
      steerPivots,
      placed: false,
      yaw: 0,
      speed: 0,
      steerAngle: 0,
      leanAngle: 0,
      pitchAngle: 0,
      wheelRadius: tpl.wheelRadius,
      halfLength: tpl.halfLength,
      halfWidth: tpl.halfWidth,
      radius: tpl.radius,
      inWater: false,
      smoothSlopeQuat: new THREE.Quaternion()
    };
  }

  _isSpotClear(x, gy, z, margin = 0.60) {
    if (this.city.obstacleBVH) {
      if (this.city.obstacleBVH.raycast(x, 80, z, 0, -1, 0, 0, 80 - (gy + 0.12), this._hit)) return false;
      const py = gy + 0.28;
      if (
        this.city.obstacleBVH.raycast(x, py, z, 1, 0, 0, 0, margin, this._hit) ||
        this.city.obstacleBVH.raycast(x, py, z, -1, 0, 0, 0, margin, this._hit) ||
        this.city.obstacleBVH.raycast(x, py, z, 0, 0, 1, 0, margin, this._hit) ||
        this.city.obstacleBVH.raycast(x, py, z, 0, 0, -1, 0, margin, this._hit)
      ) return false;
    }
    if (this.carManager) {
      const cars = this.carManager.cars;
      for (let i = 0; i < cars.length; i++) {
        const cp = cars[i].group.position;
        if ((cp.x - x) ** 2 + (cp.z - z) ** 2 < 2.1 * 2.1) return false;
      }
    }
    return true;
  }

  _placeAt(bike, x, y, z, yaw) {
    bike.speed = bike.steerAngle = bike.leanAngle = bike.pitchAngle = 0;
    if (bike.leanPivot) bike.leanPivot.rotation.set(0, 0, 0);
    bike.yaw = yaw;
    bike.group.position.set(x, y, z);
    bike.group.visible = !this.isSuspended;
    bike.placed = true;
    this._setFrozen(bike, false);
    this._alignToSlope(bike, 0);
    this._setFrozen(bike, true);
  }

  _placeBikeNear(bike, origin, headingYaw) {
    const os = this.oceanSystem;
    const seaLevel = os?.mesh?.visible ? os.seaLevel : -999;
    const b = this.city.boundingBox;
    const angles = [0.16, -0.16, 0.45, -0.45, 0.9, -0.9, 1.5, -1.5, 2.3, -2.3];
    const rings = [[4.2, 9.5], [10.0, 16.0]];

    for (let r = 0; r < rings.length; r++) {
      const [minD, maxD] = rings[r];
      for (let i = 0; i < angles.length; i++) {
        const ang = headingYaw + angles[i] + (Math.random() - 0.5) * 0.16;
        const dist = minD + (maxD - minD) * ((i % 3) / 2.2 + 0.12 * Math.random());
        const x = origin.x + Math.sin(ang) * dist;
        const z = origin.z + Math.cos(ang) * dist;

        if (x < b.min.x + 8 || x > b.max.x - 8 || z < b.min.z + 8 || z > b.max.z - 8) continue;
        if (os?.mesh?.visible && os.isExteriorSeaPoint(x, z)) continue;

        const gy = this.city.getGroundHeight(x, z, Math.max(origin.y + 4.5, 16));
        if (gy === null || gy < seaLevel + 0.35 || gy > 14.5) continue;

        // Require all 4 surrounding road probes to be flat so bike never spawns straddling a curb
        const gN = this.city.getGroundHeight(x, z + 0.48, gy + 0.8);
        const gS = this.city.getGroundHeight(x, z - 0.48, gy + 0.8);
        const gE = this.city.getGroundHeight(x + 0.48, z, gy + 0.8);
        const gW = this.city.getGroundHeight(x - 0.48, z, gy + 0.8);
        if (
          gN === null || gS === null || gE === null || gW === null ||
          Math.abs(gN - gy) > 0.14 || Math.abs(gS - gy) > 0.14 ||
          Math.abs(gE - gy) > 0.14 || Math.abs(gW - gy) > 0.14
        ) continue;

        if (!this._isSpotClear(x, gy, z, 0.85)) continue;
        this._placeAt(bike, x, gy, z, headingYaw + (Math.random() - 0.5) * 0.30);
        return true;
      }
    }
    return false;
  }

  _maybeAutoSpawnNearHero(dt, hero) {
    if ((this._spawnCooldown -= dt) > 0) return;
    this._spawnCooldown = 0.65;
    if (this.activeBike || hero.inVehicle || hero.isSwimming) return;

    const hp = hero.getPosition();
    let pickIdx = -1;
    let maxDistSq = -1;
    for (let i = 0; i < this.bikes.length; i++) {
      const b = this.bikes[i];
      if (!b.placed) {
        pickIdx = i;
        maxDistSq = Infinity;
        continue;
      }
      const dSq = (b.group.position.x - hp.x) ** 2 + (b.group.position.z - hp.z) ** 2;
      if (dSq < 24 * 24) return;
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        pickIdx = i;
      }
    }
    if (pickIdx !== -1) this._placeBikeNear(this.bikes[pickIdx], hp, hero.facingYaw);
  }

  _setFrozen(bike, freeze) {
    bike.group.traverse((n) => {
      n.matrixAutoUpdate = !freeze;
      if (freeze) n.updateMatrix();
    });
  }

  _alignToSlope(bike, dt = 0, preYFront = null, preYRear = null) {
    const pos = bike.group.position;
    const sinY = Math.sin(bike.yaw);
    const cosY = Math.cos(bike.yaw);
    const d = Math.max(0.32, bike.halfLength * 0.72);
    const maxRefY = pos.y + 0.8;

    const yF = preYFront ?? this.city.getGroundHeight(pos.x + sinY * d, pos.z + cosY * d, maxRefY);
    const yR = preYRear ?? this.city.getGroundHeight(pos.x - sinY * d, pos.z - cosY * d, maxRefY);

    if (yF !== null && yR !== null) {
      this._vA.set(sinY * d * 2, THREE.MathUtils.clamp(yF - yR, -d * 0.85, d * 0.85), cosY * d * 2);
    } else {
      this._vA.set(sinY, 0, cosY);
    }
    this._vB.set(cosY, 0, -sinY);

    this._slopeNormal.crossVectors(this._vA, this._vB).normalize();
    if (this._slopeNormal.y < 0) this._slopeNormal.negate();
    if (this._slopeNormal.y < 0.86) this._slopeNormal.set(0, 1, 0);

    this._yawQuat.setFromAxisAngle(this._up, bike.yaw);
    this._slopeQuat.setFromUnitVectors(this._up, this._slopeNormal);
    if (dt > 0) bike.smoothSlopeQuat.slerp(this._slopeQuat, 1 - Math.exp(-9.0 * dt));
    else bike.smoothSlopeQuat.copy(this._slopeQuat);

    bike.group.quaternion.multiplyQuaternions(bike.smoothSlopeQuat, this._yawQuat);
  }

  resolveBikeCollisions(pos, entityRadius, ignoreBike = null) {
    for (let i = 0; i < this.bikes.length; i++) {
      const bike = this.bikes[i];
      if (!bike.placed || !bike.group.visible || bike === ignoreBike) continue;
      const dx = pos.x - bike.group.position.x;
      const dz = pos.z - bike.group.position.z;
      const minDist = entityRadius + bike.radius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 1e-6) {
        const d = Math.sqrt(dSq);
        const push = minDist - d;
        pos.x += (dx / d) * push;
        pos.z += (dz / d) * push;
      }
    }
  }

  enterNearestBike(hero, camera) {
    if (!this.nearestBike || this.activeBike) return false;
    const bike = this.nearestBike;
    this._setFrozen(bike, false);
    this.activeBike = bike;
    this.nearestBike = null;

    hero.setInVehicle(true, 'ride');
    if (bike.riderMount) {
      bike.riderMount.add(hero.group);
      hero.group.position.set(0, 0, 0);
      hero.group.rotation.set(0, 0, 0);
      hero.group.scale.set(1, 1, 1);
    }
    camera.setVehicleMode('bike', bike.group.position, bike.yaw);
    return true;
  }

  exitActiveBike(hero, camera) {
    if (!this.activeBike) return false;
    const bike = this.activeBike;
    bike.speed = bike.leanAngle = bike.pitchAngle = 0;
    if (bike.leanPivot) bike.leanPivot.rotation.set(0, 0, 0);
    this.activeBike = null;

    const bp = bike.group.position;
    const cosY = Math.cos(bike.yaw);
    const sinY = Math.sin(bike.yaw);
    const sideOffset = Math.max(0.46, bike.halfWidth + 0.28);

    let exitX = bp.x + cosY * sideOffset;
    let exitZ = bp.z - sinY * sideOffset;
    if (!this._isSpotClear(exitX, bp.y, exitZ, 0.25)) {
      exitX = bp.x - cosY * sideOffset;
      exitZ = bp.z + sinY * sideOffset;
    }

    const groundY = this.city.getGroundHeight(exitX, exitZ, Math.max(bp.y + 0.9, 3.0));
    hero.exitVehicleAt(exitX, groundY !== null ? groundY : bp.y, exitZ, bike.yaw);
    this._setFrozen(bike, true);
    camera.setVehicleMode(false, hero.getPosition(), hero.facingYaw);
    return true;
  }

  setSuspended(suspended) {
    this.isSuspended = suspended;
    for (let i = 0; i < this.bikes.length; i++) {
      this.bikes[i].group.visible = !suspended && this.bikes[i].placed;
    }
    if (suspended) this.nearestBike = null;
  }

  update(dt, input, hero, camera, blockBoard = false) {
    if (this.isSuspended) return { inVehicle: false, vehicleLabel: '', speedKmh: 0, promptLabel: null };

    this._maybeAutoSpawnNearHero(dt, hero);

    if ((this.activeBike || (!blockBoard && this.nearestBike)) && input.consumeKeyPress('KeyE')) {
      if (this.activeBike) this.exitActiveBike(hero, camera);
      else this.enterNearestBike(hero, camera);
    }

    if (this.activeBike) {
      this._updateDrivenBike(dt, input, hero);
      return {
        inVehicle: true,
        isBike: true,
        vehicleLabel: this.activeBike.label,
        speedKmh: Math.round(Math.abs(this.activeBike.speed) * 16),
        promptLabel: null,
        customPrompt: this.activeBike.inWater ? 'Water Too Deep &bull; <kbd>E</kbd> Exit to Swim' : ''
      };
    }

    if (blockBoard) {
      this.nearestBike = null;
      return { inVehicle: false, vehicleLabel: '', speedKmh: 0, promptLabel: null };
    }

    const hp = hero.getPosition();
    let bestBike = null;
    let bestDistSq = 1.95 * 1.95;
    for (let i = 0; i < this.bikes.length; i++) {
      const b = this.bikes[i];
      if (!b.placed || !b.group.visible) continue;
      const dSq = (hp.x - b.group.position.x) ** 2 + (hp.z - b.group.position.z) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestBike = b;
      }
    }
    this.nearestBike = bestBike;

    return { inVehicle: false, isBike: Boolean(bestBike), vehicleLabel: '', speedKmh: 0, promptLabel: bestBike?.label || null };
  }

  _updateDrivenBike(dt, input, hero) {
    const bike = this.activeBike;
    const ctrl = input.getMovementInput();
    const throttle = (ctrl.forward ? 1 : 0) - (ctrl.backward ? 1 : 0);
    const steerInput = (ctrl.left ? 1 : 0) - (ctrl.right ? 1 : 0);

    const prevSpeed = bike.speed;
    if (ctrl.brake) {
      bike.speed *= Math.exp(-10.0 * dt);
    } else if (throttle > 0) {
      bike.speed = Math.min(DUCATI_SPEC.topSpeed, bike.speed + DUCATI_SPEC.accel * dt);
    } else if (throttle < 0) {
      const decel = bike.speed > 0 ? DUCATI_SPEC.accel * 2.0 : DUCATI_SPEC.accel * 0.55;
      bike.speed = Math.max(-DUCATI_SPEC.topSpeed * 0.28, bike.speed - decel * dt);
    } else {
      bike.speed *= Math.exp(-2.4 * dt);
    }
    if (Math.abs(bike.speed) < 0.03 && throttle === 0) bike.speed = 0;

    bike.steerAngle = THREE.MathUtils.lerp(bike.steerAngle, steerInput * 0.56, 1 - Math.exp(-13 * dt));
    const speedRatio = Math.min(1, Math.abs(bike.speed) / (DUCATI_SPEC.topSpeed * 0.65));
    const lowTurn = Math.max(Math.abs(bike.speed) > 0.04 ? 0.24 : 0, Math.min(1, Math.abs(bike.speed) / 1.2));
    const dirSign = bike.speed >= 0 ? 1 : -1;

    if (Math.abs(bike.speed) > 0.04) {
      bike.yaw += bike.steerAngle * DUCATI_SPEC.turnRate * lowTurn * dirSign * dt;
      bike.yaw = Math.atan2(Math.sin(bike.yaw), Math.cos(bike.yaw));
    }

    // Smooth corner lean + subtle acceleration squat / brake nose-dive
    const accelDelta = dt > 1e-4 ? THREE.MathUtils.clamp((bike.speed - prevSpeed) / (DUCATI_SPEC.accel * dt), -1, 1) : 0;
    bike.leanAngle = THREE.MathUtils.lerp(bike.leanAngle, -steerInput * DUCATI_SPEC.leanMax * speedRatio * dirSign, 1 - Math.exp(-9.5 * dt));
    bike.pitchAngle = THREE.MathUtils.lerp(bike.pitchAngle, -accelDelta * 0.045, 1 - Math.exp(-8.0 * dt));
    if (bike.leanPivot) {
      bike.leanPivot.rotation.z = bike.leanAngle;
      bike.leanPivot.rotation.x = bike.pitchAngle;
    }

    const moveDist = bike.speed * dt;
    this._moveDelta.set(Math.sin(bike.yaw) * moveDist, 0, Math.cos(bike.yaw) * moveDist);
    this.city.resolveHorizontalCollision(bike.group.position, this._moveDelta, bike.radius * 0.85);
    if (Math.abs(moveDist) > 1e-4 && Math.hypot(this._moveDelta.x, this._moveDelta.z) < Math.abs(moveDist) * 0.4) {
      bike.speed *= 0.4;
    }

    bike.group.position.x += this._moveDelta.x;
    bike.group.position.z += this._moveDelta.z;
    if (this.oceanSystem?.mesh?.visible) this.oceanSystem.clampSwimmerBounds(bike.group.position);
    if (this.carManager) this.carManager.resolveCarCollisions(bike.group.position, bike.radius * 0.85);
    this.resolveBikeCollisions(bike.group.position, bike.radius * 0.85, bike);

    const bx = bike.group.position.x;
    const by = bike.group.position.y;
    const bz = bike.group.position.z;
    const os = this.oceanSystem;
    const sinY = Math.sin(bike.yaw);
    const cosY = Math.cos(bike.yaw);
    const sd = Math.max(0.32, bike.halfLength * 0.72);
    const yC = this.city.getGroundHeight(bx, bz, by + 0.85);
    const yF = this.city.getGroundHeight(bx + sinY * sd, bz + cosY * sd, by + 0.85);
    const yR = this.city.getGroundHeight(bx - sinY * sd, bz - cosY * sd, by + 0.85);

    const seaLevel = os?.mesh?.visible ? os.seaLevel : -999;
    const inOcean = os?.mesh?.visible && (yC !== null ? yC < seaLevel - 0.14 : os.isExteriorSeaPoint(bx, bz));
    if (inOcean) {
      const floatY = Math.max(yC ?? os.seaFloorY, seaLevel - 0.45);
      bike.group.position.y = THREE.MathUtils.lerp(by, floatY, 1 - Math.exp(-2.4 * dt));
      bike.speed *= Math.exp(-3.6 * dt);
      if (Math.abs(bike.speed) < 0.03) bike.speed = 0;
      bike.inWater = bike.group.position.y < seaLevel - 0.14;
    } else {
      bike.inWater = false;
      let hSum = 0;
      let wSum = 0;
      if (yC !== null && Math.abs(yC - by) < 0.75) { hSum += yC * 0.5; wSum += 0.5; }
      if (yF !== null && Math.abs(yF - by) < 0.75) { hSum += yF * 0.25; wSum += 0.25; }
      if (yR !== null && Math.abs(yR - by) < 0.75) { hSum += yR * 0.25; wSum += 0.25; }
      const targetY = wSum > 0 ? hSum / wSum : (yC ?? by);
      bike.group.position.y = THREE.MathUtils.lerp(by, targetY, 1 - Math.exp(-11.0 * dt));
    }

    this._alignToSlope(bike, dt, yF, yR);

    const spin = moveDist / bike.wheelRadius;
    for (let i = 0; i < bike.spinPivots.length; i++) bike.spinPivots[i].rotation.x += spin;
    for (let i = 0; i < bike.steerPivots.length; i++) bike.steerPivots[i].rotation.y = bike.steerAngle * 0.78;

    hero.updateMountedMixer(dt);
    bike.group.updateMatrixWorld(true);
  }

  dispose() {
    for (const b of this.bikes) this.scene.remove(b.group);
    this.bikes = [];
    this.template = null;
    this.activeBike = null;
    this.nearestBike = null;
  }
}
