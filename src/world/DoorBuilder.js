import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const texCache = {};

function makeDoorTexture(isWood) {
  const key = isWood ? 'wood' : 'steel';
  if (texCache[key]) return texCache[key];
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d');

  ctx.fillStyle = isWood ? '#6c472b' : '#262b33';
  ctx.fillRect(0, 0, 256, 512);

  // Fine natural wood grain / brushed steel streaks
  for (let i = 0; i < 240; i++) {
    const pos = (i * 29) % (isWood ? 256 : 512);
    const a = 0.03 + ((i * 17) % 8) * 0.008;
    ctx.fillStyle = i % 2 ? `rgba(255,245,230,${a * 0.55})` : `rgba(12,10,8,${a * 1.3})`;
    if (isWood) ctx.fillRect(pos, 0, 1 + (i % 3), 512);
    else ctx.fillRect(0, pos, 256, 1 + (i % 2));
  }

  // Subtle recessed architectural stile/panel shadow lines & edge AO
  ctx.strokeStyle = isWood ? 'rgba(24,14,7,0.42)' : 'rgba(10,12,16,0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(20, 22, 216, 468);
  ctx.strokeStyle = isWood ? 'rgba(255,225,195,0.10)' : 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(22, 24, 212, 464);

  const edge = ctx.createLinearGradient(0, 0, 256, 0);
  edge.addColorStop(0, 'rgba(0,0,0,0.28)');
  edge.addColorStop(0.08, 'rgba(0,0,0,0)');
  edge.addColorStop(0.92, 'rgba(0,0,0,0)');
  edge.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, 256, 512);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return (texCache[key] = tex);
}

function makeFrostedGlassTexture() {
  if (texCache.glass) return texCache.glass;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#9fb0c2');
  g.addColorStop(0.5, '#c8d4e0');
  g.addColorStop(1, '#8fa0b2');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 256);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  for (let y = 16; y < 248; y += 22) ctx.fillRect(4, y, 56, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return (texCache.glass = tex);
}

/**
 * Builds a sleek, low-draw-call architectural door with recessed anodized casing,
 * frosted sidelight glazing, brushed steel pull-bar hardware, and hairline threshold sill.
 */
export function createModernDoor({ width = 0.64, height = 1.16, isInteriorExit = true, classic = false } = {}) {
  const tmp = new THREE.Group();
  const frameMat = new THREE.MeshStandardMaterial({
    color: classic ? 0x3b2c22 : 0x16191e,
    roughness: classic ? 0.78 : 0.36,
    metalness: classic ? 0.12 : 0.72
  });
  const useWood = isInteriorExit || classic;
  const leafMat = new THREE.MeshStandardMaterial({
    map: makeDoorTexture(useWood),
    roughness: useWood ? 0.55 : 0.38,
    metalness: useWood ? 0.06 : 0.42
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: classic ? 0xb5945b : 0xcbd2db,
    roughness: classic ? 0.34 : 0.22,
    metalness: 0.88
  });
  const glassMat = new THREE.MeshStandardMaterial({
    map: makeFrostedGlassTexture(),
    color: 0xdbe6f0,
    roughness: 0.25,
    metalness: 0.15,
    transparent: true,
    opacity: 0.78
  });

  const ft = classic ? 0.032 : 0.024;
  const fd = classic ? 0.06 : 0.095;
  const sideW = classic ? 0 : width * 0.14;
  const leafW = classic ? width : (width - sideW - 0.02);
  const leafX = classic ? 0 : -(sideW + 0.015) * 0.5;

  const add = (geo, mat, x, y, z, rx = 0, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rx) m.rotation.x = rx;
    m.castShadow = cast;
    m.receiveShadow = true;
    tmp.add(m);
  };

  // Slim architectural perimeter casing + threshold sill
  const jambGeo = new THREE.BoxGeometry(ft, height + ft, fd);
  add(jambGeo, frameMat, -width * 0.5 - ft * 0.5, (height + ft) * 0.5, 0);
  add(jambGeo, frameMat, width * 0.5 + ft * 0.5, (height + ft) * 0.5, 0);
  add(new THREE.BoxGeometry(width + ft * 2, ft * 1.15, fd + 0.008), frameMat, 0, height + ft * 0.55, 0);
  if (!classic) {
    add(new THREE.BoxGeometry(0.018, height, fd * 0.8), frameMat, width * 0.5 - sideW - 0.01, height * 0.5, -0.006, 0, false);
  }
  add(new THREE.BoxGeometry(width + 0.03, 0.008, fd + 0.03), classic ? frameMat : metalMat, 0, 0.004, 0.006, 0, false);

  if (!isInteriorExit && !classic) {
    // Low stone entry plinth, slim rain canopy & smart keypad
    add(new THREE.BoxGeometry(width + 0.14, 0.07, 0.26), new THREE.MeshStandardMaterial({ color: 0x454952, roughness: 0.88, metalness: 0.04 }), 0, -0.03, 0.08);
    add(new THREE.BoxGeometry(width + 0.16, 0.018, 0.20), frameMat, 0, height + ft + 0.012, 0.09);
    add(new THREE.BoxGeometry(0.026, 0.044, 0.012), frameMat, width * 0.5 + ft * 0.5, height * 0.48, fd * 0.5 + 0.006, 0, false);
  } else if (classic) {
    // Subtle sandstone stoop matching historic European ground floor
    add(new THREE.BoxGeometry(width + 0.10, 0.05, 0.18), new THREE.MeshStandardMaterial({ color: 0xb7afa3, roughness: 0.90, metalness: 0.02 }), 0, -0.025, 0.05, 0, false);
  }

  // Recessed walnut/steel door leaf + optional vertical sidelight glass
  add(new THREE.BoxGeometry(leafW, height - 0.008, 0.036), leafMat, leafX, height * 0.5, -0.012);
  if (!classic) {
    add(new THREE.BoxGeometry(sideW - 0.01, height - 0.02, 0.012), glassMat, width * 0.5 - sideW * 0.5, height * 0.5, -0.018, 0, false);
  }

  // Full-height modern cylindrical pull-bar + deadbolt cylinder + recessed backplate
  const hx = leafX + leafW * 0.36;
  const barH = height * 0.34;
  const barY = height * 0.47;
  const standGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.026, 8);
  add(new THREE.CylinderGeometry(0.008, 0.008, barH, 10), metalMat, hx, barY, 0.034, 0, false);
  add(standGeo, metalMat, hx, barY + barH * 0.36, 0.020, Math.PI / 2, false);
  add(standGeo, metalMat, hx, barY - barH * 0.36, 0.020, Math.PI / 2, false);
  add(new THREE.CylinderGeometry(0.009, 0.009, 0.010, 12), metalMat, hx, height * 0.58, 0.009, Math.PI / 2, false);

  // Batch into <= 4 static draw calls grouped by material
  tmp.updateMatrixWorld(true);
  const buckets = new Map();
  tmp.traverse((c) => {
    if (!c.isMesh) return;
    let b = buckets.get(c.material.uuid);
    if (!b) buckets.set(c.material.uuid, (b = { mat: c.material, geos: [], cast: false }));
    if (c.castShadow) b.cast = true;
    const g = c.geometry.clone();
    g.applyMatrix4(c.matrixWorld);
    buckets.get(c.material.uuid).geos.push(g.index ? g.toNonIndexed() : g);
    c.geometry.dispose();
  });

  const out = new THREE.Group();
  out.name = isInteriorExit ? 'SafeHouseExitDoor' : 'SafeHouseEntranceGate';
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.geos, false);
    b.geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = true;
    out.add(mesh);
  }
  return out;
}
