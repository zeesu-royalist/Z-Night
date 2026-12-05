import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const MAX_ALTITUDE = 155.0;
const AIRSPACE_PAD = 185.0;

/**
 * Decodes any normalized/quantized attribute into a clean Float32BufferAttribute so mergeGeometries never fails.
 * @param {THREE.BufferAttribute} attr
 * @param {number} itemSize
 */
function toFloat32Attribute(attr, itemSize) {
  const count = attr.count;
  const arr = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const o = i * itemSize;
    arr[o] = attr.getX(i);
    if (itemSize >= 2) arr[o + 1] = attr.getY(i);
    if (itemSize >= 3) arr[o + 2] = attr.getZ(i);
  }
  return new THREE.Float32BufferAttribute(arr, itemSize);
}

/**
 * Extracts decoded Float32 attributes and transforms a source mesh geometry into `invRoot` space.
 * @param {THREE.Mesh} node
 * @param {THREE.Matrix4} invRoot
 * @param {THREE.Matrix4} relMat
 * @returns {THREE.BufferGeometry}
 */
function createTransformedCleanGeometry(node, invRoot, relMat) {
  const baseGeo = node.geometry.index ? node.geometry.toNonIndexed() : node.geometry;
  const posFloat = toFloat32Attribute(baseGeo.attributes.position, 3);
  const normFloat = baseGeo.attributes.normal ? toFloat32Attribute(baseGeo.attributes.normal, 3) : null;
  const uvFloat = baseGeo.attributes.uv ? toFloat32Attribute(baseGeo.attributes.uv, 2) : null;
  if (baseGeo !== node.geometry) baseGeo.dispose();

  const cleanGeo = new THREE.BufferGeometry();
  cleanGeo.setAttribute('position', posFloat);
  if (normFloat) cleanGeo.setAttribute('normal', normFloat);
  if (uvFloat) cleanGeo.setAttribute('uv', uvFloat);
  relMat.multiplyMatrices(invRoot, node.matrixWorld);
  cleanGeo.applyMatrix4(relMat);
  if (!cleanGeo.attributes.normal) cleanGeo.computeVertexNormals();
  return cleanGeo;
}

/**
 * Normalizes optional UV attribute presence and merges geometry parts into one BufferGeometry.
 * @param {THREE.BufferGeometry[]} geos
 * @returns {THREE.BufferGeometry|null}
 */
function mergeBucketGeometries(geos) {
  if (!geos || geos.length === 0) return null;
  if (geos.length === 1) return geos[0];

  const allHaveUv = geos.every((g) => Boolean(g.attributes.uv));
  if (!allHaveUv) {
    for (const g of geos) g.deleteAttribute('uv');
  }
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  return merged || null;
}

/**
 * Merges static non-animated meshes by material UUID for high-part-count SketchUp/Collada aircraft
 * (slashes N219 ~379 draw calls cleanly with zero quantized attribute mismatch errors).
 * @param {THREE.Object3D} root
 * @param {Set<THREE.Object3D>} skipSet
 */
