import * as THREE from 'three';

let sharedShadowTex = null;

/**
 * Generate and cache a single soft radial contact-shadow texture
 * shared across Hero and all abandoned/drivable vehicles (zero extra GPU uploads).
 * @returns {THREE.CanvasTexture}
 */
export function getContactShadowTexture() {
  if (sharedShadowTex) return sharedShadowTex;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
  grad.addColorStop(0.0, 'rgba(6, 8, 12, 0.72)');
  grad.addColorStop(0.45, 'rgba(6, 8, 12, 0.42)');
  grad.addColorStop(0.78, 'rgba(6, 8, 12, 0.12)');
  grad.addColorStop(1.0, 'rgba(6, 8, 12, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  sharedShadowTex = new THREE.CanvasTexture(canvas);
  sharedShadowTex.colorSpace = THREE.NoColorSpace;
  return sharedShadowTex;
}

/**
 * Create a lightweight grounded contact-shadow quad mesh.
 * @param {number} width
 * @param {number} depth
 * @param {number} [opacity=0.75]
 * @returns {THREE.Mesh}
 */
export function createContactShadowMesh(width, depth, opacity = 0.75) {
  const geo = new THREE.PlaneGeometry(width, depth);
  const mat = new THREE.MeshBasicMaterial({
    map: getContactShadowTexture(),
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.012;
  mesh.renderOrder = 1;
  return mesh;
}
