import * as THREE from 'three';
import { SpatialBVH } from '../systems/SpatialBVH.js';
import { createContactShadowMesh } from '../systems/ContactShadow.js';
import { PERSIAN_BASEMENT_ENTRANCE } from './CityExpansion.js';

const BASEMENT_SCALE = 0.46;
const LAB_SCALE = 0.52;
const LAB_RAW_DECK_Y = 2.55;
const PRISON_DANCER_URL = '/models/hero/lisa02.glb';
const PRISON_DANCER_BYTES = 15_408_148;
const PRISON_DANCER_HEIGHT = 0.68;
const PRISON_DANCER_X = 0.00;
const PRISON_DANCER_Z = 16.35;
const PRISON_DANCER_YAW = Math.PI * 0.85;
const ZARIA_DANCER_URL = '/models/hero/zaria_hughes.glb';
const ZARIA_DANCER_HEIGHT = 0.68;
const ZARIA_DANCER_X = 3.09;
const ZARIA_DANCER_Z = 25.86;
const ZARIA_DANCER_YAW = 0;
const CELL_DANCER_URL = '/models/hero/10player_model.glb';
const CELL_DANCER_BYTES = 6_800_184;
const CELL_DANCER_HEIGHT = 0.68;
const CELL_DANCER_X = 6.7;
const CELL_DANCER_Z = 19.04;
const CELL_DANCER_YAW = 0;
const PRISON_NECROMORPH_URL = '/models/zombies/zombie_monster_slasher_necromorph.glb';
const PRISON_NECROMORPH_BYTES = 4_974_796;
const PRISON_NECROMORPH_HEIGHT = 1.12;
const PRISON_NECROMORPH_X = 1.79;
const PRISON_NECROMORPH_Z = 20.4;
const PRISON_NECROMORPH_YAW = Math.PI / 2;

const HIT_TIERS = [
  [0.92, 0.24 * 0.24, true],
  [0.56, 0.34 * 0.34, false],
  [0.24, 0.28 * 0.28, false]
];
const SMALL_HIT_TIERS = [
  [0.58, 0.20 * 0.20, true],
  [0.36, 0.28 * 0.28, false],
  [0.16, 0.24 * 0.24, false]
];

function moveTowardActor(root, tx, tz, speed, dt, lab) {
  const dx = tx - root.position.x, dz = tz - root.position.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return 0;
  root.rotation.y = Math.atan2(dx, dz);
  if (dist <= 0.95) return dist;
  const step = Math.min(dist - 0.90, speed * dt);
  const md = lab._zMoveDelta.set((dx / dist) * step, 0, (dz / dist) * step);
  lab.resolveHorizontalCollision(root.position, md, 0.28);
  root.position.x += md.x;
  root.position.z += md.z;
  return dist;
}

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

function normalizeCharacterTextureChannels(root) {
  root.traverse((node) => {
    if (!node.isMesh || !node.geometry) return;
    const fallbackChannel = [3, 2, 1].find((channel) => node.geometry.attributes[`uv${channel}`]) ?? 0;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!material) continue;
      let changed = false;
      for (const value of Object.values(material)) {
        if (value?.isTexture && value.channel > 3) {
          value.channel = fallbackChannel;
          changed = true;
        }
      }
      if (changed) material.needsUpdate = true;
    }
  });
}

function removeStaticCharacterAnimationTracks(root, clip) {
  clip.tracks = clip.tracks.filter((track) => {
    const valueSize = track.getValueSize();
    const values = track.values;
    if (!Number.isInteger(valueSize) || valueSize < 1 || values.length < valueSize || values.length % valueSize) {
      return true;
    }
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) return true;
      if (Math.abs(values[i] - values[i % valueSize]) > 1e-7) return true;
    }

    const match = /^(.*)\.(position|quaternion|scale)$/.exec(track.name);
    if (!match) return true;
    const target = root.getObjectByName(match[1])?.[match[2]];
    if (!target?.toArray) return true;
    const baseValues = target.toArray();
    return baseValues.length !== valueSize ||
      baseValues.some((value, index) =>
        !Number.isFinite(value) || Math.abs(value - values[index]) > 1e-5
      );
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
      n.userData?.isJailGate ||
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
 * UndergroundLab
 * 3-stage underground progression without interior gates:
 * 1) Beach Bunker Entrance (`basement_entrance.glb`) on Casa Beach shore
 * 2) Underground Basement (`basement.glb`) with a broken-wall breach into the Lab
 * 3) Compact Hero-scaled Sci-Fi Lab (`sf_bridge_console.glb`) with a broken-wall breach back to Basement & Cure Console
 */
