import * as THREE from 'three';

/**
 * DayNightCycle
 * Continuous automatic 24-hour environmental cycle:
 * Dawn (Subah) -> Morning (Din) -> Afternoon (Dopahar) -> Evening Sunset (Shaam) -> Moonlit Night (Raat) -> Dawn.
 *
 * Zero per-frame heap allocations. Exposes zombie-readiness telemetry (`isNight`, `nightFactor`,
 * `dayCount`, `phase`, `onPhaseChange`, `onNightChange`) so Night Zombie spawners & AI plug in cleanly.
 */

const PHASE_LABELS = Object.freeze({
  DAWN: 'Dawn',
  MORNING: 'Morning',
  AFTERNOON: 'Afternoon',
  EVENING: 'Evening',
  NIGHT: 'Night'
});

/**
 * Normalized 24h atmosphere stops (t in [0, 1], where 0.25 = 06:00, 0.5 = 12:00, 0.75 = 18:00).
 * Last stop (t = 1.0) matches first stop (t = 0.0) for seamless midnight wrap-around.
 */
const ATMOSPHERE_STOPS = [
  {
    t: 0.0, // 00:00 Midnight
    skyTop: 0x060b16,
    skyMid: 0x0d192e,
    skyHorizon: 0x16243a,
    sunGlow: 0x6280b8,
    fogColor: 0x101929,
    fogDensity: 0.0054,
    lightColor: 0x9ab8ff,
    lightIntensity: 0.62,
    hemiSky: 0x2a4068,
    hemiGround: 0x171b24,
    hemiIntensity: 0.52,
    ambientColor: 0x2c3c5c,
    ambientIntensity: 0.42,
    envIntensity: 0.28,
    exposure: 0.96,
    nightFactor: 1.0,
    starVisibility: 1.0,
    horizonWarmth: 0.0
  },
  {
    t: 0.195, // 04:40 Pre-Dawn
    skyTop: 0x091122,
    skyMid: 0x16233d,
    skyHorizon: 0x29334d,
    sunGlow: 0x99706a,
    fogColor: 0x1a2234,
    fogDensity: 0.0052,
    lightColor: 0xa4bce8,
    lightIntensity: 0.64,
    hemiSky: 0x354b75,
    hemiGround: 0x1e2029,
    hemiIntensity: 0.55,
    ambientColor: 0x32405e,
    ambientIntensity: 0.44,
    envIntensity: 0.30,
    exposure: 0.97,
    nightFactor: 0.92,
    starVisibility: 0.82,
    horizonWarmth: 0.15
  },
  {
    t: 0.255, // 06:07 Sunrise / Dawn
    skyTop: 0x3a5884,
    skyMid: 0x9d7f8f,
    skyHorizon: 0xe8a16f,
    sunGlow: 0xffc07a,
    fogColor: 0xd2ac90,
    fogDensity: 0.0044,
    lightColor: 0xffc482,
    lightIntensity: 1.28,
    hemiSky: 0xd0b8b8,
    hemiGround: 0x70635a,
    hemiIntensity: 0.92,
    ambientColor: 0xd4b6a4,
    ambientIntensity: 0.55,
    envIntensity: 0.62,
    exposure: 1.01,
    nightFactor: 0.20,
    starVisibility: 0.06,
    horizonWarmth: 0.92
  },
  {
    t: 0.333, // 08:00 Crisp Morning
    skyTop: 0x5284b5,
    skyMid: 0x9ec1de,
    skyHorizon: 0xdce0d8,
    sunGlow: 0xfff0cf,
    fogColor: 0xd4dde2,
    fogDensity: 0.0038,
    lightColor: 0xfff1da,
    lightIntensity: 1.98,
    hemiSky: 0xd9e8f5,
    hemiGround: 0x948c82,
    hemiIntensity: 1.26,
    ambientColor: 0xe4edf5,
    ambientIntensity: 0.70,
    envIntensity: 0.86,
    exposure: 1.05,
    nightFactor: 0.0,
    starVisibility: 0.0,
    horizonWarmth: 0.15
  },
  {
    t: 0.52, // 12:28 Bright Afternoon (Dopahar)
    skyTop: 0x3b76ba,
    skyMid: 0x8fbce4,
    skyHorizon: 0xd8e2e8,
    sunGlow: 0xfff8e8,
    fogColor: 0xd3dce4,
    fogDensity: 0.0034,
    lightColor: 0xfff7ea,
    lightIntensity: 2.22,
    hemiSky: 0xe2effa,
    hemiGround: 0x9d9488,
    hemiIntensity: 1.38,
    ambientColor: 0xeaf1f8,
    ambientIntensity: 0.76,
    envIntensity: 0.92,
    exposure: 1.06,
    nightFactor: 0.0,
    starVisibility: 0.0,
    horizonWarmth: 0.0
  },
  {
    t: 0.685, // 16:26 Late Afternoon
    skyTop: 0x4b77a8,
    skyMid: 0xa2b9cf,
    skyHorizon: 0xded2c0,
    sunGlow: 0xffe4b8,
    fogColor: 0xd6cfc2,
    fogDensity: 0.0038,
    lightColor: 0xffe6bf,
    lightIntensity: 1.92,
    hemiSky: 0xd7e3ef,
    hemiGround: 0x8e8378,
    hemiIntensity: 1.22,
    ambientColor: 0xdfd9d0,
    ambientIntensity: 0.68,
    envIntensity: 0.84,
    exposure: 1.05,
    nightFactor: 0.02,
    starVisibility: 0.0,
    horizonWarmth: 0.25
  },
  {
    t: 0.762, // 18:17 Golden Sunset (Shaam)
    skyTop: 0x253760,
    skyMid: 0x845266,
    skyHorizon: 0xe67945,
    sunGlow: 0xff8d4a,
    fogColor: 0xb07563,
    fogDensity: 0.0046,
    lightColor: 0xff9a52,
    lightIntensity: 1.40,
    hemiSky: 0xc28a86,
    hemiGround: 0x5c4a46,
    hemiIntensity: 0.88,
    ambientColor: 0xba8b7d,
    ambientIntensity: 0.54,
    envIntensity: 0.54,
    exposure: 1.00,
    nightFactor: 0.38,
    starVisibility: 0.22,
    horizonWarmth: 1.0
  },
  {
    t: 0.818, // 19:38 Nightfall Dusk
    skyTop: 0x0b1428,
    skyMid: 0x1a2644,
    skyHorizon: 0x2c334a,
    sunGlow: 0x8ba8ea,
    fogColor: 0x172033,
    fogDensity: 0.0052,
    lightColor: 0x92aef7,
    lightIntensity: 0.68,
    hemiSky: 0x324670,
    hemiGround: 0x1a1e28,
    hemiIntensity: 0.58,
    ambientColor: 0x31405e,
    ambientIntensity: 0.45,
    envIntensity: 0.30,
    exposure: 0.96,
    nightFactor: 0.88,
    starVisibility: 0.82,
    horizonWarmth: 0.14
  },
  {
    t: 0.875, // 21:00 Deep Night (Raat)
    skyTop: 0x060b16,
    skyMid: 0x0d192e,
    skyHorizon: 0x16243a,
    sunGlow: 0x6280b8,
    fogColor: 0x101929,
    fogDensity: 0.0054,
    lightColor: 0x9ab8ff,
    lightIntensity: 0.62,
    hemiSky: 0x2a4068,
    hemiGround: 0x171b24,
    hemiIntensity: 0.52,
    ambientColor: 0x2c3c5c,
    ambientIntensity: 0.42,
    envIntensity: 0.28,
    exposure: 0.96,
    nightFactor: 1.0,
    starVisibility: 1.0,
    horizonWarmth: 0.0
  },
  {
    t: 1.0, // 24:00 Midnight wrap
    skyTop: 0x060b16,
    skyMid: 0x0d192e,
    skyHorizon: 0x16243a,
    sunGlow: 0x6280b8,
    fogColor: 0x101929,
    fogDensity: 0.0054,
    lightColor: 0x9ab8ff,
    lightIntensity: 0.62,
    hemiSky: 0x2a4068,
    hemiGround: 0x171b24,
    hemiIntensity: 0.52,
    ambientColor: 0x2c3c5c,
    ambientIntensity: 0.42,
    envIntensity: 0.28,
    exposure: 0.96,
    nightFactor: 1.0,
    starVisibility: 1.0,
    horizonWarmth: 0.0
  }
];

