/**
 * SpatialBVH
 * High-performance, zero-allocation Flat Typed-Array Binary AABB BVH
 * for O(log N) raycasting against large static Three.js world meshes.
 */
export class SpatialBVH {
  /**
   * @param {import('three').Mesh[]} meshes - Static meshes with up-to-date matrixWorld
   * @param {number} [maxLeafTris=12]
   */
  constructor(meshes, maxLeafTris = 12) {
    this.maxLeafTris = maxLeafTris;
    this.triVerts = null;
    this.triIndices = null;
    this.nodeBounds = null;
    this.nodeLeftOrFirst = null;
    this.nodeCount = null;
    this.nodeUsed = 0;
    this._nodeCap = 0;

    // Pre-allocated traversal stack (depth <= 64)
    this._stack = new Int32Array(64);

    if (meshes) this._build(meshes);
  }

  /**
   * Build BVH asynchronously in <= 7ms main-thread slices so mobile frames stay fluid.
   */
  static async createAsync(meshes, maxLeafTris = 12, yieldFn = null) {
    const bvh = new SpatialBVH(null, maxLeafTris);
    await bvh._buildAsync(meshes, yieldFn);
    return bvh;
  }

  _ensureNodeCap(needed) {
    if (needed <= this._nodeCap) return;
    const nextCap = Math.max(needed, Math.ceil(this._nodeCap * 1.5));
    const nb = new Float32Array(nextCap * 6);
    nb.set(this.nodeBounds.subarray(0, this.nodeUsed * 6));
    const nl = new Int32Array(nextCap);
    nl.set(this.nodeLeftOrFirst.subarray(0, this.nodeUsed));
    const nc = new Int32Array(nextCap);
    nc.set(this.nodeCount.subarray(0, this.nodeUsed));
    this.nodeBounds = nb;
    this.nodeLeftOrFirst = nl;
    this.nodeCount = nc;
    this._nodeCap = nextCap;
  }

  _initBuild(meshes) {
    let totalTris = 0;
    for (let m = 0; m < meshes.length; m++) {
      const geo = meshes[m].geometry;
      if (!geo || !geo.attributes.position) continue;
      totalTris += geo.index ? (geo.index.count / 3) | 0 : (geo.attributes.position.count / 3) | 0;
    }
    if (totalTris === 0) return null;
    const triVerts = new Float32Array(totalTris * 9);
    const triCentroids = new Float32Array(totalTris * 3);
    const triIndices = new Int32Array(totalTris);
    const initNodes = Math.max(64, Math.ceil(totalTris * 0.42) + 128);
    this._nodeCap = initNodes;
    this.triVerts = triVerts;
    this.triIndices = triIndices;
    this.nodeBounds = new Float32Array(initNodes * 6);
    this.nodeLeftOrFirst = new Int32Array(initNodes);
    this.nodeCount = new Int32Array(initNodes);
    return { totalTris, triVerts, triCentroids, triIndices };
  }

