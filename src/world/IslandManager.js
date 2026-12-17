import * as THREE from 'three';
import { createContactShadowMesh } from '../systems/ContactShadow.js';

const RESIDENT_LINES = [
  'Namaste! Main isi island par rehti hoon — yahan bilkul safe hai, koi zombie yahan kabhi nahi aata!',
  'Fikr mat karo, yeh Island ek safe sanctuary hai. Raat ko bhi zombies paani cross karke yahan nahi aa sakte!',
  'Mera ghar yahin hai, aap aaram se yahan ruk sakte ho. Yahan zombies se koi khatra nahi hai!'
];
const RESIDENT_CULL_DIST_SQ = 52.0 * 52.0;
const RESIDENT_TALK_RADIUS_SQ = 2.6 * 2.6;
const RESIDENT_RESET_RADIUS_SQ = 6.2 * 6.2;

// Compact, tightly unified Sanctuary Island behind City East (snug green apron + ocean margin inside bounds)
const ISLAND_BOUNDS = {
  minX: 391.0,
  maxX: 417.0,
  minZ: -10.0,
  maxZ: 15.5
};

const ISLAND_CENTER = {
  x: (ISLAND_BOUNDS.minX + ISLAND_BOUNDS.maxX) * 0.5,
  z: (ISLAND_BOUNDS.minZ + ISLAND_BOUNDS.maxZ) * 0.5
};

// Engine uses 0.36–0.38x real-world meter scale (Hero.targetHeight = 0.68 for a 1.75m human, bikes = 0.90).
// Nest all 3 dioramas snugly edge-to-edge so they read as one connected forest sanctuary compound.
const DIORAMA_1_POS = { x: 400.2, y: 0.40, z: 0.4, yaw: 0.40, scale: 0.38 };
const DIORAMA_2_POS = { x: 405.8, y: 0.24, z: -1.3, yaw: -2.60, scale: 0.38 };
const DIORAMA_3_POS = { x: 404.0, y: 0.14, z: 5.2, yaw: -Math.PI * 0.5, scale: 0.36 };

/**
 * IslandManager
 * Unites the three forest diorama settlements seamlessly into one compact,
 * human-scale Sanctuary Island behind City East with OceanSystem waves on all sides.
 */
export class IslandManager {
  /**
   * @param {THREE.Scene} scene
   * @param {object} assets - { d1: gltf, d2: gltf, d3: gltf }
   * @param {number} [maxAnisotropy=4]
   */
  constructor(scene, assets, maxAnisotropy = 4) {
    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    this.isMobile = isMobile;
    this.scene = scene;
    this.maxAnisotropy = maxAnisotropy;

    this.group = new THREE.Group();
    this.group.name = 'IslandEnvironment';

    this.groundMeshes = [];
    this.obstacleMeshes = [];
    this.boundingBox = new THREE.Box3();

    this._proceduralGeos = [];
    this._proceduralMats = [];
    this._proceduralTex = [];

    this._resident = null;

    this._init(assets);
  }

  _init(assets) {
    this._buildIslandTerrain();

    if (assets?.d1?.scene) {
      this._mountDiorama(assets.d1.scene, DIORAMA_1_POS, 'IslandDiorama1');
    }
    if (assets?.d2?.scene) {
      this._mountDiorama(assets.d2.scene, DIORAMA_2_POS, 'IslandDiorama2');
    }
    if (assets?.d3?.scene) {
      this._mountDiorama(assets.d3.scene, DIORAMA_3_POS, 'IslandDiorama3');
    }

    this.group.updateMatrixWorld(true);
    for (let i = 0; i < this.groundMeshes.length; i++) {
      this.groundMeshes[i].updateMatrixWorld(true);
      this.boundingBox.expandByObject(this.groundMeshes[i]);
    }
    this.boundingBox.expandByObject(this.group);

    this.scene.add(this.group);
  }

  _makeIslandTurfTexture() {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Rich 128x128 forest moss & turf grain so terrain blends naturally with dioramas
    ctx.fillStyle = '#c8ceb8';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2200; i++) {
      const x = (((Math.sin(i * 12.9898) * 43758.5453) % 1) + 1) % 1 * size;
      const y = (((Math.sin(i * 78.233) * 24634.6345) % 1) + 1) % 1 * size;
      const t = i % 4;
      ctx.fillStyle =
        t === 0
          ? 'rgba(130,148,96,0.48)'
          : t === 1
            ? 'rgba(182,174,140,0.44)'
            : t === 2
              ? 'rgba(98,112,72,0.42)'
              : 'rgba(210,208,186,0.34)';
      ctx.fillRect(x, y, 1 + (i % 2), 2 + (i % 2));
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(22, 22);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(2, this.maxAnisotropy);
    this._proceduralTex.push(tex);
    return tex;
  }

