import { Renderer } from './Renderer.js';
import { SceneManager } from './SceneManager.js';
import { Camera } from './Camera.js';
import { InputManager } from './InputManager.js';
import { MobileControls } from './MobileControls.js';
import { Lighting } from '../world/Lighting.js';
import { City } from '../world/City.js';
import { Airport } from '../world/Airport.js';
import { CityExpansion } from '../world/CityExpansion.js';
import { IslandManager } from '../world/IslandManager.js';
import { OceanSystem } from '../world/OceanSystem.js';
import { BoatManager } from '../world/BoatManager.js';
import { BikeManager } from '../world/BikeManager.js';
import { SafeHouse } from '../world/SafeHouse.js';
import { CarManager } from '../world/CarManager.js';
import { HelicopterManager } from '../world/HelicopterManager.js';
import { PlaneManager } from '../world/PlaneManager.js';
import { FoodManager } from '../world/FoodManager.js';
import { MedicineManager } from '../world/MedicineManager.js';
import { MedicineBoxMission } from '../world/MedicineBoxMission.js';
import { UndergroundLab } from '../world/UndergroundLab.js';
import { CorpseManager } from '../world/CorpseManager.js';
import { ZombieManager } from '../world/ZombieManager.js';
import { SpiderMonsterManager } from '../world/SpiderMonsterManager.js';
import { AnimalManager } from '../world/AnimalManager.js';
import { HeroineManager } from '../world/HeroineManager.js';
import { WeaponSystem } from '../weapons/WeaponSystem.js';
import { Hero } from '../player/Hero.js';
import { AssetLoader } from '../systems/AssetLoader.js';
import { DayNightCycle } from '../systems/DayNightCycle.js';
import { MapSystem } from '../systems/MapSystem.js';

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
      medkitsBadge: document.getElementById('medkits-badge'),
      waterVignette: document.getElementById('water-vignette'),
      damageVignette: document.getElementById('damage-vignette'),
      gameoverOverlay: document.getElementById('gameover-overlay'),
      gameoverKicker: document.getElementById('gameover-kicker'),
      gameoverTitle: document.getElementById('gameover-title'),
      gameoverStats: document.getElementById('gameover-stats'),
      respawnBtn: document.getElementById('respawn-btn'),
      crosshair: document.getElementById('crosshair'),
      hitmarker: document.getElementById('hitmarker'),
      hitCallout: document.getElementById('hit-callout'),
      weaponHud: document.getElementById('weapon-hud'),
      ammoMag: document.getElementById('ammo-mag'),
      ammoReserve: document.getElementById('ammo-reserve'),
      killsBadge: document.getElementById('kills-badge'),
      reloadTrack: document.getElementById('reload-track'),
      reloadBar: document.getElementById('reload-bar'),
      heroineHud: document.getElementById('heroine-hud'),
      heroineLabel: document.getElementById('heroine-label'),
      heroineMeta: document.getElementById('heroine-meta'),
      heroineArrow: document.getElementById('heroine-arrow'),
      heroineDist: document.getElementById('heroine-dist'),
      heroineDialogue: document.getElementById('heroine-dialogue'),
      heroineDialogueSpeaker: document.getElementById('heroine-dialogue-speaker'),
      heroineDialogueText: document.getElementById('heroine-dialogue-text'),
      heroineDanceBtn: document.getElementById('heroine-dance-btn'),
      recoverRoadBtn: document.getElementById('recover-road-btn'),
      medboxHud: document.getElementById('medbox-hud'),
      medboxLabel: document.getElementById('medbox-label'),
      minimapWrap: document.getElementById('minimap-wrap'),
      minimapImg: document.getElementById('minimap-img'),
      minimapInterior: document.getElementById('minimap-interior'),
      minimapPin: document.getElementById('minimap-pin'),
      minimapArrow: document.getElementById('minimap-arrow'),
      minimapWpPill: document.getElementById('minimap-waypoint-pill'),
      minimapWpDist: document.getElementById('minimap-wp-dist'),
      worldmapModal: document.getElementById('worldmap-modal'),
      worldmapCanvas: document.getElementById('worldmap-canvas'),
      mapClearBtn: document.getElementById('map-clear-btn'),
      mapCloseBtn: document.getElementById('map-close-btn')
    };

    // Subsystems
    this.renderer = null;
    this.sceneManager = null;
    this.camera = null;
    this.input = null;
    this.mobileControls = null;
    this.lighting = null;
    this.assetLoader = null;
    this.dayNight = null;

    // World & Entities
    this.city = null;
    this.airport = null;
    this.cityExpansion = null;
    this.islandManager = null;
    this.oceanSystem = null;
    this.safeHouse = null;
    this.casaSafeHouse = null;
    this.activeHome = null;
    this.carManager = null;
    this.bikeManager = null;
    this.helicopterManager = null;
    this.planeManager = null;
    this.foodManager = null;
    this.medicineManager = null;
    this.medicineBoxMission = null;
    this.undergroundLab = null;
    this.corpseManager = null;
    this.zombieManager = null;
    this.spiderMonsterManager = null;
    this.animalManager = null;
    this.heroineManager = null;
    this.weaponSystem = null;
    this.hero = null;
    this.mapSystem = null;
    this.activeZone = 'home'; // Start game inside SafeHouse home
    this.isTransitioning = false;
    this.isAimMode = false; // Toggled ON by Right-Click / V; stays active until Space is pressed
    this.health = 100;
    this.maxHealth = 100;
    this.isDead = false;
    this.isWon = false;
    this._cureDelivered = false;
    this.prisonMissionDone = false;
    this._damageFlashTimer = null;
    this._hitmarkerTimer = null;
    this._recoilUiTimer = null;
    this._calloutTimer = null;
    this._spiderAttackHandler = (damage) => {
      this._damageHero(damage, false, 'YOU WERE OVERRUN', 'spider');
    };

    // Loop & timing
    this.lastTime = 0;
    this.isRunning = false;
    this.animationFrameId = null;

    // FPS calculation & dirty-check HUD cache
    this.frameCount = 0;
    this.lastFpsUpdate = 0;
    this._phaseBannerTimer = null;
    this._foodToastTimer = null;
    this._dialogueTimer = null;
    this._hudCache = {
      fps: -1,
      calls: -1,
      tris: '',
      state: '',
      prompt: '',
      subZone: '',
      clock: '',
      day: -1,
      phase: '',
      nightBadge: '',
      food: -1,
      rations: -1,
      medkits: -1,
      health: -1,
      ammoMag: -1,
      ammoReserve: -1,
      kills: -1,
      reloading: false,
      reloadPct: -1,
      crosshairVisible: null,
      crosshairAiming: null,
      crosshairOnTarget: null,
      weaponHudVisible: null,
      waterSubmerged: false,
      heroineVisible: null,
      heroineState: '',
      heroineLabel: '',
      heroineDist: '',
      heroineArrowVisible: null,
      heroineAngle: 999,
      heroineDanceState: '',
      recoverVisible: null,
      medboxVisible: null,
      medboxState: '',
      medboxLabel: ''
    };

    // Pre-allocated Heroine update context (zero GC churn per frame)
    this._heroineUpdateCtx = {
      hero: null,
      world: null,
      activeZone: 'home',
      cameraYaw: 0,
      isAiming: false,
      activeVehicle: null,
      activeBike: null,
      helicopterManager: null,
      planeManager: null,
      bikeManager: null,
      boatManager: null,
      isDead: false
    };

    // Pre-allocated Animal update context (zero GC churn per frame)
    this._animalUpdateCtx = {
      hero: null,
      activeZone: 'home',
      isNight: false,
      activeVehicle: null,
      activeBike: null,
      onAttackHero: null
    };

    // Bind methods
    this.tick = this.tick.bind(this);
    this.onResize = this.onResize.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);
    this.onPointerPrewarm = this.onPointerPrewarm.bind(this);
  }

  /**
   * Initialize subsystems, load City & Hero GLB assets, construct world, and begin loop.
   */
  async init() {
    console.log('[Game] Initializing Z-Night 3D Engine...');

    try {
      // 1. Sync mobile 90deg landscape orientation BEFORE sizing renderer & camera
      MobileControls.syncLandscapeOrientation();
      this.renderer = new Renderer(this.canvas);
      this.sceneManager = new SceneManager();
      this.sceneManager.initEnvironment(this.renderer.instance);
      this.camera = new Camera(this.canvas);
      this.onResize();
      this.input = new InputManager(this.canvas);
      this.mobileControls = new MobileControls(this.input, {
        onToggleStats: () => {
          if (MobileControls.isMobileScreen()) {
            const open = document.body.classList.toggle('mobile-stats-open');
            this.mobileControls.statsBtn?.classList.toggle('active', open);
          } else {
            this.ui.debugPanel?.classList.toggle('hidden');
          }
        }
      });
      if (this.ui.vehiclePrompt) {
        this.ui.vehiclePrompt.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.input?.triggerVirtualKeyPress('KeyE');
        });
      }
      this.lighting = new Lighting(this.sceneManager.getScene());
      this.assetLoader = new AssetLoader();
      this.dayNight = new DayNightCycle({ cycleDurationSeconds: 240, startHour: 8.0 });
      this.dayNight.onPhaseChange((phase, _prev, state) => this._handleTimePhaseChange(phase, state));

      // 2. Window event listeners
      window.addEventListener('resize', this.onResize);
      window.addEventListener('orientationchange', this.onResize);
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('pointerdown', this.onPointerPrewarm, { passive: true });

      // 3. Load 3D City & Hero Assets
      const assets = await this.loadAssets();
      this._setLoadingProgress(100, 'Constructing City & Vehicles...');
      await new Promise((r) => requestAnimationFrame(r));

      // 4. Construct 3D World & Hero
      this.setupWorld(assets);

      // 5. Start game loop and transition loading screen
      this.start();
    } catch (error) {
      console.error('[Game] Initialization failed:', error);
      if (this.ui.loadingStatus) {
        this.ui.loadingStatus.textContent = `Error: ${error.message} — Click here to retry`;
        this.ui.loadingStatus.style.color = '#f56c6c';
        this.ui.loadingStatus.style.cursor = 'pointer';
        this.ui.loadingStatus.onclick = () => window.location.reload();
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
        weight: 1,
        bytes: 925000,
        label: 'Safe House Interior'
      },
      {
        key: 'casa_home',
        url: '/models/homes/free_loft_18_mini_office_v.optimization.glb',
        weight: 1,
        bytes: 832000,
        label: 'Casa Loft Office Interior'
      },
      {
        key: 'casa_bugatti',
        url: '/models/cars/bugatti_bolide_free_3d___low_poly_-_low_details.glb',
        weight: 1,
        bytes: 663500,
        label: 'Casa Bugatti Bolide Showcase'
      },
      {
        key: 'city',
        url: '/models/city/city_3d_model.glb',
        weight: 12,
        bytes: 12400000,
        label: 'Abandoned City Environment'
      },
      {
        key: 'airport',
        url: '/models/city/low_poly_airport.glb',
        weight: 1,
        bytes: 890000,
        label: 'Z-Night International Airport'
      },
      {
        key: 'helicopter',
        url: '/models/aircrafts/animated_civilian_helicopter.glb',
        weight: 1,
        label: 'Civilian Airport Helicopter'
      },
      {
        key: 'helicopter_bell',
        url: '/models/aircrafts/bell_h-13.glb',
        weight: 1,
        label: 'Bell H-13 Helicopter'
      },
      {
        key: 'plane_su27',
        url: '/models/aircrafts/vietnam_people_air_forces_-_su-27sk.glb',
        weight: 1,
        label: 'Su-27SK Fighter Jet'
      },
      {
        key: 'plane_a330',
        url: '/models/aircrafts/aer_lingus_airbus_a330-200.glb',
        weight: 2,
        label: 'Airbus A330-200'
      },
      {
        key: 'plane_n219',
        url: '/models/aircrafts/iae_n219_prototype_1_nurtanio.glb',
        weight: 2,
        label: 'IAE N219 Nurtanio'
      },
      {
        key: 'boat_49',
        url: '/models/boats/boat_49.glb',
        weight: 2,
        label: 'Coastline Sailboat'
      },
      {
        key: 'fishing_boat',
        url: '/models/boats/fishing_boat.glb',
        weight: 2,
        label: 'Fishing Trawler'
      },
      {
        key: 'ship',
        url: '/models/boats/ship.glb',
        weight: 2,
        label: 'Coastal Utility Ship'
      },
      {
        key: 'viking_line',
        url: '/models/boats/viking_line_ms_cinderella_1989.glb',
        weight: 2,
        label: 'Viking Line Cruise Ferry'
      },
      {
        key: 'moskva_carrier',
        url: '/models/boats/moskva_helicopter_carrier.glb',
        weight: 2,
        label: 'Moskva Helicopter Carrier'
      },
      {
        key: 'hero',
        url: '/models/hero/swat_running.glb',
        weight: 8,
        bytes: 7850000,
        label: 'SWAT Hero Character'
      },
      {
        key: 'heroine',
        url: '/models/hero/ag3.glb?v=3',
        weight: 1,
        bytes: 781892,
        label: 'Lost Survivor Companion'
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
        key: 'cars_passenger',
        url: '/models/cars/generic_passenger_car_pack.glb',
        weight: 1,
        bytes: 1848912,
        label: 'Passenger & City Fleet'
      },
      {
        key: 'bike_ducati',
        url: '/models/bikes/ducati_xdiavel_s.glb',
        weight: 1,
        label: 'Ducati XDiavel S'
      },
      {
        key: 'foods',
        url: '/models/foods/russian_food_2000s__food_asset_pack.glb',
        weight: 1,
        label: 'Survival Food Rations'
      },
      {
        key: 'medicine',
        url: '/models/medicines/medicine.glb',
        weight: 1,
        label: 'Medical Supplies'
      },
      {
        key: 'medicine_box',
        url: '/models/medicines/medicine_box.glb',
        weight: 1,
        label: 'Emergency Supply Crates'
      },
      {
        key: 'basement_entrance',
        url: '/models/city/basement_entrance.glb',
        weight: 1,
        label: 'Persian City Bunker Hatch'
      },
      {
        key: 'basement_room',
        url: '/models/city/basement.glb',
        weight: 1,
        label: 'Underground Basement'
      },
      {
        key: 'basement_portal',
        url: '/models/city/uxr_circle_rotating_ring.glb',
        weight: 1,
        label: 'Underground Basement'
      },
      {
        key: 'lab_console',
        url: '/models/city/sf_bridge_console.glb?v=2',
        weight: 1,
        label: 'Bio-Cure Lab Console'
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
      },
      {
        key: 'm4_rifle',
        url: '/models/gun/m4_fps.glb',
        weight: 1,
        bytes: 411500,
        label: 'M4 FPS Carbine & Arms'
      },
      {
        key: 'animal_deer_lowpoly',
        url: '/models/animals/animated_low_poly_deer_game_ready.glb',
        weight: 1,
        bytes: 118000,
        label: 'Wild Deer (Animated)'
      },
      {
        key: 'animal_deer_walk',
        url: '/models/animals/deer_walk.glb',
        weight: 1,
        bytes: 200000,
        label: 'Stag Deer (Animated)'
      },
      {
        key: 'animal_fox_run',
        url: '/models/animals/fox_run.glb',
        weight: 1,
        bytes: 240000,
        label: 'Red Fox (Animated)'
      },
      {
        key: 'animal_tiger',
        url: '/models/animals/tiger_13982.glb',
        weight: 1,
        bytes: 150000,
        label: 'Bengal Tiger (Predator)'
      },
      {
        key: 'animal_bear',
        url: '/models/animals/bear_anim.glb',
        weight: 1,
        bytes: 302000,
        label: 'Grizzly Bear (Predator)'
      },
      {
        key: 'island_d1',
        url: '/models/city/dae_diorama_-_forest_loner.glb',
        weight: 1,
        bytes: 1715000,
        label: 'Coastal Sanctuary Island (West)'
      },
      {
        key: 'island_d2',
        url: '/models/city/forest_loner_-_dae.glb',
        weight: 1,
        bytes: 1246888,
        label: 'Coastal Sanctuary Island (East)'
      },
      {
        key: 'island_d3',
        url: '/models/city/dae2_diorama_-_forest_loner.glb',
        weight: 1,
        bytes: 1074480,
        label: 'Coastal Sanctuary Island (South)'
      },
      {
        key: 'island_girl',
        url: '/models/hero/low_poly_girl.glb',
        weight: 1,
        bytes: 191000,
        label: 'Island Sanctuary Resident'
      },
      {
        key: 'industrial_map',
        url: '/models/city/chicken_shoot_gun_-_industrial_map.glb',
        weight: 2,
        bytes: 2758000,
        label: 'Industrial Harbor District'
      },
      {
        key: 'lakeside_map',
        url: '/models/city/lakeside_-_exterior_scene.glb.glb',
        weight: 1,
        bytes: 860262,
        label: 'Lakeside Exterior'
      },
      {
        key: 'persian_map',
        url: '/models/city/persian_city.glb',
        weight: 4,
        bytes: 8270000,
        label: 'Persian Desert City'
      },
      {
        key: 'casa_map',
        url: '/models/city/casa_city_logo.glb',
        weight: 4,
        bytes: 7510000,
        label: 'Casa Coastal Metropolis'
      },
      {
        key: 'bridge_1',
        url: '/models/city/bridge_road_lowpoly.glb',
        weight: 1,
        bytes: 879000,
        label: 'South Harbor Arch Bridge'
      },
      {
        key: 'bridge_2',
        url: '/models/city/bridge_road_lowpoly_2.glb',
        weight: 1,
        bytes: 1258000,
        label: 'North Strait Suspension Bridge'
      }
    ];

    return await this.assetLoader.loadManifest(manifest, (percent, statusText) => {
      this._setLoadingProgress(percent, statusText);
    });
  }

  _setLoadingProgress(percent, statusText) {
    if (this.ui.progressBar) {
      this.ui.progressBar.style.width = `${percent}%`;
    }
    if (this.ui.loadingPct) {
      this.ui.loadingPct.textContent = `${percent}%`;
    }
    if (this.ui.loadingStatus) {
      this.ui.loadingStatus.textContent = statusText;
    }
  }

  /**
   * Construct 3D scene from loaded City and Hero assets.
   * @param {Map<string, object>} assets
   */
  setupWorld(assets) {
    const scene = this.sceneManager.getScene();

    // 1. Initialize Safe House Interiors (main SafeHouse + Casa City Cobalt Loft)
    const homeGLTF = assets.get('home');
    this.safeHouse = new SafeHouse(scene, homeGLTF, this.renderer.maxAnisotropy, 'main');
    const casaHomeGLTF = assets.get('casa_home');
    this.casaSafeHouse = casaHomeGLTF ? new SafeHouse(scene, casaHomeGLTF, this.renderer.maxAnisotropy, 'cobalt') : null;
    this.casaSafeHouse?.setActive(false);
    this.activeHome = this.safeHouse;

    // 2. Initialize City + adjacent West Airport + South Forest Island into a single unified SpatialBVH
    const cityGLTF = assets.get('city');
    this.city = new City(scene, cityGLTF, this.renderer.maxAnisotropy, false);
    this.airport = new Airport(scene, assets.get('airport'), this.renderer.maxAnisotropy);
    this.city.attachExternalEnvironment(
      this.airport.groundMeshes,
      this.airport.obstacleMeshes,
      this.airport.boundingBox
    );
    this.cityExpansion = new CityExpansion(
      scene,
      {
        industrial: assets.get('industrial_map'),
        lakeside: assets.get('lakeside_map'),
        persian: assets.get('persian_map'),
        casa: assets.get('casa_map'),
        casaBugatti: assets.get('casa_bugatti'),
        bridge1: assets.get('bridge_1'),
        bridge2: assets.get('bridge_2'),
      },
      this.renderer.maxAnisotropy
    );
    this.city.attachExternalEnvironment(
      this.cityExpansion.groundMeshes,
      this.cityExpansion.obstacleMeshes,
      this.cityExpansion.boundingBox
    );
    this.city.setExpansionTester((x, z) => this.cityExpansion?.containsPoint({ x, z }) || null);
    this.islandManager = new IslandManager(
      scene,
      {
        d1: assets.get('island_d1'),
        d2: assets.get('island_d2'),
        d3: assets.get('island_d3')
      },
      this.renderer.maxAnisotropy
    );
    this.city.attachExternalEnvironment(
      this.islandManager.groundMeshes,
      this.islandManager.obstacleMeshes,
      this.islandManager.boundingBox
    );
    this.city.setIslandTester((x, z) => Boolean(this.islandManager?.containsPoint({ x, z })));
    this.islandManager.attachResident(assets.get('island_girl'), this.city);

    // 3. Extract and scatter abandoned drivable vehicles across the city + Airport Helicopter
    this.carManager = new CarManager(scene, this.city, this.renderer.maxAnisotropy);
    this.carManager.init(assets);

    this.bikeManager = new BikeManager(scene, this.city, this.renderer.maxAnisotropy, this.carManager);
    this.bikeManager.init(assets);
    this.carManager.setBikeManager(this.bikeManager);

    this.helicopterManager = new HelicopterManager(scene, this.city, this.airport, this.renderer.maxAnisotropy);
    this.helicopterManager.init({
      civilian: assets.get('helicopter'),
      bell: assets.get('helicopter_bell')
    });

    this.planeManager = new PlaneManager(scene, this.city, this.airport, this.renderer.maxAnisotropy);
    this.planeManager.init({
      su27: assets.get('plane_su27'),
      a330: assets.get('plane_a330'),
      n219: assets.get('plane_n219')
    });

    // 3b. Extract and scatter survival food & medicine pickups across the city
    this.foodManager = new FoodManager(scene, this.city, this.carManager, this.renderer.maxAnisotropy);
    this.foodManager.init(assets.get('foods'));
    this.foodManager.onCollect((detail) => this._onFoodCollected(detail));

    this.medicineManager = new MedicineManager(scene, this.city, this.carManager, this.renderer.maxAnisotropy);
    this.medicineManager.init(assets.get('medicine'));
    this.medicineManager.onCollect((detail) => this._onMedicineCollected(detail));

    // 3c. Scatter lightweight compressed corpses across streets & beside abandoned vehicles
    this.corpseManager = new CorpseManager(scene, this.city, this.carManager, this.renderer.maxAnisotropy);
    this.corpseManager.init(assets);

    // 3d. Pre-allocate pooled Night Zombies before shader compilation
    this.zombieManager = new ZombieManager(scene, this.city, this.renderer.maxAnisotropy);
    this.zombieManager.init({
      zombies_pack: assets.get('zombies_pack'),
      zombie_walker: assets.get('zombie_walker')
    });

    // 3e. Pre-allocate FPS M4 Carbine viewmodel, tracers & blood bursts
    this.weaponSystem = new WeaponSystem(scene, this.camera, this.renderer.maxAnisotropy);
    this.weaponSystem.init(assets.get('m4_rifle'));

    // 3f. Build flush coastal beaches, corner mountains & Ocean AFTER scatter (zero 2nd BVH rebuild)
    this.oceanSystem = new OceanSystem(scene, this.city);
    if (this.oceanSystem.coastalSkirt?.geometry?.boundingBox) {
      this.city.boundingBox.union(this.oceanSystem.coastalSkirt.geometry.boundingBox);
    }
    this.undergroundLab = new UndergroundLab(
      scene,
      assets,
      this.city,
      this.oceanSystem,
      this.renderer.maxAnisotropy,
      this.assetLoader
    );
    this.spiderMonsterManager = new SpiderMonsterManager(
      this.undergroundLab,
      this.assetLoader,
      this.renderer.maxAnisotropy
    );
    this.undergroundLab.onJailZombieProgress = (done, total, hpLeft = 0) => {
      this._jailKills = done;
      this._jailTotal = total;
      this._jailHpLeft = hpLeft;
      this._updateMedicineBoxHUD();
    };
    this.undergroundLab.onJailZombieKilled = () => this._completePrisonMission();
    this._jailKills = 0;
    this._jailTotal = 2;
    this._jailHpLeft = 2100;
    this._jailAttackHandler = (damage) => {
      this._damageHero(damage, false, 'YOU WERE OVERRUN', 'jail_zombie');
    };
    this._basementWeaponTargets = {
      raycastBulletHit: (o, d, minD, maxD) => {
        const a = this.spiderMonsterManager?.raycastBulletHit(o, d, minD, maxD);
        const b = this.undergroundLab?.raycastJailZombieHit(o, d, minD, maxD);
        return (!a || (b && b.distance < a.distance)) ? b : a;
      },
      damageZombie: (z, dmg, dx, dz, hs) => z?.isJailZombie
        ? this.undergroundLab.damageJailZombie(z, dmg, hs)
        : this.spiderMonsterManager.damageZombie(z, dmg, dx, dz, hs)
    };
    if (this.undergroundLab.entranceGroundMeshes?.length) {
      this.city._groundMeshes.push(...this.undergroundLab.entranceGroundMeshes);
    }
    if (this.undergroundLab.entranceColliders?.length) {
      this.city._obstacleMeshes.push(...this.undergroundLab.entranceColliders);
    }
    // Register strait bridges + bunker stairs/colliders into City BVH ONCE
    this.cityExpansion?.attachBridgesToCity?.(this.city);
    this.city.setCoastalHeightSampler((x, z) => (
      this.oceanSystem?.mesh?.visible ? this.oceanSystem.getCoastalGroundY(x, z) : null
    ));
    this.city.setExteriorSeaTester((x, z) => (
      this.oceanSystem?.mesh?.visible ? this.oceanSystem.isExteriorSeaPoint(x, z) : false
    ));
    this.carManager.setOceanSystem(this.oceanSystem);
    this.bikeManager?.setOceanSystem(this.oceanSystem);
    this.helicopterManager?.setOceanSystem(this.oceanSystem);
    this.planeManager?.setOceanSystem(this.oceanSystem);

    // 3f-b. Lost Heroine companion (mounted once heroine GLB is provided)
    const heroineGLTF = assets.get('heroine');
    if (heroineGLTF) {
      this.heroineManager = new HeroineManager(
        scene,
        this.city,
        this.carManager,
        this.renderer.maxAnisotropy,
        MobileControls.isMobileScreen()
      );
      this.heroineManager.setOceanSystem(this.oceanSystem);
      this.heroineManager.init(heroineGLTF);
      this.heroineManager.onRescueDialogue((line) => this._showHeroineDialogue(line));
      if (this.ui.heroineDanceBtn) {
        this.ui.heroineDanceBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
        this.ui.heroineDanceBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.heroineManager?.toggleDance(this.hero?.getPosition())) {
            this._updateHeroineHUD();
          }
        });
      }
    }

    // 3f-c. Daytime Wildlife & Predators (Wild Deer, Stag Deer, Red Fox, plus aggressive Bengal Tiger & Grizzly Bear)
    const deerLowpoly = assets.get('animal_deer_lowpoly');
    const deerWalk = assets.get('animal_deer_walk');
    const foxRun = assets.get('animal_fox_run');
    const tiger = assets.get('animal_tiger');
    const bear = assets.get('animal_bear');
    if (deerLowpoly || deerWalk || foxRun || tiger || bear) {
      this.animalManager = new AnimalManager(
        scene,
        this.city,
        this.carManager,
        this.renderer.maxAnisotropy,
        MobileControls.isMobileScreen()
      );
      this.animalManager.setOceanSystem(this.oceanSystem);
      this.animalManager.init({ deerLowpoly, deerWalk, foxRun, tiger, bear });
      this.animalManager.onHarvest((animal) => this._onAnimalHarvested(animal));
    }

    const medBoxGLTF = assets.get('medicine_box');
    if (medBoxGLTF) {
      this.medicineBoxMission = new MedicineBoxMission(scene, this.city, this.carManager, this.oceanSystem, this.renderer.maxAnisotropy);
      this.medicineBoxMission.init(medBoxGLTF);
      this.medicineBoxMission.onCollect = (count, total) => this._onMedicineBoxProgress(count, total);
    }

    // 3g. Moor all 4 coastal vessels + flagship Moskva Helicopter Carrier (with 4 built-in flyable Ka-25 helicopters)
    this.boatManager = new BoatManager(scene, this.city, assets, this.oceanSystem);
    if (this.boatManager?.carrierBoat) {
      this.city.setDynamicSurfaceSampler(this.boatManager.sampleCarrierDeckBound);
      if (this.helicopterManager) {
        for (const spec of this.boatManager.getCarrierHelicopterSpecs()) {
          this.helicopterManager.mountCarrierHelicopter({
            ...spec,
            carrier: this.boatManager.carrierBoat
          });
        }
        this.boatManager.setCarrierSyncCallback((carrier, sampleDeckFn) => {
          this.helicopterManager.syncCarrierDeck(carrier, sampleDeckFn);
        });
      }
    }

    // Pre-compile city, vehicle, helicopter, airplanes, boats, ocean, food, corpse, zombie, heroine, medicine & active weapon shaders once during load
    this.weaponSystem.setShaderWarmup(true);
    this.medicineManager.setShaderWarmup(true);
    this.medicineBoxMission?.setShaderWarmup(true);
    this.undergroundLab?.setActiveStage('all');
    this.undergroundLab?.setEntranceVisible(true);
    this.heroineManager?.setShaderWarmup(true);
    this.animalManager?.setShaderWarmup(true);
    if (this.helicopterManager) this.helicopterManager.setShaderWarmup(true);
    if (this.planeManager) this.planeManager.setShaderWarmup(true);
    if (this.boatManager) this.boatManager.setShaderWarmup(true);
    if (this.oceanSystem) this.oceanSystem.setActive(true);
    this.renderer.instance.compile(scene, this.camera.instance);
    this.weaponSystem.setShaderWarmup(false);
    this.medicineManager.setShaderWarmup(false);
    this.medicineBoxMission?.setShaderWarmup(false);
    this.undergroundLab?.setActiveStage(null);
    this.undergroundLab?.setEntranceVisible(false);
    this.heroineManager?.setShaderWarmup(false);
    this.animalManager?.setShaderWarmup(false);
    if (this.helicopterManager) this.helicopterManager.setShaderWarmup(false);
    if (this.planeManager) this.planeManager.setShaderWarmup(false);
    if (this.boatManager) this.boatManager.setShaderWarmup(false);

    // 3h. Initialize lightweight road-only Minimap & Click-to-Mark World Map
    this.mapSystem = new MapSystem({
      city: this.city,
      airport: this.airport,
      cityExpansion: this.cityExpansion,
      oceanSystem: this.oceanSystem,
      undergroundLab: this.undergroundLab,
      heroineManager: this.heroineManager,
      medicineBoxMission: this.medicineBoxMission,
      ui: this.ui
    });
    this.mapSystem.setOpenChangeCallback((open) => {
      this.input?.onBlur?.();
      if (open && this.isAimMode) this.isAimMode = false;
    });

    // 4. Start inside Safe House first (suspend city, airport, island, ocean, cars, aircraft, boats, foods, medicines, corpses & zombies)
    this.city.setActive(false);
    this.airport.setActive(false);
    this.cityExpansion?.setActive(false);
    this.islandManager?.setActive(false);
    if (this.oceanSystem) this.oceanSystem.setActive(false);
    this.carManager.setSuspended(true);
    if (this.bikeManager) this.bikeManager.setSuspended(true);
    if (this.helicopterManager) this.helicopterManager.setSuspended(true);
    if (this.planeManager) this.planeManager.setSuspended(true);
    if (this.boatManager) this.boatManager.setSuspended(true);
    this.foodManager.setSuspended(true);
    this.medicineManager.setSuspended(true);
    this.medicineBoxMission?.setSuspended(true);
    this.corpseManager.setSuspended(true);
    this.zombieManager.setSuspended(true);
    this.animalManager?.setSuspended(true);
    this.heroineManager?.setSuspended(true);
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
    if (this.ui.recoverRoadBtn) {
      this.ui.recoverRoadBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.ui.recoverRoadBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.recoverToOpenRoad();
      });
    }

    // 5. Initialize SWAT Hero inside Safe House
    const heroGLTF = assets.get('hero');
    this.hero = new Hero(scene, heroGLTF, this.safeHouse);
    this.hero.setOceanSystem(this.oceanSystem);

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
  transitionZone(targetZone, opts = null) {
    if (this.isTransitioning || this.activeZone === targetZone) return;
    this.isTransitioning = true;
    this._breachCooldown = 1.1;
    this.isAimMode = false;
    this.input.endFrame();

    const fadeEl = this.ui.zoneFade;
    const loadingBasementAssets = targetZone === 'basement' &&
      this.undergroundLab &&
      (
        !this.undergroundLab.prisonDancerMixer ||
        !this.undergroundLab.zariaDancerMixer ||
        !this.undergroundLab.cellDancerMixer ||
        !this.undergroundLab.prisonNecromorphMixer ||
        !this.spiderMonsterManager?.isLoaded
      );
    if (fadeEl) {
      fadeEl.dataset.label = loadingBasementAssets
        ? 'LOADING BASEMENT CHARACTER...'
        : (targetZone === 'city' ? 'LOADING CITY...' : 'LOADING...');
      fadeEl.classList.add('active', 'loading');
    }

    setTimeout(async () => {
      if (targetZone === 'basement' && this.undergroundLab) {
        try {
          await Promise.all([
            this.undergroundLab.ensureBasementCharactersLoaded(),
            this.spiderMonsterManager.ensureLoaded()
          ]);
        } catch (error) {
          console.error('[Game] Failed to load basement assets:', error);
          if (this.ui.bottomStatus) {
            this.ui.bottomStatus.textContent = 'Basement characters or monsters failed to load. Try entering again.';
          }
          if (fadeEl) fadeEl.classList.remove('active', 'loading');
          this.isTransitioning = false;
          return;
        }
      }

      if (targetZone === 'city') {
        this.spiderMonsterManager?.deactivateAll();
        this.safeHouse.setActive(false);
        this.casaSafeHouse?.setActive(false);
        this.undergroundLab?.setActiveStage(null);
        this.undergroundLab?.setEntranceVisible(true);
        this.city.setActive(true);
        if (this.airport) this.airport.setActive(true);
        this.cityExpansion?.setActive(true);
        this.islandManager?.setActive(true);
        if (this.oceanSystem) this.oceanSystem.setActive(true);
        this._hudCache.subZone = '';
        this.carManager.setSuspended(false);
        if (this.bikeManager) this.bikeManager.setSuspended(false);
        if (this.helicopterManager) this.helicopterManager.setSuspended(false);
        if (this.planeManager) this.planeManager.setSuspended(false);
        if (this.boatManager) this.boatManager.setSuspended(false);
        this.foodManager.setSuspended(false);
        this.medicineManager.setSuspended(false);
        this.medicineBoxMission?.setSuspended(false);
        this.corpseManager.setSuspended(false);
        if (this.zombieManager) this.zombieManager.setSuspended(false);
        this.animalManager?.setSuspended(false);
        this.activeZone = 'city';
        const atmo = this.dayNight.state;
        this.sceneManager.setZone('city', atmo);
        this.lighting.setZone('city', atmo);
        this.renderer.instance.toneMappingExposure = atmo.exposure;

        const casaExit = this.activeHome === this.casaSafeHouse ? this.cityExpansion?.casaHomeDoor : null;
        const spawn = opts?.spawnAt
          ? opts.spawnAt.clone()
          : (casaExit
            ? new this.hero.group.position.constructor(casaExit.spawnX, this.city.getGroundHeight(casaExit.spawnX, casaExit.spawnZ, 50) ?? casaExit.spawnY, casaExit.spawnZ)
            : this.city.getStreetSpawnPoint());
        const yaw = opts?.yaw ?? (casaExit ? casaExit.spawnYaw : -Math.PI / 2);
        this.hero.setWorld(this.city, spawn, yaw);
        this.heroineManager?.onZoneTransition('city', this.city, spawn, yaw);
        this.medicineManager.isNight = Boolean(atmo.isNight);
        if (atmo.isNight) {
          this.medicineManager.respawnAround(spawn);
        } else {
          this.medicineManager.clearAll();
        }
        this.camera.setInteriorMode(false);
        this.camera.snapTo(spawn, yaw);
        this.lighting.update(spawn);

        if (this.ui.bottomStatus) {
          this.ui.bottomStatus.innerHTML = 'Abandoned City &bull; Approach Any Car &amp; Press E to Drive';
        }
      } else {
        const isBasement = targetZone === 'basement' && this.undergroundLab;
        const isLab = targetZone === 'lab' && this.undergroundLab;
        const isUnderground = isBasement || isLab;
        if (!isBasement) this.spiderMonsterManager?.deactivateAll();
        this.city.setActive(false);
        if (this.airport) this.airport.setActive(false);
        this.cityExpansion?.setActive(false);
        this.islandManager?.setActive(false);
        if (this.oceanSystem) this.oceanSystem.setActive(false);
        this._hudCache.subZone = '';
        this.carManager.setSuspended(true);
        if (this.bikeManager) this.bikeManager.setSuspended(true);
        if (this.helicopterManager) this.helicopterManager.setSuspended(true);
        if (this.planeManager) this.planeManager.setSuspended(true);
        if (this.boatManager) this.boatManager.setSuspended(true);
        this.foodManager.setSuspended(true);
        this.medicineManager.setSuspended(true);
        this.medicineBoxMission?.setSuspended(true);
        this.corpseManager.setSuspended(true);
        if (this.zombieManager) this.zombieManager.setSuspended(true);
        this.animalManager?.setSuspended(true);
        this.undergroundLab?.setEntranceVisible(false);
        const homeTarget = (!isUnderground && opts?.house === 'casa' && this.casaSafeHouse) ? this.casaSafeHouse : this.safeHouse;
        this.activeHome = homeTarget;
        this.safeHouse.setActive(!isUnderground && homeTarget === this.safeHouse);
        this.casaSafeHouse?.setActive(!isUnderground && homeTarget === this.casaSafeHouse);
        this.undergroundLab?.setActiveStage(isBasement ? 'basement' : (isLab ? 'lab' : null));
        this.activeZone = isBasement ? 'basement' : (isLab ? 'lab' : 'home');
        this.sceneManager.setZone('home', this.dayNight.state);
        this.lighting.setZone('home', this.dayNight.state);
        this.renderer.instance.toneMappingExposure = 1.04;

        let indoorEntry;
        let entryYaw = -Math.PI / 2;
        const targetWorld = isUnderground ? this.undergroundLab : homeTarget;
        if (isBasement) {
          indoorEntry = this.undergroundLab.getSpawnPoint('basement', Boolean(opts?.fromLab));
          entryYaw = opts?.fromLab
            ? this.undergroundLab.basementReturnYaw
            : this.undergroundLab.basementSpawnYaw;
        } else if (isLab) {
          this._labLiftArmed = false;
          indoorEntry = this.undergroundLab.getSpawnPoint('lab');
          entryYaw = this.undergroundLab.labSpawnYaw;
        } else {
          indoorEntry = homeTarget.getEntryPoint();
          entryYaw = homeTarget.spawnYaw;
        }
        this.hero.setWorld(targetWorld, indoorEntry, entryYaw);
        if (isBasement) {
          if (this._cureDelivered || this.prisonMissionDone) {
            this.spiderMonsterManager?.deactivateAll();
          } else {
            this.spiderMonsterManager.activate(indoorEntry, entryYaw);
          }
        }
        this.heroineManager?.onZoneTransition('home', targetWorld, indoorEntry, entryYaw);
        this.camera.setInteriorMode(true);
        this.camera.snapTo(indoorEntry, entryYaw);
        this.lighting.update(indoorEntry);

        if (this.ui.bottomStatus) {
          this.ui.bottomStatus.innerHTML = isBasement
            ? 'Underground Basement &bull; Step Through the Broken Wall Breach to Enter Cure Lab'
            : (isLab
              ? 'Secret Cure Lab &bull; Approach the Console [E] to Deliver 4 Medicine Boxes'
              : 'Safe House &bull; Head to the Exit Door [E] to Enter City');
        }
      }

      this._updatePromptHUD(null, '', '');
      this._updateTimeHUD(this.dayNight.state);
      this.isTransitioning = false;
      if (fadeEl) {
        requestAnimationFrame(() => requestAnimationFrame(() => fadeEl.classList.remove('active', 'loading')));
      }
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

    // Clamped delta time avoids negative spikes or huge jumps after tab switch
    const dt = Math.max(0, Math.min((timestamp - this.lastTime) / 1000, 0.05));
    this.lastTime = timestamp;
    if (this._breachCooldown > 0) this._breachCooldown = Math.max(0, this._breachCooldown - dt);

    // Pause 3D simulation & WebGL rendering cleanly when Interactive Full Map modal is open
    if (this.mapSystem?.isOpen) {
      const av = this.carManager?.activeCar || this.bikeManager?.activeBike || this.helicopterManager?.activeHeli || this.planeManager?.activePlane || this.boatManager?.activeBoat;
      this.mapSystem.update({
        focusPos: av ? av.group.position : this.hero?.getPosition(),
        cameraYaw: this.camera?.yaw ?? 0,
        entityYaw: av ? (av.yaw ?? av.group.rotation.y) : (this.hero?.facingYaw ?? 0),
        speed: av?.speed ?? 0,
        activeZone: this.activeZone,
        isDead: this.isDead
      });
      this.input?.endFrame();
      return;
    }

    // 0. Advance automatic 24h Day-Night cycle; sync sky & lighting only on quantized dirty ticks
    const atmo = this.dayNight.update(dt);
    this.undergroundLab?.updateBasementCharacters(
      dt,
      this.activeZone === 'basement' && !this.isTransitioning && !this.isDead ? this.hero?.getPosition() : null,
      this._jailAttackHandler
    );
    if (this.activeZone === 'city' && atmo.dirty) {
      this.sceneManager.applyAtmosphere(atmo);
      this.lighting.applyDayNight(atmo);
      this.renderer.instance.toneMappingExposure = atmo.exposure;
    }

    // 1. Persistent Aim Mode: Right-Click or [V] enters Aiming Mode & stays ON until [Space] exits!
    const inCarBeforeTick = Boolean(this.activeZone === 'city' && this.carManager && this.carManager.activeCar);
    const inBikeBeforeTick = Boolean(this.activeZone === 'city' && this.bikeManager && this.bikeManager.activeBike);
    const inHeliBeforeTick = Boolean(this.activeZone === 'city' && this.helicopterManager && this.helicopterManager.activeHeli);
    const inPlaneBeforeTick = Boolean(this.activeZone === 'city' && this.planeManager && this.planeManager.activePlane);
    const inBoatBeforeTick = Boolean(this.activeZone === 'city' && this.boatManager && this.boatManager.activeBoat);
    const inVehicleBeforeTick = inCarBeforeTick || inBikeBeforeTick || inHeliBeforeTick || inPlaneBeforeTick || inBoatBeforeTick;
    const onFootCity = Boolean(this.activeZone === 'city' && !inVehicleBeforeTick && !this.isDead && !this.isTransitioning);
    const onFootCombatZone = Boolean(
      (this.activeZone === 'city' || this.activeZone === 'basement' || this.activeZone === 'lab') &&
      !inVehicleBeforeTick &&
      !this.isDead &&
      !this.isWon &&
      !this.isTransitioning
    );

    let fireNow = false;
    let reloadNow = false;

    if (onFootCombatZone && this.input) {
      const spacePressed = this.input.consumeKeyPress('Space');
      if (spacePressed) {
        this.isAimMode = !this.isAimMode;
      }

      if (this.isAimMode) {
        fireNow = this.input.isFirePressed();
        reloadNow = this.input.consumeKeyPress('KeyR');
      }
    } else {
      this.isAimMode = false;
    }

    const shootingActive = onFootCombatZone && this.isAimMode;

    if (this.input) {
      this.input.setFirstPersonControl(shootingActive);
    }
    if (this.camera) {
      this.camera.setFirstPersonMode(shootingActive);
    }

    const useCameraHeading = Boolean(
      this.input && (MobileControls.isMobileScreen() || this.input.hasVirtualMovement())
    );

    if (this.hero) {
      if (onFootCombatZone) {
        this.hero.group.visible = !shootingActive;
      } else if (this.activeZone === 'home' || this.activeZone === 'basement' || this.activeZone === 'lab') {
        this.hero.group.visible = true;
      }
      if (!this.isTransitioning && !this.isDead && !this.isWon) {
        if (shootingActive) {
          const cityManagers = this.activeZone === 'city';
          this.hero.updateFirstPerson(
            dt,
            this.input,
            this.camera.yaw,
            cityManagers ? this.carManager : null,
            cityManagers ? this.helicopterManager : null,
            cityManagers ? this.planeManager : null,
            cityManagers ? this.bikeManager : null
          );
        } else {
          this.hero.update(
            dt,
            this.input,
            this.activeZone === 'city' ? this.carManager : null,
            this.activeZone === 'city' ? this.helicopterManager : null,
            this.activeZone === 'city' ? this.planeManager : null,
            this.camera ? this.camera.yaw : 0,
            useCameraHeading,
            this.activeZone === 'city' ? this.bikeManager : null
          );
        }
        if (onFootCity && this.boatManager) {
          this.boatManager.resolveHeroCollision(this.hero.group.position, 0.25);
        }
        if (onFootCity && this.islandManager) {
          this.islandManager.resolveResidentCollision(this.hero.group.position, 0.18);
        }
      }
    }

    // 2. Handle SafeHouse <-> City door prompts, vehicle interactions & food scavenging
    let vehicleState = null;
    let doorPrompt = '';
    let medPrompt = '';
    let medBoxPrompt = '';
    let foodPrompt = '';
    let labPrompt = '';
    let residentNear = false;

    if (this.activeZone === 'home') {
      if (!this.isDead && !this.isWon && this.health < this.maxHealth) {
        this.health = Math.min(this.maxHealth, this.health + dt * 2.5);
      }
      const curHome = this.activeHome || this.safeHouse;
      if (this.hero && curHome.isNearExit(this.hero.getPosition())) {
        doorPrompt = curHome === this.casaSafeHouse ? '<kbd>E</kbd> Exit Casa Loft to City' : '<kbd>E</kbd> Exit Safe House to City';
        if (this.input.consumeKeyPress('KeyE')) {
          this.transitionZone('city');
        }
      }
      if (this.foodManager && this.hero) {
        this.foodManager.update(dt, this.hero, this.input, 'home', false);
      }
      this._updatePromptHUD(null, doorPrompt, '');
    } else if (this.activeZone === 'basement' && !this.isDead && !this.isWon) {
      const hp = this.hero?.getPosition();
      if (hp && !this.isTransitioning) {
        this.spiderMonsterManager?.update(
          dt,
          hp,
          this._spiderAttackHandler,
          this.hero?.facingYaw ?? 0
        );
      }
      if (hp && this.undergroundLab?.isNearBasementExit(hp)) {
        doorPrompt = '<kbd>E</kbd> Exit Basement to Persian City';
        if (this.input.consumeKeyPress('KeyE')) {
          this.transitionZone('city', {
            spawnAt: this.undergroundLab.beachReturnPoint,
            yaw: this.undergroundLab.beachReturnYaw
          });
        }
      } else if (hp && this.undergroundLab?.isNearBasementLabBreach(hp, 0.72) && (this._breachCooldown || 0) <= 0) {
        this.transitionZone('lab');
      } else if (hp && this.undergroundLab?.isNearBasementLabBreach(hp, 1.25)) {
        labPrompt = 'Lift &bull; Walk Closer to Enter Secret Lab';
      } else if (this._cureDelivered && !this.prisonMissionDone) {
        labPrompt = 'Tough Boss Zombies Attacking You &bull; Defeat Both to Win!';
      }
      this._updatePromptHUD(null, doorPrompt, labPrompt);
    } else if (this.activeZone === 'lab' && !this.isDead && !this.isWon) {
      const lab = this.undergroundLab;
      const hp = this.hero?.getPosition();
      if (hp && lab) {
        if (!lab.isNearLabExit(hp, 0.86)) this._labLiftArmed = true;
        if (lab.isNearLabExit(hp, 0.48) && this._labLiftArmed && (this._breachCooldown || 0) <= 0) {
          this.transitionZone('basement', { fromLab: true });
        } else if (lab.isNearLabExit(hp, 0.92)) {
          doorPrompt = '<kbd>E</kbd> Return to Basement via Lift';
          if (this.input.consumeKeyPress('KeyE')) {
            this.transitionZone('basement', { fromLab: true });
          }
        } else if (lab.isNearConsole(hp)) {
          const have = this.medicineBoxMission?.collectedCount ?? 0;
          const need = this.medicineBoxMission?.totalBoxes ?? 4;
          if (this.prisonMissionDone) {
            labPrompt = 'Cure Lab Console &bull; Mission Complete!';
          } else if (this._cureDelivered) {
            labPrompt = 'Jails Open! Return to Basement & Kill the Escaped Zombie!';
          } else if (have >= need) {
            labPrompt = '<kbd>E</kbd> Drop 4 Medicine Boxes at Console';
            if (this.input.consumeKeyPress('KeyE')) this._deliverCureAndUnlockJails();
          } else {
            labPrompt = `Cure Lab Console &bull; Find All 4 Medicine Boxes First (${have}/${need})`;
          }
        }
      }
      this._updatePromptHUD(null, doorPrompt, labPrompt);
    } else if (!this.isDead && !this.isWon) {
      this.undergroundLab?.updateExterior(dt);
      if (this.carManager && this.hero) {
        const managers = [this.carManager, this.bikeManager, this.helicopterManager, this.planeManager, this.boatManager];
        const activeMgr = inBikeBeforeTick ? this.bikeManager
          : inHeliBeforeTick ? this.helicopterManager
          : inPlaneBeforeTick ? this.planeManager
          : inBoatBeforeTick ? this.boatManager
          : null;

        vehicleState = activeMgr
          ? activeMgr.update(dt, this.input, this.hero, this.camera, false)
          : this.carManager.update(dt, this.input, this.hero, this.camera, false);

        if (!activeMgr && !vehicleState.inVehicle && !vehicleState.promptLabel && this.city.isNearSafeHouseReturn(this.hero.getPosition())) {
          doorPrompt = '<kbd>E</kbd> Enter Safe House';
          if (this.input.consumeKeyPress('KeyE')) {
            this.transitionZone('home', { house: 'main' });
          }
        } else if (!activeMgr && !vehicleState.inVehicle && !vehicleState.promptLabel && this.casaSafeHouse && this.cityExpansion?.isNearCasaHomeReturn(this.hero.getPosition())) {
          doorPrompt = '<kbd>E</kbd> Enter Casa Cobalt Loft';
          if (this.input.consumeKeyPress('KeyE')) {
            this.transitionZone('home', { house: 'casa' });
          }
        } else if (!activeMgr && !vehicleState.inVehicle && !vehicleState.promptLabel && this.cityExpansion?.isNearCasaShowcaseCar(this.hero.getPosition())) {
          doorPrompt = 'You have to pay to it';
        } else if (!activeMgr && !vehicleState.inVehicle && !vehicleState.promptLabel && this.undergroundLab?.isNearBeachEntrance(this.hero.getPosition())) {
          if (this.undergroundLab.isAtBasementPortal(this.hero.getPosition())) {
            this.transitionZone('basement');
          } else {
            doorPrompt = '<kbd>E</kbd> Enter Underground Basement';
            if (this.input.consumeKeyPress('KeyE')) {
              this.transitionZone('basement');
            }
          }
        }

        // Always update every other vehicle manager (keeps CarManager LOD streaming smoothly while biking/flying/boating)
        for (let i = 0; i < managers.length; i++) {
          const mgr = managers[i];
          if (!mgr || mgr === activeMgr || (!activeMgr && mgr === this.carManager)) continue;
          const block = Boolean(activeMgr || doorPrompt || vehicleState.inVehicle || vehicleState.promptLabel);
          const s = mgr.update(dt, this.input, this.hero, this.camera, block);
          if (!block && (s.inVehicle || s.promptLabel)) {
            vehicleState = s;
          }
        }
        const hasHigherPriorityPrompt = Boolean(doorPrompt || vehicleState.inVehicle || vehicleState.promptLabel);
        if (this.medicineManager) {
          const activeVeh =
            this.carManager.activeCar ||
            (this.bikeManager && this.bikeManager.activeBike) ||
            (this.helicopterManager && this.helicopterManager.activeHeli) ||
            (this.planeManager && this.planeManager.activePlane) ||
            (this.boatManager && this.boatManager.activeBoat);
          const medFocus = vehicleState.inVehicle && activeVeh
            ? activeVeh.group.position
            : this.hero.getPosition();
          const nearMed = this.medicineManager.update(
            dt,
            this.hero,
            this.input,
            this.health,
            this.maxHealth,
            !hasHigherPriorityPrompt,
            medFocus,
            atmo.isNight
          );
          if (nearMed && !hasHigherPriorityPrompt) {
            medPrompt = `<kbd>E</kbd> Use ${nearMed.label} (+${nearMed.heal}% Health)`;
          }
        }
        if (this.medicineBoxMission) {
          const activeVeh =
            this.carManager.activeCar ||
            (this.bikeManager && this.bikeManager.activeBike) ||
            (this.helicopterManager && this.helicopterManager.activeHeli) ||
            (this.planeManager && this.planeManager.activePlane) ||
            (this.boatManager && this.boatManager.activeBoat);
          const boxFocus = vehicleState.inVehicle && activeVeh
            ? activeVeh.group.position
            : this.hero.getPosition();
          const allowBoxKeyE = !hasHigherPriorityPrompt && !medPrompt;
          const nearCrate = this.medicineBoxMission.update(
            dt,
            this.hero,
            this.input,
            boxFocus,
            allowBoxKeyE,
            Boolean(vehicleState.inVehicle)
          );
          if (nearCrate && allowBoxKeyE) {
            medBoxPrompt = `<kbd>E</kbd> Collect Medicine Box (${this.medicineBoxMission.collectedCount + 1}/${this.medicineBoxMission.totalBoxes})`;
          }
        }
        if (this.foodManager) {
          const allowFoodKeyE = !hasHigherPriorityPrompt && !medPrompt && !medBoxPrompt;
          const nearFood = this.foodManager.update(dt, this.hero, this.input, 'city', allowFoodKeyE);
          if (nearFood && allowFoodKeyE) {
            foodPrompt = `<kbd>E</kbd> Collect ${nearFood.label} (+${nearFood.nutrition}% Food)`;
          }
        }
        const carcass = !hasHigherPriorityPrompt && !medPrompt && !medBoxPrompt && !foodPrompt
          ? this.animalManager?.nearestDeadCarcass
          : null;
        const carcassPrompt = carcass
          ? `Approach ${carcass.cfg.label} Carcass for 100% Food`
          : '';
        const allowResidentTalk = Boolean(
          this.islandManager && !vehicleState.inVehicle && !hasHigherPriorityPrompt && !medPrompt && !medBoxPrompt && !foodPrompt && !carcassPrompt
        );
        const residentState = this.islandManager
          ? this.islandManager.updateResident(
            dt,
            this.hero.getPosition(),
            allowResidentTalk,
            this.input,
            (line, speaker) => this._showHeroineDialogue(line, speaker)
          )
          : { isNear: false };
        residentNear = Boolean(residentState.isNear);
        const residentPrompt = residentState.isNear ? '<kbd>E</kbd> Talk to Island Resident' : '';
        const swimPrompt = (!hasHigherPriorityPrompt && !medPrompt && !medBoxPrompt && !foodPrompt && !carcassPrompt && !residentPrompt && this.hero.isSwimming)
          ? 'Swimming &bull; Head Toward Shore to Climb Out'
          : '';
        this._updatePromptHUD(vehicleState, doorPrompt, medPrompt || medBoxPrompt || foodPrompt || carcassPrompt || residentPrompt || swimPrompt);
      }
    }

    // 3. Update Camera (3rd-person normal roam vs persistent FPS M4 Aiming Mode)
    const activeWorld = this.activeZone === 'home'
      ? (this.activeHome || this.safeHouse)
      : ((this.activeZone === 'basement' || this.activeZone === 'lab') ? this.undergroundLab : this.city);
    const activeCar = (this.activeZone === 'city' && this.carManager) ? this.carManager.activeCar : null;
    const activeBike = (this.activeZone === 'city' && this.bikeManager) ? this.bikeManager.activeBike : null;
    const activeHeli = (this.activeZone === 'city' && this.helicopterManager) ? this.helicopterManager.activeHeli : null;
    const activePlane = (this.activeZone === 'city' && this.planeManager) ? this.planeManager.activePlane : null;
    const activeBoat = (this.activeZone === 'city' && this.boatManager) ? this.boatManager.activeBoat : null;
    const activeVehicle = activeCar || activeBike || activeHeli || activePlane || activeBoat;
    const focusPos = activeVehicle ? activeVehicle.group.position : (this.hero ? this.hero.getPosition() : null);
    const inVehicleNow = Boolean(vehicleState && vehicleState.inVehicle);
    const m4ActiveNow = Boolean(onFootCombatZone && !inVehicleNow && this.isAimMode);
    if ((inVehicleNow || inVehicleBeforeTick) && this.isAimMode) this.isAimMode = false;

    if (m4ActiveNow !== shootingActive) {
      if (this.input) this.input.setFirstPersonControl(m4ActiveNow);
      this.camera.setFirstPersonMode(m4ActiveNow);
      if (this.hero && !inVehicleNow && this.activeZone === 'city') {
        this.hero.group.visible = !m4ActiveNow;
      }
    }
    this.camera.update(dt, this.hero, this.input, activeWorld, activeVehicle, useCameraHeading);

    if (this.mobileControls) {
      let interactLabel = '';
      let interactDimmed = false;
      if (doorPrompt) {
        interactLabel = this.activeZone === 'home'
          ? 'EXIT HOUSE'
          : (this.activeZone === 'basement' ? 'EXIT BASEMENT' : (doorPrompt.includes('Basement') ? 'ENTER BASEMENT' : (doorPrompt.includes('Enter') ? 'ENTER HOUSE' : '')));
      } else if (labPrompt && labPrompt.includes('<kbd>E</kbd>')) {
        interactLabel = 'DELIVER';
      } else if (inVehicleNow && vehicleState) {
        interactLabel = 'EXIT';
        const airVeh = activeHeli || activePlane;
        if (vehicleState.isAircraft && airVeh && airVeh.agl > 2.2) {
          interactDimmed = true;
        }
      } else if (vehicleState && vehicleState.promptLabel) {
        const isAirPrompt = Boolean(
          (this.helicopterManager && this.helicopterManager.nearestHeli) ||
          (this.planeManager && this.planeManager.nearestPlane)
        );
        const isBoatPrompt = Boolean(vehicleState.isBoat || (this.boatManager && this.boatManager.nearestBoat));
        const isBikePrompt = Boolean(vehicleState.isBike || (this.bikeManager && this.bikeManager.nearestBike));
        interactLabel = isAirPrompt ? 'FLY' : (isBoatPrompt ? 'SAIL' : (isBikePrompt ? 'RIDE' : 'DRIVE'));
      } else if (medPrompt) {
        interactLabel = 'HEAL';
      } else if (medBoxPrompt || foodPrompt) {
        interactLabel = 'COLLECT';
      } else if (residentNear) {
        interactLabel = 'TALK';
      }

      const canReload = Boolean(
        this.weaponSystem &&
        !this.weaponSystem.isReloading &&
        this.weaponSystem.magAmmo < 30 &&
        this.weaponSystem.reserveAmmo > 0
      );

      this.mobileControls.updateContext({
        isDead: this.isDead || this.isWon,
        isTransitioning: this.isTransitioning,
        zone: this.activeZone,
        inVehicle: inVehicleNow,
        isAircraft: Boolean(vehicleState && vehicleState.isAircraft),
        isAimMode: m4ActiveNow,
        canReload,
        interactLabel,
        interactDimmed
      });
    }

    // 4. Stream nearby corpses, Airport beacons, Island subzone HUD & Night Zombie AI
    if (this.activeZone === 'city' && focusPos) {
      if (this.airport) this.airport.update(dt, atmo.isNight);
      const islandZone = this.islandManager?.containsPoint(focusPos) || null;
      const expZone = this.cityExpansion?.containsPoint(focusPos) || null;
      const subZone = this.airport?.containsPoint(focusPos)
        ? 'airport'
        : (islandZone || expZone || 'city');
      if (this._hudCache.subZone !== subZone && this.ui.bottomStatus) {
        this._hudCache.subZone = subZone;
        this.ui.bottomStatus.innerHTML = subZone === 'airport'
          ? 'Z-Night Airport &bull; Runway, Terminal &amp; Helipad Zone'
          : (subZone === 'island'
            ? 'Sanctuary Island &bull; Safe Zone (No Zombies)'
            : (subZone === 'industrial'
              ? 'Industrial Harbor District &bull; Warehouses, Containers &amp; Coastal Beaches'
              : (subZone === 'lakeside'
                ? 'Lakeside Exterior &bull; Forested Shore, Ruins &amp; Cliff Trails'
                : (subZone === 'persian'
                  ? 'Persian Desert City &bull; Courtyard Alleys, Sand &amp; Seafront'
                  : (subZone === 'casa'
                    ? 'Casa Coastal Metropolis &bull; Downtown Skyline, Yards &amp; Beaches'
                    : 'Abandoned City &bull; Approach Any Car &amp; Press E to Drive')))));
      }
      if (this.corpseManager) this.corpseManager.update(focusPos);
    }

    if (this.heroineManager && this.hero) {
      const hCtx = this._heroineUpdateCtx;
      hCtx.hero = this.hero;
      hCtx.world = activeWorld;
      hCtx.activeZone = this.activeZone;
      hCtx.cameraYaw = this.camera ? this.camera.yaw : 0;
      hCtx.isAiming = m4ActiveNow;
      hCtx.activeVehicle = activeVehicle;
      hCtx.activeBike = activeBike;
      hCtx.helicopterManager = this.helicopterManager;
      hCtx.planeManager = this.planeManager;
      hCtx.bikeManager = this.bikeManager;
      hCtx.boatManager = this.boatManager;
      hCtx.isDead = this.isDead;
      this.heroineManager.update(dt, hCtx);
      if (
        !m4ActiveNow && !inVehicleNow && this.input?.consumeKeyPress('KeyF') &&
        this.heroineManager.canOfferDance(this.hero.getPosition(), this.activeZone, false, false, this.isDead)
      ) {
        this.heroineManager.toggleDance(this.hero.getPosition());
      }
    }

    if (this.activeZone === 'city' && focusPos) {
      if (this.zombieManager && !this.isDead && this.hero) {
        const lowAir =
          (activeHeli && activeHeli.agl < 2.2 ? activeHeli : null) ||
          (activePlane && activePlane.agl < 2.2 ? activePlane : null);
        const lowVehicle = activeCar || activeBike || lowAir;
        this.zombieManager.update(dt, {
          heroPos: this.hero.getPosition(),
          heroMoving: this.hero.isMoving,
          heroSprinting: this.hero.currentSpeed > 3.2,
          inVehicle: inVehicleNow,
          inBike: Boolean(activeBike),
          carPos: lowVehicle ? lowVehicle.group.position : null,
          carSpeed: lowVehicle ? (lowVehicle.speed || 0) : 0,
          carYaw: lowVehicle ? (lowVehicle.yaw || 0) : 0,
          carRadius: lowVehicle ? (lowVehicle.radius || 1.05) : 1.05,
          isNight: atmo.isNight,
          nightFactor: atmo.nightFactor,
          onAttackHero: (dmg) => this._damageHero(dmg)
        });
      }
      if (this.animalManager && !this.isDead && this.hero) {
        const aCtx = this._animalUpdateCtx;
        aCtx.hero = this.hero;
        aCtx.activeZone = this.activeZone;
        aCtx.isNight = Boolean(atmo.isNight);
        aCtx.activeVehicle = activeCar || (activeHeli?.agl < 2.2 ? activeHeli : null) || (activePlane?.agl < 2.2 ? activePlane : null) || activeBoat;
        aCtx.activeBike = activeBike;
        aCtx.onAttackHero = (dmg, predator) => this._damageHero(dmg, false, predator?.cfg?.deathTitle || 'MAULED IN THE WILD', 'predator');
        this.animalManager.update(dt, aCtx);
      }
    }

    const weaponZombieManager = this.activeZone === 'city'
      ? this.zombieManager
      : (this.activeZone === 'basement' ? this._basementWeaponTargets : null);
    const weaponAnimalManager = this.activeZone === 'city' ? this.animalManager : null;
    if (this.weaponSystem) {
      this.weaponSystem.setEquipped(m4ActiveNow);
      this.weaponSystem.update(dt, {
        hero: this.hero,
        world: activeWorld,
        zombieManager: weaponZombieManager,
        animalManager: weaponAnimalManager,
        firePressed: m4ActiveNow && fireNow,
        reloadPressed: m4ActiveNow && reloadNow,
        isNight: atmo.isNight,
        onHitFeedback: (fb) => this._onWeaponHit(fb)
      });
    }

    if (focusPos) this.lighting.update(focusPos);
    if (this.activeZone === 'city' && this.oceanSystem) {
      this.oceanSystem.update(dt, this.camera.instance.position, atmo);
    }

    // Subtle water-splash vignette only if camera eye dips beneath waves (Hero swims safely, never drowns)
    if (!this.isDead && this.activeZone === 'city' && this.oceanSystem?.mesh?.visible && this.camera) {
      const camPos = this.camera.instance.position;
      const camSubmerged = this.oceanSystem.getSubmersionDepth(camPos.x, camPos.y, camPos.z) > 0.04;
      if (this._hudCache.waterSubmerged !== camSubmerged) {
        this._hudCache.waterSubmerged = camSubmerged;
        this.ui.waterVignette?.classList.toggle('active', camSubmerged);
      }
    } else if (this._hudCache.waterSubmerged) {
      this._hudCache.waterSubmerged = false;
      this.ui.waterVignette?.classList.remove('active');
    }

    this.sceneManager.updateSkyPosition(this.camera.instance.position);

    // 5. Render 3D Scene
    this.renderer.render(this.sceneManager.getScene(), this.camera.instance);

    // 6. Update Debug UI stats, Health/Food/Weapon HUDs, Radar Minimap & World Clock
    if (this.mapSystem) {
      const entityYaw = activeVehicle
        ? (activeVehicle.yaw ?? activeVehicle.group.rotation.y)
        : (this.hero ? this.hero.facingYaw : 0);
      const activeSpeed = activeVehicle ? (activeVehicle.speed ?? 0) : (this.hero?.currentSpeed ?? 0);
      this.mapSystem.update({
        focusPos,
        cameraYaw: this.camera ? this.camera.yaw : 0,
        entityYaw,
        speed: activeSpeed,
        activeZone: this.activeZone,
        isDead: this.isDead
      });
    }
    if (atmo.dirty) this._updateTimeHUD(atmo);
    this._updateFoodHUD();
    this._updateHealthHUD();
    this._updateHeroineHUD(activeVehicle);
    this._updateMedicineBoxHUD();
    this._updateWeaponHUD(
      onFootCombatZone,
      m4ActiveNow,
      activeWorld,
      weaponZombieManager,
      weaponAnimalManager
    );
    this.updateStats(timestamp, vehicleState);
    if (this.input) this.input.endFrame();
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
      if (this.medicineManager) {
        this.medicineManager.clearAll();
      }
      msg = `DAWN (DAY ${state.dayCount}) // Fresh Food Scattered`;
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
        : (this.activeZone === 'home' || this.activeZone === 'basement' || this.activeZone === 'lab' ? 'SAFE' : 'RISK');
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

  _showSurvivalToast(html, isHeal = false, duration = 2200) {
    if (!this.ui.foodToast) return;
    this.ui.foodToast.classList.toggle('heal', isHeal);
    this.ui.foodToast.innerHTML = html;
    this.ui.foodToast.classList.remove('hidden');
    clearTimeout(this._foodToastTimer);
    this._foodToastTimer = setTimeout(() => {
      if (this.ui.foodToast) this.ui.foodToast.classList.add('hidden');
    }, duration);
  }

  _onAnimalHarvested(animal) {
    if (this.foodManager) {
      this.foodManager.food = this.foodManager.maxFood;
      this._updateFoodHUD();
    }
    if (this.weaponSystem && this.weaponSystem._audioCtx) {
      this.weaponSystem._playTone('sine', 440, 784, 0.14, 0.065);
    }
    const label = animal?.cfg?.label || 'Wild Animal';
    this._showSurvivalToast(`100% FOOD FULL &bull; Hunted ${label}`, false, 2400);
  }

  _onFoodCollected(detail) {
    if (!this.isDead && this.health < this.maxHealth) {
      this.health = Math.min(this.maxHealth, this.health + 5);
      this._updateHealthHUD();
    }
    if (this.weaponSystem) {
      this.weaponSystem.refillAmmo(30);
    }
    this._updateFoodHUD();
    const text = detail.storedRation
      ? `${detail.label} &bull; Packed Reserve Ration (+1)`
      : `+${detail.gained}% FOOD &bull; ${detail.label}`;
    this._showSurvivalToast(text, false, 2200);
  }

  _onMedicineCollected(detail) {
    if (!this.isDead && detail.healed > 0) {
      this.health = Math.min(this.maxHealth, this.health + detail.healed);
    }
    if (this.weaponSystem && this.weaponSystem._audioCtx) {
      this.weaponSystem._playTone('sine', 520, 880, 0.09, 0.06);
    }
    this._updateHealthHUD();
    const text = detail.storedMedkit
      ? `${detail.label} &bull; Packed Reserve Medkit (+1)`
      : `+${detail.healed}% HEALTH &bull; ${detail.label}`;
    this._showSurvivalToast(text, true, 2200);
  }

  _onMedicineBoxProgress(collectedCount, totalBoxes) {
    const complete = collectedCount >= totalBoxes;
    if (this.weaponSystem?._audioCtx) {
      this.weaponSystem._playTone('sine', 520, complete ? 980 : 820, 0.14, 0.065);
    }
    this._showSurvivalToast(
      complete ? `ALL ${totalBoxes} MEDICINE BOXES FOUND!` : `MEDICINE BOX ${collectedCount}/${totalBoxes} FOUND &bull; ${totalBoxes - collectedCount} LEFT`,
      false,
      complete ? 3200 : 2400
    );
    if (complete) {
      this._showHeroineDialogue('All 4 emergency medicine boxes found across the world! Stand by for the next mission.', 'MISSION COMPLETE');
    }
    this._updateMedicineBoxHUD();
  }

  _showHeroineDialogue(line, speaker = 'HEROINE') {
    if (!this.ui.heroineDialogue || !this.ui.heroineDialogueText) return;
    if (this.weaponSystem && this.weaponSystem._audioCtx) {
      this.weaponSystem._playTone('sine', 587, 880, 0.14, 0.055);
    }
    if (this.ui.heroineDialogueSpeaker) {
      this.ui.heroineDialogueSpeaker.textContent = speaker;
      this.ui.heroineDialogueSpeaker.style.color =
        speaker === 'ISLAND RESIDENT' || speaker === 'MISSION COMPLETE'
          ? '#34d399'
          : (speaker === 'MEDICINE MISSION' ? '#fbbf24' : '#fb7185');
    }
    this.ui.heroineDialogueText.textContent = `"${line}"`;
    this.ui.heroineDialogue.classList.remove('hidden');
    clearTimeout(this._dialogueTimer);
    this._dialogueTimer = setTimeout(() => {
      if (this.ui.heroineDialogue) this.ui.heroineDialogue.classList.add('hidden');
    }, 6000);
  }

  _damageHero(amount, allowInVehicle = false, deathTitle = 'YOU WERE OVERRUN', source = null) {
    if (
      this.isDead ||
      this.isWon ||
      this.activeZone === 'home' ||
      this.activeZone === 'lab' ||
      (this.activeZone === 'basement' && source !== 'spider' && source !== 'jail_zombie')
    ) return;
    if (
      !allowInVehicle &&
      ((this.carManager && this.carManager.activeCar) ||
        (this.helicopterManager && this.helicopterManager.activeHeli) ||
        (this.planeManager && this.planeManager.activePlane) ||
        (this.boatManager && this.boatManager.activeBoat))
    ) {
      return;
    }
    this.health = Math.max(0, this.health - amount);
    if (this.health > 0 && this.medicineManager) {
      this.medicineManager.tryAutoHealReserve(this.health, this.maxHealth);
    }
    this._updateHealthHUD();

    if (this.ui.damageVignette && !allowInVehicle) {
      this.ui.damageVignette.classList.add('active');
      clearTimeout(this._damageFlashTimer);
      this._damageFlashTimer = setTimeout(() => {
        if (this.ui.damageVignette) this.ui.damageVignette.classList.remove('active');
      }, 240);
    }

    if (this.health <= 0) {
      this.isDead = true;
      this._hudCache.waterSubmerged = false;
      this.ui.waterVignette?.classList.remove('active');
      this.ui.heroineDialogue?.classList.add('hidden');
      clearTimeout(this._dialogueTimer);
      if (this.zombieManager) this.zombieManager.deactivateAll();
      this.spiderMonsterManager?.deactivateAll();
      if (this.ui.gameoverKicker) {
        this.ui.gameoverKicker.textContent = 'SIGNAL LOST // SURVIVOR DOWN';
      }
      if (this.ui.gameoverTitle) {
        this.ui.gameoverTitle.textContent = deathTitle;
      }
      if (this.ui.gameoverStats && this.dayNight) {
        const d = this.dayNight.state.dayCount;
        this.ui.gameoverStats.textContent = `Survived ${d} ${d === 1 ? 'Day' : 'Days'} in Z-Night`;
      }
      if (this.ui.respawnBtn) {
        this.ui.respawnBtn.innerHTML = 'Respawn in Safe House <kbd>R</kbd>';
      }
      if (this.ui.gameoverOverlay) {
        this.ui.gameoverOverlay.classList.remove('victory', 'hidden');
      }
    }
  }

  _deliverCureAndUnlockJails() {
    if (this._cureDelivered || this.isDead) return;
    this._cureDelivered = true;
    this.undergroundLab?.ensureBasementCharactersLoaded().catch(() => {});
    this.undergroundLab?.openBasementJails();
    this.weaponSystem?._playTone?.('sine', 440, 660, 0.2, 0.06);
    this._updateMedicineBoxHUD();
    this._showHeroineDialogue(
      '4/4 Medicine Boxes dropped! Both girls are waiting in the Basement — 2 tough zombies are hunting you! Defeat them!',
      'JAILS UNLOCKED'
    );
  }

  _completePrisonMission() {
    if (this.prisonMissionDone || this.isDead) return;
    this.prisonMissionDone = true;
    if (this.heroineManager) this.heroineManager.state = 'FOLLOWING';
    this._updateHeroineHUD();
    this._updateMedicineBoxHUD();
    this.weaponSystem?._playTone?.('sine', 523, 1046, 0.25, 0.075);
    // Keep free-roam gameplay running seamlessly without Game Over / Restart lock
    this._showHeroineDialogue(
      'Both zombies defeated & both girls saved! Mission Complete — free roam continues!',
      'MISSION COMPLETE'
    );
    if (this.ui.bottomStatus && this.activeZone === 'basement') {
      this.ui.bottomStatus.innerHTML = 'Mission Complete &bull; Girls Rescued! Exit Basement to Continue Exploring';
    }
  }

  _triggerVictory() {
    if (this.isWon || this.isDead) return;
    this.isWon = true;
    this.isAimMode = false;
    if (this.heroineManager) {
      this.heroineManager.state = 'FOLLOWING';
    }
    this._updateHeroineHUD();
    this._updateMedicineBoxHUD();
    if (this.weaponSystem?._audioCtx) {
      this.weaponSystem._playTone('sine', 523, 1046, 0.25, 0.075);
    }
    this._showHeroineDialogue('All 4 medicine boxes delivered! The cure is ready and everyone is saved!', 'MISSION COMPLETE');
    if (this.ui.gameoverKicker) {
      this.ui.gameoverKicker.textContent = 'MISSION ACCOMPLISHED // HEROINE SAVED';
    }
    if (this.ui.gameoverTitle) {
      this.ui.gameoverTitle.textContent = 'YOU WON Z-NIGHT!';
    }
    if (this.ui.gameoverStats && this.dayNight) {
      const d = this.dayNight.state.dayCount;
      const kills = this.weaponSystem?.kills || 0;
      this.ui.gameoverStats.textContent = `Cure Synthesized • 4/4 Medicine Boxes • ${d} ${d === 1 ? 'Day' : 'Days'} • ${kills} Kills`;
    }
    if (this.ui.respawnBtn) {
      this.ui.respawnBtn.innerHTML = 'Play Again <kbd>R</kbd>';
    }
    if (this.ui.gameoverOverlay) {
      this.ui.gameoverOverlay.classList.add('victory');
      this.ui.gameoverOverlay.classList.remove('hidden');
    }
  }

  respawnPlayer() {
    if (!this.isDead && !this.isWon) return;
    this.isDead = false;
    this.isWon = false;
    this._cureDelivered = false;
    this.prisonMissionDone = false;
    this._jailKills = 0;
    this._jailHpLeft = 2100;
    this.undergroundLab?.resetBasementJails();
    this.health = this.maxHealth;
    if (this.foodManager) {
      this.foodManager.food = Math.max(this.foodManager.food, 65);
    }
    if (this.weaponSystem) {
      this.weaponSystem.resetForRespawn();
    }
    if (this.medicineManager) {
      this.medicineManager.resetForRespawn();
    }
    this.isAimMode = false;
    if (this.carManager && this.carManager.activeCar && this.hero) {
      this.carManager.exitActiveCar(this.hero, this.camera);
    }
    if (this.bikeManager && this.bikeManager.activeBike && this.hero) {
      this.bikeManager.exitActiveBike(this.hero, this.camera);
    }
    if (this.helicopterManager && this.helicopterManager.activeHeli && this.hero) {
      this.helicopterManager.exitActiveHelicopter(this.hero, this.camera, true);
    }
    if (this.planeManager && this.planeManager.activePlane && this.hero) {
      this.planeManager.exitActivePlane(this.hero, this.camera, true);
    }
    if (this.boatManager && this.boatManager.activeBoat && this.hero) {
      this.boatManager.exitActiveBoat(this.hero, this.camera, true);
    }
    if (this.ui.gameoverOverlay) {
      this.ui.gameoverOverlay.classList.add('hidden');
      this.ui.gameoverOverlay.classList.remove('victory');
    }
    this.heroineManager?.resetForNewRun(this.city?.getStreetSpawnPoint());
    this.medicineBoxMission?.randomizeBoxes();
    this.animalManager?.resetForNewRun();
    this._updateHealthHUD();
    this._updateFoodHUD();
    this._updateMedicineBoxHUD();
    this.transitionZone('home', { house: 'main' });
  }

  _onWeaponHit(fb) {
    if (this.ui.crosshair) {
      this.ui.crosshair.classList.add('recoil');
      clearTimeout(this._recoilUiTimer);
      this._recoilUiTimer = setTimeout(() => {
        if (this.ui.crosshair) this.ui.crosshair.classList.remove('recoil');
      }, 95);
    }
    if (fb?.hit && this.ui.hitmarker) {
      this.ui.hitmarker.className = `hitmarker ${(fb.killed || fb.headshot) ? 'kill' : ''}`.trim();
      clearTimeout(this._hitmarkerTimer);
      this._hitmarkerTimer = setTimeout(() => {
        if (this.ui.hitmarker) this.ui.hitmarker.classList.add('hidden');
      }, 140);

      if (this.camera?.addShake && (fb.headshot || fb.killed)) {
        this.camera.addShake(fb.killed ? 0.015 : 0.011);
      }
      if (this.ui.hitCallout && (fb.headshot || fb.killed)) {
        this.ui.hitCallout.textContent = fb.headshot && fb.killed
          ? 'HEADSHOT KILL'
          : (fb.headshot ? 'HEADSHOT' : 'ELIMINATED');
        this.ui.hitCallout.className = `hit-callout ${fb.killed ? 'kill' : ''}`.trim();
        clearTimeout(this._calloutTimer);
        this._calloutTimer = setTimeout(() => {
          if (this.ui.hitCallout) this.ui.hitCallout.classList.add('hidden');
        }, 650);
      }
    }
  }

  _updateWeaponHUD(onFootCombatZone, shootingActive, world, zombieManager, animalManager) {
    if (this.ui.crosshair) {
      if (this._hudCache.crosshairVisible !== shootingActive) {
        this._hudCache.crosshairVisible = shootingActive;
        this.ui.crosshair.classList.toggle('hidden', !shootingActive);
      }
      const nextOnTarget = Boolean(
        shootingActive &&
        this.weaponSystem &&
        this.weaponSystem.getHoverTarget(world, zombieManager, false, animalManager)
      );
      if (this._hudCache.crosshairOnTarget !== nextOnTarget) {
        this._hudCache.crosshairOnTarget = nextOnTarget;
        this.ui.crosshair.classList.toggle('on-target', nextOnTarget);
      }
    }
    if (!this.ui.weaponHud || !this.weaponSystem) return;
    if (this._hudCache.weaponHudVisible !== onFootCombatZone) {
      this._hudCache.weaponHudVisible = onFootCombatZone;
      this.ui.weaponHud.classList.toggle('hidden', !onFootCombatZone);
    }
    if (!onFootCombatZone) return;

    const { magAmmo, reserveAmmo, kills, isReloading, reloadTimer } = this.weaponSystem;
    if (this._hudCache.ammoMag !== magAmmo && this.ui.ammoMag) {
      this._hudCache.ammoMag = magAmmo;
      this.ui.ammoMag.textContent = String(magAmmo);
      this.ui.ammoMag.classList.toggle('low', magAmmo <= 6);
    }
    if (this._hudCache.ammoReserve !== reserveAmmo && this.ui.ammoReserve) {
      this._hudCache.ammoReserve = reserveAmmo;
      this.ui.ammoReserve.textContent = String(reserveAmmo);
    }
    if (this._hudCache.kills !== kills && this.ui.killsBadge) {
      this._hudCache.kills = kills;
      this.ui.killsBadge.textContent = `${kills} ${kills === 1 ? 'KILL' : 'KILLS'}`;
    }
    if (this.ui.reloadTrack && this.ui.reloadBar) {
      if (isReloading) {
        if (!this._hudCache.reloading) this.ui.reloadTrack.classList.remove('hidden');
        const pct = Math.min(100, Math.max(0, Math.round((1 - reloadTimer / 1.45) * 100)));
        if (this._hudCache.reloadPct !== pct) {
          this._hudCache.reloadPct = pct;
          this.ui.reloadBar.style.width = `${pct}%`;
        }
      } else if (this._hudCache.reloading) {
        this.ui.reloadTrack.classList.add('hidden');
        this._hudCache.reloadPct = -1;
      }
      this._hudCache.reloading = isReloading;
    }
  }

  _updateHealthHUD() {
    const pct = Math.round(this.health);
    if (this._hudCache.health !== pct) {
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

    const medkits = this.medicineManager ? this.medicineManager.medkits : 0;
    if (this._hudCache.medkits !== medkits && this.ui.medkitsBadge) {
      this._hudCache.medkits = medkits;
      if (medkits > 0) {
        this.ui.medkitsBadge.textContent = `MED +${medkits}`;
        this.ui.medkitsBadge.classList.remove('hidden');
      } else {
        this.ui.medkitsBadge.classList.add('hidden');
      }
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

  _updateHeroineHUD(activeVehicle = null) {
    if (!this.heroineManager || !this.ui.heroineHud) return;
    const isLostInHome = (this.activeZone === 'home' || this.activeZone === 'basement' || this.activeZone === 'lab') && this.heroineManager.state === 'LOST';
    if (this.ui.heroineDanceBtn) {
      const canDance = this.heroineManager.canOfferDance(this.hero?.getPosition(), this.activeZone, Boolean(activeVehicle), this.isAimMode, this.isDead);
      const nextDanceState = !canDance ? 'hidden' : (this.heroineManager.isDancing ? 'dancing' : 'ready');
      if (this._hudCache.heroineDanceState !== nextDanceState) {
        this._hudCache.heroineDanceState = nextDanceState;
        this.ui.heroineDanceBtn.classList.toggle('hidden', nextDanceState === 'hidden');
        this.ui.heroineDanceBtn.classList.toggle('dancing', nextDanceState === 'dancing');
        if (nextDanceState !== 'hidden') {
          this.ui.heroineDanceBtn.innerHTML = nextDanceState === 'dancing' ? '&#9724; Stop Dance' : '&#128131; Dance';
        }
      }
    }
    const shouldShow = !this.isDead && !isLostInHome;
    if (this._hudCache.heroineVisible !== shouldShow) {
      this._hudCache.heroineVisible = shouldShow;
      this.ui.heroineHud.classList.toggle('hidden', !shouldShow);
    }
    if (!shouldShow) return;

    const info = this.heroineManager.getHudStatus(this.hero, this.camera ? this.camera.yaw : 0, activeVehicle);
    if (this._hudCache.heroineState !== info.state) {
      this._hudCache.heroineState = info.state;
      this.ui.heroineHud.dataset.state = info.state;
    }

    const labelText = info.state === 'LOST' ? 'FIND HEROINE' : 'HEROINE';
    if (this._hudCache.heroineLabel !== labelText && this.ui.heroineLabel) {
      this._hudCache.heroineLabel = labelText;
      this.ui.heroineLabel.textContent = labelText;
    }

    const distText = info.state === 'FOLLOWING' && (info.inVehicle || info.distanceM <= 4)
      ? 'WITH YOU'
      : `${info.distanceM}m`;
    if (this._hudCache.heroineDist !== distText && this.ui.heroineDist) {
      this._hudCache.heroineDist = distText;
      this.ui.heroineDist.textContent = distText;
    }

    if (this.ui.heroineArrow) {
      const showArrow = info.state === 'LOST' || (!info.inVehicle && info.distanceM > 4);
      if (this._hudCache.heroineArrowVisible !== showArrow) {
        this._hudCache.heroineArrowVisible = showArrow;
        this.ui.heroineArrow.style.display = showArrow ? 'inline-block' : 'none';
      }
      if (showArrow) {
        const deg = Math.round((info.angleRad * 180) / Math.PI);
        if (Math.abs(deg - this._hudCache.heroineAngle) >= 2) {
          this._hudCache.heroineAngle = deg;
          this.ui.heroineArrow.style.transform = `rotate(${deg}deg)`;
        }
      }
    }
  }

  _updateMedicineBoxHUD() {
    if (!this.medicineBoxMission || !this.ui.medboxHud) return;
    const show = !this.isDead;
    if (this._hudCache.medboxVisible !== show) {
      this._hudCache.medboxVisible = show;
      this.ui.medboxHud.classList.toggle('hidden', !show);
    }
    if (!show) return;

    const count = this.medicineBoxMission.collectedCount;
    const total = this.medicineBoxMission.totalBoxes;
    const state = (count >= total || this.prisonMissionDone) ? 'COMPLETE' : 'SEARCHING';
    if (this._hudCache.medboxState !== state) {
      this._hudCache.medboxState = state;
      this.ui.medboxHud.dataset.state = state;
    }
    const label = this.prisonMissionDone
      ? 'MISSION COMPLETE ✓'
      : (this._cureDelivered ? `BOSSES ${this._jailKills}/${this._jailTotal} • ${this._jailHpLeft} HP` : `MED BOXES ${count}/${total}`);
    if (this._hudCache.medboxLabel !== label && this.ui.medboxLabel) {
      this._hudCache.medboxLabel = label;
      this.ui.medboxLabel.textContent = label;
    }
  }

  _updatePromptHUD(vehicleState, doorPrompt, foodPrompt = '') {
    if (this.ui.recoverRoadBtn) {
      const inNonRoadCraft = Boolean(
        this.activeZone === 'city' &&
        (this.helicopterManager?.activeHeli || this.planeManager?.activePlane || this.boatManager?.activeBoat)
      );
      const showRecover = !this.isDead && !this.isWon && !this.isTransitioning && !inNonRoadCraft;
      if (this._hudCache.recoverVisible !== showRecover) {
        this._hudCache.recoverVisible = showRecover;
        this.ui.recoverRoadBtn.classList.toggle('hidden', !showRecover);
      }
    }
    if (!this.ui.vehiclePrompt || !this.ui.vehiclePromptText) return;

    let nextPrompt = '';
    const isMobile = MobileControls.isMobileScreen();

    if (doorPrompt) {
      nextPrompt = isMobile ? doorPrompt.replace('<kbd>E</kbd>', 'Tap') : doorPrompt;
    } else if (vehicleState && vehicleState.customPrompt) {
      if (isMobile) {
        const raw = vehicleState.customPrompt;
        if (vehicleState.inVehicle) {
          if (raw.includes('Spooling Rotors') || raw.includes('Runway Roll') || raw.includes('Descend closer') || raw.includes('slow down')) {
            nextPrompt = raw
              .replace(/<kbd>W<\/kbd>/g, '<strong>GAS</strong>')
              .replace(/<kbd>S<\/kbd>/g, '<strong>BRAKE</strong>')
              .replace(/<kbd>Space<\/kbd>/g, '<strong>CLIMB</strong>')
              .replace(/<kbd>Shift<\/kbd>\/<kbd>C<\/kbd>|<kbd>Shift<\/kbd>/g, '<strong>DOWN</strong>')
              .replace(/&bull;\s*<kbd>E<\/kbd>\s*Exit/g, '');
          } else {
            const altPart = vehicleState.isAircraft ? ` &bull; Alt ${vehicleState.altitudeM ?? 0}m` : '';
            nextPrompt = `${vehicleState.vehicleLabel} &bull; ${vehicleState.speedKmh} km/h${altPart}`;
          }
        } else {
          nextPrompt = raw.replace('<kbd>E</kbd>', 'Tap');
        }
      } else {
        nextPrompt = vehicleState.customPrompt;
      }
    } else if (vehicleState && vehicleState.inVehicle) {
      nextPrompt = isMobile
        ? `${vehicleState.vehicleLabel} &bull; ${vehicleState.speedKmh} km/h`
        : `${vehicleState.vehicleLabel} &bull; ${vehicleState.speedKmh} km/h &bull; <kbd>E</kbd> Exit`;
    } else if (vehicleState && vehicleState.promptLabel) {
      const actionWord = vehicleState.isBike ? 'Ride' : 'Drive';
      nextPrompt = isMobile
        ? `Tap <strong>${vehicleState.isBike ? 'RIDE' : 'DRIVE'}</strong> ${vehicleState.promptLabel}`
        : `<kbd>E</kbd> ${actionWord} ${vehicleState.promptLabel}`;
    } else if (foodPrompt) {
      nextPrompt = isMobile ? foodPrompt.replace('<kbd>E</kbd>', 'Tap') : foodPrompt;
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
        ? (vehicleState.isAircraft ? 'FLY' : (vehicleState.isBoat ? 'SAIL' : (vehicleState.isBike ? 'RIDE' : 'DRIVE')))
        : (this.hero.isSwimming ? 'SWIM' : (!this.hero.isMoving ? 'IDLE' : (this.hero.currentSpeed > 3.3 ? 'SPRINT' : 'RUN')));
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
    const vp = MobileControls.syncLandscapeOrientation();

    if (this.camera) this.camera.resize(vp.width, vp.height);
    if (this.renderer) this.renderer.resize(vp.width, vp.height);
  }

  onPointerPrewarm() {
    if (this.weaponSystem && !this.weaponSystem._audioCtx) {
      this.weaponSystem.prewarmAudio();
    }
    if (!this._triedOrientationLock && MobileControls.isMobileScreen()) {
      this._triedOrientationLock = true;
      window.screen?.orientation?.lock?.('landscape')?.catch?.(() => { });
    }
  }

  /**
   * Handle keyboard shortcuts.
   * @param {KeyboardEvent} event
   */
  onKeyDown(event) {
    if (this.weaponSystem && !this.weaponSystem._audioCtx) {
      this.weaponSystem.prewarmAudio();
    }
    // [H] Toggle Debug Panel (kept separate so [F] stays dedicated to shooting)
    if (event.code === 'KeyH') {
      if (this.ui.debugPanel) {
        this.ui.debugPanel.classList.toggle('hidden');
      }
    }
    // [M] Toggle Interactive World Map & Waypoint Marker UI
    if (event.code === 'KeyM' && !this.isDead && !this.isWon) {
      this.mapSystem?.toggle();
    }
    if (event.code === 'Escape' && this.mapSystem?.isOpen) {
      event.preventDefault();
      this.mapSystem.close();
    }
    if (event.code === 'KeyC' && this.mapSystem?.isOpen) {
      this.mapSystem.clearWaypoint();
    }
    // [R] Respawn or Play Again on Game Over / Victory
    if (event.code === 'KeyR' && (this.isDead || this.isWon)) {
      this.respawnPlayer();
    }
    // [G] Instant Reload / Unstuck back onto nearest open road
    if (event.code === 'KeyG' && !this.isDead && !this.isWon && !this.isTransitioning && !this.mapSystem?.isOpen) {
      this.recoverToOpenRoad();
    }
  }

  /**
   * Relocate active car/bike (or Hero on foot) cleanly onto nearest clear open road.
   */
  recoverToOpenRoad() {
    if (!this.hero || this.isDead || this.isWon || this.isTransitioning) return false;

    if (this.activeZone !== 'city') {
      const sp = (this.activeZone === 'home' ? (this.activeHome || this.safeHouse) : (this.undergroundLab || this.safeHouse))?.spawnPoint;
      if (!sp) return false;
      this.hero.isJumping = false;
      this.hero.verticalVelocity = 0;
      this.hero.currentSpeed = 0;
      this.hero.group.position.set(sp.x, sp.y ?? 0, sp.z);
      this.camera?.snapTo(this.hero.group.position, this.hero.facingYaw);
      this._showSurvivalToast('RELOADED TO SAFE ENTRANCE', true, 1800);
      return true;
    }

    const activeCar = this.carManager?.activeCar || null;
    const activeBike = this.bikeManager?.activeBike || null;
    const targetVeh = activeCar || activeBike;
    if (!targetVeh && (this.helicopterManager?.activeHeli || this.planeManager?.activePlane || this.boatManager?.activeBoat)) {
      return false;
    }

    const refPos = targetVeh ? targetVeh.group.position : this.hero.getPosition();
    const clearRadius = activeCar ? Math.max(1.25, activeCar.radius + 0.35) : (activeBike ? 1.05 : 0.78);
    const road = this.city.findNearestOpenRoad(
      refPos.x, refPos.y, refPos.z, clearRadius, this.oceanSystem,
      (tx, ty, tz) => {
        if (!this.carManager) return true;
        this.hero._pushDelta.set(tx, ty, tz);
        this.city._pushDelta.set(0, 0, 0);
        this.carManager.resolveCarCollisions(this.hero._pushDelta, clearRadius * 0.75, activeCar, this.city._pushDelta);
        return this.city._pushDelta.x * this.city._pushDelta.x + this.city._pushDelta.z * this.city._pushDelta.z <= 0.01;
      }
    );

    if (targetVeh) {
      targetVeh.speed = 0;
      targetVeh.steerAngle = 0;
      targetVeh.pitchAngle = 0;
      targetVeh.pitchVel = 0;
      targetVeh.inWater = false;
      targetVeh.group.position.set(road.x, road.y + (activeCar ? 0.03 : 0.02), road.z);
      if (activeCar) {
        activeCar.rollAngle = 0;
        activeCar.rollVel = 0;
        this.carManager._updateCarGridCell(activeCar);
        this.carManager._alignCarToSlope(activeCar, 1, road.y, road.y);
      } else {
        activeBike.leanAngle = -0.085;
        activeBike.leanVel = 0;
        activeBike.bounceY = 0;
        activeBike.bounceVel = 0;
        this.bikeManager._alignToSlope(activeBike, 1, road.y, road.y);
      }
      this.camera?.snapTo(targetVeh.group.position, targetVeh.yaw);
    } else {
      this.hero.isJumping = false;
      this.hero.verticalVelocity = 0;
      this.hero.currentSpeed = 0;
      this.hero.isInWater = false;
      this.hero.isSwimming = false;
      this.hero.group.position.set(road.x, road.y + 0.02, road.z);
      if (this.heroineManager?.state === 'FOLLOWING' && !this.heroineManager._inVehicleAttached) {
        this.heroineManager._placeNearHero(this.city, this.hero.group.position, this.hero.facingYaw, true);
      }
      this.camera?.snapTo(this.hero.group.position, this.hero.facingYaw);
    }

    this._showSurvivalToast('RETURNED TO ROAD SURFACE', true, 1600);
    return true;
  }

  /**
   * Stop loop and release all resources.
   */
  dispose() {
    this.isRunning = false;
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }

    clearTimeout(this._damageFlashTimer);
    clearTimeout(this._hitmarkerTimer);
    clearTimeout(this._recoilUiTimer);
    clearTimeout(this._calloutTimer);
    clearTimeout(this._phaseBannerTimer);
    clearTimeout(this._foodToastTimer);
    clearTimeout(this._dialogueTimer);

    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('orientationchange', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('pointerdown', this.onPointerPrewarm);

    if (this.mobileControls) this.mobileControls.dispose();
    if (this.mapSystem) this.mapSystem.dispose();

    if (this.hero) this.hero.dispose();
    if (this.heroineManager) this.heroineManager.dispose();
    if (this.weaponSystem) this.weaponSystem.dispose();
    if (this.zombieManager) this.zombieManager.dispose();
    if (this.animalManager) this.animalManager.dispose();
    if (this.corpseManager) this.corpseManager.dispose();
    if (this.foodManager) this.foodManager.dispose();
    if (this.medicineManager) this.medicineManager.dispose();
    if (this.carManager) this.carManager.dispose();
    if (this.bikeManager) this.bikeManager.dispose();
    if (this.helicopterManager) this.helicopterManager.dispose();
    if (this.planeManager) this.planeManager.dispose();
    if (this.boatManager) this.boatManager.dispose();
    if (this.safeHouse) this.safeHouse.dispose();
    if (this.casaSafeHouse) this.casaSafeHouse.dispose();
    if (this.islandManager) this.islandManager.dispose();
    if (this.cityExpansion) this.cityExpansion.dispose();
    if (this.airport) this.airport.dispose();
    if (this.oceanSystem) this.oceanSystem.dispose();
    if (this.city) this.city.dispose();
    if (this.lighting) this.lighting.dispose();
    if (this.input) this.input.dispose();
    if (this.camera) this.camera.dispose();
    if (this.sceneManager) this.sceneManager.dispose();
    if (this.renderer) this.renderer.dispose();
    if (this.assetLoader) this.assetLoader.dispose();
  }
}
