import * as THREE from 'three';

/**
 * DayNightCycle
 * Lightweight, zero-allocation 24-hour atmosphere & lighting controller
 * (Dawn -> Morning -> Afternoon -> Evening -> Night) with quantized updates
 * and smooth sun-to-moon shadow transitions.
 *
 * Stop columns:
 * [t, skyTop, skyMid, skyHorizon, sunGlow, fogColor, fogDens, lightCol, lightInt,
 *  hemiSky, hemiGround, hemiInt, ambInt, envInt, exp, nightFactor, stars, warmth,
 *  cloudCol, cloudOpacity]
 */
const STOPS = [
  // 00:00 — Deep Dark Moonlit Night
  [0.000, 0x02050d, 0x060c1a, 0x0b1526, 0x4e689c, 0x070d18, 0.0052, 0x84a4e8, 0.44, 0x1d3054, 0x0a0d14, 0.28, 0.10, 0.14, 0.84, 1.00, 1.00, 0.00, 0x141e30, 0.22],
  // 04:35 — Pre-Dawn Blue Hour
  [0.191, 0x050a18, 0x0e1930, 0x1f2842, 0x94645e, 0x12192b, 0.0044, 0x8ea6d6, 0.28, 0x26395c, 0x10141e, 0.34, 0.13, 0.18, 0.87, 0.88, 0.78, 0.28, 0x2a3450, 0.26],
  // 05:45 — Warm Orange Sunrise
  [0.240, 0x183058, 0x6e485c, 0xeb8846, 0xffa050, 0x9c6b52, 0.0028, 0xff9444, 1.25, 0xa87d76, 0x483b34, 0.56, 0.20, 0.36, 0.92, 0.20, 0.05, 1.00, 0xffb678, 0.34],
  // 07:20 — Golden-Orange Morning Sun
  [0.306, 0x1a488a, 0x4c7bb4, 0xd8a87c, 0xffc074, 0x8fa0b2, 0.0020, 0xffb868, 1.68, 0x94add0, 0x524b42, 0.64, 0.22, 0.42, 0.92, 0.00, 0.00, 0.68, 0xf8dcc0, 0.30],
  // 08:30 — Warm Crisp Morning
  [0.354, 0x174894, 0x3c7ac4, 0x9ec0d8, 0xffd89c, 0x7ca2c4, 0.0017, 0xffd292, 1.80, 0x86aed8, 0x544d44, 0.66, 0.22, 0.44, 0.92, 0.00, 0.00, 0.34, 0xf6f0e6, 0.28],
  // 12:45 — Bright Natural Daylight (deep blue sky, crisp rich building colors)
  [0.531, 0x124494, 0x2e6fc0, 0x7aa8d8, 0xfff3e0, 0x6b9ac7, 0.0014, 0xfff1da, 1.90, 0x82addc, 0x564f46, 0.66, 0.22, 0.44, 0.92, 0.00, 0.00, 0.00, 0xf8fbff, 0.26],
  // 15:45 — Warm Afternoon
  [0.656, 0x184a92, 0x3e7cbe, 0x92b8d0, 0xffe6c2, 0x7ba0be, 0.0016, 0xffe1b8, 1.76, 0x84a8d0, 0x524b42, 0.62, 0.22, 0.42, 0.92, 0.00, 0.00, 0.16, 0xf4ede2, 0.28],
  // 17:15 — Golden Hour
  [0.719, 0x1c3c72, 0x746474, 0xd89454, 0xffbc68, 0x9a7860, 0.0022, 0xffb25e, 1.50, 0xaa8c74, 0x4c3c30, 0.58, 0.20, 0.38, 0.92, 0.04, 0.00, 0.90, 0xf4ca98, 0.34],
  // 18:10 — Cinematic Sunset
  [0.757, 0x132046, 0x6c3a4c, 0xd25c3c, 0xff8042, 0x7c4c44, 0.0028, 0xf07e44, 0.94, 0x8a6068, 0x382c2a, 0.50, 0.18, 0.30, 0.91, 0.30, 0.14, 1.00, 0xe48c70, 0.36],
  // 18:55 — Blue Hour Twilight
  [0.788, 0x081026, 0x1a2648, 0x423348, 0x886b94, 0x202238, 0.0040, 0x8498cc, 0.26, 0x344670, 0x161824, 0.40, 0.14, 0.20, 0.88, 0.66, 0.68, 0.32, 0x424a68, 0.28],
  // 19:50 — Early Night
  [0.826, 0x030712, 0x081022, 0x101a30, 0x5c78b4, 0x091020, 0.0048, 0x84a2e6, 0.42, 0x21355c, 0x0c1018, 0.30, 0.11, 0.15, 0.85, 0.94, 0.95, 0.05, 0x182438, 0.23],
  // 21:15 — Deep Dark Night (matches 00:00 for seamless wrap-around)
  [0.885, 0x02050d, 0x060c1a, 0x0b1526, 0x4e689c, 0x070d18, 0.0052, 0x84a4e8, 0.44, 0x1d3054, 0x0a0d14, 0.28, 0.10, 0.14, 0.84, 1.00, 1.00, 0.00, 0x141e30, 0.22]
];

