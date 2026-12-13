import * as THREE from 'three';
import { SpatialBVH } from '../systems/SpatialBVH.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const BASEMENT_SCALE = 0.46;
const LAB_SCALE = 0.52;
const LAB_RAW_DECK_Y = 2.55;
const PRISON_DANCER_URL = '/models/hero/anime_girl_mia_ter_excited_preview.glb';
const PRISON_DANCER_HEIGHT = 0.68;
const PRISON_DANCER_X = -0.17;
const PRISON_DANCER_Z = 16.76;
const PRISON_DANCER_YAW = Math.PI;
const ZARIA_DANCER_URL = '/models/hero/zaria_hughes.glb';
const ZARIA_DANCER_HEIGHT = 0.68;
const ZARIA_DANCER_X = 3.09;
const ZARIA_DANCER_Z = 25.86;
const ZARIA_DANCER_YAW = 0;
const LAYING_DANCER_URL = '/models/hero/0pupxgemrt0nhx6gd7h5svah2__laying_idle.glb';
const LAYING_DANCER_SIZE = 0.68;
const LAYING_DANCER_X = 6.7;
const LAYING_DANCER_Z = 19.04;
const LAYING_DANCER_YAW = Math.PI / 2;

function removeChairLikeComponents(root) {
  root.traverse((n) => {
    if (!n.isMesh || !n.geometry?.attributes?.position) return;
    if (!(n.name || '').includes('1_Material')) return;

    const pos = n.geometry.attributes.position;
    const index = n.geometry.index;
    if (!index) return;
    const triangleCount = index.count / 3;
    if (!Number.isInteger(triangleCount) || triangleCount < 1) return;

    const parent = new Int32Array(pos.count);
    for (let i = 0; i < parent.length; i++) parent[i] = i;
    const find = (a) => {
      while (parent[a] !== a) {
        parent[a] = parent[parent[a]];
        a = parent[a];
      }
      return a;
    };
    const union = (a, b) => {
      a = find(a);
      b = find(b);
      if (a !== b) parent[b] = a;
    };

    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      union(a, b);
      union(b, c);
    }

    const bounds = new Map();
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const rootIndex = find(i);
      v.fromBufferAttribute(pos, i).applyMatrix4(n.matrixWorld);
      let box = bounds.get(rootIndex);
      if (!box) {
        box = {
          minX: v.x,
          maxX: v.x,
          minY: v.y,
          maxY: v.y,
          minZ: v.z,
          maxZ: v.z
        };
        bounds.set(rootIndex, box);
      } else {
        box.minX = Math.min(box.minX, v.x);
        box.maxX = Math.max(box.maxX, v.x);
        box.minY = Math.min(box.minY, v.y);
        box.maxY = Math.max(box.maxY, v.y);
        box.minZ = Math.min(box.minZ, v.z);
        box.maxZ = Math.max(box.maxZ, v.z);
      }
    }

    const removedComponents = new Set();
    for (const [rootIndex, box] of bounds) {
      const sizeX = box.maxX - box.minX;
      const sizeY = box.maxY - box.minY;
      const sizeZ = box.maxZ - box.minZ;
      if (
        sizeX >= 0.25 &&
        sizeX <= 1.65 &&
        sizeY >= 0.25 &&
        sizeY <= 1.55 &&
        sizeZ >= 0.25 &&
        sizeZ <= 1.65 &&
        box.minY >= -1.2 &&
        box.maxY <= 1.75
      ) {
        removedComponents.add(rootIndex);
      }
    }

    if (removedComponents.size === 0) return;
    const kept = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      const remove = removedComponents.has(find(a));
      if (!remove) kept.push(a, b, c);
    }
    n.geometry.setIndex(kept);
  });
}

/**
 * Extract walkable floor triangles and mid-height wall/prop colliders
 * so navigation and interior camera collision stay smooth and solid.
 */
