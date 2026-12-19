import * as THREE from 'three';
import { PERSIAN_BASEMENT_ENTRANCE } from './CityExpansion.js';

const IS_MOBILE_OCEAN = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
const SEA_LEVEL = 0.50;
const SEA_FLOOR_Y = SEA_LEVEL - 2.3;
const OCEAN_SIZE = 1520;
const OCEAN_SEGMENTS = IS_MOBILE_OCEAN ? 36 : 48;
const SNAP_STEP = OCEAN_SIZE / OCEAN_SEGMENTS;
const COAST_STEP = 2; // Ultra-fine 2m coastline eliminates 2m road cracks & hugs every road curb flush

const MOORING_ANGLES = 20;
const MOORING_COS = new Float32Array(MOORING_ANGLES);
const MOORING_SIN = new Float32Array(MOORING_ANGLES);
for (let i = 0; i < MOORING_ANGLES; i++) {
  const ang = (i * Math.PI * 2) / MOORING_ANGLES;
  MOORING_COS[i] = Math.cos(ang);
  MOORING_SIN[i] = Math.sin(ang);
}

/**
 * Computes analytical multi-directional ocean wave height offset at world XZ and time t.
 * Kept shared between JS physics queries and GLSL vertex displacement.
 * @param {number} x
 * @param {number} z
 * @param {number} t
 * @returns {number}
 */
function sampleWaveOffset(x, z, t) {
  return (
    Math.sin(x * 0.24 + z * 0.16 + t * 1.25) * 0.040 +
    Math.cos(z * 0.34 - x * 0.21 + t * 1.55) * 0.028 +
    Math.sin((x - z) * 0.46 + t * 1.95) * 0.014
  );
}

/**
 * Generates an isotropic tileable 256x256 RGB tangent-space wave normal map (zero directional striping).
 * @returns {THREE.CanvasTexture}
 */
function createWaterNormalTexture(maxAnisotropy = 4) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const tau = Math.PI * 2;

  const waves = [
    { fx: 1, fz: 2, amp: 0.45 },
    { fx: -2, fz: 1, amp: 0.42 },
    { fx: 3, fz: -2, amp: 0.32 },
    { fx: -2, fz: -3, amp: 0.30 },
    { fx: 4, fz: 3, amp: 0.22 },
    { fx: -4, fz: 3, amp: 0.20 },
    { fx: 5, fz: -4, amp: 0.14 },
    { fx: -3, fz: -5, amp: 0.14 }
  ];

  for (let y = 0; y < size; y++) {
    const v = (y / size) * tau;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * tau;
      let dhdu = 0;
      let dhdv = 0;
      for (let k = 0; k < waves.length; k++) {
        const w = waves[k];
        const phase = u * w.fx + v * w.fz;
        const c = Math.cos(phase) * w.amp;
        dhdu += c * w.fx * 0.042;
        dhdv += c * w.fz * 0.042;
      }
      const len = Math.hypot(-dhdu, -dhdv, 1.0);
      const nx = (-dhdu / len) * 0.5 + 0.5;
      const ny = (-dhdv / len) * 0.5 + 0.5;
      const nz = (1.0 / len) * 0.5 + 0.5;
      const idx = (y * size + x) * 4;
      d[idx] = Math.round(nx * 255);
      d[idx + 1] = Math.round(ny * 255);
      d[idx + 2] = Math.round(nz * 255);
      d[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable 256x256 organic sand, coastal rock strata & moss grain texture.
 * @returns {THREE.CanvasTexture}
 */
function createCliffDetailTexture(maxAnisotropy = 4) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const tau = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const v = (y / size) * tau;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * tau;
      const strata = Math.sin(v * 5 + Math.sin(u * 2) * 1.4) * 0.28;
      const cracks = Math.cos(u * 7 - Math.sin(v * 4) * 1.5) * 0.22;
      const speckle = Math.sin(u * 17 + v * 13) * 0.16 + Math.cos(u * 23 - v * 19) * 0.12;
      const shade = Math.max(145, Math.min(255, Math.round(216 + (strata + cracks + speckle) * 48)));
      const idx = (y * size + x) * 4;
      d[idx] = shade;
      d[idx + 1] = shade;
      d[idx + 2] = shade;
      d[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

const SAND_CORRIDOR_SEGMENTS = [
  // 1. City South-East -> Industrial Harbor North Gate sandy beach causeway
  { ax: 134, ay: 7.53, az: 320, bx: 138, by: 0.88, bz: 376, halfW: 7.2, bankW: 20.0 },
  // 2. City South-East -> Registan NW crescent bay sandy road (curves north of Industrial Harbor)
  { ax: 164, ay: 7.53, az: 315, bx: 218, by: 2.55, bz: 338, halfW: 6.8, bankW: 22.0 },
  { ax: 218, ay: 2.55, az: 338, bx: 268, by: 1.42, bz: 382, halfW: 6.8, bankW: 22.0 },
  // 3. Industrial East Gate <-> Registan West continuous sandy beach seam (bridges X=244..268 cleanly without ditch water)
  { ax: 246, ay: 0.88, az: 448, bx: 268, by: 1.42, bz: 448, halfW: 9.0, bankW: 18.0 },
  { ax: 256, ay: 1.05, az: 386, bx: 258, by: 1.12, bz: 492, halfW: 11.0, bankW: 16.0 }
];

// Elliptical wind-blown coastal sand drift burying Main SW's exposed grey concrete spit seamlessly into beach sand.
const SAND_CORNER_MOUNDS = [
  // South Bridge — Main SW north corner + Main SW exposed grey road spit (pure sandy beach coast)
  { cx: -415, cz: -152.0, rx: 23.0, rz: 14.5, lift: 0.72, road: [-436, -161.2, -402, -166.8, 2.5] }
];

function sampleBridgeCornerMound(x, z) {
  let active = false;
  let bestLift = 0;
  let bestWeight = 0;
  let bestGrassW = 0;
  let bestSandW = 0;

  for (let i = 0; i < SAND_CORNER_MOUNDS.length; i++) {
    const m = SAND_CORNER_MOUNDS[i];
    const dNorm = Math.hypot((x - m.cx) / m.rx, (z - m.cz) / m.rz);
    if (dNorm <= 1.25) active = true;
    if (dNorm >= 1.0) continue;

    let w = 1 - dNorm * dNorm;
    w = w * w;
    if (m.minX !== undefined) {
      if (x <= m.minX) w = 0;
      else if (x < m.minX + 2.2) {
        const xr = (x - m.minX) / 2.2;
        w *= xr * xr * (3 - 2 * xr);
      }
    }
    if (m.road) {
      const [ax, az, bx, bz, laneClear] = m.road;
      const abx = bx - ax;
      const abz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz)));
      const laneDist = Math.hypot(x - (ax + abx * t), z - (az + abz * t));
      if (laneDist <= laneClear) {
        w = 0;
      } else {
        const ramp = Math.min(1, (laneDist - laneClear) / 1.8);
        w *= ramp * ramp * (3 - 2 * ramp);
      }
    }
    if (w > bestWeight) {
      bestWeight = w;
      bestLift = w * m.lift;
      if (m.grassShoreX) {
        const [gx0, sx1] = m.grassShoreX;
        const sandFrac = Math.max(0, Math.min(1, (x - gx0) / Math.max(0.5, sx1 - gx0)));
        const sSm = sandFrac * sandFrac * (3 - 2 * sandFrac);
        bestSandW = w * sSm;
        bestGrassW = w * (1 - sSm);
      } else {
        bestSandW = w;
        bestGrassW = 0;
      }
    }
  }
  return active ? { active: true, weight: bestWeight, lift: bestLift, grassW: bestGrassW, sandW: bestSandW } : null;
}

/**
 * Evaluates natural sandy beach corridor height and blend weights at world (x, z).
 * Built directly inside OceanSystem's 2m grid so coastal beaches, roads, and water merge seamlessly.
 */
function sampleExpansionSandCorridor(x, z) {
  let bestBankW = 0;
  let bestPathW = 0;
  let bestHeight = SEA_FLOOR_Y;
  let active = false;

  for (let i = 0; i < SAND_CORRIDOR_SEGMENTS.length; i++) {
    const s = SAND_CORRIDOR_SEGMENTS[i];
    const abx = s.bx - s.ax;
    const abz = s.bz - s.az;
    const abLenSq = abx * abx + abz * abz;
    if (abLenSq < 1e-4) continue;

    const t = Math.max(0, Math.min(1, ((x - s.ax) * abx + (z - s.az) * abz) / abLenSq));
    const px = s.ax + abx * t;
    const pz = s.az + abz * t;
    const perpDist = Math.hypot(x - px, z - pz);
    const outerLimit = s.halfW + s.bankW;

    if (perpDist <= outerLimit + 8.0) active = true;
    if (perpDist > outerLimit) continue;

    let pathW = 0;
    let bankW = 1;
    if (perpDist <= s.halfW) {
      pathW = 1;
    } else {
      const u = (perpDist - s.halfW) / s.bankW;
      bankW = 1 - u * u * (3 - 2 * u);
      pathW = Math.max(0, 1 - u * 3.2);
    }

    const easeT = t * t * (3 - 2 * t);
    const segH = s.ay + (s.by - s.ay) * easeT;
    if (bankW > bestBankW) {
      bestBankW = bankW;
      bestPathW = Math.max(bestPathW, pathW);
      bestHeight = segH;
    } else if (pathW > bestPathW) {
      bestPathW = pathW;
    }
  }

  return active ? { active: true, bankW: bestBankW, pathW: bestPathW, height: bestHeight } : null;
}