const COLOR_COLS = [1, 2, 3, 4, 5, 7, 9, 10, 18];
const COLOR_KEYS = ['skyTop', 'skyMid', 'skyHorizon', 'sunGlow', 'fogColor', 'lightColor', 'hemiSky', 'hemiGround', 'cloudColor'];
const SCALAR_COLS = [6, 8, 11, 12, 13, 14, 15, 16, 17, 19];
const SCALAR_KEYS = ['fogDensity', 'lightIntensity', 'hemiIntensity', 'ambientIntensity', 'envIntensity', 'exposure', 'nightFactor', 'starVisibility', 'horizonWarmth', 'cloudOpacity'];

export class DayNightCycle {
  constructor({ cycleDurationSeconds = 360, startHour = 8.0 } = {}) {
    this.cycleDurationSeconds = cycleDurationSeconds;
    this.timeOfDay = (((startHour % 24) + 24) % 24) / 24;
    this.dayCount = 1;
    this.speedMultiplier = 1.0;
    this.paused = false;

    this._stops = STOPS.map((row) => ({
      row,
      colors: COLOR_COLS.map((c) => new THREE.Color(row[c]))
    }));
    this._stops.push({ row: [1.0, ...STOPS[0].slice(1)], colors: this._stops[0].colors });

    this.state = {
      dirty: true,
      timeOfDay: this.timeOfDay,
      hour: 8,
      minute: 0,
      dayCount: 1,
      phase: 'MORNING',
      isNight: false,
      nightFactor: 0,
      starVisibility: 0,
      horizonWarmth: 0,
      cloudOpacity: 0.32,
      fogDensity: 0.0018,
      lightIntensity: 1.75,
      hemiIntensity: 0.65,
      ambientIntensity: 0.22,
      envIntensity: 0.43,
      exposure: 0.92,
      skyTop: new THREE.Color(),
      skyMid: new THREE.Color(),
      skyHorizon: new THREE.Color(),
      sunGlow: new THREE.Color(),
      fogColor: new THREE.Color(),
      lightColor: new THREE.Color(),
      hemiSky: new THREE.Color(),
      hemiGround: new THREE.Color(),
      cloudColor: new THREE.Color(0xfafcff),
      ambientColor: new THREE.Color(0x9aaec6),
      sunDir: new THREE.Vector3(),
      moonDir: new THREE.Vector3(),
      shadowLightDir: new THREE.Vector3()
    };

    this._phaseListeners = new Set();
    this._nightListeners = new Set();
    this._lastPhase = null;
    this._lastIsNight = null;
    this._lastEvalTime = -1;
    this._evaluate(false);
  }

  update(dt) {
    if (!this.paused && this.cycleDurationSeconds > 0 && dt > 0) {
      const next = this.timeOfDay + (dt * this.speedMultiplier) / this.cycleDurationSeconds;
      if (next >= 1.0) {
        this.dayCount += Math.floor(next);
        this.timeOfDay = next % 1.0;
        this._lastEvalTime = -1;
      } else {
        this.timeOfDay = next;
      }
    }

    // Re-evaluate lighting/colors only when time shifts meaningfully (~12 Hz at 12-min cycle)
    if (Math.abs(this.timeOfDay - this._lastEvalTime) >= 0.00012) {
      this._evaluate(true);
      this.state.dirty = true;
    } else {
      this.state.dirty = false;
    }
    return this.state;
  }

  setHour(hour) {
    this.timeOfDay = (((hour % 24) + 24) % 24) / 24;
    this._lastEvalTime = -1;
    this._evaluate(true);
    this.state.dirty = true;
    return this.state;
  }

