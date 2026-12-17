import * as THREE from 'three';
import { buildCarrierDeckBundle, sampleCarrierGridHeight, DECK_OBSTACLE } from './CarrierDeck.js';

const CARRIER_LOCAL_OUT = { lx: 0, lz: 0 };

const BOAT_SPECS = [
  {
    assetKey: 'boat_49',
    label: 'Coastline Sailboat',
    targetLength: 4.8,
    bowYawOffset: Math.PI / 2,   // raw bow faces -X
    waterlineFraction: 0.145,    // keep deep fin keel submerged, white deck dry
    minDepth: 0.65,
    safeDraft: 0.25,
    maxSpeed: 17.5,
    reverseSpeed: 5.5,
    accel: 12.0,
    drag: 1.45,
    turnRate: 1.65,
    heelFactor: 0.14,
    pitchLift: 0.045,
    sideBoardPad: 2.5,
    exitOffset: 1.5,
    cameraDistance: 5.6,
    cameraOffsetY: 1.35
  },
  {
    assetKey: 'fishing_boat',
    label: 'Fishing Trawler',
    targetLength: 5.8,
    bowYawOffset: -Math.PI / 2,  // raw bow faces +X
    waterlineFraction: 0.22,
    minDepth: 0.72,
    safeDraft: 0.30,
    maxSpeed: 14.0,
    reverseSpeed: 4.8,
    accel: 9.5,
    drag: 1.65,
    turnRate: 1.35,
    heelFactor: 0.08,
    pitchLift: 0.032,
    sideBoardPad: 2.6,
    exitOffset: 1.75,
    cameraDistance: 6.4,
    cameraOffsetY: 1.45
  },
  {
    assetKey: 'ship',
    label: 'Coastal Utility Ship',
    targetLength: 11.5,
    bowYawOffset: -Math.PI / 2,  // raw bow faces +X
    waterlineFraction: 0.195,
    minDepth: 1.05,
    safeDraft: 0.45,
    maxSpeed: 14.8,
    reverseSpeed: 4.5,
    accel: 7.2,
    drag: 1.35,
    turnRate: 0.98,
    heelFactor: 0.055,
    pitchLift: 0.022,
    sideBoardPad: 3.1,
    exitOffset: 2.5,
    cameraDistance: 10.6,
    cameraOffsetY: 2.35
  },
  {
    assetKey: 'viking_line',
    label: 'Viking Line Cruise Ferry',
    targetLength: 22.0,
    bowYawOffset: -Math.PI / 2,  // raw bow faces +X
    waterlineFraction: 0.14,
    minDepth: 1.45,
    safeDraft: 0.65,
    maxSpeed: 18.5,
    reverseSpeed: 5.2,
    accel: 5.6,
    drag: 1.05,
    turnRate: 0.68,
    heelFactor: 0.038,
    pitchLift: 0.015,
    sideBoardPad: 3.8,
    exitOffset: 3.9,
    cameraDistance: 19.5,
    cameraOffsetY: 4.1
  },
  {
    assetKey: 'moskva_carrier',
    label: 'Moskva Helicopter Carrier',
    isCarrier: true,
    targetLength: 40.0,
    bowYawOffset: 0,             // verified: bow points +Z directly
    waterlineFraction: 0.145,
    minDepth: 1.45,
    safeDraft: 0.72,
    maxSpeed: 18.5,
    reverseSpeed: 5.0,
    accel: 6.2,
    drag: 1.0,
    turnRate: 0.65,
    heelFactor: 0.025,
    pitchLift: 0.012,
    sideBoardPad: 3.8,
    exitOffset: 4.2,
    cameraDistance: 29.0,
    cameraOffsetY: 6.4
  }
];

// Six curated coastal harbors + Moskva Flagship off South/Airport Harbor Bay
const INITIAL_HARBORS = [
  { specIndex: 0, dirX: -0.92, dirZ: 0.38 },
  { specIndex: 1, dirX: -0.52, dirZ: 0.85 },
  { specIndex: 2, dirX: 0.86, dirZ: 0.50 },
  { specIndex: 3, dirX: 0.94, dirZ: -0.34 },
  { specIndex: 0, dirX: 0.25, dirZ: -0.97 },
  { specIndex: 1, dirX: -0.84, dirZ: -0.54 },
  { specIndex: 4, dirX: 0.28, dirZ: 0.96 }
];

const COAST_PROBE_DIRS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707]
];
const COAST_PROBE_RADII = [6.5, 13.0, 20.0];
const HARBOR_RAY_OFFSETS = [0, 0.42, -0.42];
const LOD_FAR_SQ = 150 * 150;
const LOD_NEAR_SQ = 135 * 135;

function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function lerpAngle(a, b, t) {
  return a + wrapAngle(b - a) * t;
}

/**
 * Closest point on the vessel's bow-to-stern centerline segment at XZ.
 * Writes closest point into `out` and returns squared lateral distance.
 */