/**
 * Builds high-precision (3m) flush coastal beaches around every low road curb + Airport,
 * AND dramatic multi-tiered rocky mountain cliffs at upper city edges & protruding corners.
 * Never touches SpatialBVH -> zero startup hang, O(1) runtime terrain queries.
 * @param {import('./City.js').City} city
 * @param {number} seaLevel
 */
async function buildCoastalEnvironment(city, seaLevel, yieldFn = null, maxAnisotropy = 4) {
  if (!city?.boundingBox) return null;

  const step = COAST_STEP;
  const pad = step * 24; // 48m perimeter band covers wide beaches + corner mountain ridges
  const minX = Math.floor(city.boundingBox.min.x / step) * step - pad;
  const maxX = Math.ceil(city.boundingBox.max.x / step) * step + pad;
  const minZ = Math.floor(city.boundingBox.min.z / step) * step - pad;
  const maxZ = Math.ceil(city.boundingBox.max.z / step) * step + pad;

  const nx = Math.round((maxX - minX) / step) + 1;
  const nz = Math.round((maxZ - minZ) / step) + 1;
  const total = nx * nz;

  const groundY = new Float32Array(total);
  const hasGround = new Uint8Array(total);
  let hasObstacle = new Uint8Array(total);
  const isIslandCell = new Uint8Array(total);

  let tSlice = performance.now();
  for (let iz = 0; iz < nz; iz++) {
    const z = minZ + iz * step;
    for (let ix = 0; ix < nx; ix++) {
      const x = minX + ix * step;
      const idx = iz * nx + ix;
      if (city.isIslandPoint?.(x, z)) isIslandCell[idx] = 1;
      const inBunker = Math.abs(x - PERSIAN_BASEMENT_ENTRANCE.x) <= 2.5 && Math.abs(z - PERSIAN_BASEMENT_ENTRANCE.z) <= 2.5;
      const gy = inBunker ? PERSIAN_BASEMENT_ENTRANCE.y : city.getGroundHeight(x, z, 75);
      if (gy !== null && gy >= seaLevel + 0.12) {
        hasGround[idx] = 1;
        groundY[idx] = gy;
      } else if (city.obstacleBVH && city.obstacleBVH.raycast(x, 75, z, 0, -1, 0, 0, 80, city._hit) && city._hit.y >= seaLevel - 0.05) {
        hasObstacle[idx] = 1;
        groundY[idx] = city._hit.y;
      }
    }
    if (yieldFn && performance.now() - tSlice >= 7) {
      await yieldFn();
      tSlice = performance.now();
    }
  }

  // BFS flood-fill from outer frame isolates open sea vs enclosed inner city yards
  const isSea = new Uint8Array(total);
  let bfsQueue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const pushSea = (idx) => {
    if (!hasGround[idx] && !hasObstacle[idx] && !isSea[idx]) {
      isSea[idx] = 1;
      bfsQueue[tail++] = idx;
    }
  };
  for (let ix = 0; ix < nx; ix++) {
    pushSea(ix);
    pushSea((nz - 1) * nx + ix);
  }
  for (let iz = 0; iz < nz; iz++) {
    pushSea(iz * nx);
    pushSea(iz * nx + (nx - 1));
  }
  while (head < tail) {
    const cur = bfsQueue[head++];
    const cx = cur % nx;
    const cz = (cur - cx) / nx;
    if (cx > 0) pushSea(cur - 1);
    if (cx + 1 < nx) pushSea(cur + 1);
    if (cz > 0) pushSea(cur - nx);
    if (cz + 1 < nz) pushSea(cur + nx);
  }

  hasObstacle = null;
  bfsQueue = null;

  // Identify ALL enclosed interior missing-ground city cells (!isSea && !hasGround)
  // including gaps under trees/awnings/curbs, and diffuse their floor elevations smoothly
  const isHole = new Uint8Array(total);
  let holeY = new Float32Array(total);
  let holeHasY = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (hasGround[i]) {
      holeY[i] = groundY[i];
      holeHasY[i] = 1;
    } else if (!isSea[i]) {
      isHole[i] = 1;
    }
  }
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (let iz = 1; iz < nz - 1; iz++) {
      for (let ix = 1; ix < nx - 1; ix++) {
        const i = iz * nx + ix;
        if (!isHole[i]) continue;
        let sum = 0;
        let count = 0;
        if (holeHasY[i - 1]) { sum += holeY[i - 1]; count++; }
        if (holeHasY[i + 1]) { sum += holeY[i + 1]; count++; }
        if (holeHasY[i - nx]) { sum += holeY[i - nx]; count++; }
        if (holeHasY[i + nx]) { sum += holeY[i + nx]; count++; }
        if (count > 0) {
          holeY[i] = sum / count;
          holeHasY[i] = 1;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // Compute true curb-top anchor elevation on land boundary (takes local 3x3 max on road/sidewalk
  // so beach ALWAYS meets the TOP of any sidewalk/retaining curb with zero exposed gap below road!)
  let rimAnchorY = new Float32Array(total);
  let cornerScore = new Float32Array(total); // Higher = protruding outer city corner angle
  for (let iz = 1; iz < nz - 1; iz++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const i = iz * nx + ix;
      if (isSea[i]) continue;
      let maxY = groundY[i];
      let seaCount = 0;
      const wx = minX + ix * step;
      const wz = minZ + iz * step;
      const isCasaRim = wx < -285 && (wz < -48 || wx < -480);
      const maxCurbLift = isCasaRim ? 1.15 : (wx < 242 ? 0.28 : 0.0);
      for (let oz = -1; oz <= 1; oz++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nb = (iz + oz) * nx + (ix + ox);
          if (!isSea[nb]) {
            if (maxCurbLift > 0 && groundY[nb] > maxY && groundY[nb] - groundY[i] < maxCurbLift && (!isCasaRim || groundY[nb] <= 1.78)) {
              maxY = groundY[nb];
            }
          } else {
            seaCount++;
          }
        }
      }
      rimAnchorY[i] = maxY;
      // Measure broader corner convexity (3-cell radius = 9m) when touching sea
      if (seaCount > 0) {
        let wideSea = 0;
        let wideTotal = 0;
        for (let oz = -3; oz <= 3; oz++) {
          const nzIdx = iz + oz;
          if (nzIdx < 0 || nzIdx >= nz) continue;
          for (let ox = -3; ox <= 3; ox++) {
            const nxIdx = ix + ox;
            if (nxIdx < 0 || nxIdx >= nx) continue;
            wideTotal++;
            if (isSea[nzIdx * nx + nxIdx]) wideSea++;
          }
        }
        // Convex corner angles have >58% sea neighborhood
        cornerScore[i] = wideTotal > 0 ? wideSea / wideTotal : 0.5;
      }
    }
  }

  // 2-pass Chamfer Euclidean distance transform propagating exact curb-top anchorY & cornerScore
  const distToLand = new Float32Array(total).fill(1e6);
  const anchorY = new Float32Array(total);
  let anchorCorner = new Float32Array(total);
  let anchorIsland = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (!isSea[i]) {
      distToLand[i] = 0;
      anchorY[i] = rimAnchorY[i];
      anchorCorner[i] = cornerScore[i];
      anchorIsland[i] = isIslandCell[i];
    }
  }
  cornerScore = null;

  const dDiag = step * Math.SQRT2;
  for (let iz = 1; iz < nz - 1; iz++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const i = iz * nx + ix;
      if (!isSea[i]) continue;
      let bestD = distToLand[i];
      let bestY = anchorY[i];
      let bestC = anchorCorner[i];
      let bestIsl = anchorIsland[i];
      let nd = distToLand[i - 1] + step;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i - 1]; bestC = anchorCorner[i - 1]; bestIsl = anchorIsland[i - 1]; }
      nd = distToLand[i - nx] + step;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i - nx]; bestC = anchorCorner[i - nx]; bestIsl = anchorIsland[i - nx]; }
      nd = distToLand[i - nx - 1] + dDiag;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i - nx - 1]; bestC = anchorCorner[i - nx - 1]; bestIsl = anchorIsland[i - nx - 1]; }
      nd = distToLand[i - nx + 1] + dDiag;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i - nx + 1]; bestC = anchorCorner[i - nx + 1]; bestIsl = anchorIsland[i - nx + 1]; }
      distToLand[i] = bestD;
      anchorY[i] = bestY;
      anchorCorner[i] = bestC;
      anchorIsland[i] = bestIsl;
    }
  }
  for (let iz = nz - 2; iz >= 1; iz--) {
    for (let ix = nx - 2; ix >= 1; ix--) {
      const i = iz * nx + ix;
      if (!isSea[i]) continue;
      let bestD = distToLand[i];
      let bestY = anchorY[i];
      let bestC = anchorCorner[i];
      let bestIsl = anchorIsland[i];
      let nd = distToLand[i + 1] + step;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i + 1]; bestC = anchorCorner[i + 1]; bestIsl = anchorIsland[i + 1]; }
      nd = distToLand[i + nx] + step;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i + nx]; bestC = anchorCorner[i + nx]; bestIsl = anchorIsland[i + nx]; }
      nd = distToLand[i + nx + 1] + dDiag;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i + nx + 1]; bestC = anchorCorner[i + nx + 1]; bestIsl = anchorIsland[i + nx + 1]; }
      nd = distToLand[i + nx - 1] + dDiag;
      if (nd < bestD) { bestD = nd; bestY = anchorY[i + nx - 1]; bestC = anchorCorner[i + nx - 1]; bestIsl = anchorIsland[i + nx - 1]; }
      distToLand[i] = bestD;
      anchorY[i] = bestY;
      anchorCorner[i] = bestC;
      anchorIsland[i] = bestIsl;
    }
  }

  // Smooth anchorY strictly over offshore cells (keeps exact road-edge heights locked flush!)
  let smoothAnchorY = Float32Array.from(anchorY);
  for (let iz = 1; iz < nz - 1; iz++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const i = iz * nx + ix;
      if (!isSea[i] || distToLand[i] > 48) continue;
      let sum = anchorY[i] * 2;
      let wSum = 2;
      if (!isSea[i - 1] || distToLand[i - 1] < 48) { sum += anchorY[i - 1]; wSum += 1; }
      if (!isSea[i + 1] || distToLand[i + 1] < 48) { sum += anchorY[i + 1]; wSum += 1; }
      if (!isSea[i - nx] || distToLand[i - nx] < 48) { sum += anchorY[i - nx]; wSum += 1; }
      if (!isSea[i + nx] || distToLand[i + nx] < 48) { sum += anchorY[i + nx]; wSum += 1; }
      smoothAnchorY[i] = sum / wSum;
    }
  }

  let rawY = new Float32Array(total).fill(SEA_FLOOR_Y);
  const vertActive = new Uint8Array(total);
  const holeVert = new Uint8Array(total);
  const isAirportEdge = new Uint8Array(total);
  const isCornerMountain = new Uint8Array(total);
  const isBridgeSandVert = new Uint8Array(total);
  const isInlandCoverVert = new Uint8Array(total);
  const sandTrackMask = new Float32Array(total);
  const grassTrackMask = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    if (!isSea[i] && holeHasY[i]) {
      rawY[i] = holeY[i];
    }
  }

  // Compute 3-ring watertight apron around every interior city hole (`isHole`)
  // so narrow (<2m) pointed triangular median wedges NEVER show empty skybox below,
  // while keeping triangle count light (~65k tris total across coastline + patches).
  const holeDist = new Uint8Array(total).fill(255);
  for (let i = 0; i < total; i++) {
    if (isHole[i] && holeHasY[i] && !isIslandCell[i]) holeDist[i] = 0;
  }
  for (let ring = 1; ring <= 3; ring++) {
    for (let iz = 1; iz < nz - 1; iz++) {
      for (let ix = 1; ix < nx - 1; ix++) {
        const i = iz * nx + ix;
        if (isSea[i] || isIslandCell[i] || holeDist[i] <= ring) continue;
        const minNb = Math.min(
          holeDist[i - 1],
          holeDist[i + 1],
          holeDist[i - nx],
          holeDist[i + nx],
          holeDist[i - nx - 1],
          holeDist[i - nx + 1],
          holeDist[i + nx - 1],
          holeDist[i + nx + 1]
        );
        if (minNb === ring - 1) holeDist[i] = ring;
      }
    }
  }

  for (let iz = 1; iz < nz - 1; iz++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const i = iz * nx + ix;
      const x = minX + ix * step;
      const z = minZ + iz * step;
      if (anchorIsland[i]) {
        if (isSea[i]) rawY[i] = city.getGroundHeight(x, z, 75) ?? SEA_FLOOR_Y;
        continue;
      }
      if (!isSea[i] && !isIslandCell[i] && holeDist[i] <= 3 && holeHasY[i]) {
        vertActive[i] = 1;
        holeVert[i] = 1;
        if (holeDist[i] === 0) {
          rawY[i] = holeY[i] - 0.015;
        } else if (holeDist[i] === 1) {
          rawY[i] = groundY[i] - 0.04;
        } else {
          rawY[i] = groundY[i] - 0.24;
        }
      }

      const corridor = sampleExpansionSandCorridor(x, z);
      const mound = sampleBridgeCornerMound(x, z);
      if (distToLand[i] > 46 && (!corridor || !corridor.active) && !mound) continue;

      let touchesSea = isSea[i] === 1;
      const isCasaSlope = !isSea[i] && x < -285 && (z < -48 || x < -480) && (groundY[i] < 1.585 || rimAnchorY[i] > groundY[i] + 0.04);
      if (isCasaSlope) isInlandCoverVert[i] = 1;
      if (!touchesSea) {
        const rng = isCasaSlope ? 3 : 1;
        for (let oz = -rng; oz <= rng && !touchesSea; oz++) {
          const zIdx = iz + oz;
          if (zIdx < 0 || zIdx >= nz) continue;
          for (let ox = -rng; ox <= rng; ox++) {
            const xIdx = ix + ox;
            if (xIdx < 0 || xIdx >= nx) continue;
            if (isSea[zIdx * nx + xIdx]) touchesSea = true;
          }
        }
        // Activate 1-ring flat rim inland around any Casa drop cell so skirt bridges cleanly onto flat turf
        if (!touchesSea && x < -285 && (z < -48 || x < -480)) {
          for (let oz = -1; oz <= 1 && !touchesSea; oz++) {
            for (let ox = -1; ox <= 1; ox++) {
              const nb = (iz + oz) * nx + (ix + ox);
              if (!isSea[nb] && groundY[nb] < 1.585) { touchesSea = true; break; }
            }
          }
        }
      }
      if (!touchesSea && !mound) continue;

      const nearAirport = anchorY[i] <= 1.25 && x < -252 && z > -48 && z < 185;
      if (nearAirport) isAirportEdge[i] = 1;

      vertActive[i] = 1;
      if (!isSea[i]) {
        // Sit FLUSH with curb/sidewalk top (only -0.015m tuck prevents Z-fighting while hiding curb drop!),
        // or mound gentle golden coastal sand naturally over bridge outer corners, diving -0.08m underground at outer edge
        if (mound) {
          const baseH = rimAnchorY[i] - 0.08;
          rawY[i] = baseH + mound.lift;
          holeVert[i] = 0;
          isBridgeSandVert[i] = 1;
          sandTrackMask[i] = Math.max(sandTrackMask[i], Math.min(1, mound.sandW * 2.4));
          grassTrackMask[i] = Math.max(grassTrackMask[i], Math.min(1, mound.grassW * 2.4));
        } else {
          rawY[i] = rimAnchorY[i] - 0.015;
        }
      } else {
        const d = distToLand[i];
        const sMix = Math.max(0, Math.min(1, (d - step * 1.5) / 8.0));
        const baseY = THREE.MathUtils.lerp(anchorY[i], smoothAnchorY[i], sMix);
        const isDesert = x >= 426 && z >= 395 && z <= 535 && baseY <= 8.0;
        const isHighCoast = baseY > 5.2 && !nearAirport;
        const cornerWeight = Math.max(0, Math.min(1, (anchorCorner[i] - 0.56) * 4.5));
        const corridorClear = corridor ? corridor.bankW : 0;
        const rawRockCoastW =
          !nearAirport && !isDesert && corridorClear < 0.25 && x >= 216 && x <= 468 && z >= 496 && z <= 645
            ? (x <= 423
              ? THREE.MathUtils.smoothstep(z, 496, 504)
              : THREE.MathUtils.smoothstep(z, 526, 542) * (1 - THREE.MathUtils.smoothstep(x, 452, 468)))
            : 0;
        if (isHighCoast && !isDesert && corridorClear < 0.25 && (cornerWeight > 0.2 || baseY > 14.0)) {
          isCornerMountain[i] = 1;
        }

        // Flat sandy shoulder right outside road (0..4.5m) -> guarantees beach hugs road seamlessly!
        const shoulderWidth = nearAirport ? 2.5 : (isHighCoast ? (isDesert ? 4.2 : 3.5) : 5.2);
        let seaElevation;
        if (d <= shoulderWidth) {
          const shT = d / shoulderWidth;
          const mtnAtten = corridor ? (1 - corridor.pathW) : 1;
          const mtnLift = isHighCoast
            ? mtnAtten * (isDesert ? 0.32 : 1.0) * cornerWeight * Math.sin(shT * Math.PI * 0.5) * (0.45 + Math.max(0, Math.sin(x * 0.09) * Math.cos(z * 0.09)) * 2.1)
            : 0;
          seaElevation = baseY - 0.015 - shT * 0.04 + mtnLift;
        } else {
          const dSlope = d - shoulderWidth;
          const reach = nearAirport
            ? 14.0
            : (isHighCoast
              ? Math.min(40.0, 20.0 + baseY * 0.55 + cornerWeight * 8.0)
              : 24.0);
          const t = Math.min(1, dSlope / reach);
          const ease = t * t * (3 - 2 * t);

          // Rugged pahad / mountain ridges at upper city corners, smooth rolling sand dunes on desert wing
          let relief = 0;
          if (nearAirport) {
            relief = Math.sin(x * 0.25 + z * 0.22) * 0.08 * Math.sin(t * Math.PI);
          } else if (isHighCoast && isDesert) {
            const duneWave = Math.sin(x * 0.065 + z * 0.055) * 0.5 + 0.5;
            relief = duneWave * (0.7 + cornerWeight * 1.1) * Math.sin(Math.pow(t, 0.78) * Math.PI);
          } else if (isHighCoast) {
            const r1 = 1.0 - Math.abs(Math.sin(x * 0.068 + z * 0.052));
            const r2 = 1.0 - Math.abs(Math.cos(z * 0.135 - x * 0.095));
            const r3 = Math.abs(Math.sin(x * 0.24 - z * 0.19));
            const crag = Math.sin(x * 0.42 + z * 0.35) * 0.45 + Math.cos(z * 0.51 - x * 0.44) * 0.35;
            const ridged = (r1 * r1 * 0.54 + r2 * r2 * 0.28 + r3 * 0.18);
            const peakAmp = 1.9 + cornerWeight * 3.5 + Math.min(5.2, baseY * 0.12);
            relief = ((ridged - 0.22) * peakAmp + crag * Math.min(1.6, 0.4 + baseY * 0.04)) * Math.sin(Math.pow(t, 0.72) * Math.PI);
          } else {
            // Strictly monotonic sandy beach slope into surf (zero sandbar dips that trap water inland)
            const dryRelief = Math.max(0, Math.min(1, (baseY - (seaLevel + 0.35)) * 0.6));
            relief = Math.sin(x * 0.12 + z * 0.10) * 0.06 * Math.sin(t * Math.PI) * dryRelief;
          }

          seaElevation = THREE.MathUtils.lerp(baseY - 0.015, SEA_FLOOR_Y, ease) + relief;
        }
        if (rawRockCoastW > 0) {
          const diveT = Math.min(1, d / 7.5);
          const diveY = THREE.MathUtils.lerp(Math.min(baseY - 0.35, seaLevel - 0.32), SEA_FLOOR_Y, diveT * diveT * (3 - 2 * diveT));
          rawY[i] = THREE.MathUtils.lerp(seaElevation, diveY, rawRockCoastW);
        } else {
          rawY[i] = seaElevation;
        }

        if (corridor && corridor.bankW > 0) {
          // Lock flush against any adjoining road/harbor rim (`d <= 7m`), then rise smoothly into sandbars across bay
          const shoreBlend = Math.max(0, Math.min(1, (d - 2.0) / 5.5));
          const targetH = THREE.MathUtils.lerp(baseY - 0.015, corridor.height, shoreBlend);
          const bankRipple =
            (1 - corridor.pathW) *
            0.09 *
            Math.sin(x * 0.14 + z * 0.11) *
            Math.sin(corridor.bankW * Math.PI);
          const bankH = THREE.MathUtils.lerp(SEA_FLOOR_Y, targetH, corridor.bankW) + bankRipple;
          rawY[i] =
            corridor.pathW > 0
              ? THREE.MathUtils.lerp(Math.max(rawY[i], bankH), targetH, corridor.pathW)
              : Math.max(rawY[i], bankH);
          sandTrackMask[i] = Math.min(1, corridor.bankW * 1.45);
        }
        if (mound && mound.weight > 0) {
          rawY[i] = Math.max(rawY[i], baseY - 0.06 + mound.lift);
          sandTrackMask[i] = Math.max(sandTrackMask[i], Math.min(1, mound.sandW * 2.2));
          grassTrackMask[i] = Math.max(grassTrackMask[i], Math.min(1, mound.grassW * 2.2));
        }
        // Carve a clean bridge-deck throat along North Bridge Main highway junction (-54..-34, -609..-591)
        // so the cliff grass ridge never buries the T-junction approach onto Main City's 30.39m 4-lane highway
        if (x >= -56 && x <= -33 && z >= -613 && z <= -587) {
          const zAbs = Math.abs(z + 600);
          const wz = 1 - THREE.MathUtils.smoothstep(zAbs, 7.2, 13.0);
          const wx = THREE.MathUtils.smoothstep(x, -56, -47) * (1 - THREE.MathUtils.smoothstep(x, -36, -33));
          const cutW = wz * wx;
          if (cutW > 0) rawY[i] = THREE.MathUtils.lerp(rawY[i], Math.min(rawY[i], 29.85), cutW);
        }
      }
    }
  }

  // Smooth ONLY vertices beyond the 4.5m road-hug shoulder so road-edge contact never sags!
  let bufA = Float32Array.from(rawY);
  let bufB = Float32Array.from(rawY);
  holeY = null;
  holeHasY = null;
  rimAnchorY = null;
  anchorCorner = null;
  anchorIsland = null;
  smoothAnchorY = null;
  rawY = null;
  for (let pass = 0; pass < 2; pass++) {
    for (let iz = 1; iz < nz - 1; iz++) {
      for (let ix = 1; ix < nx - 1; ix++) {
        const i = iz * nx + ix;
        if (!vertActive[i] || !isSea[i] || distToLand[i] <= 4.5 || bufA[i] > 10.5) continue;
        let sum = bufA[i] * 2.4;
        let wSum = 2.4;
        if (vertActive[i - 1]) { sum += bufA[i - 1]; wSum += 1; }
        if (vertActive[i + 1]) { sum += bufA[i + 1]; wSum += 1; }
        if (vertActive[i - nx]) { sum += bufA[i - nx]; wSum += 1; }
        if (vertActive[i + nx]) { sum += bufA[i + nx]; wSum += 1; }
        bufB[i] = sum / wSum;
      }
    }
    const tmp = bufA;
    bufA = bufB;
    bufB = tmp;
  }
  const finalY = bufA;
  bufB = null;

  let vertIndex = new Int32Array(total).fill(-1);
  const vertGridIdx = [];
  const positions = [];
  const uvs = [];

  const getOrCreateVert = (idx) => {
    if (vertIndex[idx] !== -1) return vertIndex[idx];
    const ix = idx % nx;
    const iz = (idx - ix) / nx;
    const x = minX + ix * step;
    const z = minZ + iz * step;
    const y = finalY[idx];

    const vIdx = positions.length / 3;
    vertIndex[idx] = vIdx;
    vertGridIdx.push(idx);
    positions.push(x, y, z);
    uvs.push(x * 0.095, z * 0.095);
    return vIdx;
  };

  const indices = [];
  for (let iz = 0; iz < nz - 1; iz++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      if (!vertActive[a] || !vertActive[b] || !vertActive[c] || !vertActive[d]) continue;
      const hasSeaQuad = isSea[a] || isSea[b] || isSea[c] || isSea[d];
      const hasBridgeSandQuad = isBridgeSandVert[a] || isBridgeSandVert[b] || isBridgeSandVert[c] || isBridgeSandVert[d];
      const hasInlandCoverQuad = isInlandCoverVert[a] || isInlandCoverVert[b] || isInlandCoverVert[c] || isInlandCoverVert[d];
      const hasHoleQuad = holeVert[a] && holeVert[b] && holeVert[c] && holeVert[d] &&
        (holeDist[a] <= 2 || holeDist[b] <= 2 || holeDist[c] <= 2 || holeDist[d] <= 2);
      if (!hasSeaQuad && !hasHoleQuad && !hasBridgeSandQuad && !hasInlandCoverQuad) continue;

      const ia = getOrCreateVert(a);
      const ib = getOrCreateVert(b);
      const ic = getOrCreateVert(c);
      const id = getOrCreateVert(d);
      indices.push(ia, ic, ib, ib, ic, id);
    }
  }

  let mesh = null;
  let detailTex = null;

  if (indices.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const normAttr = geo.attributes.normal;
    const vCount = vertGridIdx.length;
    const colors = new Float32Array(vCount * 3);

    const grassCol = new THREE.Color(0x4b623b);
    const alpineMossCol = new THREE.Color(0x636943);
    const cliffRockCol = new THREE.Color(0x6e6456);
    const darkGraniteCol = new THREE.Color(0x48423b);
    const riprapCol = new THREE.Color(0x6c7075);
    const drySandCol = new THREE.Color(0xc39b69); // Exact warm golden sand match (0xc39b69 * 0.847 detailTex == #a58359 Registan/Persian)
    const wetSandCol = new THREE.Color(0x886b46);
    const duneSandCol = new THREE.Color(0xc39b69); // Cohesive golden desert sand ("ret ka pahad")
    const duneCrestCol = new THREE.Color(0xcda674);
    const duneShadeCol = new THREE.Color(0xb48c5c);
    const seabedCol = new THREE.Color(0x23444b);
    const patchSlateCol = new THREE.Color(0x464b4c);
    const patchTurfCol = new THREE.Color(0x475240);
    const rockTint = new THREE.Color();
    const trackCol = new THREE.Color();
    const desertCol = new THREE.Color();
    const tmpCol = new THREE.Color();

    if (yieldFn) await yieldFn();
    for (let v = 0; v < vCount; v++) {
      const gIdx = vertGridIdx[v];
      const x = positions[v * 3];
      const y = positions[v * 3 + 1];
      const z = positions[v * 3 + 2];
      const ny = normAttr.getY(v);
      const slope = 1.0 - Math.max(0, ny);
      const patchNoise = Math.sin(x * 0.13 + z * 0.10) * 0.35 + Math.cos(z * 0.17 - x * 0.12) * 0.35 + 0.5;
      const strataNoise = Math.sin(y * 2.1 + x * 0.08) * 0.5 + 0.5;
      const baseH = anchorY[gIdx];
      const bx = Math.max(0, Math.min(1, (x - 422) / 18));
      const bz = Math.max(0, Math.min(1, (z - 395) / 22));
      const bzEnd = 1 - Math.max(0, Math.min(1, (z - 522) / 22));
      const desertElevFade = 1 - Math.max(0, Math.min(1, (baseH - 4.5) / 4.5));
      const desertFactor = (bx * bx * (3 - 2 * bx)) * (bz * bz * (3 - 2 * bz)) * bzEnd * desertElevFade;
      const isLakesideZone = x >= 230 && x <= 445 && z >= 295 && z <= 635;

      if (holeVert[gIdx] && !isSea[gIdx] && desertFactor < 0.5) {
        // Muted asphalt-slate along narrow road medians & seams, blending to hill turf higher up
        const turfBlend = Math.min(1, Math.max(0, (y - 6.0) * 0.06 + (holeDist[gIdx] === 0 ? 0.35 : 0.0)));
        tmpCol.copy(patchSlateCol).lerp(patchTurfCol, turfBlend);
      } else if (isAirportEdge[gIdx]) {
        if (y > seaLevel + 0.22) {
          tmpCol.copy(riprapCol).lerp(drySandCol, Math.min(0.65, distToLand[gIdx] * 0.08));
        } else if (y > seaLevel - 0.35) {
          tmpCol.copy(wetSandCol).lerp(riprapCol, 0.25);
        } else {
          tmpCol.copy(wetSandCol).lerp(seabedCol, Math.min(1, (seaLevel - 0.35 - y) / 1.5));
        }
      } else if (baseH <= 5.2) {
        // Low coastal perimeter roads -> seamless warm golden sandy Beach promenade down to wet surf!
        if (y > seaLevel - 0.12) {
          const sunMix = Math.max(0, Math.min(1, (patchNoise - 0.35) * 0.28));
          tmpCol.copy(y > seaLevel + 0.35 ? drySandCol : wetSandCol).lerp(duneShadeCol, y > seaLevel + 0.35 ? sunMix : 0);
          if (isLakesideZone) {
            const eastFade = (z >= 395 && z <= 535) ? (1 - THREE.MathUtils.smoothstep(x, 412, 434)) : 1.0;
            const lkBlend = THREE.MathUtils.smoothstep(y, seaLevel - 0.12, seaLevel + 0.26) * eastFade;
            const lkMoss = rockTint.setHex(0x7c7a35).lerp(desertCol.setHex(0x555c2b), Math.max(0, Math.min(1, patchNoise)));
            const lkRock = trackCol.copy(darkGraniteCol).setHex(0x3b3d42).lerp(cliffRockCol, strataNoise * 0.45);
            const lkTone = lkMoss.lerp(lkRock, Math.min(1, Math.max(0, (slope - 0.015) * 9.0 + (patchNoise - 0.45) * 0.4)));
            tmpCol.lerp(lkTone, lkBlend);
          } else if (y <= seaLevel + 0.35) {
            const wetMix = 1.0 - Math.min(1, (y - (seaLevel - 0.38)) / 0.73);
            tmpCol.copy(drySandCol).lerp(wetSandCol, wetMix);
          }
          // Smoothly blend Casa's olive grass border (d=0..2m) organically into golden beach sand (d=2..8.5m)
          if (x < -285 && (z < -48 || x < -480)) {
            const sBridgeCov = Math.max(0, 1 - Math.hypot((x + 657) / 22, (z + 4) / 16));
            const nBridgeCov = Math.max(0, 1 - Math.hypot((x + 304) / 16, (z + 632) / 16));
            const bridgeClear = THREE.MathUtils.smoothstep(Math.max(sBridgeCov, nBridgeCov), 0.15, 0.55);
            const dNoise = Math.sin(x * 0.048 + z * 0.039) * 1.4 + Math.cos(x * 0.031 - z * 0.044) * 1.1;
            const sandT = THREE.MathUtils.smoothstep(distToLand[gIdx] + dNoise, 1.5, 8.5);
            const grassEdge = 1 - Math.max(sandT, bridgeClear);
            if (grassEdge > 0) {
              const casaG = rockTint.setHex(0x4d5d39).lerp(desertCol.setHex(0x596842), Math.sin(x * 0.09 + z * 0.07) * 0.5 + 0.5);
              tmpCol.lerp(casaG, grassEdge);
            }
          }
        } else if (y > seaLevel - 0.38) {
          const wetMix = 1.0 - Math.min(1, (y - (seaLevel - 0.38)) / 0.73);
          tmpCol.copy(drySandCol).lerp(wetSandCol, wetMix);
        } else {
          const deepMix = Math.min(1, (seaLevel - 0.38 - y) / 1.6);
          tmpCol.copy(wetSandCol).lerp(seabedCol, deepMix);
        }
      } else {
        // Elevated city ridges & upper corner angles -> coastal mountain (pahad) rock strata + grassy ledges + cove sand!
        if (y > seaLevel + 2.1) {
          if (isLakesideZone) {
            const mossT = Math.max(0, Math.min(1, patchNoise * 0.75 + Math.sin(x * 0.22 - z * 0.18) * 0.15));
            const elevRock = THREE.MathUtils.smoothstep(y, 9.5, 19.5);
            const rockMix = Math.min(1, Math.max(0, (slope - 0.024) * 7.8 + elevRock * 0.76 + (patchNoise - 0.5) * 0.35));
            tmpCol.setHex(0x525928).lerp(desertCol.setHex(0x7d7b34), mossT);
            rockTint.setHex(0x2e3036).lerp(cliffRockCol, strataNoise * 0.36);
            tmpCol.lerp(rockTint, rockMix);
            // High summit snow cap matching Lakeside's white snow peaks with jagged granite ridges poking through
            const snowNoise = Math.sin(x * 0.15 + z * 0.12) * 4.0 + Math.cos(x * 0.29 - z * 0.23) * 2.4;
            const snowLine = 17.5 + snowNoise + slope * 15.0;
            if (y > snowLine) {
              const snowW = THREE.MathUtils.smoothstep(y, snowLine, snowLine + 2.2) * (1 - THREE.MathUtils.smoothstep(slope, 0.26, 0.48));
              trackCol.setHex(0xe2e8f0);
              tmpCol.lerp(trackCol, snowW);
            }
          } else {
            const rockMix = Math.min(
              1,
              Math.max(0, (slope - 0.022) * 8.5 + (isCornerMountain[gIdx] ? 0.28 : 0) + (patchNoise - 0.5) * 0.65)
            );
            tmpCol.copy(grassCol).lerp(alpineMossCol, Math.max(0, Math.min(1, patchNoise * 0.55)));
            rockTint.copy(cliffRockCol).lerp(darkGraniteCol, strataNoise * 0.6);
            tmpCol.lerp(rockTint, rockMix);
          }
        } else if (y > seaLevel + 0.35) {
          if (isLakesideZone) {
            const lkMoss = rockTint.setHex(0x7c7a35).lerp(desertCol.setHex(0x555c2b), Math.max(0, Math.min(1, patchNoise * 0.65)));
            const rockT = Math.min(1, Math.max(0, (slope - 0.018) * 8.5));
            const surfT = THREE.MathUtils.smoothstep(y, seaLevel - 0.10, seaLevel + 0.45);
            tmpCol.copy(wetSandCol).lerp(lkMoss.lerp(trackCol.setHex(0x3b3d42), rockT), surfT);
          } else {
            const sandMix = 1.0 - Math.min(1, (y - (seaLevel + 0.35)) / 1.75);
            tmpCol.copy(cliffRockCol).lerp(drySandCol, sandMix);
          }
        } else if (y > seaLevel - 0.38) {
          const wetMix = 1.0 - Math.min(1, (y - (seaLevel - 0.38)) / 0.73);
          tmpCol.copy(drySandCol).lerp(wetSandCol, wetMix);
        } else {
          const deepMix = Math.min(1, (seaLevel - 0.38 - y) / 1.6);
          tmpCol.copy(wetSandCol).lerp(seabedCol, deepMix);
        }

        if (desertFactor > 0) {
          if (y > seaLevel + 0.35) {
            const crestMix = Math.max(0, Math.min(1, 0.22 + (patchNoise - 0.5) * 0.25));
            const shadeMix = Math.max(0, Math.min(1, slope * 0.45 + (strataNoise - 0.5) * 0.12));
            desertCol.copy(duneSandCol).lerp(duneCrestCol, crestMix).lerp(duneShadeCol, shadeMix * 0.3);
          } else if (y > seaLevel - 0.38) {
            const wetMix = 1.0 - Math.min(1, (y - (seaLevel - 0.38)) / 0.73);
            desertCol.copy(drySandCol).lerp(wetSandCol, wetMix);
          } else {
            const deepMix = Math.min(1, (seaLevel - 0.38 - y) / 1.6);
            desertCol.copy(wetSandCol).lerp(seabedCol, deepMix);
          }
          tmpCol.lerp(desertCol, desertFactor);
        }
      }

      if (sandTrackMask[gIdx] > 0 && !holeVert[gIdx]) {
        if (y > seaLevel + 0.35) {
          const subtleTint = Math.max(0, Math.min(0.28, (patchNoise - 0.35) * 0.24));
          trackCol.copy(drySandCol).lerp(duneShadeCol, subtleTint);
        } else if (y > seaLevel - 0.38) {
          const wetMix = 1.0 - Math.min(1, (y - (seaLevel - 0.38)) / 0.73);
          trackCol.copy(drySandCol).lerp(wetSandCol, wetMix);
        } else {
          const deepMix = Math.min(1, (seaLevel - 0.38 - y) / 1.6);
          trackCol.copy(wetSandCol).lerp(seabedCol, deepMix);
        }
        tmpCol.lerp(trackCol, sandTrackMask[gIdx]);
      }
      if (grassTrackMask[gIdx] > 0 && !holeVert[gIdx]) {
        // Exact match to Casa_urban_base olive turf (0x435131..0x4d5b3a) so inland bridge corners blend naturally
        const casaTurfA = rockTint.setHex(0x4d5d39);
        const casaTurfB = desertCol.setHex(0x596842);
        trackCol.copy(casaTurfA).lerp(casaTurfB, Math.max(0, Math.min(1, patchNoise)));
        tmpCol.lerp(trackCol, grassTrackMask[gIdx]);
      }

      colors[v * 3] = tmpCol.r;
      colors[v * 3 + 1] = tmpCol.g;
      colors[v * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeBoundingBox();

    detailTex = createCliffDetailTexture(maxAnisotropy);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detailTex,
      roughness: 0.94,
      metalness: 0.03
    });

    mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'CoastalTerrainSkirt';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
  }
  vertIndex = null;
  if (yieldFn) await yieldFn();

  // Bake crisp 512x512 (~2m) GPU coast depth & shoreline mask so water never leaks under terrain
  const mapRes = 512;
  const coastData = new Uint8Array(mapRes * mapRes * 4);
  const spanX = maxX - minX || 1;
  const spanZ = maxZ - minZ || 1;

  let mapSlice = performance.now();
  for (let py = 0; py < mapRes; py++) {
    const gz = (py / (mapRes - 1)) * (nz - 1);
    const iz0 = Math.min(nz - 2, Math.floor(gz));
    const fz = gz - iz0;
    for (let px = 0; px < mapRes; px++) {
      const gx = (px / (mapRes - 1)) * (nx - 1);
      const ix0 = Math.min(nx - 2, Math.floor(gx));
      const fx = gx - ix0;

      const i00 = iz0 * nx + ix0;
      const i10 = i00 + 1;
      const i01 = i00 + nx;
      const i11 = i01 + 1;

      const yTop = finalY[i00] + (finalY[i10] - finalY[i00]) * fx;
      const yBot = finalY[i01] + (finalY[i11] - finalY[i01]) * fx;
      const sampleY = yTop + (yBot - yTop) * fz;

      const landVal = (!isSea[i00] ? 1 : 0) * (1 - fx) * (1 - fz) +
                      (!isSea[i10] ? 1 : 0) * fx * (1 - fz) +
                      (!isSea[i01] ? 1 : 0) * (1 - fx) * fz +
                      (!isSea[i11] ? 1 : 0) * fx * fz;

      const dTop = distToLand[i00] + (distToLand[i10] - distToLand[i00]) * fx;
      const dBot = distToLand[i01] + (distToLand[i11] - distToLand[i01]) * fx;
      const dShore = dTop + (dBot - dTop) * fz;

      const waterDepth = Math.max(0, Math.min(1, (seaLevel - sampleY) / (seaLevel - SEA_FLOOR_Y)));
      const heightShore = sampleY > SEA_FLOOR_Y + 0.15 ? Math.max(0, Math.min(1, 1 - (seaLevel - sampleY) / 1.8)) : 0;
      const shoreBand = Math.max(heightShore, Math.max(0, Math.min(1, 1 - dShore / 26)));

      const pIdx = (py * mapRes + px) * 4;
      coastData[pIdx] = Math.round(waterDepth * 255);
      coastData[pIdx + 1] = Math.round(shoreBand * 255);
      coastData[pIdx + 2] = Math.round(Math.min(1, landVal) * 255);
      coastData[pIdx + 3] = 255;
    }
    if (yieldFn && performance.now() - mapSlice >= 7) {
      await yieldFn();
      mapSlice = performance.now();
    }
  }

  const coastMapTex = new THREE.DataTexture(coastData, mapRes, mapRes, THREE.RGBAFormat);
  coastMapTex.minFilter = THREE.LinearFilter;
  coastMapTex.magFilter = THREE.LinearFilter;
  coastMapTex.wrapS = THREE.ClampToEdgeWrapping;
  coastMapTex.wrapT = THREE.ClampToEdgeWrapping;
  coastMapTex.needsUpdate = true;

  return {
    mesh,
    detailTex,
    coastMapTex,
    grid: {
      minX,
      minZ,
      invSpanX: 1 / spanX,
      invSpanZ: 1 / spanZ,
      step,
      nx,
      nz,
      finalY,
      isSea,
      isHole,
      isBridgeSandVert,
      distToLand
    }
  };
}

