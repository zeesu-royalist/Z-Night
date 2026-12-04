import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

let cachedWoodTex = null;
let cachedSlateTex = null;
let cachedWarmGlowTex = null;

function getWoodTexture() {
  if (cachedWoodTex) return cachedWoodTex;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#5a3e28';
  ctx.fillRect(0, 0, 256, 512);

  for (let i = 0; i < 220; i++) {
    const x = (i * 19) % 256;
    const alpha = 0.04 + ((i * 37) % 10) * 0.008;
    ctx.fillStyle = i % 2 === 0 ? `rgba(28, 16, 8, ${alpha})` : `rgba(115, 82, 54, ${alpha})`;
    ctx.fillRect(x, 0, 1 + (i % 3), 512);
  }
  ctx.fillStyle = 'rgba(20, 12, 6, 0.25)';
  for (const y of [130, 256, 382]) {
    ctx.fillRect(0, y, 256, 2);
  }

  cachedWoodTex = new THREE.CanvasTexture(canvas);
  cachedWoodTex.colorSpace = THREE.SRGBColorSpace;
  return cachedWoodTex;
}

function getBrushedSlateTexture() {
  if (cachedSlateTex) return cachedSlateTex;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#2b323d';
  ctx.fillRect(0, 0, 256, 512);

  for (let i = 0; i < 180; i++) {
    const y = (i * 23) % 512;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(0, y, 256, 1 + (i % 2));
  }

  cachedSlateTex = new THREE.CanvasTexture(canvas);
  cachedSlateTex.colorSpace = THREE.SRGBColorSpace;
  return cachedSlateTex;
}

