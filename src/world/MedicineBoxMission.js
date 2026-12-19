import * as THREE from 'three';
import { isSpotOpen } from './CityPickupUtils.js';

const SECTORS = [
  [-250, 255, -610, -100],
  [-360, 255, -60, 280],
  [60, 545, 345, 550],
  [-1360, -120, -1400, 120]
];

/**
 * Lightweight 4-box objective: spawns 4 normalized medicine_box.glb crates
 * at fresh random far-apart spots across the world, collected 1-by-1 and reset on death.
 */
export class MedicineBoxMission {
  constructor(scene, city, carManager, oceanSystem = null, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.carManager = carManager;
    this.oceanSystem = oceanSystem;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'MedicineBoxMissionGroup';
    this.scene.add(this.group);

    this.boxes = [];
    this.collectedCount = 0;
    this.totalBoxes = 4;
    this.isSuspended = false;
    this.nearestBox = null;
    this.onCollect = null;
    this._hit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._pulse = 0;
  }

  init(boxGltf) {
    const src = boxGltf?.scene;
    if (!src) return;
    src.updateMatrixWorld(true);
    const tpl = src.clone(true);
    tpl.traverse((n) => {
      if (!n.isMesh) return;
      n.castShadow = false;
      n.receiveShadow = true;
      const m = n.material;
      if (m && !Array.isArray(m)) {
        if (m.emissive) { m.emissive.setHex(0x0f2d1e); m.emissiveIntensity = 0.2; }
        if (m.map) m.map.anisotropy = Math.min(4, this.maxAnisotropy);
      }
    });

    const b = new THREE.Box3().setFromObject(tpl);
    const s = new THREE.Vector3();
    const c = new THREE.Vector3();
    b.getSize(s);
    b.getCenter(c);
    const scale = 0.40 / Math.max(s.x, s.y, s.z, 1e-4);
    tpl.scale.multiplyScalar(scale);
    tpl.position.set(-c.x * scale, -b.min.y * scale, -c.z * scale);

    const ringGeo = new THREE.RingGeometry(0.32, 0.41, 20).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide, transparent: true, opacity: 0.78, depthWrite: false });

    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const wrap = new THREE.Group();
      wrap.add(tpl.clone(true));
      g.add(wrap);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.y = 0.03;
      g.add(ring);
      g.visible = false;
      this.group.add(g);
      this.boxes.push({ index: i, group: g, ring, x: 0, y: 0, z: 0, collected: false });
    }
    this.randomizeBoxes();
  }

  _pickSpotIn(sec, chosen, minSepSq, spawn) {
    const bb = this.city.boundingBox;
    const x0 = Math.max(bb.min.x + 12, sec[0]);
    const x1 = Math.min(bb.max.x - 12, sec[1]);
    const z0 = Math.max(bb.min.z + 12, sec[2]);
    const z1 = Math.min(bb.max.z - 12, sec[3]);
    for (let t = 0; t < 120; t++) {
      const x = x0 + Math.random() * (x1 - x0);
      const z = z0 + Math.random() * (z1 - z0);
      if ((x - spawn.x) ** 2 + (z - spawn.z) ** 2 < 1764) continue;
      if (this.city.isIslandPoint?.(x, z) || this.oceanSystem?.isExteriorSeaPoint?.(x, z)) continue;
      if (chosen.some((p) => (x - p.x) ** 2 + (z - p.z) ** 2 < minSepSq)) continue;
      const gy = this.city.getGroundHeight(x, z, 60, false);
      if (gy === null || gy < 0.82 || gy > 14.0 || !isSpotOpen(this.city, this.carManager, x, gy, z, this._hit)) continue;
      const h = this.city.getGroundHeight(x + 0.4, z, gy + 1, false);
      if (h !== null && Math.abs(h - gy) <= 0.14) return { x, y: gy, z };
    }
    return null;
  }

  randomizeBoxes() {
    if (!this.boxes.length || !this.city?.boundingBox) return;
    this.collectedCount = 0;
    this.nearestBox = null;
    const spawn = this.city.getStreetSpawnPoint();
    const secs = SECTORS.slice().sort(() => Math.random() - 0.5);
    const chosen = [];
    for (let i = 0; i < 4; i++) {
      const pt = this._pickSpotIn(secs[i], chosen, 200 * 200, spawn)
        || this._pickSpotIn([-1360, 545, -1400, 550], chosen, 140 * 140, spawn)
        || { x: 40 + i * 70, y: 1.6, z: 40 - i * 50 };
      chosen.push(pt);
      const b = this.boxes[i];
      b.x = pt.x; b.y = pt.y; b.z = pt.z; b.collected = false;
      b.group.position.set(b.x, b.y, b.z);
      b.group.rotation.y = Math.random() * Math.PI * 2;
      b.group.visible = false;
      b.group.updateMatrixWorld(true);
    }
  }

  setShaderWarmup(on) {
    this.group.visible = true;
    for (const b of this.boxes) b.group.visible = Boolean(on);
  }

  setSuspended(s) {
    this.isSuspended = Boolean(s);
    this.group.visible = !this.isSuspended;
    if (this.isSuspended) {
      this.nearestBox = null;
      for (const b of this.boxes) b.group.visible = false;
    }
  }

  _collect(b) {
    b.collected = true;
    b.group.visible = false;
    this.collectedCount++;
    if (this.nearestBox === b) this.nearestBox = null;
    this.onCollect?.(this.collectedCount, this.totalBoxes);
  }

  update(dt, hero, input, focusPos, allowE = true, inVehicle = false) {
    if (this.isSuspended || !hero || !focusPos || !this.boxes.length) return (this.nearestBox = null);
    this._pulse += dt * 3.4;
    const pulse = 0.9 + Math.sin(this._pulse) * 0.14;
    const hp = hero.getPosition();
    let near = null;
    let bestSq = 2.45 * 2.45;

    for (const b of this.boxes) {
      if (b.collected) { b.group.visible = false; continue; }
      const vis = (focusPos.x - b.x) ** 2 + (focusPos.z - b.z) ** 2 <= 98 * 98;
      b.group.visible = vis;
      if (!vis) continue;
      b.ring.scale.setScalar(pulse);
      if (!inVehicle && (hp.x - b.x) ** 2 + (hp.z - b.z) ** 2 <= 1.35 * 1.35 && Math.abs(hp.y - b.y) <= 1.8) {
        this._collect(b); continue;
      }
      const d2 = (focusPos.x - b.x) ** 2 + (focusPos.z - b.z) ** 2;
      if (d2 < bestSq && Math.abs(focusPos.y - b.y) <= 2.4) { bestSq = d2; near = b; }
    }

    this.nearestBox = near;
    if (near && allowE && input?.consumeKeyPress('KeyE')) { this._collect(near); return null; }
    return near;
  }

  dispose() {
    if (this.group.parent) this.group.parent.remove(this.group);
    const geos = new Set(), mats = new Set();
    this.group.traverse((n) => {
      if (!n.isMesh) return;
      if (n.geometry && !geos.has(n.geometry)) { geos.add(n.geometry); n.geometry.dispose(); }
      const ms = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of ms) {
        if (m && !mats.has(m)) { mats.add(m); m.map?.dispose?.(); m.dispose?.(); }
      }
    });
    this.boxes.length = 0;
    this.nearestBox = null;
  }
}