/**
 * OceanSystem
 * High-FPS, Early-Z Opaque Photoreal Ocean & Flush Coastal Beach/Mountain System for Z-Night:
 * - Zero BVH rebuild stalls & O(1) bilinear coastal ground lookup (`getCoastalGroundY`)
 * - 3m high-precision beaches flush with road curbs + rocky corner mountains (`pahad`)
 * - Early-Z opaque single-draw-call Ocean + Buoyant surface swim level (`getSwimSurfaceY`)
 */
export class OceanSystem {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./City.js').City|null} [city=null]
   */
  constructor(scene, city = null, deferInit = false, maxAnisotropy = 4) {
    this.scene = scene;
    this.city = city;
    this.maxAnisotropy = maxAnisotropy;
    this.seaLevel = SEA_LEVEL;
    this.seaFloorY = SEA_FLOOR_Y;
    this.time = 0;

    this.geometry = null;
    this.material = null;
    this.waterNormalTex = null;
    this.cliffTex = null;
    this.coastMapTex = null;
    this.mesh = null;
    this.coastalSkirt = null;
    this._coastGrid = null;
    this._uniformsReady = false;

    this._dayShallow = new THREE.Color(0x219296);
    this._nightShallow = new THREE.Color(0x0b3648);
    this._dayDeep = new THREE.Color(0x093b5c);
    this._nightDeep = new THREE.Color(0x05182c);

    if (!deferInit) {
      this.initAsync(null);
    }
  }

