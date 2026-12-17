import * as THREE from 'three';
import { prepareCleanGeometry, mergeCleanGeometries } from '../systems/AssetLoader.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';
import { resolveCircleVsBox, resolveBoxVsBox } from './City.js';

const DUCATI_PAINTS = [
  { hex: 0xc8191e, metalness: 0.34, roughness: 0.38, clearcoat: 0.85, clearcoatRoughness: 0.06 }, // Rosso Corsa Red
  { hex: 0x35383e, metalness: 0.45, roughness: 0.62, clearcoat: 0.28, clearcoatRoughness: 0.22 }, // Stealth Matte Black
  { hex: 0x1956b4, metalness: 0.46, roughness: 0.36, clearcoat: 0.85, clearcoatRoughness: 0.06 }, // Cobalt Racing Blue
  { hex: 0xe8ecf2, metalness: 0.28, roughness: 0.34, clearcoat: 0.88, clearcoatRoughness: 0.05 }, // Pearl Ice White
  { hex: 0x767f8c, metalness: 0.56, roughness: 0.44, clearcoat: 0.62, clearcoatRoughness: 0.10 }, // Titanium Gunmetal
  { hex: 0xc95218, metalness: 0.48, roughness: 0.38, clearcoat: 0.82, clearcoatRoughness: 0.07 }, // Burnt Copper Orange
  { hex: 0x187d48, metalness: 0.44, roughness: 0.40, clearcoat: 0.80, clearcoatRoughness: 0.08 }, // Emerald Racing Green
  { hex: 0xcfa01c, metalness: 0.52, roughness: 0.38, clearcoat: 0.82, clearcoatRoughness: 0.07 }, // Ducati Sunset Gold
  { hex: 0x7d142b, metalness: 0.42, roughness: 0.40, clearcoat: 0.84, clearcoatRoughness: 0.07 }  // Burgundy Wine
];

const DUCATI_SPEC = {
  assetKey: 'bike_ducati',
  label: 'Ducati XDiavel S',
  targetLength: 0.90,
  topSpeed: 15.0,
  accel: 12.2,
  turnRate: 3.5,
  leanMax: 0.64, // ~36.7 deg deep sport-cruiser corner lean
  parkedLean: -0.11, // natural side-stand lean when parked
  seatY: -0.048,
  seatZ: -0.146
};

