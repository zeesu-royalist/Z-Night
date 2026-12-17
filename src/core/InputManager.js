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
    this.isLeftDown = false;
    this.isRightDown = false;
    this.fpsPointerMode = false;
    this.dragSensitivity = 0.0055;
    this.fpsSensitivity = 0.0048;
    this.lockedSensitivity = 0.0044;
    this._hasLastMouse = false;
    this._lastMouseX = 0;
    this._lastMouseY = 0;
    this._cursorXNorm = 0.5;
    this._cursorYNorm = 0.5;
    this._ignoreNextLockedMove = false;

    this._mouseDeltaX = 0;
    this._mouseDeltaY = 0;
    this._wheelDelta = 0;

    // Virtual mobile touch inputs & multi-touch camera look state
    this.virtualKeys = new Set();
    this._lookTouchId = null;
    this._lastTouchX = 0;
    this._lastTouchY = 0;
    this._pinchDist = 0;
    this._viewportW = window.innerWidth || 1280;
    this._viewportH = window.innerHeight || 720;
    this._rotatedLandscape = document.documentElement.classList.contains('force-landscape');
    this.touchLookSensitivity = 0.0105;

    // Reusable movement axis output
    this.moveInput = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      sprint: false,
      brake: false,
      ascend: false,
      descend: false
    };

    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.onMouseDown = this.onMouseDown.bind(this);
    this.onMouseUp = this.onMouseUp.bind(this);
    this.onMouseMove = this.onMouseMove.bind(this);
    this.onMouseEnter = this.onMouseEnter.bind(this);
    this.onPointerLockChange = this.onPointerLockChange.bind(this);
    this.onWheel = this.onWheel.bind(this);
    this.onTouchStart = this.onTouchStart.bind(this);
    this.onTouchMove = this.onTouchMove.bind(this);
    this.onTouchEnd = this.onTouchEnd.bind(this);
    this.onBlur = this.onBlur.bind(this);
    this.onResize = () => {
      this._viewportW = window.innerWidth || 1280;
      this._viewportH = window.innerHeight || 720;
      this._rotatedLandscape = document.documentElement.classList.contains('force-landscape');
    };
    this.onContextMenu = (e) => e.preventDefault();
    this.onBlockCopy = (e) => {
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges?.();
    };

    this.bindEvents();
  }

  bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('resize', this.onResize);

    this.domElement.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('pointermove', this.onMouseMove);
    this.domElement.addEventListener('mouseenter', this.onMouseEnter);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockChange);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: true });
    window.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('copy', this.onBlockCopy);
    window.addEventListener('cut', this.onBlockCopy);
    window.addEventListener('selectstart', this.onBlockCopy);
    window.addEventListener('dragstart', this.onBlockCopy);
    this.domElement.addEventListener('touchstart', this.onTouchStart, { passive: false });
    this.domElement.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.domElement.addEventListener('touchend', this.onTouchEnd, { passive: false });
    this.domElement.addEventListener('touchcancel', this.onTouchEnd, { passive: false });
  }

  onMouseEnter(event) {
    this._lastMouseX = event.clientX;
    this._lastMouseY = event.clientY;
    this._hasLastMouse = true;
  }

  onPointerLockChange() {
    this._ignoreNextLockedMove = true;
    this._hasLastMouse = false;
    this._mouseDeltaX = 0;
    this._mouseDeltaY = 0;
  }

  setFirstPersonControl(enabled) {
    const next = Boolean(enabled);
    if (this.fpsPointerMode === next) return;
    this.fpsPointerMode = next;
    // Reset mouse delta & anchor to avoid first-frame camera whip when toggling Space
    this._mouseDeltaX = 0;
    this._mouseDeltaY = 0;
    this._hasLastMouse = false;
    this._cursorXNorm = 0.5;
    this._cursorYNorm = 0.5;
    if (!next && document.pointerLockElement === this.domElement) {
      document.exitPointerLock?.();
    }
    this.domElement.style.cursor = next ? 'crosshair' : 'grab';
  }

  onKeyDown(event) {
    if (event.ctrlKey || event.metaKey) {
      if (event.code === 'KeyC' || event.code === 'KeyX' || event.code === 'KeyA' || event.code === 'KeyU' || event.code === 'KeyS') {
        event.preventDefault();
        return;
      }
    }
    if (event.code === 'Space') {
      event.preventDefault();
    }
    if (event.repeat) return;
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
    this.virtualKeys.clear();
    this.justPressed.clear();
    this.isDragging = false;
    this.isLeftDown = false;
    this.isRightDown = false;
    this._lookTouchId = null;
    this._pinchDist = 0;
    this._hasLastMouse = false;
    this._cursorXNorm = 0.5;
    this._cursorYNorm = 0.5;
  }

  /**
   * Hold or release a virtual touch key (adds to justPressed on rising edge).
   * @param {string} code
   * @param {boolean} pressed
   */
  setVirtualKey(code, pressed) {
    if (pressed) {
      if (!this.virtualKeys.has(code) && !this.keys.has(code)) {
        this.justPressed.add(code);
      }
      this.virtualKeys.add(code);
    } else {
      this.virtualKeys.delete(code);
    }
  }

  /**
   * Trigger a one-shot edge press (for tap buttons like Interact/Reload/Aim).
   * @param {string} code
   */
  triggerVirtualKeyPress(code) {
    this.justPressed.add(code);
  }

  /**
   * Inject camera look delta (used by touch look drag & drag-to-aim FIRE button).
   * @param {number} dx
   * @param {number} dy
   */
  addLookDelta(dx, dy) {
    this._mouseDeltaX += dx;
    this._mouseDeltaY += dy;
  }

  /**
   * Check physical or virtual key state.
   * @param {string} code
   * @returns {boolean}
   */
  hasKey(code) {
    return this.keys.has(code) || this.virtualKeys.has(code);
  }

  /**
   * True when virtual mobile forward/back movement is active.
   * @returns {boolean}
   */
  hasVirtualMovement() {
    return (
      this.virtualKeys.has('KeyW') ||
      this.virtualKeys.has('KeyS') ||
      this.virtualKeys.has('KeyA') ||
      this.virtualKeys.has('KeyD')
    );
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

  /**
   * Flush unconsumed single-frame edge presses at the end of each frame so keys
   * pressed inside a vehicle or non-combat zone (e.g. Space brake/ascend) never leak out.
   */
  endFrame() {
    if (this.justPressed.size > 0) {
      this.justPressed.clear();
    }
  }

  onMouseDown(event) {
    this._lastMouseX = event.clientX;
    this._lastMouseY = event.clientY;
    this._hasLastMouse = true;
    const isLeft = event.button === 0;
    const isRight = event.button === 2;
    if (!isLeft && !isRight) return;

    if (isLeft) this.isLeftDown = true;
    else this.isRightDown = true;

    if (this.fpsPointerMode) {
      if (!document.pointerLockElement && this.domElement.requestPointerLock) {
        try {
          const lockPromise = this.domElement.requestPointerLock();
          if (lockPromise && typeof lockPromise.catch === 'function') {
            lockPromise.catch(() => {});
          }
        } catch {
          // Fallback seamlessly to unlocked cursor look if pointer lock is unavailable
        }
      }
    } else {
      this.isDragging = true;
      this.domElement.style.cursor = 'grabbing';
    }
  }

  onMouseUp(event) {
    if (!event || event.button === 0) {
      this.isLeftDown = false;
    }
    if (!event || event.button === 2) {
      this.isRightDown = false;
    }
    if (!this.fpsPointerMode && !this.isRightDown && !this.isLeftDown && this.isDragging) {
      this.isDragging = false;
      this.domElement.style.cursor = 'grab';
    }
  }

  onMouseMove(event) {
    if (event.pointerType === 'touch') return;

    if (document.pointerLockElement) {
      const rawDx = event.movementX || 0;
      const rawDy = event.movementY || 0;
      if (this._ignoreNextLockedMove) {
        this._ignoreNextLockedMove = false;
        if (Math.abs(rawDx) > 150 || Math.abs(rawDy) > 150) return;
      }
      const dx = Math.max(-120, Math.min(120, rawDx));
      const dy = Math.max(-120, Math.min(120, rawDy));
      this._mouseDeltaX += dx * this.lockedSensitivity;
      this._mouseDeltaY += dy * this.lockedSensitivity;
      this._cursorXNorm = 0.5;
      this._cursorYNorm = 0.5;
      return;
    }

    const w = this._viewportW;
    const h = this._viewportH;
    this._cursorXNorm = Math.max(0, Math.min(1, event.clientX / w));
    this._cursorYNorm = Math.max(0, Math.min(1, event.clientY / h));

    if (!this._hasLastMouse) {
      this._lastMouseX = event.clientX;
      this._lastMouseY = event.clientY;
      this._hasLastMouse = true;
      if (this.fpsPointerMode && (event.movementX || event.movementY)) {
        const dx = Math.max(-85, Math.min(85, event.movementX || 0));
        const dy = Math.max(-85, Math.min(85, event.movementY || 0));
        this._mouseDeltaX += dx * this.fpsSensitivity;
        this._mouseDeltaY += dy * this.fpsSensitivity;
      }
      return;
    }

    const rawDx = event.clientX - this._lastMouseX;
    const rawDy = event.clientY - this._lastMouseY;
    this._lastMouseX = event.clientX;
    this._lastMouseY = event.clientY;

    if (this.isDragging || this.fpsPointerMode) {
      // Clamp per-event step to avoid cursor-warp spikes on focus/edge transitions
      const dx = Math.max(-85, Math.min(85, rawDx));
      const dy = Math.max(-85, Math.min(85, rawDy));
      const sens = this.fpsPointerMode ? this.fpsSensitivity : this.dragSensitivity;
      this._mouseDeltaX += dx * sens;
      this._mouseDeltaY += dy * sens;
    }
  }

  getEdgeTurnSpeed() {
    if (!this.fpsPointerMode || document.pointerLockElement) return 0;
    if (this._cursorXNorm < 0.08) return 1.0 - this._cursorXNorm / 0.08;
    if (this._cursorXNorm > 0.92) return -((this._cursorXNorm - 0.92) / 0.08);
    return 0;
  }

  getEdgePitchSpeed() {
    if (!this.fpsPointerMode || document.pointerLockElement) return 0;
    if (this._cursorYNorm < 0.08) return 1.0 - this._cursorYNorm / 0.08;
    if (this._cursorYNorm > 0.92) return -((this._cursorYNorm - 0.92) / 0.08);
    return 0;
  }

  isFirePressed() {
    return (
      this.fpsPointerMode &&
      (this.hasKey('KeyF') || this.hasKey('ShiftLeft') || this.hasKey('ShiftRight') || this.isLeftDown)
    );
  }

  onTouchStart(event) {
    if (event.targetTouches.length === 2 && this.virtualKeys.size === 0) {
      const a = event.targetTouches[0];
      const b = event.targetTouches[1];
      this._pinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      this._lookTouchId = null;
      this.isDragging = false;
      event.preventDefault();
      return;
    }
    this._pinchDist = 0;
    if (this._lookTouchId === null && event.changedTouches.length > 0) {
      const t = event.changedTouches[0];
      this._lookTouchId = t.identifier;
      this._lastTouchX = t.clientX;
      this._lastTouchY = t.clientY;
      this._rotatedLandscape = document.documentElement.classList.contains('force-landscape');
      this.isDragging = !this.fpsPointerMode;
      event.preventDefault();
    }
  }

  onTouchMove(event) {
    if (event.targetTouches.length === 2 && this._pinchDist > 0 && this.virtualKeys.size === 0) {
      const a = event.targetTouches[0];
      const b = event.targetTouches[1];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const diff = this._pinchDist - dist;
      this._pinchDist = dist;
      this._wheelDelta += Math.max(-1.2, Math.min(1.2, diff * 0.015));
      event.preventDefault();
      return;
    }
    if (this._lookTouchId === null) return;
    for (let i = 0; i < event.changedTouches.length; i++) {
      const t = event.changedTouches[i];
      if (t.identifier === this._lookTouchId) {
        const rawDx = Math.max(-85, Math.min(85, t.clientX - this._lastTouchX));
        const rawDy = Math.max(-85, Math.min(85, t.clientY - this._lastTouchY));
        this._lastTouchX = t.clientX;
        this._lastTouchY = t.clientY;
        const rotated = this._rotatedLandscape;
        const dx = rotated ? rawDy : rawDx;
        const dy = rotated ? -rawDx : rawDy;
        const sens = this.fpsPointerMode ? this.fpsSensitivity * 1.45 : this.touchLookSensitivity;
        this._mouseDeltaX += dx * sens;
        this._mouseDeltaY += dy * sens;
        this.isDragging = true;
        event.preventDefault();
        break;
      }
    }
  }

  onTouchEnd(event) {
    if (event.targetTouches.length < 2) {
      this._pinchDist = 0;
    }
    for (let i = 0; i < event.changedTouches.length; i++) {
      if (event.changedTouches[i].identifier === this._lookTouchId) {
        this._lookTouchId = null;
        if (event.targetTouches.length === 1) {
          const rem = event.targetTouches[0];
          this._lookTouchId = rem.identifier;
          this._lastTouchX = rem.clientX;
          this._lastTouchY = rem.clientY;
          this.isDragging = !this.fpsPointerMode;
        } else if (!this.isLeftDown && !this.isRightDown) {
          this.isDragging = false;
        }
        break;
      }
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
    this.moveInput.forward = this.hasKey('KeyW') || this.hasKey('ArrowUp');
    this.moveInput.backward = this.hasKey('KeyS') || this.hasKey('ArrowDown');
    this.moveInput.left = this.hasKey('KeyA') || this.hasKey('ArrowLeft');
    this.moveInput.right = this.hasKey('KeyD') || this.hasKey('ArrowRight');
    this.moveInput.sprint = !this.fpsPointerMode && (this.hasKey('ShiftLeft') || this.hasKey('ShiftRight'));
    this.moveInput.brake = this.hasKey('Space');
    this.moveInput.ascend = this.hasKey('Space');
    this.moveInput.descend =
      this.hasKey('ShiftLeft') || this.hasKey('ShiftRight') || this.hasKey('ControlLeft') || this.hasKey('KeyC');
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
    window.removeEventListener('resize', this.onResize);
    this.domElement.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('pointermove', this.onMouseMove);
    this.domElement.removeEventListener('mouseenter', this.onMouseEnter);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockChange);
    this.domElement.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('copy', this.onBlockCopy);
    window.removeEventListener('cut', this.onBlockCopy);
    window.removeEventListener('selectstart', this.onBlockCopy);
    window.removeEventListener('dragstart', this.onBlockCopy);
    this.domElement.removeEventListener('touchstart', this.onTouchStart);
    this.domElement.removeEventListener('touchmove', this.onTouchMove);
    this.domElement.removeEventListener('touchend', this.onTouchEnd);
    this.domElement.removeEventListener('touchcancel', this.onTouchEnd);
  }
}