export class DayNightCycle {
  /**
   * @param {object} [options]
   * @param {number} [options.cycleDurationSeconds=240] Full 24h cycle length in real seconds (default: 4 min)
   * @param {number} [options.startHour=8.0] Initial game hour in [0, 24)
   */
  constructor(options = {}) {
    this.cycleDurationSeconds = options.cycleDurationSeconds ?? 240;
    this.timeOfDay = ((options.startHour ?? 8.0) % 24) / 24;
    if (this.timeOfDay < 0) this.timeOfDay += 1;

    this.dayCount = 1;
    this.speedMultiplier = 1.0;
    this.paused = false;

    // Pre-convert hex stops to THREE.Color once (zero per-frame allocations)
    this._stops = ATMOSPHERE_STOPS.map((s) => ({
      t: s.t,
      skyTop: new THREE.Color(s.skyTop),
      skyMid: new THREE.Color(s.skyMid),
      skyHorizon: new THREE.Color(s.skyHorizon),
      sunGlow: new THREE.Color(s.sunGlow),
      fogColor: new THREE.Color(s.fogColor),
      fogDensity: s.fogDensity,
      lightColor: new THREE.Color(s.lightColor),
      lightIntensity: s.lightIntensity,
      hemiSky: new THREE.Color(s.hemiSky),
      hemiGround: new THREE.Color(s.hemiGround),
      hemiIntensity: s.hemiIntensity,
      ambientColor: new THREE.Color(s.ambientColor),
      ambientIntensity: s.ambientIntensity,
      envIntensity: s.envIntensity,
      exposure: s.exposure,
      nightFactor: s.nightFactor,
      starVisibility: s.starVisibility,
      horizonWarmth: s.horizonWarmth
    }));

    // Reusable atmosphere output struct mutated in-place each frame
    this.state = {
      timeOfDay: this.timeOfDay,
      hour: 8,
      minute: 0,
      clockText: '08:00',
      dayCount: 1,
      phase: 'MORNING',
      phaseLabel: PHASE_LABELS.MORNING,
      isNight: false,
      nightFactor: 0,
      starVisibility: 0,
      horizonWarmth: 0,
      fogDensity: 0.0038,
      lightIntensity: 1.98,
      hemiIntensity: 1.26,
      ambientIntensity: 0.70,
      envIntensity: 0.86,
      exposure: 1.05,
      skyTop: new THREE.Color(),
      skyMid: new THREE.Color(),
      skyHorizon: new THREE.Color(),
      sunGlow: new THREE.Color(),
      fogColor: new THREE.Color(),
      lightColor: new THREE.Color(),
      hemiSky: new THREE.Color(),
      hemiGround: new THREE.Color(),
      ambientColor: new THREE.Color(),
      sunDir: new THREE.Vector3(),
      moonDir: new THREE.Vector3(),
      shadowLightDir: new THREE.Vector3()
    };

    // Subscribers for gameplay systems (e.g., future Night Zombie spawners)
    this._phaseListeners = new Set();
    this._nightListeners = new Set();

    this._lastPhase = null;
    this._lastIsNight = null;

    this._evaluateState(false);
  }