  _buildIslandTerrain() {
    const gridN = 40;
    const spanX = ISLAND_BOUNDS.maxX - ISLAND_BOUNDS.minX;
    const spanZ = ISLAND_BOUNDS.maxZ - ISLAND_BOUNDS.minZ;
    const midX = ISLAND_CENTER.x;
    const midZ = ISLAND_CENTER.z;
    // Radii keep every coastline lobe well inside PlaneGeometry bounds so no beach edge is ever clipped
    const rx = spanX * 0.41;
    const rz = spanZ * 0.40;

    const geo = new THREE.PlaneGeometry(spanX, spanZ, gridN, gridN);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    const colSeabed = new THREE.Color(0x4a6f63);
    const colShoreSand = new THREE.Color(0x9a8f72);
    const colMeadow = new THREE.Color(0x5b6e3c);
    const colMoss = new THREE.Color(0x475730);
    const colRock = new THREE.Color(0x6b6456);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + midX;
      const wz = pos.getZ(i) + midZ;

      const dx = (wx - midX) / rx;
      const dz = (wz - midZ) / rz;
      const angle = Math.atan2(dz, dx);
      const cove = 1.0 + 0.06 * Math.sin(angle * 3.0 + 0.5) + 0.04 * Math.cos(angle * 5.0 - 1.1);
      const rad = Math.hypot(dx, dz) / cove;

      // Wrap mossy berms seamlessly around D1 & D2 outer rock walls while keeping yard bowls flush
      const d1 = Math.hypot(wx - DIORAMA_1_POS.x, wz - DIORAMA_1_POS.z);
      const d2 = Math.hypot(wx - DIORAMA_2_POS.x, wz - DIORAMA_2_POS.z);
      const d3 = Math.hypot(wx - DIORAMA_3_POS.x, wz - DIORAMA_3_POS.z);
      const rim1 = Math.exp(-(((d1 - 3.6) / 1.45) ** 2)) * 1.12;
      const rim2 = Math.exp(-(((d2 - 3.4) / 1.65) ** 2)) * 1.32;
      const d3Mask = Math.exp(-((d3 / 3.15) ** 4));
      const rimWrap = Math.max(rim1, rim2) * (1 - d3Mask * 0.85);
      const innerBowl1 = Math.exp(-((d1 / 1.95) ** 2)) * 0.45;
      const innerBowl2 = Math.exp(-((d2 / 1.95) ** 2)) * 0.45;
      const innerBowl3 = d3Mask * 0.44;

      let y = 0.88 + rimWrap - innerBowl1 - innerBowl2;

      // Gently level compact coastal grass landing clearings (west cove & east meadow) for helicopters & resident
      const padWest = Math.exp(-(((wx - 396.5) ** 2 + (wz - 2.8) ** 2) / 6.0));
      const padEast = Math.exp(-(((wx - 410.8) ** 2 + (wz - 4.4) ** 2) / 5.5));
      const meadowPad = Math.max(padWest, padEast);
      y = THREE.MathUtils.lerp(Math.max(0.78, y), 0.90, meadowPad * 0.82);
      y += Math.sin(wx * 0.55) * Math.cos(wz * 0.52) * 0.035 * (1 - meadowPad * 0.75);
      y -= innerBowl3;

      // Taper outer shoreline rim smoothly down into ocean floor
      if (rad > 0.74) {
        const dt = Math.min(1, (rad - 0.74) / 0.24);
        const ds = dt * dt * (3 - 2 * dt);
        y = THREE.MathUtils.lerp(y, -1.25, ds);
      }

      pos.setY(i, y);

      if (y < 0.05) {
        const t = Math.max(0, Math.min(1, (y + 1.25) / 1.30));
        tmpCol.copy(colSeabed).lerp(colShoreSand, t);
      } else if (y < 0.52) {
        const t = Math.max(0, Math.min(1, (y - 0.05) / 0.47));
        tmpCol.copy(colShoreSand).lerp(colMoss, t);
      } else if (y < 0.92) {
        const t = Math.max(0, Math.min(1, (y - 0.52) / 0.40));
        tmpCol.copy(colMoss).lerp(colMeadow, t);
      } else if (y < 1.50) {
        const t = Math.max(0, Math.min(1, (y - 0.92) / 0.58));
        tmpCol.copy(colMeadow).lerp(colMoss, t);
      } else {
        const t = Math.max(0, Math.min(1, (y - 1.50) / 0.90));
        tmpCol.copy(colMoss).lerp(colRock, t);
      }
      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      map: this._makeIslandTurfTexture(),
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'IslandShoreTerrain';
    mesh.position.set(midX, 0, midZ);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    this.group.add(mesh);
    this.groundMeshes.push(mesh);
    this._proceduralGeos.push(geo);
    this._proceduralMats.push(mat);
  }

