import * as THREE from 'three';
import { prepareCleanGeometry, mergeCleanGeometries } from '../systems/AssetLoader.js';

const AIRPORT_SCALE = 4.2;
const TARGET_GROUND_Y = 0.88;
const AIRPORT_CENTER_X = -308;
const AIRPORT_CENTER_Z = 78;
const CONNECTOR_WEST_EDGE_X = -263.0;
const CONNECTOR_Z = 3.4;
const NORTH_HIGHWAY_Z = -38.0;

/**
 * Airport
 * Integrates compressed low_poly_airport.glb beside the City's West perimeter:
 * - Scales & levels runway/apron tarmac flush to city road elevation (y = 0.88m).
 * - Connects seamlessly into both the open West Boulevard (z = -38) and West perimeter edge
 *   using matched City asphalt tone with zero raised curb barriers entering City streets.
 * - Pre-places Helipad ('H') & Runway anchors cleanly for Helicopter and Plane phases.
 * - Exposes structural ground & obstacle meshes to City's unified SpatialBVH.
 */
export class Airport {
  /**
   * @param {THREE.Scene} scene
   * @param {object} gltf - Loaded low_poly_airport GLTF
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, gltf, maxAnisotropy = 4) {
    this.scene = scene;
    this.gltf = gltf;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'ZNightAirport';
    this.model = gltf?.scene || null;

    this.boundingBox = new THREE.Box3();
    this.groundMeshes = [];
    this.obstacleMeshes = [];

    this._disposables = [];
    this._helipads = [];
    this._towerBeaconMat = null;
    this._beaconPhase = 0;

    if (this.model) {
      this._init();
    }
  }

  _init() {
    // Lower ground_1 slightly (-0.022 local) to prevent depth Z-fighting against runway & taxi markings at aerial altitude
    const groundNode = this.model.getObjectByName('ground_1');
    if (groundNode) {
      groundNode.position.y -= 0.022;
    }

    // 1. Scale & auto-align runway/ground surface to TARGET_GROUND_Y (0.88m)
    this.model.scale.setScalar(AIRPORT_SCALE);
    this.model.rotation.y = 0;
    this.model.updateMatrixWorld(true);

    const tarmacBox = new THREE.Box3();
    const tmpBox = new THREE.Box3();
    this.model.traverse((child) => {
      if (!child.isMesh) return;
      const n = (child.name + ' ' + (child.parent?.name || '')).toLowerCase();
      if (n.includes('runway') || n.includes('ground')) {
        tmpBox.setFromObject(child);
        tarmacBox.union(tmpBox);
      }
    });

    const rawBox = new THREE.Box3().setFromObject(this.model);
    const rawCenter = new THREE.Vector3();
    rawBox.getCenter(rawCenter);
    const surfaceY = tarmacBox.isEmpty() ? rawBox.min.y : tarmacBox.max.y;

    this.model.position.set(
      AIRPORT_CENTER_X - rawCenter.x,
      TARGET_GROUND_Y - surfaceY,
      AIRPORT_CENTER_Z - rawCenter.z
    );
    this.model.updateMatrixWorld(true);
    this.group.add(this.model);

    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    const aniso = Math.min(8, this.maxAnisotropy);

    // 2. Classify static meshes & disable static building shadows on mobile for 60 FPS
    let meshCount = 0;
    this.model.traverse((child) => {
      child.matrixAutoUpdate = false;
      child.updateMatrix();
      if (!child.isMesh) return;

      meshCount++;
      child.frustumCulled = true;
      const label = (child.name + ' ' + (child.parent?.name || '')).toLowerCase();
      const isGround = label.includes('ground') || label.includes('runway') || label.includes('base');
      const isLightOrSign = label.includes('light') || label.includes('sign') || label.includes('arrow') || label.includes('curve');

      if (isGround) {
        child.castShadow = false;
        child.receiveShadow = true;
        this.groundMeshes.push(child);
      } else {
        child.castShadow = !isMobile && !isLightOrSign;
        child.receiveShadow = true;
        if (!isLightOrSign) this.obstacleMeshes.push(child);
      }

      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        const isRunwayOverlay = label.includes('runway') || label.includes('yellow') || label.includes('sign');
        const isBaseGround = label.includes('ground') && !isRunwayOverlay;
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          mat.depthWrite = true;
          if (isRunwayOverlay || isBaseGround) {
            mat.polygonOffset = true;
            mat.polygonOffsetFactor = isRunwayOverlay ? -2 : 2;
            mat.polygonOffsetUnits = isRunwayOverlay ? -2 : 2;
          }
          if (mat.map && mat.map.anisotropy < aniso) {
            mat.map.anisotropy = aniso;
          }
        }
      }
    });

    // 3. Build crisp asphalt connector road + apron + Helipad 'H' landing zones
    const airportBounds = new THREE.Box3().setFromObject(this.model);
    this._buildApronAndConnector(airportBounds);
    this._buildRunwayAndHelipads(airportBounds);
    this._buildTowerBeacon(airportBounds);

    this.group.updateMatrixWorld(true);
    this._batchStaticMeshes();

    this.group.traverse((n) => {
      n.matrixAutoUpdate = false;
      n.updateMatrix();
    });
    this.group.updateMatrixWorld(true);
    this.boundingBox.setFromObject(this.group);
    this.scene.add(this.group);

    console.log(
      `[Airport] Placed adjacent to City West Avenue | Meshes: ${meshCount} | Ground: ${this.groundMeshes.length} | Obstacles: ${this.obstacleMeshes.length} | Bounds X[${this.boundingBox.min.x.toFixed(1)}, ${this.boundingBox.max.x.toFixed(1)}] Z[${this.boundingBox.min.z.toFixed(1)}, ${this.boundingBox.max.z.toFixed(1)}]`
    );
  }

  /**
   * Merge Airport static meshes sharing materials & roles (slashes ~85 draw calls down to ~10)
   * while preserving runway/ground/obstacle classifications for BVH and MapSystem.
   */
  _batchStaticMeshes() {
    const groundSet = new Set(this.groundMeshes);
    const obsSet = new Set(this.obstacleMeshes);
    const buckets = new Map();
    const removed = [];

    this.group.traverse((child) => {
      if (!child.isMesh || !child.geometry || Array.isArray(child.material)) return;
      // Leave single-orb blinking beacon untouched so tower beacon stays small
      if (child.material === this._towerBeaconMat) return;
      const mat = child.material;
      const label = (child.name + ' ' + (child.parent?.name || '')).toLowerCase();
      const isGround = groundSet.has(child);
      const isRunway = isGround && (label.includes('runway') || !child.name);
      const isObs = obsSet.has(child);
      const role = isGround ? (isRunway ? 'R' : 'G') : (isObs ? 'O' : 'V');
      const key = `${mat.uuid}_${role}_${child.castShadow ? 1 : 0}`;
      let b = buckets.get(key);
      if (!b) {
        b = { mat, role, castShadow: child.castShadow, receiveShadow: child.receiveShadow, geos: [] };
        buckets.set(key, b);
      }
      b.geos.push(prepareCleanGeometry(child.geometry, child.matrixWorld));
      removed.push(child);
    });

    if (removed.length <= buckets.size) return;
    for (const m of removed) m.parent?.remove(m);

    this.groundMeshes = [];
    this.obstacleMeshes = [];
    let idx = 0;
    for (const b of buckets.values()) {
      const merged = mergeCleanGeometries(b.geos);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, b.mat);
      mesh.name = b.role === 'R' ? `Airport_runway_${idx}` : `Airport_${b.role}_${idx}`;
      idx++;
      mesh.castShadow = b.castShadow;
      mesh.receiveShadow = b.receiveShadow;
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
      this._disposables.push(merged);
      if (b.role === 'R' || b.role === 'G') this.groundMeshes.push(mesh);
      else if (b.role === 'O') this.obstacleMeshes.push(mesh);
    }
  }

  _registerDisposable(geo, mat) {
    if (geo) this._disposables.push(geo);
    if (mat) this._disposables.push(mat);
  }

  _buildApronAndConnector(airportBounds) {
    const roadMat = new THREE.MeshStandardMaterial({
      color: 0x525760,
      roughness: 0.92,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    });
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      roughness: 0.45,
      metalness: 0.1
    });
    this._registerDisposable(null, roadMat);
    this._registerDisposable(null, yellowMat);

    // Apron boulevard & access links sit cleanly West of City perimeter (-263) with zero cross-street curbs
    const entryX = airportBounds.max.x + 2.0;
    const roadWidth = 10.5;

    // 1) East-West access link from outside City West curb (-263, z = 3.4) west onto Airport Apron
    const ewWestX = entryX - 2.0;
    const ewLen = Math.max(12, CONNECTOR_WEST_EDGE_X - ewWestX);
    const ewCenterX = (CONNECTOR_WEST_EDGE_X + ewWestX) * 0.5;
    const ewGeo = new THREE.BoxGeometry(ewLen, 0.06, roadWidth);
    this._registerDisposable(ewGeo, null);
    const ewMesh = new THREE.Mesh(ewGeo, roadMat);
    ewMesh.position.set(ewCenterX, TARGET_GROUND_Y - 0.032, CONNECTOR_Z);
    ewMesh.receiveShadow = true;
    this.group.add(ewMesh);
    this.groundMeshes.push(ewMesh);

    // 2) North-South Airport Frontage Road & Helipad Apron extending North flush to City West Highway (z = -38)
    const nsZStart = Math.min(NORTH_HIGHWAY_Z, airportBounds.min.z);
    const nsZEnd = airportBounds.max.z - 12;
    const nsLen = Math.max(40, nsZEnd - nsZStart);
    const nsCenterZ = (nsZStart + nsZEnd) * 0.5;
    const nsWidth = 14;
    const nsGeo = new THREE.BoxGeometry(nsWidth, 0.06, nsLen);
    this._registerDisposable(nsGeo, null);
    const nsMesh = new THREE.Mesh(nsGeo, roadMat);
    nsMesh.position.set(entryX + 1.5, TARGET_GROUND_Y - 0.034, nsCenterZ);
    nsMesh.receiveShadow = true;
    this.group.add(nsMesh);
    this.groundMeshes.push(nsMesh);

    // Flush yellow dashes strictly on the Airport access lane (x <= -267)
    const dashGeo = new THREE.PlaneGeometry(2.4, 0.2);
    this._registerDisposable(dashGeo, null);
    for (let x = CONNECTOR_WEST_EDGE_X - 4.5; x > entryX; x -= 5.2) {
      const dash = new THREE.Mesh(dashGeo, yellowMat);
      dash.rotation.x = -Math.PI / 2;
      dash.position.set(x, TARGET_GROUND_Y + 0.012, CONNECTOR_Z);
      this.group.add(dash);
    }
  }

  _buildRunwayAndHelipads(airportBounds) {
    const padX = airportBounds.max.x + 4.5;
    const padPositions = [
      { id: 'helipad_north', x: padX, z: AIRPORT_CENTER_Z - 18 },
      { id: 'helipad_south', x: padX, z: AIRPORT_CENTER_Z + 18 }
    ];

    const ringGeo = new THREE.RingGeometry(2.25, 2.6, 28);
    const barVGeo = new THREE.PlaneGeometry(0.36, 2.2);
    const barHGeo = new THREE.PlaneGeometry(1.3, 0.36);
    const padMat = new THREE.MeshBasicMaterial({
      color: 0xeab308,
      side: THREE.DoubleSide
    });
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x1e242b,
      roughness: 0.88,
      metalness: 0.08
    });
    const padCircleGeo = new THREE.CylinderGeometry(2.95, 3.1, 0.07, 28);
    this._registerDisposable(ringGeo, padMat);
    this._registerDisposable(barVGeo, baseMat);
    this._registerDisposable(barHGeo, null);
    this._registerDisposable(padCircleGeo, null);

    for (const pad of padPositions) {
      const base = new THREE.Mesh(padCircleGeo, baseMat);
      base.position.set(pad.x, TARGET_GROUND_Y + 0.02, pad.z);
      base.receiveShadow = true;
      this.group.add(base);
      this.groundMeshes.push(base);

      const ring = new THREE.Mesh(ringGeo, padMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(pad.x, TARGET_GROUND_Y + 0.06, pad.z);
      this.group.add(ring);

      const leftBar = new THREE.Mesh(barVGeo, padMat);
      leftBar.rotation.x = -Math.PI / 2;
      leftBar.position.set(pad.x - 0.68, TARGET_GROUND_Y + 0.061, pad.z);
      this.group.add(leftBar);

      const rightBar = new THREE.Mesh(barVGeo, padMat);
      rightBar.rotation.x = -Math.PI / 2;
      rightBar.position.set(pad.x + 0.68, TARGET_GROUND_Y + 0.061, pad.z);
      this.group.add(rightBar);

      const midBar = new THREE.Mesh(barHGeo, padMat);
      midBar.rotation.x = -Math.PI / 2;
      midBar.position.set(pad.x, TARGET_GROUND_Y + 0.061, pad.z);
      this.group.add(midBar);

      this._helipads.push({
        id: pad.id,
        position: new THREE.Vector3(pad.x, TARGET_GROUND_Y + 0.055, pad.z),
        yaw: -Math.PI / 2,
        radius: 2.95
      });
    }
  }

  _buildTowerBeacon(airportBounds) {
    const orbGeo = new THREE.SphereGeometry(0.32, 10, 8);
    this._towerBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
    this._registerDisposable(orbGeo, this._towerBeaconMat);

    const towerObj = this.model.getObjectByName('tower_8');
    let bx = (airportBounds.min.x + airportBounds.max.x) * 0.5;
    let by = airportBounds.max.y + 0.35;
    let bz = AIRPORT_CENTER_Z;
    if (towerObj) {
      const tBox = new THREE.Box3().setFromObject(towerObj);
      const tCenter = new THREE.Vector3();
      tBox.getCenter(tCenter);
      bx = tCenter.x;
      by = tBox.max.y + 0.28;
      bz = tCenter.z;
    }

    const orb = new THREE.Mesh(orbGeo, this._towerBeaconMat);
    orb.position.set(bx, by, bz);
    this.group.add(orb);
  }

  update(dt, isNight = false) {
    if (!this._towerBeaconMat) return;
    this._beaconPhase += dt * (isNight ? 4.2 : 2.0);
    const pulse = 0.35 + 0.65 * Math.max(0, Math.sin(this._beaconPhase));
    this._towerBeaconMat.color.setRGB(pulse, 0.08 * pulse, 0.08 * pulse);
  }

  setActive(active) {
    this.group.visible = Boolean(active);
  }

  containsPoint(pos) {
    if (!pos) return false;
    return (
      pos.x >= this.boundingBox.min.x &&
      pos.x <= this.boundingBox.max.x &&
      pos.z >= this.boundingBox.min.z &&
      pos.z <= this.boundingBox.max.z
    );
  }

  getHelipadAnchors() {
    return this._helipads;
  }

  dispose() {
    this.scene.remove(this.group);
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i].dispose?.();
    }
    this._disposables = [];
    this.groundMeshes = [];
    this.obstacleMeshes = [];
  }
}
