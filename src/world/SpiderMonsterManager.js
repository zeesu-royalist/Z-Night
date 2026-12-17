import * as THREE from 'three';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';

const MODEL_URL = '/models/zombies/spider_monster.glb';
const MODEL_BYTES = 2_640_000;
const MONSTER_COUNT = 1;
const MONSTER_MAX_HP = 3_000;
const TARGET_HEIGHT = 0.72;
const MOVE_SPEED = 1.65;
const MOVE_ACCELERATION = 3.0;
const TURN_SPEED = 5.5;
const COLLISION_RADIUS = 0.34;
const FLOOR_RAY_OFFSET = 1.4;
const MAX_FLOOR_HEIGHT_DELTA = 0.85;
const ATTACK_DISTANCE = 1.08;
const STOP_DISTANCE = 0.86;
const ATTACK_DAMAGE = 4;
const ATTACK_COOLDOWN = 1.9;
const STUCK_RECOVERY_SECONDS = 2.2;
const CATCH_UP_DISTANCE = 10.5;
const CATCH_UP_DELAY = 2.0;
const RECOVERY_COOLDOWN = 4.5;
const RECOVERY_RADII = [0.7, 1.25, 1.8, 2.35, 2.9];
const RECOVERY_DIRECTIONS = Array.from({ length: 12 }, (_, index) => {
  const angle = index * (Math.PI / 6);
  return { sin: Math.sin(angle), cos: Math.cos(angle) };
});
const CLEARANCE_RAYS = [
  { dx: 1, dz: 0, height: 0.28 },
  { dx: -1, dz: 0, height: 0.28 },
  { dx: 0, dz: 1, height: 0.28 },
  { dx: 0, dz: -1, height: 0.28 },
  { dx: 1, dz: 0, height: 0.52 },
  { dx: -1, dz: 0, height: 0.52 },
  { dx: 0, dz: 1, height: 0.52 },
  { dx: 0, dz: -1, height: 0.52 }
];
const HITBOX_TIERS = [
  { yOffset: 0.58, radiusSq: 0.25 * 0.25, isHeadshot: true },
  { yOffset: 0.38, radiusSq: 0.37 * 0.37, isHeadshot: false },
  { yOffset: 0.18, radiusSq: 0.34 * 0.34, isHeadshot: false }
];

function raySphereDistance(ox, oy, oz, dx, dy, dz, sx, sy, sz, radiusSq, minDist, maxDist) {
  const ocx = ox - sx;
  const ocy = oy - sy;
  const ocz = oz - sz;
  const b = ocx * dx + ocy * dy + ocz * dz;
  const c = ocx * ocx + ocy * ocy + ocz * ocz - radiusSq;
  const discriminant = b * b - c;
  if (discriminant < 0) return -1;
  const root = Math.sqrt(discriminant);
  let distance = -b - root;
  if (distance < minDist) distance = -b + root;
  return distance >= minDist && distance <= maxDist ? distance : -1;
}

