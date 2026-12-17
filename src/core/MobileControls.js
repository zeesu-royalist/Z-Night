/**
 * MobileControls
 * Mode-aware virtual touch HUD & multi-touch controller for mobile/tablet screens.
 * Hidden automatically on desktop viewports via CSS media queries; activates seamlessly
 * across On-Foot (Safe House & City), M4 Combat/Aim Mode, Cars, Helicopters, and Airplanes.
 */
export class MobileControls {
  /**
   * @param {import('./InputManager.js').InputManager} input
   * @param {{ onToggleStats?: () => void, onInteract?: () => void }} [handlers]
   */
  constructor(input, handlers = {}) {
    this.input = input;
    this.handlers = handlers;

    this.root = document.getElementById('mobile-controls');
    this.interactBtn = document.getElementById('mc-interact');
    this.interactLabel = document.getElementById('mc-interact-label');

    this.btnFwd = document.getElementById('mc-fwd');
    this.btnBack = document.getElementById('mc-back');
    this.btnFootLeft = document.getElementById('mc-foot-left');
    this.btnFootRight = document.getElementById('mc-foot-right');
    this.btnLeft = document.getElementById('mc-left');
    this.btnRight = document.getElementById('mc-right');
    this.btnBrake = document.getElementById('mc-brake');
    this.btnGas = document.getElementById('mc-gas');
    this.btnDown = document.getElementById('mc-down');
    this.btnClimb = document.getElementById('mc-climb');

    this.btnAim = document.getElementById('mc-aim');
    this.btnFire = document.getElementById('mc-fire');
    this.btnReload = document.getElementById('mc-reload');
    this.btnJump = document.getElementById('mc-jump');

    this._dragSprintRequested = false;
    this._cleanups = [];

    this._cache = {
      mode: 'hidden',
      interactText: '',
      interactVisible: false,
      interactDimmed: false,
      canReload: false,
      isAimMode: false,
      isSprinting: false
    };

    if (this.root) {
      this._bindAll();
    }
  }