  setPhase(phase) {
    const map = { DAWN: 5.65, MORNING: 8.75, AFTERNOON: 13.0, EVENING: 17.6, NIGHT: 22.0 };
    return this.setHour(map[phase] ?? 8.0);
  }

  setSpeedMultiplier(m) { this.speedMultiplier = Math.max(0, m); }
  setPaused(p) { this.paused = Boolean(p); }
  onPhaseChange(cb) { this._phaseListeners.add(cb); return () => this._phaseListeners.delete(cb); }
  onNightChange(cb) { this._nightListeners.add(cb); return () => this._nightListeners.delete(cb); }

  getZombieThreatState(activeZone = 'city') {
    const s = this.state;
    return {
      isNight: s.isNight,
      nightFactor: s.nightFactor,
      dayCount: s.dayCount,
      phase: s.phase,
      hour: s.hour + s.minute / 60,
      inSafeSanctuary: activeZone === 'home',
      zombiesActiveZone: s.isNight && activeZone === 'city',
      suggestedSpawnDensity: s.isNight ? Math.min(1, s.nightFactor * (0.85 + s.dayCount * 0.1)) : 0
    };
  }

  _evaluate(emit) {
    const t = this.timeOfDay;
    this._lastEvalTime = t;
    const mins = Math.floor(t * 1440) % 1440;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const hr = t * 24;
    const phase = hr >= 5 && hr < 7.5 ? 'DAWN'
      : hr < 11.5 && hr >= 7.5 ? 'MORNING'
        : hr >= 11.5 && hr < 16.5 ? 'AFTERNOON'
          : hr >= 16.5 && hr < 19.5 ? 'EVENING' : 'NIGHT';

    const s = this.state;
    s.timeOfDay = t;
    s.hour = h;
    s.minute = m;
    s.dayCount = this.dayCount;
    s.phase = phase;
    s.isNight = phase === 'NIGHT';

    let i = 0;
    while (i < this._stops.length - 2 && t > this._stops[i + 1].row[0]) i++;
    const a = this._stops[i];
    const b = this._stops[i + 1];
    const u = Math.min(1, Math.max(0, (t - a.row[0]) / Math.max(1e-6, b.row[0] - a.row[0])));
    const alpha = u * u * (3 - 2 * u);

    for (let k = 0; k < COLOR_KEYS.length; k++) {
      s[COLOR_KEYS[k]].copy(a.colors[k]).lerp(b.colors[k], alpha);
    }
    for (let k = 0; k < SCALAR_KEYS.length; k++) {
      const col = SCALAR_COLS[k];
      s[SCALAR_KEYS[k]] = a.row[col] + (b.row[col] - a.row[col]) * alpha;
    }
    s.ambientColor.copy(s.hemiSky).lerp(s.lightColor, 0.30);

    // Smoothly attenuate directional intensity around the sun<->moon shadow handoff (nightFactor 0.55)
    // so shadows fade cleanly into twilight ambient bounce instead of snapping across the sky.
    const handoffFade = Math.min(1, Math.abs(s.nightFactor - 0.55) / 0.22);
    s.lightIntensity *= 0.28 + 0.72 * handoffFade * handoffFade * (3 - 2 * handoffFade);

    const sunAngle = (t - 0.25) * Math.PI * 2;
    s.sunDir.set(Math.cos(sunAngle), Math.sin(sunAngle), 0.42).normalize();
    s.moonDir.set(-Math.cos(sunAngle), -Math.sin(sunAngle), -0.36).normalize();
    s.shadowLightDir.copy(s.nightFactor > 0.55 ? s.moonDir : s.sunDir);
    if (s.shadowLightDir.y < 0.34) {
      s.shadowLightDir.y = 0.34;
      s.shadowLightDir.normalize();
    }

    if (emit) {
      if (this._lastPhase && this._lastPhase !== phase) {
        this._phaseListeners.forEach((cb) => cb(phase, this._lastPhase, s));
        window.dispatchEvent(new CustomEvent('znight:timephase', {
          detail: { phase, prevPhase: this._lastPhase, isNight: s.isNight, nightFactor: s.nightFactor, dayCount: s.dayCount }
        }));
      }
      if (this._lastIsNight !== null && this._lastIsNight !== s.isNight) {
        this._nightListeners.forEach((cb) => cb(s.isNight, s));
      }
    }
    this._lastPhase = phase;
    this._lastIsNight = s.isNight;
  }
}
