import * as THREE from 'three';
import { prepareCleanGeometry, mergeCleanGeometries } from '../systems/AssetLoader.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';
import { SpatialBVH } from '../systems/SpatialBVH.js';
import { resolveCircleVsBox, resolveBoxVsBox } from './City.js';

/**
 * CarManager
 * Extracts individual vehicle models from multi-car GLB packs,
 * scatters them organically across the city like an abandoned post-apocalyptic world,
 * aligns them to road slopes, freezes parked matrices for 60 FPS,
 * and allows the player to enter, drive, steer, and exit any vehicle.
 */
export class CarManager {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./City.js').City} city
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, city, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.oceanSystem = null;
    this.bikeManager = null;
    this.maxAnisotropy = maxAnisotropy;

    this.templates = []; // Extracted normalized car prototypes (25 total)
    this._matCache = new Map();
    this.carScaleFactor = 0.82; // Proportional scale-down to match city streets & 0.68m Hero
    this.cars = [];      // Placed world vehicle instances
    this.carGrid = new Map(); // O(1) spatial hash grid (16m cells) for fast collision & prompt lookup
    this.carCellSize = 16;
    this.carsGroup = new THREE.Group();
    this.carsGroup.name = 'CityCarsGroup';
    this.scene.add(this.carsGroup);
    this._renderCellSize = 64;
    this._renderCells = new Map();
    this._cellArray = [];
    this.activeCar = null;
    this.nearestCar = null;
    this.isSuspended = false;
    this.isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || window.innerWidth <= 900);
    this._lastLodPos = new THREE.Vector3(1e6, 0, 1e6);

    // Seeded deterministic PRNG (Mulberry32) so city car layout is reproducible
    this._seed = 20071214; // I Am Legend homage

    // Pre-allocated scratch vectors
    this._moveDelta = new THREE.Vector3();
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._up = new THREE.Vector3(0, 1, 0);
    this._slopeQuat = new THREE.Quaternion();
    this._yawQuat = new THREE.Quaternion();
    this._slopeNormal = new THREE.Vector3();
    this._vA = new THREE.Vector3();
    this._vB = new THREE.Vector3();
    this._collectVehiclePush = (p, outDelta) => {
      const car = this.activeCar;
      if (!car) return;
      this.resolveCarCollisions(p, 0, car, outDelta, car);
      if (this.bikeManager) this.bikeManager.resolveBikeCollisions(p, 0, null, outDelta, car);
    };
    this._clampOceanBounds = (p) => {
      if (this.oceanSystem?.mesh?.visible) this.oceanSystem.clampSwimmerBounds(p);
    };
    this._state = { inVehicle: false, promptLabel: null, customPrompt: '' };
  }

  setBikeManager(bikeManager) {
    this.bikeManager = bikeManager;
  }

  _rand() {
    let t = (this._seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  static async createAsync(scene, city, maxAnisotropy = 4, assets, yieldFn = null) {
    const mgr = new CarManager(scene, city, maxAnisotropy);
    await mgr.initAsync(assets, yieldFn);
    return mgr;
  }

  /**
   * Initialize all car templates from loaded GLTF packs and populate the city.
   * @param {Map<string, object>} assets
   */
  init(assets) {
    this._extractPacks(assets);
    this._scatterAcrossCitySync();
    this._matCache.clear();
  }

  async initAsync(assets, yieldFn = null) {
    const next = yieldFn || (() => Promise.resolve());
    const asphaltGltf = assets.get('cars_asphalt');
    const ladaGltf = assets.get('cars_lada');
    const passengerGltf = assets.get('cars_passenger');

    if (asphaltGltf) { this._extractAsphaltPack(asphaltGltf.scene); await next(); }
    if (ladaGltf) { this._extractLadaPack(ladaGltf.scene); await next(); }
    if (passengerGltf) { this._extractPassengerPack(passengerGltf.scene); await next(); }

    console.log(`[CarManager] Extracted ${this.templates.length} unique vehicle templates from 3 GLB packs.`);
    await this._scatterAcrossCityAsync(next);
    this._matCache.clear();
  }

  _extractPacks(assets) {
    const asphaltGltf = assets.get('cars_asphalt');
    const ladaGltf = assets.get('cars_lada');
    const passengerGltf = assets.get('cars_passenger');

    if (asphaltGltf) this._extractAsphaltPack(asphaltGltf.scene);
    if (ladaGltf) this._extractLadaPack(ladaGltf.scene);
    if (passengerGltf) this._extractPassengerPack(passengerGltf.scene);

    console.log(`[CarManager] Extracted ${this.templates.length} unique vehicle templates from 3 GLB packs.`);
  }

  /**
   * Find RootNode inside Sketchfab-style GLTF hierarchy.
   */
  _findRootNode(scene) {
    return scene.getObjectByName('RootNode') || scene;
  }

  /**
   * Extract all 11 vehicles from asphalt_8_generic_traffic_cars.glb.
   */
  _extractAsphaltPack(scene) {
    scene.updateMatrixWorld(true);
    const rootNode = this._findRootNode(scene);

    const nameMap = {
      traffic_car1_nonwreck: { width: 0.86, speed: 9.8 },
      traffic_economy_nonwreck: { width: 0.84, speed: 9.2 },
      traffic_generictaxi_nonwreck: { width: 0.86, speed: 9.6 },
      traffic_police_nonwreck: { width: 0.88, speed: 10.6 },
      traffic_suv_nonwreck: { width: 0.90, speed: 9.4 },
      traffic_pickup_nonwreck: { width: 0.92, speed: 9.2 },
      traffic_pickup2_nonwreck: { width: 0.95, speed: 8.8 },
      traffic_limo_nonwreck: { width: 0.92, speed: 8.2 },
      traffic_big_truck_nonwreck: { width: 1.00, speed: 7.4 },
      traffic_truck_nonwreck: { width: 0.98, speed: 7.6 },
      traffic_bus_nonwreck: { width: 1.06, speed: 6.8 }
    };

    for (const child of rootNode.children) {
      if (!child.name.startsWith('traffic_')) continue;
      const meta = nameMap[child.name] || { width: 0.88, speed: 9.0 };

      // Build clean container preserving world orientation of extracted car
      const wrapper = new THREE.Group();
      wrapper.name = child.name;
      wrapper.add(child.clone(true));

      // Hide oversized opaque headlight/position glow planes exported in Asphalt 8 GLB
      const toRemove = [];
      wrapper.traverse((n) => {
        const lower = n.name.toLowerCase();
        if (lower.includes('lights_headlights') || lower.includes('lights_position')) {
          toRemove.push(n);
        }
      });
      toRemove.forEach((n) => n.parent?.remove(n));

      const template = this._normalizeCarTemplate({
        id: child.name,
        rawGroup: wrapper,
        targetWidth: meta.width,
        topSpeed: meta.speed,
        rotateY: 0, // Asphalt 8 already faces +Z
        wheelMatcher: (name) => {
          const l = name.toLowerCase();
          if (l.includes('wheel_axis_f') || l.includes('wheelspairbf')) return 'front';
          if (l.includes('wheel_axis_b') || l.includes('wheel_axis_m') || l.includes('wheelspairb0')) return 'rear';
          return null;
        }
      });

      if (template) this.templates.push(template);
    }
  }

  /**
   * Extract all 4 Lada vehicles from lada_zhiguli_riva.glb (grouped by numeric suffix).
   */
  _extractLadaPack(scene) {
    scene.updateMatrixWorld(true);
    const rootNode = this._findRootNode(scene);

    const variants = [
      { suffix: '05', speed: 9.2 },
      { suffix: '04', speed: 8.8 },
      { suffix: '07', speed: 9.4 },
      { suffix: '2345', speed: 8.6 }
    ];

    for (const v of variants) {
      const wrapper = new THREE.Group();
      wrapper.name = `lada_${v.suffix}`;

      for (const child of rootNode.children) {
        if (child.name.endsWith(v.suffix)) {
          wrapper.add(child.clone(true));
        }
      }

      if (wrapper.children.length === 0) continue;

      const template = this._normalizeCarTemplate({
        id: `lada_${v.suffix}`,
        rawGroup: wrapper,
        targetWidth: 0.84,
        topSpeed: v.speed,
        rotateY: Math.PI, // Lada faces -Z -> rotate 180 deg to +Z
        wheelMatcher: (name) => {
          if (name.startsWith('wheel_FL') || name.startsWith('wheel_FR')) return 'front_steer';
          if (name.startsWith('wheel_RL') || name.startsWith('wheel_RR')) return 'rear';
          return null;
        }
      });

      if (template) this.templates.push(template);
    }
  }

  /**
   * Extract all 10 vehicles from generic_passenger_car_pack.glb.
   */
  _extractPassengerPack(scene) {
    scene.updateMatrixWorld(true);
    const rootNode = scene.getObjectByName('PassengerCarPack') || scene;

    const carSpecs = {
      car_compact: { width: 0.82, speed: 9.6 },
      car_coupe: { width: 0.86, speed: 10.8 },
      car_hatchback: { width: 0.84, speed: 9.8 },
      car_minivan: { width: 0.89, speed: 8.6 },
      car_offroad: { width: 0.91, speed: 9.4 },
      car_pickup: { width: 0.93, speed: 9.0 },
      car_sedan: { width: 0.86, speed: 10.2 },
      car_sport: { width: 0.88, speed: 12.2 },
      car_suv: { width: 0.92, speed: 9.4 },
      car_wagon: { width: 0.87, speed: 9.6 }
    };

    const wheelMatcher = (name) => {
      if (name.endsWith('_wheel_FL') || name.endsWith('_wheel_FR')) return 'front_steer';
      if (name.endsWith('_wheel_RL') || name.endsWith('_wheel_RR')) return 'rear';
      return null;
    };

    for (const child of rootNode.children) {
      const meta = carSpecs[child.name];
      if (!meta) continue;

      const wrapper = new THREE.Group();
      wrapper.name = child.name;
      wrapper.add(child.clone(true));

      const template = this._normalizeCarTemplate({
        id: child.name,
        rawGroup: wrapper,
        targetWidth: meta.width,
        topSpeed: meta.speed,
        rotateY: 0,
        wheelMatcher
      });

      if (template) {
        template.isRare = true;
        this.templates.push(template);
      }
    }
  }

  /**
   * Normalize a car prototype:
   * - Center X/Z at (0, 0) and rest bottom minY at Y = 0
   * - Rotate to face +Z forward
   * - Scale to realistic city-matched targetWidth
   * - Wrap wheel nodes in centered spin & steer pivots
   * - Configure optimized shadow casting & anisotropic textures
   */
  _normalizeCarTemplate({ id, rawGroup, targetWidth, topSpeed, rotateY, wheelMatcher }) {
    const rotHolder = new THREE.Group();
    if (rotateY !== 0) rawGroup.rotation.y = rotateY;
    rotHolder.add(rawGroup);
    rotHolder.updateMatrixWorld(true);

    const rawBox = new THREE.Box3().setFromObject(rotHolder);
    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    rawBox.getSize(rawSize);
    rawBox.getCenter(rawCenter);

    if (rawSize.x <= 0 || rawSize.y <= 0 || rawSize.z <= 0) return null;

    const scale = (targetWidth * this.carScaleFactor) / rawSize.x;

    // Reset rawGroup and shift rotHolder once in scaled root space so center XZ = (0,0) and minY = 0
    rawGroup.position.set(0, 0, 0);
    rotHolder.scale.setScalar(scale);
    rotHolder.position.set(-rawCenter.x * scale, -rawBox.min.y * scale, -rawCenter.z * scale);

    const root = new THREE.Group();
    root.name = `CarTemplate_${id}`;
    root.add(rotHolder);
    root.updateMatrixWorld(true);

    // Collect wheel nodes & merge static non-wheel meshes by material to slash draw calls
    const wheelTargets = [];
    const wheelNodeSet = new Set();
    root.traverse((node) => {
      if (wheelMatcher) {
        const kind = wheelMatcher(node.name);
        if (kind) {
          wheelTargets.push({ node, kind });
          node.traverse((sub) => wheelNodeSet.add(sub));
        }
      }
    });

    // Group non-wheel static meshes by material UUID for batch merging
    const staticGroups = new Map();
    const staticMeshesToRemove = [];
    root.traverse((node) => {
      if (!node.isMesh || wheelNodeSet.has(node)) return;
      if (Array.isArray(node.material) || !node.geometry) return;

      const lower = node.name.toLowerCase();
      const matKind = (lower.includes('glass') || lower.includes('window'))
        ? 'glass'
        : lower.includes('optics')
          ? 'optics'
          : 'body';
      const mat = this._upgradeMat(node.material, matKind);
      node.material = mat;

      let bucket = staticGroups.get(mat.uuid);
      if (!bucket) {
        bucket = { material: mat, geos: [], isBodyShadow: false };
        staticGroups.set(mat.uuid, bucket);
      }

      if (lower.includes('paint') || lower.includes('chassis') || lower.includes('body') || lower.includes('material01')) {
        bucket.isBodyShadow = true;
      }

      bucket.geos.push(prepareCleanGeometry(node.geometry, node.matrixWorld));
      staticMeshesToRemove.push(node);
    });

    // Sprung chassis container so body rolls, squats, and dives independently of road-planted wheels
    const bodyPivot = new THREE.Group();
    bodyPivot.name = '__chassisPivot';
    root.add(bodyPivot);

    // Replace individual static sub-meshes with merged material batches
    if (staticGroups.size > 0 && staticMeshesToRemove.length > staticGroups.size) {
      for (const m of staticMeshesToRemove) {
        m.parent?.remove(m);
      }
      for (const bucket of staticGroups.values()) {
        const merged = mergeCleanGeometries(bucket.geos);
        if (merged) {
          const batchMesh = new THREE.Mesh(merged, bucket.material);
          batchMesh.castShadow = bucket.isBodyShadow;
          batchMesh.receiveShadow = true;
          bodyPivot.add(batchMesh);
        }
      }
    } else {
      // Single-mesh car (e.g. low-poly): attach to sprung chassis cleanly
      for (const m of staticMeshesToRemove) {
        m.castShadow = true;
        m.receiveShadow = true;
        bodyPivot.attach(m);
      }
    }

    // Configure wheel meshes (no wheel castShadow overhead; merge multi-part sub-meshes per wheel)
    let wheelRadius = 0.16;
    const wBox = new THREE.Box3();
    const wCenter = new THREE.Vector3();
    const wSize = new THREE.Vector3();
    const invWheelMat = new THREE.Matrix4();
    const relWheelMat = new THREE.Matrix4();
    for (const wt of wheelTargets) {
      wBox.setFromObject(wt.node);
      wBox.getCenter(wCenter);
      wBox.getSize(wSize);
      wheelRadius = Math.max(0.12, wSize.y * 0.5);

      const steerPivot = new THREE.Group();
      steerPivot.name = wt.kind === 'front_steer' ? '__steerWheel' : '__fixedAxle';
      steerPivot.position.copy(wCenter);

      const spinPivot = new THREE.Group();
      spinPivot.name = '__spinWheel';
      steerPivot.add(spinPivot);
      root.add(steerPivot);
      spinPivot.updateMatrixWorld(true);
      invWheelMat.copy(spinPivot.matrixWorld).invert();

      const wheelBuckets = new Map();
      let wheelPartCount = 0;
      wt.node.traverse((sub) => {
        if (!sub.isMesh) return;
        sub.castShadow = false;
        sub.receiveShadow = !this.isMobile;
        if (Array.isArray(sub.material) || !sub.geometry) return;
        wheelPartCount++;
        const wMat = this._upgradeMat(sub.material, 'wheel');
        sub.material = wMat;
        let b = wheelBuckets.get(wMat.uuid);
        if (!b) wheelBuckets.set(wMat.uuid, (b = { material: wMat, geos: [] }));
        relWheelMat.multiplyMatrices(invWheelMat, sub.matrixWorld);
        b.geos.push(prepareCleanGeometry(sub.geometry, relWheelMat));
      });

      if (wheelPartCount > wheelBuckets.size && wheelBuckets.size > 0) {
        wt.node.parent?.remove(wt.node);
        for (const b of wheelBuckets.values()) {
          const merged = mergeCleanGeometries(b.geos);
          if (merged) {
            const m = new THREE.Mesh(merged, b.material);
            m.castShadow = false;
            m.receiveShadow = !this.isMobile;
            spinPivot.add(m);
          }
        }
      } else {
        for (const b of wheelBuckets.values()) {
          for (const g of b.geos) g.dispose();
        }
        spinPivot.attach(wt.node);
      }
    }

    root.updateMatrixWorld(true);
    const finalBox = new THREE.Box3().setFromObject(root);
    const finalSize = new THREE.Vector3();
    finalBox.getSize(finalSize);

    // Add soft under-chassis contact shadow so every parked car feels heavy on the road
    const contactShadow = createContactShadowMesh(finalSize.x * 1.18, finalSize.z * 1.06, 0.86);
    contactShadow.name = '__contactShadow';
    root.add(contactShadow);

    return {
      id,
      templateGroup: root,
      width: finalSize.x,
      height: finalSize.y,
      length: finalSize.z,
      halfWidth: finalSize.x * 0.5,
      halfLength: finalSize.z * 0.5,
      radius: Math.max(finalSize.x, finalSize.z) * 0.44,
      wheelRadius,
      topSpeed,
      accel: topSpeed * 0.9
    };
  }

  /**
   * Upgrade loaded glTF car materials to sharp automotive MeshPhysicalMaterial
   * (crisp mirror wax clearcoat, deep saturated paint, reflective jet-black glass & optics).
   */
  _upgradeMat(srcMat, kind) {
    if (!srcMat) return srcMat;
    const key = `${srcMat.uuid}_${kind}`;
    const cached = this._matCache.get(key);
    if (cached) return cached;

    if (srcMat.map && srcMat.map.anisotropy < this.maxAnisotropy) srcMat.map.anisotropy = this.maxAnisotropy;
    if (srcMat.roughnessMap && srcMat.roughnessMap.anisotropy < this.maxAnisotropy) srcMat.roughnessMap.anisotropy = this.maxAnisotropy;

    if (kind === 'wheel') {
      srcMat.envMapIntensity = srcMat.roughnessMap ? 1.85 : 1.25;
      if (!srcMat.roughnessMap && typeof srcMat.roughness === 'number') srcMat.roughness = Math.min(srcMat.roughness, 0.55);
      this._matCache.set(key, srcMat);
      return srcMat;
    }

    const isGlass = kind === 'glass';
    const isOptics = kind === 'optics';
    const std = new THREE.MeshStandardMaterial({
      name: srcMat.name,
      color: isGlass ? new THREE.Color(0x03060b) : (srcMat.color ? srcMat.color.clone() : new THREE.Color(1, 1, 1)),
      map: isGlass ? null : (srcMat.map || null),
      normalMap: srcMat.normalMap || null,
      roughnessMap: isGlass || isOptics ? null : (srcMat.roughnessMap || null),
      metalnessMap: isGlass || isOptics ? null : (srcMat.metalnessMap || null),
      emissive: isOptics ? new THREE.Color(0xffe6c8) : (srcMat.emissive ? srcMat.emissive.clone() : new THREE.Color(0, 0, 0)),
      emissiveMap: isOptics ? (srcMat.map || null) : (srcMat.emissiveMap || null),
      emissiveIntensity: isOptics ? 0.28 : (srcMat.emissiveIntensity ?? 1),
      side: srcMat.side ?? THREE.FrontSide,
      transparent: isGlass || Boolean(srcMat.transparent),
      opacity: isGlass ? Math.max(srcMat.opacity ?? 0.82, 0.84) : (srcMat.opacity ?? 1),
      metalness: isGlass ? 0.30 : isOptics ? 0.22 : (srcMat.metalnessMap ? 0.88 : Math.max(srcMat.metalness ?? 0.24, 0.28)),
      roughness: isGlass ? 0.06 : isOptics ? 0.08 : (srcMat.roughnessMap ? 0.48 : 0.16),
      envMapIntensity: isGlass ? 2.2 : isOptics ? 1.9 : 1.55
    });
    if (srcMat.normalScale) std.normalScale.copy(srcMat.normalScale);

    this._matCache.set(key, std);
    return std;
  }

  /**
   * Procedurally scatter abandoned vehicles across city streets & parking lots
   * (inspired by I Am Legend), plus curated foreground avenue cars ahead of spawn.
   */
  _scatterAcrossCitySync() {
    const ctx = this._prepareScatterCandidates();
    if (!ctx) return;
    this._finishScatterFromCasa(ctx.heroSpawn, ctx.placements, ctx.coreCandidates, ctx.outerCandidates, ctx.indSparse, ctx.persianSparse, ctx.casaInner, ctx.casaEdge, ctx.casaBeach);
  }

  async _scatterAcrossCityAsync(yieldFn) {
    const ctx = await this._prepareScatterCandidatesAsync(yieldFn);
    if (!ctx) return;
    await this._finishScatterFromCasaAsync(ctx.heroSpawn, ctx.placements, ctx.coreCandidates, ctx.outerCandidates, ctx.indSparse, ctx.persianSparse, ctx.casaInner, ctx.casaEdge, ctx.casaBeach, yieldFn);
  }

  _prepareScatterCandidates() {
    return this._runScatterPrep(null);
  }

  _prepareScatterCandidatesAsync(yieldFn) {
    return this._runScatterPrep(yieldFn);
  }

  _runScatterPrep(yieldFn) {
    if (this.templates.length === 0) return null;

    const placements = [];
    const heroSpawn = this.city.getStreetSpawnPoint();

    // 1. Curated sparse cars on Safe House road so the home street stays clean & easy to navigate
    const curatedSpots = [
      { x: -13.0, z: 3.45, yawJitter: -0.14 },
      { x: -32.0, z: 4.15, yawJitter: 0.16 },
      { x: -53.0, z: 3.55, yawJitter: -0.18 },
      { x: 14.0, z: 3.65, yawJitter: 0.14 }
    ];

    for (const s of curatedSpots) {
      const groundY = this.city.getGroundHeight(s.x, s.z, 80);
      if (groundY !== null && this._isSpotClear(s.x, groundY, s.z, 0.85)) {
        const baseYaw = this._rand() > 0.3 ? -Math.PI / 2 : Math.PI / 2;
        placements.push({ x: s.x, y: groundY, z: s.z, yaw: baseYaw + s.yawJitter });
      }
    }

    // 2. Two-tier city scatter: pack dense abandoned traffic downtown first, then sprinkle outer highways/coast
    const bounds = this.city.boundingBox;
    const minX = bounds.min.x + 10;
    const maxX = bounds.max.x - 10;
    const minZ = bounds.min.z + 10;
    const maxZ = bounds.max.z - 10;
    const coreBox = { minX: Math.max(minX, -220), maxX: Math.min(maxX, 220), minZ: Math.max(minZ, -300), maxZ: Math.min(maxZ, 200) };

    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(this._rand() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    };

    const collectTier = (x0, x1, z0, z1, step, excludeCore) => {
      const list = [];
      for (let gx = x0; gx <= x1; gx += step) {
        for (let gz = z0; gz <= z1; gz += step) {
          const x = gx + (this._rand() - 0.5) * 4.5;
          const z = gz + (this._rand() - 0.5) * 4.5;
          if (excludeCore && x >= coreBox.minX && x <= coreBox.maxX && z >= coreBox.minZ && z <= coreBox.maxZ) continue;
          const dxHero = x - heroSpawn.x;
          const dzHero = z - heroSpawn.z;
          if (dxHero * dxHero + dzHero * dzHero < 20) continue;
          if (x >= -65 && x <= 26 && Math.abs(z - heroSpawn.z) < 11) continue;
          if (this.city.isIslandPoint?.(x, z)) continue;
          if (this.city.isExpansionPoint?.(x, z)) continue;
          if (x >= 218 && x <= 468 && z >= 475 && z <= 645) continue;
          const groundY = this.city.getGroundHeight(x, z, 80);
          if (groundY !== null && this._isSpotClear(x, groundY, z, 0.90)) {
            list.push({ x, y: groundY, z });
          }
        }
      }
      shuffle(list);
      return list;
    };

    const collectSparseExpansion = (zoneKey, maxPick) => {
      const out = [];
      for (let gx = minX; gx <= maxX && out.length < maxPick * 3; gx += 28) {
        for (let gz = minZ; gz <= maxZ && out.length < maxPick * 3; gz += 28) {
          const x = gx + (this._rand() - 0.5) * 8;
          const z = gz + (this._rand() - 0.5) * 8;
          if (this.city.getExpansionZone?.(x, z) !== zoneKey) continue;
          const gy = this.city.getGroundHeight(x, z, 80);
          if (gy !== null && gy >= 0.72 && this._isSpotClear(x, gy, z, 1.05)) {
            out.push({ x, y: gy, z });
          }
        }
      }
      shuffle(out);
      return out.slice(0, maxPick);
    };

    const casaStreetMeshes = (this.city._groundMeshes || []).filter((m) => m?.userData?.isCasaStreet);
    const casaRoadBVH = casaStreetMeshes.length ? new SpatialBVH(casaStreetMeshes) : null;
    const isOrientedSpotClear = (x, gy, z, yaw, padW, padL, roadPadW, roadPadL) => {
      const bvh = this.city.obstacleBVH;
      if (bvh && bvh.raycast(x, 80, z, 0, -1, 0, 0, 80 - (gy + 0.12), this._hit)) return false;

      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);

      if (bvh) {
        const diagDist = Math.hypot(padW, padL);
        const testRay = (vx, vz, dist) => {
          const nx = vx / dist;
          const nz = vz / dist;
          return bvh.raycast(x, gy + 0.35, z, nx, 0, nz, 0, dist, this._hit) ||
                 bvh.raycast(x, gy + 0.80, z, nx, 0, nz, 0, dist, this._hit);
        };
        if (
          testRay(sinY, cosY, padL) || testRay(-sinY, -cosY, padL) ||
          testRay(cosY, -sinY, padW) || testRay(-cosY, sinY, padW) ||
          testRay(cosY * padW + sinY * padL, -sinY * padW + cosY * padL, diagDist) ||
          testRay(-cosY * padW + sinY * padL, sinY * padW + cosY * padL, diagDist) ||
          testRay(cosY * padW - sinY * padL, -sinY * padW - cosY * padL, diagDist) ||
          testRay(-cosY * padW - sinY * padL, sinY * padW - cosY * padL, diagDist)
        ) return false;
      }

      if (casaRoadBVH) {
        for (let sx = -1; sx <= 1; sx++) {
          for (let sz = -1; sz <= 1; sz++) {
            const rx = x + cosY * roadPadW * sx + sinY * roadPadL * sz;
            const rz = z - sinY * roadPadW * sx + cosY * roadPadL * sz;
            if (casaRoadBVH.raycast(rx, gy + 5.0, rz, 0, -1, 0, 0, 9.0, this._hit)) return false;
          }
        }
      }

      for (const sx of [-0.40, 0.40]) {
        for (const sz of [-1.05, 1.05]) {
          const px = x + cosY * sx + sinY * sz;
          const pz = z - sinY * sx + cosY * sz;
          const h = this.city.getGroundHeight(px, pz, gy + 1.5);
          if (h === null || h < 0.82 || Math.abs(h - gy) > 0.16) return false;
        }
      }
      return true;
    };

    const casaMinX = Math.max(minX, -1380);
    const casaMaxX = Math.min(maxX, -40);
    const casaMinZ = Math.max(minZ, -1440);
    const casaMaxZ = Math.min(maxZ, 140);
    const bvh = this.city.obstacleBVH;
    const casaYawA = -0.45;
    const casaYawB = casaYawA + Math.PI * 0.5;
    const scanCasaRow = (gx, casaInner, casaEdge, casaBeach) => {
      for (let gz = casaMinZ; gz <= casaMaxZ; gz += 3.0) {
        const x = gx + (this._rand() - 0.5) * 2.2;
        const z = gz + (this._rand() - 0.5) * 2.2;
        if (this.city.getExpansionZone?.(x, z) !== 'casa') continue;
        const gy = this.city.getGroundHeight(x, z, 40);
        if (gy === null || gy < 0.88 || gy > 1.95) continue;

        const dSouth = (x + 660.5) * (x + 660.5) + (z + 3.5) * (z + 3.5);
        const dNorth = (x + 305.75) * (x + 305.75) + (z + 631.85) * (z + 631.85);
        if (dSouth < 28 * 28 || dNorth < 28 * 28) continue;

        let nearWalls = 0;
        if (bvh) {
          const py = gy + 0.6;
          if (bvh.raycast(x, py, z, 1, 0, 0, 0, 20, this._hit)) nearWalls++;
          if (bvh.raycast(x, py, z, -1, 0, 0, 0, 20, this._hit)) nearWalls++;
          if (bvh.raycast(x, py, z, 0, 0, 1, 0, 20, this._hit)) nearWalls++;
          if (bvh.raycast(x, py, z, 0, 0, -1, 0, 20, this._hit)) nearWalls++;
        }

        const clrA = this._probeAxisClearance(x, gy, z, Math.sin(casaYawA), Math.cos(casaYawA));
        const clrB = this._probeAxisClearance(x, gy, z, Math.sin(casaYawB), Math.cos(casaYawB));
        const bestYaw = (clrA >= clrB ? casaYawA : casaYawB) + (this._rand() > 0.5 ? Math.PI : 0);
        const altYaw = (clrA >= clrB ? casaYawB : casaYawA) + (this._rand() > 0.5 ? Math.PI : 0);

        let pickedYaw = null;
        let isWide = false;
        if (isOrientedSpotClear(x, gy, z, bestYaw, 1.30, 2.05, 1.40, 2.15)) {
          pickedYaw = bestYaw;
          isWide = true;
        } else if (isOrientedSpotClear(x, gy, z, bestYaw, 0.72, 1.32, 0.82, 1.42)) {
          pickedYaw = bestYaw;
        } else if (isOrientedSpotClear(x, gy, z, altYaw, 0.72, 1.32, 0.82, 1.42)) {
          pickedYaw = altYaw;
        }
        if (pickedYaw === null) continue;

        const spot = { x, y: gy, z, fixedYaw: pickedYaw + (this._rand() - 0.5) * 0.22, compactOnly: !isWide };
        if (nearWalls >= 2) casaInner.push(spot);
        else if (nearWalls === 1) casaEdge.push(spot);
        else casaBeach.push(spot);
      }
    };

    if (!yieldFn) {
      const coreCandidates = collectTier(coreBox.minX, coreBox.maxX, coreBox.minZ, coreBox.maxZ, 5.8, false);
      const outerCandidates = collectTier(minX, maxX, minZ, maxZ, 9.0, true);
      const indSparse = collectSparseExpansion('industrial', 2);
      const persianSparse = collectSparseExpansion('persian', 2);
      const casaInner = [], casaEdge = [], casaBeach = [];
      for (let gx = casaMinX; gx <= casaMaxX; gx += 3.0) scanCasaRow(gx, casaInner, casaEdge, casaBeach);
      shuffle(casaInner); shuffle(casaEdge); shuffle(casaBeach);
      if (casaRoadBVH) casaRoadBVH.dispose();
      return { heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach };
    }

    return (async () => {
      const coreCandidates = collectTier(coreBox.minX, coreBox.maxX, coreBox.minZ, coreBox.maxZ, 5.8, false);
      await yieldFn();
      const outerCandidates = collectTier(minX, maxX, minZ, maxZ, 9.0, true);
      await yieldFn();
      const indSparse = collectSparseExpansion('industrial', 2);
      const persianSparse = collectSparseExpansion('persian', 2);
      const casaInner = [], casaEdge = [], casaBeach = [];
      let lastYield = performance.now();
      for (let gx = casaMinX; gx <= casaMaxX; gx += 3.0) {
        scanCasaRow(gx, casaInner, casaEdge, casaBeach);
        if (performance.now() - lastYield >= 6) {
          await yieldFn();
          lastYield = performance.now();
        }
      }
      shuffle(casaInner); shuffle(casaEdge); shuffle(casaBeach);
      if (casaRoadBVH) casaRoadBVH.dispose();
      return { heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach };
    })();
  }

  _finishScatterFromCasa(heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach) {
    return this._runScatterFinish(heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach, null);
  }

  _finishScatterFromCasaAsync(heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach, yieldFn) {
    return this._runScatterFinish(heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach, yieldFn);
  }

  _runScatterFinish(heroSpawn, placements, coreCandidates, outerCandidates, indSparse, persianSparse, casaInner, casaEdge, casaBeach, yieldFn) {
    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(this._rand() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    };
    const maxTotalCars = this.isMobile ? 680 : 960;
    const coreQuota = this.isMobile ? 480 : 660;
    const occGrid = new Map();
    const occCell = 6;
    const occKey = (x, z) => this._cellKey(Math.floor(x / occCell), Math.floor(z / occCell));

    for (let i = 0; i < placements.length; i++) {
      const k = occKey(placements[i].x, placements[i].z);
      let b = occGrid.get(k);
      if (!b) occGrid.set(k, (b = []));
      b.push(placements[i]);
    }

    const placeCandidates = (candidates, limit, minSpacingSq) => {
      for (let c = 0; c < candidates.length && placements.length < limit; c++) {
        const cand = candidates[c];
        const cx = Math.floor(cand.x / occCell);
        const cz = Math.floor(cand.z / occCell);
        let tooClose = false;

        for (let ox = -1; ox <= 1 && !tooClose; ox++) {
          for (let oz = -1; oz <= 1 && !tooClose; oz++) {
            const bucket = occGrid.get(this._cellKey(cx + ox, cz + oz));
            if (!bucket) continue;
            for (let i = 0; i < bucket.length; i++) {
              const p = bucket[i];
              const dx = cand.x - p.x;
              const dz = cand.z - p.z;
              if (dx * dx + dz * dz < minSpacingSq) { tooClose = true; break; }
            }
          }
        }
        if (tooClose) continue;

        let yaw;
        if (Number.isFinite(cand.fixedYaw)) {
          yaw = cand.fixedYaw;
        } else {
          const ewClear = this._probeAxisClearance(cand.x, cand.y, cand.z, 1, 0);
          const nsClear = this._probeAxisClearance(cand.x, cand.y, cand.z, 0, 1);
          let baseYaw = ewClear >= nsClear ? Math.PI / 2 : 0;
          if (this._rand() > 0.5) baseYaw += Math.PI;
          yaw = baseYaw + (this._rand() - 0.5) * 1.05;
        }

        const entry = {
          x: cand.x,
          y: cand.y,
          z: cand.z,
          yaw,
          compactOnly: Boolean(cand.compactOnly)
        };
        placements.push(entry);

        const k = occKey(entry.x, entry.z);
        let b = occGrid.get(k);
        if (!b) occGrid.set(k, (b = []));
        b.push(entry);
      }
    };

    placeCandidates(coreCandidates, coreQuota, 3.85 * 3.85);
    placeCandidates(outerCandidates, maxTotalCars, 4.6 * 4.6);
    placeCandidates(coreCandidates, maxTotalCars, 3.85 * 3.85);
    placeCandidates(indSparse, maxTotalCars + 2, 34 * 34);
    placeCandidates(persianSparse, maxTotalCars + 4, 34 * 34);
    placeCandidates(casaInner, placements.length + (this.isMobile ? 200 : 340), 4.4 * 4.4);
    placeCandidates(casaEdge, placements.length + (this.isMobile ? 28 : 45), 13 * 13);
    placeCandidates(casaBeach, placements.length + (this.isMobile ? 14 : 22), 26 * 26);

    const order = [];
    const commonOrder = [];
    for (let idx = 0; idx < this.templates.length; idx++) {
      const tpl = this.templates[idx];
      const copies = tpl.isRare ? 1 : 4;
      for (let k = 0; k < copies; k++) order.push(idx);
      if (!tpl.isRare) commonOrder.push(idx);
    }
    shuffle(order);
    shuffle(commonOrder);
    const compactOrder = order.filter((idx) => this.templates[idx].length <= 2.40);
    const compactPool = compactOrder.length ? compactOrder : order;
    const commonPool = commonOrder.length ? commonOrder : order;
    const starterAvoidSq = 28 * 28;

    const spawnAt = (i) => {
      const spot = placements[i];
      const dxH = spot.x - heroSpawn.x;
      const dzH = spot.z - heroSpawn.z;
      const nearSpawn = dxH * dxH + dzH * dzH < starterAvoidSq;
      const pool = nearSpawn ? commonPool : (spot.compactOnly ? compactPool : order);
      const tpl = this.templates[pool[i % pool.length]];
      let yaw = spot.yaw;
      if (tpl.length > 2.8) {
        const base = Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
        yaw = base + THREE.MathUtils.clamp(yaw - base, -0.14, 0.14);
      }
      this._spawnCarInstance(tpl, spot.x, spot.y, spot.z, yaw);
    };

    if (!yieldFn) {
      for (let i = 0; i < placements.length; i++) spawnAt(i);
      console.log(`[CarManager] Scattered ${this.cars.length} abandoned drivable cars across city streets.`);
      return;
    }

    return (async () => {
      let lastYield = performance.now();
      for (let i = 0; i < placements.length; i++) {
        spawnAt(i);
        if ((i & 31) === 31 && performance.now() - lastYield >= 6) {
          await yieldFn();
          lastYield = performance.now();
        }
      }
      console.log(`[CarManager] Scattered ${this.cars.length} abandoned drivable cars across city streets.`);
    })();
  }

  /**
   * Ensure spot has no building overhang above and no wall intersecting car footprint.
   */
  _isSpotClear(x, groundY, z, wallMargin) {
    if (!this.city.obstacleBVH) return true;

    // 1. Reject if under a building roof / indoor floor
    const roofTop = 80;
    if (this.city.obstacleBVH.raycast(x, roofTop, z, 0, -1, 0, 0, roofTop - (groundY + 0.12), this._hit)) {
      return false;
    }

    // 2. Reject if too close to walls in 4 cardinal directions at bumper height
    const py = groundY + 0.35;
    if (this.city.obstacleBVH.raycast(x, py, z, 1, 0, 0, 0, wallMargin, this._hit)) return false;
    if (this.city.obstacleBVH.raycast(x, py, z, -1, 0, 0, 0, wallMargin, this._hit)) return false;
    if (this.city.obstacleBVH.raycast(x, py, z, 0, 0, 1, 0, wallMargin, this._hit)) return false;
    if (this.city.obstacleBVH.raycast(x, py, z, 0, 0, -1, 0, wallMargin, this._hit)) return false;

    return true;
  }

  _probeAxisClearance(x, groundY, z, dx, dz) {
    if (!this.city.obstacleBVH) return 10;
    const py = groundY + 0.35;
    const d1 = this.city.obstacleBVH.raycast(x, py, z, dx, 0, dz, 0, 14, this._hit)
      ? this._hit.distance
      : 14;
    const d2 = this.city.obstacleBVH.raycast(x, py, z, -dx, 0, -dz, 0, 14, this._hit)
      ? this._hit.distance
      : 14;
    return d1 + d2;
  }

  /**
   * Instantiate a cloned car (sharing geometries & materials) and freeze its parked matrix.
   */
  _spawnCarInstance(tpl, x, y, z, yaw) {
    const group = tpl.templateGroup.clone(true);
    group.position.set(x, y, z);

    // Collect spin, steer, chassis, shadow, and contact-shadow references once on spawn
    const spinPivots = [];
    const steerPivots = [];
    const shadowMeshes = [];
    let chassisPivot = null;
    let contactShadow = null;
    group.traverse((n) => {
      if (n.name === '__chassisPivot') chassisPivot = n;
      else if (n.name === '__spinWheel') spinPivots.push(n);
      else if (n.name === '__steerWheel') steerPivots.push(n);
      else if (n.name === '__contactShadow') contactShadow = n;
      else if (n.isMesh && n.castShadow) shadowMeshes.push(n);
    });

    const car = {
      id: `car_${this.cars.length}`,
      group,
      chassisPivot,
      spinPivots,
      steerPivots,
      shadowMeshes,
      contactShadow,
      isVisible: true,
      shadowsEnabled: true,
      contactEnabled: true,
      gridKey: 0,
      renderCell: null,
      yaw,
      speed: 0,
      steerAngle: 0,
      rollAngle: 0,
      rollVel: 0,
      pitchAngle: 0,
      pitchVel: 0,
      bounceY: 0,
      bounceVel: 0,
      lastGroundY: y,
      wheelRadius: tpl.wheelRadius,
      halfLength: tpl.halfLength,
      halfWidth: tpl.halfWidth,
      radius: tpl.radius,
      topSpeed: tpl.topSpeed,
      accel: tpl.accel,
      isDriven: false,
      smoothSlopeQuat: null
    };

    this._alignCarToSlope(car, 0);
    this._freezeCarMatrices(car, true);
    this._updateCarGridCell(car);
    this._attachToRenderCell(car);

    this.cars.push(car);
  }

  _getOrCreateRenderCell(x, z) {
    const cs = this._renderCellSize;
    const rx = Math.floor(x / cs);
    const rz = Math.floor(z / cs);
    const key = this._cellKey(rx, rz);
    let cell = this._renderCells.get(key);
    if (!cell) {
      const grp = new THREE.Group();
      grp.matrixAutoUpdate = false;
      grp.updateMatrix();
      this.carsGroup.add(grp);
      cell = { key, cx: (rx + 0.5) * cs, cz: (rz + 0.5) * cs, group: grp, cars: [], visible: true };
      this._renderCells.set(key, cell);
      this._cellArray.push(cell);
    }
    return cell;
  }

  _attachToRenderCell(car) {
    const p = car.group.position;
    const cell = this._getOrCreateRenderCell(p.x, p.z);
    if (car.renderCell === cell) {
      if (car.group.parent !== cell.group) cell.group.add(car.group);
      return;
    }
    if (car.renderCell) {
      const idx = car.renderCell.cars.indexOf(car);
      if (idx !== -1) car.renderCell.cars.splice(idx, 1);
    }
    cell.cars.push(car);
    cell.group.add(car.group);
    car.renderCell = cell;
  }

  _cellKey(cx, cz) {
    return ((cx + 512) & 0x3ff) | (((cz + 512) & 0x3ff) << 10);
  }

  _updateCarGridCell(car) {
    const pos = car.group.position;
    const newKey = this._cellKey(Math.floor(pos.x / this.carCellSize), Math.floor(pos.z / this.carCellSize));
    if (car.gridKey === newKey && this.carGrid.has(newKey)) return;

    if (car.gridKey) {
      const oldBucket = this.carGrid.get(car.gridKey);
      if (oldBucket) {
        const idx = oldBucket.indexOf(car);
        if (idx !== -1) oldBucket.splice(idx, 1);
      }
    }

    let bucket = this.carGrid.get(newKey);
    if (!bucket) {
      bucket = [];
      this.carGrid.set(newKey, bucket);
    }
    bucket.push(car);
    car.gridKey = newKey;
  }

  /**
   * Freeze or unfreeze static transform updates for optimal performance.
   */
  _freezeCarMatrices(car, freeze) {
    car.group.traverse((n) => {
      n.matrixAutoUpdate = !freeze;
      if (freeze) n.updateMatrix();
    });
  }

  /**
   * Align car pitch & roll smoothly to sloped street geometry beneath axles.
   * Uses damped quaternion slerp and clamped height deltas to prevent curb/seam jitter.
   */
  _alignCarToSlope(car, dt = 0, preYFront = null, preYRear = null) {
    const pos = car.group.position;
    const sinY = Math.sin(car.yaw);
    const cosY = Math.cos(car.yaw);
    const sampleDist = Math.max(0.6, car.halfLength * 0.75);
    const maxRefY = pos.y + 1.25;

    const yFront = preYFront !== null
      ? preYFront
      : this.city.getGroundHeight(pos.x + sinY * sampleDist, pos.z + cosY * sampleDist, maxRefY);
    const yRear = preYRear !== null
      ? preYRear
      : this.city.getGroundHeight(pos.x - sinY * sampleDist, pos.z - cosY * sampleDist, maxRefY);
    const yRight = this.city.getGroundHeight(
      pos.x - cosY * car.halfWidth,
      pos.z + sinY * car.halfWidth,
      maxRefY
    );
    const yLeft = this.city.getGroundHeight(
      pos.x + cosY * car.halfWidth,
      pos.z - sinY * car.halfWidth,
      maxRefY
    );

    if (yFront !== null && yRear !== null) {
      const maxLongDelta = sampleDist * 0.85;
      const dyLong = THREE.MathUtils.clamp(yFront - yRear, -maxLongDelta, maxLongDelta);
      this._vA.set(sinY * sampleDist * 2, dyLong, cosY * sampleDist * 2);
    } else {
      this._vA.set(sinY, 0, cosY);
    }

    if (yLeft !== null && yRight !== null) {
      const maxLatDelta = car.halfWidth * 0.45;
      const dyLat = THREE.MathUtils.clamp((yLeft - yRight) * 0.55, -maxLatDelta, maxLatDelta);
      this._vB.set(cosY * car.halfWidth * 2, dyLat, -sinY * car.halfWidth * 2);
    } else {
      this._vB.set(cosY, 0, -sinY);
    }

    // Surface normal = right x forward (or forward x left)
    this._slopeNormal.crossVectors(this._vA, this._vB).normalize();
    if (this._slopeNormal.y < 0) this._slopeNormal.negate();
    if (this._slopeNormal.y < 0.86) this._slopeNormal.set(0, 1, 0);

    this._yawQuat.setFromAxisAngle(this._up, car.yaw);
    this._slopeQuat.setFromUnitVectors(this._up, this._slopeNormal);

    if (dt > 0) {
      if (!car.smoothSlopeQuat) car.smoothSlopeQuat = new THREE.Quaternion().copy(this._slopeQuat);
      car.smoothSlopeQuat.slerp(this._slopeQuat, 1 - Math.exp(-7.5 * dt));
      car.group.quaternion.multiplyQuaternions(car.smoothSlopeQuat, this._yawQuat);
    } else {
      car.group.quaternion.multiplyQuaternions(this._slopeQuat, this._yawQuat);
    }
  }

  /**
   * O(1) spatial-grid horizontal collision against nearby parked vehicles.
   * @param {THREE.Vector3} pos
   * @param {number} entityRadius
   * @param {object|null} [ignoreCar]
   */
  resolveCarCollisions(pos, entityRadius, ignoreCar = null, outDelta = null, moverObb = null) {
    const cx = Math.floor(pos.x / this.carCellSize);
    const cz = Math.floor(pos.z / this.carCellSize);
    const mHw = moverObb ? moverObb.halfWidth * 0.90 : 0;
    const mHl = moverObb ? moverObb.halfLength * 0.93 : 0;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.carGrid.get(this._cellKey(cx + ox, cz + oz));
        if (!bucket) continue;

        for (let i = 0; i < bucket.length; i++) {
          const car = bucket[i];
          if (car === ignoreCar) continue;
          const cp = car.group.position;
          const cHw = car.halfWidth * 0.92;
          const cHl = car.halfLength * 0.94;
          if (moverObb) {
            resolveBoxVsBox(pos, moverObb.yaw, mHw, mHl, cp.x, cp.z, car.yaw, cHw, cHl, outDelta);
          } else {
            resolveCircleVsBox(pos, entityRadius, cp.x, cp.z, car.yaw, cHw, cHl, outDelta);
          }
        }
      }
    }
  }

  /**
   * Enter nearest vehicle when Hero is within interaction range.
   */
  enterNearestCar(hero, camera) {
    if (!this.nearestCar || this.activeCar) return false;

    const car = this.nearestCar;
    car.isDriven = true;
    car.lastGroundY = car.group.position.y;
    if (car.group.parent !== this.carsGroup) this.carsGroup.add(car.group);
    this._freezeCarMatrices(car, false);
    this.activeCar = car;
    this.nearestCar = null;

    hero.setInVehicle(true);
    camera.setVehicleMode(true, car.group.position, car.yaw);
    return true;
  }

  /**
   * Exit currently driven vehicle, placing Hero cleanly next to driver side.
   */
  exitActiveCar(hero, camera) {
    if (!this.activeCar) return false;

    const car = this.activeCar;
    car.speed = car.rollAngle = car.rollVel = car.pitchAngle = car.pitchVel = car.bounceY = car.bounceVel = 0;
    if (car.chassisPivot) {
      car.chassisPivot.position.set(0, 0, 0);
      car.chassisPivot.rotation.set(0, 0, 0);
    }
    car.isDriven = false;
    this._freezeCarMatrices(car, true);
    this.activeCar = null;

    // Pick clear exit side around car (shared helper prevents spawning inside adjacent walls)
    const cp = car.group.position;
    const { x: exitX, z: exitZ } = this.city.resolveGroundExitPoint(
      cp.x, cp.y, cp.z, car.yaw,
      car.halfWidth + 0.35, car.halfLength + 0.45,
      (x, y, z, r) => this._isSpotClear(x, y, z, r),
      this.oceanSystem
    );

    const groundY = this.city.getGroundHeight(exitX, exitZ, Math.max(cp.y + 0.9, 3.0));
    hero.exitVehicleAt(exitX, groundY !== null ? groundY : cp.y, exitZ, car.yaw);
    this._updateCarGridCell(car);
    this._attachToRenderCell(car);
    camera.setVehicleMode(false, hero.getPosition(), hero.facingYaw);
    return true;
  }

  /**
   * Suspend or resume car rendering & interactions (e.g. while player is inside SafeHouse).
   * @param {boolean} suspended
   */
  setSuspended(suspended) {
    this.isSuspended = suspended;
    this.carsGroup.visible = !suspended;
    if (suspended) {
      this.nearestCar = null;
    } else {
      this._lastLodPos.set(1e6, 0, 1e6);
    }
  }

  /**
   * Per-frame vehicle interaction & driving update.
   * @param {number} dt
   * @param {import('../core/InputManager.js').InputManager} input
   * @param {import('../player/Hero.js').Hero} hero
   * @param {import('../core/Camera.js').Camera} camera
   * @returns {{ inVehicle: boolean, promptLabel: string|null, customPrompt: string }}
   */
  update(dt, input, hero, camera, skipInteraction = false) {
    const state = this._state;
    state.inVehicle = false;
    state.promptLabel = null;
    state.customPrompt = '';

    if (this.isSuspended) {
      return state;
    }

    if (skipInteraction) {
      this._updateCarLOD(hero.getPosition());
      this.nearestCar = null;
      return state;
    }

    const hp = this.activeCar ? this.activeCar.group.position : hero.getPosition();
    this._updateCarLOD(hp);

    // Handle [E] Enter / Exit Vehicle toggle ONLY when driving or next to a car
    // (leave KeyE unconsumed otherwise so Safe House entrance doors can use it!)
    if ((this.activeCar || this.nearestCar) && input.consumeKeyPress('KeyE')) {
      if (this.activeCar) {
        this.exitActiveCar(hero, camera);
      } else if (this.nearestCar) {
        this.enterNearestCar(hero, camera);
      }
    }

    if (this.activeCar) {
      this._updateDrivenCar(dt, input, hero);
      state.inVehicle = true;
      return state;
    }

    // O(1) spatial-grid lookup for nearest car within 1.85m of Hero
    let bestCar = null;
    let bestDistSq = 1.85 * 1.85;
    const cx = Math.floor(hp.x / this.carCellSize);
    const cz = Math.floor(hp.z / this.carCellSize);

    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.carGrid.get(this._cellKey(cx + ox, cz + oz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const car = bucket[i];
          const cp = car.group.position;
          const dx = hp.x - cp.x;
          const dz = hp.z - cp.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestCar = car;
          }
        }
      }
    }
    this.nearestCar = bestCar;
    state.promptLabel = bestCar ? 'Car' : null;
    return state;
  }

  _updateDrivenCar(dt, input, hero) {
    const car = this.activeCar;
    const ctrl = input.getMovementInput();

    const throttle = (ctrl.forward ? 1 : 0) - (ctrl.backward ? 1 : 0);
    const steerInput = (ctrl.left ? 1 : 0) - (ctrl.right ? 1 : 0);
    const prevSpeed = car.speed;

    // Acceleration, reverse & rolling friction
    if (ctrl.brake) {
      car.speed *= Math.exp(-9.0 * dt);
    } else if (throttle > 0) {
      car.speed = Math.min(car.topSpeed, car.speed + car.accel * dt);
    } else if (throttle < 0) {
      const decel = car.speed > 0 ? car.accel * 1.8 : car.accel * 0.7;
      car.speed = Math.max(-car.topSpeed * 0.42, car.speed - decel * dt);
    } else {
      car.speed *= Math.exp(-2.6 * dt);
    }

    if (Math.abs(car.speed) < 0.03 && throttle === 0) {
      car.speed = 0;
    }

    // Speed-progressive steering & dynamic 2nd-order suspension (corner roll, accel squat, brake dive)
    const absSpeed = Math.abs(car.speed);
    const speedRatio = Math.min(1, absSpeed / Math.max(1, car.topSpeed * 0.78));
    const targetSteer = steerInput * 0.52 * (1 - speedRatio * 0.30);
    car.steerAngle = THREE.MathUtils.lerp(car.steerAngle, targetSteer, 1 - Math.exp(-10 * dt));

    const speedFactor = Math.min(1, absSpeed / 2.0);
    const dirSign = car.speed >= 0 ? 1 : -1;
    if (absSpeed > 0.05) {
      car.yaw += car.steerAngle * 3.2 * speedFactor * dirSign * dt;
      car.yaw = Math.atan2(Math.sin(car.yaw), Math.cos(car.yaw));
    }

    const simDt = Math.min(dt, 0.04);
    const accelDelta = dt > 1e-4 ? THREE.MathUtils.clamp((car.speed - prevSpeed) / (car.accel * dt), -1.35, 1.35) : 0;
    const latRoll = absSpeed > 0.35 ? steerInput * 0.056 * (0.35 + speedRatio * 0.65) * dirSign : 0;
    const longPitch = (ctrl.brake && absSpeed > 0.4) ? 0.050 : -accelDelta * (throttle > 0 ? 0.042 : 0.032);
    car.rollVel += ((latRoll - car.rollAngle) * 68.0 - car.rollVel * 10.5) * simDt;
    car.rollAngle += car.rollVel * simDt;
    car.pitchVel += ((longPitch - car.pitchAngle) * 74.0 - car.pitchVel * 11.0) * simDt;
    car.pitchAngle += car.pitchVel * simDt;

    // Coupled wall-sliding + tight OBB car/bike collisions (zero invisible side forcefield & zero wall tunneling)
    const moveDist = car.speed * dt;
    this._moveDelta.set(Math.sin(car.yaw) * moveDist, 0, Math.cos(car.yaw) * moveDist);
    const stepRes = this.city.resolveConstrainedStep(
      car.group.position,
      this._moveDelta,
      Math.max(0.46, car.halfWidth * 1.12),
      this._collectVehiclePush,
      this._clampOceanBounds
    );
    if (stepRes.wallBlocked) car.speed *= 0.38;
    else if (stepRes.vehiclePushed) car.speed *= 0.90;
    this._updateCarGridCell(car);

    // Wheelbase-filtered ground height & damped slope alignment (smooth over ramps/curbs/coastal slopes)
    const cx = car.group.position.x;
    const cy = car.group.position.y;
    const cz = car.group.position.z;
    const os = this.oceanSystem;
    const maxRefY = cy + 1.65;
    const sinY = Math.sin(car.yaw);
    const cosY = Math.cos(car.yaw);
    const sampleDist = Math.max(0.6, car.halfLength * 0.75);

    let yCenter = this.city.getGroundHeight(cx, cz, maxRefY);
    // Underground failsafe: if car slipped below road/terrain surface, recover back on top immediately
    if (yCenter === null) {
      const skyY = this.city.getGroundHeight(cx, cz, 60);
      if (skyY !== null && skyY > cy) {
        car.group.position.y = skyY + 0.02;
        car.speed *= 0.6;
        yCenter = skyY;
      }
    }
    const yFront = this.city.getGroundHeight(cx + sinY * sampleDist, cz + cosY * sampleDist, maxRefY);
    const yRear = this.city.getGroundHeight(cx - sinY * sampleDist, cz - cosY * sampleDist, maxRefY);

    let weightSum = 0;
    let heightSum = 0;
    if (yCenter !== null && Math.abs(yCenter - cy) < 0.95) {
      heightSum += yCenter * 0.5;
      weightSum += 0.5;
    }
    if (yFront !== null && Math.abs(yFront - cy) < 0.95) {
      heightSum += yFront * 0.25;
      weightSum += 0.25;
    }
    if (yRear !== null && Math.abs(yRear - cy) < 0.95) {
      heightSum += yRear * 0.25;
      weightSum += 0.25;
    }

    const seaLevel = os?.mesh?.visible ? os.seaLevel : -999;
    const isOuterOcean = os?.mesh?.visible && (
      yCenter !== null ? yCenter < seaLevel - 0.14 : os.isExteriorSeaPoint(cx, cz)
    );

    if (isOuterOcean) {
      const seabedY = yCenter !== null ? yCenter : os.seaFloorY;
      const floatY = Math.max(seabedY, seaLevel - 0.52);
      car.group.position.y = THREE.MathUtils.lerp(cy, floatY, 1 - Math.exp(-2.2 * dt));
      car.speed *= Math.exp(-3.4 * dt);
      if (Math.abs(car.speed) < 0.03) car.speed = 0;
      car.inWater = car.group.position.y < seaLevel - 0.14;
      this._alignCarToSlope(car, dt, yFront, yRear);
    } else {
      car.inWater = false;
      if (weightSum > 0) {
        const targetY = heightSum / weightSum;
        car.group.position.y = THREE.MathUtils.lerp(cy, targetY, 1 - Math.exp(-10.5 * dt));
      } else if (yCenter !== null && Math.abs(yCenter - cy) < 12.0) {
        car.group.position.y = THREE.MathUtils.lerp(cy, yCenter, 1 - Math.exp(-10.5 * dt));
      } else if (yCenter !== null && yCenter > cy) {
        car.group.position.y = yCenter + 0.02;
      }
      if (yCenter !== null && car.group.position.y < yCenter) {
        car.group.position.y = yCenter;
      }
      this._alignCarToSlope(car, dt, yFront, yRear);
    }

    // Curb/bump vertical shock travel & sprung chassis sync (wheels stay planted on road)
    const groundDeltaY = (car.lastGroundY !== null && yCenter !== null)
      ? THREE.MathUtils.clamp(yCenter - car.lastGroundY, -0.18, 0.18)
      : 0;
    if (yCenter !== null) car.lastGroundY = yCenter;
    const brakeDrop = (ctrl.brake && absSpeed > 0.4) ? -0.012 : 0;
    car.bounceVel += (-groundDeltaY * 3.6 + (brakeDrop - car.bounceY) * 120.0 - car.bounceVel * 13.0) * simDt;
    car.bounceY = THREE.MathUtils.clamp(car.bounceY + car.bounceVel * simDt, -0.026, 0.026);
    if (car.chassisPivot) {
      car.chassisPivot.position.y = car.bounceY;
      car.chassisPivot.rotation.set(car.pitchAngle, 0, car.rollAngle);
    }

    // Spin wheels & steer front wheels
    const wheelSpin = moveDist / car.wheelRadius;
    for (let i = 0; i < car.spinPivots.length; i++) {
      car.spinPivots[i].rotation.x += wheelSpin;
    }
    for (let i = 0; i < car.steerPivots.length; i++) {
      car.steerPivots[i].rotation.y = car.steerAngle * 0.85;
    }

    // Sync hidden hero position to active vehicle for camera/lighting tracking
    hero.group.position.copy(car.group.position);
  }

  /**
   * Tiered forward-lookahead distance LOD updated every 2.5m of travel:
   * - Leads ahead along travel direction so vehicles up to ~235m ahead render BEFORE arrival
   * - <= 185m around lead focus: Vehicle visible
   * - <= 55m around player focus: Real-time shadow casting & contact shadow enabled
   */
  _updateCarLOD(focusPos) {
    const dxL = focusPos.x - this._lastLodPos.x;
    const dzL = focusPos.z - this._lastLodPos.z;
    const stepDistSq = dxL * dxL + dzL * dzL;
    if (stepDistSq < 6.25) return;

    // Project LOD center up to 50m ahead along current travel vector when moving incrementally
    let leadX = focusPos.x;
    let leadZ = focusPos.z;
    if (stepDistSq < 1e4 && stepDistSq > 0.04) {
      const stepDist = Math.sqrt(stepDistSq);
      const leadDist = Math.min(50, stepDist * 6.5);
      leadX += (dxL / stepDist) * leadDist;
      leadZ += (dzL / stepDist) * leadDist;
    }

    this._lastLodPos.copy(focusPos);
    const maxNearR = this.isMobile ? 50 : 98;
    const maxVisR = this.isMobile ? 64 : 114;
    const maxNearSq = maxNearR * maxNearR;
    const maxVisDistSq = maxVisR * maxVisR;
    const cellNearSq = (maxNearR + 46) * (maxNearR + 46);
    const cellLeadSq = (maxVisR + 46) * (maxVisR + 46);
    const maxShadowDistSq = this.isMobile ? 9 * 9 : 32 * 32;
    const maxContactDistSq = this.isMobile ? 22 * 22 : 52 * 52;

    if (this.activeCar) {
      const car = this.activeCar;
      if (!car.isVisible) { car.isVisible = true; car.group.visible = true; }
      if (!car.shadowsEnabled) {
        car.shadowsEnabled = true;
        for (let s = 0; s < car.shadowMeshes.length; s++) car.shadowMeshes[s].castShadow = true;
      }
      if (car.contactShadow && !car.contactEnabled) {
        car.contactEnabled = true;
        car.contactShadow.visible = true;
      }
    }

    for (let c = 0; c < this._cellArray.length; c++) {
      const cell = this._cellArray[c];
      const cdx = cell.cx - focusPos.x;
      const cdz = cell.cz - focusPos.z;
      const ldx = cell.cx - leadX;
      const ldz = cell.cz - leadZ;
      const cellVisible = (cdx * cdx + cdz * cdz <= cellNearSq) || (ldx * ldx + ldz * ldz <= cellLeadSq);

      if (cell.visible !== cellVisible) {
        cell.visible = cellVisible;
        cell.group.visible = cellVisible;
      }
      if (!cellVisible) continue;

      const bucket = cell.cars;
      for (let i = 0; i < bucket.length; i++) {
        const car = bucket[i];
        if (car === this.activeCar) continue;

        const cp = car.group.position;
        const dx = cp.x - focusPos.x;
        const dz = cp.z - focusPos.z;
        const dSq = dx * dx + dz * dz;

        let wantVisible = dSq <= maxNearSq;
        if (!wantVisible) {
          const dxLead = cp.x - leadX;
          const dzLead = cp.z - leadZ;
          wantVisible = dxLead * dxLead + dzLead * dzLead <= maxVisDistSq;
        }
        if (car.isVisible !== wantVisible) {
          car.isVisible = wantVisible;
          car.group.visible = wantVisible;
        }
        if (!wantVisible) continue;

        const wantShadows = dSq <= maxShadowDistSq;
        if (car.shadowsEnabled !== wantShadows) {
          car.shadowsEnabled = wantShadows;
          for (let s = 0; s < car.shadowMeshes.length; s++) {
            car.shadowMeshes[s].castShadow = wantShadows;
          }
        }
        if (car.contactShadow) {
          const wantContact = dSq <= maxContactDistSq;
          if (car.contactEnabled !== wantContact) {
            car.contactEnabled = wantContact;
            car.contactShadow.visible = wantContact;
          }
        }
      }
    }
  }

  dispose() {
    for (const tpl of this.templates) {
      tpl.templateGroup?.traverse((n) => {
        if (n.isMesh && n.name !== '__contactShadow') n.geometry?.dispose?.();
      });
    }
    for (const mat of this._matCache.values()) {
      mat.map?.dispose?.();
      mat.normalMap?.dispose?.();
      mat.roughnessMap?.dispose?.();
      mat.metalnessMap?.dispose?.();
      mat.dispose?.();
    }
    this._matCache.clear();
    this.scene.remove(this.carsGroup);
    this.templates = [];
    this.cars = [];
    this.carGrid.clear();
    this._renderCells.clear();
    this._cellArray.length = 0;
    this.activeCar = null;
    this.nearestCar = null;
  }
}