// Tilted front-fork steering stem axis (~18° rake so turning front wheel banks naturally)
const FORK_RAKE_AXIS = new THREE.Vector3(0, Math.cos(0.32), -Math.sin(0.32)).normalize();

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
    this._spawnCooldown = 2.0;
    this._lastCheckX = 0;
    this._lastCheckZ = 0;
    this._rarityDeck = new Uint8Array(5);
    this._rarityPos = 5;

    // Reusable scratch vectors & quaternions (zero per-frame allocations)
    this._moveDelta = new THREE.Vector3();
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._up = new THREE.Vector3(0, 1, 0);
    this._slopeQuat = new THREE.Quaternion();
    this._yawQuat = new THREE.Quaternion();
    this._slopeNormal = new THREE.Vector3();
    this._vA = new THREE.Vector3();
    this._state = { inVehicle: false, isBike: false, vehicleLabel: '', speedKmh: 0, promptLabel: null, customPrompt: '' };
    this._vB = new THREE.Vector3();
    this._collectVehiclePush = (p, outDelta) => {
      const bike = this.activeBike;
      if (!bike) return;
      if (this.carManager) this.carManager.resolveCarCollisions(p, 0, null, outDelta, bike);
      this.resolveBikeCollisions(p, 0, bike, outDelta, bike);
    };
    this._clampOceanBounds = (p) => {
      if (this.oceanSystem?.mesh?.visible) this.oceanSystem.clampSwimmerBounds(p);
    };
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
    this._lastCheckX = heroSpawn.x;
    this._lastCheckZ = heroSpawn.z;
    if (this._consumeRaritySlot()) {
      this._placeBikeNear(this.bikes[0], heroSpawn, -Math.PI / 2);
    }
    for (const b of this.bikes) {
      if (!b.placed) b.group.visible = false;
    }
  }

  /**
   * 5-slot shuffled rarity deck: strictly 2 or 3 spawns per 5 attempts so bikes stay rare & rewarding.
   * @private
   */
  _consumeRaritySlot() {
    if (this._rarityPos >= 5) {
      const targetSpawns = Math.random() < 0.5 ? 2 : 3;
      this._rarityDeck.fill(0);
      for (let i = 0; i < targetSpawns; i++) this._rarityDeck[i] = 1;
      for (let i = 4; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = this._rarityDeck[i];
        this._rarityDeck[i] = this._rarityDeck[j];
        this._rarityDeck[j] = tmp;
      }
      this._rarityPos = 0;
    }
    return this._rarityDeck[this._rarityPos++] === 1;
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

    // Sprung chassis + exhaust + rider ride on chassisPivot so tires stay planted during brake dive & launch squat
    const chassisPivot = new THREE.Group();
    chassisPivot.name = '__chassisPivot';
    leanPivot.add(chassisPivot);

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

    for (const bucket of batches.values()) {
      if (bucket.meshes.length === 1) {
        const m = bucket.meshes[0];
        m.castShadow = m.receiveShadow = true;
        chassisPivot.attach(m);
        continue;
      }
      const geos = bucket.meshes.map((m) => prepareCleanGeometry(m.geometry, m.matrixWorld));
      const merged = mergeCleanGeometries(geos);
      if (merged) {
        for (const m of bucket.meshes) m.parent?.remove(m);
        const batch = new THREE.Mesh(merged, bucket.material);
        batch.castShadow = batch.receiveShadow = true;
        chassisPivot.add(batch);
      } else {
        for (const m of bucket.meshes) m.castShadow = m.receiveShadow = true;
      }
    }

    templateGroup.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(templateGroup).getSize(new THREE.Vector3());

    const riderMount = new THREE.Group();
    riderMount.name = '__riderMount';
    riderMount.position.set(0, DUCATI_SPEC.seatY, DUCATI_SPEC.seatZ);
    chassisPivot.add(riderMount);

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
    let chassisPivot = null;
    let riderMount = null;
    let paintMat = null;
    const spinPivots = [];
    const steerPivots = [];

    group.traverse((n) => {
      if (n.name === '__leanPivot') leanPivot = n;
      else if (n.name === '__chassisPivot') chassisPivot = n;
      else if (n.name === '__riderMount') riderMount = n;
      else if (n.name === '__spinWheel') spinPivots.push(n);
      else if (n.name === '__steerPivot') steerPivots.push(n);
      else if (n.isMesh && n.material?.name === 'Material.001') {
        if (!paintMat) paintMat = n.material.clone();
        n.material = paintMat;
      }
    });

    this.scene.add(group);
    return {
      id: `bike_${idx}`,
      label: DUCATI_SPEC.label,
      group,
      leanPivot,
      chassisPivot,
      riderMount,
      paintMat,
      paintIdx: -1,
      spinPivots,
      steerPivots,
      placed: false,
      yaw: 0,
      speed: 0,
      steerAngle: 0,
      leanAngle: 0,
      leanVel: 0,
      pitchAngle: 0,
      pitchVel: 0,
      bounceY: 0,
      bounceVel: 0,
      accelNorm: 0,
      idleTime: 0,
      lastGroundY: null,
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

  _applyRandomPaint(bike) {
    if (!bike?.paintMat) return;
    const len = DUCATI_PAINTS.length;
    let otherIdx = -1;
    for (let i = 0; i < this.bikes.length; i++) {
      if (this.bikes[i] !== bike && this.bikes[i].placed) {
        otherIdx = this.bikes[i].paintIdx;
        break;
      }
    }
    let idx = Math.floor(Math.random() * len);
    for (let t = 0; t < 6 && (idx === bike.paintIdx || idx === otherIdx); t++) {
      idx = (idx + 1 + Math.floor(Math.random() * (len - 1))) % len;
    }
    const p = DUCATI_PAINTS[idx];
    bike.paintIdx = idx;
    bike.paintMat.color.setHex(p.hex);
    bike.paintMat.metalness = p.metalness;
    bike.paintMat.roughness = p.roughness;
    bike.paintMat.clearcoat = p.clearcoat;
    bike.paintMat.clearcoatRoughness = p.clearcoatRoughness;
  }

  _resetParkedPose(bike) {
    bike.speed = bike.steerAngle = bike.pitchAngle = bike.pitchVel = bike.leanVel = bike.bounceY = bike.bounceVel = bike.accelNorm = 0;
    bike.leanAngle = DUCATI_SPEC.parkedLean;
    if (bike.leanPivot) bike.leanPivot.rotation.set(0, 0, bike.leanAngle);
    if (bike.chassisPivot) {
      bike.chassisPivot.position.set(0, 0, 0);
      bike.chassisPivot.rotation.set(0, 0, 0);
    }
  }

  _placeAt(bike, x, y, z, yaw) {
    this._applyRandomPaint(bike);
    this._resetParkedPose(bike);
    bike.lastGroundY = y;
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
    const sideSign = Math.random() < 0.5 ? 1 : -1;
    const angles = [0.34, -0.34, 0.50, -0.50, 0.72, -0.72, 0.96, -0.96];
    const rings = [[16.0, 24.0], [25.0, 36.0]];

    for (let r = 0; r < rings.length; r++) {
      const [minD, maxD] = rings[r];
      for (let i = 0; i < angles.length; i++) {
        const ang = headingYaw + sideSign * angles[i] + (Math.random() - 0.5) * 0.08;
        const dist = minD + (maxD - minD) * ((i % 3) / 2.2 + 0.12 * Math.random());
        const x = origin.x + Math.sin(ang) * dist;
        const z = origin.z + Math.cos(ang) * dist;

        if (x < b.min.x + 8 || x > b.max.x - 8 || z < b.min.z + 8 || z > b.max.z - 8) continue;
        if (this.city.isIslandPoint?.(x, z)) continue;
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
    const activeCar = this.carManager?.activeCar;
    if ((this._spawnCooldown -= dt) > 0) return;
    this._spawnCooldown = 1.2;
    if (this.activeBike || hero.isSwimming || (hero.inVehicle && !activeCar)) return;

    const hp = activeCar ? activeCar.group.position : hero.getPosition();
    const headingYaw = activeCar ? activeCar.yaw : hero.facingYaw;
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
      if (dSq < 50 * 50) return;
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        pickIdx = i;
      }
    }

    // Require >= 55m exploration + 7s cooldown between rarity rolls so bikes feel truly rare (2-3 in 5)
    const travelSq = (hp.x - this._lastCheckX) ** 2 + (hp.z - this._lastCheckZ) ** 2;
    if (travelSq < 55 * 55) return;
    this._lastCheckX = hp.x;
    this._lastCheckZ = hp.z;
    this._spawnCooldown = 7.0;

    if (pickIdx !== -1 && this._consumeRaritySlot()) {
      this._placeBikeNear(this.bikes[pickIdx], hp, headingYaw);
    }
  }

  _setFrozen(bike, freeze) {
    bike.group.traverse((n) => {
      if (freeze && (n.name === 'HeroRoot' || n.name === 'HeroineRoot')) return;
      if (freeze && n.parent && (n.parent.name === 'HeroRoot' || n.parent.name === 'HeroineRoot')) return;
      // Never freeze dynamic characters mounted on riderMount
      let p = n.parent;
      while (p) {
        if (p === bike.riderMount) return;
        p = p.parent;
      }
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

  resolveBikeCollisions(pos, entityRadius, ignoreBike = null, outDelta = null, moverObb = null) {
    const mHw = moverObb ? moverObb.halfWidth * 0.88 : 0;
    const mHl = moverObb ? moverObb.halfLength * 0.93 : 0;
    for (let i = 0; i < this.bikes.length; i++) {
      const bike = this.bikes[i];
      if (!bike.placed || !bike.group.visible || bike === ignoreBike) continue;
      const bp = bike.group.position;
      const bHw = bike.halfWidth * 0.88;
      const bHl = bike.halfLength * 0.93;
      if (moverObb) {
        resolveBoxVsBox(pos, moverObb.yaw, mHw, mHl, bp.x, bp.z, bike.yaw, bHw, bHl, outDelta);
      } else {
        resolveCircleVsBox(pos, entityRadius, bp.x, bp.z, bike.yaw, bHw, bHl, outDelta);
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
    this._resetParkedPose(bike);
    this.activeBike = null;

    const bp = bike.group.position;
    const { x: exitX, z: exitZ } = this.city.resolveGroundExitPoint(
      bp.x, bp.y, bp.z, bike.yaw,
      Math.max(0.46, bike.halfWidth + 0.28), bike.halfLength + 0.35,
      (x, y, z, r) => this._isSpotClear(x, y, z, r),
      this.oceanSystem
    );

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
    const state = this._state;
    state.inVehicle = false;
    state.isBike = false;
    state.vehicleLabel = '';
    state.speedKmh = 0;
    state.promptLabel = null;
    state.customPrompt = '';

    if (this.isSuspended) return state;

    this._maybeAutoSpawnNearHero(dt, hero);

    if ((this.activeBike || (!blockBoard && this.nearestBike)) && input.consumeKeyPress('KeyE')) {
      if (this.activeBike) this.exitActiveBike(hero, camera);
      else this.enterNearestBike(hero, camera);
    }

    if (this.activeBike) {
      this._updateDrivenBike(dt, input, hero);
      state.inVehicle = true;
      state.isBike = true;
      state.vehicleLabel = this.activeBike.label;
      state.speedKmh = Math.round(Math.abs(this.activeBike.speed) * 16);
      state.customPrompt = this.activeBike.inWater ? 'Water Too Deep &bull; <kbd>E</kbd> Exit to Swim' : '';
      return state;
    }

    if (blockBoard) {
      this.nearestBike = null;
      return state;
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
    state.isBike = Boolean(bestBike);
    state.promptLabel = bestBike?.label || null;
    return state;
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

    const speedRatio = Math.min(1, Math.abs(bike.speed) / (DUCATI_SPEC.topSpeed * 0.65));
    const steerLimit = 0.58 * (1 - speedRatio * 0.28);
    bike.steerAngle = THREE.MathUtils.lerp(bike.steerAngle, steerInput * steerLimit, 1 - Math.exp(-12 * dt));
    const absSpeed = Math.abs(bike.speed);
    const lowTurn = Math.max(absSpeed > 0.04 ? 0.28 : 0, Math.min(1, absSpeed / 1.1));
    const dirSign = bike.speed >= 0 ? 1 : -1;

    if (absSpeed > 0.04) {
      bike.yaw += bike.steerAngle * DUCATI_SPEC.turnRate * lowTurn * dirSign * dt;
      bike.yaw = Math.atan2(Math.sin(bike.yaw), Math.cos(bike.yaw));
    }

    // 2nd-order spring-damper corner lean, launch squat, brake fork dive, & V-twin idle rumble
    const accelDelta = dt > 1e-4 ? THREE.MathUtils.clamp((bike.speed - prevSpeed) / (DUCATI_SPEC.accel * dt), -1.35, 1.35) : 0;
    bike.accelNorm = THREE.MathUtils.lerp(bike.accelNorm, accelDelta, 1 - Math.exp(-10 * dt));
    bike.idleTime += dt;

    const leanCurve = absSpeed > 0.28 ? THREE.MathUtils.clamp(0.45 + speedRatio * 0.55, 0, 1) : 0;
    const targetLean = absSpeed > 0.28
      ? -steerInput * DUCATI_SPEC.leanMax * leanCurve * dirSign
      : -0.085; // Stopped balance tilt while rider plants left boot on asphalt
    const simDt = Math.min(dt, 0.04);
    const leanStiff = absSpeed > 0.28 ? 58.0 : 34.0;
    const leanDamp = absSpeed > 0.28 ? 11.8 : 9.2;
    bike.leanVel += ((targetLean - bike.leanAngle) * leanStiff - bike.leanVel * leanDamp) * simDt;
    bike.leanAngle += bike.leanVel * simDt;

    // Launch torque wheelie/squat vs front-fork dive under braking
    const launchBoost = throttle > 0 && bike.speed > 0 && speedRatio < 0.55 ? 0.045 * (1 - speedRatio) : 0;
    const targetPitch = (ctrl.brake && absSpeed > 0.4)
      ? 0.105
      : (-accelDelta * (throttle > 0 ? 0.095 : 0.070) - launchBoost);
    bike.pitchVel += ((targetPitch - bike.pitchAngle) * 76.0 - bike.pitchVel * 11.2) * simDt;
    bike.pitchAngle += bike.pitchVel * simDt;

    if (bike.leanPivot) {
      bike.leanPivot.rotation.set(0, 0, bike.leanAngle);
    }

    const moveDist = bike.speed * dt;
    this._moveDelta.set(Math.sin(bike.yaw) * moveDist, 0, Math.cos(bike.yaw) * moveDist);
    const stepRes = this.city.resolveConstrainedStep(
      bike.group.position,
      this._moveDelta,
      Math.max(0.28, bike.radius * 0.75),
      this._collectVehiclePush,
      this._clampOceanBounds
    );
    if (stepRes.wallBlocked) bike.speed *= 0.4;
    else if (stepRes.vehiclePushed) bike.speed *= 0.90;

    const bx = bike.group.position.x;
    const by = bike.group.position.y;
    const bz = bike.group.position.z;
    const os = this.oceanSystem;
    const sinY = Math.sin(bike.yaw);
    const cosY = Math.cos(bike.yaw);
    const sd = Math.max(0.32, bike.halfLength * 0.72);
    const maxRefY = by + 1.65;
    let yC = this.city.getGroundHeight(bx, bz, maxRefY);
    if (yC === null) {
      const skyY = this.city.getGroundHeight(bx, bz, 60);
      if (skyY !== null && skyY > by) {
        bike.group.position.y = skyY + 0.02;
        bike.speed *= 0.6;
        yC = skyY;
      }
    }
    const yF = this.city.getGroundHeight(bx + sinY * sd, bz + cosY * sd, maxRefY);
    const yR = this.city.getGroundHeight(bx - sinY * sd, bz - cosY * sd, maxRefY);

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
      if (yC !== null && Math.abs(yC - by) < 0.95) { hSum += yC * 0.5; wSum += 0.5; }
      if (yF !== null && Math.abs(yF - by) < 0.95) { hSum += yF * 0.25; wSum += 0.25; }
      if (yR !== null && Math.abs(yR - by) < 0.95) { hSum += yR * 0.25; wSum += 0.25; }
      const targetY = wSum > 0 ? hSum / wSum : (yC !== null && Math.abs(yC - by) < 12.0 ? yC : (yC !== null && yC > by ? yC + 0.02 : by));
      bike.group.position.y = THREE.MathUtils.lerp(by, targetY, 1 - Math.exp(-11.0 * dt));
      if (yC !== null && bike.group.position.y < yC) {
        bike.group.position.y = yC;
      }
    }

    this._alignToSlope(bike, dt, yF, yR);

    // Suspension bounce from curbs/slopes + braking/launch weight transfer + idle V-twin pulse
    const groundDeltaY = (bike.lastGroundY !== null && yC !== null)
      ? THREE.MathUtils.clamp(yC - bike.lastGroundY, -0.18, 0.18)
      : 0;
    if (yC !== null) bike.lastGroundY = yC;
    const brakeCompression = (ctrl.brake && absSpeed > 0.5) ? -0.016 : 0;
    bike.bounceVel += (-groundDeltaY * 3.8 + (brakeCompression - bike.bounceY) * 125.0 - bike.bounceVel * 13.5) * simDt;
    bike.bounceY = THREE.MathUtils.clamp(bike.bounceY + bike.bounceVel * simDt, -0.042, 0.042);
    const enginePulse = absSpeed < 2.2
      ? Math.sin(bike.idleTime * 38.0) * 0.0010 * (1 - absSpeed / 2.2)
      : 0;
    if (bike.chassisPivot) {
      bike.chassisPivot.position.y = bike.bounceY + enginePulse;
      bike.chassisPivot.rotation.x = bike.pitchAngle;
    }

    const spin = moveDist / bike.wheelRadius;
    for (let i = 0; i < bike.spinPivots.length; i++) bike.spinPivots[i].rotation.x += spin;
    // Speed-progressive steering angle around raked fork stem axis
    const steerVisualScale = THREE.MathUtils.lerp(0.84, 0.34, speedRatio);
    for (let i = 0; i < bike.steerPivots.length; i++) {
      bike.steerPivots[i].quaternion.setFromAxisAngle(FORK_RAKE_AXIS, bike.steerAngle * steerVisualScale);
    }

    hero.updateMountedMixer(dt, bike);
    bike.group.updateMatrixWorld(true);
  }

  dispose() {
    for (const b of this.bikes) {
      this.scene.remove(b.group);
      b.paintMat?.dispose();
    }
    this.bikes = [];
    this.template = null;
    this.activeBike = null;
    this.nearestBike = null;
  }
}
