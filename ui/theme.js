/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Canvas renkleri CSS'ten okunur.
 *
 * Neden: tema prefers-color-scheme ile değişiyor ve canvas'a CSS uygulanamıyor.
 * Renkleri JS'te sabitlemek, gövde açık temaya geçerken eğrinin eski renklerde
 * kalması demekti. Tek kaynak popup.css'teki --c-* token'ları.
 */

const FALLBACK = {
  '--c-bg': '#0f1114',
  '--c-grid': '#1f2329',
  '--c-zero': '#3d4450',
  '--c-axis': '#7c848e',
  '--c-curve': '#24e07a',
  '--c-bypass': '#4a5058',
  '--c-spec': 'rgba(36,224,122,0.14)',
  '--c-node': '#e8eaec',
  '--c-node-sel': '#24e07a',
  '--c-node-off': '#5a616b',
  '--c-filt': '#5aa9ff',
  '--on': '#24e07a',
  '--warn': '#ff6b5e',
  '--text': '#e8eaec',
  '--edge': '#2f343c',
  '--dim': '#949ba5'
};

let cache = null;

export function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  cache = {};
  for (const key of Object.keys(FALLBACK)) {
    cache[key] = cs.getPropertyValue(key).trim() || FALLBACK[key];
  }
  return cache;
}

export function theme() {
  return cache || readTheme();
}

export function clearThemeCache() {
  cache = null;
}

/** '#rrggbb' → [r,g,b]. Kısa veya geçersiz değerde null. */
function parseHex(hex) {
  const h = String(hex).trim().replace('#', '');
  if (h.length !== 6) return null;
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** İki hex rengi karıştırır. canvas'ta color-mix() yerine — sonuç deterministik. */
export function mix(a, b, t) {
  const A = parseHex(a);
  const B = parseHex(b);
  if (!A || !B) return a;
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Zemin açıksa koyu, koyuysa açık yazı — küçük rakamlar okunur kalsın. */
export function readableOn(hex) {
  const c = parseHex(hex);
  const t = theme();
  if (!c) return t['--c-bg'];
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return lum > 140 ? t['--c-bg'] : t['--c-node'];
}