  _bakeMesh(mesh, triVerts, triCentroids, triIndices, triOffset) {
    const geo = mesh.geometry;
    const pos = geo?.attributes?.position;
    if (!pos) return triOffset;
    const idx = geo.index;
    const count = idx ? idx.count : pos.count;
    const e = mesh.matrixWorld.elements;
    const e0 = e[0], e1 = e[1], e2 = e[2];
    const e4 = e[4], e5 = e[5], e6 = e[6];
    const e8 = e[8], e9 = e[9], e10 = e[10];
    const e12 = e[12], e13 = e[13], e14 = e[14];

    for (let i = 0; i < count; i += 3) {
      const i0 = idx ? idx.getX(i) : i;
      const i1 = idx ? idx.getX(i + 1) : i + 1;
      const i2 = idx ? idx.getX(i + 2) : i + 2;

      const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0);
      const x1 = pos.getX(i1), y1 = pos.getY(i1), z1 = pos.getZ(i1);
      const x2 = pos.getX(i2), y2 = pos.getY(i2), z2 = pos.getZ(i2);

      const wx0 = e0 * x0 + e4 * y0 + e8 * z0 + e12;
      const wy0 = e1 * x0 + e5 * y0 + e9 * z0 + e13;
      const wz0 = e2 * x0 + e6 * y0 + e10 * z0 + e14;

      const wx1 = e0 * x1 + e4 * y1 + e8 * z1 + e12;
      const wy1 = e1 * x1 + e5 * y1 + e9 * z1 + e13;
      const wz1 = e2 * x1 + e6 * y1 + e10 * z1 + e14;

      const wx2 = e0 * x2 + e4 * y2 + e8 * z2 + e12;
      const wy2 = e1 * x2 + e5 * y2 + e9 * z2 + e13;
      const wz2 = e2 * x2 + e6 * y2 + e10 * z2 + e14;

      const vBase = triOffset * 9;
      triVerts[vBase] = wx0; triVerts[vBase + 1] = wy0; triVerts[vBase + 2] = wz0;
      triVerts[vBase + 3] = wx1; triVerts[vBase + 4] = wy1; triVerts[vBase + 5] = wz1;
      triVerts[vBase + 6] = wx2; triVerts[vBase + 7] = wy2; triVerts[vBase + 8] = wz2;

      const cBase = triOffset * 3;
      triCentroids[cBase] = (wx0 + wx1 + wx2) * 0.33333334;
      triCentroids[cBase + 1] = (wy0 + wy1 + wy2) * 0.33333334;
      triCentroids[cBase + 2] = (wz0 + wz1 + wz2) * 0.33333334;

      triIndices[triOffset] = triOffset;
      triOffset++;
    }
    return triOffset;
  }

  _finalizeBuild(totalTris, triVerts, triIndices) {
    const moved = new Uint8Array(totalTris);
    for (let i = 0; i < totalTris; i++) {
      if (moved[i] || triIndices[i] === i) {
        moved[i] = 1;
        continue;
      }
      const b0 = i * 9;
      const t0 = triVerts[b0], t1 = triVerts[b0 + 1], t2 = triVerts[b0 + 2];
      const t3 = triVerts[b0 + 3], t4 = triVerts[b0 + 4], t5 = triVerts[b0 + 5];
      const t6 = triVerts[b0 + 6], t7 = triVerts[b0 + 7], t8 = triVerts[b0 + 8];
      let cur = i;
      while (true) {
        const src = triIndices[cur];
        moved[cur] = 1;
        if (src === i) {
          const d = cur * 9;
          triVerts[d] = t0; triVerts[d + 1] = t1; triVerts[d + 2] = t2;
          triVerts[d + 3] = t3; triVerts[d + 4] = t4; triVerts[d + 5] = t5;
          triVerts[d + 6] = t6; triVerts[d + 7] = t7; triVerts[d + 8] = t8;
          break;
        }
        triVerts.copyWithin(cur * 9, src * 9, src * 9 + 9);
        cur = src;
      }
    }
    this.triIndices = null;

    if (this._nodeCap - this.nodeUsed > this._nodeCap * 0.18) {
      this.nodeBounds = this.nodeBounds.slice(0, this.nodeUsed * 6);
      this.nodeLeftOrFirst = this.nodeLeftOrFirst.slice(0, this.nodeUsed);
      this.nodeCount = this.nodeCount.slice(0, this.nodeUsed);
      this._nodeCap = this.nodeUsed;
    }
  }

  _build(meshes) {
    const state = this._initBuild(meshes);
    if (!state) return;
    const { totalTris, triVerts, triCentroids, triIndices } = state;
    let triOffset = 0;
    for (let m = 0; m < meshes.length; m++) {
      triOffset = this._bakeMesh(meshes[m], triVerts, triCentroids, triIndices, triOffset);
    }
    this.nodeUsed = 1;
    this._subdivide(0, 0, totalTris, triVerts, triCentroids, triIndices, 0);
    this._finalizeBuild(totalTris, triVerts, triIndices);
  }

  async _buildAsync(meshes, yieldFn) {
    const state = this._initBuild(meshes);
    if (!state) return;
    const { totalTris, triVerts, triCentroids, triIndices } = state;
    let triOffset = 0;
    let tSlice = performance.now();
    for (let m = 0; m < meshes.length; m++) {
      triOffset = this._bakeMesh(meshes[m], triVerts, triCentroids, triIndices, triOffset);
      if (yieldFn && performance.now() - tSlice >= 7) {
        await yieldFn();
        tSlice = performance.now();
      }
    }
    if (yieldFn) await yieldFn();
    this.nodeUsed = 1;
    this._subdivide(0, 0, totalTris, triVerts, triCentroids, triIndices, 0);
    if (yieldFn) await yieldFn();
    this._finalizeBuild(totalTris, triVerts, triIndices);
  }

  _updateBounds(nodeIdx, start, count, triVerts, triIndices) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = start; i < start + count; i++) {
      const v = triIndices[i] * 9;
      for (let k = 0; k < 9; k += 3) {
        const x = triVerts[v + k];
        const y = triVerts[v + k + 1];
        const z = triVerts[v + k + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }

    const b = nodeIdx * 6;
    this.nodeBounds[b] = minX;
    this.nodeBounds[b + 1] = minY;
    this.nodeBounds[b + 2] = minZ;
    this.nodeBounds[b + 3] = maxX;
    this.nodeBounds[b + 4] = maxY;
    this.nodeBounds[b + 5] = maxZ;
  }

  _subdivide(nodeIdx, start, count, triVerts, triCentroids, triIndices, depth) {
    this._updateBounds(nodeIdx, start, count, triVerts, triIndices);

    if (count <= this.maxLeafTris || depth >= 48) {
      this.nodeLeftOrFirst[nodeIdx] = start;
      this.nodeCount[nodeIdx] = count;
      return;
    }

    // Choose split axis along longest centroid span
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let i = start; i < start + count; i++) {
      const c = triIndices[i] * 3;
      const cx = triCentroids[c], cy = triCentroids[c + 1], cz = triCentroids[c + 2];
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
    }

    const sx = cMaxX - cMinX;
    const sy = cMaxY - cMinY;
    const sz = cMaxZ - cMinZ;
    let axis = 0;
    if (sy > sx && sy >= sz) axis = 1;
    else if (sz > sx && sz > sy) axis = 2;

    const splitPos = axis === 0 ? (cMinX + cMaxX) * 0.5 : (axis === 1 ? (cMinY + cMaxY) * 0.5 : (cMinZ + cMaxZ) * 0.5);

    // Partition in-place
    let left = start;
    let right = start + count - 1;
    while (left <= right) {
      const cVal = triCentroids[triIndices[left] * 3 + axis];
      if (cVal < splitPos) {
        left++;
      } else {
        const tmp = triIndices[left];
        triIndices[left] = triIndices[right];
        triIndices[right] = tmp;
        right--;
      }
    }

    let leftCount = left - start;
    // Fallback to even split if all centroids collapsed on one side
    if (leftCount === 0 || leftCount === count) {
      leftCount = count >> 1;
    }

    const leftChild = this.nodeUsed;
    const rightChild = leftChild + 1;
    this._ensureNodeCap(rightChild + 1);
    this.nodeUsed += 2;

    this.nodeLeftOrFirst[nodeIdx] = leftChild;
    this.nodeCount[nodeIdx] = 0; // Internal node

    this._subdivide(leftChild, start, leftCount, triVerts, triCentroids, triIndices, depth + 1);
    this._subdivide(rightChild, start + leftCount, count - leftCount, triVerts, triCentroids, triIndices, depth + 1);
  }

  /**
   * Slab ray-AABB intersection returning entry tmin (or Infinity if miss).
   */
  _intersectBox(nodeIdx, ox, oy, oz, invDx, invDy, invDz, maxDist) {
    const b = nodeIdx * 6;
    const tx1 = (this.nodeBounds[b] - ox) * invDx;
    const tx2 = (this.nodeBounds[b + 3] - ox) * invDx;
    let tmin = tx1 < tx2 ? tx1 : tx2;
    let tmax = tx1 > tx2 ? tx1 : tx2;

    const ty1 = (this.nodeBounds[b + 1] - oy) * invDy;
    const ty2 = (this.nodeBounds[b + 4] - oy) * invDy;
    const tminY = ty1 < ty2 ? ty1 : ty2;
    const tmaxY = ty1 > ty2 ? ty1 : ty2;
    if (tminY > tmin) tmin = tminY;
    if (tmaxY < tmax) tmax = tmaxY;

    const tz1 = (this.nodeBounds[b + 2] - oz) * invDz;
    const tz2 = (this.nodeBounds[b + 5] - oz) * invDz;
    const tminZ = tz1 < tz2 ? tz1 : tz2;
    const tmaxZ = tz1 > tz2 ? tz1 : tz2;
    if (tminZ > tmin) tmin = tminZ;
    if (tmaxZ < tmax) tmax = tmaxZ;

    return (tmax >= 0 && tmin <= tmax && tmin < maxDist) ? (tmin > 0 ? tmin : 0) : Infinity;
  }

  /**
   * Find closest ray intersection in [minDist, maxDist]. Zero allocations.
   * @param {number} ox - Ray origin X
   * @param {number} oy - Ray origin Y
   * @param {number} oz - Ray origin Z
   * @param {number} dx - Normalized direction X
   * @param {number} dy - Normalized direction Y
   * @param {number} dz - Normalized direction Z
   * @param {number} minDist
   * @param {number} maxDist
   * @param {{ distance: number, x: number, y: number, z: number, nx: number, ny: number, nz: number }} outHit
   * @returns {boolean} True if hit found
   */
  raycast(ox, oy, oz, dx, dy, dz, minDist, maxDist, outHit) {
    if (!this.triVerts || this.nodeUsed === 0) return false;

    const invDx = 1 / (Math.abs(dx) > 1e-12 ? dx : 1e-12);
    const invDy = 1 / (Math.abs(dy) > 1e-12 ? dy : 1e-12);
    const invDz = 1 / (Math.abs(dz) > 1e-12 ? dz : 1e-12);

    if (this._intersectBox(0, ox, oy, oz, invDx, invDy, invDz, maxDist) === Infinity) {
      return false;
    }

    let bestDist = maxDist;
    let hitFound = false;
    let hitNx = 0, hitNy = 1, hitNz = 0;

    const stack = this._stack;
    let sp = 0;
    stack[sp++] = 0;

    const triVerts = this.triVerts;

    while (sp > 0) {
      const nodeIdx = stack[--sp];
      const count = this.nodeCount[nodeIdx];

      if (count > 0) {
        // Leaf node: double-sided Moller-Trumbore ray-triangle test (cache-linear vertices)
        const first = this.nodeLeftOrFirst[nodeIdx];
        for (let i = first; i < first + count; i++) {
          const v = i * 9;
          const ax = triVerts[v], ay = triVerts[v + 1], az = triVerts[v + 2];
          const e1x = triVerts[v + 3] - ax, e1y = triVerts[v + 4] - ay, e1z = triVerts[v + 5] - az;
          const e2x = triVerts[v + 6] - ax, e2y = triVerts[v + 7] - ay, e2z = triVerts[v + 8] - az;

          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;

          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -1e-8 && det < 1e-8) continue;

          const invDet = 1 / det;
          const tx = ox - ax, ty = oy - ay, tz = oz - az;
          const u = (tx * px + ty * py + tz * pz) * invDet;
          if (u < 0 || u > 1) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;
          const vParam = (dx * qx + dy * qy + dz * qz) * invDet;
          if (vParam < 0 || u + vParam > 1) continue;

          const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (t >= minDist && t < bestDist) {
            bestDist = t;
            hitFound = true;
            // Geometric normal (flip to face incoming ray)
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            if (nx * dx + ny * dy + nz * dz > 0) {
              nx = -nx; ny = -ny; nz = -nz;
            }
            hitNx = nx; hitNy = ny; hitNz = nz;
          }
        }
      } else {
        // Internal node: order children front-to-back for early pruning
        const left = this.nodeLeftOrFirst[nodeIdx];
        const right = left + 1;
        const dLeft = this._intersectBox(left, ox, oy, oz, invDx, invDy, invDz, bestDist);
        const dRight = this._intersectBox(right, ox, oy, oz, invDx, invDy, invDz, bestDist);

        if (dLeft < dRight) {
          if (dRight < bestDist) stack[sp++] = right;
          if (dLeft < bestDist) stack[sp++] = left;
        } else {
          if (dLeft < bestDist) stack[sp++] = left;
          if (dRight < bestDist) stack[sp++] = right;
        }
      }
    }

    if (hitFound) {
      outHit.distance = bestDist;
      outHit.x = ox + dx * bestDist;
      outHit.y = oy + dy * bestDist;
      outHit.z = oz + dz * bestDist;
      const nLen = Math.hypot(hitNx, hitNy, hitNz) || 1;
      outHit.nx = hitNx / nLen;
      outHit.ny = hitNy / nLen;
      outHit.nz = hitNz / nLen;
    }

    return hitFound;
  }

  dispose() {
    this.triVerts = null;
    this.triIndices = null;
    this.nodeBounds = null;
    this.nodeLeftOrFirst = null;
    this.nodeCount = null;
    this.nodeUsed = 0;
  }
}

/**
 * Shared O(1) interior room slab clamp + optional BVH raycast for indoor camera containment.
 */
export function clampCameraDistance(origin, d, maxDistance, bounds, bvh, hit, minDist = 0.24) {
  let t = maxDistance;
  if (bounds) {
    if (d.x > 1e-5) t = Math.min(t, (bounds.maxX - origin.x) / d.x);
    else if (d.x < -1e-5) t = Math.min(t, (bounds.minX - origin.x) / d.x);
    if (d.y > 1e-5) t = Math.min(t, (bounds.maxY - origin.y) / d.y);
    else if (d.y < -1e-5) t = Math.min(t, (bounds.minY - origin.y) / d.y);
    if (d.z > 1e-5) t = Math.min(t, (bounds.maxZ - origin.z) / d.z);
    else if (d.z < -1e-5) t = Math.min(t, (bounds.minZ - origin.z) / d.z);
    t = Math.max(minDist, t);
  }
  if (!bvh) return t;
  return bvh.raycast(origin.x, origin.y, origin.z, d.x, d.y, d.z, 0.10, t, hit)
    ? Math.max(minDist, Math.min(t, hit.distance - 0.16))
    : t;
}
