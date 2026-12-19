const STORAGE_KEY = 'znight_map_wp_v1';
const ATLAS_SIZE = 384;
const SEA_HEX = '#324559';
const SVG_NS = 'http://www.w3.org/2000/svg';
const POIS = [
  { id: 'home', label: 'HOME', color: '#4ade80', path: 'M7 1L1 6v7h4V9h4v4h4V6Z' },
  { id: 'airport', label: 'AIRPORT', color: '#38bdf8', path: 'M7 1l1.5 4L13 7.5v1.4L8.5 7.5V11l1.5 1.2v1L7 12.4 4 13.2v-1L5.5 11V7.5L1 8.9V7.5L5.5 5Z' },
  { id: 'basement', label: 'LAB', color: '#f59e0b', path: 'M2 2h10v10H2Zm2 2v1.6h2v1.6h2v1.6h2V10H4Z' },
  { id: 'heroine', label: 'HEROINE', color: '#fb7185', path: 'M7 12.6C3 9.5 1.2 7 1.2 4.6A3.1 3.1 0 0 1 7 3a3.1 3.1 0 0 1 5.8 1.6c0 2.4-1.8 4.9-5.8 8Z' },
  { id: 'medbox', label: 'ANTIDOTE BOX', color: '#34d399', path: 'M2 2h10v10H2Zm4 2v2H4v2h2v2h2V8h2V6H8V4Z' },
  { id: 'casa_home', label: 'CASA HOME', color: '#4ade80', path: 'M7 1L1 6v7h4V9h4v4h4V6Z' }
];

/**
 * Minimal, zero-draw GTA road Minimap & Pin Map.
 * Bakes roads once directly onto #minimap-img (384x384), then drives minimap pan/rotation
 * purely via a single CSS 2D matrix() transform at 0.00ms canvas cost per frame.
 */
export class MapSystem {
  constructor(deps) {
    Object.assign(this, { city: null, airport: null, cityExpansion: null, oceanSystem: null, undergroundLab: null, heroineManager: null, medicineBoxMission: null, ui: {} }, deps);
    this.isOpen = false;
    this.waypoint = null;
    this.worldMinX = -1500;
    this.worldMinZ = -1500;
    this.worldSize = 2400;
    this._hx = 0;
    this._hz = 0;
    this._eYaw = 0;
    this._cYaw = 0;
    this._dirty = true;
    this._fullKey = '';
    this._pillDist = '';
    this._mmW = 0;
    this._mmH = 0;
    this._onToggle = null;
    this._mapZoom = 1;
    this._panX = 0;
    this._panZ = 0;
    this._ptrs = new Map();
    this._pinch = null;
    this._tap = null;
    this._ptOut = { cw: 0, ch: 0, lx: 0, ly: 0 };

    const ab = this.airport?.boundingBox;
    const rc = this.city?.returnCoords;
    const ep = this.undergroundLab?.entrancePos;
    const ch = this.cityExpansion?.casaHomeDoor;
    const coords = {
      home: rc ? [rc.x, rc.z] : null,
      airport: ab && !ab.isEmpty() ? [(ab.min.x + ab.max.x) * 0.5, (ab.min.z + ab.max.z) * 0.5] : null,
      basement: ep ? [ep.x, ep.z] : null,
      casa_home: ch ? [ch.x, ch.z] : null
    };
    this._pois = POIS.map((def) => {
      const c = coords[def.id];
      let el = null;
      if (this.ui.minimapWrap) {
        el = document.createElementNS(SVG_NS, 'svg');
        el.setAttribute('viewBox', '0 0 14 14');
        el.setAttribute('width', '13');
        el.setAttribute('height', '13');
        el.setAttribute('class', 'minimap-poi hidden');
        const p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('d', def.path);
        p.setAttribute('fill', def.color);
        p.setAttribute('stroke', '#090b10');
        p.setAttribute('stroke-width', '1.3');
        el.appendChild(p);
        this.ui.minimapWrap.insertBefore(el, this.ui.minimapPin || this.ui.minimapArrow || null);
      }
      return {
        ...def,
        p2d: new Path2D(def.path),
        el,
        x: c ? c[0] : 0,
        z: c ? c[1] : 0,
        ok: Boolean(c)
      };
    });
    this._heroinePoi = this._pois[3];
    this._medPoi = this._pois[4];

    this.atlasCanvas = this.ui.minimapImg || document.createElement('canvas');
    this.atlasCanvas.width = ATLAS_SIZE;
    this.atlasCanvas.height = ATLAS_SIZE;
    this.atlasCtx = this.atlasCanvas.getContext('2d', { alpha: false });

    this._onResize = () => { this._mmW = 0; this._dirty = true; this._fullKey = ''; };
    const wm = this.ui.worldmapModal, mc = this.ui.worldmapCanvas;
    const onUp = (e) => this._onMapUp(e);
    this._events = [
      [this.ui.minimapWrap, 'click', (e) => { e.stopPropagation(); this.open(); }],
      [this.ui.mapCloseBtn, 'click', (e) => { e.stopPropagation(); this.close(); }],
      [this.ui.mapClearBtn, 'click', (e) => { e.stopPropagation(); this.clearWaypoint(); }],
      [mc, 'pointerdown', (e) => this._onMapDown(e)],
      [mc, 'pointermove', (e) => this._onMapMove(e)],
      [mc, 'pointerup', onUp],
      [mc, 'pointercancel', onUp],
      [mc, 'contextmenu', (e) => { e.preventDefault(); this.clearWaypoint(); }],
      [wm, 'wheel', (e) => this._onMapWheel(e), { passive: false }],
      [wm, 'gesturestart', (e) => e.preventDefault()],
      [wm, 'gesturechange', (e) => e.preventDefault()],
      [window, 'resize', this._onResize]
    ];

    try {
      const wp = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (wp && Number.isFinite(wp.x) && Number.isFinite(wp.z)) this.waypoint = { x: wp.x, z: wp.z };
    } catch { /* ignore */ }

    if (!deps?.deferBake) this._bakeAtlasSync();
    for (const [el, ev, cb, opt] of this._events) el?.addEventListener(ev, cb, opt);
  }