  _mountDiorama(sceneObj, spec, label) {
    const wrap = new THREE.Group();
    wrap.name = label;
    wrap.position.set(spec.x, spec.y, spec.z);
    wrap.rotation.y = spec.yaw;
    wrap.scale.setScalar(spec.scale);
    wrap.add(sceneObj);
    wrap.updateMatrixWorld(true);

    sceneObj.traverse((child) => {
      if (!child.isMesh) return;
      child.matrixAutoUpdate = false;
      child.updateMatrix();
      child.updateMatrixWorld(true);

      const n = (child.name || '').toLowerCase();
      const mat = child.material;

      const isGround =
        n.includes('groundplane') ||
        n.includes('mossyground') ||
        n.includes('outsidedirt') ||
        n.includes('roadtexture') ||
        n.includes('grassrocktrim') ||
        n.includes('rockdepth') ||
        n.includes('land.002') ||
        n.includes('land002') ||
        n.includes('bridge_mesh') ||
        n.includes('wood_floor');

      const isCutout =
        (!n.includes('bridge_mesh') && !n.includes('river_surface') && mat && (mat.alphaTest > 0 || mat.transparent)) ||
        n.includes('plant') ||
        n.includes('spruceplants') ||
        n.includes('decal') ||
        n.includes('string') ||
        n.includes('naturedirt') ||
        n.includes('chainsawchain') ||
        n.includes('material.011') ||
        n.includes('vine') ||
        n.includes('grass_4') ||
        n.includes('flower') ||
        n.includes('pine_tree_leaf');

      const isGlass = n.includes('glass') || n.includes('river_surface');

      if (mat) {
        const isPlane = n.includes('airplane') || n.includes('planeai');
        const isMetalProp = n.includes('oildrum') || n.includes('chainsaw') || n.includes('metal');
        const isThinSheet = isCutout || isGlass || n.includes('planks') || n.includes('metal') || n.includes('aistandardsurface4') || n.includes('aistandardsurface5') || n.includes('house');
        mat.depthWrite = !isGlass;
        // Use FrontSide on closed solid geometry to cut fragment fillrate in half
        mat.side = isThinSheet ? THREE.DoubleSide : THREE.FrontSide;
        if (!isGlass) {
          mat.transparent = false;
          if (isCutout) mat.alphaTest = 0.34;
        }
        mat.metalness = isPlane || isMetalProp ? 0.22 : 0.0;
        mat.roughness = isGlass ? 0.14 : (isPlane ? 0.56 : 0.90);
        if (mat.map && mat.map.anisotropy > 2) mat.map.anisotropy = 2;
        else if (mat.map && mat.map.anisotropy < Math.min(2, this.maxAnisotropy)) {
          mat.map.anisotropy = Math.min(2, this.maxAnisotropy);
        }
        mat.needsUpdate = true;
      }

      const isVisualOnly =
        isCutout ||
        isGlass ||
        n.includes('aistandardsurface4') ||
        n.includes('aistandardsurface5') ||
        n.includes('chainsaw') ||
        n.includes('blackcable') ||
        n.includes('huntingrifle') ||
        n.includes('redspecial') ||
        n.includes('waterbucket') ||
        n.includes('barstool') ||
        n.includes('corrugatedmetal') ||
        n.includes('workbench') ||
        n.includes('lunches_box') ||
        n.includes('food_food') ||
        n.includes('remington_700') ||
        n.includes('bucket');

      const isMainShadowSilhouette =
        !isGround &&
        !isGlass &&
        (n.includes('house') ||
          n.includes('roof') ||
          n.includes('fargotruck') ||
          n.includes('mini_van') ||
          n.includes('wood_wall') ||
          n.includes('shed') ||
          n.includes('planeai') ||
          n.includes('bigstone') ||
          n.includes('sprucetree') ||
          n.includes('pine_tree_bark') ||
          n.includes('aistandardsurface2') ||
          n.includes('aistandardsurface3'));

      if (isGround) {
        child.castShadow = false;
        child.receiveShadow = true;
        this.groundMeshes.push(child);
      } else if (isVisualOnly) {
        child.castShadow = !this.isMobile && isMainShadowSilhouette;
        child.receiveShadow = !isGlass && !isCutout;
      } else {
        // Structural walls, cabins, trunks, boulders & vehicles remain colliders inside BVH
        child.castShadow = !this.isMobile && isMainShadowSilhouette;
        child.receiveShadow = true;
        this.obstacleMeshes.push(child);
      }
    });

    this.group.add(wrap);
  }

