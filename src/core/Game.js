import { Renderer } from './Renderer.js';
import { SceneManager } from './SceneManager.js';
import { Camera } from './Camera.js';
import { InputManager } from './InputManager.js';
import { Lighting } from '../world/Lighting.js';
import { City } from '../world/City.js';
import { SafeHouse } from '../world/SafeHouse.js';
import { CarManager } from '../world/CarManager.js';
import { Hero } from '../player/Hero.js';
import { AssetLoader } from '../systems/AssetLoader.js';

/**
 * Game
 * Central coordinator for Z-Night Phase 1.
 * Orchestrates asset loading, city world, playable SWAT hero,
 * third-person follow camera, and the 60 FPS render loop.
 */
export class Game {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    if (!this.canvas) {
      throw new Error('Canvas element #game-canvas not found in DOM.');
    }

    // UI Elements
    this.ui = {
      loadingScreen: document.getElementById('loading-screen'),
      progressBar: document.getElementById('progress-bar'),
      loadingStatus: document.getElementById('loading-status'),
      loadingPct: document.getElementById('loading-pct'),
      debugPanel: document.getElementById('debug-panel'),
      fpsValue: document.getElementById('fps-value'),
      callsValue: document.getElementById('calls-value'),
      trianglesValue: document.getElementById('triangles-value'),
      stateValue: document.getElementById('hero-state-value'),
      bottomStatus: document.getElementById('bottom-status-text'),
      vehiclePrompt: document.getElementById('vehicle-prompt'),
      vehiclePromptText: document.getElementById('vehicle-prompt-text'),
      zoneFade: document.getElementById('zone-fade')
    };

    // Subsystems
    this.renderer = null;
    this.sceneManager = null;
    this.camera = null;
    this.input = null;
    this.lighting = null;
    this.assetLoader = null;

    // World & Entities
    this.city = null;
    this.safeHouse = null;
    this.carManager = null;
    this.hero = null;
    this.activeZone = 'home'; // Start game inside SafeHouse home
    this.isTransitioning = false;

    // Loop & timing
    this.lastTime = 0;
    this.isRunning = false;
    this.animationFrameId = null;

    // FPS calculation & dirty-check HUD cache
    this.frameCount = 0;
    this.lastFpsUpdate = 0;
    this._hudCache = { fps: -1, calls: -1, tris: '', state: '', prompt: '' };

