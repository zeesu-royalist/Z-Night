import { Renderer } from './Renderer.js';
import { SceneManager } from './SceneManager.js';
import { Camera } from './Camera.js';
import { InputManager } from './InputManager.js';
import { Lighting } from '../world/Lighting.js';
import { City } from '../world/City.js';
import { SafeHouse } from '../world/SafeHouse.js';
import { CarManager } from '../world/CarManager.js';
import { FoodManager } from '../world/FoodManager.js';
import { CorpseManager } from '../world/CorpseManager.js';
import { ZombieManager } from '../world/ZombieManager.js';
import { Hero } from '../player/Hero.js';
import { AssetLoader } from '../systems/AssetLoader.js';
import { DayNightCycle } from '../systems/DayNightCycle.js';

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
      zoneFade: document.getElementById('zone-fade'),
      timeHud: document.getElementById('time-hud'),
      dayCountValue: document.getElementById('day-count-value'),
      clockValue: document.getElementById('clock-value'),
      timePhaseValue: document.getElementById('time-phase-value'),
      nightThreatBadge: document.getElementById('night-threat-badge'),
      phaseBanner: document.getElementById('phase-banner'),
      foodValue: document.getElementById('food-value'),
      foodBar: document.getElementById('food-bar'),
      rationsBadge: document.getElementById('rations-badge'),
      foodToast: document.getElementById('food-toast'),
      healthValue: document.getElementById('health-value'),
      healthBar: document.getElementById('health-bar'),
      damageVignette: document.getElementById('damage-vignette'),
      gameoverOverlay: document.getElementById('gameover-overlay'),
      gameoverStats: document.getElementById('gameover-stats'),
      respawnBtn: document.getElementById('respawn-btn')
    };

    // Subsystems
    this.renderer = null;
    this.sceneManager = null;
    this.camera = null;
    this.input = null;
    this.lighting = null;
    this.assetLoader = null;
    this.dayNight = null;

    // World & Entities
    this.city = null;
    this.safeHouse = null;
    this.carManager = null;
    this.foodManager = null;
    this.corpseManager = null;
    this.zombieManager = null;
    this.hero = null;
    this.activeZone = 'home'; // Start game inside SafeHouse home
    this.isTransitioning = false;
    this.health = 100;
    this.maxHealth = 100;
    this.isDead = false;
    this._damageFlashTimer = null;

    // Loop & timing
    this.lastTime = 0;
    this.isRunning = false;
    this.animationFrameId = null;

    // FPS calculation & dirty-check HUD cache
    this.frameCount = 0;
    this.lastFpsUpdate = 0;
    this._phaseBannerTimer = null;
    this._foodToastTimer = null;
    this._hudCache = {
      fps: -1,
      calls: -1,
      tris: '',
      state: '',
      prompt: '',
      clock: '',
      day: -1,
      phase: '',
      nightBadge: '',
      food: -1,
      rations: -1,
      health: -1
    };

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
      this.dayNight = new DayNightCycle({ cycleDurationSeconds: 240, startHour: 8.0 });
      this.dayNight.onPhaseChange((phase, _prev, state) => this._handleTimePhaseChange(phase, state));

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
      },
      {
        key: 'foods',
        url: '/models/foods/russian_food_2000s__food_asset_pack.glb',
        weight: 1,
        label: 'Survival Food Rations'
      },
      {
        key: 'corpse_hl2',
        url: '/models/dead%20body/corpse_hl2.glb',
        weight: 1,
        label: 'City Atmospheric Props'
      },
      {
        key: 'corpse_mummy',
        url: '/models/dead%20body/corpse_mummy.glb',
        weight: 1,
        label: 'City Atmospheric Props'
      },
      {
        key: 'corpse_zombie',
        url: '/models/dead%20body/corpse_zombie.glb',
        weight: 1,
        label: 'City Atmospheric Props'
      },
      {
        key: 'zombies_pack',
        url: '/models/zombies/zombies_pack.glb',
        weight: 2,
        label: 'Infected Night Horde'
      },
      {
        key: 'zombie_walker',
        url: '/models/zombies/zombie_walker.glb',
        weight: 1,
        label: 'Infected Walker Variant'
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

    // 3b. Extract and scatter survival food items across the city
    this.foodManager = new FoodManager(scene, this.city, this.carManager, this.renderer.maxAnisotropy);
    this.foodManager.init(assets.get('foods'));
    this.foodManager.onCollect((detail) => this._onFoodCollected(detail));

    // 3c. Scatter lightweight compressed corpses across streets & beside abandoned vehicles
    this.corpseManager = new CorpseManager(scene, this.city, this.carManager, this.renderer.maxAnisotropy);
    this.corpseManager.init(assets);

    // 3d. Pre-allocate pooled Night Zombies before shader compilation
    this.zombieManager = new ZombieManager(scene, this.city, this.renderer.maxAnisotropy);
    this.zombieManager.init({
      zombies_pack: assets.get('zombies_pack'),
      zombie_walker: assets.get('zombie_walker')
    });

    // Pre-compile city, vehicle, food, corpse & zombie shaders once during load to prevent transition stutter
    this.renderer.instance.compile(scene, this.camera.instance);

    // 4. Start inside Safe House first (suspend city, cars, foods, corpses & zombies until player exits door)
    this.city.setActive(false);
    this.carManager.setSuspended(true);
    this.foodManager.setSuspended(true);
    this.corpseManager.setSuspended(true);
    this.zombieManager.setSuspended(true);
    this.safeHouse.setActive(true);
    this.activeZone = 'home';
    this.sceneManager.setZone('home', this.dayNight.state);
    this.lighting.setZone('home', this.dayNight.state);
    this._updateTimeHUD(this.dayNight.state);
    this._updateFoodHUD();
    this._updateHealthHUD();

    if (this.ui.respawnBtn) {
      this.ui.respawnBtn.addEventListener('click', () => this.respawnPlayer());
    }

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
        this.foodManager.setSuspended(false);
        this.corpseManager.setSuspended(false);
        if (this.zombieManager) this.zombieManager.setSuspended(false);
        this.activeZone = 'city';
        const atmo = this.dayNight.state;
        this.sceneManager.setZone('city', atmo);
        this.lighting.setZone('city', atmo);
        this.renderer.instance.toneMappingExposure = atmo.exposure;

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
        this.foodManager.setSuspended(true);
        this.corpseManager.setSuspended(true);
        if (this.zombieManager) this.zombieManager.setSuspended(true);
        this.safeHouse.setActive(true);
        this.activeZone = 'home';
        this.sceneManager.setZone('home', this.dayNight.state);
        this.lighting.setZone('home', this.dayNight.state);
        this.renderer.instance.toneMappingExposure = 1.04;

        const ep = this.safeHouse.exitPosition;
        const indoorEntry = ep.clone().set(ep.x - 0.42, this.safeHouse.getGroundHeight(ep.x - 0.42, ep.z, 0.8), ep.z);
        this.hero.setWorld(this.safeHouse, indoorEntry, -Math.PI / 2);
        this.camera.setInteriorMode(true);
        this.camera.snapTo(indoorEntry, -Math.PI / 2);
        this.lighting.update(indoorEntry);

        if (this.ui.bottomStatus) {
          this.ui.bottomStatus.innerHTML = 'Safe House &bull; Head to the Exit Door [E] to Enter City';
        }
      }

      this._updateTimeHUD(this.dayNight.state);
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

    // 0. Advance automatic 24h Day-Night cycle; sync sky & lighting only on quantized dirty ticks
    const atmo = this.dayNight.update(dt);
    if (this.activeZone === 'city' && atmo.dirty) {
      this.sceneManager.applyAtmosphere(atmo);
      this.lighting.applyDayNight(atmo);
      this.renderer.instance.toneMappingExposure = atmo.exposure;
    }

    // 1. Update playable Hero locomotion & animations (paused on death overlay)
    if (this.hero && !this.isTransitioning && !this.isDead) {
      this.hero.update(dt, this.input, this.activeZone === 'city' ? this.carManager : null);
    }

    // 2. Handle SafeHouse <-> City door prompts, vehicle interactions & food scavenging
    let vehicleState = null;
    let doorPrompt = '';
    let foodPrompt = '';

    if (this.activeZone === 'home') {
      if (!this.isDead && this.health < this.maxHealth) {
        this.health = Math.min(this.maxHealth, this.health + dt * 2.5);
      }
      if (this.hero && this.safeHouse.isNearExit(this.hero.getPosition())) {
        doorPrompt = '<kbd>E</kbd> Exit Safe House to City';
        if (this.input.consumeKeyPress('KeyE')) {
          this.transitionZone('city');
        }
      }
      if (this.foodManager && this.hero) {
        this.foodManager.update(dt, this.hero, this.input, 'home', false);
      }
      this._updatePromptHUD(null, doorPrompt, '');
    } else if (!this.isDead) {
      if (this.carManager && this.hero) {
        vehicleState = this.carManager.update(dt, this.input, this.hero, this.camera);
        if (!vehicleState.inVehicle && !vehicleState.promptLabel && this.city.isNearSafeHouseReturn(this.hero.getPosition())) {
          doorPrompt = '<kbd>E</kbd> Enter Safe House';
          if (this.input.consumeKeyPress('KeyE')) {
            this.transitionZone('home');
          }
        }
        const hasHigherPriorityPrompt = Boolean(doorPrompt || vehicleState.inVehicle || vehicleState.promptLabel);
        if (this.foodManager) {
          const nearFood = this.foodManager.update(dt, this.hero, this.input, 'city', !hasHigherPriorityPrompt);
          if (nearFood && !hasHigherPriorityPrompt) {
            foodPrompt = `<kbd>E</kbd> Collect ${nearFood.label} (+${nearFood.nutrition}% Food)`;
          }
        }
        this._updatePromptHUD(vehicleState, doorPrompt, foodPrompt);
      }
    }

    // 3. Update third-person Camera follow, orbit & occlusion against active zone
    const activeWorld = this.activeZone === 'home' ? this.safeHouse : this.city;
    const activeCar = (this.activeZone === 'city' && this.carManager) ? this.carManager.activeCar : null;
    const focusPos = activeCar ? activeCar.group.position : (this.hero ? this.hero.getPosition() : null);
    this.camera.update(dt, this.hero, this.input, activeWorld, activeCar);

    // 4. Stream nearby corpses, update Night Zombie horde AI & center lighting/sky
    if (this.activeZone === 'city' && focusPos) {
      if (this.corpseManager) this.corpseManager.update(focusPos);
      if (this.zombieManager && !this.isDead && this.hero) {
        this.zombieManager.update(dt, {
          heroPos: this.hero.getPosition(),
          heroMoving: this.hero.isMoving,
          heroSprinting: this.hero.currentSpeed > 3.2,
          inVehicle: Boolean(vehicleState && vehicleState.inVehicle),
          carPos: activeCar ? activeCar.group.position : null,
          carSpeed: activeCar ? (activeCar.speed || 0) : 0,
          carYaw: activeCar ? (activeCar.yaw || 0) : 0,
          carRadius: activeCar ? (activeCar.radius || 1.05) : 1.05,
          isNight: atmo.isNight,
          nightFactor: atmo.nightFactor,
          onAttackHero: (dmg) => this._damageHero(dmg)
        });
      }
    }
    if (focusPos) this.lighting.update(focusPos);
    this.sceneManager.updateSkyPosition(this.camera.instance.position);

    // 5. Render 3D Scene
    this.renderer.render(this.sceneManager.getScene(), this.camera.instance);

    // 6. Update Debug UI stats, Health/Food Meters & World Clock
    if (atmo.dirty) this._updateTimeHUD(atmo);
    this._updateFoodHUD();
    this._updateHealthHUD();
    this.updateStats(timestamp, vehicleState);
  }

  /**
   * Public helper for future Zombie Spawner & AI modules to query night danger state.
   */
  getZombieSpawnContext() {
    return this.dayNight ? this.dayNight.getZombieThreatState(this.activeZone) : null;
  }

  _handleTimePhaseChange(phase, state) {
    if (!this.ui.phaseBanner) return;
    let msg = '';
    let toneClass = '';

    if (phase === 'EVENING') {
      msg = 'EVENING FALLING // Dusk Approaching';
    } else if (phase === 'NIGHT') {
      msg = `NIGHTFALL (DAY ${state.dayCount}) // Zombie Threat Window Active`;
      toneClass = 'nightfall';
    } else if (phase === 'DAWN') {
      if (this.foodManager) this.foodManager.respawnRandomly();
      msg = `DAWN (DAY ${state.dayCount}) // Fresh Food Rations Scattered`;
      toneClass = 'dawn';
    }

    if (!msg) return;
    const el = this.ui.phaseBanner;
    el.textContent = msg;
    el.className = `phase-banner ${toneClass}`.trim();
    clearTimeout(this._phaseBannerTimer);
    this._phaseBannerTimer = setTimeout(() => {
      if (this.ui.phaseBanner) this.ui.phaseBanner.classList.add('hidden');
    }, 3600);
  }

  _updateTimeHUD(atmo) {
    if (!atmo || !this.ui.timeHud) return;

    if (this._hudCache.clock !== atmo.clockText && this.ui.clockValue) {
      this._hudCache.clock = atmo.clockText;
      this.ui.clockValue.textContent = atmo.clockText;
    }

    if (this._hudCache.day !== atmo.dayCount && this.ui.dayCountValue) {
      this._hudCache.day = atmo.dayCount;
      this.ui.dayCountValue.textContent = `DAY ${atmo.dayCount < 10 ? '0' : ''}${atmo.dayCount}`;
    }

    if (this._hudCache.phase !== atmo.phase) {
      this._hudCache.phase = atmo.phase;
      this.ui.timeHud.dataset.phase = atmo.phase;
      if (this.ui.timePhaseValue) {
        this.ui.timePhaseValue.textContent = atmo.phase;
      }
    }

    if (this.ui.nightThreatBadge) {
      const mode = !atmo.isNight
        ? 'HIDDEN'
        : (this.activeZone === 'home' ? 'SAFE' : 'RISK');
      if (this._hudCache.nightBadge !== mode) {
        this._hudCache.nightBadge = mode;
        const badge = this.ui.nightThreatBadge;
        if (mode === 'HIDDEN') {
          badge.className = 'night-threat hidden';
        } else if (mode === 'SAFE') {
          badge.textContent = 'SANCTUARY';
          badge.className = 'night-threat safe';
        } else {
          badge.textContent = 'NIGHT RISK';
          badge.className = 'night-threat';
        }
      }
    }
  }

  _onFoodCollected(detail) {
    if (!this.isDead && this.health < this.maxHealth) {
      this.health = Math.min(this.maxHealth, this.health + 5);
      this._updateHealthHUD();
    }
    this._updateFoodHUD();
    if (!this.ui.foodToast) return;
    const text = detail.storedRation
      ? `${detail.label} &bull; Packed Reserve Ration (+1)`
      : `+${detail.gained}% FOOD &bull; ${detail.label}`;
    this.ui.foodToast.innerHTML = text;
    this.ui.foodToast.classList.remove('hidden');
    clearTimeout(this._foodToastTimer);
    this._foodToastTimer = setTimeout(() => {
      if (this.ui.foodToast) this.ui.foodToast.classList.add('hidden');
    }, 2200);
  }

  _damageHero(amount) {
    if (this.isDead || this.activeZone === 'home') return;
    if (this.carManager && this.carManager.activeCar) return;
    this.health = Math.max(0, this.health - amount);
    this._updateHealthHUD();

    if (this.ui.damageVignette) {
      this.ui.damageVignette.classList.add('active');
      clearTimeout(this._damageFlashTimer);
      this._damageFlashTimer = setTimeout(() => {
        if (this.ui.damageVignette) this.ui.damageVignette.classList.remove('active');
      }, 240);
    }

    if (this.health <= 0) {
      this.isDead = true;
      if (this.zombieManager) this.zombieManager.deactivateAll();
      if (this.ui.gameoverStats && this.dayNight) {
        const d = this.dayNight.state.dayCount;
        this.ui.gameoverStats.textContent = `Survived ${d} ${d === 1 ? 'Day' : 'Days'} in Z-Night`;
      }
      if (this.ui.gameoverOverlay) {
        this.ui.gameoverOverlay.classList.remove('hidden');
      }
    }
  }

  respawnPlayer() {
    if (!this.isDead) return;
    this.isDead = false;
    this.health = this.maxHealth;
    if (this.foodManager) {
      this.foodManager.food = Math.max(this.foodManager.food, 65);
    }
    if (this.carManager && this.carManager.activeCar && this.hero) {
      this.carManager.exitActiveCar(this.hero, this.camera);
    }
    if (this.ui.gameoverOverlay) {
      this.ui.gameoverOverlay.classList.add('hidden');
    }
    this._updateHealthHUD();
    this._updateFoodHUD();
    this.transitionZone('home');
  }

  _updateHealthHUD() {
    const pct = Math.round(this.health);
    if (this._hudCache.health === pct) return;
    this._hudCache.health = pct;

    const tier = pct < 25 ? 'critical' : (pct < 55 ? 'low' : '');
    if (this.ui.healthValue) {
      this.ui.healthValue.textContent = `${pct}%`;
      this.ui.healthValue.className = `survival-value ${tier}`.trim();
    }
    if (this.ui.healthBar) {
      this.ui.healthBar.style.width = `${pct}%`;
      this.ui.healthBar.className = `survival-bar health-bar ${tier}`.trim();
    }
  }

  _updateFoodHUD() {
    if (!this.foodManager) return;
    const pct = Math.round(this.foodManager.food);
    const rations = this.foodManager.rations;

    if (this._hudCache.food !== pct) {
      this._hudCache.food = pct;
      const tier = pct < 20 ? 'critical' : (pct < 45 ? 'low' : '');
      if (this.ui.foodValue) {
        this.ui.foodValue.textContent = `${pct}%`;
        this.ui.foodValue.className = `survival-value ${tier}`.trim();
      }
      if (this.ui.foodBar) {
        this.ui.foodBar.style.width = `${pct}%`;
        this.ui.foodBar.className = `survival-bar ${tier}`.trim();
      }
    }

    if (this._hudCache.rations !== rations && this.ui.rationsBadge) {
      this._hudCache.rations = rations;
      if (rations > 0) {
        this.ui.rationsBadge.textContent = `PACK +${rations}`;
        this.ui.rationsBadge.classList.remove('hidden');
      } else {
        this.ui.rationsBadge.classList.add('hidden');
      }
    }
  }

  _updatePromptHUD(vehicleState, doorPrompt, foodPrompt = '') {
    if (!this.ui.vehiclePrompt || !this.ui.vehiclePromptText) return;

    let nextPrompt = '';
    if (doorPrompt) {
      nextPrompt = doorPrompt;
    } else if (vehicleState && vehicleState.inVehicle) {
      nextPrompt = `${vehicleState.vehicleLabel} &bull; ${vehicleState.speedKmh} km/h &bull; <kbd>E</kbd> Exit`;
    } else if (vehicleState && vehicleState.promptLabel) {
      nextPrompt = `<kbd>E</kbd> Drive ${vehicleState.promptLabel}`;
    } else if (foodPrompt) {
      nextPrompt = foodPrompt;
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
    // [R] Respawn inside Safe House if Overrun
    if (event.code === 'KeyR' && this.isDead) {
      this.respawnPlayer();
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
    if (this.zombieManager) this.zombieManager.dispose();
    if (this.corpseManager) this.corpseManager.dispose();
    if (this.foodManager) this.foodManager.dispose();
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