  /**
   * Advance clock automatically and recompute lighting/sky state.
   * @param {number} dt Delta seconds
   * @returns {object} Current atmosphere & time telemetry state
   */
  update(dt) {
    if (!this.paused && this.cycleDurationSeconds > 0 && dt > 0) {
      const nextTime = this.timeOfDay + (dt * this.speedMultiplier) / this.cycleDurationSeconds;
      if (nextTime >= 1.0) {
        this.dayCount += Math.floor(nextTime);
        this.timeOfDay = nextTime % 1.0;
      } else {
        this.timeOfDay = nextTime;
      }
    }

    this._evaluateState(true);
    return this.state;
  }

  /**
   * Jump directly to a specific hour [0..24), useful for testing or resting/sleeping in SafeHouse later.
   * @param {number} hour
   */
  setHour(hour) {
    const normalized = ((hour % 24) + 24) % 24;
    this.timeOfDay = normalized / 24;
    this._evaluateState(true);
    return this.state;
  }

  /**
   * Jump to a named phase shortcut ('DAWN', 'MORNING', 'AFTERNOON', 'EVENING', 'NIGHT').
   * @param {'DAWN'|'MORNING'|'AFTERNOON'|'EVENING'|'NIGHT'} phase
   */
  setPhase(phase) {
    const hourMap = {
      DAWN: 6.15,
      MORNING: 8.5,
      AFTERNOON: 13.0,
      EVENING: 18.25,
      NIGHT: 22.0
    };
    return this.setHour(hourMap[phase] ?? 8.0);
  }

