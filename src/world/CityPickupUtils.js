const WALL_DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
];

export const cellHash = (cx, cz) =>
  ((cx + 512) & 0x3ff) | (((cz + 512) & 0x3ff) << 10);

export const gridHash = (x, z, cell) =>
  cellHash(Math.floor(x / cell), Math.floor(z / cell));

/**
 * Verify a candidate world coordinate sits outdoors cleanly away from vehicles & buildings.
 */
export function isSpotOpen(city, carManager, x, groundY, z, hitScratch) {
  if (carManager?.carGrid) {
    const cx = Math.floor(x / carManager.carCellSize);
    const cz = Math.floor(z / carManager.carCellSize);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const cars = carManager.carGrid.get(cellHash(cx + ox, cz + oz));
        if (!cars) continue;
        for (let i = 0; i < cars.length; i++) {
          const cp = cars[i].group.position;
          const r = cars[i].radius + 0.35;
          const dx = x - cp.x;
          const dz = z - cp.z;
          if (dx * dx + dz * dz < r * r) return false;
        }
      }
    }
  }

  const bvh = city?.obstacleBVH;
  if (!bvh) return true;
  if (bvh.raycast(x, 80, z, 0, -1, 0, 0, 80 - (groundY + 0.12), hitScratch)) return false;

  const py = groundY + 0.28;
  for (let i = 0; i < 4; i++) {
    if (bvh.raycast(x, py, z, WALL_DIRS[i][0], 0, WALL_DIRS[i][1], 0, 0.45, hitScratch)) return false;
  }
  return true;
}

/**
 * Scan city bounding box once to collect open outdoor ground spots for city pickups.
 */
export function collectOpenCitySpots(city, carManager, { step = 9.5, minHeroDist = 14, spread = 7.5 } = {}) {
  const spots = [];
  if (!city?.boundingBox) return spots;

  const b = city.boundingBox;
  const heroSpawn = city.getStreetSpawnPoint();
  const minDistSq = minHeroDist * minHeroDist;
  const hitScratch = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };

  for (let gx = b.min.x + 8; gx <= b.max.x - 8; gx += step) {
    for (let gz = b.min.z + 8; gz <= b.max.z - 8; gz += step) {
      const x = gx + (Math.random() - 0.5) * spread;
      const z = gz + (Math.random() - 0.5) * spread;
      const dx = x - heroSpawn.x;
      const dz = z - heroSpawn.z;
      if (dx * dx + dz * dz < minDistSq) continue;

      const gy = city.getGroundHeight(x, z, 80);
      if (gy !== null && isSpotOpen(city, carManager, x, gy, z, hitScratch)) {
        spots.push({ x, y: gy, z });
      }
    }
  }
  return spots;
}
