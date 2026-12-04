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
  [0.000, 0x060b16, 0x0d192e, 0x16243a, 0x6280b8, 0x101929, 0.0052, 0x9ab8ff, 0.78, 0x344e7a, 0x1c222e, 0.68, 0.52, 0.34, 0.98, 1.00, 1.00, 0.00], // 00:00 Night
  [0.195, 0x091122, 0x16233d, 0x29334d, 0x99706a, 0x1a2234, 0.0050, 0xa4bce8, 0.80, 0x3c5686, 0x222632, 0.72, 0.54, 0.36, 0.99, 0.92, 0.80, 0.15], // 04:40 Pre-Dawn
  [0.255, 0x3a5884, 0x9d7f8f, 0xe8a16f, 0xffc07a, 0xd2ac90, 0.0044, 0xffc482, 1.28, 0xd0b8b8, 0x70635a, 0.92, 0.55, 0.62, 1.01, 0.20, 0.05, 0.92], // 06:07 Dawn
  [0.333, 0x5284b5, 0x9ec1de, 0xdce0d8, 0xfff0cf, 0xd4dde2, 0.0038, 0xfff1da, 1.98, 0xd9e8f5, 0x948c82, 1.26, 0.70, 0.86, 1.05, 0.00, 0.00, 0.15], // 08:00 Morning
  [0.520, 0x3b76ba, 0x8fbce4, 0xd8e2e8, 0xfff8e8, 0xd3dce4, 0.0034, 0xfff7ea, 2.22, 0xe2effa, 0x9d9488, 1.38, 0.76, 0.92, 1.06, 0.00, 0.00, 0.00], // 12:28 Afternoon
  [0.685, 0x4b77a8, 0xa2b9cf, 0xded2c0, 0xffe4b8, 0xd6cfc2, 0.0038, 0xffe6bf, 1.92, 0xd7e3ef, 0x8e8378, 1.22, 0.68, 0.84, 1.05, 0.02, 0.00, 0.25], // 16:26 Late Day
  [0.762, 0x253760, 0x845266, 0xe67945, 0xff8d4a, 0xb07563, 0.0046, 0xff9a52, 1.40, 0xc28a86, 0x5c4a46, 0.88, 0.54, 0.54, 1.00, 0.38, 0.20, 1.00], // 18:17 Evening
  [0.818, 0x0b1428, 0x1a2644, 0x2c334a, 0x8ba8ea, 0x172033, 0.0050, 0x96b3fa, 0.80, 0x384f7d, 0x1f2430, 0.70, 0.52, 0.36, 0.98, 0.88, 0.80, 0.14], // 19:38 Dusk
  [0.875, 0x060b16, 0x0d192e, 0x16243a, 0x6280b8, 0x101929, 0.0052, 0x9ab8ff, 0.78, 0x344e7a, 0x1c222e, 0.68, 0.52, 0.34, 0.98, 1.00, 1.00, 0.00]  // 21:00 Night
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