function closestPointOnBoatSpine(px, pz, boat, spineFactor, out) {
  const bp = boat.group.position;
  const sinY = Math.sin(boat.yaw);
  const cosY = Math.cos(boat.yaw);
  const halfSpine = boat.halfLength * spineFactor;
  const rx = px - bp.x;
  const rz = pz - bp.z;
  const proj = THREE.MathUtils.clamp(rx * sinY + rz * cosY, -halfSpine, halfSpine);
  const cx = bp.x + sinY * proj;
  const cz = bp.z + cosY * proj;
  out.cx = cx;
  out.cz = cz;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

/**
 * Normalizes a GLB vessel root (+Z forward, centered XZ, waterline at Y=0).
 */
function buildNormalizedBoatTemplate(rawScene, spec) {
  const alignPivot = new THREE.Group();
  rawScene.rotation.set(0, spec.bowYawOffset, 0);
  rawScene.position.set(0, 0, 0);
  rawScene.scale.setScalar(1);
  alignPivot.add(rawScene);
  alignPivot.updateMatrixWorld(true);

  const rotBox = new THREE.Box3().setFromObject(alignPivot);
  const rotSize = new THREE.Vector3();
  const rotCenter = new THREE.Vector3();
  rotBox.getSize(rotSize);
  rotBox.getCenter(rotCenter);

  const finalScale = spec.targetLength / Math.max(rotSize.z, 0.0001);
  alignPivot.scale.setScalar(finalScale);
  const finalWaterlineOffset = rotBox.min.y * finalScale + rotSize.y * finalScale * spec.waterlineFraction;
  alignPivot.position.set(-rotCenter.x * finalScale, -finalWaterlineOffset, -rotCenter.z * finalScale);

  const normalized = new THREE.Group();
  normalized.name = `Template_${spec.assetKey}`;
  normalized.add(alignPivot);

  const halfLength = (rotSize.z * finalScale) * 0.5;
  const halfWidth = (rotSize.x * finalScale) * 0.5;
  const carrierBundle = spec.isCarrier ? buildCarrierDeckBundle(normalized, alignPivot, halfLength) : null;

  normalized.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    node.frustumCulled = true;
  });

  return {
    group: normalized,
    halfLength,
    halfWidth,
    deckGrid: carrierBundle ? carrierBundle.deckGrid : null,
    carrierHeliSpecs: carrierBundle ? carrierBundle.heliSpecs : null
  };
}

/**
 * BoatManager
 * Optimised coastal watercraft manager for Z-Night:
 * - All 4 user vessels (`boat_49`, `fishing_boat`, `ship`, `viking_line`) moored cleanly in ocean bays
 * - Distance-based matrix freeze & shadow LOD (`[135m, 150m]` hysteresis) for sustained high FPS
 * - Capsule centerline hull collision & full-length gangway boarding along bow/midship/stern
 * - Zero-alloc physics, smooth wave buoyancy, glancing coastline slide, and safe beach/swim exit
 * - Throttled shoreline auto-spawn dispatching nearby vessels smoothly without crossing land
 */
export class BoatManager {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./City.js').City} city
   * @param {Map<string, any>} assets
   * @param {import('./OceanSystem.js').OceanSystem} oceanSystem
   */
  constructor(scene, city, assets, oceanSystem) {
    this.scene = scene;
    this.city = city;
    this.oceanSystem = oceanSystem;

    this.boats = [];
    this.carrierBoat = null;
    this.carrierHeliSpecs = null;
    this.activeBoat = null;
    this.nearestBoat = null;
    this.isSuspended = true;
    this.warmupMode = false;

    this._templates = new Map();
    this._coastCheckTimer = 0;
    this._autoSpawnCooldown = 0;
    this._dispatchCycle = 0;
    this._carrierSyncFn = null;

    // Pre-allocated scratch buffers (zero per-frame allocations)
    this._state = {
      inVehicle: false,
      promptLabel: '',
      customPrompt: '',
      vehicleLabel: '',
      speedKmh: 0,
      isBoat: false
    };
    this._tmpNormal = { dx: 0, dz: 0 };
    this._tmpSpine = { cx: 0, cz: 0 };
    this._obstacleHit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._mooringOut = { x: 0, z: 0, yaw: 0, depth: 0, shoreDist: 0 };
    this._mooringOpts = {
      minDepth: 0.65,
      clearance: 2.0,
      minDist: 4.5,
      maxRadius: 56.0,
      idealStandoff: 4.5,
      avoidBoats: this.boats,
      ignoreBoat: null,
      out: this._mooringOut
    };
    this._rayHit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this.sampleCarrierDeckBound = (x, z, refY) => this.getCarrierDeckHeight(x, z, refY);

    this._buildFleet(assets);
  }

  setCarrierSyncCallback(fn) {
    this._carrierSyncFn = typeof fn === 'function' ? fn : null;
  }

  getCarrierHelicopterSpecs() {
    return this.carrierHeliSpecs || [];
  }