  static async createAsync(deps, yieldFn = null) {
    const inst = new MapSystem({ ...deps, deferBake: true });
    await inst._bakeAtlasAsync(yieldFn);
    return inst;
  }

  setOpenChangeCallback(cb) { this._onToggle = cb; }
  _saveWp() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.waypoint)); } catch { /* ignore */ } }

  _bakeAtlasSync() {
    const ctx = this._prepareBakeAtlas();
    this._runBakeSteps(ctx, null);
  }

  async _bakeAtlasAsync(yieldFn) {
    const ctx = this._prepareBakeAtlas();
    await this._runBakeSteps(ctx, yieldFn);
  }

  _prepareBakeAtlas() {
    const t0 = performance.now();
    const bridgeSet = new Set(this.cityExpansion?.bridgeGroundMeshes || []);
    const airportSet = new Set(this.airport?.groundMeshes || []);
    const roadList = [];
    let rMinX = Infinity, rMaxX = -Infinity, rMinZ = Infinity, rMaxZ = -Infinity;

    for (const m of (this.city?._groundMeshes || [])) {
      const tag = `${m.name || ''} ${m.parent?.name || ''} ${m.material?.name || ''}`.toLowerCase();
      let lp = 0;
      if (bridgeSet.has(m)) {
        if ((tag.includes('road') || tag.includes('mediandeck')) && !tag.includes('fulldeck')) lp = 3;
      } else if (m.userData?.isCasaStreet || (airportSet.has(m) && (!m.name || tag.includes('runway')))) {
        lp = 2;
      } else if ((tag.includes('road') || tag.includes('street') || (tag.includes('asphalt') && !tag.includes('seamless_asphalt'))) &&
                 !((tag.includes('pavement') || tag.includes('sidewalk')) && !tag.includes('road'))) {
        lp = 2;
      }
      if (!lp || !m.geometry) continue;
      roadList.push([m, lp, lp === 3 ? 0.022 : 0.06]);
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox;
      if (!bb || bb.isEmpty()) continue;
      m.updateMatrixWorld?.(false);
      const e = m.matrixWorld.elements;
      for (let k = 0; k < 8; k++) {
        const lx = (k & 1) ? bb.max.x : bb.min.x, ly = (k & 2) ? bb.max.y : bb.min.y, lz = (k & 4) ? bb.max.z : bb.min.z;
        const wx = e[0] * lx + e[4] * ly + e[8] * lz + e[12], wz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
        if (wx < rMinX) rMinX = wx; if (wx > rMaxX) rMaxX = wx;
        if (wz < rMinZ) rMinZ = wz; if (wz > rMaxZ) rMaxZ = wz;
      }
    }

    if (rMaxX > rMinX) {
      const span = Math.max(rMaxX - rMinX + 150, rMaxZ - rMinZ + 150, 600);
      this.worldSize = span;
      this.worldMinX = (rMinX + rMaxX - span) * 0.5;
      this.worldMinZ = (rMinZ + rMaxZ - span) * 0.5;
    }
    return { t0, roadList };
  }

  _runBakeSteps({ t0, roadList }, yieldFn) {
    const S = ATLAS_SIZE, total = S * S;
    const img = this.atlasCtx.createImageData(S, S);
    const pixels = new Uint32Array(img.data.buffer);
    const prio = new Uint8Array(total); // 0=sea, 1=land, 2=road, 3=bridge
    const pack = (r, g, b) => (255 << 24) | (b << 16) | (g << 8) | r;
    const COL_SEA = pack(50, 69, 89), COL_LAND = pack(68, 71, 67), COL_SHORE = pack(34, 43, 52);
    const COL_ROAD = pack(176, 181, 188), COL_BRIDGE = pack(206, 212, 220), COL_EDGE = pack(28, 32, 38);
    const hasGrid = Boolean(this.oceanSystem?._coastGrid);

    const fillCoast = () => {
      for (let py = 0; py < S; py += 4) {
        const wz = this.worldMinZ + ((py + 2) / S) * this.worldSize;
        for (let px = 0; px < S; px += 4) {
          const wx = this.worldMinX + ((px + 2) / S) * this.worldSize;
          const sea = hasGrid && this.oceanSystem.isExteriorSeaPoint(wx, wz);
          const col = sea ? COL_SEA : COL_LAND, pv = sea ? 0 : 1;
          for (let dy = 0; dy < 4; dy++) {
            const row = (py + dy) * S + px;
            pixels[row] = pixels[row + 1] = pixels[row + 2] = pixels[row + 3] = col;
            prio[row] = prio[row + 1] = prio[row + 2] = prio[row + 3] = pv;
          }
        }
      }
    };

    const rasterizeMesh = ([mesh, lp, minNySq]) => {
      const pos = mesh.geometry.attributes.position;
      if (!pos) return;
      const scale = S / this.worldSize;
      const e = mesh.matrixWorld.elements, idx = mesh.geometry.index, count = idx ? idx.count : pos.count;
      const idxArr = idx?.array || null, arr = (!pos.isInterleavedBufferAttribute && !pos.normalized) ? pos.array : null, pStride = arr ? pos.itemSize : 3;
      const ax0 = e[0] * scale, ax4 = e[4] * scale, ax8 = e[8] * scale, ax12 = (e[12] - this.worldMinX) * scale;
      const az2 = e[2] * scale, az6 = e[6] * scale, az10 = e[10] * scale, az14 = (e[14] - this.worldMinZ) * scale;
      const e1 = e[1], e5 = e[5], e9 = e[9], col = lp === 3 ? COL_BRIDGE : COL_ROAD;

      for (let i = 0; i < count; i += 3) {
        const i0 = idxArr ? idxArr[i] : (idx ? idx.getX(i) : i), i1 = idxArr ? idxArr[i + 1] : (idx ? idx.getX(i + 1) : i + 1), i2 = idxArr ? idxArr[i + 2] : (idx ? idx.getX(i + 2) : i + 2);
        const o0 = i0 * pStride, o1 = i1 * pStride, o2 = i2 * pStride;
        const x0 = arr ? arr[o0] : pos.getX(i0), y0 = arr ? arr[o0 + 1] : pos.getY(i0), z0 = arr ? arr[o0 + 2] : pos.getZ(i0);
        const x1 = arr ? arr[o1] : pos.getX(i1), y1 = arr ? arr[o1 + 1] : pos.getY(i1), z1 = arr ? arr[o1 + 2] : pos.getZ(i1);
        const x2 = arr ? arr[o2] : pos.getX(i2), y2 = arr ? arr[o2 + 1] : pos.getY(i2), z2 = arr ? arr[o2 + 2] : pos.getZ(i2);

        const sx0 = ax0 * x0 + ax4 * y0 + ax8 * z0 + ax12, sy0 = az2 * x0 + az6 * y0 + az10 * z0 + az14;
        const sx1 = ax0 * x1 + ax4 * y1 + ax8 * z1 + ax12, sy1 = az2 * x1 + az6 * y1 + az10 * z1 + az14;
        const sx2 = ax0 * x2 + ax4 * y2 + ax8 * z2 + ax12, sy2 = az2 * x2 + az6 * y2 + az10 * z2 + az14;
        const e01x = sx1 - sx0, e01y = sy1 - sy0, e20x = sx0 - sx2, e20y = sy0 - sy2;
        const area = -e01x * e20y + e20x * e01y;
        if (area < 0.01 && area > -0.01) continue;

        const dy01 = (e1 * (x1 - x0) + e5 * (y1 - y0) + e9 * (z1 - z0)) * scale;
        const dy02 = (e1 * (x2 - x0) + e5 * (y2 - y0) + e9 * (z2 - z0)) * scale;
        const nx = dy01 * (-e20y) - e01y * dy02, nz = e01x * dy02 - dy01 * (-e20x), areaSq = area * area;
        if (areaSq / (nx * nx + areaSq + nz * nz) < minNySq) continue;

        const sgn = area > 0 ? 1 : -1, e12x = sx2 - sx1, e12y = sy2 - sy1;
        const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2) - 1)), maxX = Math.min(S - 1, Math.ceil(Math.max(sx0, sx1, sx2) + 1));
        const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2) - 1)), maxY = Math.min(S - 1, Math.ceil(Math.max(sy0, sy1, sy2) + 1));

        // Incremental edge evaluation: additions only inside pixel loop
        const a0 = e01x * sgn, b0 = -e01y * sgn, a1 = e12x * sgn, b1 = -e12y * sgn, a2 = e20x * sgn, b2 = -e20y * sgn;
        const t0e = -(Math.abs(e01x) + Math.abs(e01y)) * 0.35, t1e = -(Math.abs(e12x) + Math.abs(e12y)) * 0.35, t2e = -(Math.abs(e20x) + Math.abs(e20y)) * 0.35;
        let w0Row = a0 * (minY + 0.5 - sy0) + b0 * (minX + 0.5 - sx0);
        let w1Row = a1 * (minY + 0.5 - sy1) + b1 * (minX + 0.5 - sx1);
        let w2Row = a2 * (minY + 0.5 - sy2) + b2 * (minX + 0.5 - sx2);

        for (let py = minY; py <= maxY; py++) {
          let w0 = w0Row, w1 = w1Row, w2 = w2Row, pid = py * S + minX;
          for (let px = minX; px <= maxX; px++, pid++, w0 += b0, w1 += b1, w2 += b2) {
            if (prio[pid] < lp && w0 >= t0e && w1 >= t1e && w2 >= t2e) { pixels[pid] = col; prio[pid] = lp; }
          }
          w0Row += a0; w1Row += a1; w2Row += a2;
        }
      }
    };

    const finishBake = () => {
      // Crisp 1px outer borders in-place (marks pixels outside roads/shoreline without extra full copy)
      for (let y = 1; y < S - 1; y++) {
        const row = y * S;
        for (let x = 1; x < S - 1; x++) {
          const pid = row + x, p = prio[pid];
          if (p >= 2) continue;
          if ((prio[pid - 1] & 6) || (prio[pid + 1] & 6) || (prio[pid - S] & 6) || (prio[pid + S] & 6)) pixels[pid] = COL_EDGE;
          else if (p === 1 && ((prio[pid - 1] & 3) === 0 || (prio[pid + 1] & 3) === 0 || (prio[pid - S] & 3) === 0 || (prio[pid + S] & 3) === 0)) pixels[pid] = COL_SHORE;
        }
      }

      this.atlasCtx.putImageData(img, 0, 0);

      // Reuse prio (384x384) in-place as inward road-depth grid (0 = off-road, 1..255 = distance inside road)
      for (let i = 0; i < total; i++) {
        const x = i % S, y = (i - x) / S;
        prio[i] = (x > 0 && y > 0 && x < S - 1 && y < S - 1 && prio[i] >= 2)
          ? Math.min(255, Math.min(prio[i - 1], prio[i - S]) + 1)
          : 0;
      }
      for (let i = total - S - 2; i > S; i--) {
        if (prio[i]) prio[i] = Math.min(prio[i], Math.min(prio[i + 1], prio[i + S]) + 1);
      }
      this._roadGrid = prio;

      console.log(`[MapSystem] Baked ${S}x${S} road atlas in ${(performance.now() - t0).toFixed(1)}ms`);
    };

    if (!yieldFn) {
      fillCoast();
      for (let r = 0; r < roadList.length; r++) rasterizeMesh(roadList[r]);
      finishBake();
      return;
    }

    return (async () => {
      fillCoast();
      let lastYield = performance.now();
      for (let r = 0; r < roadList.length; r++) {
        rasterizeMesh(roadList[r]);
        if (performance.now() - lastYield >= 6) {
          await yieldFn();
          lastYield = performance.now();
        }
      }
      await yieldFn();
      finishBake();
    })();
  }

  /** O(1) lookup: inward road pixel depth (0 if off-road). */
  getRoadDepthAt(wx, wz) {
    const g = this._roadGrid;
    if (!g) return 0;
    const px = Math.floor(((wx - this.worldMinX) / this.worldSize) * ATLAS_SIZE);
    const py = Math.floor(((wz - this.worldMinZ) / this.worldSize) * ATLAS_SIZE);
    return (px >= 0 && px < ATLAS_SIZE && py >= 0 && py < ATLAS_SIZE) ? g[py * ATLAS_SIZE + px] : 0;
  }

  /**
   * Nearest valid real-road XZ using expanding atlas rings; prunes by bestScore before invoking validateFn.
   */
  findNearestRoadPoint(originX, originZ, validateFn, outSpot) {
    const g = this._roadGrid;
    if (!g) return null;
    const S = ATLAS_SIZE, pxScale = this.worldSize / S, depthBonus = pxScale * pxScale * 0.55;
    const px0 = Math.max(0, Math.min(S - 1, Math.floor(((originX - this.worldMinX) / this.worldSize) * S)));
    const py0 = Math.max(0, Math.min(S - 1, Math.floor(((originZ - this.worldMinZ) / this.worldSize) * S)));

    let bestScore = Infinity, found = false, firstHitR = -1;
    const tryWorld = (wx, wz, depth) => {
      const dx = wx - originX, dz = wz - originZ;
      const score = dx * dx + dz * dz - (depth - 1) * depthBonus;
      if (score >= bestScore) return;
      const gy = validateFn(wx, wz);
      if (gy === null) return;
      bestScore = score;
      outSpot.x = wx; outSpot.y = gy; outSpot.z = wz;
      found = true;
    };
    const tryCell = (px, py) => {
      const depth = (px >= 0 && px < S && py >= 0 && py < S) ? g[py * S + px] : 0;
      if (depth) tryWorld(this.worldMinX + (px + 0.5) * pxScale, this.worldMinZ + (py + 0.5) * pxScale, depth);
    };

    const d0 = g[py0 * S + px0];
    if (d0) tryWorld(originX, originZ, d0);
    if (found) firstHitR = 0;

    for (let r = 0; r < S && (firstHitR < 0 || r <= firstHitR + 1); r++) {
      if (r === 0) {
        tryCell(px0, py0);
      } else {
        const x0 = px0 - r, x1 = px0 + r, y0 = py0 - r, y1 = py0 + r;
        for (let px = x0; px <= x1; px++) { tryCell(px, y0); tryCell(px, y1); }
        for (let py = y0 + 1; py < y1; py++) { tryCell(x0, py); tryCell(x1, py); }
      }
      if (found && firstHitR < 0) firstHitR = r;
    }
    return found ? outSpot : null;
  }

  toggle() { this.isOpen ? this.close() : this.open(); }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this._fullKey = '';
    this._mapZoom = 1;
    this._panX = this._panZ = 0;
    this._ptrs.clear();
    this._pinch = this._tap = null;
    document.exitPointerLock?.();
    this.ui.worldmapModal?.classList.remove('hidden');
    this._renderFullMap();
    this._onToggle?.(true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._ptrs.clear();
    this._pinch = this._tap = null;
    this._dirty = true;
    this.ui.worldmapModal?.classList.add('hidden');
    this._onToggle?.(false);
  }

  setWaypoint(x, z) {
    this.waypoint = { x, z };
    this._dirty = true;
    this._fullKey = '';
    this._saveWp();
    if (this.isOpen) this._renderFullMap();
  }

  clearWaypoint() {
    if (!this.waypoint) return;
    this.waypoint = null;
    this._dirty = true;
    this._fullKey = '';
    this._saveWp();
    if (this.isOpen) this._renderFullMap();
  }

  _mapPt(e) {
    const mc = this.ui.worldmapCanvas, r = mc.getBoundingClientRect(), o = this._ptOut;
    const rot = document.documentElement.classList.contains('force-landscape');
    o.cw = mc.clientWidth || Math.round(r.width);
    o.ch = mc.clientHeight || Math.round(r.height);
    o.lx = rot ? (e.clientY - r.top) : (e.clientX - r.left);
    o.ly = rot ? (r.right - e.clientX) : (e.clientY - r.top);
    return o;
  }

  _applyView(zoom, panX, panZ) {
    this._mapZoom = Math.max(1, Math.min(6, zoom));
    const lim = this.worldSize * 0.5 * (1 - 1 / this._mapZoom);
    this._panX = Math.max(-lim, Math.min(lim, panX));
    this._panZ = Math.max(-lim, Math.min(lim, panZ));
    this._fullKey = '';
  }

  _zoomAt(lx, ly, cw, ch, factor, panDx = 0, panDy = 0) {
    const base = Math.min(cw, ch) * 0.94 / this.worldSize;
    const s0 = base * this._mapZoom, nz = Math.max(1, Math.min(6, this._mapZoom * factor)), s1 = base * nz;
    const dx = lx - cw * 0.5, dy = ly - ch * 0.5;
    this._applyView(nz, this._panX + dx / s0 - dx / s1 - panDx / s1, this._panZ + dy / s0 - dy / s1 - panDy / s1);
  }

  _pairState() {
    let a = null, b = null;
    for (const p of this._ptrs.values()) { if (!a) a = p; else { b = p; break; } }
    return [a, b, (a.lx + b.lx) * 0.5, (a.ly + b.ly) * 0.5, Math.hypot(b.lx - a.lx, b.ly - a.ly) || 1];
  }

  _onMapWheel(e) {
    if (!this.isOpen || !this.ui.worldmapCanvas) return;
    e.preventDefault(); e.stopPropagation();
    const { cw, ch, lx, ly } = this._mapPt(e);
    this._zoomAt(lx, ly, cw, ch, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
  }

  _onMapDown(e) {
    const mc = this.ui.worldmapCanvas;
    if (!this.isOpen || !mc) return;
    e.preventDefault(); e.stopPropagation();
    if (e.button === 2) { this.clearWaypoint(); return; }
    const { lx, ly } = this._mapPt(e);
    this._ptrs.set(e.pointerId, { lx, ly });
    try { mc.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (this._ptrs.size === 1) {
      this._tap = { id: e.pointerId, lx, ly, moved: false };
    } else if (this._ptrs.size === 2) {
      this._tap = null;
      const [, , mx, my, d] = this._pairState();
      this._pinch = { mx, my, d };
    }
  }

  _onMapMove(e) {
    const slot = this._ptrs.get(e.pointerId);
    if (!this.isOpen || !slot) return;
    e.preventDefault(); e.stopPropagation();
    const { cw, ch, lx, ly } = this._mapPt(e), dx = lx - slot.lx, dy = ly - slot.ly;
    slot.lx = lx; slot.ly = ly;

    if (this._ptrs.size === 2 && this._pinch) {
      const [, , mx, my, d] = this._pairState();
      this._zoomAt(mx, my, cw, ch, d / this._pinch.d, mx - this._pinch.mx, my - this._pinch.my);
      this._pinch.mx = mx; this._pinch.my = my; this._pinch.d = d;
    } else if (this._ptrs.size === 1 && this._mapZoom > 1.02) {
      if (this._tap && Math.hypot(lx - this._tap.lx, ly - this._tap.ly) > 6) this._tap.moved = true;
      const s = (Math.min(cw, ch) * 0.94 / this.worldSize) * this._mapZoom;
      this._applyView(this._mapZoom, this._panX - dx / s, this._panZ - dy / s);
    }
  }

  _onMapUp(e) {
    const mc = this.ui.worldmapCanvas;
    if (mc?.hasPointerCapture?.(e.pointerId)) {
      try { mc.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    if (!this._ptrs.delete(e.pointerId)) return;
    if (this._ptrs.size < 2) this._pinch = null;
    if (this._tap && this._tap.id === e.pointerId && !this._tap.moved) {
      const { cw, ch, lx, ly } = this._mapPt(e);
      const s = (Math.min(cw, ch) * 0.94 / this.worldSize) * this._mapZoom;
      const cx = this.worldMinX + this.worldSize * 0.5 + this._panX;
      const cz = this.worldMinZ + this.worldSize * 0.5 + this._panZ;
      this.setWaypoint(cx + (lx - cw * 0.5) / s, cz + (ly - ch * 0.5) / s);
    }
    this._tap = null;
  }

  update({ focusPos, cameraYaw = 0, entityYaw = 0, activeZone = 'city', isDead = false }) {
    const nx = focusPos && activeZone === 'city' ? focusPos.x : this._hx;
    const nz = focusPos && activeZone === 'city' ? focusPos.z : this._hz;
    const hm = this.heroineManager;
    const hp = hm && (hm.currentWorld === this.city || hm.state === 'LOST') ? hm.group.position : null;
    const mb = this.medicineBoxMission?.boxes?.find((b) => !b.collected) || null;
    const syncPoi = (poi, obj) => {
      const ok = Boolean(obj), x = ok ? obj.x : 0, z = ok ? obj.z : 0;
      if (ok === poi.ok && (!ok || (Math.abs(x - poi.x) <= 0.35 && Math.abs(z - poi.z) <= 0.35))) return false;
      poi.ok = ok; poi.x = x; poi.z = z;
      return true;
    };
    const poiChanged = syncPoi(this._heroinePoi, hp) | syncPoi(this._medPoi, mb);
    if (this._dirty || poiChanged || Math.abs(nx - this._hx) > 0.05 || Math.abs(nz - this._hz) > 0.05 ||
        Math.abs(cameraYaw - this._cYaw) > 0.004 || Math.abs(entityYaw - this._eYaw) > 0.008 || activeZone !== this._zone) {
      this._hx = nx; this._hz = nz; this._cYaw = cameraYaw; this._eYaw = entityYaw; this._zone = activeZone;
      this._dirty = true;
    }

    const hide = isDead || this.isOpen;
    this.ui.minimapWrap?.classList.toggle('hidden', hide);
    if (this.isOpen) { this._renderFullMap(); return; }
    if (!hide && this._dirty) { this._dirty = false; this._updateMinimapDOM(); }
  }

  _updateMinimapDOM() {
    const wrap = this.ui.minimapWrap, imgEl = this.ui.minimapImg, arrowEl = this.ui.minimapArrow, pinEl = this.ui.minimapPin, intEl = this.ui.minimapInterior;
    if (!wrap || !imgEl) return;
    if (!this._mmW) { this._mmW = wrap.clientWidth || 188; this._mmH = wrap.clientHeight || 118; }
    const W = this._mmW, H = this._mmH;

    if (this._zone !== 'city') {
      imgEl.classList.add('hidden'); pinEl?.classList.add('hidden');
      for (const p of this._pois) p.el?.classList.add('hidden');
      if (intEl) { intEl.textContent = this._zone === 'home' ? 'SAFE HOUSE' : 'UNDERGROUND'; intEl.classList.remove('hidden'); }
      if (arrowEl) arrowEl.style.transform = 'translate3d(-50%,-50%,0)';
      return;
    }

    imgEl.classList.remove('hidden'); intEl?.classList.add('hidden');
    const ax = W * 0.5, ay = H * 0.68, pxM = 1.05 * (W / 188), atlasPerW = ATLAS_SIZE / this.worldSize, s = pxM / atlasPerW;
    const hAx = (this._hx - this.worldMinX) * atlasPerW, hAz = (this._hz - this.worldMinZ) * atlasPerW;
    const fwdX = Math.sin(this._cYaw), fwdZ = Math.cos(this._cYaw), rightX = -fwdZ, rightZ = fwdX;
    const a = rightX * s, b = -fwdX * s, c = rightZ * s, d = -fwdZ * s;
    imgEl.style.transform = `matrix(${a.toFixed(4)},${b.toFixed(4)},${c.toFixed(4)},${d.toFixed(4)},${(ax - a * hAx - c * hAz).toFixed(2)},${(ay - b * hAx - d * hAz).toFixed(2)})`;

    if (arrowEl) {
      const efX = Math.sin(this._eYaw), efZ = Math.cos(this._eYaw);
      arrowEl.style.transform = `translate3d(-50%,-50%,0) rotate(${Math.atan2(efX * rightX + efZ * rightZ, efX * fwdX + efZ * fwdZ).toFixed(3)}rad)`;
    }

    const place = (el, wx, wz, ox, oy, clamp = true, padT = 8) => {
      if (!el) return;
      const vx = ((wx - this._hx) * rightX + (wz - this._hz) * rightZ) * pxM;
      const vy = -((wx - this._hx) * fwdX + (wz - this._hz) * fwdZ) * pxM;
      const t = Math.min(1, vx > 0 ? (W - 10 - ax) / vx : (vx < 0 ? (10 - ax) / vx : 1), vy > 0 ? (H - 6 - ay) / vy : (vy < 0 ? (padT - ay) / vy : 1));
      if (!clamp && t < 1) { el.classList.add('hidden'); return; }
      el.classList.remove('hidden');
      el.style.transform = `translate3d(${(ax + vx * t - ox).toFixed(1)}px,${(ay + vy * t - oy).toFixed(1)}px,0)`;
    };

    for (const p of this._pois) {
      if (!p.ok) p.el?.classList.add('hidden');
      else place(p.el, p.x, p.z, 6.5, 6.5, false, 9);
    }

    if (this.waypoint) {
      place(pinEl, this.waypoint.x, this.waypoint.z, 7, 16, true, 19);
      const dist = `${Math.round(Math.hypot(this.waypoint.x - this._hx, this.waypoint.z - this._hz))}m`;
      if (this.ui.minimapWpDist && dist !== this._pillDist) { this.ui.minimapWpDist.textContent = dist; this._pillDist = dist; }
      this.ui.minimapWpPill?.classList.remove('hidden');
    } else {
      pinEl?.classList.add('hidden');
      this.ui.minimapWpPill?.classList.add('hidden');
    }
  }

  _renderFullMap() {
    const mc = this.ui.worldmapCanvas;
    if (!mc) return;
    const cw = Math.max(320, mc.clientWidth | 0), ch = Math.max(240, mc.clientHeight | 0);
    const blink = (performance.now() >> 9) & 1;
    const dynKey = `${this._heroinePoi.ok ? Math.round(this._heroinePoi.x) + ',' + Math.round(this._heroinePoi.z) : 'n'}:${this._medPoi.ok ? Math.round(this._medPoi.x) + ',' + Math.round(this._medPoi.z) : 'n'}`;
    const viewKey = `${this._mapZoom.toFixed(2)}:${Math.round(this._panX)},${Math.round(this._panZ)}`;
    const key = `${cw}x${ch}:${viewKey}:${Math.round(this._hx)},${Math.round(this._hz)}:${this._eYaw.toFixed(2)}:${dynKey}:${this.waypoint ? Math.round(this.waypoint.x) + ',' + Math.round(this.waypoint.z) : 'n'}:${blink}`;
    if (key === this._fullKey) return;
    this._fullKey = key;

    if (mc.width !== cw || mc.height !== ch) { mc.width = cw; mc.height = ch; }
    const ctx = mc.getContext('2d', { alpha: false }), scale = (Math.min(cw, ch) * 0.94 / this.worldSize) * this._mapZoom;
    const cx = this.worldMinX + this.worldSize * 0.5 + this._panX, cz = this.worldMinZ + this.worldSize * 0.5 + this._panZ;
    const wToS = (wx, wz) => ({ x: cw * 0.5 + (wx - cx) * scale, y: ch * 0.5 + (wz - cz) * scale });

    ctx.fillStyle = SEA_HEX; ctx.fillRect(0, 0, cw, ch);
    const tl = wToS(this.worldMinX, this.worldMinZ);
    ctx.drawImage(this.atlasCanvas, tl.x, tl.y, this.worldSize * scale, this.worldSize * scale);

    ctx.font = '700 10px system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const p of this._pois) {
      if (!p.ok) continue;
      const pt = wToS(p.x, p.z);
      ctx.save(); ctx.translate(pt.x - 7, pt.y - 7);
      ctx.strokeStyle = '#090b10'; ctx.lineWidth = 2.4; ctx.stroke(p.p2d);
      ctx.fillStyle = p.color; ctx.fill(p.p2d); ctx.restore();
      ctx.strokeStyle = '#090b10'; ctx.lineWidth = 3; ctx.strokeText(p.label, pt.x, pt.y + 8);
      ctx.fillStyle = p.color; ctx.fillText(p.label, pt.x, pt.y + 8);
    }

    if (this.waypoint) {
      const p = wToS(this.waypoint.x, this.waypoint.z), r = 7.5;
      ctx.save(); ctx.translate(p.x, p.y);
      ctx.beginPath(); ctx.moveTo(0, r * 1.45); ctx.lineTo(-r * 0.85, -r * 0.25); ctx.arc(0, -r * 0.45, r * 0.85, Math.PI, 0, false); ctx.closePath();
      ctx.fillStyle = '#e879f9'; ctx.fill(); ctx.lineWidth = 1.8; ctx.strokeStyle = '#090b10'; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -r * 0.45, r * 0.3, 0, Math.PI * 2); ctx.fillStyle = '#fef08a'; ctx.fill();
      ctx.restore();
    }

    const ph = wToS(this._hx, this._hz);
    ctx.save(); ctx.translate(ph.x, ph.y); ctx.rotate(Math.atan2(Math.sin(this._eYaw), -Math.cos(this._eYaw)));
    ctx.globalAlpha = blink ? 1 : 0.22;
    ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(5.8, 6.5); ctx.lineTo(0, 3.2); ctx.lineTo(-5.8, 6.5); ctx.closePath();
    ctx.fillStyle = '#f8fafc'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#090b0f'; ctx.stroke(); ctx.restore();
  }

  dispose() {
    for (const [el, ev, cb, opt] of this._events) el?.removeEventListener(ev, cb, opt);
    for (const p of this._pois) p.el?.remove();
  }
}
