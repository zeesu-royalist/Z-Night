import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const DECK_NX = 28;
const DECK_NZ = 100;
const DECK_MIN_X = -4.5;
const DECK_MAX_X = 4.5;
const DECK_MIN_Z = -23.5;
const DECK_MAX_Z = 20.8;
const DECK_OBSTACLE = -999.0;
const HELI_SCALE_BOOST = 1.38;

function makeBucket() {
  return { pos: [], norm: [], uv: [] };
}

function buildCenteredGeo(bucket, ox, oy, oz, scaleMul = 1) {
  if (bucket.pos.length === 0) return null;
  const p = bucket.pos;
  for (let i = 0; i < p.length; i += 3) {
    p[i] = (p[i] - ox) * scaleMul;
    p[i + 1] = (p[i + 1] - oy) * scaleMul;
    p[i + 2] = (p[i + 2] - oz) * scaleMul;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  if (bucket.norm.length) geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.norm, 3));
  if (bucket.uv.length) geo.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uv, 2));
  geo.computeBoundingBox();
  return geo;
}

/**
 * Splits Moskva's 4 built-in Kamov Ka-25 deck helicopters (`Object_5`) cleanly into:
 * fuselage + counter-rotating upper & lower coaxial rotors centered strictly on mast shaft XY,
 * scaled up by `HELI_SCALE_BOOST` (`~3.8m`) and removes static duplicates from hull.
 */
function extractCarrierHelis(normalizedRoot, alignPivot) {
  let obj5 = null;
  alignPivot.traverse((n) => {
    if (n.isMesh && n.name === 'Object_5') obj5 = n;
  });
  if (!obj5?.geometry) return [];

  normalizedRoot.updateMatrixWorld(true);
  const src = obj5.geometry;
  const posAttr = src.attributes.position;
  const normAttr = src.attributes.normal;
  const uvAttr = src.attributes.uv;
  const idx = src.index;
  const triCount = idx ? idx.count / 3 : posAttr.count / 3;

  const rawToNorm = obj5.matrixWorld;
  const normMat = new THREE.Matrix3().getNormalMatrix(rawToNorm);
  const invScale = 1 / (alignPivot.scale.x || 1);
  const apPos = alignPivot.position;

  const vTmp = new THREE.Vector3();
  const nTmp = new THREE.Vector3();
  const zCuts = [-0.52, -0.82, -1.12];

  // Pass 1: find exact vertical mast shaft XZ per helicopter (narrow shaft rings around y = 0.22..0.24)
  const mast = Array.from({ length: 4 }, () => ({ sx: 0, sz: 0, n: 0, bx: 0, bz: 0, bn: 0 }));
  for (let t = 0; t < triCount; t++) {
    let minX = 9, maxX = -9, minZ = 9, maxZ = -9, sy = 0, sz = 0, sx = 0;
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
      vTmp.fromBufferAttribute(posAttr, vi).applyMatrix4(rawToNorm);
      const ry = (vTmp.y - apPos.y) * invScale;
      const rz = (vTmp.z - apPos.z) * invScale;
      const rx = (vTmp.x - apPos.x) * invScale;
      sx += rx; sy += ry; sz += rz;
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (rz < minZ) minZ = rz;
      if (rz > maxZ) maxZ = rz;
    }
    const cy = sy / 3;
    const cz = sz / 3;
    const bi = cz > zCuts[0] ? 0 : (cz > zCuts[1] ? 1 : (cz > zCuts[2] ? 2 : 3));
    const m = mast[bi];
    const span = Math.max(maxX - minX, maxZ - minZ);
    if (cy >= 0.220 && cy <= 0.236 && span < 0.008) {
      m.sx += sx / 3;
      m.sz += cz;
      m.n++;
    } else if (cy >= 0.224) {
      m.bx += sx / 3;
      m.bz += cz;
      m.bn++;
    }
  }

  const shaftRaw = mast.map((m) => ({
    x: m.n > 0 ? m.sx / m.n : (m.bn > 0 ? m.bx / m.bn : 0),
    z: m.n > 0 ? m.sz / m.n : (m.bn > 0 ? m.bz / m.bn : 0)
  }));

  // Pass 2: assign every triangle cleanly into body, lower coaxial rotor, or upper coaxial rotor
  const helis = Array.from({ length: 4 }, (_, i) => ({
    id: `ka25_carrier_${i + 1}`,
    label: `Ka-25 Naval #${i + 1}`,
    body: makeBucket(),
    upper: makeBucket(),
    lower: makeBucket(),
    minY: Infinity,
    upperY: Infinity,
    lowerY: Infinity,
    shaftNormX: shaftRaw[i].x * alignPivot.scale.x + apPos.x,
    shaftNormZ: shaftRaw[i].z * alignPivot.scale.z + apPos.z
  }));

  const triP = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const triN = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const triUV = [[0, 0], [0, 0], [0, 0]];

  for (let t = 0; t < triCount; t++) {
    let rawSx = 0, rawSy = 0, rawSz = 0;
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
      vTmp.fromBufferAttribute(posAttr, vi).applyMatrix4(rawToNorm);
      triP[k].copy(vTmp);
      rawSx += (vTmp.x - apPos.x) * invScale;
      rawSy += (vTmp.y - apPos.y) * invScale;
      rawSz += (vTmp.z - apPos.z) * invScale;
      if (normAttr) {
        nTmp.fromBufferAttribute(normAttr, vi).applyMatrix3(normMat).normalize();
        triN[k].copy(nTmp);
      }
      if (uvAttr) {
        triUV[k][0] = uvAttr.getX(vi);
        triUV[k][1] = uvAttr.getY(vi);
      }
    }

    const cx = rawSx / 3;
    const cy = rawSy / 3;
    const cz = rawSz / 3;
    const bi = cz > zCuts[0] ? 0 : (cz > zCuts[1] ? 1 : (cz > zCuts[2] ? 2 : 3));
    const h = helis[bi];
    const distMast = Math.hypot(cx - shaftRaw[bi].x, cz - shaftRaw[bi].z);

    let mode = 'body';
    if (cy >= 0.224) {
      mode = 'upper';
    } else if (cy >= 0.211 && (cy >= 0.216 || distMast > 0.025)) {
      mode = 'lower';
    }

    const target = mode === 'upper' ? h.upper : (mode === 'lower' ? h.lower : h.body);
    for (let k = 0; k < 3; k++) {
      const p = triP[k];
      target.pos.push(p.x, p.y, p.z);
      if (normAttr) target.norm.push(triN[k].x, triN[k].y, triN[k].z);
      if (uvAttr) target.uv.push(triUV[k][0], triUV[k][1]);
      if (mode === 'body' && p.y < h.minY) h.minY = p.y;
      else if (mode === 'upper' && p.y < h.upperY) h.upperY = p.y;
      else if (mode === 'lower' && p.y < h.lowerY) h.lowerY = p.y;
    }
  }

  const sharedMat = obj5.material;
  obj5.parent?.remove(obj5);
  src.dispose();

  return helis
    .filter((h) => h.body.pos.length > 0 && h.upper.pos.length > 0)
    .map((h) => {
      const minY = Number.isFinite(h.minY) ? h.minY : 2.34;
      const uY = Number.isFinite(h.upperY) ? h.upperY : minY + 1.0;
      const lY = Number.isFinite(h.lowerY) ? h.lowerY : uY - 0.14;
      return {
        id: h.id,
        label: h.label,
        bodyGeo: buildCenteredGeo(h.body, h.shaftNormX, minY, h.shaftNormZ, HELI_SCALE_BOOST),
        upperRotorGeo: buildCenteredGeo(h.upper, h.shaftNormX, uY, h.shaftNormZ, HELI_SCALE_BOOST),
        lowerRotorGeo: buildCenteredGeo(h.lower, h.shaftNormX, lY, h.shaftNormZ, HELI_SCALE_BOOST),
        material: sharedMat,
        localX: h.shaftNormX,
        localZ: h.shaftNormZ,
        upperOffsetY: (uY - minY) * HELI_SCALE_BOOST,
        lowerOffsetY: (lY - minY) * HELI_SCALE_BOOST
      };
    });
}

