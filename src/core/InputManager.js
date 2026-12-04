/**
 * InputManager
 * Keyboard, visible-cursor mouse drag orbit, and scroll-wheel input handler.
 * Keeps mouse cursor visible at all times (no pointer lock).
 */
export class InputManager {
  /**
   * @param {HTMLCanvasElement} domElement
   */
  constructor(domElement) {
    this.domElement = domElement;
    this.keys = new Set();
    this.justPressed = new Set();

    this.isDragging = false;
    this.dragSensitivity = 0.0055;
    this._lastMouseX = 0;
    this._lastMouseY = 0;

    this._mouseDeltaX = 0;
    this._mouseDeltaY = 0;
    this._wheelDelta = 0;

    // Reusable movement axis output
    this.moveInput = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      sprint: false,
      brake: false
    };

    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.onMouseDown = this.onMouseDown.bind(this);
    this.onMouseUp = this.onMouseUp.bind(this);
    this.onMouseMove = this.onMouseMove.bind(this);
    this.onWheel = this.onWheel.bind(this);
    this.onBlur = this.onBlur.bind(this);
    this.onContextMenu = (e) => e.preventDefault();

    this.bindEvents();
  }

  bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);

    this.domElement.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: true });
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  onKeyDown(event) {
    if (!this.keys.has(event.code)) {
      this.justPressed.add(event.code);
    }
    this.keys.add(event.code);
  }

  onKeyUp(event) {
    this.keys.delete(event.code);
  }

  onBlur() {
    this.keys.clear();
    this.justPressed.clear();
    this.isDragging = false;
  }

  /**
   * Consume a single-frame key press (edge-triggered, e.g. KeyE).
   * @param {string} code
   * @returns {boolean}
   */
  consumeKeyPress(code) {
    if (this.justPressed.has(code)) {
      this.justPressed.delete(code);
      return true;
    }
    return false;
  }

  onMouseDown(event) {
    if (event.button === 0 || event.button === 2) {
      this.isDragging = true;
      this._lastMouseX = event.clientX;
      this._lastMouseY = event.clientY;
      this.domElement.style.cursor = 'grabbing';
    }
  }

  onMouseUp() {
    if (this.isDragging) {
      this.isDragging = false;
      this.domElement.style.cursor = 'grab';
    }
  }

  onMouseMove(event) {
    if (this.isDragging) {
      const dx = event.movementX || (event.clientX - this._lastMouseX);
      const dy = event.movementY || (event.clientY - this._lastMouseY);
      this._lastMouseX = event.clientX;
      this._lastMouseY = event.clientY;
      this._mouseDeltaX += dx * this.dragSensitivity;
      this._mouseDeltaY += dy * this.dragSensitivity;
    }
  }

  onWheel(event) {
    this._wheelDelta += Math.sign(event.deltaY) * Math.min(Math.abs(event.deltaY) * 0.004, 1.2);
  }

  /**
   * Read movement & sprint flags without allocating objects.
   * @returns {{ forward: boolean, backward: boolean, left: boolean, right: boolean, sprint: boolean }}
   */
  getMovementInput() {
    this.moveInput.forward = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    this.moveInput.backward = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    this.moveInput.left = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    this.moveInput.right = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    this.moveInput.sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    this.moveInput.brake = this.keys.has('Space');
    return this.moveInput;
  }

  /**
   * Consume accumulated mouse drag delta since last frame.
   * @param {{ x: number, y: number }} out
   */
  consumeMouseDelta(out) {
    out.x = this._mouseDeltaX;
    out.y = this._mouseDeltaY;
    this._mouseDeltaX = 0;
    this._mouseDeltaY = 0;
  }

  /**
   * Consume accumulated scroll wheel delta since last frame.
   * @returns {number}
   */
  consumeWheelDelta() {
    const val = this._wheelDelta;
    this._wheelDelta = 0;
    return val;
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.domElement.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    this.domElement.removeEventListener('wheel', this.onWheel);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
  }
}