  _buildFleet(assets) {
    if (!assets || !this.oceanSystem) return;

    for (const spec of BOAT_SPECS) {
      const gltf = assets.get(spec.assetKey);
      if (!gltf?.scene) {
        console.warn(`[BoatManager] Missing boat asset: ${spec.assetKey}`);
        continue;
      }
      this._templates.set(spec.assetKey, buildNormalizedBoatTemplate(gltf.scene, spec));
    }

    const center = this.city?.center || new THREE.Vector3(0, 0, 0);
    const box = this.city?.boundingBox;
    const islandHalfExtent = box
      ? Math.max(box.max.x - center.x, center.x - box.min.x, box.max.z - center.z, center.z - box.min.z) * 0.72
      : 140;

    for (let i = 0; i < INITIAL_HARBORS.length; i++) {
      const slot = INITIAL_HARBORS[i];
      const spec = BOAT_SPECS[slot.specIndex];
      const tpl = this._templates.get(spec.assetKey);
      if (!tpl) continue;

      const beamRadius = Math.max(tpl.halfWidth, 1.0);
      const mooring = this._findHarborAlongRay(
        center.x,
        center.z,
        slot.dirX,
        slot.dirZ,
        islandHalfExtent,
        spec.minDepth,
        beamRadius + (spec.isCarrier ? 2.2 : 0.9),
        spec.isCarrier ? 10.5 : 5.5
      );
      if (!mooring) continue;

      const instanceRoot = tpl.group.clone(true);
      const boatGroup = new THREE.Group();
      boatGroup.name = `Boat_${spec.assetKey}_${i}`;

      const bodyPivot = new THREE.Group();
      bodyPivot.add(instanceRoot);
      boatGroup.add(bodyPivot);

      boatGroup.position.set(mooring.x, this.oceanSystem.getWaveHeight(mooring.x, mooring.z), mooring.z);
      boatGroup.rotation.order = 'YXZ';
      boatGroup.rotation.y = mooring.yaw;
      boatGroup.visible = false;

      const shadowMeshes = [];
      boatGroup.traverse((n) => {
        if (n.isMesh && n.castShadow) shadowMeshes.push(n);
      });

      this.scene.add(boatGroup);

      const boatObj = {
        id: i,
        spec,
        group: boatGroup,
        bodyPivot,
        shadowMeshes,
        deckGrid: tpl.deckGrid,
        yaw: mooring.yaw,
        speed: 0,
        yawRate: 0,
        rollAngle: 0,
        pitchAngle: 0,
        halfLength: tpl.halfLength,
        halfWidth: tpl.halfWidth,
        beamRadius,
        isDriven: false,
        lodFar: false,
        playerUsedCooldown: 0,
        arriving: false,
        arriveT: 0,
        arriveDuration: 1.3,
        arriveStartX: mooring.x,
        arriveStartZ: mooring.z,
        arriveTargetX: mooring.x,
        arriveTargetZ: mooring.z,
        arriveTargetYaw: mooring.yaw
      };

      this.boats.push(boatObj);
      if (spec.isCarrier) {
        this.carrierBoat = boatObj;
        this.carrierHeliSpecs = tpl.carrierHeliSpecs;
      }
    }

    console.log(`[BoatManager] Moored ${this.boats.length} watercraft${this.carrierBoat ? ' (including Moskva Carrier)' : ''}.`);
  }

  _findHarborAlongRay(cx, cz, dirX, dirZ, startR, minDepth, clearance, idealStandoff = 5.5) {
    const baseAngle = Math.atan2(dirZ, dirX);
    const maxScanR = Math.max(360, startR + 180);

    for (let ai = 0; ai < HARBOR_RAY_OFFSETS.length; ai++) {
      const ang = baseAngle + HARBOR_RAY_OFFSETS[ai];
      const ux = Math.cos(ang);
      const uz = Math.sin(ang);

      for (let r = 64; r <= maxScanR; r += 16) {
        const px = cx + ux * r;
        const pz = cz + uz * r;
        if (!this.oceanSystem.isExteriorSeaPoint(px, pz)) continue;
        if (this.oceanSystem.getWaterDepth(px, pz) < minDepth * 0.75) continue;

        const m = this.oceanSystem.findCoastalMooring(px, pz, {
          minDepth,
          clearance,
          minDist: 2.0,
          maxRadius: 96.0,
          idealStandoff,
          avoidBoats: this.boats
        });
        if (m) return m;
      }
    }
    return null;
  }

  _worldToCarrierLocal(wx, wz, carrier) {
    const cp = carrier.group.position;
    const sinY = Math.sin(carrier.yaw);
    const cosY = Math.cos(carrier.yaw);
    const rx = wx - cp.x;
    const rz = wz - cp.z;
    CARRIER_LOCAL_OUT.lx = rx * cosY - rz * sinY;
    CARRIER_LOCAL_OUT.lz = rx * sinY + rz * cosY;
    return CARRIER_LOCAL_OUT;
  }

  getCarrierDeckHeight(x, z, referenceY = 58) {
    const carrier = this.carrierBoat;
    if (this.isSuspended || !carrier?.deckGrid || !carrier.group.visible) return null;

    const cp = carrier.group.position;
    if (Math.abs(x - cp.x) > 25.5 || Math.abs(z - cp.z) > 25.5) return null;

    const { lx, lz } = this._worldToCarrierLocal(x, z, carrier);
    const localY = sampleCarrierGridHeight(carrier.deckGrid, lx, lz);
    if (!Number.isFinite(localY) || localY === DECK_OBSTACLE) return null;

    const worldY = cp.y + localY;
    return worldY <= referenceY + 0.35 ? worldY : null;
  }

  isHeroOnCarrierDeck(hero) {
    if (!hero || !this.carrierBoat || this.isSuspended) return false;
    const hp = hero.getPosition();
    const deckY = this.getCarrierDeckHeight(hp.x, hp.z, hp.y + 0.8);
    return deckY !== null && Math.abs(hp.y - deckY) < 0.75 && hp.y > (this.oceanSystem?.seaLevel ?? 0.5) + 0.45;
  }

  _setBoatLod(boat, isFar) {
    if (boat.lodFar === isFar) return;
    boat.lodFar = isFar;
    const active = !isFar;
    boat.group.traverse((n) => {
      n.matrixAutoUpdate = active;
      if (!active) n.updateMatrix();
    });
    for (let i = 0; i < boat.shadowMeshes.length; i++) {
      boat.shadowMeshes[i].castShadow = active;
    }
  }

  setShaderWarmup(active) {
    this.warmupMode = Boolean(active);
    for (let i = 0; i < this.boats.length; i++) {
      this.boats[i].group.visible = this.warmupMode || !this.isSuspended;
    }
  }