  /**
   * Identify whether a world position sits on the scenic Island.
   * @param {{ x: number, z: number }} pos
   * @returns {'island' | null}
   */
  containsPoint(pos) {
    if (!pos) return null;
    if (
      pos.x >= ISLAND_BOUNDS.minX - 4 &&
      pos.x <= ISLAND_BOUNDS.maxX + 4 &&
      pos.z >= ISLAND_BOUNDS.minZ - 4 &&
      pos.z <= ISLAND_BOUNDS.maxZ + 4
    ) {
      return 'island';
    }
    return null;
  }

  setActive(visible) {
    this.group.visible = Boolean(visible);
  }

  updateVisibility(focusPos, maxDist = 780) {
    if (!focusPos) return;
    const dx = focusPos.x - ISLAND_CENTER.x;
    const dz = focusPos.z - ISLAND_CENTER.z;
    const r = maxDist + 40;
    this.group.visible = dx * dx + dz * dz <= r * r;
  }

  /**
   * Place the compressed Island Resident Girl on the sunny golden sandy beach
   * with idle/talk animations and proximity safe-zone reassurance dialogue.
   */
  attachResident(gltf, city) {
    if (!gltf?.scene || !city || this._resident) return;

    const candidates = [
      [410.5, 4.4],
      [409.6, 4.8],
      [396.8, 4.5]
    ];
    let spawnX = 410.5;
    let spawnZ = 4.4;
    let spawnY = 0.88;
    for (let i = 0; i < candidates.length; i++) {
      const [cx, cz] = candidates[i];
      const gy = city.getGroundHeight(cx, cz, 12);
      if (gy !== null && gy >= 0.70 && gy <= 1.20) {
        spawnX = cx;
        spawnZ = cz;
        spawnY = gy;
        break;
      }
    }

    const root = new THREE.Group();
    root.name = 'IslandResidentGirl';
    root.position.set(spawnX, spawnY, spawnZ);
    // Face northwest/west toward Island cabins & arriving players while standing on the SE golden beach
    root.rotation.y = -Math.PI * 0.65;

    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(model);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const scale = rawSize.y > 0.05 ? 0.62 / rawSize.y : 0.62;
    model.scale.setScalar(scale);
    model.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(model);
    model.position.y = -scaledBox.min.y;
    root.add(model);

    model.traverse((child) => {
      if (!child.isMesh) return;
      child.castShadow = true;
      child.receiveShadow = true;
      child.frustumCulled = false;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m) continue;
        const isHairCutout = (m.name || '').toLowerCase().includes('transp');
        // Body/face ('girl') must be opaque with depthWrite=true so back hair never draws over her face
        m.transparent = false;
        m.depthWrite = true;
        m.alphaTest = isHairCutout ? 0.40 : 0;
        m.side = isHairCutout ? THREE.DoubleSide : THREE.FrontSide;
        m.roughness = 0.80;
        m.metalness = 0.0;
        if (m.map && m.map.anisotropy > 2) m.map.anisotropy = 2;
        m.needsUpdate = true;
      }
    });

    const shadow = createContactShadowMesh(0.42, 0.42, 0.50);
    shadow.position.y = 0.012;
    root.add(shadow);
    this._proceduralGeos.push(shadow.geometry);
    this._proceduralMats.push(shadow.material);

    let mixer = null;
    let idleAction = null;
    let talkAction = null;
    if (gltf.animations && gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(model);
      const idleClip = gltf.animations.find((a) => a.name.toLowerCase() === 'idle') || gltf.animations[0];
      const talkClip = gltf.animations.find((a) => a.name.toLowerCase().includes('talk')) || null;
      if (idleClip) {
        idleAction = mixer.clipAction(idleClip);
        idleAction.play();
      }
      if (talkClip) {
        // Strip root/hip position offsets from talk clip so feet never lift into the air when speaking
        const groundedTracks = talkClip.tracks.filter((t) => !t.name.endsWith('.position'));
        const safeTalkClip = groundedTracks.length > 0
          ? new THREE.AnimationClip(talkClip.name, talkClip.duration, groundedTracks)
          : talkClip;
        talkAction = mixer.clipAction(safeTalkClip);
        talkAction.setEffectiveWeight(0);
        talkAction.play();
      }
    }

    this.group.add(root);
    this._resident = {
      root,
      model,
      mixer,
      idleAction,
      talkAction,
      yaw: root.rotation.y,
      talkTimer: 0,
      greetedThisVisit: false,
      lineIndex: 0,
      lodAccum: 0
    };
  }

  resolveResidentCollision(pos, actorRadius = 0.18) {
    const r = this._resident;
    if (!r || !r.root.visible) return;
    const rp = r.root.position;
    if (Math.abs(pos.y - rp.y) > 1.2) return;
    const dx = pos.x - rp.x;
    const dz = pos.z - rp.z;
    const minDist = actorRadius + 0.16;
    const dSq = dx * dx + dz * dz;
    if (dSq < minDist * minDist && dSq > 1e-6) {
      const d = Math.sqrt(dSq);
      const push = minDist - d;
      pos.x += (dx / d) * push;
      pos.z += (dz / d) * push;
    }
  }

  /**
   * Update Island Resident visibility, idle/talk blending, facing, and safe-zone dialogue trigger.
   * @returns {{ isNear: boolean }}
   */
  updateResident(dt, heroPos, allowInteract, input, onSpeak) {
    const r = this._resident;
    if (!r || !heroPos) return { isNear: false };

    const rp = r.root.position;
    const dx = heroPos.x - rp.x;
    const dz = heroPos.z - rp.z;
    const distSq = dx * dx + dz * dz;

    if (distSq > RESIDENT_CULL_DIST_SQ) {
      if (r.root.visible) r.root.visible = false;
      r.greetedThisVisit = false;
      return { isNear: false };
    }
    if (!r.root.visible) r.root.visible = true;

    if (distSq > RESIDENT_RESET_RADIUS_SQ) {
      r.greetedThisVisit = false;
    }

    if (distSq <= 25.0) {
      const targetYaw = Math.atan2(dx, dz);
      let diff = ((targetYaw - r.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (diff < -Math.PI) diff += Math.PI * 2;
      r.yaw += diff * Math.min(1, dt * 6.5);
      r.root.rotation.y = r.yaw;
    }

    const isNear = Boolean(allowInteract && distSq <= RESIDENT_TALK_RADIUS_SQ && Math.abs(heroPos.y - rp.y) < 1.6);
    const pressedTalk = isNear && input?.consumeKeyPress('KeyE');
    const autoGreet = isNear && !r.greetedThisVisit;

    if (pressedTalk || autoGreet) {
      r.greetedThisVisit = true;
      r.talkTimer = 5.5;
      const line = RESIDENT_LINES[r.lineIndex % RESIDENT_LINES.length];
      r.lineIndex = (r.lineIndex + 1) % RESIDENT_LINES.length;
      if (onSpeak) onSpeak(line, 'ISLAND RESIDENT');
    }

    if (r.talkTimer > 0) r.talkTimer = Math.max(0, r.talkTimer - dt);

    if (r.mixer) {
      if (r.idleAction && r.talkAction) {
        const talkingWeight = r.talkTimer > 0 ? 1 : 0;
        const curTalk = r.talkAction.getEffectiveWeight();
        const nextTalk = THREE.MathUtils.lerp(curTalk, talkingWeight, Math.min(1, dt * 7.0));
        r.talkAction.setEffectiveWeight(nextTalk);
        r.idleAction.setEffectiveWeight(1 - nextTalk);
      }
      if (distSq <= 676.0) {
        r.mixer.update(dt + r.lodAccum);
        r.lodAccum = 0;
      } else {
        r.lodAccum += dt;
        if (r.lodAccum >= 0.05) {
          r.mixer.update(r.lodAccum);
          r.lodAccum = 0;
        }
      }
    }

    return { isNear };
  }

  dispose() {
    if (this._resident?.mixer) {
      this._resident.mixer.stopAllAction();
      this._resident.mixer.uncacheRoot(this._resident.model);
      this._resident = null;
    }
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    for (let i = 0; i < this._proceduralGeos.length; i++) {
      this._proceduralGeos[i].dispose();
    }
    for (let i = 0; i < this._proceduralMats.length; i++) {
      this._proceduralMats[i].dispose();
    }
    for (let i = 0; i < this._proceduralTex.length; i++) {
      this._proceduralTex[i].dispose();
    }
    this._proceduralGeos.length = 0;
    this._proceduralMats.length = 0;
    this._proceduralTex.length = 0;
    this.groundMeshes.length = 0;
    this.obstacleMeshes.length = 0;
  }
}
