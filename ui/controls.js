/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/** Küçük kontrol bileşenleri. Hepsi klavye ve ARIA ile çalışır. */

export const fmtHz = (v) =>
  v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz';
export const fmtDb = (v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';
export const fmtQ = (v) => v.toFixed(2);

/**
 * Yatay slider + sayısal gösterge.
 * log:true ise slider konumu logaritmik eşlenir — frekans ve Q için şart,
 * yoksa kullanışlı bölge slider'ın bir ucunda sıkışır.
 */
export function makeRange({ label, min, max, step = 1, value, log = false, fmt, onInput, ariaUnit }) {
  const root = document.createElement('div');
  root.className = 'ctl';

  const lab = document.createElement('label');
  lab.textContent = label;
  const input = document.createElement('input');
  input.type = 'range';
  const out = document.createElement('output');

  const toPos = (v) => (log ? Math.round(1000 * Math.log(v / min) / Math.log(max / min)) : v);
  const toVal = (p) => (log ? min * Math.pow(max / min, p / 1000) : Number(p));

  if (log) { input.min = '0'; input.max = '1000'; input.step = '1'; }
  else { input.min = String(min); input.max = String(max); input.step = String(step); }

  const id = 'r' + Math.random().toString(36).slice(2, 8);
  input.id = id;
  lab.htmlFor = id;

  const paint = (v) => {
    out.textContent = fmt(v);
    // Ekran okuyucu slider'ın ham konumunu değil gerçek değeri duymalı.
    input.setAttribute('aria-valuetext', fmt(v) + (ariaUnit ? ' ' + ariaUnit : ''));
  };

  input.value = String(toPos(value));
  paint(value);

  input.addEventListener('input', () => {
    const v = toVal(input.value);
    paint(v);
    onInput(v);
  });

  root.append(lab, input, out);
  return {
    root,
    input,
    set(v) { input.value = String(toPos(v)); paint(v); },
    setDisabled(d, reason = '') {
      input.disabled = d;
      root.classList.toggle('disabled', d);
      root.title = d ? reason : '';
    }
  };
}

/** LED'li push button. role=switch, aria-checked ile erişilebilir. */
export function makeLed(text, checked, onToggle, { small = false, title = '' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'led-btn' + (small ? ' small' : '');
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(checked));
  if (title) b.title = title;

  const led = document.createElement('span');
  led.className = 'led';
  led.setAttribute('aria-hidden', 'true');
  const span = document.createElement('span');
  span.textContent = text;
  b.append(led, span);

  b.addEventListener('click', () => {
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next));
    onToggle(next);
  });

  return Object.assign(b, {
    setChecked(v) { b.setAttribute('aria-checked', String(v)); }
  });
}

export function makeSelect(options, value, onChange, ariaLabel) {
  const s = document.createElement('select');
  if (ariaLabel) s.setAttribute('aria-label', ariaLabel);
  options.forEach(([v, t]) => {
    const o = document.createElement('option');
    o.value = String(v);
    o.textContent = t;
    if (String(v) === String(value)) o.selected = true;
    s.append(o);
  });
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

/**
 * Filtre şekli tuşları (Pro-Q mantığı): seçici yerine küçük simge tuşları,
 * aktif olan LED'li tuşlar gibi parlıyor. Şekil zaten eğride görüneceği için
 * simge yalnızca hangi tipin seçili olduğunu söylemek zorunda.
 */
export const GLYPHS = {
  lowshelf: { d: 'M1 3 H6 C9 3 9 11 12 11 H23', title: 'Low shelf' },
  peaking: { d: 'M1 11 H6 C8 11 8 3 12 3 C16 3 16 11 18 11 H23', title: 'Bell' },
  highshelf: { d: 'M1 11 H12 C15 11 15 3 18 3 H23', title: 'High shelf' },
  highpass: { d: 'M1 13 C5 13 6 3 11 3 H23', title: 'Low cut' },
  lowpass: { d: 'M1 3 H13 C18 3 19 13 23 13', title: 'High cut' }
};

function glyphSvg(key) {
  const g = GLYPHS[key];
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 14');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', g.d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/** Tek başına, tıklanamayan şekil rozeti (HPF/LPF panelinde). */
export function makeGlyphBadge(key) {
  const span = document.createElement('span');
  span.className = 'glyph-badge';
  span.title = GLYPHS[key].title;
  span.append(glyphSvg(key));
  return span;
}

/** options: [[value, glyphKey], ...] */
export function makeGlyphGroup(options, value, onChange, ariaLabel) {
  const wrap = document.createElement('div');
  wrap.className = 'glyphs';
  wrap.setAttribute('role', 'group');
  if (ariaLabel) wrap.setAttribute('aria-label', ariaLabel);

  const buttons = [];
  options.forEach(([val, key]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'glyph-btn';
    b.title = GLYPHS[key].title;
    b.setAttribute('aria-label', GLYPHS[key].title);
    b.setAttribute('aria-pressed', String(val === value));
    b.append(glyphSvg(key));
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      onChange(val);
    });
    buttons.push(b);
    wrap.append(b);
  });

  return Object.assign(wrap, {
    setValue(v) {
      options.forEach(([val], i) => buttons[i].setAttribute('aria-pressed', String(val === v)));
    }
  });
}

/** İki-üç seçenekli kompakt metin grubu (12 / 24 dB/oct gibi). */
export function makeSegment(options, value, onChange, ariaLabel) {
  const wrap = document.createElement('div');
  wrap.className = 'segment';
  wrap.setAttribute('role', 'group');
  if (ariaLabel) wrap.setAttribute('aria-label', ariaLabel);

  const buttons = [];
  options.forEach(([val, text]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.setAttribute('aria-pressed', String(String(val) === String(value)));
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      onChange(val);
    });
    buttons.push(b);
    wrap.append(b);
  });

  return Object.assign(wrap, {
    setValue(v) {
      options.forEach(([val], i) =>
        buttons[i].setAttribute('aria-pressed', String(String(val) === String(v))));
    }
  });
}