  /**
   * Detect touch-first or compact mobile screen dimensions.
   * @returns {boolean}
   */
  static isMobileScreen() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('((hover: none) and (pointer: coarse)), (max-width: 920px)').matches;
  }

  /**
   * Enforce widescreen landscape viewport on mobile screens (rotates 90deg in portrait).
   * @returns {{ width: number, height: number, rotated: boolean }}
   */
  static syncLandscapeOrientation() {
    const rawW = window.innerWidth || 1280;
    const rawH = window.innerHeight || 720;
    const rotate = MobileControls.isMobileScreen() && rawH > rawW;
    document.documentElement.classList.toggle('force-landscape', rotate);
    MobileControls._rotatedLandscape = rotate;
    return {
      width: rotate ? rawH : rawW,
      height: rotate ? rawW : rawH,
      rotated: rotate
    };
  }

  static isRotatedLandscape() {
    return MobileControls._rotatedLandscape;
  }

  _bindAll() {
    // On-foot WASD directional buttons (drag up on FWD requests sprint from Hero controller)
    this._bindHoldButton(this.btnFwd, 'KeyW', {
      onDragUp: () => {
        this._dragSprintRequested = true;
        this.input.setVirtualKey('ShiftLeft', true);
      },
      onRelease: () => {
        this._dragSprintRequested = false;
        this.input.setVirtualKey('ShiftLeft', false);
      }
    });
    this._bindHoldButton(this.btnBack, 'KeyS');
    this._bindHoldButton(this.btnFootLeft, 'KeyA');
    this._bindHoldButton(this.btnFootRight, 'KeyD');

    // Vehicle steering & pedals (exact Z-RACE style bindings)
    this._bindHoldButton(this.btnLeft, 'KeyA');
    this._bindHoldButton(this.btnRight, 'KeyD');
    this._bindHoldButton(this.btnBrake, 'KeyS');
    this._bindHoldButton(this.btnGas, 'KeyW');
    this._bindHoldButton(this.btnDown, 'ShiftLeft');
    this._bindHoldButton(this.btnClimb, 'Space');

    // FPS combat buttons
    this._bindHoldButton(this.btnFire, 'KeyF', {
      dragLook: true,
      onFirstPress: () => {
        if (!this._cache.isAimMode) {
          this.input.triggerVirtualKeyPress('Space');
        }
      }
    });

    this._bindTapButton(this.btnAim, () => {
      if (this._cache.isAimMode) {
        this.input.triggerVirtualKeyPress('Space');
      }
    });
    this._bindTapButton(this.btnReload, () => {
      this.input.triggerVirtualKeyPress('KeyR');
    });
    this._bindTapButton(this.btnJump, () => {
      this.input.triggerVirtualKeyPress('KeyQ');
    });
    this._bindTapButton(this.interactBtn, () => {
      this.input.triggerVirtualKeyPress('KeyE');
      this.handlers.onInteract?.();
    });

    const onBlur = () => this.clearHeldInputs();
    window.addEventListener('blur', onBlur);
    this._cleanups.push(() => window.removeEventListener('blur', onBlur));
  }

  _bindTapButton(el, onTap) {
    if (!el) return;
    const onDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.add('pressed');
      onTap();
    };
    const onUp = (e) => {
      e.stopPropagation();
      el.classList.remove('pressed');
    };
    const onContextMenu = (e) => e.preventDefault();
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('contextmenu', onContextMenu);
    this._cleanups.push(() => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('contextmenu', onContextMenu);
    });
  }

  _bindHoldButton(el, keyCode, opts = {}) {
    if (!el) return;
    const activeIds = new Set();
    let dragId = null;
    let lastX = 0;
    let lastY = 0;
    let startX = 0;
    let startY = 0;
    let dragUpFired = false;

    const releaseAll = () => {
      activeIds.clear();
      dragId = null;
      dragUpFired = false;
      el.classList.remove('pressed');
      if (opts.onChange) opts.onChange(false);
      else this.input.setVirtualKey(keyCode, false);
      opts.onRelease?.();
    };

    const onDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeIds.size === 0 && opts.onFirstPress) {
        opts.onFirstPress();
      }
      activeIds.add(e.pointerId);
      el.classList.add('pressed');
      if (opts.onChange) opts.onChange(true);
      else this.input.setVirtualKey(keyCode, true);
      if ((opts.dragLook || opts.onDragUp) && dragId === null) {
        dragId = e.pointerId;
        lastX = startX = e.clientX;
        lastY = startY = e.clientY;
        dragUpFired = false;
      }
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic pointers
      }
    };

    const onMove = (e) => {
      if (e.pointerId !== dragId) return;
      if (opts.onDragUp) {
        const upDy = MobileControls.isRotatedLandscape() ? -(e.clientX - startX) : (e.clientY - startY);
        if (!dragUpFired && upDy <= -20) {
          dragUpFired = true;
          opts.onDragUp();
        } else if (dragUpFired && upDy > -8) {
          dragUpFired = false;
        }
      }
      if (!opts.dragLook) return;
      e.preventDefault();
      const rawDx = Math.max(-65, Math.min(65, e.clientX - lastX));
      const rawDy = Math.max(-65, Math.min(65, e.clientY - lastY));
      lastX = e.clientX;
      lastY = e.clientY;
      const rotated = MobileControls.isRotatedLandscape();
      const dx = rotated ? rawDy : rawDx;
      const dy = rotated ? -rawDx : rawDy;
      this.input.addLookDelta(dx * 0.0062, dy * 0.0062);
    };

    const onUp = (e) => {
      e.stopPropagation();
      activeIds.delete(e.pointerId);
      if (e.pointerId === dragId) dragId = null;
      if (activeIds.size === 0) {
        releaseAll();
      }
      try {
        if (el.hasPointerCapture?.(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release error
      }
    };

    const onContextMenu = (e) => e.preventDefault();
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('lostpointercapture', releaseAll);
    el.addEventListener('contextmenu', onContextMenu);

    this._cleanups.push(() => {
      releaseAll();
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('lostpointercapture', releaseAll);
      el.removeEventListener('contextmenu', onContextMenu);
    });
  }

  /**
   * Release all held touch keys cleanly (used on zone transition or vehicle enter/exit).
   */
  clearHeldInputs() {
    this._dragSprintRequested = false;
    this.btnFwd?.classList.remove('active');
    const pressedButtons = this.root?.querySelectorAll('.mc-btn.pressed');
    pressedButtons?.forEach((b) => b.classList.remove('pressed'));
    for (const code of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ShiftLeft', 'Space', 'KeyF']) {
      this.input.setVirtualKey(code, false);
    }
  }

  /**
   * Dirty-checked per-frame sync with active gameplay mode & context prompts.
   * @param {{
   *   isDead: boolean,
   *   isTransitioning: boolean,
   *   zone: 'home'|'city'|'basement'|'lab',
   *   inVehicle: boolean,
   *   isAircraft: boolean,
   *   isAimMode: boolean,
   *   isAimZooming: boolean,
   *   canReload: boolean,
   *   interactLabel: string,
   *   interactDimmed?: boolean
   * }} ctx
   */
  updateContext(ctx) {
    if (!this.root) return;

    let nextMode = 'hidden';
    if (!ctx.isDead && !ctx.isTransitioning) {
      if (ctx.inVehicle) {
        nextMode = ctx.isAircraft ? 'aircraft' : 'car';
      } else if (ctx.zone === 'home') {
        nextMode = 'home';
      } else if (ctx.isAimMode) {
        nextMode = 'aim';
      } else {
        nextMode = 'explore';
      }
    }

    this._cache.isAimMode = Boolean(ctx.isAimMode);

    const isSprinting = Boolean(ctx.isSprinting);
    if ((this._dragSprintRequested || this._cache.isSprinting) && !isSprinting && !ctx.inVehicle) {
      this._dragSprintRequested = false;
      this.input.setVirtualKey('ShiftLeft', false);
    }
    this._dragSprintRequested = false;
    if (this._cache.isSprinting !== isSprinting) {
      this._cache.isSprinting = isSprinting;
      this.btnFwd?.classList.toggle('active', isSprinting);
    }

    if (this._cache.mode !== nextMode) {
      const wasVehicle = this._cache.mode === 'car' || this._cache.mode === 'aircraft';
      const nowVehicle = nextMode === 'car' || nextMode === 'aircraft';
      if (wasVehicle !== nowVehicle || nextMode === 'hidden') {
        this.clearHeldInputs();
      }
      this._cache.mode = nextMode;
      this.root.dataset.mode = nextMode;
    }

    if (this.btnReload) {
      const canReload = Boolean(ctx.canReload);
      if (this._cache.canReload !== canReload) {
        this._cache.canReload = canReload;
        this.btnReload.classList.toggle('disabled', !canReload);
      }
    }

    if (this.interactBtn && this.interactLabel) {
      const label = ctx.interactLabel || '';
      const visible = Boolean(label) && nextMode !== 'hidden';
      const dimmed = Boolean(ctx.interactDimmed);
      if (this._cache.interactVisible !== visible) {
        this._cache.interactVisible = visible;
        this.interactBtn.classList.toggle('hidden', !visible);
      }
      if (this._cache.interactText !== label && label) {
        this._cache.interactText = label;
        this.interactLabel.textContent = label;
      }
      if (this._cache.interactDimmed !== dimmed) {
        this._cache.interactDimmed = dimmed;
        this.interactBtn.classList.toggle('dimmed', dimmed);
      }
    }
  }

  dispose() {
    for (let i = 0; i < this._cleanups.length; i++) {
      this._cleanups[i]();
    }
    this._dragSprintRequested = false;
    this._cleanups = [];
  }
}

MobileControls._rotatedLandscape = typeof document !== 'undefined'
  ? document.documentElement.classList.contains('force-landscape')
  : false;