  static async createAsync(scene, city = null, maxAnisotropy = 4, yieldFn = null) {
    const os = new OceanSystem(scene, city, true, maxAnisotropy);
    await os.initAsync(yieldFn);
    return os;
  }

  async initAsync(yieldFn = null) {
    this.waterNormalTex = createWaterNormalTexture(this.maxAnisotropy);

    let coastBoundsVec = new THREE.Vector4(-400, -400, 1 / 800, 1 / 800);
    if (this.city) {
      const built = await buildCoastalEnvironment(this.city, this.seaLevel, yieldFn, this.maxAnisotropy);
      if (built) {
        this.coastalSkirt = built.mesh;
        this.cliffTex = built.detailTex;
        this.coastMapTex = built.coastMapTex;
        this._coastGrid = built.grid;
        coastBoundsVec.set(
          built.grid.minX,
          built.grid.minZ,
          built.grid.invSpanX,
          built.grid.invSpanZ
        );
        if (this.coastalSkirt) {
          this.coastalSkirt.visible = false;
          this.scene.add(this.coastalSkirt);
        }
      }
    }

    if (!this.coastMapTex) {
      const fallbackData = new Uint8Array([255, 0, 0, 255]);
      this.coastMapTex = new THREE.DataTexture(fallbackData, 1, 1, THREE.RGBAFormat);
      this.coastMapTex.needsUpdate = true;
    }

    this.geometry = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, OCEAN_SEGMENTS, OCEAN_SEGMENTS);
    this.geometry.rotateX(-Math.PI / 2);

    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uNormalMap: { value: this.waterNormalTex },
        uCoastMap: { value: this.coastMapTex },
        uCoastBounds: { value: coastBoundsVec },
        uShallowColor: { value: this._dayShallow.clone() },
        uDeepColor: { value: this._dayDeep.clone() },
        uSkyHorizon: { value: new THREE.Color(0xb8c8d4) },
        uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.4).normalize() },
        uSunColor: { value: new THREE.Color(0xfff0cf) },
        uMoonDir: { value: new THREE.Vector3(-0.4, 0.7, -0.4).normalize() },
        uNightFactor: { value: 0.0 },
        uHorizonWarmth: { value: 0.0 }
      }
    ]);

    this.material = new THREE.ShaderMaterial({
      uniforms,
      fog: true,
      transparent: false,
      depthWrite: true,
      side: THREE.FrontSide,
      vertexShader: `
        #include <fog_pars_vertex>
        uniform float uTime;
        uniform sampler2D uCoastMap;
        uniform vec4 uCoastBounds;
        varying vec3 vWorldPos;
        varying float vWaveH;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vec2 vUv = (wp.xz - uCoastBounds.xy) * uCoastBounds.zw;
          float vIn = step(0.0, vUv.x) * step(vUv.x, 1.0) * step(0.0, vUv.y) * step(vUv.y, 1.0);
          float coastDepth = mix(1.0, texture2D(uCoastMap, clamp(vUv, 0.002, 0.998)).r, vIn);
          float h = (
            sin(wp.x * 0.24 + wp.z * 0.16 + uTime * 1.25) * 0.040 +
            cos(wp.z * 0.34 - wp.x * 0.21 + uTime * 1.55) * 0.028 +
            sin((wp.x - wp.z) * 0.46 + uTime * 1.95) * 0.014
          ) * smoothstep(0.02, 0.24, coastDepth);
          wp.y += h;
          vWorldPos = wp.xyz;
          vWaveH = h;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: `
        #include <fog_pars_fragment>
        uniform float uTime;
        uniform sampler2D uNormalMap;
        uniform sampler2D uCoastMap;
        uniform vec4 uCoastBounds;
        uniform vec3 uShallowColor;
        uniform vec3 uDeepColor;
        uniform vec3 uSkyHorizon;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uMoonDir;
        uniform float uNightFactor;
        uniform float uHorizonWarmth;

        varying vec3 vWorldPos;
        varying float vWaveH;

        void main() {
          vec2 cUv = vec2(
            (vWorldPos.x - uCoastBounds.x) * uCoastBounds.z,
            (vWorldPos.z - uCoastBounds.y) * uCoastBounds.w
          );
          float inBounds =
            step(0.0, cUv.x) * step(cUv.x, 1.0) *
            step(0.0, cUv.y) * step(cUv.y, 1.0);
          vec4 coastSample = texture2D(uCoastMap, clamp(cUv, 0.002, 0.998));
          float depthNorm = mix(1.0, coastSample.r, inBounds);
          float shoreBand = mix(0.0, coastSample.g, inBounds);
          float landMask = mix(0.0, coastSample.b, inBounds);

          if (landMask > 0.55 && depthNorm < 0.05) discard;

          vec3 toCam = cameraPosition - vWorldPos;
          float camDist = length(toCam);
          vec3 V = toCam / max(camDist, 0.001);
          float detailFade = 1.0 - smoothstep(18.0, 140.0, camDist);

          vec3 n1 = vec3(0.0);
          vec3 n2 = vec3(0.0);
          vec3 N = vec3(0.0, 1.0, 0.0);
          if (detailFade > 0.01 || (shoreBand > 0.01 && depthNorm < 0.25)) {
            vec2 uv1 = vWorldPos.xz * 0.14 + vec2(uTime * 0.020, uTime * 0.014);
            vec2 rotXz = vec2(
              vWorldPos.x * 0.80 - vWorldPos.z * 0.60,
              vWorldPos.x * 0.60 + vWorldPos.z * 0.80
            );
            vec2 uv2 = rotXz * 0.23 + vec2(-uTime * 0.016, uTime * 0.024);
            n1 = texture2D(uNormalMap, uv1).xyz * 2.0 - 1.0;
            n2 = texture2D(uNormalMap, uv2).xyz * 2.0 - 1.0;
            float normalStrength = mix(0.06, 0.24, detailFade);
            N = normalize(vec3(
              (n1.x + n2.x * 0.72) * normalStrength,
              1.0,
              (n1.y + n2.y * 0.72) * normalStrength
            ));
          } else {
            vec2 uv1 = vWorldPos.xz * 0.14 + vec2(uTime * 0.020, uTime * 0.014);
            n1 = texture2D(uNormalMap, uv1).xyz * 2.0 - 1.0;
            N = normalize(vec3(n1.x * 0.06, 1.0, n1.y * 0.06));
          }

          float shallowMix = smoothstep(0.04, 0.68, depthNorm);
          vec3 waterBody = mix(uShallowColor, uDeepColor, shallowMix);
          float crestGlow = smoothstep(-0.015, 0.055, vWaveH) * (1.0 - shallowMix * 0.5);
          waterBody += mix(vec3(0.04, 0.14, 0.16), vec3(0.01, 0.04, 0.06), uNightFactor) * crestGlow;

          float f1 = 1.0 - clamp(dot(N, V), 0.0, 1.0);
          float f2 = f1 * f1;
          float fresnel = 0.03 + 0.97 * (f2 * f2);
          vec3 skyRefl = mix(uSkyHorizon, uDeepColor * 1.45, 0.22);
          skyRefl = mix(skyRefl, uSunColor * 0.92, uHorizonWarmth * 0.28 * (1.0 - uNightFactor * 0.65));
          vec3 col = mix(waterBody, skyRefl, clamp(fresnel * 0.66, 0.0, 0.82));

          vec3 lightDir = normalize(uNightFactor > 0.55 ? uMoonDir : uSunDir);
          float handoffFade = clamp(abs(uNightFactor - 0.55) / 0.22, 0.0, 1.0);
          float lightUp = smoothstep(-0.08, 0.16, lightDir.y) * (0.25 + 0.75 * handoffFade);
          vec3 H = normalize(lightDir + V);
          float h1 = max(dot(N, H), 0.0);
          float h2 = h1 * h1;
          float h4 = h2 * h2;
          float h16 = h4 * h4 * h4 * h4;
          float h128 = h16 * h16 * h16 * h16 * h16 * h16 * h16 * h16;
          vec3 glintCol = mix(uSunColor, vec3(0.76, 0.87, 1.0), uNightFactor);
          col += glintCol * (h128 * 1.4 + h16 * 0.16) * lightUp * mix(1.0, 0.52, uNightFactor);

          if (shoreBand > 0.01 && depthNorm < 0.25) {
            float rippleNoise = (n1.x - n2.y) * 0.5 + 0.5;
            float surfWave = sin(depthNorm * 24.0 - uTime * 2.4 + rippleNoise * 2.6);
            float shoreEdge = (1.0 - smoothstep(0.0, 0.18, depthNorm)) * shoreBand;
            float foamMask = smoothstep(0.24, 0.72, shoreEdge * (0.76 + surfWave * 0.36));
            vec3 foamColor = mix(vec3(0.86, 0.93, 0.96), vec3(0.35, 0.48, 0.62), uNightFactor);
            col = mix(col, foamColor, clamp(foamMask * 0.70, 0.0, 0.74));
          }

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
          float horizonFade = smoothstep(460.0, 720.0, camDist);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, horizonFade);
        }
      `
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'ZNightOcean';
    this.mesh.position.set(0, this.seaLevel, 0);
    this.mesh.frustumCulled = false;
    // Draw AFTER opaque city land/buildings/skirt (renderOrder = 0) so GPU Early-Z skips ocean behind terrain,
    // while still rendering before SkyDome (renderOrder = 5) and all transparent meshes
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    this.scene.add(this.mesh);
  }

  getWaveHeight(x, z) {
    return this.seaLevel + sampleWaveOffset(x, z, this.time);
  }

  /**
   * Natural chest/shoulder swimming float height at world (x, z) for the 0.68m Hero.
   * Keeps head and eyes comfortably above waves.
   * @param {number} x
   * @param {number} z
   * @returns {number}
   */
  getSwimSurfaceY(x, z) {
    return this.getWaveHeight(x, z) - 0.44;
  }

  /**
   * O(1) bilinear coastal cliff / beach / seabed ground lookup (zero allocations, zero BVH overhead).
   * Returns null outside coastal bounds or over pure interior land cells.
   * @param {number} x
   * @param {number} z
   * @returns {number|null}
   */
  getCoastalGroundY(x, z) {
    const g = this._coastGrid;
    if (!g || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    const fxRaw = (x - g.minX) / g.step;
    const fzRaw = (z - g.minZ) / g.step;
    if (fxRaw < 0 || fzRaw < 0 || fxRaw >= g.nx - 1 || fzRaw >= g.nz - 1) {
      return null;
    }
    const ix = Math.floor(fxRaw);
    const iz = Math.floor(fzRaw);
    const fx = fxRaw - ix;
    const fz = fzRaw - iz;

    const i00 = iz * g.nx + ix;
    const i10 = i00 + 1;
    const i01 = i00 + g.nx;
    const i11 = i01 + 1;

    const hasSeaCell = g.isSea[i00] || g.isSea[i10] || g.isSea[i01] || g.isSea[i11];
    const hasHoleCell = g.isHole && (g.isHole[i00] || g.isHole[i10] || g.isHole[i01] || g.isHole[i11]);
    const hasBridgeSandCell = g.isBridgeSandVert && (g.isBridgeSandVert[i00] || g.isBridgeSandVert[i10] || g.isBridgeSandVert[i01] || g.isBridgeSandVert[i11]);
    if (!hasSeaCell && !hasHoleCell && !hasBridgeSandCell) {
      return null;
    }

    const fy = g.finalY;
    const yTop = fy[i00] + (fy[i10] - fy[i00]) * fx;
    const yBot = fy[i01] + (fy[i11] - fy[i01]) * fx;
    return yTop + (yBot - yTop) * fz;
  }

  /**
   * Returns true ONLY for open Ocean outside the City/Airport island (never interior city holes).
   * @param {number} x
   * @param {number} z
   * @returns {boolean}
   */
  isExteriorSeaPoint(x, z) {
    const g = this._coastGrid;
    if (!g || !Number.isFinite(x) || !Number.isFinite(z)) return false;
    const fxRaw = (x - g.minX) / g.step;
    const fzRaw = (z - g.minZ) / g.step;
    if (fxRaw < 0 || fzRaw < 0 || fxRaw >= g.nx - 1 || fzRaw >= g.nz - 1) {
      return true;
    }
    const ix = Math.floor(fxRaw);
    const iz = Math.floor(fzRaw);
    const i00 = iz * g.nx + ix;
    return (
      g.isSea[i00] === 1 &&
      g.isSea[i00 + 1] === 1 &&
      g.isSea[i00 + g.nx] === 1 &&
      g.isSea[i00 + g.nx + 1] === 1
    );
  }

  /**
   * Clamps on-foot swimmer coordinates gently within safe offshore coastal perimeter
   * so the player can always swim back to shore instead of wandering endlessly into fog.
   * @param {THREE.Vector3} pos
   */
  clampSwimmerBounds(pos) {
    const g = this._coastGrid;
    if (!g) return;
    const pad = 6;
    const maxX = g.minX + (g.nx - 1) * g.step - pad;
    const maxZ = g.minZ + (g.nz - 1) * g.step - pad;
    if (pos.x < g.minX + pad) pos.x = g.minX + pad;
    else if (pos.x > maxX) pos.x = maxX;
    if (pos.z < g.minZ + pad) pos.z = g.minZ + pad;
    else if (pos.z > maxZ) pos.z = maxZ;
  }

  /**
   * Returns positive depth (meters below wave surface) at entity height `y`.
   * @param {number} x
   * @param {number} y
   * @param {number} z
   * @returns {number}
   */
  getSubmersionDepth(x, y, z) {
    return Math.max(0, this.getWaveHeight(x, z) - y);
  }

  /**
   * Returns positive water depth (meters below seaLevel) at (x, z) using O(1) coastal grid lookup.
   * Returns 0 on dry land/beaches and deep floor depth in outer ocean.
   * @param {number} x
   * @param {number} z
   * @returns {number}
   */
  getWaterDepth(x, z) {
    const g = this._coastGrid;
    if (!g || !Number.isFinite(x) || !Number.isFinite(z)) return 0;
    const fxRaw = (x - g.minX) / g.step;
    const fzRaw = (z - g.minZ) / g.step;
    if (fxRaw < 0 || fzRaw < 0 || fxRaw >= g.nx - 1 || fzRaw >= g.nz - 1) {
      return this.seaLevel - this.seaFloorY;
    }
    const gy = this.getCoastalGroundY(x, z);
    if (gy === null) return 0;
    return Math.max(0, this.seaLevel - gy);
  }

  /**
   * O(1) distance (meters) from interior City/Airport landmass edge into the sea.
   * Returns 0 on dry land and a large value outside the coastal grid.
   * @param {number} x
   * @param {number} z
   * @returns {number}
   */
  getSeawardDistance(x, z) {
    const g = this._coastGrid;
    if (!g || !Number.isFinite(x) || !Number.isFinite(z)) return 999;
    const fxRaw = (x - g.minX) / g.step;
    const fzRaw = (z - g.minZ) / g.step;
    if (fxRaw < 0 || fzRaw < 0 || fxRaw >= g.nx - 1 || fzRaw >= g.nz - 1) {
      return 64;
    }
    const ix = Math.floor(fxRaw);
    const iz = Math.floor(fzRaw);
    const fx = fxRaw - ix;
    const fz = fzRaw - iz;
    const i00 = iz * g.nx + ix;
    const d0 = g.distToLand[i00] + (g.distToLand[i00 + 1] - g.distToLand[i00]) * fx;
    const d1 = g.distToLand[i00 + g.nx] + (g.distToLand[i00 + g.nx + 1] - g.distToLand[i00 + g.nx]) * fx;
    return d0 + (d1 - d0) * fz;
  }

  /**
   * Returns outward seaward gradient unit vector (dx, dz) pointing away from shore into deep water.
   * Accepts optional `out` object to avoid allocations in tight physics loops.
   * @param {number} x
   * @param {number} z
   * @param {{ dx: number, dz: number }} [out]
   * @returns {{ dx: number, dz: number }}
   */
  getSeawardNormal(x, z, out = null) {
    const res = out || { dx: 0, dz: 0 };
    const s = 3.0;
    let dx = this.getSeawardDistance(x + s, z) - this.getSeawardDistance(x - s, z);
    let dz = this.getSeawardDistance(x, z + s) - this.getSeawardDistance(x, z - s);
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      res.dx = dx / len;
      res.dz = dz / len;
      return res;
    }
    const cx = this.city?.center ? this.city.center.x : 0;
    const cz = this.city?.center ? this.city.center.z : 0;
    const rx = x - cx;
    const rz = z - cz;
    const rLen = Math.hypot(rx, rz) || 1;
    res.dx = rx / rLen;
    res.dz = rz / rLen;
    return res;
  }

  /**
   * Find the nearest valid coastal mooring spot in open exterior ocean near (x, z)
   * matching vessel draft (`minDepth`) and hull clearance, oriented neatly parallel to shore.
   * @param {number} x
   * @param {number} z
   * @param {object} [opts]
   * @returns {{ x: number, z: number, yaw: number, depth: number, shoreDist: number }|null}
   */
  findCoastalMooring(x, z, opts = null) {
    const g = this._coastGrid;
    if (!g || !Number.isFinite(x) || !Number.isFinite(z)) return null;

    const minDepth = opts?.minDepth ?? 0.65;
    const clearance = opts?.clearance ?? 2.4;
    const minDist = opts?.minDist ?? 4.0;
    const maxRadius = opts?.maxRadius ?? 64.0;
    const avoidBoats = opts?.avoidBoats ?? null;
    const ignoreBoat = opts?.ignoreBoat ?? null;
    const idealExtra = opts?.idealStandoff ?? 5.0;

    let bestScore = Infinity;
    let bestX = 0;
    let bestZ = 0;
    let bestDepth = 0;
    let bestShore = 0;
    let found = false;

    const radStep = 3.5;
    const clearSub = clearance * 0.7;

    for (let r = minDist; r <= maxRadius; r += radStep) {
      for (let ai = 0; ai < MOORING_ANGLES; ai++) {
        const cx = x + MOORING_COS[ai] * r;
        const cz = z + MOORING_SIN[ai] * r;

        if (!this.isExteriorSeaPoint(cx, cz)) continue;
        const depth = this.getWaterDepth(cx, cz);
        if (depth < minDepth) continue;

        if (
          !this.isExteriorSeaPoint(cx + clearance, cz) ||
          !this.isExteriorSeaPoint(cx - clearance, cz) ||
          !this.isExteriorSeaPoint(cx, cz + clearance) ||
          !this.isExteriorSeaPoint(cx, cz - clearance)
        ) {
          continue;
        }
        if (
          this.getWaterDepth(cx + clearSub, cz) < 0.28 ||
          this.getWaterDepth(cx - clearSub, cz) < 0.28 ||
          this.getWaterDepth(cx, cz + clearSub) < 0.28 ||
          this.getWaterDepth(cx, cz - clearSub) < 0.28
        ) {
          continue;
        }

        let overlaps = false;
        if (avoidBoats) {
          for (let bi = 0; bi < avoidBoats.length; bi++) {
            const other = avoidBoats[bi];
            if (!other || other === ignoreBoat) continue;
            const op = other.group.position;
            const minSep = clearance + (other.beamRadius || 2.5) + 3.0;
            const dxB = cx - op.x;
            const dzB = cz - op.z;
            if (dxB * dxB + dzB * dzB < minSep * minSep) {
              overlaps = true;
              break;
            }
          }
        }
        if (overlaps) continue;

        const shoreDist = this.getSeawardDistance(cx, cz);
        const idealStandoff = clearance + idealExtra;
        const standoffPenalty = Math.abs(shoreDist - idealStandoff) * 0.45;
        const score = r + standoffPenalty;

        if (score < bestScore) {
          bestScore = score;
          bestX = cx;
          bestZ = cz;
          bestDepth = depth;
          bestShore = shoreDist;
          found = true;
        }
      }
      if (found && r > bestScore + 4) break;
    }

    if (!found) return null;

    const n = this.getSeawardNormal(bestX, bestZ);
    const yaw = Math.atan2(-n.dz, n.dx);
    const out = opts?.out;
    if (out) {
      out.x = bestX;
      out.z = bestZ;
      out.yaw = yaw;
      out.depth = bestDepth;
      out.shoreDist = bestShore;
      return out;
    }
    return { x: bestX, z: bestZ, yaw, depth: bestDepth, shoreDist: bestShore };
  }

  setActive(visible) {
    const show = Boolean(visible);
    if (this.mesh) this.mesh.visible = show;
    if (this.coastalSkirt) this.coastalSkirt.visible = show;
  }

  update(dt, cameraPos, atmo = null) {
    if (!this.mesh || !this.mesh.visible) return;

    this.time += Math.min(dt, 0.05);
    const u = this.material.uniforms;
    u.uTime.value = this.time;

    if (cameraPos && Number.isFinite(cameraPos.x) && Number.isFinite(cameraPos.z)) {
      const sx = Math.round(cameraPos.x / SNAP_STEP) * SNAP_STEP;
      const sz = Math.round(cameraPos.z / SNAP_STEP) * SNAP_STEP;
      this.mesh.position.set(sx, this.seaLevel, sz);
    }

    if (atmo && (atmo.dirty || !this._uniformsReady)) {
      this._uniformsReady = true;
      const nf = atmo.nightFactor || 0;
      u.uNightFactor.value = nf;
      u.uHorizonWarmth.value = atmo.horizonWarmth || 0;
      u.uShallowColor.value.copy(this._dayShallow).lerp(this._nightShallow, nf);
      u.uDeepColor.value.copy(this._dayDeep).lerp(this._nightDeep, nf);
      u.uSkyHorizon.value.copy(atmo.skyHorizon);
      u.uSunColor.value.copy(atmo.sunGlow);
      u.uSunDir.value.copy(atmo.sunDir);
      u.uMoonDir.value.copy(atmo.moonDir);
    }
  }

  dispose() {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh = null;
    }
    if (this.coastalSkirt) {
      this.scene.remove(this.coastalSkirt);
      this.coastalSkirt.geometry.dispose();
      this.coastalSkirt.material.dispose();
      this.coastalSkirt = null;
    }
    this.waterNormalTex?.dispose();
    this.cliffTex?.dispose();
    this.coastMapTex?.dispose();
    this.geometry?.dispose();
    this.material?.dispose();
    this.waterNormalTex = null;
    this.cliffTex = null;
    this.coastMapTex = null;
    this.geometry = null;
    this.material = null;
    this.city = null;
    this._coastGrid = null;
  }
}
