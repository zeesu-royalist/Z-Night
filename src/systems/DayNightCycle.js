import * as THREE from 'three';

/**
 * DayNightCycle
 * Compact, zero-allocation 24-hour cycle (Dawn -> Morning -> Afternoon -> Evening -> Night)
 * with quantized dirty evaluation (~15 Hz instead of redundant 60 Hz color lerps) and Night-Zombie hooks.
 *
 * Compact stop layout:
 * [t, skyTop, skyMid, skyHorizon, sunGlow, fogColor, fogDens, lightCol, lightInt,
 *  hemiSky, hemiGround, hemiInt, ambInt, envInt, exp, nightFactor, stars, warmth]
 */
const STOPS = [
  [0.000, 0x04070e, 0x09111f, 0x111b2c, 0x556c9e, 0x0b121e, 0.0110, 0x8eaaf5, 0.76, 0x263a5c, 0x141820, 0.65, 0.48, 0.30, 0.94, 1.00, 1.00, 0.00], // 00:00 Night
  [0.195, 0x060b16, 0x101a2c, 0x1e273a, 0x8a5e56, 0x141b29, 0.0102, 0x9ab2e0, 0.78, 0x2f4368, 0x181c26, 0.68, 0.50, 0.32, 0.95, 0.92, 0.80, 0.15], // 04:40 Pre-Dawn
  [0.255, 0x2d3f59, 0x6e5e68, 0xb58162, 0xe8a872, 0x8f776b, 0.0086, 0xe6b180, 1.24, 0xa89796, 0x544b45, 0.90, 0.56, 0.55, 0.98, 0.20, 0.05, 0.92], // 06:07 Eerie Dawn
  [0.333, 0x43576b, 0x768592, 0xb1b7ba, 0xe6decb, 0x9ca3a6, 0.0076, 0xeee4d2, 1.72, 0xb2bec8, 0x6b6760, 1.15, 0.68, 0.70, 1.00, 0.00, 0.00, 0.15], // 08:00 Overcast Morning
  [0.520, 0x4b6276, 0x82919c, 0xbec2bf, 0xf2ead9, 0xa8aeb0, 0.0068, 0xf2ecdf, 1.88, 0xbcc6cf, 0x736e66, 1.22, 0.72, 0.74, 1.01, 0.00, 0.00, 0.00], // 12:28 Ash-Haze Afternoon
  [0.685, 0x3e5266, 0x78848f, 0xb0aba1, 0xe6cca5, 0x9b968e, 0.0076, 0xe8cfad, 1.65, 0xaab4be, 0x67615a, 1.08, 0.64, 0.66, 0.99, 0.02, 0.00, 0.25], // 16:26 Late Day
  [0.762, 0x192036, 0x5c333c, 0xb55536, 0xe3723d, 0x7a4c42, 0.0094, 0xeb8447, 1.25, 0x966762, 0x423532, 0.82, 0.52, 0.46, 0.96, 0.38, 0.20, 1.00], // 18:17 Blood Sunset
  [0.818, 0x070d1b, 0x131d32, 0x202739, 0x7e96d4, 0x121928, 0.0106, 0x8aa4ea, 0.78, 0x2c3f64, 0x171b25, 0.68, 0.50, 0.32, 0.95, 0.88, 0.80, 0.14], // 19:38 Dusk
  [0.875, 0x04070e, 0x09111f, 0x111b2c, 0x556c9e, 0x0b121e, 0.0110, 0x8eaaf5, 0.76, 0x263a5c, 0x141820, 0.65, 0.48, 0.30, 0.94, 1.00, 1.00, 0.00]  // 21:00 Night
];

const COLOR_COLS = [1, 2, 3, 4, 5, 7, 9, 10];
const COLOR_KEYS = ['skyTop', 'skyMid', 'skyHorizon', 'sunGlow', 'fogColor', 'lightColor', 'hemiSky', 'hemiGround'];
const SCALAR_COLS = [6, 8, 11, 12, 13, 14, 15, 16, 17];
const SCALAR_KEYS = ['fogDensity', 'lightIntensity', 'hemiIntensity', 'ambientIntensity', 'envIntensity', 'exposure', 'nightFactor', 'starVisibility', 'horizonWarmth'];

export class DayNightCycle {
  constructor({ cycleDurationSeconds = 240, startHour = 8.0 } = {}) {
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
      clockText: '08:00',
      dayCount: 1,
      phase: 'MORNING',
      isNight: false,
      nightFactor: 0,
      starVisibility: 0,
      horizonWarmth: 0,
      fogDensity: 0.0038,
      lightIntensity: 1.98,
      hemiIntensity: 1.26,
      ambientIntensity: 0.7,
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

    // Re-evaluate lighting/colors only when time shifts meaningfully (~every 60ms at 1x speed)
    if (Math.abs(this.timeOfDay - this._lastEvalTime) >= 0.00025) {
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
    const map = { DAWN: 6.15, MORNING: 8.5, AFTERNOON: 13.0, EVENING: 18.25, NIGHT: 22.0 };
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
    s.clockText = `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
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
    s.ambientColor.copy(s.hemiSky).lerp(s.lightColor, 0.35);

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
          detail: { phase, prevPhase: this._lastPhase, isNight: s.isNight, nightFactor: s.nightFactor, dayCount: s.dayCount, clockText: s.clockText }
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
