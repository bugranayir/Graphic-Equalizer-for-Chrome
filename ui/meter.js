/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Çıkış peak metresi + peak hold + clip LED.
 * Dikey: eğrinin sağındaki OUT şeridinde, üstünde TRIM fader'ı ile.
 *
 * Zincire girmez; offscreen'deki AnalyserNode tap'inden gelen değerleri çizer.
 * Renkler CSS token'larından okunur, tema ile birlikte değişir.
 */

import { UI } from '../config.js';
import { theme, readTheme, mix } from './theme.js';

const FLOOR_DB = -60;
const TICKS = [-6, -12, -24, -40];

export function createMeter(canvas, clipLedEl) {
  let peakDb = null;
  let holdDb = FLOOR_DB;
  let holdUntil = 0;
  let clipUntil = 0;
  let raf = null;
  let running = false;
  let expiryTimer = null;

  /** dB → 0 (taban) … 1 (0 dBFS) */
  const pos = (db) => Math.max(0, Math.min(1, (db - FLOOR_DB) / (0 - FLOOR_DB)));

  /**
   * Talep üzerine çizim: metre yalnızca yeni veri geldiğinde ve peak hold /
   * clip LED süresi dolduğunda çizilir. Sürekli rAF döngüsü boşuna CPU yiyordu.
   */
  function requestDraw() {
    if (!running || raf) return;
    raf = requestAnimationFrame(() => { raf = null; draw(); });
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const remaining = Math.max(holdUntil, clipUntil) - performance.now();
    if (remaining > 0) expiryTimer = setTimeout(requestDraw, remaining + 20);
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Zemini JS boyamaz: canvas'ın CSS background'u temayla birlikte değişiyor.
    g.clearRect(0, 0, w, h);

    const T = theme();
    const now = performance.now();

    if (peakDb !== null) {
      const fill = pos(peakDb) * h;
      // Alt uçta sönük accent, tepede warn'a doğru — seviyeyi renkle de oku.
      const grad = g.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, mix(T['--on'], T['--c-bg'], 0.3));
      grad.addColorStop(pos(-12), T['--on']);
      grad.addColorStop(pos(-6), mix(T['--on'], T['--warn'], 0.45));
      grad.addColorStop(1, T['--warn']);
      g.fillStyle = grad;
      g.fillRect(0, h - fill, w, fill);
    }

    if (now < holdUntil && holdDb > FLOOR_DB) {
      const hy = h - pos(holdDb) * h;
      g.fillStyle = T['--text'];
      g.fillRect(0, Math.min(h - 2, Math.max(0, hy - 1)), w, 2);
    } else if (now >= holdUntil) {
      holdDb = FLOOR_DB;
    }

    g.fillStyle = T['--edge'];
    TICKS.forEach((d) => g.fillRect(0, h - pos(d) * h, w, 1));

    if (clipLedEl) clipLedEl.classList.toggle('on', now < clipUntil);

    scheduleExpiry();
  }

  return {
    update({ peakDb: p, clip }) {
      peakDb = typeof p === 'number' && Number.isFinite(p) ? p : null;
      const now = performance.now();
      if (peakDb !== null && peakDb > holdDb) {
        holdDb = peakDb;
        holdUntil = now + UI.meterHoldMs;
      }
      // Clip LED bir süre yanık kalsın; tek örneklik tepe gözden kaçmasın.
      if (clip) clipUntil = now + 900;
      requestDraw();
    },
    /** Sistem teması değişti: renkleri yeniden oku ve yeniden çiz. */
    refreshTheme() { readTheme(); requestDraw(); },
    start() { running = true; requestDraw(); },
    stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      clearTimeout(expiryTimer);
      if (clipLedEl) clipLedEl.classList.remove('on');
    },
    resetClip() { clipUntil = 0; }
  };
}