function getWarmGlowTexture() {
  if (cachedWarmGlowTex) return cachedWarmGlowTex;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(64, 16, 4, 64, 48, 62);
  g.addColorStop(0, 'rgba(255, 224, 175, 0.55)');
  g.addColorStop(0.5, 'rgba(255, 210, 145, 0.18)');
  g.addColorStop(1, 'rgba(255, 200, 125, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);

  cachedWarmGlowTex = new THREE.CanvasTexture(canvas);
  cachedWarmGlowTex.colorSpace = THREE.SRGBColorSpace;
  return cachedWarmGlowTex;
}

/**
 * DoorBuilder
 * Builds a realistic architectural entry/exit door batched by material (low draw calls,
 * zero global scene PointLight overhead) with wood/slate textures, frosted sidelight,
 * granite threshold step, keypad, and warm baked sconce halo.
 */
export function createModernDoor({
  width = 0.64,
  height = 1.16,
  isInteriorExit = true
} = {}) {
  const rawGroup = new THREE.Group();

  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.42, metalness: 0.58 });
  const doorMat = new THREE.MeshStandardMaterial({
    map: isInteriorExit ? getWoodTexture() : getBrushedSlateTexture(),
    roughness: isInteriorExit ? 0.55 : 0.46,
    metalness: isInteriorExit ? 0.06 : 0.35
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xd0d5dd, roughness: 0.24, metalness: 0.9 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xd6a656, roughness: 0.32, metalness: 0.85 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: isInteriorExit ? 0xffebd1 : 0xffe4b8,
    emissive: isInteriorExit ? 0xd49c54 : 0xe09f48,
    emissiveIntensity: isInteriorExit ? 0.52 : 0.48,
    roughness: 0.22,
    metalness: 0.08,
    transparent: true,
    opacity: 0.88
  });
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x525760, roughness: 0.85, metalness: 0.05 });

  const frameThick = 0.052;
  const frameDepth = 0.11;
  const sidelightW = 0.11;
  const leafWidth = width - sidelightW - 0.032;

  const addPart = (geo, mat, x, y, z, rx = 0, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rx !== 0) m.rotation.x = rx;
    m.castShadow = cast;
    m.receiveShadow = true;
    rawGroup.add(m);
  };

  if (!isInteriorExit) {
    addPart(new THREE.BoxGeometry(width + 0.18, 0.15, 0.34), stoneMat, 0, -0.06, 0.09);
  }
  addPart(new THREE.BoxGeometry(width + 0.09, 0.014, frameDepth + 0.04), trimMat, 0, 0.008, 0, 0, false);

  // Frame posts, header, mullion, canopy, sconce housing
  const jambGeo = new THREE.BoxGeometry(frameThick, height + frameThick, frameDepth);
  addPart(jambGeo, frameMat, -width * 0.5 - frameThick * 0.5, (height + frameThick) * 0.5, 0);
  addPart(jambGeo, frameMat, width * 0.5 + frameThick * 0.5, (height + frameThick) * 0.5, 0);
  addPart(new THREE.BoxGeometry(width + frameThick * 2, frameThick * 1.25, frameDepth + 0.015), frameMat, 0, height + frameThick * 0.55, 0);
  addPart(new THREE.BoxGeometry(0.03, height, frameDepth * 0.85), frameMat, width * 0.5 - sidelightW - 0.015, height * 0.5, 0, 0, false);
  addPart(new THREE.BoxGeometry(0.18, 0.024, 0.042), frameMat, 0, height + frameThick + 0.018, isInteriorExit ? 0.04 : 0.14, 0, false);

  if (!isInteriorExit) {
    addPart(new THREE.BoxGeometry(width + 0.24, 0.028, 0.28), frameMat, 0, height + frameThick + 0.03, 0.12);
    addPart(new THREE.BoxGeometry(0.035, 0.055, 0.018), frameMat, width * 0.5 + frameThick * 0.5, height * 0.48, frameDepth * 0.5 + 0.008, 0, false);
    addPart(new THREE.BoxGeometry(0.014, 0.008, 0.006), new THREE.MeshBasicMaterial({ color: 0x34d399 }), width * 0.5 + frameThick * 0.5, height * 0.495, frameDepth * 0.5 + 0.017, 0, false);
  }

  // Frosted sidelight & sconce bulb
  addPart(new THREE.BoxGeometry(sidelightW - 0.014, height - 0.035, 0.018), glassMat, width * 0.5 - sidelightW * 0.5, height * 0.5, 0, 0, false);
  addPart(new THREE.BoxGeometry(0.15, 0.01, 0.028), glassMat, 0, height + frameThick + 0.008, isInteriorExit ? 0.04 : 0.14, 0, false);

  // Door leaf, inlays, plaque, handle
  const leafOffsetX = -(sidelightW + 0.03) * 0.5;
  addPart(new THREE.BoxGeometry(leafWidth, height - 0.012, 0.042), doorMat, leafOffsetX, height * 0.5, -0.008);

  const inlayGeo = new THREE.BoxGeometry(leafWidth - 0.04, 0.009, 0.046);
  for (const fracY of [0.26, 0.5, 0.74]) {
    addPart(inlayGeo, trimMat, leafOffsetX, height * fracY, -0.008, 0, false);
  }
  addPart(new THREE.BoxGeometry(0.085, 0.032, 0.008), brassMat, leafOffsetX, height * 0.65, 0.016, 0, false);

  const handleX = leafOffsetX + leafWidth * 0.34;
  const handleY = height * 0.44;
  addPart(new THREE.BoxGeometry(0.028, 0.088, 0.05), trimMat, handleX, handleY, -0.008, 0, false);
  const stemGeo = new THREE.CylinderGeometry(0.007, 0.007, 0.028, 8);
  const leverGeo = new THREE.BoxGeometry(0.066, 0.012, 0.011);
  for (const sideZ of [-1, 1]) {
    addPart(stemGeo, trimMat, handleX, handleY + 0.014, -0.008 + sideZ * 0.034, Math.PI / 2, false);
    addPart(leverGeo, trimMat, handleX - 0.025, handleY + 0.014, -0.008 + sideZ * 0.049, 0, false);
  }

  // Coir doormat
  addPart(
    new THREE.BoxGeometry(width - 0.04, 0.01, 0.24),
    new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 0.95, metalness: 0.02 }),
    0, 0.008, 0.22, 0, false
  );

  // Batch static door parts by material so each door is <= 8 draw calls
  rawGroup.updateMatrixWorld(true);
  const groups = new Map();
  rawGroup.traverse((child) => {
    if (!child.isMesh) return;
    const mat = child.material;
    let bucket = groups.get(mat.uuid);
    if (!bucket) {
      bucket = { mat, geos: [], cast: false };
      groups.set(mat.uuid, bucket);
    }
    if (child.castShadow) bucket.cast = true;
    const g = child.geometry.clone();
    g.applyMatrix4(child.matrixWorld);
    bucket.geos.push(g.index ? g.toNonIndexed() : g);
    child.geometry.dispose();
  });

  const finalGroup = new THREE.Group();
  finalGroup.name = isInteriorExit ? 'SafeHouseExitDoor' : 'SafeHouseEntranceGate';
  for (const b of groups.values()) {
    const merged = mergeGeometries(b.geos, false);
    b.geos.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, b.mat);
      mesh.castShadow = b.cast;
      mesh.receiveShadow = true;
      finalGroup.add(mesh);
    }
  }

  // Zero-cost baked warm overhead light halo on front door surface (replaces expensive global PointLight)
  const halo = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 0.85, height * 0.65),
    new THREE.MeshBasicMaterial({
      map: getWarmGlowTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.72
    })
  );
  halo.position.set(0, height * 0.72, 0.022);
  finalGroup.add(halo);

  return finalGroup;
}
