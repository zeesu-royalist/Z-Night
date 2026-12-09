import * as THREE from 'three';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const BOARD_DISTANCE_SQ = 3.1 * 3.1;
const MAX_EXIT_AGL = 1.9;
const MAX_ALTITUDE = 90.0;

/**
 * Splits a merged rotor mesh containing both main blades and tail rotor into two centered
 * rotatable sub-meshes around their respective hubs.
 * @param {THREE.Mesh} propMesh
 * @param {THREE.Group} bodyPivot
 * @returns {{ mainRotorPivot: THREE.Group, tailRotorPivot: THREE.Group|null, disposables: THREE.BufferGeometry[] }|null}
 */
function decodeMeshTriangles(mesh) {
  mesh.updateMatrixWorld(true);
  const srcGeo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const posAttr = srcGeo.attributes.position;
  if (!posAttr || posAttr.count < 3) {
    if (srcGeo !== mesh.geometry) srcGeo.dispose();
    return null;
  }

  const worldMat = mesh.matrixWorld;
  const normMat = new THREE.Matrix3().getNormalMatrix(worldMat);
  const normAttr = srcGeo.attributes.normal;
  const uvAttr = srcGeo.attributes.uv;
  const count = posAttr.count;
  const decodedPos = new Float32Array(count * 3);
  const decodedNorm = normAttr ? new Float32Array(count * 3) : null;
  const decodedUv = uvAttr ? new Float32Array(count * 2) : null;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const o3 = i * 3;
    decodedPos[o3] = v.x;
    decodedPos[o3 + 1] = v.y;
    decodedPos[o3 + 2] = v.z;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;

    if (decodedNorm) {
      n.fromBufferAttribute(normAttr, i).applyMatrix3(normMat).normalize();
      decodedNorm[o3] = n.x;
      decodedNorm[o3 + 1] = n.y;
      decodedNorm[o3 + 2] = n.z;
    }
    if (decodedUv) {
      const o2 = i * 2;
      decodedUv[o2] = uvAttr.getX(i);
      decodedUv[o2 + 1] = uvAttr.getY(i);
    }
  }
  if (srcGeo !== mesh.geometry) srcGeo.dispose();
  return { count, decodedPos, decodedNorm, decodedUv, minZ, maxZ };
}

function buildGeometryFromArrays(positions, normals, uvs) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (normals.length > 0) geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  if (uvs.length > 0) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeBoundingBox();
  return geo;
}

function pushTri(idxStart, decoded, dstP, dstN, dstU) {
  for (let k = 0; k < 3; k++) {
    const idx = idxStart + k;
    const o3 = idx * 3;
    dstP.push(decoded.decodedPos[o3], decoded.decodedPos[o3 + 1], decoded.decodedPos[o3 + 2]);
    if (decoded.decodedNorm) {
      dstN.push(decoded.decodedNorm[o3], decoded.decodedNorm[o3 + 1], decoded.decodedNorm[o3 + 2]);
    }
    if (decoded.decodedUv) {
      const o2 = idx * 2;
      dstU.push(decoded.decodedUv[o2], decoded.decodedUv[o2 + 1]);
    }
  }
}

/**
 * Separates Bell H-13 main blades, Hiller stabilizer flybar head (inside Material.001),
 * and tail rotor into centered rotatable pivots aligned to exact shaft axes.
 * @param {THREE.Mesh} propMesh
 * @param {THREE.Mesh|null} mastHeadMesh
 * @param {THREE.Group} bodyPivot
 */