    // Bind methods
    this.tick = this.tick.bind(this);
    this.onResize = this.onResize.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);
  }

  /**
   * Initialize subsystems, load City & Hero GLB assets, construct world, and begin loop.
   */
  async init() {
    console.log('[Game] Initializing Z-Night 3D Engine...');

    try {
      // 1. Initialize core subsystems
      this.renderer = new Renderer(this.canvas);
      this.sceneManager = new SceneManager();
      this.sceneManager.initEnvironment(this.renderer.instance);
      this.camera = new Camera(this.canvas);
      this.input = new InputManager(this.canvas);
      this.lighting = new Lighting(this.sceneManager.getScene());
      this.assetLoader = new AssetLoader();

      // 2. Window event listeners
      window.addEventListener('resize', this.onResize);
      window.addEventListener('keydown', this.onKeyDown);

      // 3. Load 3D City & Hero Assets
      const assets = await this.loadAssets();

      // 4. Construct 3D World & Hero
      this.setupWorld(assets);

      // 5. Start game loop and transition loading screen
      this.start();
    } catch (error) {
      console.error('[Game] Initialization failed:', error);
      if (this.ui.loadingStatus) {
        this.ui.loadingStatus.textContent = `Error: ${error.message}`;
        this.ui.loadingStatus.style.color = '#f56c6c';
      }
    }
  }

  /**
   * Load City & Hero GLB assets with weighted progress reporting.
   */
  async loadAssets() {
    const manifest = [
      {
        key: 'home',
        url: '/models/homes/interior_20.glb',
        weight: 2,
        label: 'Safe House Interior'
      },
      {
        key: 'city',
        url: '/models/city/city_3d_model.glb',
        weight: 5,
        label: 'Abandoned City Environment'
      },
      {
        key: 'hero',
        url: '/models/hero/swat_running.glb',
        weight: 2,
        label: 'SWAT Hero Character'
      },
      {
        key: 'cars_asphalt',
        url: '/models/cars/asphalt_8_generic_traffic_cars.glb',
        weight: 1,
        label: 'Abandoned Traffic Vehicles'
      },
      {
        key: 'cars_lada',
        url: '/models/cars/lada_zhiguli_riva.glb',
        weight: 1,
        label: 'Abandoned Sedans & Pickups'
      },
      {
        key: 'cars_lowpoly',
        url: '/models/cars/low-poly_cars.glb',
        weight: 1,
        label: 'Abandoned Street Cruisers'
      }
    ];

    return await this.assetLoader.loadManifest(manifest, (percent, statusText) => {
      if (this.ui.progressBar) {
        this.ui.progressBar.style.width = `${percent}%`;
      }
      if (this.ui.loadingPct) {
        this.ui.loadingPct.textContent = `${percent}%`;
      }
      if (this.ui.loadingStatus) {
        this.ui.loadingStatus.textContent = statusText;
      }
    });
  }

  /**
   * Construct 3D scene from loaded City and Hero assets.
   * @param {Map<string, object>} assets
   */
  setupWorld(assets) {
    const scene = this.sceneManager.getScene();

    // 1. Initialize Safe House Interior (starting zone)
    const homeGLTF = assets.get('home');
    this.safeHouse = new SafeHouse(scene, homeGLTF, this.renderer.maxAnisotropy);

    // 2. Initialize City environment with spatial grid & anisotropic filtering
    const cityGLTF = assets.get('city');
    this.city = new City(scene, cityGLTF, this.renderer.maxAnisotropy);

    // 3. Extract and scatter abandoned drivable vehicles across the city
    this.carManager = new CarManager(scene, this.city, this.renderer.maxAnisotropy);
    this.carManager.init(assets);

    // Pre-compile city & vehicle shaders once during load to prevent exit-door transition stutter
    this.renderer.instance.compile(scene, this.camera.instance);

    // 4. Start inside Safe House first (suspend city & cars until player exits door)
    this.city.setActive(false);
    this.carManager.setSuspended(true);
    this.safeHouse.setActive(true);
    this.activeZone = 'home';
    this.sceneManager.setZone('home');
    this.lighting.setZone('home');

    // 5. Initialize SWAT Hero inside Safe House
    const heroGLTF = assets.get('hero');
    this.hero = new Hero(scene, heroGLTF, this.safeHouse);

    // Release loader cache wrapper once entities are mounted
    this.assetLoader.dispose();

    // 6. Snap cozy interior camera & lighting onto Hero inside Safe House
    const heroPos = this.hero.getPosition();
    this.lighting.update(heroPos);
    this.camera.setInteriorMode(true);
    this.camera.snapTo(heroPos, this.hero.facingYaw);

    console.log('[Game] Z-Night Safe House ready. Head to the Exit Door [E] to step into the city.');
  }

  /**
   * Smoothly transition between SafeHouse interior ('home') and exterior Abandoned City ('city').
   * @param {'home'|'city'} targetZone
   */
  transitionZone(targetZone) {
    if (this.isTransitioning || this.activeZone === targetZone) return;
    this.isTransitioning = true;
    this.input.justPressed.clear();

    const fadeEl = this.ui.zoneFade;
    if (fadeEl) fadeEl.classList.add('active');

    setTimeout(() => {
      if (targetZone === 'city') {
        this.safeHouse.setActive(false);
        this.city.setActive(true);
        this.carManager.setSuspended(false);
        this.activeZone = 'city';
        this.sceneManager.setZone('city');
        this.lighting.setZone('city');

        const spawn = this.city.getStreetSpawnPoint();
        this.hero.setWorld(this.city, spawn, -Math.PI / 2);
        this.camera.setInteriorMode(false);
        this.camera.snapTo(spawn, -Math.PI / 2);
        this.lighting.update(spawn);

        if (this.ui.bottomStatus) {
          this.ui.bottomStatus.innerHTML = 'Abandoned City &bull; Approach Any Car &amp; Press E to Drive';
        }
      } else {
        this.city.setActive(false);
        this.carManager.setSuspended(true);
        this.safeHouse.setActive(true);
        this.activeZone = 'home';
        this.sceneManager.setZone('home');
        this.lighting.setZone('home');

        const ep = this.safeHouse.exitPosition;
        const indoorEntry = ep.clone().set(ep.x - 0.55, this.safeHouse.getGroundHeight(ep.x - 0.55, ep.z, 0.8), ep.z);
        this.hero.setWorld(this.safeHouse, indoorEntry, -Math.PI / 2);
        this.camera.setInteriorMode(true);
        this.camera.snapTo(indoorEntry, -Math.PI / 2);
        this.lighting.update(indoorEntry);

        if (this.ui.bottomStatus) {
          this.ui.bottomStatus.innerHTML = 'Safe House &bull; Head to the Exit Door [E] to Enter City';
        }
      }

      if (fadeEl) fadeEl.classList.remove('active');
      this.isTransitioning = false;
    }, 240);
  }

  /**
   * Start animation frame loop and dismiss loading screen.
   */
  start() {
    this.isRunning = true;
    this.lastTime = performance.now();
    this.lastFpsUpdate = performance.now();

    if (this.ui.loadingScreen) {
      setTimeout(() => {
        this.ui.loadingScreen.classList.add('fade-out');
        setTimeout(() => {
          if (this.ui.loadingScreen) {
            this.ui.loadingScreen.style.display = 'none';
          }
        }, 850);
        if (this.ui.bottomStatus) {
          this.ui.bottomStatus.innerHTML = 'Safe House &bull; Head to the Exit Door [E] to Enter City';
        }
      }, 350);
    }

    this.animationFrameId = requestAnimationFrame(this.tick);
  }

  /**
   * Main game & render tick.
   * @param {DOMHighResTimeStamp} timestamp
   */
  tick(timestamp) {
    if (!this.isRunning) return;

    this.animationFrameId = requestAnimationFrame(this.tick);

    // Clamped delta time avoids huge jumps after tab switch
    const dt = Math.min((timestamp - this.lastTime) / 1000, 0.05);
    this.lastTime = timestamp;

    // 1. Update playable Hero locomotion & animations
    if (this.hero && !this.isTransitioning) {
      this.hero.update(dt, this.input, this.activeZone === 'city' ? this.carManager : null);
    }

    // 2. Handle SafeHouse <-> City door prompts & vehicle interactions
    let vehicleState = null;
    let doorPrompt = '';

    if (this.activeZone === 'home') {
      if (this.hero && this.safeHouse.isNearExit(this.hero.getPosition())) {
        doorPrompt = '<kbd>E</kbd> Exit Safe House to City';
        if (this.input.consumeKeyPress('KeyE')) {
          this.transitionZone('city');
        }
      }
      this._updatePromptHUD(null, doorPrompt);
    } else {
      if (this.carManager && this.hero) {
        vehicleState = this.carManager.update(dt, this.input, this.hero, this.camera);
        if (!vehicleState.inVehicle && !vehicleState.promptLabel && this.city.isNearSafeHouseReturn(this.hero.getPosition())) {
          doorPrompt = '<kbd>E</kbd> Enter Safe House';
          if (this.input.consumeKeyPress('KeyE')) {
            this.transitionZone('home');
          }
        }
        this._updatePromptHUD(vehicleState, doorPrompt);
      }
    }

    // 3. Update third-person Camera follow, orbit & occlusion against active zone
    const activeWorld = this.activeZone === 'home' ? this.safeHouse : this.city;
    const activeCar = (this.activeZone === 'city' && this.carManager) ? this.carManager.activeCar : null;
    const focusPos = activeCar ? activeCar.group.position : (this.hero ? this.hero.getPosition() : null);
    this.camera.update(dt, this.hero, this.input, activeWorld, activeCar);

    // 4. Keep directional sunlight shadow frustum centered on active focus & sky dome centered on camera
    if (focusPos) {
      this.lighting.update(focusPos);
    }
    this.sceneManager.updateSkyPosition(this.camera.instance.position);

    // 5. Render 3D Scene
    this.renderer.render(this.sceneManager.getScene(), this.camera.instance);

    // 6. Update Debug UI stats (throttled)
    this.updateStats(timestamp, vehicleState);
  }

  _updatePromptHUD(vehicleState, doorPrompt) {
    if (!this.ui.vehiclePrompt || !this.ui.vehiclePromptText) return;

    let nextPrompt = '';
    if (doorPrompt) {
      nextPrompt = doorPrompt;
    } else if (vehicleState && vehicleState.inVehicle) {
      nextPrompt = `${vehicleState.vehicleLabel} &bull; ${vehicleState.speedKmh} km/h &bull; <kbd>E</kbd> Exit`;
    } else if (vehicleState && vehicleState.promptLabel) {
      nextPrompt = `<kbd>E</kbd> Drive ${vehicleState.promptLabel}`;
    }

    if (this._hudCache.prompt !== nextPrompt) {
      this._hudCache.prompt = nextPrompt;
      if (nextPrompt) {
        this.ui.vehiclePromptText.innerHTML = nextPrompt;
        this.ui.vehiclePrompt.classList.remove('hidden');
      } else {
        this.ui.vehiclePrompt.classList.add('hidden');
      }
    }
  }

  /**
   * Update FPS, rendering stats, and Hero locomotion state.
   * @param {DOMHighResTimeStamp} timestamp
   */
  updateStats(timestamp, vehicleState = null) {
    this.frameCount++;

    if (timestamp - this.lastFpsUpdate < 250) return;

    const fps = Math.round((this.frameCount * 1000) / (timestamp - this.lastFpsUpdate));
    this.frameCount = 0;
    this.lastFpsUpdate = timestamp;

    if (this._hudCache.fps !== fps && this.ui.fpsValue) {
      this._hudCache.fps = fps;
      this.ui.fpsValue.textContent = fps;
    }

    const renderStats = this.renderer.getStats();
    if (this._hudCache.calls !== renderStats.calls && this.ui.callsValue) {
      this._hudCache.calls = renderStats.calls;
      this.ui.callsValue.textContent = renderStats.calls;
    }

    const trisText = renderStats.triangles > 1000
      ? `${(renderStats.triangles / 1000).toFixed(1)}k`
      : String(renderStats.triangles);
    if (this._hudCache.tris !== trisText && this.ui.trianglesValue) {
      this._hudCache.tris = trisText;
      this.ui.trianglesValue.textContent = trisText;
    }

    if (this.ui.stateValue && this.hero) {
      const stateText = vehicleState && vehicleState.inVehicle
        ? 'DRIVE'
        : (!this.hero.isMoving ? 'IDLE' : (this.hero.currentSpeed > 3.3 ? 'SPRINT' : 'RUN'));
      if (this._hudCache.state !== stateText) {
        this._hudCache.state = stateText;
        this.ui.stateValue.textContent = stateText;
      }
    }
  }

  /**
   * Handle window resize event.
   */
  onResize() {
    const width = window.innerWidth;
    const height = window.innerHeight;

    if (this.camera) this.camera.resize(width, height);
    if (this.renderer) this.renderer.resize(width, height);
  }

  /**
   * Handle keyboard shortcuts.
   * @param {KeyboardEvent} event
   */
  onKeyDown(event) {
    // [F] Toggle Debug Panel
    if (event.code === 'KeyF') {
      if (this.ui.debugPanel) {
        this.ui.debugPanel.classList.toggle('hidden');
      }
    }
  }

  /**
   * Stop loop and release all resources.
   */
  dispose() {
    this.isRunning = false;
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }

    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);

    if (this.hero) this.hero.dispose();
    if (this.carManager) this.carManager.dispose();
    if (this.safeHouse) this.safeHouse.dispose();
    if (this.city) this.city.dispose();
    if (this.lighting) this.lighting.dispose();
    if (this.input) this.input.dispose();
    if (this.camera) this.camera.dispose();
    if (this.sceneManager) this.sceneManager.dispose();
    if (this.renderer) this.renderer.dispose();
    if (this.assetLoader) this.assetLoader.dispose();
  }
}