function mergeStaticAircraftMeshes(root, skipSet) {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const groups = new Map();

  root.traverse((node) => {
    if (!node.isMesh || skipSet.has(node) || !node.geometry || Array.isArray(node.material)) return;
    if (!node.geometry.attributes.position || node.geometry.attributes.position.count < 3) return;

    const mat = node.material;
    let bucket = groups.get(mat.uuid);
    if (!bucket) {
      bucket = { material: mat, sources: [], geos: [] };
      groups.set(mat.uuid, bucket);
    }

    bucket.sources.push(node);
    bucket.geos.push(createTransformedCleanGeometry(node, invRoot, relMat));
  });

  const createdGeos = [];
  for (const bucket of groups.values()) {
    if (bucket.sources.length <= 1) {
      for (const g of bucket.geos) g.dispose();
      continue;
    }

    const merged = mergeBucketGeometries(bucket.geos);
    if (!merged) continue; // Keep original meshes untouched if merge fails

    for (const src of bucket.sources) src.parent?.remove(src);
    createdGeos.push(merged);
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  return createdGeos;
}

/**
 * Combines a propeller assembly (spinner cone + blades) into a single centered pivot
 * inside `root` local space so both turboprop engines spin smoothly around their shaft axis.
 * @param {string} name
 * @param {THREE.Mesh[]} sourceMeshes
 * @param {THREE.Object3D} root
 * @param {Array} disposables
 * @returns {THREE.Group|null}
 */
function buildPropellerPivot(name, sourceMeshes, root, disposables) {
  if (!sourceMeshes || sourceMeshes.length === 0) return null;

  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const byMat = new Map();
  const bounds = new THREE.Box3();
  const partBox = new THREE.Box3();

  for (let i = 0; i < sourceMeshes.length; i++) {
    const node = sourceMeshes[i];
    if (!node.isMesh || !node.visible || !node.geometry || Array.isArray(node.material)) continue;
    if (!node.geometry.attributes.position || node.geometry.attributes.position.count < 3) continue;

    const cleanGeo = createTransformedCleanGeometry(node, invRoot, relMat);
    cleanGeo.computeBoundingBox();
    partBox.copy(cleanGeo.boundingBox);
    bounds.union(partBox);

    const mat = node.material;
    let bucket = byMat.get(mat.uuid);
    if (!bucket) {
      bucket = { material: mat, geos: [] };
      byMat.set(mat.uuid, bucket);
    }
    bucket.geos.push(cleanGeo);
  }

  if (bounds.isEmpty()) return null;

  const center = bounds.getCenter(new THREE.Vector3());
  const pivot = new THREE.Group();
  pivot.name = name;
  pivot.position.copy(center);

  let addedMesh = false;
  for (const bucket of byMat.values()) {
    const merged = mergeBucketGeometries(bucket.geos);
    if (!merged) continue;

    merged.translate(-center.x, -center.y, -center.z);
    disposables.push(merged);

    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    pivot.add(mesh);
    addedMesh = true;
  }

  if (!addedMesh) return null;

  for (let i = 0; i < sourceMeshes.length; i++) {
    sourceMeshes[i].parent?.remove(sourceMeshes[i]);
  }
  root.add(pivot);
  return pivot;
}

/**
 * PlaneManager
 * Places & simulates all 3 fixed-wing Airport airplanes across clear Airport aprons:
 * 1. Su-27SK Fighter Jet (North-West Scramble Apron, x=-308, z=22)
 * 2. IAE N219 Nurtanio Turboprop (South-East Apron Stand, x=-286, z=126)
 * 3. Aer Lingus Airbus A330-200 (South Widebody Apron, x=-306, z=148)
 *
 * Implements realistic fixed-wing flight dynamics:
 * - Runway roll acceleration -> Rotation speed (V_R) liftoff (no helicopter-style VTOL hover)
 * - Auto-cruise airspeed hold in flight, W throttle/afterburner, S approach flare/airbrake
 * - Wing bank roll (A/D) naturally driving sweeping coordinated turns
 * - Pitch climb/dive (Space/Shift), retractable A330 gear, Su-27 afterburner glow, & runway landing flare
 */
export class PlaneManager {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./City.js').City} city
   * @param {import('./Airport.js').Airport} airport
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, city, airport, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.airport = airport;
    this.oceanSystem = null;
    this.maxAnisotropy = maxAnisotropy;

    this.planes = [];
    this.activePlane = null;
    this.nearestPlane = null;
    this.isSuspended = true;
    this.exitWarningTimer = 0;

    // Pre-allocated scratch math helpers (zero per-frame heap allocation)
    this._moveDelta = new THREE.Vector3();
    this._vA = new THREE.Vector3();
    this._vB = new THREE.Vector3();
    this._box = new THREE.Box3();
    this._size = new THREE.Vector3();
    this._center = new THREE.Vector3();
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._disposables = [];
  }

  /**
   * Bind OceanSystem so planes landing over open sea submerge instead of hovering at 0.88m.
   * @param {import('./OceanSystem.js').OceanSystem|null} oceanSystem
   */
  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  /**
   * Initialize all 3 airplanes on spacious Airport tarmac stands.
   * @param {{ su27?: object, a330?: object, n219?: object }} assets
   */
  init(assets) {
    if (!assets) return;

    const specs = [
      {
        id: 'su27_fighter',
        label: 'Su-27SK Fighter Jet',
        kind: 'su27',
        gltf: assets.su27,
        x: -308,
        z: 22,
        yaw: 0, // Facing South straight down the 165m Airport runway corridor
        targetLength: 6.8,
        rotateY: Math.PI, // Canopy at -Z -> rotate 180 deg to +Z
        topSpeed: 42.0,
        takeoffSpeed: 13.5,
        cruiseFloor: 18.0,
        maxBank: 0.96, // 55 deg agile fighter bank
        bankSpeed: 3.4,
        turnGain: 1.55,
        camDist: 7.4,
        camOffsetY: 1.25
      },
      {
        id: 'n219_turboprop',
        label: 'IAE N219 Turboprop',
        kind: 'n219',
        gltf: assets.n219,
        x: -305,
        z: 96,
        yaw: Math.PI, // Open West Taxiway Apron facing North straight up clear 110m corridor
        targetLength: 8.4,
        rotateY: Math.PI, // Nose/Cockpit at -Z -> rotate 180 deg to +Z
        topSpeed: 26.0,
        takeoffSpeed: 10.5,
        cruiseFloor: 13.5,
        maxBank: 0.66, // 38 deg utility turboprop bank
        bankSpeed: 2.5,
        turnGain: 1.15,
        camDist: 8.6,
        camOffsetY: 1.45
      },
      {
        id: 'a330_airliner',
        label: 'Airbus A330-200',
        kind: 'a330',
        gltf: assets.a330,
        x: -306,
        z: 148,
        yaw: Math.PI, // Wide South Ramp facing North up the Runway
        targetLength: 11.4,
        rotateY: 0, // Nose wheel c_tire_still already at +Z
        topSpeed: 33.0,
        takeoffSpeed: 12.5,
        cruiseFloor: 16.5,
        maxBank: 0.52, // 30 deg heavy airliner bank
        bankSpeed: 1.75,
        turnGain: 0.88,
        camDist: 12.2,
        camOffsetY: 2.15
      }
    ];

    for (const s of specs) {
      if (s.gltf && s.gltf.scene) {
        this._spawnPlane(s);
      }
    }
  }

  _spawnPlane(spec) {
    const group = new THREE.Group();
    group.name = spec.id;
    group.isAircraft = true;

    const bodyPivot = new THREE.Group();
    bodyPivot.name = `${spec.id}_BodyPivot`;
    group.add(bodyPivot);

    const modelHolder = new THREE.Group();
    modelHolder.name = `${spec.id}_Normalized`;
    const rawScene = spec.gltf.scene;
    modelHolder.rotation.y = spec.rotateY;
    modelHolder.add(rawScene);
    bodyPivot.add(modelHolder);

    const afterburners = [];
    const gearMeshes = [];
    const propSpinners = [];
    const skipMergeSet = new Set();
    const leftPropMeshes = [];
    const rightPropMeshes = [];
    const tunedMaterials = new Set();

    if (spec.kind === 'n219') {
      for (const nodeName of ['instance_6', 'instance_9']) {
        rawScene.getObjectByName(nodeName)?.traverse((child) => {
          if (child.isMesh) {
            leftPropMeshes.push(child);
            skipMergeSet.add(child);
          }
        });
      }
      for (const nodeName of ['instance_7', 'instance_8']) {
        rawScene.getObjectByName(nodeName)?.traverse((child) => {
          if (child.isMesh) {
            rightPropMeshes.push(child);
            skipMergeSet.add(child);
          }
        });
      }
    }

    rawScene.traverse((node) => {
      const lower = (node.name || '').toLowerCase();
      const parentLower = (node.parent?.name || '').toLowerCase();

      // Hide SketchUp wireframe edge lines (prevents floating white ghost wing outlines on N219)
      if (spec.kind === 'n219' && (node.isLine || lower.includes('edge_color') || node.material?.name?.startsWith('edge_color'))) {
        node.visible = false;
        return;
      }

      // Hide ground clutter (pushback tug/heat cubes) and blurry duplicate tires on A330
      if (spec.kind === 'a330') {
        if (lower.includes('pushback_state') || lower.includes('pb_state') || lower.includes('heateffect') || lower.includes('tire_blurred')) {
          node.visible = false;
          return;
        }
        if (lower.includes('gear_animation') || lower.includes('c_tire_still') || parentLower.includes('gear_animation')) {
          gearMeshes.push(node);
          skipMergeSet.add(node);
        }
      }

      if (!node.isMesh) return;
      node.castShadow = true;
      node.receiveShadow = true;
      node.frustumCulled = false;

      if (spec.kind === 'su27' && (lower.includes('afterburner') || parentLower.includes('afterburner'))) {
        afterburners.push(node);
        node.visible = false;
      }

      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m || tunedMaterials.has(m)) continue;
        tunedMaterials.add(m);

        if (m.map && m.map.anisotropy < this.maxAnisotropy) {
          m.map.anisotropy = Math.min(4, this.maxAnisotropy);
        }
        if ('envMapIntensity' in m) {
          m.envMapIntensity = 1.45;
        }
        const mName = (m.name || '').toLowerCase();
        if (mName.includes('glass') || mName.includes('window') || mName.includes('canopy')) {
          m.color?.setHex(0x0c131c);
          m.transparent = false;
          m.opacity = 1.0;
          m.roughness = 0.08;
          m.metalness = 0.25;
          m.depthWrite = true;
          if ('clearcoat' in m) {
            m.clearcoat = 1.0;
            m.clearcoatRoughness = 0.04;
          }
          if ('envMapIntensity' in m) m.envMapIntensity = 1.9;
        }
        if (mName.includes('afterburner')) {
          m.emissive?.setHex(0xf97316);
          m.emissiveIntensity = 2.4;
        }
        m.needsUpdate = true;
      }
    });

    // Normalize scale & center cleanly (with lowest landing gear wheel resting flush on y = 0)
    modelHolder.updateMatrixWorld(true);
    this._box.setFromObject(modelHolder);
    this._box.getSize(this._size);
    this._box.getCenter(this._center);

    const maxHoriz = Math.max(this._size.x, this._size.z, 0.001);
    const scale = spec.targetLength / maxHoriz;
    modelHolder.scale.setScalar(scale);
    modelHolder.position.set(
      -this._center.x * scale,
      -this._box.min.y * scale,
      -this._center.z * scale
    );

    if (spec.kind === 'n219') {
      const mergedGeos = mergeStaticAircraftMeshes(modelHolder, skipMergeSet);
      this._disposables.push(...mergedGeos);

      const leftPivot = buildPropellerPivot('N219_PropLeft', leftPropMeshes, modelHolder, this._disposables);
      const rightPivot = buildPropellerPivot('N219_PropRight', rightPropMeshes, modelHolder, this._disposables);
      if (leftPivot) propSpinners.push(leftPivot);
      if (rightPivot) propSpinners.push(rightPivot);
    }

    modelHolder.updateMatrixWorld(true);
    this._box.setFromObject(modelHolder);
    this._box.getSize(this._size);

    const contactShadow = createContactShadowMesh(this._size.x * 0.92, this._size.z * 0.92, 0.66);
    contactShadow.name = `${spec.id}_ContactShadow`;
    contactShadow.position.y = 0.016;
    group.add(contactShadow);
    this._disposables.push(contactShadow.geometry, contactShadow.material);

    const groundY = this.city?.getGroundHeight(spec.x, spec.z, 80) ?? 0.88;
    group.position.set(spec.x, groundY, spec.z);
    group.rotation.y = spec.yaw;
    group.visible = false;
    this.scene.add(group);

    const halfWidth = Math.max(1.2, this._size.x * 0.48);
    const halfLength = Math.max(1.5, this._size.z * 0.48);
    const plane = {
      id: spec.id,
      label: spec.label,
      kind: spec.kind,
      isAircraft: true,
      isAirplane: true,
      group,
      bodyPivot,
      contactShadow,
      afterburners,
      gearMeshes,
      propSpinners,
      gearDeployed: true,
      yaw: spec.yaw,
      yawRate: 0,
      speed: 0,
      verticalSpeed: 0,
      pitchAngle: 0,
      rollAngle: 0,
      squatOffset: 0,
      squatVel: 0,
      propPhase: 0,
      groundY,
      agl: 0,
      wasAirborne: false,
      radius: Math.max(1.8, Math.min(this._size.x, this._size.z) * 0.35),
      boardDistSq: Math.pow(Math.max(3.6, halfWidth + 1.4), 2),
      exitOffset: Math.min(4.2, halfWidth * 0.62 + 1.1),
      topSpeed: spec.topSpeed,
      takeoffSpeed: spec.takeoffSpeed,
      cruiseFloor: spec.cruiseFloor,
      maxBank: spec.maxBank,
      bankSpeed: spec.bankSpeed,
      turnGain: spec.turnGain,
      camDist: spec.camDist,
      camOffsetY: spec.camOffsetY,
      isDriven: false
    };

    this.planes.push(plane);
    console.log(
      `[PlaneManager] Placed ${plane.label} at (${spec.x}, ${groundY.toFixed(2)}, ${spec.z}) | Size: ${this._size.x.toFixed(2)}x${this._size.y.toFixed(2)}x${this._size.z.toFixed(2)} | BoardR: ${Math.sqrt(plane.boardDistSq).toFixed(1)}m`
    );
  }

  setShaderWarmup(enabled) {
    for (let i = 0; i < this.planes.length; i++) {
      this.planes[i].group.visible = Boolean(enabled) || !this.isSuspended;
    }
  }

  setSuspended(suspended) {
    this.isSuspended = Boolean(suspended);
    if (this.isSuspended) {
      this.nearestPlane = null;
      this.exitWarningTimer = 0;
    }
    for (let i = 0; i < this.planes.length; i++) {
      this.planes[i].group.visible = !this.isSuspended;
    }
  }

  /**
   * Push Hero gently out of parked airplane fuselages.
   * @param {THREE.Vector3} pos
   * @param {number} [entityRadius=0.22]
   */
  resolveCollisions(pos, entityRadius = 0.22) {
    if (this.isSuspended) return;
    for (let i = 0; i < this.planes.length; i++) {
      const plane = this.planes[i];
      if (plane.isDriven && plane.agl > 1.8) continue;
      const pp = plane.group.position;
      if (Math.abs(pos.y - pp.y) > 2.6) continue;
      const dx = pos.x - pp.x;
      const dz = pos.z - pp.z;
      const minDist = entityRadius + plane.radius * 0.72;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist && distSq > 1e-6) {
        const dist = Math.sqrt(distSq);
        const push = minDist - dist;
        pos.x += (dx / dist) * push;
        pos.z += (dz / dist) * push;
      }
    }
  }

  enterNearestPlane(hero, camera) {
    if (!this.nearestPlane || this.activePlane) return false;

    const plane = this.nearestPlane;
    plane.isDriven = true;
    this.activePlane = plane;
    this.nearestPlane = null;
    this.exitWarningTimer = 0;

    hero.setInVehicle(true);
    camera.setVehicleMode('plane', plane.group.position, plane.yaw, {
      distance: plane.camDist,
      offsetY: plane.camOffsetY
    });
    return true;
  }

  exitActivePlane(hero, camera, forceExit = false) {
    if (!this.activePlane) return false;

    const plane = this.activePlane;
    const pp = plane.group.position;
    const groundY = this.city?.getGroundHeight(pp.x, pp.z, pp.y + 1.5) ?? plane.groundY;
    const agl = pp.y - groundY;

    if (!forceExit && (agl > 1.4 || plane.speed > 5.0)) {
      this.exitWarningTimer = 1.6;
      return false;
    }

    pp.y = groundY;
    plane.groundY = groundY;
    plane.agl = 0;
    plane.wasAirborne = false;
    plane.speed = 0;
    plane.yawRate = 0;
    plane.verticalSpeed = 0;
    plane.pitchAngle = 0;
    plane.rollAngle = 0;
    plane.squatOffset = 0;
    plane.squatVel = 0;
    plane.bodyPivot.rotation.set(0, 0, 0);
    plane.bodyPivot.position.y = 0;
    plane.contactShadow.position.y = 0.016;
    plane.contactShadow.scale.setScalar(1);
    plane.contactShadow.material.opacity = 0.66;
    plane.isDriven = false;
    this._setAfterburners(plane, false);
    this._setGearDeployed(plane, true);
    this.activePlane = null;
    this.exitWarningTimer = 0;

    const cosY = Math.cos(plane.yaw);
    const sinY = Math.sin(plane.yaw);
    const sideOffset = plane.exitOffset;
    let exitX = pp.x + cosY * sideOffset;
    let exitZ = pp.z - sinY * sideOffset;
    if (!this._isSpotClear(exitX, groundY, exitZ, 0.35)) {
      exitX = pp.x - cosY * sideOffset;
      exitZ = pp.z + sinY * sideOffset;
    }

    const exitGroundY = this.city?.getGroundHeight(exitX, exitZ, groundY + 1.5) ?? groundY;
    hero.exitVehicleAt(exitX, exitGroundY, exitZ, plane.yaw);
    camera.setVehicleMode(false, hero.getPosition(), hero.facingYaw);
    return true;
  }

  _isSpotClear(x, y, z, radius) {
    const bvh = this.city?.obstacleBVH;
    if (!bvh) return true;
    const r = radius + 0.25;
    const out = this._hit;
    if (bvh.raycast(x, y + 0.55, z, 1, 0, 0, 0, r, out)) return false;
    if (bvh.raycast(x, y + 0.55, z, -1, 0, 0, 0, r, out)) return false;
    if (bvh.raycast(x, y + 0.55, z, 0, 0, 1, 0, r, out)) return false;
    if (bvh.raycast(x, y + 0.55, z, 0, 0, -1, 0, r, out)) return false;
    return true;
  }

  _setAfterburners(plane, active) {
    for (let i = 0; i < plane.afterburners.length; i++) {
      plane.afterburners[i].visible = active;
    }
  }

  _setGearDeployed(plane, deployed) {
    if (plane.gearDeployed === deployed) return;
    plane.gearDeployed = deployed;
    for (let i = 0; i < plane.gearMeshes.length; i++) {
      plane.gearMeshes[i].visible = deployed;
    }
  }

  update(dt, input, hero, camera, blockBoard = false) {
    if (this.isSuspended || this.planes.length === 0) {
      return {
        inVehicle: false,
        isAircraft: false,
        vehicleLabel: '',
        speedKmh: 0,
        altitudeM: 0,
        promptLabel: null,
        customPrompt: ''
      };
    }

    if (this.exitWarningTimer > 0) {
      this.exitWarningTimer = Math.max(0, this.exitWarningTimer - dt);
    }

    if (this.activePlane) {
      if (input.consumeKeyPress('KeyE')) {
        this.exitActivePlane(hero, camera, false);
      }
    } else if (!blockBoard && this.nearestPlane && input.consumeKeyPress('KeyE')) {
      this.enterNearestPlane(hero, camera);
    }

    if (this.activePlane) {
      this._updateFlight(this.activePlane, dt, input, hero);
      const plane = this.activePlane;
      const alt = Math.max(0, Math.round(plane.agl));
      const speedKmh = Math.round(Math.abs(plane.speed) * 7.2);
      const readyTakeoff = plane.agl < 0.25 && plane.speed < plane.takeoffSpeed;
      const takeoffPct = Math.min(100, Math.round((Math.max(0, plane.speed) / plane.takeoffSpeed) * 100));
      let customPrompt = '';
      if (this.exitWarningTimer > 0) {
        customPrompt = `Land &amp; slow down (<kbd>S</kbd> Brake, <kbd>Shift</kbd> Descend) to Exit &bull; Alt ${alt}m`;
      } else if (readyTakeoff) {
        customPrompt = `${plane.label} &bull; Hold <kbd>W</kbd> Runway Roll (${takeoffPct}%) then <kbd>Space</kbd> Liftoff &bull; <kbd>E</kbd> Exit`;
      } else {
        customPrompt = `${plane.label} &bull; ${speedKmh} km/h &bull; Alt ${alt}m &bull; <kbd>W/S</kbd> Thrust <kbd>Space</kbd> Pitch Up <kbd>Shift</kbd> Pitch Down &bull; <kbd>E</kbd> Exit`;
      }
      return {
        inVehicle: true,
        isAircraft: true,
        isAirplane: true,
        vehicleLabel: plane.label,
        speedKmh,
        altitudeM: alt,
        promptLabel: null,
        customPrompt
      };
    }

    // Lookup closest parked airplane within boarding proximity
    const hp = hero.getPosition();
    let bestPlane = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.planes.length; i++) {
      const p = this.planes[i];
      const pos = p.group.position;
      if (Math.abs(hp.y - pos.y) > 3.0) continue;
      const dx = hp.x - pos.x;
      const dz = hp.z - pos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= p.boardDistSq && dSq < bestDistSq) {
        bestDistSq = dSq;
        bestPlane = p;
      }
    }
    this.nearestPlane = bestPlane;

    return {
      inVehicle: false,
      isAircraft: false,
      vehicleLabel: '',
      speedKmh: 0,
      altitudeM: 0,
      promptLabel: bestPlane ? bestPlane.label : null,
      customPrompt: bestPlane ? `<kbd>E</kbd> Fly ${bestPlane.label}` : ''
    };
  }

  _updateFlight(plane, dt, input, hero) {
    const ctrl = input.getMovementInput();
    const pp = plane.group.position;

    const throttle = (ctrl.forward ? 1 : 0) - (ctrl.backward ? 1 : 0);
    const rollSteer = (ctrl.left ? 1 : 0) - (ctrl.right ? 1 : 0);
    const pitchCmd = (ctrl.ascend ? 1 : 0) - (ctrl.descend ? 1 : 0);

    const isAirborne = plane.agl > 0.16;

    // 1. Fixed-wing runway roll & aerial thrust dynamics
    if (isAirborne) {
      const targetSpeed = throttle > 0
        ? plane.topSpeed
        : (throttle < 0 ? plane.takeoffSpeed * 0.72 : Math.max(plane.speed * 0.996, plane.cruiseFloor));
      const accelRate = throttle > 0 ? 1.55 : (throttle < 0 ? 1.9 : 0.45);
      plane.speed = THREE.MathUtils.lerp(plane.speed, targetSpeed, 1 - Math.exp(-accelRate * dt));
      this._setAfterburners(plane, throttle > 0 || plane.speed > plane.topSpeed * 0.72);
    } else {
      if (throttle > 0) {
        plane.speed = THREE.MathUtils.lerp(plane.speed, plane.topSpeed, 1 - Math.exp(-0.85 * dt));
      } else if (throttle < 0) {
        if (plane.speed > 0.25) {
          plane.speed = Math.max(0, plane.speed - 14.5 * dt); // Smooth wheel brakes
        } else {
          plane.speed = THREE.MathUtils.lerp(plane.speed, -4.2, 1 - Math.exp(-2.8 * dt)); // Slow reverse pushback
        }
      } else {
        plane.speed *= Math.exp(-0.75 * dt);
        if (Math.abs(plane.speed) < 0.04) plane.speed = 0;
      }
      this._setAfterburners(plane, throttle > 0 && plane.speed > 3.0);
    }

    // Turboprop spinner visual rotation
    if (plane.propSpinners.length > 0 && (plane.isDriven || plane.speed > 0.2)) {
      const propRpm = isAirborne ? 1.0 : Math.max(0.35, Math.abs(plane.speed) / plane.takeoffSpeed);
      for (let i = 0; i < plane.propSpinners.length; i++) {
        plane.propSpinners[i].rotation.z += dt * propRpm * 24.0;
      }
    }

    // 2. Wing Bank Roll -> Sweeping Coordinated Yaw Turns (or Taxi Wheel Steer on Ground)
    if (isAirborne) {
      const targetBank = -rollSteer * plane.maxBank;
      plane.rollAngle = THREE.MathUtils.lerp(plane.rollAngle, targetBank, 1 - Math.exp(-plane.bankSpeed * dt));
      const desiredYawRate = -plane.rollAngle * plane.turnGain + rollSteer * 0.22;
      plane.yawRate = THREE.MathUtils.lerp(plane.yawRate, desiredYawRate, 1 - Math.exp(-4.2 * dt));
    } else {
      plane.rollAngle = THREE.MathUtils.lerp(plane.rollAngle, 0, 1 - Math.exp(-7.0 * dt));
      const steerFactor = Math.min(1, Math.abs(plane.speed) / 3.0);
      const dirSign = plane.speed >= 0 ? 1 : -1;
      const groundYawRate = rollSteer * 1.15 * steerFactor * dirSign;
      plane.yawRate = THREE.MathUtils.lerp(plane.yawRate, groundYawRate, 1 - Math.exp(-6.5 * dt));
    }

    plane.yaw += plane.yawRate * dt;
    plane.yaw = Math.atan2(Math.sin(plane.yaw), Math.cos(plane.yaw));

    // 3. Rotation (V_R) & Pitch Control (no vertical hover if too slow!)
    const hasLiftoffAirspeed = plane.speed >= plane.takeoffSpeed;
    if (isAirborne) {
      const targetPitch = pitchCmd > 0 ? -0.34 : (pitchCmd < 0 ? 0.30 : -0.02); // Negative X rotation raises +Z nose
      plane.pitchAngle = THREE.MathUtils.lerp(plane.pitchAngle, targetPitch, 1 - Math.exp(-3.8 * dt));
      // Aerodynamic lift drops gently if speed dips far below takeoff threshold
      const liftRatio = THREE.MathUtils.clamp(plane.speed / (plane.takeoffSpeed * 0.8), 0.35, 1.35);
      const climbFromPitch = -Math.sin(plane.pitchAngle) * plane.speed * 0.72 * liftRatio;
      const stallSink = plane.speed < plane.takeoffSpeed * 0.75 ? -3.8 : 0.0;
      plane.verticalSpeed = THREE.MathUtils.lerp(plane.verticalSpeed, climbFromPitch + stallSink, 1 - Math.exp(-4.5 * dt));
    } else if (hasLiftoffAirspeed && (pitchCmd > 0 || (throttle > 0 && plane.speed > plane.takeoffSpeed * 1.38))) {
      // Smooth Rotation: nose pitches up before wheels leave the runway!
      plane.pitchAngle = THREE.MathUtils.lerp(plane.pitchAngle, -0.22, 1 - Math.exp(-4.2 * dt));
      plane.verticalSpeed = THREE.MathUtils.lerp(plane.verticalSpeed, Math.max(4.5, plane.speed * 0.24), 1 - Math.exp(-3.4 * dt));
    } else {
      plane.pitchAngle = THREE.MathUtils.lerp(plane.pitchAngle, 0, 1 - Math.exp(-6.5 * dt));
      plane.verticalSpeed = 0;
    }

    // 4. Horizontal displacement + Airspace / BVH building collision
    const moveDist = plane.speed * dt;
    this._moveDelta.set(Math.sin(plane.yaw) * moveDist, 0, Math.cos(plane.yaw) * moveDist);
    if (this.city?.obstacleBVH) {
      const moveLen = Math.hypot(this._moveDelta.x, this._moveDelta.z);
      if (moveLen > 1e-5) {
        const hit = this.city.obstacleBVH.raycast(
          pp.x,
          pp.y + 0.75,
          pp.z,
          this._moveDelta.x / moveLen,
          0,
          this._moveDelta.z / moveLen,
          0,
          plane.radius + moveLen,
          this._hit
        );
        if (hit) {
          let nx = this._hit.nx;
          let nz = this._hit.nz;
          const nLen = Math.hypot(nx, nz) || 1;
          nx /= nLen;
          nz /= nLen;
          const dot = this._moveDelta.x * nx + this._moveDelta.z * nz;
          if (dot < 0) {
            this._moveDelta.x -= nx * dot;
            this._moveDelta.z -= nz * dot;
          }
          plane.speed *= 0.6;
        }
      }
    }

    // Wide airspace bounds around City + Airport so jets/airliners can circle cleanly over the runway
    if (this.city?.boundingBox) {
      const b = this.city.boundingBox;
      const pad = isAirborne ? AIRSPACE_PAD : 24.0;
      const nx = pp.x + this._moveDelta.x;
      const nz = pp.z + this._moveDelta.z;
      if (nx < b.min.x - pad || nx > b.max.x + pad) {
        this._moveDelta.x = 0;
        plane.yaw += 0.75 * dt;
      }
      if (nz < b.min.z - pad || nz > b.max.z + pad) {
        this._moveDelta.z = 0;
        plane.yaw += 0.75 * dt;
      }
    }

    pp.x += this._moveDelta.x;
    pp.z += this._moveDelta.z;

    const sampledGround = this.city?.getGroundHeight(pp.x, pp.z, pp.y + 1.5);
    if (sampledGround !== null) {
      plane.groundY = sampledGround;
    } else if (this.oceanSystem?.mesh?.visible) {
      plane.groundY = this.oceanSystem.seaLevel - 1.35;
    }

    // 5. Vertical climb / landing touchdown + Gear retract/extend
    pp.y = THREE.MathUtils.clamp(pp.y + plane.verticalSpeed * dt, plane.groundY, MAX_ALTITUDE);
    if (pp.y <= plane.groundY + 0.015 && plane.verticalSpeed < 0) {
      if (plane.wasAirborne && plane.verticalSpeed < -1.1) {
        plane.squatVel = Math.max(-0.48, plane.verticalSpeed * 0.055);
      }
      pp.y = plane.groundY;
      plane.verticalSpeed = 0;
    }
    plane.agl = Math.max(0, pp.y - plane.groundY);
    plane.wasAirborne = plane.agl > 0.2;

    if (plane.gearMeshes.length > 0) {
      this._setGearDeployed(plane, plane.agl < 5.5);
    }

    // 6. Apply orientation, landing strut flex & ground shadow
    plane.group.rotation.y = plane.yaw;
    plane.bodyPivot.rotation.set(plane.pitchAngle, 0, plane.rollAngle);

    if (Math.abs(plane.squatOffset) > 1e-4 || Math.abs(plane.squatVel) > 1e-4) {
      const force = -plane.squatOffset * 44.0 - plane.squatVel * 10.5;
      plane.squatVel += force * dt;
      plane.squatOffset = THREE.MathUtils.clamp(plane.squatOffset + plane.squatVel * dt, -0.12, 0.05);
      if (Math.abs(plane.squatOffset) < 0.001 && Math.abs(plane.squatVel) < 0.005) {
        plane.squatOffset = 0;
        plane.squatVel = 0;
      }
    }
    plane.bodyPivot.position.y = plane.squatOffset;

    plane.contactShadow.position.y = -(pp.y - plane.groundY) + 0.016;
    const aglFactor = Math.min(1, plane.agl / 42);
    const shadowScale = 1 + aglFactor * 0.85;
    plane.contactShadow.scale.set(shadowScale, shadowScale, 1);
    plane.contactShadow.material.opacity = 0.66 * (1 - aglFactor * 0.9);

    hero.group.position.copy(pp);
  }

  dispose() {
    for (let i = 0; i < this.planes.length; i++) {
      this.scene.remove(this.planes[i].group);
    }
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i].dispose?.();
    }
    this.planes = [];
    this._disposables = [];
    this.activePlane = null;
    this.nearestPlane = null;
  }
}