function splitAndMountBellRotors(propMesh, mastHeadMesh, bodyPivot) {
  if (!propMesh || !propMesh.geometry) return null;

  const propDec = decodeMeshTriangles(propMesh);
  if (!propDec) return null;

  const splitZ = propDec.minZ + (propDec.maxZ - propDec.minZ) * 0.16;
  const mainPos = [];
  const mainNorm = [];
  const mainUv = [];
  const tailPos = [];
  const tailNorm = [];
  const tailUv = [];

  for (let i = 0; i < propDec.count; i += 3) {
    const cz = (propDec.decodedPos[i * 3 + 2] + propDec.decodedPos[(i + 1) * 3 + 2] + propDec.decodedPos[(i + 2) * 3 + 2]) / 3;
    if (cz > splitZ) pushTri(i, propDec, mainPos, mainNorm, mainUv);
    else pushTri(i, propDec, tailPos, tailNorm, tailUv);
  }

  // Extract rotating stabilizer flybar & rotor head (y >= 1.13) + measure exact vertical mast shaft XZ
  const disposables = [];
  let headPos = null;
  let headNorm = null;
  let headUv = null;
  let shaftX = null;
  let shaftZ = null;

  if (mastHeadMesh && mastHeadMesh.geometry) {
    const mastDec = decodeMeshTriangles(mastHeadMesh);
    if (mastDec) {
      headPos = [];
      headNorm = [];
      headUv = [];
      const staticPos = [];
      const staticNorm = [];
      const staticUv = [];
      let sMinX = Infinity;
      let sMaxX = -Infinity;
      let sMinZ = Infinity;
      let sMaxZ = -Infinity;

      for (let i = 0; i < mastDec.count; i += 3) {
        const cx = (mastDec.decodedPos[i * 3] + mastDec.decodedPos[(i + 1) * 3] + mastDec.decodedPos[(i + 2) * 3]) / 3;
        const cy = (mastDec.decodedPos[i * 3 + 1] + mastDec.decodedPos[(i + 1) * 3 + 1] + mastDec.decodedPos[(i + 2) * 3 + 1]) / 3;
        const cz = (mastDec.decodedPos[i * 3 + 2] + mastDec.decodedPos[(i + 1) * 3 + 2] + mastDec.decodedPos[(i + 2) * 3 + 2]) / 3;
        if (cy >= 1.13) {
          pushTri(i, mastDec, headPos, headNorm, headUv);
        } else {
          pushTri(i, mastDec, staticPos, staticNorm, staticUv);
          if (cy >= 1.02 && cy <= 1.12) {
            if (cx < sMinX) sMinX = cx;
            if (cx > sMaxX) sMaxX = cx;
            if (cz < sMinZ) sMinZ = cz;
            if (cz > sMaxZ) sMaxZ = cz;
          }
        }
      }

      if (sMinX < sMaxX && sMinZ < sMaxZ) {
        shaftX = (sMinX + sMaxX) * 0.5;
        shaftZ = (sMinZ + sMaxZ) * 0.5;
      }

      // Replace mastHeadMesh with remaining static mast & mounts cleanly in bodyPivot space
      if (headPos.length > 0 && staticPos.length > 0) {
        const staticGeo = buildGeometryFromArrays(staticPos, staticNorm, staticUv);
        disposables.push(staticGeo);
        const staticMesh = new THREE.Mesh(staticGeo, mastHeadMesh.material);
        staticMesh.name = 'BellStaticMastBody';
        staticMesh.castShadow = true;
        staticMesh.receiveShadow = true;
        bodyPivot.add(staticMesh);
        mastHeadMesh.parent?.remove(mastHeadMesh);
      } else {
        headPos = null;
      }
    }
  }

  // Mount main blades + stabilizer head together around exact main rotor shaft
  let mainRotorPivot = null;
  if (mainPos.length > 0) {
    const mainGeo = buildGeometryFromArrays(mainPos, mainNorm, mainUv);
    const mc = new THREE.Vector3();
    mainGeo.boundingBox.getCenter(mc);
    const pivotPos = new THREE.Vector3(
      shaftX !== null ? shaftX : mc.x,
      mc.y,
      shaftZ !== null ? shaftZ : mc.z
    );
    mainGeo.translate(-pivotPos.x, -pivotPos.y, -pivotPos.z);
    disposables.push(mainGeo);

    mainRotorPivot = new THREE.Group();
    mainRotorPivot.name = 'BellMainRotorPivot';
    mainRotorPivot.position.copy(pivotPos);

    const mainMesh = new THREE.Mesh(mainGeo, propMesh.material);
    mainMesh.castShadow = true;
    mainMesh.receiveShadow = true;
    mainRotorPivot.add(mainMesh);

    if (headPos && headPos.length > 0) {
      const headGeo = buildGeometryFromArrays(headPos, headNorm, headUv);
      headGeo.translate(-pivotPos.x, -pivotPos.y, -pivotPos.z);
      disposables.push(headGeo);
      const headMesh = new THREE.Mesh(headGeo, mastHeadMesh.material);
      headMesh.castShadow = true;
      headMesh.receiveShadow = true;
      mainRotorPivot.add(headMesh);
    }

    bodyPivot.add(mainRotorPivot);
  }

  let tailRotorPivot = null;
  if (tailPos.length > 0) {
    const tailGeo = buildGeometryFromArrays(tailPos, tailNorm, tailUv);
    const tc = new THREE.Vector3();
    tailGeo.boundingBox.getCenter(tc);
    tailGeo.translate(-tc.x, -tc.y, -tc.z);
    disposables.push(tailGeo);

    tailRotorPivot = new THREE.Group();
    tailRotorPivot.name = 'BellTailRotorPivot';
    tailRotorPivot.position.copy(tc);

    const tailMesh = new THREE.Mesh(tailGeo, propMesh.material);
    tailMesh.castShadow = true;
    tailMesh.receiveShadow = true;
    tailRotorPivot.add(tailMesh);
    bodyPivot.add(tailRotorPivot);
  }

  propMesh.parent?.remove(propMesh);
  propMesh.geometry.dispose();

  return { mainRotorPivot, tailRotorPivot, disposables };
}

/**
 * HelicopterManager
 * Integrates Airport helicopters across the northern and southern 'H' Helipads:
 * - Civilian Helicopter (animated_civilian_helicopter.glb) on Helipad North
 * - Bell H-13 Helicopter (bell_h-13.glb) on Helipad South
 * Provides proportional scaling, calibrated aerospace PBR/glass shading, independent rotor spinning,
 * and shared momentum-based cyclic flight physics with soft ground-effect landing.
 */
export class HelicopterManager {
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

    this.helicopters = [];
    this.activeHeli = null;
    this.nearestHeli = null;
    this.isSuspended = true;
    this.exitWarningTimer = 0;