/**
 * Adds merged weathered battleship-steel naval stern stairs (`2` draw calls) and
 * pre-bakes an O(1) walkable deck/superstructure height grid cleanly onto normalized Moskva carrier.
 */
export function buildCarrierDeckBundle(normalizedRoot, alignPivot, halfLength) {
  const heliSpecs = extractCarrierHelis(normalizedRoot, alignPivot);

  normalizedRoot.updateMatrixWorld(true);
  const rc = new THREE.Raycaster();
  const origin = new THREE.Vector3(0, 12.0, -11.5);
  const down = new THREE.Vector3(0, -1, 0);
  rc.set(origin, down);
  const hitsCenter = rc.intersectObject(normalizedRoot, true);
  const aftDeckY = hitsCenter.length > 0 && hitsCenter[0].point.y > 1.0 ? hitsCenter[0].point.y : 2.95;

  const rampEndZ = -(halfLength - 0.22);
  const rampStartZ = -(halfLength + 2.95);
  const rampSpan = rampEndZ - rampStartZ;
  const lowY = 0.08;
  const highY = aftDeckY - 0.02;
  const rise = highY - lowY;
  const slopeLen = Math.hypot(rampSpan, rise);
  const pitch = Math.atan2(rise, rampSpan);
  const midY = (lowY + highY) * 0.5;
  const midZ = (rampStartZ + rampEndZ) * 0.5;

  const hullParts = [];
  const treadParts = [];
  const pushBox = (dst, w, h, d, x, y, z, rx = 0) => {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx);
    g.translate(x, y, z);
    dst.push(g);
  };

  pushBox(hullParts, 1.72, 0.16, slopeLen, 0, midY - 0.10, midZ, -pitch);
  pushBox(hullParts, 1.78, 0.26, 0.48, 0, highY - 0.14, rampEndZ - 0.08);
  pushBox(hullParts, 1.74, 0.16, 0.68, 0, lowY + 0.06, rampStartZ + 0.25);
  for (const sx of [-0.82, 0.82]) {
    pushBox(hullParts, 0.06, 0.14, slopeLen + 0.04, sx, midY + 0.01, midZ, -pitch);
    pushBox(hullParts, 0.035, 0.035, slopeLen, sx, midY + 0.56, midZ, -pitch);
    for (let k = 0; k < 4; k++) {
      const t = k / 3;
      pushBox(hullParts, 0.035, 0.56, 0.035, sx, lowY + rise * t + 0.28, rampStartZ + rampSpan * t);
    }
  }
  const steps = 15;
  for (let s = 0; s < steps; s++) {
    const t = (s + 0.5) / steps;
    pushBox(treadParts, 1.54, 0.06, (rampSpan / steps) * 0.92, 0, lowY + rise * t - 0.01, rampStartZ + rampSpan * t);
  }

  const mHull = new THREE.Mesh(
    mergeGeometries(hullParts, false),
    new THREE.MeshStandardMaterial({ color: 0x4c545b, roughness: 0.78, metalness: 0.42 })
  );
  mHull.castShadow = true;
  mHull.receiveShadow = true;
  const mTread = new THREE.Mesh(
    mergeGeometries(treadParts, false),
    new THREE.MeshStandardMaterial({ color: 0x2b3136, roughness: 0.88, metalness: 0.25 })
  );
  mTread.receiveShadow = true;
  for (const g of hullParts) g.dispose();
  for (const g of treadParts) g.dispose();
  normalizedRoot.add(mHull, mTread);

  normalizedRoot.updateMatrixWorld(true);
  const heights = new Float32Array(DECK_NX * DECK_NZ);
  const stepX = (DECK_MAX_X - DECK_MIN_X) / (DECK_NX - 1);
  const stepZ = (DECK_MAX_Z - DECK_MIN_Z) / (DECK_NZ - 1);

  for (let iz = 0; iz < DECK_NZ; iz++) {
    const lz = DECK_MIN_Z + iz * stepZ;
    for (let ix = 0; ix < DECK_NX; ix++) {
      const lx = DECK_MIN_X + ix * stepX;
      const cellIdx = iz * DECK_NX + ix;
      if (lz >= rampStartZ && lz <= rampEndZ + 0.5 && Math.abs(lx) <= 0.88) {
        heights[cellIdx] = lowY + rise * Math.min(1, (lz - rampStartZ) / rampSpan);
        continue;
      }
      origin.set(lx, 12.0, lz);
      rc.set(origin, down);
      const hits = rc.intersectObject(normalizedRoot, true);
      if (hits.length === 0) heights[cellIdx] = NaN;
      else if (hits[0].point.y > 4.4) heights[cellIdx] = DECK_OBSTACLE;
      else heights[cellIdx] = hits[0].point.y >= 1.1 ? hits[0].point.y : NaN;
    }
  }

  return {
    heliSpecs,
    deckGrid: {
      nx: DECK_NX,
      nz: DECK_NZ,
      minX: DECK_MIN_X,
      minZ: DECK_MIN_Z,
      invSpanX: (DECK_NX - 1) / (DECK_MAX_X - DECK_MIN_X),
      invSpanZ: (DECK_NZ - 1) / (DECK_MAX_Z - DECK_MIN_Z),
      heights,
      aftDeckY,
      rampEndZ
    }
  };
}

export function sampleCarrierGridHeight(grid, lx, lz) {
  const fx = (lx - grid.minX) * grid.invSpanX;
  const fz = (lz - grid.minZ) * grid.invSpanZ;
  if (fx < 0 || fz < 0 || fx >= grid.nx - 1 || fz >= grid.nz - 1) return NaN;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const i00 = iz * grid.nx + ix;
  const h00 = grid.heights[i00];
  const h10 = grid.heights[i00 + 1];
  const h01 = grid.heights[i00 + grid.nx];
  const h11 = grid.heights[i00 + grid.nx + 1];
  if (!Number.isFinite(h00 + h10 + h01 + h11) ||
      h00 === DECK_OBSTACLE || h10 === DECK_OBSTACLE || h01 === DECK_OBSTACLE || h11 === DECK_OBSTACLE) {
    return grid.heights[(tz >= 0.5 ? iz + 1 : iz) * grid.nx + (tx >= 0.5 ? ix + 1 : ix)];
  }
  const r0 = h00 + (h10 - h00) * tx;
  const r1 = h01 + (h11 - h01) * tx;
  return r0 + (r1 - r0) * tz;
}

export { DECK_OBSTACLE };
