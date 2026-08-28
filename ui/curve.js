/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Eğri editörü — ürünün ana arayüzü.
 *
 * 3 EQ noktası iki eksende sürüklenir (yatay = frekans, dikey = gain).
 * HPF/LPF kesim noktaları yalnızca yatay sürüklenir; gain'leri yok.
 *
 * Eğri burada HESAPLANMAZ: offscreen'deki referans zincirinden
 * getFrequencyResponse ile gelir. Biquad matematiğini ikinci kez yazmamak
 * bilinçli bir karar — Q'nun lowpass/highpass'te dB olması gibi tuzaklar
 * iki yerde birden tekrar edilmesin.
 */

import { NODES, HPF, LPF, UI, logFreqGrid } from '../config.js';
import { theme, readTheme, readableOn } from './theme.js';
import { fmtHz, fmtDb, fmtQ } from './controls.js';

const CURVE_FREQS = logFreqGrid(UI.curvePoints);
const SPECTRUM_FREQS = logFreqGrid(UI.spectrumBins);

const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const GRID_DB = [12, 6, 0, -6, -12, -18, -24];
const HIT_RADIUS = 12;
/** Bu mesafenin altındaki hareket sürükleme değil tıklama sayılır. */
const CLICK_SLOP = 3;
/** Ekran dışı taban: sonsuz yerine sonlu, ama görüş alanının çok altında. */
const OFFSCREEN_DB = -300;
const PAD = { l: 30, r: 10, t: 10, b: 16 };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function createCurve(canvas, handlers) {
  let state = null;
  let curveDb = null;
  let sectionDb = { hpf: null, lpf: null };
  let spectrum = null;      // yumuşatılmış görüntü
  let selected = 'n0';
  let dragging = null;
  let pressOrigin = null;
  let moved = false;
  let raf = null;
  let running = false;
  let spectrumOn = false;

  /**
   * Talep üzerine çizim. Eskiden rAF kendini sürekli yeniden zamanlıyordu ve
   * hiçbir şey değişmese bile 60 Hz çiziyordu — popup açıkken sabit CPU
   * yüküydü. Artık yalnızca gerçekten bir şey değiştiğinde tek kare çiziliyor.
   */
  function requestDraw() {
    if (!running || raf) return;
    raf = requestAnimationFrame(() => { raf = null; draw(); });
  }

  const geom = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    return {
      w, h,
      pw: w - PAD.l - PAD.r,
      ph: h - PAD.t - PAD.b,
      X: (f) => PAD.l + (Math.log(f / UI.curveFreqMin) / Math.log(UI.curveFreqMax / UI.curveFreqMin)) * (w - PAD.l - PAD.r),
      Y: (db) => PAD.t + ((UI.curveDbMax - db) / (UI.curveDbMax - UI.curveDbMin)) * (h - PAD.t - PAD.b),
      invX: (x) => UI.curveFreqMin * Math.pow(UI.curveFreqMax / UI.curveFreqMin, (x - PAD.l) / (w - PAD.l - PAD.r)),
      invY: (y) => UI.curveDbMax - ((y - PAD.t) / (h - PAD.t - PAD.b)) * (UI.curveDbMax - UI.curveDbMin)
    };
  };

  /**
   * Ekrandaki tutamaklar. HPF/LPF HER ZAMAN görünür: devre dışıyken soluk
   * durur ve cevabı kesikli önizleme çizgisiyle gösterilir, böylece nereye
   * geleceğini görüp tıklayarak açabiliyorsun.
   */
  function handles(g) {
    if (!state) return [];
    const list = state.nodes.map((n, i) => ({
      id: 'n' + i, label: String(i + 1), x: g.X(n.freq), y: g.Y(n.gainDb),
      dim: !n.enabled, kind: 'node', index: i
    }));
    ['hpf', 'lpf'].forEach((which) => {
      list.push({
        id: which,
        label: which === 'hpf' ? 'H' : 'L',
        x: g.X(state[which].freq),
        y: g.Y(0),
        dim: !state[which].enabled,
        kind: 'section',
        which
      });
    });
    return list;
  }

  /* ---------------- çizim ---------------- */

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const g = geom();
    if (canvas.width !== Math.round(g.w * dpr)) {
      canvas.width = Math.round(g.w * dpr);
      canvas.height = Math.round(g.h * dpr);
    }
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, g.w, g.h);
    c.font = '9px system-ui, sans-serif';
    c.textBaseline = 'middle';

    if (spectrumOn && spectrum) drawSpectrum(c, g);
    drawGrid(c, g);
    drawSectionPreviews(c, g);
    if (curveDb) drawCurve(c, g);
    drawHandles(c, g);
    drawReadout(c, g);
  }

  /**
   * Seçili noktanın değerleri eğrinin üstünde. Panel kapalıyken de ok
   * tuşlarıyla ayar yaparken rakamı görebilmek için sürekli duruyor.
   */
  function drawReadout(c, g) {
    if (!state) return;
    const hd = handles(g).find((h) => h.id === selected);
    if (!hd) return;

    const T = theme();
    let text;
    if (hd.kind === 'node') {
      const n = state.nodes[hd.index];
      text = n.enabled
        ? `${fmtHz(n.freq)}   ${fmtDb(n.gainDb)}` + (n.type === 'peaking' ? `   Q ${fmtQ(n.q)}` : '')
        : 'devre dışı';
    } else {
      const cfg = state[hd.which];
      text = `${fmtHz(cfg.freq)}   ${cfg.slope} dB/oct`;
    }

    c.font = '10px ' + MONO;
    const padX = 6;
    const w = c.measureText(text).width + padX * 2;
    const h = 16;
    // Tutamağın üstünde; tepeye yakınsa altına düşer.
    const above = hd.y - 14 - h > PAD.t;
    let x = clamp(hd.x - w / 2, PAD.l + 2, g.w - PAD.r - w - 2);
    const y = above ? hd.y - 14 - h : hd.y + 14;

    c.fillStyle = T['--c-bg'];
    c.globalAlpha = 0.85;
    c.beginPath();
    c.roundRect(x, y, w, h, 3);
    c.fill();
    c.globalAlpha = 1;
    c.strokeStyle = T['--c-grid'];
    c.lineWidth = 1;
    c.stroke();

    c.fillStyle = T['--c-node'];
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    c.fillText(text, x + padX, y + h / 2 + 0.5);
    c.font = '9px system-ui, sans-serif';
  }

  function drawGrid(c, g) {
    const T = theme();
    GRID_DB.forEach((d) => {
      const y = g.Y(d);
      c.strokeStyle = d === 0 ? T['--c-zero'] : T['--c-grid'];
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(PAD.l, y); c.lineTo(g.w - PAD.r, y); c.stroke();
      c.fillStyle = T['--c-axis'];
      c.textAlign = 'right';
      c.fillText(String(d), PAD.l - 4, y);
    });
    GRID_FREQS.forEach((f) => {
      const x = g.X(f);
      c.strokeStyle = T['--c-grid'];
      c.beginPath(); c.moveTo(x, PAD.t); c.lineTo(x, g.h - PAD.b); c.stroke();
      c.fillStyle = T['--c-axis'];
      c.textAlign = 'center';
      c.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x, g.h - PAD.b + 7);
    });
  }

  function drawSpectrum(c, g) {
    const floor = UI.spectrumFloorDb;
    c.beginPath();
    c.moveTo(g.X(SPECTRUM_FREQS[0]), g.h - PAD.b);
    for (let i = 0; i < SPECTRUM_FREQS.length; i++) {
      const v = clamp(spectrum[i], floor, 0);
      const y = PAD.t + ((0 - v) / (0 - floor)) * g.ph;
      c.lineTo(g.X(SPECTRUM_FREQS[i]), y);
    }
    c.lineTo(g.X(SPECTRUM_FREQS[SPECTRUM_FREQS.length - 1]), g.h - PAD.b);
    c.closePath();
    c.fillStyle = theme()['--c-spec'];
    c.fill();
  }

  /**
   * Devre dışı HPF/LPF'nin cevabı kesikli ve soluk. Devredeyken çizilmez —
   * zaten ana eğrinin içinde.
   */
  function drawSectionPreviews(c, g) {
    if (!state) return;
    const T = theme();
    c.save();
    c.beginPath();
    c.rect(PAD.l, PAD.t, g.pw, g.ph);
    c.clip();
    c.setLineDash([3, 3]);
    c.lineWidth = 1;
    c.strokeStyle = T['--c-bypass'];

    ['hpf', 'lpf'].forEach((which) => {
      const db = sectionDb[which];
      if (!db || state[which].enabled) return;
      c.beginPath();
      for (let i = 0; i < CURVE_FREQS.length; i++) {
        const x = g.X(CURVE_FREQS[i]);
        const y = g.Y(clamp(db[i], OFFSCREEN_DB, -OFFSCREEN_DB));
        i ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      c.stroke();
    });

    c.setLineDash([]);
    c.restore();
  }

  function drawCurve(c, g) {
    // Eğri eksen sınırına KIRPILMAZ. Kırpınca HPF/LPF'nin dik inişi tabanda
    // yatay bir çizgiye dönüşüp "duvara çarpmış" gibi görünüyordu. Bunun
    // yerine çizim alanına clip uygulanıp eğrinin görüş dışına taşmasına
    // izin veriliyor — iniş dik kalıyor.
    c.save();
    c.beginPath();
    c.rect(PAD.l, PAD.t, g.pw, g.ph);
    c.clip();

    const T = theme();
    c.strokeStyle = state && state.bypass ? T['--c-bypass'] : T['--c-curve'];
    c.lineWidth = 2;
    c.beginPath();
    for (let i = 0; i < CURVE_FREQS.length; i++) {
      const x = g.X(CURVE_FREQS[i]);
      // -Infinity gelirse canvas NaN'a düşer; sonlu ama ekran dışı bir tabana sabitle.
      const y = g.Y(clamp(curveDb[i], OFFSCREEN_DB, -OFFSCREEN_DB));
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    }
    c.stroke();
    c.restore();
  }

  function drawHandles(c, g) {
    const T = theme();
    handles(g).forEach((hd) => {
      const isSel = hd.id === selected;
      const r = isSel ? 8 : 6.5;

      // Seçim yalnızca renkle değil, boyut ve halka ile de ayrışıyor.
      const fill = hd.dim
        ? T['--c-node-off']
        : hd.kind === 'section'
          ? T['--c-filt']
          : isSel ? T['--c-node-sel'] : T['--c-node'];

      c.beginPath();
      c.arc(hd.x, hd.y, r, 0, Math.PI * 2);
      c.fillStyle = fill;
      c.fill();

      if (isSel) {
        c.strokeStyle = T['--c-node'];
        c.lineWidth = 1.5;
        c.beginPath(); c.arc(hd.x, hd.y, r + 3, 0, Math.PI * 2); c.stroke();
      }

      c.fillStyle = readableOn(fill);
      c.font = 'bold 9px system-ui, sans-serif';
      c.textAlign = 'center';
      c.fillText(hd.label, hd.x, hd.y + 0.5);
      c.font = '9px system-ui, sans-serif';
    });
  }

  /* ---------------- etkileşim ---------------- */

  function pick(px, py) {
    const g = geom();
    let best = null;
    let bestD = HIT_RADIUS;
    handles(g).forEach((hd) => {
      const d = Math.hypot(hd.x - px, hd.y - py);
      if (d <= bestD) { bestD = d; best = hd; }
    });
    return best;
  }

  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  canvas.addEventListener('pointerdown', (ev) => {
    const { x, y } = localPoint(ev);
    const hit = pick(x, y);
    if (!hit) return;
    selected = hit.id;
    dragging = hit;
    pressOrigin = { x, y };
    moved = false;
    canvas.setPointerCapture(ev.pointerId);
    handlers.onSelect(hit.id);
    requestDraw();
    ev.preventDefault();
  });

  canvas.addEventListener('pointermove', (ev) => {
    const { x, y } = localPoint(ev);
    if (!dragging) {
      canvas.style.cursor = pick(x, y) ? 'grab' : 'default';
      return;
    }
    if (pressOrigin && Math.hypot(x - pressOrigin.x, y - pressOrigin.y) > CLICK_SLOP) moved = true;
    canvas.style.cursor = 'grabbing';
    const g = geom();
    if (dragging.kind === 'node') {
      handlers.onNodeDrag(dragging.index, {
        freq: clamp(g.invX(x), NODES.freqMin, NODES.freqMax),
        gainDb: clamp(g.invY(y), NODES.gainMin, NODES.gainMax)
      });
    } else {
      const range = dragging.which === 'hpf' ? HPF : LPF;
      handlers.onSectionDrag(dragging.which, clamp(g.invX(x), range.min, range.max));
    }
    requestDraw();
  });

  const endDrag = (ev) => {
    if (!dragging) return;
    // Yerinde bırakıldıysa bu bir sürükleme değil, tıklamaydı.
    if (!moved && handlers.onNodeClick) {
      const g = geom();
      const hd = handles(g).find((h) => h.id === dragging.id);
      if (hd) handlers.onNodeClick(dragging.id, { x: hd.x, y: hd.y });
    }
    dragging = null;
    pressOrigin = null;
    canvas.style.cursor = 'default';
    if (ev && ev.pointerId !== undefined && canvas.hasPointerCapture(ev.pointerId)) {
      canvas.releasePointerCapture(ev.pointerId);
    }
  };
  /** Çift tıklama tutamağı varsayılana döndürür (Pro-Q mantığı). */
  canvas.addEventListener('dblclick', (ev) => {
    const { x, y } = localPoint(ev);
    const hit = pick(x, y);
    if (!hit || !handlers.onHandleDoubleClick) return;
    handlers.onHandleDoubleClick(hit.id);
    ev.preventDefault();
  });

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  return {
    requestDraw,
    /** Bir tutamağın canvas içindeki konumu — paneli çapalamak için. */
    handlePosition(id) {
      const g = geom();
      const hd = handles(g).find((h) => h.id === id);
      return hd ? { x: hd.x, y: hd.y } : { x: g.w / 2, y: g.h / 2 };
    },
    /** Sistem teması değişti: renkleri yeniden oku ve yeniden çiz. */
    refreshTheme() { readTheme(); requestDraw(); },
    setState(s) { state = s; requestDraw(); },
    setCurve(db) { curveDb = db; requestDraw(); },
    setSectionPreview(hpf, lpf) { sectionDb = { hpf, lpf }; requestDraw(); },
    setSpectrum(bins) {
      if (!spectrum || spectrum.length !== bins.length) {
        spectrum = Float32Array.from(bins);
        return;
      }
      // Görsel yumuşatma popup tarafında: analyser'ın kendi smoothing'i
      // ölçüm doğruluğu için kapalı tutuluyor.
      for (let i = 0; i < bins.length; i++) {
        spectrum[i] = spectrum[i] * 0.6 + bins[i] * 0.4;
      }
      requestDraw();
    },
    setSpectrumEnabled(v) { spectrumOn = v; if (!v) spectrum = null; requestDraw(); },
    setSelected(id) { selected = id; requestDraw(); },
    getSelected() { return selected; },
    start() { running = true; requestDraw(); },
    stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = null;
    }
  };
}