function lerpAngle(current, target, alpha) {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

export class SpiderMonsterManager {
  constructor(undergroundLab, assetLoader, maxAnisotropy = 4) {
    this.undergroundLab = undergroundLab;
    this.assetLoader = assetLoader;
    this.maxAnisotropy = maxAnisotropy;
    this.group = new THREE.Group();
    this.group.name = 'BasementSpiderMonsters';
    this.group.visible = false;
    this.undergroundLab.basementGroup.add(this.group);

    this.pool = [];
    this.isLoaded = false;
    this.isActive = false;
    this._loadPromise = null;
    this._activeCount = 0;
    this._floorHit = { distance: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
    this._rayHitPoint = new THREE.Vector3();
    this._rayHit = { zombie: null, distance: 0, isHeadshot: false, hitPoint: this._rayHitPoint };
    this._moveDelta = new THREE.Vector3();
    this._testStart = new THREE.Vector3();
    this._testDelta = new THREE.Vector3();
    this._recoveryPosition = new THREE.Vector3();
    this._recoveryFallback = new THREE.Vector3();
  }

  ensureLoaded() {
    if (this.isLoaded) return Promise.resolve();
    if (this._loadPromise) return this._loadPromise;
    if (!this.assetLoader) {
      return Promise.reject(new Error('AssetLoader is unavailable for basement spiders.'));
    }

    this._loadPromise = this.assetLoader
      .loadGLTF(MODEL_URL, null, MODEL_BYTES)
      .then((gltf) => {
        const prototype = gltf?.scene;
        const clip = gltf?.animations?.find((animation) => animation.tracks.length > 0);
        if (!prototype || !clip) {
          throw new Error('The basement spider model is missing its scene or animation.');
        }

        prototype.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(prototype);
        const sourceHeight = bounds.getSize(new THREE.Vector3()).y;
        if (!Number.isFinite(sourceHeight) || sourceHeight <= 0) {
          throw new Error('The basement spider model has invalid dimensions.');
        }

        prototype.scale.multiplyScalar(TARGET_HEIGHT / sourceHeight);
        prototype.updateMatrixWorld(true);
        const scaledBounds = new THREE.Box3().setFromObject(prototype);
        prototype.position.y -= scaledBounds.min.y;

        prototype.traverse((node) => {
          if (!node.isMesh) return;
          node.castShadow = false;
          node.receiveShadow = false;
          node.frustumCulled = false;
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          for (const material of materials) {
            if (material?.map) {
              material.map.anisotropy = Math.min(2, this.maxAnisotropy);
            }
          }
        });

        for (let i = 0; i < MONSTER_COUNT; i++) {
          const model = skeletonClone(prototype);
          const root = new THREE.Group();
          root.name = `BasementSpiderMonster${i + 1}`;
          root.visible = false;
          root.add(model);
          this.group.add(root);

          const mixer = new THREE.AnimationMixer(model);
          const action = mixer.clipAction(clip);
          action.setLoop(THREE.LoopRepeat, Infinity);
          action.play();

          this.pool.push({
            root,
            mixer,
            action,
            position: new THREE.Vector3(),
            yaw: 0,
            speed: 0,
            hp: MONSTER_MAX_HP,
            maxHp: MONSTER_MAX_HP,
            active: false,
            state: 'inactive',
            attackCooldown: 0,
            stuckTimer: 0,
            catchUpTimer: 0,
            recoveryCooldown: 0
          });
        }

        this.isLoaded = true;
        this.assetLoader.cache.delete(MODEL_URL);
      })
      .catch((error) => {
        this.assetLoader.cache.delete(MODEL_URL);
        throw error;
      })
      .finally(() => {
        this._loadPromise = null;
      });

    return this._loadPromise;
  }

  activate(heroPosition, heroYaw = 0) {
    if (!this.isLoaded) {
      throw new Error('Basement spiders must be loaded before activation.');
    }
    this.deactivateAll();

    let spawned = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const monster = this.pool[i];
      const spawn = this._findSpawnPosition(heroPosition, heroYaw, i);
      if (!spawn) {
        console.warn(`[SpiderMonsterManager] No clear spawn position for spider ${i + 1}.`);
        continue;
      }

      monster.active = true;
      monster.state = 'chase';
      monster.hp = monster.maxHp;
      monster.position.copy(spawn);
      monster.yaw = Math.atan2(heroPosition.x - spawn.x, heroPosition.z - spawn.z);
      monster.speed = 0;
      monster.attackCooldown = 0.45 + i * 0.32;
      monster.root.position.copy(spawn);
      monster.root.rotation.y = monster.yaw;
      monster.root.visible = true;
      monster.action.reset();
      monster.action.play();
      monster.mixer.update(0);
      monster.stuckTimer = 0;
      monster.catchUpTimer = 0;
      monster.recoveryCooldown = 0;
      spawned++;
    }

    this._activeCount = spawned;
    this.isActive = spawned > 0;
    this.group.visible = this.isActive;
    return spawned;
  }

  deactivateAll() {
    for (const monster of this.pool) {
      monster.active = false;
      monster.state = 'inactive';
      monster.speed = 0;
      monster.root.visible = false;
    }
    this._activeCount = 0;
    this.isActive = false;
    this.group.visible = false;
  }

  update(dt, heroPosition, onAttackHero = null, heroYaw = 0) {
    if (!this.isActive || !heroPosition) return;

    const step = Math.min(Math.max(dt, 0), 0.05);
    for (const monster of this.pool) {
      if (!monster.active) continue;

      monster.attackCooldown = Math.max(0, monster.attackCooldown - step);
      monster.recoveryCooldown = Math.max(0, monster.recoveryCooldown - step);

      const dx = heroPosition.x - monster.position.x;
      const dz = heroPosition.z - monster.position.z;
      const distance = Math.hypot(dx, dz);
      const targetYaw = Math.atan2(dx, dz);
      const targetSpeed = distance > STOP_DISTANCE ? MOVE_SPEED : 0;
      monster.speed += (targetSpeed - monster.speed) * (1 - Math.exp(-MOVE_ACCELERATION * step));
      monster.action.timeScale = 0.55 + 0.2 * Math.min(1, monster.speed / MOVE_SPEED);
      monster.mixer.update(step);
      monster.yaw = lerpAngle(
        monster.yaw,
        targetYaw,
        1 - Math.exp(-TURN_SPEED * step)
      );

      if (distance > STOP_DISTANCE) {
        const moveDistance = Math.min(distance - STOP_DISTANCE, monster.speed * step);
        this._moveDelta.set(
          (dx / distance) * moveDistance,
          0,
          (dz / distance) * moveDistance
        );
        this.undergroundLab.resolveHorizontalCollision(
          monster.position,
          this._moveDelta,
          COLLISION_RADIUS
        );
        const movedDistance = this._moveDelta.length();
        monster.position.add(this._moveDelta);
        const floorY = this._getFloorY(
          monster.position.x,
          monster.position.z,
          monster.position.y + FLOOR_RAY_OFFSET
        );
        if (
          floorY !== null &&
          Math.abs(floorY - monster.position.y) <= MAX_FLOOR_HEIGHT_DELTA
        ) {
          monster.position.y = floorY;
        }

        if (distance > ATTACK_DISTANCE + 0.5 && movedDistance < moveDistance * 0.2) {
          monster.stuckTimer += step;
        } else {
          monster.stuckTimer = 0;
        }
      } else {
        monster.stuckTimer = 0;
      }

      if (distance <= ATTACK_DISTANCE && monster.attackCooldown <= 0) {
        monster.attackCooldown = ATTACK_COOLDOWN;
        if (onAttackHero) onAttackHero(ATTACK_DAMAGE);
      }

      monster.catchUpTimer = distance >= CATCH_UP_DISTANCE
        ? monster.catchUpTimer + step
        : 0;
      if (
        monster.recoveryCooldown <= 0 &&
        (monster.stuckTimer >= STUCK_RECOVERY_SECONDS || monster.catchUpTimer >= CATCH_UP_DELAY)
      ) {
        const recoveryPosition = this._findRecoveryPosition(heroPosition, heroYaw);
        if (recoveryPosition) {
          monster.position.copy(recoveryPosition);
          monster.yaw = Math.atan2(heroPosition.x - recoveryPosition.x, heroPosition.z - recoveryPosition.z);
          monster.speed = 0;
          monster.stuckTimer = 0;
          monster.catchUpTimer = 0;
          monster.recoveryCooldown = RECOVERY_COOLDOWN;
        } else {
          monster.stuckTimer = 0;
          monster.catchUpTimer = 0;
          monster.recoveryCooldown = 1.2;
        }
      }

      monster.root.position.copy(monster.position);
      monster.root.rotation.y = monster.yaw;
    }
  }

  raycastBulletHit(rayOrigin, rayDir, minDist = 0.25, maxDist = 68.0) {
    if (this._activeCount === 0) return null;

    let bestDistance = maxDist;
    let bestMonster = null;
    let isHeadshot = false;
    const { x: ox, y: oy, z: oz } = rayOrigin;
    const { x: dx, y: dy, z: dz } = rayDir;

    for (const monster of this.pool) {
      if (!monster.active) continue;
      const { x, y, z } = monster.position;
      const projected = (x - ox) * dx + (z - oz) * dz;
      if (projected < minDist - 0.4 || projected > bestDistance + 0.4) continue;

      for (const tier of HITBOX_TIERS) {
        const hitDistance = raySphereDistance(
          ox, oy, oz, dx, dy, dz,
          x, y + tier.yOffset, z,
          tier.radiusSq, minDist, bestDistance
        );
        if (hitDistance > 0 && hitDistance < bestDistance) {
          bestDistance = hitDistance;
          bestMonster = monster;
          isHeadshot = tier.isHeadshot;
        }
      }
    }

    if (!bestMonster) return null;
    this._rayHitPoint.set(
      ox + dx * bestDistance,
      oy + dy * bestDistance,
      oz + dz * bestDistance
    );
    this._rayHit.zombie = bestMonster;
    this._rayHit.distance = bestDistance;
    this._rayHit.isHeadshot = isHeadshot;
    return this._rayHit;
  }

  damageZombie(monster, damage, _dirX = 0, _dirZ = 0, isHeadshot = false) {
    if (!monster?.active) return { killed: false, isHeadshot: false };

    monster.hp = Math.max(0, monster.hp - damage);
    if (monster.hp <= 0) {
      monster.active = false;
      monster.state = 'dead';
      monster.root.visible = false;
      this._activeCount = Math.max(0, this._activeCount - 1);
      if (this._activeCount === 0) {
        this.isActive = false;
        this.group.visible = false;
      }
      return { killed: true, isHeadshot };
    }
    return { killed: false, isHeadshot };
  }

  _findSpawnPosition(heroPosition, heroYaw, index) {
    const bounds = this.undergroundLab.basementBounds;
    const baseAngle = heroYaw + index * ((Math.PI * 2) / MONSTER_COUNT);

    for (let attempt = 0; attempt < 18; attempt++) {
      const ring = Math.floor(attempt / 6);
      const angle = baseAngle + (attempt % 6) * (Math.PI / 12) + ring * 0.52;
      const radius = 2.8 + ring * 0.65 + (index === 0 ? 0 : 0.35);
      const x = heroPosition.x + Math.sin(angle) * radius;
      const z = heroPosition.z + Math.cos(angle) * radius;
      if (
        x < bounds.minX + COLLISION_RADIUS ||
        x > bounds.maxX - COLLISION_RADIUS ||
        z < bounds.minZ + COLLISION_RADIUS ||
        z > bounds.maxZ - COLLISION_RADIUS
      ) {
        continue;
      }

      const y = this._getFloorY(x, z, heroPosition.y + FLOOR_RAY_OFFSET);
      if (y === null || Math.abs(y - heroPosition.y) > MAX_FLOOR_HEIGHT_DELTA) continue;
      if (!this._hasClearApproach(heroPosition, x, z)) continue;

      let crowded = false;
      for (const other of this.pool) {
        if (!other.active) continue;
        const ox = other.position.x - x;
        const oz = other.position.z - z;
        if (ox * ox + oz * oz < 1.8 * 1.8) {
          crowded = true;
          break;
        }
      }
      if (!crowded) return new THREE.Vector3(x, y, z);
    }
    return null;
  }

  _getFloorY(x, z, rayY) {
    const floor = this.undergroundLab.basementFloorBVH;
    if (!floor?.raycast(x, rayY, z, 0, -1, 0, 0, 6, this._floorHit)) return null;
    return this._floorHit.y;
  }

  _hasClearApproach(heroPosition, x, z) {
    this._testStart.copy(heroPosition);
    this._testDelta.set(x - heroPosition.x, 0, z - heroPosition.z);
    this.undergroundLab.resolveHorizontalCollision(
      this._testStart,
      this._testDelta,
      COLLISION_RADIUS
    );
    const resolvedX = this._testStart.x + this._testDelta.x;
    const resolvedZ = this._testStart.z + this._testDelta.z;
    return Math.hypot(resolvedX - x, resolvedZ - z) < 0.55;
  }

  _findRecoveryPosition(heroPosition, heroYaw) {
    const bounds = this.undergroundLab.basementBounds;
    const behindAngle = heroYaw + Math.PI;
    const sinBehind = Math.sin(behindAngle);
    const cosBehind = Math.cos(behindAngle);
    let hasFallback = false;
    for (const radius of RECOVERY_RADII) {
      for (const direction of RECOVERY_DIRECTIONS) {
        const x = heroPosition.x +
          (sinBehind * direction.cos + cosBehind * direction.sin) * radius;
        const z = heroPosition.z +
          (cosBehind * direction.cos - sinBehind * direction.sin) * radius;
        if (
          x < bounds.minX + COLLISION_RADIUS ||
          x > bounds.maxX - COLLISION_RADIUS ||
          z < bounds.minZ + COLLISION_RADIUS ||
          z > bounds.maxZ - COLLISION_RADIUS
        ) continue;

        const y = this._getFloorY(x, z, heroPosition.y + FLOOR_RAY_OFFSET);
        if (y === null || Math.abs(y - heroPosition.y) > MAX_FLOOR_HEIGHT_DELTA) continue;
        if (!hasFallback) {
          this._recoveryFallback.set(x, y, z);
          hasFallback = true;
        }
        if (this._isPositionClear(x, y, z)) {
          return this._recoveryPosition.set(x, y, z);
        }
      }
    }
    return hasFallback ? this._recoveryPosition.copy(this._recoveryFallback) : null;
  }

  _isPositionClear(x, y, z) {
    const obstacles = this.undergroundLab.basementObstacleBVH;
    if (!obstacles) return true;

    for (const ray of CLEARANCE_RAYS) {
      if (
        obstacles.raycast(
          x, y + ray.height, z, ray.dx, 0, ray.dz, 0.02, COLLISION_RADIUS, this._floorHit
        )
      ) {
        return false;
      }
    }
    return true;
  }

  dispose() {
    for (const spider of this.pool) {
      if (spider?.mixer) {
        spider.mixer.stopAllAction();
        spider.mixer.uncacheRoot(spider.root);
      }
    }
    this.group.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.geometry?.dispose?.();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        m.map?.dispose?.();
        m.normalMap?.dispose?.();
        m.roughnessMap?.dispose?.();
        m.metalnessMap?.dispose?.();
        m.emissiveMap?.dispose?.();
        m.dispose?.();
      }
    });
    this.group.parent?.remove(this.group);
    this.pool.length = 0;
    this.isLoaded = false;
    this.isActive = false;
    this._loadPromise = null;
    this._activeCount = 0;
  }
}