  setSpeedMultiplier(multiplier) {
    this.speedMultiplier = Math.max(0, multiplier);
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  /**
   * Subscribe to phase transitions (e.g. EVENING -> NIGHT -> DAWN).
   * Callback receives `(newPhase, prevPhase, state)`.
   */
  onPhaseChange(cb) {
    if (typeof cb === 'function') this._phaseListeners.add(cb);
    return () => this._phaseListeners.delete(cb);
  }

  /**
   * Subscribe specifically to nightfall / sunrise toggles for Zombie spawning/despawning.
   * Callback receives `(isNight, state)`.
   */
  onNightChange(cb) {
    if (typeof cb === 'function') this._nightListeners.add(cb);
    return () => this._nightListeners.delete(cb);
  }

  /**
   * Snapshot helper tailored for future Zombie AI & spawner systems.
   * @param {'home'|'city'} activeZone
   */
  getZombieThreatState(activeZone = 'city') {
    const s = this.state;
    const isNight = s.isNight;
    return {
      isNight,
      nightFactor: s.nightFactor,
      dayCount: s.dayCount,
      phase: s.phase,
      hour: s.hour + s.minute / 60,
      inSafeSanctuary: activeZone === 'home',
      zombiesActiveZone: isNight && activeZone === 'city',
      suggestedSpawnDensity: isNight ? Math.min(1, s.nightFactor * (0.85 + s.dayCount * 0.1)) : 0
    };
  }

  _computePhase(decimalHour) {
    if (decimalHour >= 5.0 && decimalHour < 7.5) return 'DAWN';
    if (decimalHour >= 7.5 && decimalHour < 11.5) return 'MORNING';
    if (decimalHour >= 11.5 && decimalHour < 16.5) return 'AFTERNOON';
    if (decimalHour >= 16.5 && decimalHour < 19.5) return 'EVENING';
    return 'NIGHT';
  }

  _evaluateState(emitEvents) {
    const t = this.timeOfDay;
    const totalMinutes = Math.floor(t * 24 * 60) % (24 * 60);
    const hour = Math.floor(totalMinutes / 60);
    const minute = totalMinutes % 60;
    const decimalHour = t * 24;

    const s = this.state;
    s.timeOfDay = t;
    s.hour = hour;
    s.minute = minute;
    s.clockText = `${hour < 10 ? '0' : ''}${hour}:${minute < 10 ? '0' : ''}${minute}`;
    s.dayCount = this.dayCount;

    const phase = this._computePhase(decimalHour);
    s.phase = phase;
    s.phaseLabel = PHASE_LABELS[phase];
    s.isNight = phase === 'NIGHT';

    // Locate surrounding atmosphere keyframes
    let a = this._stops[0];
    let b = this._stops[this._stops.length - 1];
    for (let i = 0; i < this._stops.length - 1; i++) {
      if (t >= this._stops[i].t && t <= this._stops[i + 1].t) {
        a = this._stops[i];
        b = this._stops[i + 1];
        break;
      }
    }

    const span = b.t - a.t;
    const rawAlpha = span > 1e-6 ? (t - a.t) / span : 0;
    // Cosine smoothstep for silky gradual dawn/dusk transitions
    const alpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);

    s.skyTop.copy(a.skyTop).lerp(b.skyTop, alpha);
    s.skyMid.copy(a.skyMid).lerp(b.skyMid, alpha);
    s.skyHorizon.copy(a.skyHorizon).lerp(b.skyHorizon, alpha);
    s.sunGlow.copy(a.sunGlow).lerp(b.sunGlow, alpha);
    s.fogColor.copy(a.fogColor).lerp(b.fogColor, alpha);
    s.lightColor.copy(a.lightColor).lerp(b.lightColor, alpha);
    s.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, alpha);
    s.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, alpha);
    s.ambientColor.copy(a.ambientColor).lerp(b.ambientColor, alpha);

    s.fogDensity = a.fogDensity + (b.fogDensity - a.fogDensity) * alpha;
    s.lightIntensity = a.lightIntensity + (b.lightIntensity - a.lightIntensity) * alpha;
    s.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * alpha;
    s.ambientIntensity = a.ambientIntensity + (b.ambientIntensity - a.ambientIntensity) * alpha;
    s.envIntensity = a.envIntensity + (b.envIntensity - a.envIntensity) * alpha;
    s.exposure = a.exposure + (b.exposure - a.exposure) * alpha;
    s.nightFactor = a.nightFactor + (b.nightFactor - a.nightFactor) * alpha;
    s.starVisibility = a.starVisibility + (b.starVisibility - a.starVisibility) * alpha;
    s.horizonWarmth = a.horizonWarmth + (b.horizonWarmth - a.horizonWarmth) * alpha;

    // Celestial sun & moon arcs across the sky (06:00 East -> 12:00 Overhead -> 18:00 West)
    const sunAngle = (t - 0.25) * Math.PI * 2;
    s.sunDir.set(Math.cos(sunAngle), Math.sin(sunAngle), 0.42).normalize();

    const moonAngle = sunAngle + Math.PI;
    s.moonDir.set(Math.cos(moonAngle), Math.sin(moonAngle), -0.36).normalize();

    // Directional shadow-casting vector follows Sun by day and Moon by night,
    // clamped above horizon (>= 20 deg) so building shadows never stretch infinitely.
    const useMoon = s.nightFactor > 0.55;
    if (useMoon) {
      s.shadowLightDir.copy(s.moonDir);
    } else {
      s.shadowLightDir.copy(s.sunDir);
    }
    if (s.shadowLightDir.y < 0.34) {
      s.shadowLightDir.y = 0.34;
      s.shadowLightDir.normalize();
    }

    if (emitEvents) {
      if (this._lastPhase !== null && this._lastPhase !== phase) {
        const prev = this._lastPhase;
        this._phaseListeners.forEach((cb) => cb(phase, prev, s));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('znight:timephase', {
              detail: {
                phase,
                prevPhase: prev,
                isNight: s.isNight,
                nightFactor: s.nightFactor,
                dayCount: s.dayCount,
                clockText: s.clockText
              }
            })
          );
        }
      }

      if (this._lastIsNight !== null && this._lastIsNight !== s.isNight) {
        this._nightListeners.forEach((cb) => cb(s.isNight, s));
      }
    }

    this._lastPhase = phase;
    this._lastIsNight = s.isNight;
  }
}