export class UndergroundLab {
  constructor(scene, assets, city, _oceanSystem, maxAnisotropy = 4, assetLoader = null) {
    this.scene = scene;
    this.city = city;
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
    this.cellDancerRoot = null;
    this.cellDancerModel = null;
    this.cellDancerMixer = null;
    this._cellDancerLoadPromise = null;
    this.prisonNecromorphRoot = null;
    this.prisonNecromorphModel = null;
    this.prisonNecromorphMixer = null;
    this._prisonNecromorphLoadPromise = null;
    this.portalMixer = null;
    this.jailGates = [];
    this.closedJailGateBVH = null;
    this.jailsOpen = false;
    this._centerGirls = [];
    this.jailZombies = [];
    this.onJailZombieKilled = null;
    this.onJailZombieProgress = null;
    this._zMoveDelta = new THREE.Vector3();
    this._zombieRayHit = { zombie: null, distance: 0, isHeadshot: false, hitPoint: new THREE.Vector3() };

    // 1. Exterior Persian City Bunker Entrance
    this.entranceGroup = new THREE.Group();
    this.entranceGroup.name = 'PersianCityBasementEntrance';
    this.entrancePos = new THREE.Vector3(
      PERSIAN_BASEMENT_ENTRANCE.x,
      PERSIAN_BASEMENT_ENTRANCE.y,
      PERSIAN_BASEMENT_ENTRANCE.z
    );
    this.beachReturnPoint = new THREE.Vector3();
    this.beachReturnYaw = PERSIAN_BASEMENT_ENTRANCE.yaw + Math.PI;
    this.entranceColliders = [];
    this.entranceGroundMeshes = [];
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
    this._initBasementRoom(assets.get('basement_room'), assets.get('basement_portal'));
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

  _initBeachEntrance(gltf) {
    const { x, y, z, yaw, scale, scaleX = scale } = PERSIAN_BASEMENT_ENTRANCE;
    this.entrancePos.set(x, y, z);

    if (gltf?.scene) {
      const ent = gltf.scene.clone(true);
      ent.scale.set(scaleX, scale, scale);
      ent.position.y = -0.355 * scale;
      ent.traverse((n) => {
        if (!n.isMesh) return;
        n.castShadow = true;
        n.receiveShadow = true;
        const mats = Array.isArray(n.material) ? n.material : [n.material];
        for (const m of mats) {
          m.color?.setHex(0x8e6b46); // O(1) GPU weathered rust/sandstone tint matching Persian desert
          m.roughness = 0.94;
          m.metalness = 0.16;
        }
      });
      this._tuneMaterials(ent, true);
      this.entranceGroup.add(ent);

      // 4-triangle smooth walkable stair ramp for GroundBVH (avoids door-lintel roof false cliff hits)
      const hw = 0.34 * scaleX;
      const rampGeo = new THREE.BufferGeometry();
      rampGeo.setAttribute('position', new THREE.Float32BufferAttribute([
        -hw, 0.00, -1.35,  hw, 0.00, -1.35, -hw, 0.00, -1.04, hw, 0.00, -1.04,
        -hw, -1.21, 0.74,  hw, -1.21, 0.74, -hw, -1.25, 1.28, hw, -1.25, 1.28
      ], 3));
      rampGeo.setIndex([0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 4, 6, 5, 5, 6, 7]);
      rampGeo.computeVertexNormals();
      const ramp = new THREE.Mesh(rampGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      ramp.position.set(x, y, z);
      ramp.rotation.y = yaw;
      ramp.visible = false;
      ramp.matrixAutoUpdate = false;
      ramp.updateMatrix();
      ramp.updateMatrixWorld(true);
      this.entranceGroundMeshes.push(ramp);
    }

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.36, 0.48, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xc9964c, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false })
    );
    ring.position.set(0, 0.025, -1.55);
    this._beaconRing = ring;
    this.entranceGroup.add(ring);

    this.entranceGroup.position.copy(this.entrancePos);
    this.entranceGroup.rotation.y = yaw;
    this.entranceGroup.updateMatrixWorld(true);

    const frontLocal = new THREE.Vector3(0, 0, -2.05).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.beachReturnPoint.set(
      x + frontLocal.x,
      this.city?.getGroundHeight(x + frontLocal.x, z + frontLocal.z, 20, false) ?? y,
      z + frontLocal.z
    );
    this.beachReturnYaw = Math.atan2(frontLocal.x, frontLocal.z);