function buildInteriorBVHs(
  root,
  minWallY = 0.14,
  maxWallY = 2.0,
  floorMinY = -0.35,
  floorMaxY = 1.85,
  stairZone = null
) {
  root.updateMatrixWorld(true);
  const floorPos = [];
  const obsPos = [];
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nm = new THREE.Vector3();

  root.traverse((n) => {
    if (!n.isMesh || !n.visible || !n.geometry?.attributes?.position) return;
    const lowerName = (n.name || '').toLowerCase();
    const matNames = (Array.isArray(n.material) ? n.material : [n.material])
      .map((m) => (m?.name || '').toLowerCase())
      .join(' ');
    const isSkipMesh =
      lowerName.includes('ceiling') ||
      matNames.includes('ceiling') ||
      lowerName.includes('lamp') ||
      matNames.includes('lamp');
    if (isSkipMesh) return;
    const pos = n.geometry.attributes.position;
    const idx = n.geometry.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i < count; i += 3) {
      const ia = idx ? idx.getX(i) : i;
      const ib = idx ? idx.getX(i + 1) : i + 1;
      const ic = idx ? idx.getX(i + 2) : i + 2;
      vA.fromBufferAttribute(pos, ia).applyMatrix4(n.matrixWorld);
      vB.fromBufferAttribute(pos, ib).applyMatrix4(n.matrixWorld);
      vC.fromBufferAttribute(pos, ic).applyMatrix4(n.matrixWorld);
      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      nm.crossVectors(e1, e2);
      if (nm.lengthSq() < 1e-10) continue;
      nm.normalize();
      const midX = (vA.x + vB.x + vC.x) / 3;
      const midY = (vA.y + vB.y + vC.y) / 3;
      const midZ = (vA.z + vB.z + vC.z) / 3;
      const triH = Math.max(vA.y, vB.y, vC.y) - Math.min(vA.y, vB.y, vC.y);

      if (Math.abs(nm.y) > 0.72 && midY >= floorMinY && midY <= floorMaxY) {
        floorPos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
      } else if (Math.abs(nm.y) < 0.75 && midY >= minWallY && midY <= maxWallY) {
        if (
          stairZone &&
          triH <= 0.36 &&
          midY <= 1.75 &&
          midX >= stairZone.minX &&
          midX <= stairZone.maxX &&
          midZ >= stairZone.minZ &&
          midZ <= stairZone.maxZ
        ) {
          continue;
        }
        obsPos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
      }
    }
  });

  const makeMesh = (arr) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const m = new THREE.Mesh(g);
    m.updateMatrixWorld(true);
    return m;
  };

  const floorBVH = floorPos.length ? new SpatialBVH([makeMesh(floorPos)]) : null;
  const obstacleBVH = obsPos.length ? new SpatialBVH([makeMesh(obsPos)]) : null;
  return { floorBVH, obstacleBVH };
}

/**
 * Build a jagged broken-wall passage (no door or gate) with glowing void & scattered rubble.
 */