  setSuspended(suspended) {
    this.isSuspended = Boolean(suspended);
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      b.group.visible = this.warmupMode || !this.isSuspended;
    }
    if (this.isSuspended && this.activeBoat) {
      this.activeBoat.speed = 0;
      this.activeBoat.yawRate = 0;
      this.activeBoat.isDriven = false;
      this.activeBoat = null;
    }
  }

  /**
   * Capsule-spine collision along bow, midship, and stern so Hero never clips
   * into elongated cruiser/ship hulls while walking or swimming nearby.
   */
  resolveHeroCollision(pos, heroRadius = 0.25) {
    if (this.isSuspended || !pos) return;
    for (let i = 0; i < this.boats.length; i++) {
      const boat = this.boats[i];
      if (boat.isDriven) continue;

      if (boat.spec.isCarrier && boat.deckGrid) {
        const bp = boat.group.position;
        if (Math.abs(pos.x - bp.x) <= 25.5 && Math.abs(pos.z - bp.z) <= 25.5) {
          const { lx, lz } = this._worldToCarrierLocal(pos.x, pos.z, boat);
          if (lz <= boat.deckGrid.rampEndZ + 0.35 && Math.abs(lx) <= 0.95) continue;
          if (pos.y >= bp.y + 0.95) {
            if (sampleCarrierGridHeight(boat.deckGrid, lx, lz) === DECK_OBSTACLE) {
              const sinY = Math.sin(boat.yaw);
              const cosY = Math.cos(boat.yaw);
              const pushPort = lx > 0 ? -0.45 : 0.45;
              pos.x += cosY * pushPort - sinY * 0.25;
              pos.z -= sinY * pushPort + cosY * 0.25;
            }
            continue;
          }
        }
      }

      const dSq = closestPointOnBoatSpine(pos.x, pos.z, boat, 0.84, this._tmpSpine);
      const collR = Math.max(0.75, boat.halfWidth * 0.88) + heroRadius;
      if (dSq > 1e-6 && dSq < collR * collR) {
        const d = Math.sqrt(dSq);
        const dx = pos.x - this._tmpSpine.cx;
        const dz = pos.z - this._tmpSpine.cz;
        const push = (collR - d) / d;
        pos.x += dx * push;
        pos.z += dz * push;
      }
    }
  }

  _isHeroAtCoastOrWater(hero) {
    if (!hero || !this.oceanSystem) return false;
    if (hero.isInWater || hero.waterDepth > 0.04) return true;

    const hp = hero.getPosition();
    if (hp.y > this.oceanSystem.seaLevel + 6.5) return false;

    for (let ri = 0; ri < COAST_PROBE_RADII.length; ri++) {
      const r = COAST_PROBE_RADII[ri];
      for (let di = 0; di < COAST_PROBE_DIRS.length; di++) {
        const d = COAST_PROBE_DIRS[di];
        if (this.oceanSystem.isExteriorSeaPoint(hp.x + d[0] * r, hp.z + d[1] * r)) {
          return true;
        }
      }
    }
    return false;
  }

  _hasClearWaterPath(x0, z0, x1, z1) {
    const mx = (x0 + x1) * 0.5;
    const mz = (z0 + z1) * 0.5;
    return (
      this.oceanSystem.isExteriorSeaPoint(x0, z0) &&
      this.oceanSystem.isExteriorSeaPoint(mx, mz) &&
      this.oceanSystem.getWaterDepth(x0, z0) >= 0.35 &&
      this.oceanSystem.getWaterDepth(mx, mz) >= 0.35
    );
  }

  /**
   * Smart shoreline auto-spawn: when Hero approaches any coastline/beach or wades in surf
   * with no vessel within 36m, dispatches an idle vessel smoothly to float right offshore.
   */
  _updateCoastalAutoSpawn(dt, hero, suppressSpawn) {
    if (this._autoSpawnCooldown > 0) this._autoSpawnCooldown = Math.max(0, this._autoSpawnCooldown - dt);
    for (let i = 0; i < this.boats.length; i++) {
      if (this.boats[i].playerUsedCooldown > 0) {
        this.boats[i].playerUsedCooldown = Math.max(0, this.boats[i].playerUsedCooldown - dt);
      }
    }

    if (suppressSpawn || this.activeBoat || this._autoSpawnCooldown > 0 || !hero || !this.oceanSystem) return;
    if (this.isHeroOnCarrierDeck(hero)) return;

    this._coastCheckTimer -= dt;
    if (this._coastCheckTimer > 0) return;
    this._coastCheckTimer = 0.42;

    if (!this._isHeroAtCoastOrWater(hero)) return;

    const hp = hero.getPosition();
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (b.arriving) return;
      const bp = b.group.position;
      const dx = bp.x - hp.x;
      const dz = bp.z - hp.z;
      if (dx * dx + dz * dz <= 36.0 * 36.0) {
        return;
      }
    }

    // Never relocate Moskva Flagship Carrier via beach auto-spawn
    const smallSpecsCount = 4;
    let bestBoat = null;
    let bestScore = -Infinity;
    const preferKey = BOAT_SPECS[this._dispatchCycle % smallSpecsCount].assetKey;

    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (b.spec.isCarrier || b.isDriven || b.playerUsedCooldown > 0) continue;

      const bp = b.group.position;
      const dist = Math.hypot(bp.x - hp.x, bp.z - hp.z);
      if (dist < 70.0) continue;

      let score = dist * 0.2;
      if (b.spec.assetKey === preferKey) score += 85;
      if (b.spec.targetLength < 10) score += 32; // Easier shallow surf boarding right next to sand

      if (score > bestScore) {
        bestScore = score;
        bestBoat = b;
      }
    }

    if (!bestBoat) return;

    let targetMooring = this._queryBoatMooring(bestBoat, hp.x, hp.z);

    // Fallback to compact coastal sailboat/trawler if a big ship can't fit narrow beach surf
    if (!targetMooring && bestBoat.spec.targetLength >= 10) {
      for (let i = 0; i < this.boats.length; i++) {
        const b = this.boats[i];
        if (b.spec.isCarrier || b.isDriven || b.playerUsedCooldown > 0 || b.spec.targetLength >= 10) continue;
        const bp = b.group.position;
        if (Math.hypot(bp.x - hp.x, bp.z - hp.z) < 70.0) continue;
        const m = this._queryBoatMooring(b, hp.x, hp.z);
        if (m) {
          bestBoat = b;
          targetMooring = m;
          break;
        }
      }
    }

    if (!targetMooring) return;

    const n = this.oceanSystem.getSeawardNormal(targetMooring.x, targetMooring.z, this._tmpNormal);
    let startX = targetMooring.x + n.dx * 16.0;
    let startZ = targetMooring.z + n.dz * 16.0;
    if (!this._hasClearWaterPath(startX, startZ, targetMooring.x, targetMooring.z)) {
      startX = targetMooring.x + n.dx * 6.0;
      startZ = targetMooring.z + n.dz * 6.0;
      if (!this._hasClearWaterPath(startX, startZ, targetMooring.x, targetMooring.z)) {
        startX = targetMooring.x;
        startZ = targetMooring.z;
      }
    }

    this._setBoatLod(bestBoat, false);
    bestBoat.arriving = true;
    bestBoat.arriveT = 0;
    bestBoat.arriveDuration = 1.25;
    bestBoat.arriveStartX = startX;
    bestBoat.arriveStartZ = startZ;
    bestBoat.arriveTargetX = targetMooring.x;
    bestBoat.arriveTargetZ = targetMooring.z;
    bestBoat.arriveTargetYaw = targetMooring.yaw;
    bestBoat.group.position.set(startX, this.oceanSystem.getWaveHeight(startX, startZ), startZ);

    this._dispatchCycle++;
    this._autoSpawnCooldown = 3.0;
  }

  _queryBoatMooring(boat, hx, hz) {
    const opts = this._mooringOpts;
    opts.minDepth = boat.spec.minDepth;
    opts.clearance = boat.beamRadius + 0.65;
    opts.minDist = 4.5;
    opts.maxRadius = 56.0;
    opts.idealStandoff = 4.5;
    opts.ignoreBoat = boat;
    return this.oceanSystem.findCoastalMooring(hx, hz, opts);
  }

  _findNearestBoardableBoat(hero) {
    if (!hero) return null;
    if (this.isHeroOnCarrierDeck(hero)) {
      return this.carrierBoat;
    }

    const hp = hero.getPosition();
    let nearest = null;
    let nearestDistSq = Infinity;
    const waterGrace = hero.isInWater ? 1.1 : 0.35;

    for (let i = 0; i < this.boats.length; i++) {
      const boat = this.boats[i];
      if (boat.isDriven) continue;

      const dSq = closestPointOnBoatSpine(hp.x, hp.z, boat, 0.92, this._tmpSpine);
      const maxR = boat.halfWidth + boat.spec.sideBoardPad + waterGrace;
      if (dSq <= maxR * maxR && dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearest = boat;
      }
    }
    return nearest;
  }

  _boardBoat(boat, hero, camera) {
    this._setBoatLod(boat, false);
    this.activeBoat = boat;
    this.nearestBoat = null;
    boat.isDriven = true;
    boat.arriving = false;
    boat.speed = 0;
    boat.yawRate = 0;
    boat.playerUsedCooldown = 45.0;

    hero.setInVehicle(true);
    camera.setVehicleMode('boat', boat.group.position, boat.yaw, {
      distance: boat.spec.cameraDistance,
      offsetY: boat.spec.cameraOffsetY
    });
  }

  _isSpotClear(x, y, z, radius = 0.32) {
    const bvh = this.city?.obstacleBVH;
    if (!bvh) return true;
    const probeY = y + 0.55;
    const r = radius + 0.25;
    if (bvh.raycast(x, probeY, z, 1, 0, 0, 0, r, this._rayHit)) return false;
    if (bvh.raycast(x, probeY, z, -1, 0, 0, 0, r, this._rayHit)) return false;
    if (bvh.raycast(x, probeY, z, 0, 0, 1, 0, r, this._rayHit)) return false;
    if (bvh.raycast(x, probeY, z, 0, 0, -1, 0, r, this._rayHit)) return false;
    return true;
  }

  /**
   * Cleanly exits the currently sailed vessel onto an adjacent obstacle-free beach if parked near shore,
   * or right beside the hull in ocean surface swim mode.
   */
  exitActiveBoat(hero, camera, forceExit = false) {
    const boat = this.activeBoat;
    if (!boat) return false;

    const bp = boat.group.position;
    boat.isDriven = false;
    boat.playerUsedCooldown = 45.0;
    if (forceExit) {
      boat.speed = 0;
      boat.yawRate = 0;
    } else {
      boat.speed *= 0.22;
    }
    this.activeBoat = null;

    const cosY = Math.cos(boat.yaw);
    const sinY = Math.sin(boat.yaw);

    if (boat.spec.isCarrier) {
      const deckLx = 0.0;
      const deckLz = -6.2;
      const dx = bp.x + sinY * deckLz + cosY * deckLx;
      const dz = bp.z + cosY * deckLz - sinY * deckLx;
      const deckY = this.getCarrierDeckHeight(dx, dz, bp.y + 10.0) ?? (bp.y + (boat.deckGrid?.aftDeckY || 2.85));
      hero.exitVehicleAt(dx, deckY, dz, boat.yaw + Math.PI);
      camera.setVehicleMode(false, hero.getPosition(), hero.facingYaw);
      return true;
    }

    const side = boat.spec.exitOffset;
    const n = this.oceanSystem
      ? this.oceanSystem.getSeawardNormal(bp.x, bp.z, this._tmpNormal)
      : { dx: 0, dz: 1 };

    let exitX = bp.x + cosY * side;
    let exitZ = bp.z - sinY * side;
    let exitY = this.oceanSystem
      ? this.oceanSystem.getSwimSurfaceY(exitX, exitZ)
      : this.city?.getGroundHeight(exitX, exitZ, 20) ?? 0.5;
    let foundDryBeach = false;

    // Probe 5 natural disembark offsets without allocating arrays
    for (let slot = 0; slot < 5; slot++) {
      let cx, cz;
      if (slot === 0) {
        // Shoreward step-off if parked along beach
        cx = bp.x - n.dx * (boat.halfWidth + 2.1);
        cz = bp.z - n.dz * (boat.halfWidth + 2.1);
      } else if (slot === 1) {
        cx = bp.x + cosY * side;
        cz = bp.z - sinY * side;
      } else if (slot === 2) {
        cx = bp.x - cosY * side;
        cz = bp.z + sinY * side;
      } else if (slot === 3) {
        cx = bp.x + sinY * (boat.halfLength + 1.0);
        cz = bp.z + cosY * (boat.halfLength + 1.0);
      } else {
        cx = bp.x - sinY * (boat.halfLength + 1.0);
        cz = bp.z - cosY * (boat.halfLength + 1.0);
      }

      const gy = this.city?.getGroundHeight(cx, cz, 45);
      if (gy === null) continue;

      if (this.oceanSystem && gy >= this.oceanSystem.seaLevel - 0.1 && gy <= bp.y + 2.4 && this._isSpotClear(cx, gy, cz)) {
        exitX = cx;
        exitZ = cz;
        exitY = gy;
        foundDryBeach = true;
        break;
      }

      if (!foundDryBeach && slot === 1 && (!this.oceanSystem || this.oceanSystem.isExteriorSeaPoint(cx, cz))) {
        exitX = cx;
        exitZ = cz;
        exitY = this.oceanSystem ? Math.max(gy, this.oceanSystem.getSwimSurfaceY(cx, cz)) : gy;
      }
    }

    hero.exitVehicleAt(exitX, exitY, exitZ, boat.yaw);
    camera.setVehicleMode(false, hero.getPosition(), hero.facingYaw);
    return true;
  }

  _updateDrivenBoat(dt, boat, input, hero) {
    const bp = boat.group.position;
    const spec = boat.spec;

    const ctrl = input.getMovementInput();
    const throttle = (ctrl.forward ? 1 : 0) - (ctrl.backward ? 1 : 0);
    const steer = (ctrl.left ? 1 : 0) - (ctrl.right ? 1 : 0);
    const boostMul = ctrl.sprint ? 1.18 : 1.0;

    if (throttle > 0) {
      boat.speed += spec.accel * throttle * boostMul * dt;
    } else if (throttle < 0) {
      boat.speed += spec.accel * 0.74 * throttle * dt;
    }

    boat.speed *= Math.exp(-spec.drag * (throttle === 0 ? 1.0 : 0.48) * dt);
    boat.speed = THREE.MathUtils.clamp(boat.speed, -spec.reverseSpeed, spec.maxSpeed * boostMul);

    const speedRatio = Math.min(1, Math.abs(boat.speed) / (spec.maxSpeed * 0.45));
    const flowFactor = 0.35 + 0.65 * speedRatio;
    const reverseSign = boat.speed < -0.5 ? -1 : 1;
    const targetYawRate = steer * spec.turnRate * flowFactor * reverseSign;
    boat.yawRate = THREE.MathUtils.lerp(boat.yawRate, targetYawRate, 1 - Math.exp(-6.8 * dt));
    boat.yaw = wrapAngle(boat.yaw + boat.yawRate * dt);

    const sinY = Math.sin(boat.yaw);
    const cosY = Math.cos(boat.yaw);
    bp.x += sinY * boat.speed * dt;
    bp.z += cosY * boat.speed * dt;

    const bb = this.city?.boundingBox;
    const minOceanX = Math.min(-1350, (bb ? bb.min.x : -950) - 350);
    const maxOceanX = Math.max(1150, (bb ? bb.max.x : 950) + 350);
    const minOceanZ = Math.min(-1350, (bb ? bb.min.z : -1100) - 350);
    const maxOceanZ = Math.max(1150, (bb ? bb.max.z : 950) + 350);
    bp.x = THREE.MathUtils.clamp(bp.x, minOceanX, maxOceanX);
    bp.z = THREE.MathUtils.clamp(bp.z, minOceanZ, maxOceanZ);

    if (this.oceanSystem) {
      this._resolveShorelineGrounding(boat);
    }

    // Capsule-like vessel-to-vessel separation without sudden velocity halt
    for (let i = 0; i < this.boats.length; i++) {
      const other = this.boats[i];
      if (other === boat) continue;
      const op = other.group.position;
      const dx = bp.x - op.x;
      const dz = bp.z - op.z;
      const minSep = boat.beamRadius + other.beamRadius + 1.1;
      const dSq = dx * dx + dz * dz;
      if (dSq > 1e-6 && dSq < minSep * minSep) {
        const d = Math.sqrt(dSq);
        const push = (minSep - d) / d;
        bp.x += dx * push * 0.55;
        bp.z += dz * push * 0.55;
        boat.speed *= 0.90;
      }
    }

    this._applyWavePose(dt, boat, throttle, boat.yawRate);

    hero.group.position.copy(bp);
    hero.group.position.y += spec.cameraOffsetY * 0.55;
    hero.facingYaw = boat.yaw;
  }

  /**
   * Single-pass combined shoreline boundary solver: probes 5 hull perimeter points zero-alloc,
   * pushes smoothly back into wet surf along summed shore normal, and preserves along-shore glide.
   */
  _resolveShorelineGrounding(boat) {
    const bp = boat.group.position;
    const sinY = Math.sin(boat.yaw);
    const cosY = Math.cos(boat.yaw);
    const minSafeDepth = boat.spec.safeDraft;
    const probeLen = Math.min(boat.halfLength * 0.85, 17.5);
    const probeBeam = Math.min(boat.halfWidth * 0.85, 3.4);

    let corrX = 0;
    let corrZ = 0;
    let maxPen = 0;

    for (let pi = 0; pi < 5; pi++) {
      let px, pz;
      if (pi === 0) {
        px = bp.x;
        pz = bp.z;
      } else if (pi === 1) {
        px = bp.x + sinY * probeLen;
        pz = bp.z + cosY * probeLen;
      } else if (pi === 2) {
        px = bp.x - sinY * probeLen * 0.75;
        pz = bp.z - cosY * probeLen * 0.75;
      } else if (pi === 3) {
        px = bp.x + cosY * probeBeam;
        pz = bp.z - sinY * probeBeam;
      } else {
        px = bp.x - cosY * probeBeam;
        pz = bp.z + sinY * probeBeam;
      }

      const isSea = this.oceanSystem.isExteriorSeaPoint(px, pz);
      const depth = isSea ? this.oceanSystem.getWaterDepth(px, pz) : 0;
      if (!isSea || depth < minSafeDepth) {
        const n = this.oceanSystem.getSeawardNormal(px, pz, this._tmpNormal);
        const pen = !isSea ? 0.75 : Math.min(0.60, (minSafeDepth - depth) * 1.65 + 0.06);
        corrX += n.dx * pen;
        corrZ += n.dz * pen;
        if (pen > maxPen) maxPen = pen;
      }
    }

    // Waterline bridge-pier / piling collision avoidance (leaves elevated bridge spans unobstructed overhead)
    const obstacleBVH = this.city?.obstacleBVH;
    if (obstacleBVH) {
      const probeY = (this.oceanSystem.seaLevel ?? 0.5) + 1.45;
      const hit = this._obstacleHit;
      const foreReach = Math.min(boat.halfLength + 0.85, 19.0);
      const sideReach = Math.min(boat.beamRadius + 0.75, 4.5);
      for (let ri = 0; ri < 4; ri++) {
        const dx = ri === 0 ? sinY : (ri === 1 ? -sinY : (ri === 2 ? cosY : -cosY));
        const dz = ri === 0 ? cosY : (ri === 1 ? -cosY : (ri === 2 ? -sinY : sinY));
        const reach = ri < 2 ? foreReach : sideReach;
        if (obstacleBVH.raycast(bp.x, probeY, bp.z, dx, 0, dz, 0, reach, hit)) {
          const pen = Math.min(0.85, reach - hit.distance + 0.08);
          corrX -= dx * pen;
          corrZ -= dz * pen;
          if (pen > maxPen) maxPen = pen;
        }
      }
    }

    if (maxPen <= 0) return;

    const corrLen = Math.hypot(corrX, corrZ);
    if (corrLen < 1e-5) return;

    const nx = corrX / corrLen;
    const nz = corrZ / corrLen;
    const step = Math.min(maxPen, corrLen);
    bp.x += nx * step;
    bp.z += nz * step;

    // Remove only the inward normal velocity so vessel slides along beaches instead of stalling
    const vx = sinY * boat.speed;
    const vz = cosY * boat.speed;
    const intoShore = vx * nx + vz * nz;
    if (intoShore < 0) {
      const tx = vx - nx * intoShore;
      const tz = vz - nz * intoShore;
      boat.speed = (tx * sinY + tz * cosY) * 0.92;
    }
  }

  _applyWavePose(dt, boat, throttle = 0, yawRate = 0) {
    if (!this.oceanSystem) return;
    const bp = boat.group.position;
    const sinY = Math.sin(boat.yaw);
    const cosY = Math.cos(boat.yaw);
    const sampleBow = Math.min(boat.halfLength * 0.72, 6.0);
    const sampleBeam = Math.min(boat.halfWidth * 0.75, 2.2);

    const hCenter = this.oceanSystem.getWaveHeight(bp.x, bp.z);
    const hBow = this.oceanSystem.getWaveHeight(bp.x + sinY * sampleBow, bp.z + cosY * sampleBow);
    const hStern = this.oceanSystem.getWaveHeight(bp.x - sinY * sampleBow, bp.z - cosY * sampleBow);
    const hPort = this.oceanSystem.getWaveHeight(bp.x + cosY * sampleBeam, bp.z - sinY * sampleBeam);
    const hStbd = this.oceanSystem.getWaveHeight(bp.x - cosY * sampleBeam, bp.z + sinY * sampleBeam);

    const targetY = (hCenter * 2 + hBow + hStern) * 0.25;
    const safeDt = Math.min(dt, 0.05);
    const smoothK = boat.isDriven ? 11.5 : 5.5;
    bp.y = THREE.MathUtils.lerp(bp.y, targetY, 1 - Math.exp(-smoothK * safeDt));

    const wavePitch = Math.atan2(hStern - hBow, sampleBow * 2);
    const waveRoll = Math.atan2(hPort - hStbd, sampleBeam * 2);
    const planingPitch = -throttle * boat.spec.pitchLift * (Math.abs(boat.speed) / Math.max(1, boat.spec.maxSpeed));
    const turnRoll = -yawRate * boat.spec.heelFactor;

    const rotAlpha = 1 - Math.exp(-7.5 * safeDt);
    boat.pitchAngle = THREE.MathUtils.lerp(boat.pitchAngle, wavePitch + planingPitch, rotAlpha);
    boat.rollAngle = THREE.MathUtils.lerp(boat.rollAngle, waveRoll + turnRoll, rotAlpha);

    boat.group.rotation.y = boat.yaw;
    boat.bodyPivot.rotation.set(boat.pitchAngle, 0, boat.rollAngle);
  }

  update(dt, input, hero, camera, blockBoardPrompt = false) {
    const state = this._state;
    state.inVehicle = false;
    state.promptLabel = '';
    state.customPrompt = '';
    state.vehicleLabel = '';
    state.speedKmh = 0;
    state.isBoat = false;
    this.nearestBoat = null;

    if (this.isSuspended || !hero || !this.oceanSystem) return state;

    this._updateCoastalAutoSpawn(dt, hero, Boolean(blockBoardPrompt));

    const hp = hero.getPosition();
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (b.isDriven) continue;

      if (b.arriving) {
        this._setBoatLod(b, false);
        b.arriveT += dt;
        const p = Math.min(1, b.arriveT / b.arriveDuration);
        const ease = 1 - Math.pow(1 - p, 3);
        b.group.position.x = THREE.MathUtils.lerp(b.arriveStartX, b.arriveTargetX, ease);
        b.group.position.z = THREE.MathUtils.lerp(b.arriveStartZ, b.arriveTargetZ, ease);
        b.yaw = lerpAngle(b.yaw, b.arriveTargetYaw, 1 - Math.exp(-5.0 * dt));
        this._applyWavePose(dt, b, (1 - p) * 0.55, 0);
        if (p >= 1) {
          b.arriving = false;
          b.yaw = b.arriveTargetYaw;
        }
        continue;
      }

      if (Math.abs(b.speed) > 0.05) {
        this._setBoatLod(b, false);
        b.speed *= Math.exp(-2.4 * dt);
        b.group.position.x += Math.sin(b.yaw) * b.speed * dt;
        b.group.position.z += Math.cos(b.yaw) * b.speed * dt;
        this._resolveShorelineGrounding(b);
      } else {
        b.speed = 0;
      }

      const bp = b.group.position;
      const distSq = (bp.x - hp.x) * (bp.x - hp.x) + (bp.z - hp.z) * (bp.z - hp.z);
      if (distSq > LOD_FAR_SQ && Math.abs(b.speed) < 0.05) {
        this._setBoatLod(b, true);
      } else if (distSq < LOD_NEAR_SQ) {
        this._setBoatLod(b, false);
      }

      if (!b.lodFar) {
        this._applyWavePose(dt, b, 0, 0);
      }
    }

    if (this.activeBoat) {
      if (input && input.consumeKeyPress('KeyE')) {
        this.exitActiveBoat(hero, camera);
        if (!this.carrierBoat?.lodFar) {
      this._syncCarrierDependencies();
    }
        return state;
      }

      this._updateDrivenBoat(dt, this.activeBoat, input, hero);
      if (!this.carrierBoat?.lodFar) {
      this._syncCarrierDependencies();
    }
      state.inVehicle = true;
      state.isBoat = true;
      state.vehicleLabel = this.activeBoat.spec.label;
      state.speedKmh = Math.round(Math.abs(this.activeBoat.speed) * 3.6);
      state.customPrompt = `${this.activeBoat.spec.label} &bull; ${state.speedKmh} km/h &bull; <kbd>W</kbd>/<kbd>S</kbd> Sail &bull; <kbd>E</kbd> Exit`;
      return state;
    }

    if (!this.carrierBoat?.lodFar) {
      this._syncCarrierDependencies();
    }
    if (!hero.inVehicle && !hero.isMoving && this.carrierBoat && !this.carrierBoat.lodFar) {
      const deckY = this.getCarrierDeckHeight(hp.x, hp.z, hp.y + 0.8);
      if (deckY !== null && Math.abs(hp.y - deckY) < 0.35) {
        hp.y = THREE.MathUtils.lerp(hp.y, deckY, 1 - Math.exp(-14 * dt));
      }
    }

    if (!blockBoardPrompt) {
      const candidate = this._findNearestBoardableBoat(hero);
      if (candidate) {
        this.nearestBoat = candidate;
        if (input && input.consumeKeyPress('KeyE')) {
          this._boardBoat(candidate, hero, camera);
          state.inVehicle = true;
          state.isBoat = true;
          state.vehicleLabel = candidate.spec.label;
          state.speedKmh = 0;
          state.customPrompt = `${candidate.spec.label} &bull; <kbd>W</kbd>/<kbd>S</kbd> Sail &bull; <kbd>E</kbd> Exit`;
          return state;
        }
        state.isBoat = true;
        state.promptLabel = candidate.spec.label;
        state.customPrompt = candidate.spec.isCarrier
          ? `<kbd>E</kbd> Sail ${candidate.spec.label}`
          : `<kbd>E</kbd> Board ${candidate.spec.label}`;
      }
    }

    return state;
  }

  _syncCarrierDependencies() {
    if (this._carrierSyncFn && this.carrierBoat) {
      this._carrierSyncFn(this.carrierBoat, this.sampleCarrierDeckBound);
    }
  }

  dispose() {
    const disposedGeos = new Set();
    const disposedMats = new Set();

    for (const tpl of this._templates.values()) {
      tpl.group.traverse((n) => {
        if (!n.isMesh) return;
        if (n.geometry && !disposedGeos.has(n.geometry)) {
          disposedGeos.add(n.geometry);
          n.geometry.dispose();
        }
        const mats = Array.isArray(n.material) ? n.material : [n.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        }
      });
    }

    for (let i = 0; i < this.boats.length; i++) {
      this.scene.remove(this.boats[i].group);
    }
    this.boats.length = 0;
    this._templates.clear();
    this.activeBoat = null;
    this.nearestBoat = null;
  }
}