    const sideX = 0.37 * scaleX;
    this.entranceColliders.push(
      ...[[-sideX, -0.1, 0, 0.2, 1.5, 2.95], [sideX, -0.1, 0, 0.2, 1.5, 2.95], [0, -0.05, 1.38, 0.72 * scaleX, 1.6, 0.26]]
        .map(([lx, ly, lz, w, h, d]) => {
        const off = new THREE.Vector3(lx, ly, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        const col = new THREE.Mesh(new THREE.BoxGeometry(w, h, d));
        col.position.set(x + off.x, y + off.y, z + off.z);
        col.rotation.y = yaw;
        col.visible = false;
        col.matrixAutoUpdate = false;
        col.updateMatrix();
        col.updateMatrixWorld(true);
        return col;
      })
    );

    this.scene.add(this.entranceGroup);
  }

  _initBasementRoom(roomGltf, portalGltf = null) {
    if (roomGltf?.scene) {
      const room = roomGltf.scene.clone(true);
      room.scale.setScalar(BASEMENT_SCALE);
      room.updateMatrixWorld(true);
      const box = new THREE.Box3();
      room.traverse((n) => {
        if (!n.isMesh) return;
        n.castShadow = true;
        n.receiveShadow = true;
        if (/^prison/i.test(n.parent?.name || '')) {
          box.setFromObject(n);
          if (box.max.y < 1.15) {
            n.userData.isJailGate = true;
            this.jailGates.push({ mesh: n, baseY: n.position.y });
          }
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
      if (this.jailGates.length) {
        this.closedJailGateBVH = new SpatialBVH(this.jailGates.map((g) => g.mesh));
      }
    }

    // Rotating circle portal gate framed cleanly inside West basement arch leading into Sci-Fi Lab
    const portalGroup = new THREE.Group();
    portalGroup.position.set(this.basementLabBreachPos.x + 0.14, 0.70, this.basementLabBreachPos.z + 0.08);
    portalGroup.rotation.y = Math.PI * 0.5;
    portalGroup.add(new THREE.Mesh(
      new THREE.CircleGeometry(0.56, 24),
      new THREE.MeshBasicMaterial({ color: 0x030814, side: THREE.DoubleSide })
    ));
    if (portalGltf?.scene) {
      const ring = portalGltf.scene.clone(true);
      ring.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(ring);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z) || 1;
      const center = box.getCenter(new THREE.Vector3());
      const holder = new THREE.Group();
      ring.position.sub(center);
      holder.add(ring);
      if (size.x < size.z && size.x < size.y) holder.rotation.y = Math.PI * 0.5;
      else if (size.y < size.z && size.y < size.x) holder.rotation.x = Math.PI * 0.5;
      holder.scale.setScalar(1.34 / maxDim);
      this._tuneMaterials(ring, true);
      portalGroup.add(holder);
      const clip = portalGltf.animations?.[0];
      if (clip) {
        this.portalMixer = new THREE.AnimationMixer(ring);
        this.portalMixer.clipAction(clip).play();
      }
    }
    this.basementGroup.add(portalGroup);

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

  _loadBasementCharacter({
    url, estimatedBytes, targetSize, sizingMode = 'height', x, z, yaw, name, modelYOffset = 0, standUpright = false
  }) {
    return this.assetLoader
      .loadGLTF(url, null, estimatedBytes)
      .then((gltf) => {
        const model = gltf?.scene;
        const danceClip = gltf?.animations?.find((clip) => clip.tracks.length > 0);
        if (!model || !danceClip) {
          throw new Error(`The basement character "${name}" is missing its model or animation.`);
        }
        removeStaticCharacterAnimationTracks(model, danceClip);

        const mixer = new THREE.AnimationMixer(model);
        const animationAction = mixer.clipAction(danceClip);
        animationAction.setLoop(THREE.LoopRepeat, Infinity);
        animationAction.play();
        mixer.update(0);

        const holder = new THREE.Group();
        holder.add(model);
        if (standUpright) {
          holder.rotation.x = Math.PI * 0.5;
          holder.updateMatrixWorld(true);
          let headBone = null, footBone = null;
          model.traverse((b) => {
            if (/head/i.test(b.name)) headBone = b;
            if (/foot/i.test(b.name)) footBone = b;
          });
          if (headBone && footBone) {
            const hv = new THREE.Vector3(), fv = new THREE.Vector3();
            headBone.getWorldPosition(hv);
            footBone.getWorldPosition(fv);
            if (hv.y < fv.y) holder.rotation.x = -Math.PI * 0.5;
          }
        }
        holder.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(holder);
        const modelSize = bounds.getSize(new THREE.Vector3());
        const sourceSize = sizingMode === 'longest'
          ? Math.max(modelSize.x, modelSize.y, modelSize.z)
          : modelSize.y;
        if (!Number.isFinite(sourceSize) || sourceSize <= 0) {
          throw new Error(`The basement character "${name}" has invalid model dimensions.`);
        }

        const scale = targetSize / sourceSize;
        holder.scale.setScalar(scale);
        holder.updateMatrixWorld(true);
        const scaledBounds = new THREE.Box3().setFromObject(holder);
        const scaledCenter = scaledBounds.getCenter(new THREE.Vector3());
        holder.position.set(
          standUpright ? -scaledCenter.x : 0,
          modelYOffset - scaledBounds.min.y,
          standUpright ? -scaledCenter.z : 0
        );

        const characterRoot = new THREE.Group();
        characterRoot.name = name;
        const hasCellFloor = this.basementFloorBVH?.raycast(
          x, 0.45, z, 0, -1, 0, 0, 1.0, this._hit
        );
        characterRoot.position.set(x, hasCellFloor ? this._hit.y : 0, z);
        characterRoot.rotation.y = yaw;

        model.traverse((node) => {
          if (!node.isMesh) return;
          node.castShadow = false;
          node.receiveShadow = true;
          if (node.isSkinnedMesh) node.frustumCulled = false;
        });
        normalizeCharacterTextureChannels(model);
        characterRoot.add(createContactShadowMesh(0.42, 0.78, 0.42));
        characterRoot.add(holder);
        this.basementGroup.add(characterRoot);

        this.assetLoader.cache.delete(url);
        return { root: characterRoot, model, mixer };
      })
      .catch((error) => {
        this.assetLoader.cache.delete(url);
        throw error;
      });
  }

  ensureBasementCharactersLoaded() {
    if (!this.assetLoader) {
      return Promise.reject(new Error('AssetLoader is unavailable for basement characters.'));
    }

    const pending = [];
    if (!this.prisonDancerMixer) {
      if (!this._prisonDancerLoadPromise) {
        this._prisonDancerLoadPromise = this._loadBasementCharacter({
          url: PRISON_DANCER_URL,
          estimatedBytes: PRISON_DANCER_BYTES,
          targetSize: PRISON_DANCER_HEIGHT,
          sizingMode: 'height',
          x: PRISON_DANCER_X,
          z: PRISON_DANCER_Z,
          yaw: PRISON_DANCER_YAW,
          modelYOffset: -0.035,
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
        this._zariaDancerLoadPromise = this._loadBasementCharacter({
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

    if (!this.cellDancerMixer) {
      if (!this._cellDancerLoadPromise) {
        this._cellDancerLoadPromise = this._loadBasementCharacter({
          url: CELL_DANCER_URL,
          estimatedBytes: CELL_DANCER_BYTES,
          targetSize: CELL_DANCER_HEIGHT,
          sizingMode: 'height',
          x: CELL_DANCER_X,
          z: CELL_DANCER_Z,
          yaw: CELL_DANCER_YAW,
          name: 'BasementCellDancer'
        })
          .then((dancer) => {
            this.cellDancerRoot = dancer.root;
            this.cellDancerModel = dancer.model;
            this.cellDancerMixer = dancer.mixer;
          })
          .finally(() => {
            this._cellDancerLoadPromise = null;
          });
      }
      pending.push(this._cellDancerLoadPromise);
    }

    if (!this.prisonNecromorphMixer) {
      if (!this._prisonNecromorphLoadPromise) {
        this._prisonNecromorphLoadPromise = this._loadBasementCharacter({
          url: PRISON_NECROMORPH_URL,
          estimatedBytes: PRISON_NECROMORPH_BYTES,
          targetSize: PRISON_NECROMORPH_HEIGHT,
          sizingMode: 'height',
          x: PRISON_NECROMORPH_X,
          z: PRISON_NECROMORPH_Z,
          yaw: PRISON_NECROMORPH_YAW,
          name: 'BasementPrisonNecromorph'
        })
          .then((character) => {
            this.prisonNecromorphRoot = character.root;
            this.prisonNecromorphModel = character.model;
            this.prisonNecromorphMixer = character.mixer;
          })
          .finally(() => {
            this._prisonNecromorphLoadPromise = null;
          });
      }
      pending.push(this._prisonNecromorphLoadPromise);
    }

    return Promise.all(pending).then(() => undefined);
  }

  openBasementJails() {
    if (this.jailsOpen) return;
    this.jailsOpen = true;
    for (const g of this.jailGates) g.mesh.position.y = g.baseY + 2.65;

    // Place both girls directly in center of basement hall (already standing there before Hero enters)
    this._centerGirls = [this.prisonDancerRoot, this.cellDancerRoot];
    if (this.prisonDancerRoot) { this.prisonDancerRoot.position.set(0.35, 0, 4.9); this.prisonDancerRoot.rotation.set(0, -Math.PI * 0.45, 0); }
    if (this.cellDancerRoot) { this.cellDancerRoot.position.set(1.45, 0, 6.2); this.cellDancerRoot.rotation.set(0, -Math.PI * 0.40, 0); }

    // Spawn both high-HP escaped boss zombies inside open hall ready to charge & attack Hero
    this.jailZombies = [
      {
        isJailZombie: true, root: this.prisonNecromorphRoot, mixer: this.prisonNecromorphMixer, tiers: HIT_TIERS,
        active: true, dead: false, hp: 1200, maxHp: 1200, speed: 2.30, dmg: 12, cd: 1.25, atkTimer: 0.4, attackPhase: 0, sx: 2.3, sz: 8.6
      },
      {
        isJailZombie: true, root: this.zariaDancerRoot, mixer: this.zariaDancerMixer, tiers: SMALL_HIT_TIERS,
        active: true, dead: false, hp: 900, maxHp: 900, speed: 2.15, dmg: 9, cd: 1.40, atkTimer: 0.8, attackPhase: 1.2, sx: -1.1, sz: 9.2
      }
    ];
    for (const z of this.jailZombies) {
      if (z.root) { z.root.position.set(z.sx, 0, z.sz); z.root.rotation.set(0, -Math.PI * 0.5, 0); }
    }
    this._emitZombieProgress();
  }

  _emitZombieProgress() {
    let alive = 0, hpLeft = 0;
    for (const z of this.jailZombies) { if (z.active) { alive++; hpLeft += z.hp; } }
    this.onJailZombieProgress?.(this.jailZombies.length - alive, this.jailZombies.length, Math.ceil(hpLeft));
    return alive;
  }

  resetBasementJails() {
    this.jailsOpen = false;
    for (const g of this.jailGates) { g.mesh.position.y = g.baseY; g.mesh.visible = true; }
    this._centerGirls = [];
    this.jailZombies = [];
    if (this.prisonDancerRoot) { this.prisonDancerRoot.position.set(PRISON_DANCER_X, 0, PRISON_DANCER_Z); this.prisonDancerRoot.rotation.set(0, PRISON_DANCER_YAW, 0); }
    if (this.zariaDancerRoot) { this.zariaDancerRoot.position.set(ZARIA_DANCER_X, 0, ZARIA_DANCER_Z); this.zariaDancerRoot.rotation.set(0, ZARIA_DANCER_YAW, 0); }
    if (this.cellDancerRoot) { this.cellDancerRoot.position.set(CELL_DANCER_X, 0, CELL_DANCER_Z); this.cellDancerRoot.rotation.set(0, CELL_DANCER_YAW, 0); }
    if (this.prisonNecromorphRoot) { this.prisonNecromorphRoot.position.set(PRISON_NECROMORPH_X, 0, PRISON_NECROMORPH_Z); this.prisonNecromorphRoot.rotation.set(0, PRISON_NECROMORPH_YAW, 0); }
  }

  raycastJailZombieHit(rayOrigin, rayDir, minDist = 0.25, maxDist = 68.0) {
    if (this.activeStage !== 'basement' || !this.jailZombies.length) return null;
    let best = maxDist, bestZ = null, headshot = false;
    const { x: ox, y: oy, z: oz } = rayOrigin, { x: dx, y: dy, z: dz } = rayDir;
    for (const z of this.jailZombies) {
      if (!z.active || !z.root) continue;
      const px = z.root.position.x, py = z.root.position.y, pz = z.root.position.z;
      for (const [yOff, rSq, isHs] of z.tiers) {
        const ocx = ox - px, ocy = oy - (py + yOff), ocz = oz - pz;
        const b = ocx * dx + ocy * dy + ocz * dz;
        const disc = b * b - (ocx * ocx + ocy * ocy + ocz * ocz - rSq);
        if (disc < 0) continue;
        const rt = Math.sqrt(disc);
        let d = -b - rt;
        if (d < minDist) d = -b + rt;
        if (d >= minDist && d < best) { best = d; bestZ = z; headshot = isHs; }
      }
    }
    if (!bestZ) return null;
    this._zombieRayHit.zombie = bestZ;
    this._zombieRayHit.distance = best;
    this._zombieRayHit.isHeadshot = headshot;
    this._zombieRayHit.hitPoint.set(ox + dx * best, oy + dy * best, oz + dz * best);
    return this._zombieRayHit;
  }

  damageJailZombie(z, damage, isHeadshot = false) {
    if (!z?.active) return { killed: false, isHeadshot: false };
    z.hp = Math.max(0, z.hp - damage);
    const killed = z.hp <= 0;
    if (killed) {
      z.active = false;
      z.dead = true;
      if (z.root) { z.root.rotation.x = -Math.PI * 0.48; z.root.position.y = 0.12; }
    }
    const alive = this._emitZombieProgress();
    if (killed && alive === 0) this.onJailZombieKilled?.();
    return { killed, isHeadshot };
  }

  updateBasementCharacters(dt, heroPos = null, onAttackHero = null) {
    if (this.activeStage !== 'basement') return;
    this.portalMixer?.update(dt);
    this.prisonDancerMixer?.update(dt);
    this.cellDancerMixer?.update(dt);
    if (!this.jailZombies[0]?.dead) this.prisonNecromorphMixer?.update(dt);
    if (!this.jailZombies[1]?.dead) this.zariaDancerMixer?.update(dt);

    if (!this.jailsOpen) return;
    if (this._centerGirls.length && !this._centerGirls[0] && this.prisonDancerRoot) {
      this._centerGirls = [this.prisonDancerRoot, this.cellDancerRoot];
      this.prisonDancerRoot.position.set(0.35, 0, 4.9);
      this.cellDancerRoot?.position.set(1.45, 0, 6.2);
    }
    if (this.jailZombies[0] && !this.jailZombies[0].root && this.prisonNecromorphRoot) {
      this.jailZombies[0].root = this.prisonNecromorphRoot;
      this.jailZombies[0].mixer = this.prisonNecromorphMixer;
      this.jailZombies[1].root = this.zariaDancerRoot;
      this.jailZombies[1].mixer = this.zariaDancerMixer;
      for (const z of this.jailZombies) z.root?.position.set(z.sx, 0, z.sz);
    }

    if (!heroPos) return;
    for (const gr of this._centerGirls) {
      if (gr) gr.rotation.y = Math.atan2(heroPos.x - gr.position.x, heroPos.z - gr.position.z);
    }

    for (const z of this.jailZombies) {
      const zr = z.root;
      if (!z.active || !zr) continue;
      z.atkTimer = Math.max(0, z.atkTimer - dt);
      const dist = moveTowardActor(zr, heroPos.x, heroPos.z, z.speed, dt, this);
      if (dist <= 1.25) {
        z.attackPhase += dt * 8.0;
        zr.position.y = Math.max(0, Math.sin(z.attackPhase) * 0.06);
        if (z.atkTimer <= 0) {
          z.atkTimer = z.cd;
          onAttackHero?.(z.dmg);
        }
      } else {
        zr.position.y = 0;
      }
    }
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

  isAtBasementPortal(pos) {
    if (!pos) return false;
    const yaw = PERSIAN_BASEMENT_ENTRANCE.yaw || 0;
    const dx = pos.x - this.entrancePos.x;
    const dz = pos.z - this.entrancePos.z;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const lx = dx * cosY - dz * sinY;
    const lz = dx * sinY + dz * cosY;
    return Math.abs(lx) <= 0.72 && lz >= 0.72 && lz <= 1.38 && pos.y <= this.entrancePos.y - 0.72;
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
            const py = currentPos.y + probeHeights[hi];
            if (this.obstacleBVH.raycast(ox, py, oz, dx, 0, dz, 0, maxProbe, this._hit) && this._hit.distance < bestDist) {
              bestDist = this._hit.distance;
              bestNx = this._hit.nx;
              bestNz = this._hit.nz;
            }
            if (this.activeStage === 'basement' && !this.jailsOpen && this.closedJailGateBVH?.raycast(ox, py, oz, dx, 0, dz, 0, maxProbe, this._hit) && this._hit.distance < bestDist) {
              bestDist = this._hit.distance;
              bestNx = this._hit.nx;
              bestNz = this._hit.nz;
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