function createBrokenWallBreach({ width = 0.88, height = 0.84, glowColor = 0x38bdf8, rubbleColor = 0x4b5563 }) {
  const g = new THREE.Group();
  const voidMat = new THREE.MeshBasicMaterial({ color: 0x030712, side: THREE.FrontSide });
  const portalVoid = new THREE.Mesh(new THREE.PlaneGeometry(width, height), voidMat);
  portalVoid.position.set(0, height * 0.5, 0.0);
  g.add(portalVoid);

  const glowMat = new THREE.MeshBasicMaterial({
    color: glowColor,
    transparent: true,
    opacity: 0.26,
    side: THREE.FrontSide,
    depthWrite: false
  });
  const glowPlane = new THREE.Mesh(new THREE.PlaneGeometry(width * 0.86, height * 0.86), glowMat);
  glowPlane.position.set(0, height * 0.48, 0.02);
  g.add(glowPlane);

  const rockMat = new THREE.MeshStandardMaterial({ color: rubbleColor, roughness: 0.92, metalness: 0.08 });
  const chunkGeo = new THREE.BoxGeometry(1, 1, 1);
  const frameChunks = [
    [-width * 0.52, 0.16, 0.04, 0.18, 0.34, 0.14, 0.05, 0.2, 0.18],
    [-width * 0.48, 0.52, 0.05, 0.22, 0.42, 0.16, -0.08, 0.1, -0.22],
    [-width * 0.42, 0.86, 0.04, 0.24, 0.32, 0.15, 0.08, -0.15, 0.35],
    [width * 0.52, 0.18, 0.04, 0.20, 0.36, 0.14, -0.04, -0.2, -0.16],
    [width * 0.48, 0.56, 0.05, 0.20, 0.44, 0.15, 0.07, -0.1, 0.24],
    [width * 0.40, 0.88, 0.04, 0.26, 0.30, 0.14, -0.1, 0.15, -0.32],
    [-0.18, height + 0.02, 0.04, 0.40, 0.20, 0.15, 0.06, 0.08, 0.14],
    [0.18, height - 0.01, 0.05, 0.42, 0.22, 0.15, -0.05, -0.08, -0.16],
    // Fallen floor rubble spilled right under the breached wall
    [-0.34, 0.045, 0.20, 0.14, 0.09, 0.14, 0.12, 0.5, 0.08],
    [0.28, 0.04, 0.24, 0.16, 0.08, 0.12, -0.1, -0.4, 0.14],
    [-0.08, 0.035, 0.32, 0.12, 0.07, 0.11, 0.06, 1.1, -0.08],
    [0.12, 0.03, 0.28, 0.10, 0.06, 0.10, -0.14, 0.7, 0.1]
  ];
  for (const [x, y, z, sx, sy, sz, rx, ry, rz] of frameChunks) {
    const m = new THREE.Mesh(chunkGeo, rockMat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }

  return g;
}

/**
 * UndergroundLab
 * 3-stage underground progression without interior gates:
 * 1) Beach Bunker Entrance (`basement_entrance.glb`) on Casa Beach shore
 * 2) Underground Basement (`basement.glb`) with a broken-wall breach into the Lab
 * 3) Compact Hero-scaled Sci-Fi Lab (`sf_bridge_console.glb`) with a broken-wall breach back to Basement & Cure Console
 */
export class UndergroundLab {
  constructor(scene, assets, city, oceanSystem, maxAnisotropy = 4, assetLoader = null) {
    this.scene = scene;
    this.city = city;
    this.oceanSystem = oceanSystem;
    this.maxAnisotropy = maxAnisotropy;
    this.assetLoader = assetLoader;
    this.prisonDancerRoot = null;
    this.prisonDancerModel = null;
    this.prisonDancerMixer = null;
    this._prisonDancerLoadPromise = null;
    this.zariaDancerRoot = null;
    this.zariaDancerModel = null;
    this.zariaDancerMixer = null;
    this._zariaDancerLoadPromise = null;
    this.layingDancerRoot = null;
    this.layingDancerModel = null;
    this.layingDancerMixer = null;
    this._layingDancerLoadPromise = null;

    // 1. Exterior Beach Hatch
    this.entranceGroup = new THREE.Group();
    this.entranceGroup.name = 'CasaBeachBasementEntrance';
    this.entrancePos = new THREE.Vector3(-744, 1.19, -248);
    this.beachReturnPoint = new THREE.Vector3(-742, 1.25, -249);
    this.beachReturnYaw = Math.PI * 0.25;
    this.entranceCollider = null;
    this._beaconRing = null;

    // 2. Intermediate Basement (basement.glb)
    this.basementGroup = new THREE.Group();
    this.basementGroup.name = 'UndergroundBasementRoom';
    this.basementLights = [];
    this.basementSpawn = new THREE.Vector3(4.28, 0.02, 3.86);
    this.basementSpawnYaw = -Math.PI * 0.5;
    this.basementExitPos = new THREE.Vector3(5.98, 0.0, 3.86);
    this.basementLabBreachPos = new THREE.Vector3(-6.62, 0.0, 3.16);
    this.basementReturnFromLab = new THREE.Vector3(-4.41, 0.02, 3.16);
    this.basementReturnYaw = Math.PI * 0.5;
    this.basementFloorBVH = null;
    this.basementObstacleBVH = null;
    this.basementWeaponObstacleBVH = null;
    this.basementBounds = { minX: -6.70, maxX: 10.10, minZ: -10.65, maxZ: 26.15 };

    // 3. Compact Hero-scaled Sci-Fi Lab (sf_bridge_console.glb)
    this.labGroup = new THREE.Group();
    this.labGroup.name = 'UndergroundLabInterior';
    this.labLights = [];
    // sf_bridge_console.glb lift/elevator opening, visible in the center of the room.
    this.labLiftPosition = new THREE.Vector3(0.15, 0.0, -3.04);
    this.labSpawn = new THREE.Vector3(0.15, 0.02, -2.62);
    this.labSpawnYaw = 0;
    this.labExitPos = this.labLiftPosition.clone();
    this.consolePosition = new THREE.Vector3(0.15, 0.0, 0.0);
    this.labFloorBVH = null;
    this.labObstacleBVH = null;
    this.labWeaponObstacleBVH = null;
    this.weaponObstacleBVH = null;
    this.labBounds = { minX: -4.20, maxX: 3.90, minZ: -4.10, maxZ: 4.10 };

    this.floorBVH = null;
    this.obstacleBVH = null;
    this.activeBounds = null;
    this.activeStage = null;
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._pulse = 0;

    this._initBeachEntrance(assets.get('basement_entrance'));
    this._initBasementRoom(assets.get('basement_room'));
    this._initLabRoom(assets.get('lab_console'));
  }

  _tuneMaterials(root, doubleSided = false) {
    root.traverse((n) => {
      if (!n.isMesh || !n.material) return;
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) {
        m.depthWrite = true;
        if (doubleSided && m.side === THREE.FrontSide) m.side = THREE.DoubleSide;
        if (m.map && m.map.anisotropy < this.maxAnisotropy) m.map.anisotropy = Math.min(4, this.maxAnisotropy);
      }
    });
  }

  _pickCasaBeachSpot() {
    const os = this.oceanSystem;
    if (!os) return null;
    let best = null;
    let bestDist = Infinity;
    for (let x = -780; x <= -520; x += 6) {
      for (let z = -380; z <= -120; z += 6) {
        if (!os.isExteriorSeaPoint(x, z)) continue;
        const cy = os.getCoastalGroundY(x, z);
        if (cy === null || cy < 1.16 || cy > 1.44) continue;
        const h1 = os.getCoastalGroundY(x + 1.2, z);
        const h2 = os.getCoastalGroundY(x - 1.2, z);
        const h3 = os.getCoastalGroundY(x, z + 1.2);
        const h4 = os.getCoastalGroundY(x, z - 1.2);
        if ([h1, h2, h3, h4].some((h) => h === null || Math.abs(h - cy) > 0.14)) continue;
        const d2 = (x + 695) ** 2 + (z + 245) ** 2;
        if (d2 < bestDist) {
          bestDist = d2;
          best = { x, y: cy, z };
        }
      }
    }
    return best;
  }

  _initBeachEntrance(gltf) {
    const spot = this._pickCasaBeachSpot();
    if (spot) this.entrancePos.set(spot.x, spot.y, spot.z);

    if (gltf?.scene) {
      const ent = gltf.scene.clone(true);
      ent.scale.setScalar(1.30);
      ent.updateMatrixWorld(true);
      const b = new THREE.Box3().setFromObject(ent);
      ent.position.y = -b.max.y + 0.56;
      ent.traverse((n) => {
        if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; }
      });
      this._tuneMaterials(ent, true);
      this.entranceGroup.add(ent);

      const pit = new THREE.Mesh(
        new THREE.PlaneGeometry(0.86, 1.95).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0x05070b, polygonOffset: true, polygonOffsetFactor: -1 })
      );
      pit.position.set(0, 0.025, 0.05);
      this.entranceGroup.add(pit);
    }

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.56, 0.70, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.78, depthWrite: false })
    );
    ring.position.set(0, 0.12, 1.75);
    this._beaconRing = ring;
    this.entranceGroup.add(ring);

    const light = new THREE.PointLight(0x38bdf8, 1.6, 8.0, 1.6);
    light.position.set(0, 0.95, 1.1);
    this.entranceGroup.add(light);

    this.entranceGroup.position.copy(this.entrancePos);
    this.entranceGroup.rotation.y = -0.35;
    this.entranceGroup.updateMatrixWorld(true);

    const frontLocal = new THREE.Vector3(0, 0, 1.95).applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.35);
    this.beachReturnPoint.set(
      this.entrancePos.x + frontLocal.x,
      this.city?.getGroundHeight(this.entrancePos.x + frontLocal.x, this.entrancePos.z + frontLocal.z, 20, false) ?? this.entrancePos.y,
      this.entrancePos.z + frontLocal.z
    );
    this.beachReturnYaw = Math.atan2(frontLocal.x, frontLocal.z);

    const col = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.25, 2.35));
    col.position.set(this.entrancePos.x, this.entrancePos.y + 0.55, this.entrancePos.z);
    col.rotation.y = -0.35;
    col.visible = false;
    col.matrixAutoUpdate = false;
    col.updateMatrix();
    col.updateMatrixWorld(true);
    this.entranceCollider = col;

    this.scene.add(this.entranceGroup);
  }

  _initBasementRoom(roomGltf) {
    if (roomGltf?.scene) {
      const room = roomGltf.scene.clone(true);
      room.scale.setScalar(BASEMENT_SCALE);
      room.updateMatrixWorld(true);
      room.traverse((n) => {
        if (n.isMesh) {
          n.castShadow = true;
          n.receiveShadow = true;
        }
      });
      this._tuneMaterials(room, true);
      this.basementGroup.add(room);

      const { floorBVH, obstacleBVH } = buildInteriorBVHs(
        room,
        0.16,
        3.3,
        -0.40,
        2.35,
        { minX: -1.30, maxX: 2.25, minZ: -3.90, maxZ: 1.50 }
      );
      this.basementFloorBVH = floorBVH;
      this.basementObstacleBVH = obstacleBVH;
      this.basementWeaponObstacleBVH = obstacleBVH;
    }

    // Broken wall opening on West basement wall leading directly into Sci-Fi Lab (no gate)
    const labBreach = createBrokenWallBreach({ width: 1.32, height: 1.18, glowColor: 0x38bdf8, rubbleColor: 0x525866 });
    labBreach.position.copy(this.basementLabBreachPos);
    labBreach.rotation.y = Math.PI * 0.5;
    this.basementGroup.add(labBreach);

    const hemi = new THREE.HemisphereLight(0xd4e2f4, 0x2c2520, 1.15);
    const aisleLightA = new THREE.PointLight(0xffdfb8, 3.0, 17.5, 1.3);
    aisleLightA.position.set(2.55, 2.85, 3.86);
    const aisleLightB = new THREE.PointLight(0xffdfb8, 2.8, 17.5, 1.3);
    aisleLightB.position.set(-2.65, 2.85, 3.86);
    const breachGlow = new THREE.PointLight(0x38bdf8, 2.8, 7.5, 1.35);
    breachGlow.position.set(this.basementLabBreachPos.x + 0.85, 1.15, this.basementLabBreachPos.z);
    this.basementLights.push(hemi, aisleLightA, aisleLightB, breachGlow);
    for (const l of this.basementLights) this.basementGroup.add(l);

    this.basementGroup.visible = false;
    this.scene.add(this.basementGroup);
  }

  _initLabRoom(consoleGltf) {
    if (consoleGltf?.scene) {
      const lab = consoleGltf.scene.clone(true);
      lab.scale.setScalar(LAB_SCALE);
      lab.position.y = -LAB_RAW_DECK_Y * LAB_SCALE;
      lab.updateMatrixWorld(true);
      removeChairLikeComponents(lab);
      lab.traverse((n) => {
        if (n.isMesh) {
          const meshName = (n.name || '').toLowerCase();
          if (
            meshName.includes('chair') ||
            meshName.includes('seat') ||
            meshName.includes('stool') ||
            meshName.includes('bench') ||
            meshName.includes('armrest')
          ) {
            n.visible = false;
          }
          n.castShadow = true;
          n.receiveShadow = true;
        }
      });
      this._tuneMaterials(lab, true);
      this.labGroup.add(lab);

      const { floorBVH, obstacleBVH } = buildInteriorBVHs(lab, 0.12, 1.48, -0.22, 0.30);
      this.labFloorBVH = floorBVH;
      // Use the room geometry for bullet impacts, but not for player movement collision.
      this.labWeaponObstacleBVH = obstacleBVH;
      // The lab model includes scenic props and chairs as large combined meshes.
      // Keep only its floor for navigation; room bounds prevent walking through walls.
      this.labObstacleBVH = null;
    }

    // Lift entrance/exit; replace the old east-wall broken passage.
    const liftMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.38, 0.52, 28).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.82,
        depthWrite: false
      })
    );
    liftMarker.position.set(this.labLiftPosition.x, 0.025, this.labLiftPosition.z);
    this.labGroup.add(liftMarker);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.25);
    const centerGlow = new THREE.PointLight(0x38bdf8, 2.8, 11.0, 1.2);
    centerGlow.position.set(0.15, 1.30, 0.0);
    const eastFill = new THREE.PointLight(0xfde68a, 1.9, 8.5, 1.4);
    eastFill.position.set(2.7, 1.20, 0.0);
    const westFill = new THREE.PointLight(0x93c5fd, 1.7, 9.0, 1.3);
    westFill.position.set(-2.0, 1.20, 0.0);
    this.labLights.push(hemi, centerGlow, eastFill, westFill);
    for (const l of this.labLights) this.labGroup.add(l);

    this.labGroup.visible = false;
    this.scene.add(this.labGroup);
  }

  setEntranceVisible(visible) {
    this.entranceGroup.visible = Boolean(visible);
  }

  _loadPrisonDancer({ url, estimatedBytes, targetSize, sizingMode = 'height', x, z, yaw, name }) {
    return this.assetLoader
      .loadGLTF(url, null, estimatedBytes)
      .then((gltf) => {
        const model = gltf?.scene;
        const danceClip = gltf?.animations?.find((clip) => clip.tracks.length > 0);
        if (!model || !danceClip) {
          throw new Error(`The basement character "${name}" is missing its model or animation.`);
        }

        model.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(model);
        const modelSize = bounds.getSize(new THREE.Vector3());
        const sourceSize = sizingMode === 'longest'
          ? Math.max(modelSize.x, modelSize.y, modelSize.z)
          : modelSize.y;
        if (!Number.isFinite(sourceSize) || sourceSize <= 0) {
          throw new Error(`The basement character "${name}" has invalid model dimensions.`);
        }

        model.scale.multiplyScalar(targetSize / sourceSize);
        model.updateMatrixWorld(true);
        const scaledBounds = new THREE.Box3().setFromObject(model);
        model.position.y -= scaledBounds.min.y;

        const dancerRoot = new THREE.Group();
        dancerRoot.name = name;
        const hasCellFloor = this.basementFloorBVH?.raycast(
          x, 3.2, z, 0, -1, 0, 0, 4, this._hit
        );
        dancerRoot.position.set(x, hasCellFloor ? this._hit.y : 0, z);
        dancerRoot.rotation.y = yaw;

        model.traverse((node) => {
          if (!node.isMesh) return;
          node.castShadow = false;
          node.receiveShadow = true;
          if (node.isSkinnedMesh) node.frustumCulled = false;
        });
        dancerRoot.add(createContactShadowMesh(0.42, 0.78, 0.42));
        dancerRoot.add(model);
        this.basementGroup.add(dancerRoot);

        const mixer = new THREE.AnimationMixer(model);
        const danceAction = mixer.clipAction(danceClip);
        danceAction.setLoop(THREE.LoopRepeat, Infinity);
        danceAction.play();
        mixer.update(0);

        this.assetLoader.cache.delete(url);
        return { root: dancerRoot, model, mixer };
      })
      .catch((error) => {
        this.assetLoader.cache.delete(url);
        throw error;
      });
  }

  ensureBasementDancersLoaded() {
    if (!this.assetLoader) {
      return Promise.reject(new Error('AssetLoader is unavailable for basement dancers.'));
    }

    const pending = [];
    if (!this.prisonDancerMixer) {
      if (!this._prisonDancerLoadPromise) {
        this._prisonDancerLoadPromise = this._loadPrisonDancer({
          url: PRISON_DANCER_URL,
          estimatedBytes: 29_600_000,
          targetSize: PRISON_DANCER_HEIGHT,
          sizingMode: 'height',
          x: PRISON_DANCER_X,
          z: PRISON_DANCER_Z,
          yaw: PRISON_DANCER_YAW,
          name: 'BasementPrisonDancer'
        })
          .then((dancer) => {
            this.prisonDancerRoot = dancer.root;
            this.prisonDancerModel = dancer.model;
            this.prisonDancerMixer = dancer.mixer;
          })
          .finally(() => {
            this._prisonDancerLoadPromise = null;
          });
      }
      pending.push(this._prisonDancerLoadPromise);
    }

    if (!this.zariaDancerMixer) {
      if (!this._zariaDancerLoadPromise) {
        this._zariaDancerLoadPromise = this._loadPrisonDancer({
          url: ZARIA_DANCER_URL,
          estimatedBytes: 45_300_000,
          targetSize: ZARIA_DANCER_HEIGHT,
          sizingMode: 'height',
          x: ZARIA_DANCER_X,
          z: ZARIA_DANCER_Z,
          yaw: ZARIA_DANCER_YAW,
          name: 'BasementZariaDancer'
        })
          .then((dancer) => {
            this.zariaDancerRoot = dancer.root;
            this.zariaDancerModel = dancer.model;
            this.zariaDancerMixer = dancer.mixer;
          })
          .finally(() => {
            this._zariaDancerLoadPromise = null;
          });
      }
      pending.push(this._zariaDancerLoadPromise);
    }

    if (!this.layingDancerMixer) {
      if (!this._layingDancerLoadPromise) {
        this._layingDancerLoadPromise = this._loadPrisonDancer({
          url: LAYING_DANCER_URL,
          estimatedBytes: 4_146_784,
          targetSize: LAYING_DANCER_SIZE,
          sizingMode: 'longest',
          x: LAYING_DANCER_X,
          z: LAYING_DANCER_Z,
          yaw: LAYING_DANCER_YAW,
          name: 'BasementLayingDancer'
        })
          .then((dancer) => {
            this.layingDancerRoot = dancer.root;
            this.layingDancerModel = dancer.model;
            this.layingDancerMixer = dancer.mixer;
          })
          .finally(() => {
            this._layingDancerLoadPromise = null;
          });
      }
      pending.push(this._layingDancerLoadPromise);
    }

    return Promise.all(pending).then(() => undefined);
  }

  updateBasementDancers(dt) {
    if (this.activeStage !== 'basement') return;
    this.prisonDancerMixer?.update(dt);
    this.zariaDancerMixer?.update(dt);
    this.layingDancerMixer?.update(dt);
  }

  /**
   * Activate 'basement', 'lab', null (city/home), or 'all' during initial shader warmup.
   */
  setActiveStage(stage) {
    this.activeStage = stage;
    const isWarmup = stage === 'all';
    const showBasement = isWarmup || stage === 'basement';
    const showLab = isWarmup || stage === 'lab';

    this.basementGroup.visible = showBasement;
    for (const l of this.basementLights) l.visible = showBasement;

    this.labGroup.visible = showLab;
    for (const l of this.labLights) l.visible = showLab;

    if (stage === 'lab') {
      this.floorBVH = this.labFloorBVH;
      this.obstacleBVH = this.labObstacleBVH;
      this.weaponObstacleBVH = this.labWeaponObstacleBVH;
      this.activeBounds = this.labBounds;
    } else if (stage === 'basement') {
      this.floorBVH = this.basementFloorBVH;
      this.obstacleBVH = this.basementObstacleBVH;
      this.weaponObstacleBVH = this.basementWeaponObstacleBVH;
      this.activeBounds = this.basementBounds;
    } else {
      this.floorBVH = null;
      this.obstacleBVH = null;
      this.weaponObstacleBVH = null;
      this.activeBounds = null;
    }
  }

  updateExterior(dt) {
    if (!this.entranceGroup.visible || !this._beaconRing) return;
    this._pulse += dt * 3.0;
    this._beaconRing.scale.setScalar(0.92 + Math.sin(this._pulse) * 0.12);
  }

  isNearBeachEntrance(pos) {
    if (!pos) return false;
    const dx = pos.x - this.entrancePos.x;
    const dz = pos.z - this.entrancePos.z;
    return dx * dx + dz * dz <= 2.35 * 2.35 && Math.abs(pos.y - this.entrancePos.y) <= 2.2;
  }

  isNearBasementExit(pos) {
    if (!pos) return false;
    const dx = pos.x - this.basementExitPos.x;
    const dz = pos.z - this.basementExitPos.z;
    return dx * dx + dz * dz <= 0.95 * 0.95;
  }

  isNearBasementLabBreach(pos, radius = 0.72) {
    if (!pos) return false;
    const dx = pos.x - this.basementLabBreachPos.x;
    const dz = pos.z - this.basementLabBreachPos.z;
    return dx * dx + dz * dz <= radius * radius;
  }

  isNearLabExit(pos, radius = 0.72) {
    if (!pos) return false;
    const dx = pos.x - this.labExitPos.x;
    const dz = pos.z - this.labExitPos.z;
    return dx * dx + dz * dz <= radius * radius;
  }

  isNearConsole(pos) {
    if (!pos) return false;
    const dx = pos.x - this.consolePosition.x;
    const dz = pos.z - this.consolePosition.z;
    return dx * dx + dz * dz <= 2.30 * 2.30;
  }

  getSpawnPoint(stage = 'basement', fromLab = false) {
    if (stage === 'lab') {
      const y = this.getGroundHeight(this.labSpawn.x, this.labSpawn.z, 1.0);
      return new THREE.Vector3(this.labSpawn.x, y, this.labSpawn.z);
    }
    const base = fromLab ? this.basementReturnFromLab : this.basementSpawn;
    const y = this.getGroundHeight(base.x, base.z, 1.0);
    return new THREE.Vector3(base.x, y, base.z);
  }

  getGroundHeight(x, z, referenceY = 1.0) {
    if (!this.floorBVH) return 0;
    return this.floorBVH.raycast(x, referenceY, z, 0, -1, 0, 0, 3.2, this._hit) ? this._hit.y : 0;
  }

  getSupportHeight(x, z, footRadius = 0.24, referenceY = 1.0, currentFootY = 0) {
    if (!this.floorBVH) return 0;
    const maxStepY = currentFootY + 0.36;
    const rayY = Math.min(referenceY, currentFootY + 0.42);
    const r = Math.max(0.10, footRadius * 0.65);
    const ox = [0, r, -r, 0, 0];
    const oz = [0, 0, 0, r, -r];
    let best = null;
    for (let i = 0; i < ox.length; i++) {
      if (this.floorBVH.raycast(x + ox[i], rayY, z + oz[i], 0, -1, 0, 0, 3.2, this._hit)) {
        if (this._hit.y <= maxStepY && (best === null || this._hit.y > best)) {
          best = this._hit.y;
        }
      }
    }
    if (best !== null) return best;
    return this.getGroundHeight(x, z, Math.min(referenceY, currentFootY + 0.85));
  }

  getCameraSafeDistance(origin, direction, maxDistance) {
    if (!this.obstacleBVH) return maxDistance;
    const hit = this.obstacleBVH.raycast(
      origin.x,
      origin.y,
      origin.z,
      direction.x,
      direction.y,
      direction.z,
      0.12,
      maxDistance,
      this._hit
    );
    return hit ? Math.max(0.45, this._hit.distance - 0.16) : maxDistance;
  }

  resolveHorizontalCollision(currentPos, moveDelta, radius = 0.18) {
    const moveLen = Math.hypot(moveDelta.x, moveDelta.z);
    const isInOpening = (point) => {
      if (this.activeStage === 'basement') {
        return point.x >= -7.62 && point.x <= -5.62 &&
          point.z >= 2.30 && point.z <= 4.02;
      }
      if (this.activeStage === 'lab') {
        return point.x >= -1.05 && point.x <= 1.35 &&
          point.z >= -3.72 && point.z <= -2.05;
      }
      return false;
    };
    const openingAtMoveDestination = isInOpening({
      x: currentPos.x + moveDelta.x,
      z: currentPos.z + moveDelta.z
    });
    const ignoreOpeningCollision = isInOpening(currentPos) || openingAtMoveDestination;

    if (this.obstacleBVH && moveLen >= 1e-5 && !ignoreOpeningCollision) {
      const sideOffset = Math.max(0.12, radius * 0.65);
      const probeHeights = [0.28, 0.46];
      const origins = [0, 1, -1];
      for (let pass = 0; pass < 2; pass++) {
        const curLen = Math.hypot(moveDelta.x, moveDelta.z);
        if (curLen < 1e-5) break;
        const dx = moveDelta.x / curLen;
        const dz = moveDelta.z / curLen;
        const px = -dz * sideOffset;
        const pz = dx * sideOffset;
        const maxProbe = radius + curLen;
        let bestDist = Infinity;
        let bestNx = 0;
        let bestNz = 0;

        for (let oi = 0; oi < origins.length; oi++) {
          const ox = currentPos.x + px * origins[oi];
          const oz = currentPos.z + pz * origins[oi];
          for (let hi = 0; hi < probeHeights.length; hi++) {
            if (this.obstacleBVH.raycast(ox, currentPos.y + probeHeights[hi], oz, dx, 0, dz, 0, maxProbe, this._hit)) {
              if (this._hit.distance < bestDist) {
                bestDist = this._hit.distance;
                bestNx = this._hit.nx;
                bestNz = this._hit.nz;
              }
            }
          }
        }

        if (bestDist < Infinity) {
          const nLen = Math.hypot(bestNx, bestNz);
          if (nLen > 1e-5) {
            bestNx /= nLen;
            bestNz /= nLen;
            if (bestNx * dx + bestNz * dz > 0) {
              bestNx = -bestNx;
              bestNz = -bestNz;
            }
            if (bestDist < radius - 0.01) {
              const push = Math.min(0.08, radius - bestDist);
              currentPos.x += bestNx * push;
              currentPos.z += bestNz * push;
            }
            const dot = moveDelta.x * bestNx + moveDelta.z * bestNz;
            if (dot < 0) {
              moveDelta.x -= bestNx * dot;
              moveDelta.z -= bestNz * dot;
            }
          } else {
            moveDelta.set(0, 0, 0);
            break;
          }
        } else {
          break;
        }
      }
    }

    if (this.activeBounds) {
      const b = this.activeBounds;
      const playerRadius = Math.max(0.12, radius);
      const minX = b.minX + playerRadius;
      const maxX = b.maxX - playerRadius;
      const minZ = b.minZ + playerRadius;
      const maxZ = b.maxZ - playerRadius;
      let nextX = currentPos.x + moveDelta.x;
      let nextZ = currentPos.z + moveDelta.z;
      nextX = THREE.MathUtils.clamp(nextX, minX, maxX);
      nextZ = THREE.MathUtils.clamp(nextZ, minZ, maxZ);
      moveDelta.x = nextX - currentPos.x;
      moveDelta.z = nextZ - currentPos.z;
    }
    if (
      this.floorBVH &&
      !isInOpening({
        x: currentPos.x + moveDelta.x,
        z: currentPos.z + moveDelta.z
      }) &&
      (Math.abs(moveDelta.x) > 1e-5 || Math.abs(moveDelta.z) > 1e-5)
    ) {
      const testX = currentPos.x + moveDelta.x;
      const testZ = currentPos.z + moveDelta.z;
      const rayY = currentPos.y + 0.42;
      if (!this.floorBVH.raycast(testX, rayY, testZ, 0, -1, 0, 0, 2.5, this._hit)) {
        if (!this.floorBVH.raycast(testX, currentPos.y + 0.42, currentPos.z, 0, -1, 0, 0, 2.5, this._hit)) {
          moveDelta.x = 0;
        }
        if (!this.floorBVH.raycast(currentPos.x, currentPos.y + 0.42, testZ, 0, -1, 0, 0, 2.5, this._hit)) {
          moveDelta.z = 0;
        }
      }
    }
    return moveDelta;
  }
}