    // Pre-allocated scratch math objects (zero per-frame heap allocation)
    this._moveDelta = new THREE.Vector3();
    this._vA = new THREE.Vector3();
    this._vB = new THREE.Vector3();
    this._box = new THREE.Box3();
    this._size = new THREE.Vector3();
    this._center = new THREE.Vector3();
    this._clearHit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._disposables = [];
  }

  /**
   * Bind OceanSystem so aircraft descending over open water splash & sink naturally.
   * @param {import('./OceanSystem.js').OceanSystem|null} oceanSystem
   */
  setOceanSystem(oceanSystem) {
    this.oceanSystem = oceanSystem;
  }

  /**
   * Initialize available helicopters onto Airport Helipads.
   * @param {object|{ civilian?: object, bell?: object }} assetsOrGltf
   */
  init(assetsOrGltf) {
    if (!assetsOrGltf) return;
    const helipads = this.airport?.getHelipadAnchors?.() || [];
    if (helipads.length === 0) return;

    const civilianGltf = assetsOrGltf.scene ? assetsOrGltf : assetsOrGltf.civilian;
    const bellGltf = assetsOrGltf.bell || null;

    if (civilianGltf && civilianGltf.scene && helipads[0]) {
      this._spawnHelicopter({
        id: 'civilian_heli_1',
        label: 'Civilian Helicopter',
        kind: 'civilian',
        gltf: civilianGltf,
        pad: helipads[0],
        targetLength: 3.8,
        topSpeed: 21.5,
        initialYaw: Math.PI * 0.5
      });
    }

    if (bellGltf && bellGltf.scene && helipads[1]) {
      // Clone BEFORE splitAndMountBellRotors mutates bellGltf.scene so both helicopters keep full rotors
      const homeHeliGltf = {
        scene: bellGltf.scene.clone(true),
        animations: bellGltf.animations
      };

      this._spawnHelicopter({
        id: 'bell_h13_1',
        label: 'Bell H-13 Helicopter',
        kind: 'bell',
        gltf: bellGltf,
        pad: helipads[1],
        targetLength: 3.15,
        topSpeed: 19.8,
        initialYaw: Math.PI * 0.5
      });

      // Temporary inspection helicopter parked on wide intersection outside Safe House (matched to 0.68 Hero scale)
      this._spawnHelicopter({
        id: 'temp_home_heli',
        label: 'Bell H-13 Explorer (Temp)',
        kind: 'bell',
        gltf: homeHeliGltf,
        pad: { position: new THREE.Vector3(11.5, 6.2, 2.0) },
        targetLength: 3.1,
        topSpeed: 22.0,
        initialYaw: Math.PI * 0.5
      });
    }
  }

  _spawnHelicopter({ id, label, kind, gltf, pad, targetLength, topSpeed, initialYaw }) {
    const group = new THREE.Group();
    group.name = id;
    group.isAircraft = true;

    const bodyPivot = new THREE.Group();
    bodyPivot.name = `${id}_BodyPivot`;
    group.add(bodyPivot);

    const modelHolder = new THREE.Group();
    modelHolder.name = `${id}_Normalized`;
    const rawScene = gltf.scene;
    modelHolder.add(rawScene);
    bodyPivot.add(modelHolder);

    // Build rotor-only AnimationClip for skeletal aircraft (omitting root demo bobbing)
    let mixer = null;
    if (gltf.animations && gltf.animations.length > 0) {
      const sourceClip = gltf.animations[0];
      const rotorTracks = sourceClip.tracks.filter(
        (t) => !t.name.startsWith('Helicopter_00') && t.name.endsWith('.quaternion')
      );
      if (rotorTracks.length > 0) {
        const rotorClip = new THREE.AnimationClip(`${id}_RotorsOnly`, sourceClip.duration, rotorTracks);
        mixer = new THREE.AnimationMixer(rawScene);
        const action = mixer.clipAction(rotorClip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.play();
        mixer.update(0);
      }
    }

    // Calibrate PBR materials uniformly (aerospace finish, specular IBL glass & crisp normal/AO)
    const tunedMaterials = new Set();
    let bellGlassNode = null;
    let bellStrutNode = null;
    let bellPropMesh = null;
    let bellMastHeadMesh = null;

    rawScene.traverse((node) => {
      if (!node.isMesh) return;
      node.castShadow = true;
      node.receiveShadow = true;
      node.frustumCulled = false;

      if (kind === 'bell') {
        if (node.name.includes('glass')) bellGlassNode = node;
        else if (node.name.includes('strut')) bellStrutNode = node;
        else if (node.name.includes('prop')) bellPropMesh = node;
        else if (node.name.includes('Material001') || node.name.includes('Material.001')) bellMastHeadMesh = node;
      }

      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m || tunedMaterials.has(m)) continue;
        tunedMaterials.add(m);

        if (kind === 'bell' && m.name === 'glass') {
          m.color?.setHex(0x070a0f);
          m.transparent = false;
          m.opacity = 1.0;
          m.roughness = 0.06;
          m.metalness = 0.28;
          m.depthWrite = true;
          if ('clearcoat' in m) {
            m.clearcoat = 1.0;
            m.clearcoatRoughness = 0.03;
          }
          if ('envMapIntensity' in m) m.envMapIntensity = 1.9;
        } else {
          if (kind === 'civilian' && m.color) {
            m.color.setRGB(0.68, 0.71, 0.75);
          }
          if (m.map) m.map.anisotropy = Math.min(4, this.maxAnisotropy);
          if (m.normalMap && m.normalScale) m.normalScale.set(1.65, 1.65);
          if ('aoMapIntensity' in m) m.aoMapIntensity = 1.45;
          if (kind === 'civilian') {
            if (typeof m.roughness === 'number') m.roughness = 0.76;
            if (typeof m.metalness === 'number') m.metalness = 0.22;
            if ('clearcoat' in m) {
              m.clearcoat = 0.92;
              m.clearcoatRoughness = 0.08;
            }
          } else {
            if (typeof m.roughness === 'number') m.roughness = Math.max(m.roughness, 0.32);
          }
          if ('envMapIntensity' in m) m.envMapIntensity = 1.65;
        }
        m.needsUpdate = true;
      }
    });

    // Align aircraft nose toward +Z using structural forward vs tail direction
    group.updateMatrixWorld(true);
    let noseObj = rawScene.getObjectByName('Blades_01');
    let tailObj = rawScene.getObjectByName('Screw_02');
    if (kind === 'bell') {
      noseObj = bellGlassNode;
      tailObj = bellStrutNode;
    }
    if (noseObj && tailObj) {
      if (kind === 'bell') {
        this._box.setFromObject(noseObj).getCenter(this._vA);
        this._box.setFromObject(tailObj).getCenter(this._vB);
      } else {
        noseObj.getWorldPosition(this._vA);
        tailObj.getWorldPosition(this._vB);
      }
      const dx = this._vA.x - this._vB.x;
      const dz = this._vA.z - this._vB.z;
      if (dx * dx + dz * dz > 1e-5) {
        modelHolder.rotation.y = -Math.atan2(dx, dz);
      }
    }

    modelHolder.updateMatrixWorld(true);
    this._box.setFromObject(modelHolder);
    this._box.getSize(this._size);
    this._box.getCenter(this._center);

    const maxHoriz = Math.max(this._size.x, this._size.z, 0.001);
    const scale = targetLength / maxHoriz;
    modelHolder.scale.setScalar(scale);
    modelHolder.position.set(
      -this._center.x * scale,
      -this._box.min.y * scale,
      -this._center.z * scale
    );

    modelHolder.updateMatrixWorld(true);
    this._box.setFromObject(modelHolder);
    this._box.getSize(this._size);

    // Split Bell H-13 main blades, Hiller stabilizer flybar head & tail rotor cleanly
    let mainRotorPivot = null;
    let tailRotorPivot = null;
    if (kind === 'bell' && bellPropMesh) {
      const split = splitAndMountBellRotors(bellPropMesh, bellMastHeadMesh, bodyPivot);
      if (split) {
        mainRotorPivot = split.mainRotorPivot;
        tailRotorPivot = split.tailRotorPivot;
        this._disposables.push(...split.disposables);
      }
    }

    // Ground-projected dynamic ContactShadow (scales & softens with altitude AGL)
    const contactShadow = createContactShadowMesh(this._size.x * 1.05, this._size.z * 0.95, 0.70);
    contactShadow.name = `${id}_ContactShadow`;
    contactShadow.position.y = 0.015;
    group.add(contactShadow);
    this._disposables.push(contactShadow.geometry, contactShadow.material);

    const groundY = this.city?.getGroundHeight(pad.position.x, pad.position.z, 80) ?? pad.position.y;
    group.position.set(pad.position.x, groundY, pad.position.z);
    group.rotation.y = initialYaw;
    group.visible = false;
    this.scene.add(group);

    const heli = {
      id,
      label,
      isAircraft: true,
      group,
      bodyPivot,
      contactShadow,
      mixer,
      mainRotorPivot,
      tailRotorPivot,
      yaw: initialYaw,
      yawRate: 0,
      vx: 0,
      vz: 0,
      speed: 0,
      verticalSpeed: 0,
      pitchAngle: 0,
      rollAngle: 0,
      squatOffset: 0,
      squatVel: 0,
      rotorRpm: 0,
      rpmTarget: 0,
      hoverPhase: 0,
      groundY,
      agl: 0,
      wasAirborne: false,
      radius: Math.max(0.95, Math.min(this._size.x, this._size.z) * 0.34),
      halfWidth: Math.max(0.60, this._size.x * 0.34),
      halfLength: Math.max(1.20, this._size.z * 0.5),
      tailClearance: this._size.y * 0.16,
      slopePitch: 0,
      slopeRoll: 0,
      topSpeed,
      isDriven: false
    };

    const initSupport = this._sampleTerrainSupport(heli, pad.position.x, pad.position.z, groundY + 1.5);
    heli.groundY = initSupport.groundY;
    heli.slopePitch = initSupport.slopePitch;
    heli.slopeRoll = initSupport.slopeRoll;
    group.position.y = heli.groundY;
    bodyPivot.rotation.set(heli.slopePitch, 0, heli.slopeRoll);

    this.helicopters.push(heli);
    console.log(
      `[HelicopterManager] Placed ${heli.label} at Helipad (${pad.position.x.toFixed(1)}, ${groundY.toFixed(2)}, ${pad.position.z.toFixed(1)}) | Size: ${this._size.x.toFixed(2)}x${this._size.y.toFixed(2)}x${this._size.z.toFixed(2)}`
    );
  }

  /**
   * Mount an extracted coaxial carrier-deck helicopter (shares carrier material, zero extra GLB/VRAM).
   */
  mountCarrierHelicopter({
    id,
    label,
    carrier,
    bodyGeo,
    upperRotorGeo,
    lowerRotorGeo,
    material,
    localX,
    localZ,
    upperOffsetY,
    lowerOffsetY
  }) {
    if (!carrier?.group || !bodyGeo) return null;

    const group = new THREE.Group();
    group.name = id;
    group.isAircraft = true;

    const bodyPivot = new THREE.Group();
    bodyPivot.name = `${id}_BodyPivot`;
    const bodyMesh = new THREE.Mesh(bodyGeo, material);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    bodyPivot.add(bodyMesh);
    this._disposables.push(bodyGeo);

    let mainRotorPivot = null;
    if (upperRotorGeo) {
      mainRotorPivot = new THREE.Group();
      mainRotorPivot.name = `${id}_MainRotorPivot`;
      mainRotorPivot.position.set(0, upperOffsetY, 0);
      const uMesh = new THREE.Mesh(upperRotorGeo, material);
      uMesh.castShadow = true;
      mainRotorPivot.add(uMesh);
      bodyPivot.add(mainRotorPivot);
      this._disposables.push(upperRotorGeo);
    }

    let coaxLowerPivot = null;
    if (lowerRotorGeo) {
      coaxLowerPivot = new THREE.Group();
      coaxLowerPivot.name = `${id}_CoaxLowerPivot`;
      coaxLowerPivot.position.set(0, lowerOffsetY, 0);
      const lMesh = new THREE.Mesh(lowerRotorGeo, material);
      lMesh.castShadow = true;
      coaxLowerPivot.add(lMesh);
      bodyPivot.add(coaxLowerPivot);
      this._disposables.push(lowerRotorGeo);
    }

    group.add(bodyPivot);
    bodyGeo.computeBoundingBox();
    const bSize = bodyGeo.boundingBox.getSize(new THREE.Vector3());

    const contactShadow = createContactShadowMesh(bSize.x * 1.15, bSize.z * 0.98, 0.62);
    contactShadow.name = `${id}_ContactShadow`;
    contactShadow.position.y = 0.015;
    group.add(contactShadow);
    this._disposables.push(contactShadow.geometry, contactShadow.material);

    const sinC = Math.sin(carrier.yaw);
    const cosC = Math.cos(carrier.yaw);
    const wx = carrier.group.position.x + sinC * localZ + cosC * localX;
    const wz = carrier.group.position.z + cosC * localZ - sinC * localX;
    const deckY = this.city?.getGroundHeight(wx, wz, carrier.group.position.y + 10.0) ?? (carrier.group.position.y + 2.95);

    group.position.set(wx, deckY, wz);
    group.rotation.y = carrier.yaw;
    group.visible = !this.isSuspended;
    this.scene.add(group);

    const heli = {
      id,
      label,
      isAircraft: true,
      group,
      bodyPivot,
      contactShadow,
      mixer: null,
      mainRotorPivot,
      coaxLowerPivot,
      tailRotorPivot: null,
      yaw: carrier.yaw,
      yawRate: 0,
      vx: 0,
      vz: 0,
      speed: 0,
      verticalSpeed: 0,
      pitchAngle: 0,
      rollAngle: 0,
      squatOffset: 0,
      squatVel: 0,
      rotorRpm: 0,
      rpmTarget: 0,
      hoverPhase: 0,
      groundY: deckY,
      agl: 0,
      wasAirborne: false,
      radius: Math.max(1.05, Math.min(bSize.x, bSize.z) * 0.38),
      halfWidth: Math.max(0.75, bSize.x * 0.42),
      halfLength: Math.max(1.3, bSize.z * 0.5),
      tailClearance: bSize.y * 0.2,
      slopePitch: 0,
      slopeRoll: 0,
      boardRadiusSq: 1.70 * 1.70,
      topSpeed: 21.0,
      isDriven: false,
      carrierBoat: carrier,
      carrierLocalX: localX,
      carrierLocalZ: localZ,
      carrierLocalYaw: 0
    };

    this.helicopters.push(heli);
    return heli;
  }

  /**
   * Synchronizes unpiloted helicopters resting on Moskva flight deck with ship motion & waves.
   */
  syncCarrierDeck(carrier, sampleDeckFn) {
    if (!carrier || !sampleDeckFn) return;
    const cp = carrier.group.position;
    const sinC = Math.sin(carrier.yaw);
    const cosC = Math.cos(carrier.yaw);

    for (let i = 0; i < this.helicopters.length; i++) {
      const h = this.helicopters[i];
      if (h.isDriven) continue;

      const hp = h.group.position;
      if (h.carrierBoat === carrier) {
        const wx = cp.x + sinC * h.carrierLocalZ + cosC * h.carrierLocalX;
        const wz = cp.z + cosC * h.carrierLocalZ - sinC * h.carrierLocalX;
        const deckY = sampleDeckFn(wx, wz, cp.y + 8.0);
        if (deckY !== null) {
          hp.set(wx, deckY, wz);
          h.groundY = deckY;
          h.agl = 0;
          h.yaw = carrier.yaw + h.carrierLocalYaw;
          h.group.rotation.y = h.yaw;
        }
      } else if (h.agl <= 0.15) {
        const deckY = sampleDeckFn(hp.x, hp.z, hp.y + 1.0);
        if (deckY !== null && Math.abs(hp.y - deckY) < 0.35) {
          const rx = hp.x - cp.x;
          const rz = hp.z - cp.z;
          h.carrierBoat = carrier;
          h.carrierLocalZ = rx * sinC + rz * cosC;
          h.carrierLocalX = rx * cosC - rz * sinC;
          h.carrierLocalYaw = h.yaw - carrier.yaw;
        }
      }
    }
  }

  /**
   * Toggle visibility temporarily during startup renderer.compile() shader warmup.
   * @param {boolean} enabled
   */
  setShaderWarmup(enabled) {
    for (let i = 0; i < this.helicopters.length; i++) {
      this.helicopters[i].group.visible = Boolean(enabled) || !this.isSuspended;
    }
  }

  /**
   * Suspend or resume helicopters when switching between SafeHouse and City/Airport.
   * @param {boolean} suspended
   */
  setSuspended(suspended) {
    this.isSuspended = Boolean(suspended);
    if (this.isSuspended) {
      this.nearestHeli = null;
      this.exitWarningTimer = 0;
    }
    for (let i = 0; i < this.helicopters.length; i++) {
      this.helicopters[i].group.visible = !this.isSuspended;
    }
  }

  /**
   * Prevent Hero from walking through parked or low-hovering helicopter cabins.
   * @param {THREE.Vector3} pos
   * @param {number} [entityRadius=0.22]
   */
  resolveCollisions(pos, entityRadius = 0.22) {
    if (this.isSuspended) return;
    for (let i = 0; i < this.helicopters.length; i++) {
      const heli = this.helicopters[i];
      if (heli.isDriven && heli.agl > 1.55) continue;
      const hp = heli.group.position;
      if (Math.abs(pos.y - hp.y) > 2.0) continue;
      const dx = pos.x - hp.x;
      const dz = pos.z - hp.z;
      const minDist = entityRadius + heli.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist && distSq > 1e-6) {
        const dist = Math.sqrt(distSq);
        const push = minDist - dist;
        pos.x += (dx / dist) * push;
        pos.z += (dz / dist) * push;
      }
    }
  }

  enterNearestHelicopter(hero, camera) {
    if (!this.nearestHeli || this.activeHeli) return false;

    const heli = this.nearestHeli;
    heli.isDriven = true;
    heli.carrierBoat = null;
    heli.rpmTarget = 0.78;
    this.activeHeli = heli;
    this.nearestHeli = null;
    this.exitWarningTimer = 0;

    hero.setInVehicle(true);
    camera.setVehicleMode('helicopter', heli.group.position, heli.yaw);
    return true;
  }

  _sampleTerrainHeightAt(x, z, refY) {
    const h = this.city?.getGroundHeight(x, z, refY, true) ?? null;
    if (h !== null) return h;
    if (this.oceanSystem?.mesh?.visible) return this.oceanSystem.seaLevel - 1.35;
    return null;
  }

  /**
   * Sample terrain & rooftop support across the helicopter's skids and rear tail boom so landing
   * on sloped hills aligns pitch/roll cleanly to the ground and prevents tail/skid clipping.
   */
  _sampleTerrainSupport(heli, x, z, refY) {
    const fallbackY = heli.groundY ?? 0;
    const yCenter = this._sampleTerrainHeightAt(x, z, refY);
    const base = yCenter !== null ? yCenter : fallbackY;

    const sinY = Math.sin(heli.yaw);
    const cosY = Math.cos(heli.yaw);
    const hl = heli.halfLength || 1.6;
    const hw = heli.halfWidth || 0.7;
    const noseR = hl * 0.42;
    const skidBackR = hl * 0.36;
    const farTailR = hl * 0.88;
    const sideR = hw * 0.75;
    const maxWallJump = 1.05;
    const probeRef = Math.min(refY, base + maxWallJump);

    const clampSlope = (raw, fallback) =>
      raw !== null && raw - base <= maxWallJump ? raw : fallback;

    const yNose = clampSlope(this._sampleTerrainHeightAt(x + sinY * noseR, z + cosY * noseR, probeRef), base);
    const ySkidBack = clampSlope(this._sampleTerrainHeightAt(x - sinY * skidBackR, z - cosY * skidBackR, probeRef), base);
    const yFarTail = clampSlope(this._sampleTerrainHeightAt(x - sinY * farTailR, z - cosY * farTailR, probeRef), ySkidBack);
    const yLeft = clampSlope(this._sampleTerrainHeightAt(x + cosY * sideR, z - sinY * sideR, probeRef), base);
    const yRight = clampSlope(this._sampleTerrainHeightAt(x - cosY * sideR, z + sinY * sideR, probeRef), base);

    const slopePitch = THREE.MathUtils.clamp(Math.atan2(ySkidBack - yNose, noseR + skidBackR), -0.26, 0.26);
    const slopeRoll = THREE.MathUtils.clamp(Math.atan2(yLeft - yRight, 2 * sideR), -0.24, 0.24);

    // Ensure center, both front/back skid contacts, left/right skids, AND far tail boom clear the slope
    const sinP = Math.sin(slopePitch);
    const sinR = Math.sin(slopeRoll);
    const tailClears = heli.tailClearance ?? 0.22;
    const reqFromNose = yNose + noseR * sinP;
    const reqFromSkidBack = ySkidBack - skidBackR * sinP;
    const reqFromLeft = yLeft - sideR * sinR;
    const reqFromRight = yRight + sideR * sinR;
    const reqFromTail = yFarTail - farTailR * sinP - tailClears;

    const avgSkids = (base + yNose + ySkidBack + yLeft + yRight) * 0.2;
    const maxReq = Math.max(base, avgSkids, reqFromNose, reqFromSkidBack, reqFromLeft, reqFromRight, reqFromTail);

    return {
      groundY: maxReq + 0.015,
      slopePitch,
      slopeRoll
    };
  }

  exitActiveHelicopter(hero, camera, forceExit = false) {
    if (!this.activeHeli) return false;

    const heli = this.activeHeli;
    const hp = heli.group.position;
    const support = this._sampleTerrainSupport(heli, hp.x, hp.z, hp.y + 1.1);
    const groundY = support.groundY;
    const agl = hp.y - groundY;

    if (!forceExit && agl > MAX_EXIT_AGL) {
      this.exitWarningTimer = 1.6;
      return false;
    }

    hp.y = groundY;
    heli.groundY = groundY;
    heli.slopePitch = support.slopePitch;
    heli.slopeRoll = support.slopeRoll;
    heli.agl = 0;
    heli.wasAirborne = false;
    heli.vx = 0;
    heli.vz = 0;
    heli.speed = 0;
    heli.yawRate = 0;
    heli.verticalSpeed = 0;
    heli.pitchAngle = support.slopePitch;
    heli.rollAngle = support.slopeRoll;
    heli.squatOffset = 0;
    heli.squatVel = 0;
    heli.bodyPivot.rotation.set(support.slopePitch, 0, support.slopeRoll);
    heli.bodyPivot.position.y = 0;
    heli.contactShadow.position.y = 0.015;
    heli.contactShadow.scale.setScalar(1);
    heli.contactShadow.material.opacity = 0.70;
    heli.isDriven = false;
    heli.rpmTarget = 0;
    this.activeHeli = null;
    this.exitWarningTimer = 0;

    const exitPt = this.city
      ? this.city.resolveAircraftExitPoint(
        hp.x, groundY, hp.z, heli.yaw, heli.halfWidth + 0.48,
        (x, y, z, r) => this._isSpotClear(x, y, z, r), 0.3
      )
      : { x: hp.x + Math.cos(heli.yaw) * (heli.halfWidth + 0.48), y: groundY, z: hp.z - Math.sin(heli.yaw) * (heli.halfWidth + 0.48) };
    hero.exitVehicleAt(exitPt.x, exitPt.y, exitPt.z, heli.yaw);
    camera.setVehicleMode(false, hero.getPosition(), hero.facingYaw);
    return true;
  }

  _isSpotClear(x, y, z, radius) {
    const bvh = this.city?.obstacleBVH;
    if (!bvh) return true;
    const r = radius + 0.25;
    const out = this._clearHit;
    if (bvh.raycast(x, y + 0.55, z, 1, 0, 0, 0, r, out)) return false;
    if (bvh.raycast(x, y + 0.55, z, -1, 0, 0, 0, r, out)) return false;
    if (bvh.raycast(x, y + 0.55, z, 0, 0, 1, 0, r, out)) return false;
    if (bvh.raycast(x, y + 0.55, z, 0, 0, -1, 0, r, out)) return false;
    return true;
  }

  /**
   * Per-frame helicopter interaction, rotor spin inertia, and realistic flight physics.
   * @param {number} dt
   * @param {import('../core/InputManager.js').InputManager} input
   * @param {import('../player/Hero.js').Hero} hero
   * @param {import('../core/Camera.js').Camera} camera
   * @param {boolean} [blockBoard=false]
   * @returns {{ inVehicle: boolean, isAircraft: boolean, vehicleLabel: string, speedKmh: number, altitudeM: number, promptLabel: string|null, customPrompt: string }}
   */
  update(dt, input, hero, camera, blockBoard = false) {
    if (this.isSuspended || this.helicopters.length === 0) {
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

    for (let i = 0; i < this.helicopters.length; i++) {
      this._updateRotors(this.helicopters[i], dt);
    }

    if (this.activeHeli) {
      if (input.consumeKeyPress('KeyE')) {
        this.exitActiveHelicopter(hero, camera, false);
      }
    } else if (!blockBoard && this.nearestHeli && input.consumeKeyPress('KeyE')) {
      this.enterNearestHelicopter(hero, camera);
    }

    if (this.activeHeli) {
      this._updateFlight(this.activeHeli, dt, input, hero);
      const heli = this.activeHeli;
      const alt = Math.max(0, Math.round(heli.agl));
      const speedKmh = Math.round(heli.speed * 5.8);
      const spoolHint = heli.rotorRpm < 0.72
        ? `Spooling Rotors (${Math.round((heli.rotorRpm / 0.72) * 100)}%) &bull; Hold <kbd>Space</kbd> Takeoff`
        : `${heli.label} &bull; ${speedKmh} km/h &bull; Alt ${alt}m &bull; <kbd>Space</kbd> Up <kbd>Shift</kbd> Down &bull; <kbd>E</kbd> Exit`;
      const customPrompt = this.exitWarningTimer > 0
        ? `Descend closer to ground to Exit (<kbd>Shift</kbd>/<kbd>C</kbd>) &bull; Alt ${alt}m`
        : spoolHint;
      return {
        inVehicle: true,
        isAircraft: true,
        vehicleLabel: heli.label,
        speedKmh,
        altitudeM: alt,
        promptLabel: null,
        customPrompt
      };
    }

    const hp = hero.getPosition();
    let bestHeli = null;
    let bestDistSq = BOARD_DISTANCE_SQ;
    for (let i = 0; i < this.helicopters.length; i++) {
      const h = this.helicopters[i];
      const pos = h.group.position;
      if (Math.abs(hp.y - pos.y) > 2.2) continue;
      const dx = hp.x - pos.x;
      const dz = hp.z - pos.z;
      const dSq = dx * dx + dz * dz;
      const limitSq = h.boardRadiusSq || BOARD_DISTANCE_SQ;
      if (dSq < limitSq && dSq < bestDistSq) {
        bestDistSq = dSq;
        bestHeli = h;
      }
    }
    this.nearestHeli = bestHeli;

    return {
      inVehicle: false,
      isAircraft: false,
      vehicleLabel: '',
      speedKmh: 0,
      altitudeM: 0,
      promptLabel: bestHeli ? bestHeli.label : null,
      customPrompt: bestHeli ? `<kbd>E</kbd> Fly ${bestHeli.label}` : ''
    };
  }

  _updateRotors(heli, dt) {
    const rate = heli.rpmTarget > heli.rotorRpm ? 0.95 : 0.35;
    heli.rotorRpm = THREE.MathUtils.lerp(heli.rotorRpm, heli.rpmTarget, 1 - Math.exp(-rate * 2.4 * dt));
    if (heli.rpmTarget === 0 && heli.rotorRpm < 0.004) {
      heli.rotorRpm = 0;
    }

    if (heli.rotorRpm <= 0) return;

    if (heli.mixer) {
      heli.mixer.update(dt * heli.rotorRpm * 3.4);
    }
    if (heli.mainRotorPivot) {
      heli.mainRotorPivot.rotation.y += dt * heli.rotorRpm * 22.0;
    }
    if (heli.coaxLowerPivot) {
      heli.coaxLowerPivot.rotation.y -= dt * heli.rotorRpm * 22.0;
    }
    if (heli.tailRotorPivot) {
      heli.tailRotorPivot.rotation.x += dt * heli.rotorRpm * 29.0;
    }
  }

  _updateFlight(heli, dt, input, hero) {
    const ctrl = input.getMovementInput();
    const hp = heli.group.position;

    const climbCmd = (ctrl.ascend ? 1 : 0) - (ctrl.descend ? 1 : 0);
    const throttle = (ctrl.forward ? 1 : 0) - (ctrl.backward ? 1 : 0);
    const steerInput = (ctrl.left ? 1 : 0) - (ctrl.right ? 1 : 0);

    // 1. Dynamic turbine RPM demand: flight-idle (0.78) -> takeoff/climb boost (1.12)
    const flyingActive = heli.agl > 0.08 || climbCmd > 0;
    heli.rpmTarget = climbCmd > 0 || Math.abs(throttle) > 0 ? 1.12 : (flyingActive ? 0.96 : 0.78);
    const canLift = heli.rotorRpm >= 0.72;

    // 2. Collective vertical thrust + Ground Effect buoyancy cushion (< 2.8m)
    if (climbCmd > 0 && canLift) {
      const groundEffectBoost = heli.agl < 2.8 ? 1.16 : 1.0;
      const climbTarget = (heli.agl < 0.8 ? 5.2 : 9.4) * groundEffectBoost;
      heli.verticalSpeed = THREE.MathUtils.lerp(heli.verticalSpeed, climbTarget, 1 - Math.exp(-3.2 * dt));
    } else if (climbCmd < 0) {
      const landingCushion = heli.agl < 2.6 ? 0.32 + 0.68 * (heli.agl / 2.6) : 1.0;
      heli.verticalSpeed = THREE.MathUtils.lerp(heli.verticalSpeed, -8.8 * landingCushion, 1 - Math.exp(-4.2 * dt));
    } else {
      heli.verticalSpeed *= Math.exp(-4.8 * dt);
      if (Math.abs(heli.verticalSpeed) < 0.03) heli.verticalSpeed = 0;
    }

    // 3. Coordinated rudder yaw + banked turn authority
    const isAirborne = heli.agl > 0.1;
    const speedRatio = Math.min(1, heli.speed / heli.topSpeed);
    const maxYawRate = isAirborne ? (1.45 - speedRatio * 0.35) : (canLift && climbCmd > 0 ? 0.65 : 0.0);
    heli.yawRate = THREE.MathUtils.lerp(heli.yawRate, steerInput * maxYawRate, 1 - Math.exp(-6.2 * dt));

    if (!isAirborne && climbCmd > 0 && heli.rotorRpm > 0.55 && heli.rotorRpm < 0.74) {
      heli.yawRate += 0.16 * dt;
    }

    if (Math.abs(heli.yawRate) > 0.001) {
      heli.yaw += heli.yawRate * dt;
      heli.yaw = Math.atan2(Math.sin(heli.yaw), Math.cos(heli.yaw));
    }

    // 4. World-space cyclic thrust & momentum inertia (vx, vz)
    const sinY = Math.sin(heli.yaw);
    const cosY = Math.cos(heli.yaw);
    if (isAirborne && canLift) {
      const thrustMag = throttle > 0 ? 18.0 : (throttle < 0 ? -9.5 : 0);
      heli.vx += sinY * thrustMag * dt;
      heli.vz += cosY * thrustMag * dt;

      const bankSlide = -heli.yawRate * 2.2;
      heli.vx += cosY * bankSlide * dt;
      heli.vz -= sinY * bankSlide * dt;

      const airDrag = throttle < 0 ? 2.1 : (throttle === 0 ? 1.05 : 0.78);
      const damp = Math.exp(-airDrag * dt);
      heli.vx *= damp;
      heli.vz *= damp;

      const curSpeed = Math.hypot(heli.vx, heli.vz);
      if (curSpeed > heli.topSpeed) {
        const cap = heli.topSpeed / curSpeed;
        heli.vx *= cap;
        heli.vz *= cap;
      }
      heli.speed = Math.hypot(heli.vx, heli.vz);
    } else {
      const skidFriction = Math.exp(-6.5 * dt);
      heli.vx *= skidFriction;
      heli.vz *= skidFriction;
      heli.speed = Math.hypot(heli.vx, heli.vz);
      if (heli.speed < 0.03) {
        heli.vx = 0;
        heli.vz = 0;
        heli.speed = 0;
      }
    }

    // 5. Horizontal displacement + altitude-aware BVH wall sliding
    this._moveDelta.set(heli.vx * dt, 0, heli.vz * dt);
    const rawLen = Math.hypot(this._moveDelta.x, this._moveDelta.z);
    this.city.resolveHorizontalCollision(hp, this._moveDelta, heli.radius);
    if (rawLen > 1e-4 && Math.hypot(this._moveDelta.x, this._moveDelta.z) < rawLen * 0.4) {
      heli.vx *= 0.4;
      heli.vz *= 0.4;
    }
    hp.x += this._moveDelta.x;
    hp.z += this._moveDelta.z;

    const support = this._sampleTerrainSupport(heli, hp.x, hp.z, hp.y + 1.15);
    heli.groundY = support.groundY;
    heli.slopePitch = support.slopePitch;
    heli.slopeRoll = support.slopeRoll;

    // 6. Vertical integration + Skid Touchdown Spring Squat
    hp.y = THREE.MathUtils.clamp(hp.y + heli.verticalSpeed * dt, heli.groundY, MAX_ALTITUDE);
    if (hp.y <= heli.groundY + 0.012 && heli.verticalSpeed < 0) {
      if (heli.wasAirborne && heli.verticalSpeed < -0.9) {
        heli.squatVel = Math.max(-0.42, heli.verticalSpeed * 0.055);
      }
      hp.y = heli.groundY;
      heli.verticalSpeed = 0;
    }
    heli.agl = Math.max(0, hp.y - heli.groundY);
    heli.wasAirborne = heli.agl > 0.14;

    // 7. Authentic rotorcraft attitude, slope-aligned skids & spring suspension
    heli.group.rotation.y = heli.yaw;
    const forwardVel = heli.vx * sinY + heli.vz * cosY;
    const groundBlend = Math.max(0, 1 - heli.agl / 0.45);
    let targetPitch = heli.slopePitch * groundBlend;
    let targetRoll = heli.slopeRoll * groundBlend;
    if (isAirborne) {
      const flightPitch = THREE.MathUtils.clamp(forwardVel / heli.topSpeed, -0.5, 1.0) * 0.23 + throttle * 0.06;
      const flightRoll = THREE.MathUtils.clamp(-heli.yawRate * 0.24 - steerInput * 0.08, -0.40, 0.40);
      targetPitch = THREE.MathUtils.lerp(flightPitch, heli.slopePitch, groundBlend);
      targetRoll = THREE.MathUtils.lerp(flightRoll, heli.slopeRoll, groundBlend);
    } else if (climbCmd > 0 && !canLift) {
      targetPitch = heli.slopePitch - 0.045;
      targetRoll = heli.slopeRoll + Math.sin(heli.rotorRpm * 24.0) * 0.015;
    }

    heli.pitchAngle = THREE.MathUtils.lerp(heli.pitchAngle, targetPitch, 1 - Math.exp(-4.8 * dt));
    heli.rollAngle = THREE.MathUtils.lerp(heli.rollAngle, targetRoll, 1 - Math.exp(-5.4 * dt));
    heli.bodyPivot.rotation.set(heli.pitchAngle, 0, heli.rollAngle);

    if (Math.abs(heli.squatOffset) > 1e-4 || Math.abs(heli.squatVel) > 1e-4) {
      const springForce = -heli.squatOffset * 48.0 - heli.squatVel * 11.0;
      heli.squatVel += springForce * dt;
      heli.squatOffset = THREE.MathUtils.clamp(heli.squatOffset + heli.squatVel * dt, -0.09, 0.04);
      if (Math.abs(heli.squatOffset) < 0.001 && Math.abs(heli.squatVel) < 0.005) {
        heli.squatOffset = 0;
        heli.squatVel = 0;
      }
    }

    if (isAirborne) {
      heli.hoverPhase += dt * 2.8;
      heli.bodyPivot.position.y = Math.sin(heli.hoverPhase) * 0.032 + heli.squatOffset;
    } else {
      heli.bodyPivot.position.y = THREE.MathUtils.lerp(heli.bodyPivot.position.y, heli.squatOffset, 1 - Math.exp(-12 * dt));
    }

    // 8. Ground-projected dynamic contact shadow
    heli.contactShadow.position.y = -(hp.y - heli.groundY) + 0.015;
    const aglFactor = Math.min(1, heli.agl / 32);
    const shadowScale = 1 + aglFactor * 0.9;
    heli.contactShadow.scale.set(shadowScale, shadowScale, 1);
    heli.contactShadow.material.opacity = 0.70 * (1 - aglFactor * 0.88);

    hero.group.position.copy(hp);
  }

  dispose() {
    for (let i = 0; i < this.helicopters.length; i++) {
      const h = this.helicopters[i];
      if (h.mixer) {
        h.mixer.stopAllAction();
        h.mixer.uncacheRoot(h.group);
      }
      this.scene.remove(h.group);
    }
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i].dispose?.();
    }
    this.helicopters = [];
    this._disposables = [];
    this.activeHeli = null;
    this.nearestHeli = null;
  }
}
