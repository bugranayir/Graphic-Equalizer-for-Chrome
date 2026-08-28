/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Popup — eğri editörü, LED butonlar, metre, spektrum ve ölçüm paneli.
 *
 * Parametreler Port üzerinden gider: sürükleme sırasında
 * ~60 Hz akıyorlar ve sendMessage kullanılsa her mesaj service worker'ı
 * uyandırırdı. Popup kapanınca port düşer, metre/spektrum kendiliğinden durur.
 */

import { NODES, HPF, LPF, SLOPE, OUTPUT, UI, isCapturableUrl } from './config.js';
import {
  makeRange, makeLed, makeSegment, makeGlyphGroup, makeGlyphBadge,
  fmtHz, fmtDb, fmtQ
} from './ui/controls.js';
import { createCurve } from './ui/curve.js';
import { createMeter } from './ui/meter.js';

const $ = (id) => document.getElementById(id);
const el = {
  site: $('site'), power: $('power'), powerLabel: $('power-label'), error: $('error'),
  curve: $('curve'), meter: $('meter'), clip: $('clip'), clear: $('clear'),
  preset: $('cell-preset'), tabs: $('cell-tabs'), stripTabs: $('strip-tabs'),
  stage: $('stage'), nodePop: $('node-pop'), trim: $('trim'), trimVal: $('trim-val'),
  srStatus: $('sr-status')
};

let activeTab = null;
let capturing = false;
let busy = false;
let state = null;
let selectedNode = 0;
/** Eğri üzerinde seçili öğe: 'n0'|'n1'|'n2'|'hpf'|'lpf' */
let selectedId = 'n0';
let spectrumOn = true;
let port = null;
let presets = { factory: [], user: [] };
let capturedTabs = [];
let activePreset = '';

const ui = { master: {}, panel: {}, trim: null };
const curve = createCurve(el.curve, {
  onSelect: onCurveSelect,
  // Tıklanan her tutamak (nokta ya da HPF/LPF) kendi panelini açar.
  // Kapatma X ile veya Esc ile: panel açıkken de süpürme yapılabilsin.
  onNodeClick: () => openPanel(),
  onNodeDrag: (i, patch) => {
    applyLocalNode(i, patch);
    sendParam('n' + i, { kind: 'node', index: i, patch });
    requestReposition();
  },
  onSectionDrag: (which, freq) => {
    state[which].freq = freq;
    const pn = ui.panel;
    if (panelOpen && pn.kind === 'section' && pn.which === which
        && document.activeElement !== pn.freq.input) {
      pn.freq.set(freq);
    }
    sendParam(which + 'f', { kind: which, patch: { freq } });
    requestReposition();
  },

  /** Çift tıklama: nokta 0 dB'ye, filtre varsayılan frekansına döner. */
  onHandleDoubleClick: (id) => {
    if (id === 'hpf' || id === 'lpf') {
      const def = id === 'hpf' ? HPF.default : LPF.default;
      state[id].freq = def;
      const pn = ui.panel;
      if (panelOpen && pn.kind === 'section' && pn.which === id) pn.freq.set(def);
      sendParam(id + 'f', { kind: id, patch: { freq: def } });
    } else {
      const i = Number(id.slice(1));
      applyLocalNode(i, { gainDb: 0 });
      if (panelOpen && ui.panel.kind === 'node' && i === selectedNode) ui.panel.gain.set(0);
      sendParam('n' + i, { kind: 'node', index: i, patch: { gainDb: 0 } });
    }
    requestReposition();
    announce();
  }
});
const meter = createMeter(el.meter, el.clip);

const showError = (m) => { el.error.textContent = m; el.error.hidden = false; };
const clearError = () => {
  el.error.textContent = '';
  el.error.classList.remove('info');
  el.error.hidden = true;
};

/** Bilgi mesajı hata gibi görünmesin; kendiliğinden sönsün. */
function showNotice(message, level) {
  el.error.textContent = message;
  el.error.classList.toggle('info', level !== 'error');
  el.error.hidden = false;
  if (level === 'error') return;
  setTimeout(() => { if (el.error.textContent === message) clearError(); }, 5000);
}

/** Yakalı sekme çipleri — her biri kendi sekmesini bırakabilir. */
function renderTabs() {
  el.stripTabs.hidden = capturedTabs.length === 0;
  if (!capturedTabs.length) { el.tabs.innerHTML = ''; return; }

  el.tabs.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'chips';

  capturedTabs.forEach((info) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const name = document.createElement('span');
    name.textContent = info.label;
    name.title = info.label;
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = '×';
    stop.setAttribute('aria-label', info.label + ' yakalamasını durdur');
    stop.addEventListener('click', async () => {
      try { await toBg('capture:stop', { tabId: info.tabId }); }
      catch (err) { showNotice(err.message || String(err), 'error'); }
    });
    chip.append(name, stop);
    wrap.append(chip);
  });

  el.tabs.append(cap('AKTİF'), wrap);
}

/** Power butonu gerçeği listeden okusun: sekme dışarıdan da düşebiliyor. */
function syncPowerFromTabs() {
  capturing = Boolean(activeTab) && capturedTabs.some((t) => t.tabId === activeTab.id);
  renderPower();
}
const toBg = (type, payload) => chrome.runtime.sendMessage({ target: 'background', type, payload });

/* ------------------------------------------------------------------ */
/* Port                                                                */
/* ------------------------------------------------------------------ */

const pending = new Map();
let flushTimer = null;

function sendParam(key, payload) {
  curve.requestDraw();
  announce();
  pending.set(key, payload);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    pending.forEach((p) => port && port.postMessage({ t: 'param', payload: p }));
    pending.clear();
  }, Math.round(1000 / UI.paramMsgHz));
}

let reconnectTries = 0;

function connectPort(tabId) {
  port = chrome.runtime.connect({ name: 'eq-stream' });

  /**
   * Offscreen doküman altımızdan kapanabilir (son sekme DISABLE edildiğinde
   * olabiliyordu). Port düşerse arayüz sessizce ölü kalmasın: dokümanı
   * yeniden kurup bağlan. Deneme sayısı sınırlı, sonsuz döngüye girmesin.
   */
  port.onDisconnect.addListener(async () => {
    port = null;
    if (document.hidden || reconnectTries >= 3) return;
    reconnectTries++;
    try {
      await toBg('capture:ensure-offscreen', {});
      built = false;
      connectPort(tabId);
    } catch (err) {
      showError('Bağlantı koptu: ' + (err.message || String(err)));
    }
  });

  port.onMessage.addListener((m) => {
    switch (m.t) {
      case 'state': reconnectTries = 0; state = m.state; curve.setState(state); syncControls(); break;
      case 'curve':
        curve.setCurve(m.db);
        curve.setSectionPreview(m.hpf, m.lpf);
        break;
      case 'meter': meter.update(m); break;
      case 'spectrum': curve.setSpectrum(m.bins); break;
      case 'presets': presets = { factory: m.factory, user: m.user }; buildPresetCell(); break;
      // Bu mesaj her parametre değişiminde geliyor; sürükleme sırasında
      // saniyede 60 kez DOM kurmamak için yalnızca gerçekten değiştiyse.
      case 'preset-active':
        if (m.id !== activePreset) { activePreset = m.id; buildPresetCell(); }
        break;
      case 'error': showError(m.message); break;
      case 'notice': showNotice(m.message, m.level); break;
      case 'tabs': capturedTabs = m.list || []; renderTabs(); syncPowerFromTabs(); break;
    }
  });
  port.postMessage({ t: 'sub', tabId, spectrum: spectrumOn });
}

/* ------------------------------------------------------------------ */
/* Kontroller                                                          */
/* ------------------------------------------------------------------ */

function cap(text) {
  const s = document.createElement('span');
  s.className = 'cap';
  s.textContent = text;
  return s;
}

function closeButton() {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn icon';
  b.textContent = '\u2715';
  b.setAttribute('aria-label', 'Paneli kapat');
  b.addEventListener('click', () => { closePanel(); el.curve.focus(); });
  return b;
}

/* ---- Nokta paneli ---- */

function buildNodePanel() {
  const i = selectedNode;
  const n = state.nodes[i];
  const host = el.nodePop;
  host.innerHTML = '';

  const led = makeLed('ON', n.enabled, (v) => {
    state.nodes[i].enabled = v;
    sendParam('n' + i, { kind: 'node', index: i, patch: { enabled: v } });
  }, { small: true, title: 'Noktayı devre dışı bırak (0 dB = tam bypass)' });

  const glyphs = makeGlyphGroup(
    NODES.types.map((ty) => [ty, ty]), n.type,
    (v) => {
      state.nodes[i].type = v;
      port.postMessage({ t: 'param', payload: { kind: 'nodeType', index: i, type: v } });
      refreshQDisabled();
    },
    'Filtre şekli'
  );

  const freq = makeRange({
    label: 'F', min: NODES.freqMin, max: NODES.freqMax, value: n.freq, log: true, fmt: fmtHz,
    onInput: (v) => { state.nodes[i].freq = v; sendParam('n' + i, { kind: 'node', index: i, patch: { freq: v } }); }
  });
  const gain = makeRange({
    label: 'G', min: NODES.gainMin, max: NODES.gainMax, step: 0.1, value: n.gainDb, fmt: fmtDb,
    onInput: (v) => { state.nodes[i].gainDb = v; sendParam('n' + i, { kind: 'node', index: i, patch: { gainDb: v } }); }
  });
  const q = makeRange({
    label: 'Q', min: NODES.qMin, max: NODES.qMax, value: n.q, log: true, fmt: fmtQ,
    onInput: (v) => { state.nodes[i].q = v; sendParam('n' + i, { kind: 'node', index: i, patch: { q: v } }); }
  });

  const head = document.createElement('div');
  head.className = 'node-pop-head';
  head.append(cap('NODE ' + (i + 1)), led, closeButton());

  ui.panel = { kind: 'node', led, glyphs, freq, gain, q };
  host.append(head, glyphs, freq.root, gain.root, q.root);
  refreshQDisabled();
}

/* ---- HPF / LPF paneli ---- */

function buildSectionPanel(which) {
  const cfg = state[which];
  const range = which === 'hpf' ? HPF : LPF;
  const host = el.nodePop;
  host.innerHTML = '';

  const led = makeLed('IN', cfg.enabled, (v) => {
    state[which].enabled = v;
    sendParam(which + 'e', { kind: which, patch: { enabled: v } });
  }, { small: true, title: which.toUpperCase() + ' devreye al / çıkar' });

  const freq = makeRange({
    label: 'F', min: range.min, max: range.max, value: cfg.freq, log: true, fmt: fmtHz,
    onInput: (v) => { state[which].freq = v; sendParam(which + 'f', { kind: which, patch: { freq: v } }); }
  });
  freq.input.setAttribute('aria-label', which.toUpperCase() + ' frekans');

  const slope = makeSegment(
    SLOPE.options.map((s) => [s, s + ' dB/oct']), cfg.slope,
    (v) => sendParam(which + 's', { kind: which, patch: { slope: Number(v) } }),
    which.toUpperCase() + ' eğim'
  );

  const head = document.createElement('div');
  head.className = 'node-pop-head';
  head.append(
    cap(which.toUpperCase()),
    makeGlyphBadge(which === 'hpf' ? 'highpass' : 'lowpass'),
    led,
    closeButton()
  );

  ui.panel = { kind: 'section', which, led, freq, slope };
  host.append(head, freq.root, slope);
}

/* ---- Panel yaşam döngüsü ---- */

let panelOpen = false;
let panelFor = null;

function buildPanel() {
  if (selectedId === 'hpf' || selectedId === 'lpf') buildSectionPanel(selectedId);
  else buildNodePanel();
}

function openPanel() {
  // Zaten aynı öğe için açıksa yeniden kurma: çift tıklamada panel iki kez
  // kurulup odağı geri çalıyordu.
  if (panelOpen && panelFor === selectedId) { positionPanel(); return; }
  buildPanel();
  el.nodePop.hidden = false;
  panelOpen = true;
  panelFor = selectedId;
  positionPanel();
  const first = el.nodePop.querySelector('input, button, select');
  if (first) first.focus();
}

function closePanel() {
  el.nodePop.hidden = true;
  panelOpen = false;
  panelFor = null;
  ui.panel = {};
}

/**
 * Panel açıkken tutamak hareket ederse peşinden gelsin. Sürükleme işaretçi
 * hızında olay ürettiği için her harekette yeniden ölçüm yapmak yerine
 * kare başına bir kez konumlandırılıyor.
 */
let repositionPending = false;
function requestReposition() {
  if (!panelOpen || repositionPending) return;
  repositionPending = true;
  requestAnimationFrame(() => {
    repositionPending = false;
    if (panelOpen) positionPanel();
  });
}

/** Paneli tutamağın yanına koyar, sahne dışına taşmayacak şekilde kırpar. */
function positionPanel() {
  const anchor = curve.handlePosition(selectedId);
  const popW = el.nodePop.offsetWidth;
  const popH = el.nodePop.offsetHeight;
  const sw = el.stage.clientWidth;
  const sh = el.stage.clientHeight;
  const ax = el.curve.offsetLeft + anchor.x;
  const ay = el.curve.offsetTop + anchor.y;

  let top = ay + 18;
  if (top + popH > sh - 4) top = ay - popH - 18;
  top = Math.max(4, Math.min(top, sh - popH - 4));
  const left = Math.max(4, Math.min(ax - popW / 2, sw - popW - 4));

  el.nodePop.style.left = left + 'px';
  el.nodePop.style.top = top + 'px';
}

document.addEventListener('pointerdown', (ev) => {
  if (!panelOpen) return;
  if (el.nodePop.contains(ev.target) || el.curve.contains(ev.target)) return;
  closePanel();
});

/** Web Audio shelf filtrelerinde Q etkisiz; kontrol pasifleşir. */
function refreshQDisabled() {
  if (!ui.panel || ui.panel.kind !== 'node' || !ui.panel.q) return;
  const isShelf = state.nodes[selectedNode].type !== 'peaking';
  ui.panel.q.setDisabled(isShelf, 'Web Audio shelf filtrelerinde Q etkisizdir');
}

/* ---- OUT şeridindeki TRIM fader'ı ---- */

function buildTrim() {
  el.trim.min = String(OUTPUT.trimMin);
  el.trim.max = String(OUTPUT.trimMax);
  el.trim.step = '0.5';

  const paint = (v) => {
    el.trimVal.textContent = fmtDb(v);
    el.trim.setAttribute('aria-valuetext', fmtDb(v));
  };

  el.trim.value = String(state.outputTrimDb);
  paint(state.outputTrimDb);

  el.trim.addEventListener('input', () => {
    const v = Number(el.trim.value);
    state.outputTrimDb = v;
    paint(v);
    sendParam('tr', { kind: 'trim', value: v });
  });

  // Çift tıklama fader'ı 0 dB'ye getirir — noktalardaki davranışla aynı.
  el.trim.addEventListener('dblclick', () => {
    state.outputTrimDb = OUTPUT.trimDefault;
    el.trim.value = String(OUTPUT.trimDefault);
    paint(OUTPUT.trimDefault);
    sendParam('tr', { kind: 'trim', value: OUTPUT.trimDefault });
  });

  ui.trim = { input: el.trim, set: (v) => { el.trim.value = String(v); paint(v); } };
}

/* ---- Preset satırı (BYPASS ve SPECTRUM da burada) ---- */

function buildPresetCell() {
  const host = el.preset;
  if (!host) return;
  host.innerHTML = '';

  const bypass = makeLed('BYPASS', state.bypass, (v) => {
    state.bypass = v;
    sendParam('bp', { kind: 'bypass', value: v });
  }, { small: true, title: 'Master bypass — A/B (kısayol: B)' });

  const spec = makeLed('SPECTRUM', spectrumOn, (v) => {
    spectrumOn = v;
    curve.setSpectrumEnabled(v);
    port.postMessage({ t: 'spectrum', on: v });
  }, { small: true, title: 'Canlı spektrum analizi' });

  const sel = document.createElement('select');
  sel.setAttribute('aria-label', 'Preset seç');
  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = '— preset —';
  sel.append(blank);

  const group = (label, items) => {
    if (!items.length) return;
    const g = document.createElement('optgroup');
    g.label = label;
    items.forEach((pr) => {
      const o = document.createElement('option');
      o.value = pr.id;
      o.textContent = pr.name;
      g.append(o);
    });
    sel.append(g);
  };
  group('Hazır', presets.factory);
  group('Kendi preset\'lerim', presets.user);
  sel.value = activePreset;

  sel.addEventListener('change', () => {
    if (!sel.value || !port) return;
    activePreset = sel.value;
    port.postMessage({ t: 'preset-load', id: sel.value });
  });

  const name = document.createElement('input');
  name.type = 'text';
  name.placeholder = 'ad';
  name.maxLength = 40;
  name.setAttribute('aria-label', 'Kaydedilecek preset adı');

  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'btn';
  save.textContent = 'SAVE';
  save.addEventListener('click', () => {
    if (!port) return;
    clearError();
    port.postMessage({ t: 'preset-save', name: name.value });
    name.value = '';
  });

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'btn';
  del.textContent = 'DEL';
  del.disabled = !presets.user.some((pr) => pr.id === activePreset);
  del.addEventListener('click', () => {
    if (!port) return;
    clearError();
    port.postMessage({ t: 'preset-delete', id: activePreset });
  });

  ui.master = { bypass, spec };
  host.append(bypass, spec, document.createElement('span'), cap('PRESET'), sel, name, save, del);
  host.children[2].className = 'divider';
}

/* ---- Senkron ---- */

let built = false;

/** Offscreen'den gelen state ile kontrolleri hizala — sürüklenen kontrole dokunma. */
function syncControls() {
  if (!state) return;

  if (!built) {
    built = true;
    buildPresetCell();
    buildTrim();
    curve.setSelected(selectedId);
    return;
  }

  const notFocused = (c) => c && document.activeElement !== c.input;

  if (ui.master.bypass) ui.master.bypass.setChecked(state.bypass);
  if (ui.trim && notFocused(ui.trim)) ui.trim.set(state.outputTrimDb);

  // Panel yalnızca açıkken var; kapalıysa senkronlanacak kontrol yok.
  const pn = ui.panel;
  if (!panelOpen || !pn || !pn.kind) return;

  if (pn.kind === 'node') {
    const n = state.nodes[selectedNode];
    pn.led.setChecked(n.enabled);
    pn.glyphs.setValue(n.type);
    if (notFocused(pn.freq)) pn.freq.set(n.freq);
    if (notFocused(pn.gain)) pn.gain.set(n.gainDb);
    if (notFocused(pn.q)) pn.q.set(n.q);
    refreshQDisabled();
  } else {
    const cfg = state[pn.which];
    pn.led.setChecked(cfg.enabled);
    pn.slope.setValue(cfg.slope);
    if (notFocused(pn.freq)) pn.freq.set(cfg.freq);
  }
}

function applyLocalNode(i, patch) {
  Object.assign(state.nodes[i], patch);
  const pn = ui.panel;
  if (i !== selectedNode || !panelOpen || !pn || pn.kind !== 'node') return;
  if (patch.freq !== undefined && document.activeElement !== pn.freq.input) pn.freq.set(patch.freq);
  if (patch.gainDb !== undefined && document.activeElement !== pn.gain.input) pn.gain.set(patch.gainDb);
}

/* ---- Seçim ---- */

function onCurveSelect(id) {
  if (id === selectedId) return;
  selectedId = id;
  if (id.startsWith('n')) selectedNode = Number(id.slice(1));
  if (panelOpen) { buildPanel(); panelFor = id; positionPanel(); }
  announce();
}

function selectTarget(id) {
  selectedId = id;
  if (id.startsWith('n')) selectedNode = Number(id.slice(1));
  curve.setSelected(id);
  if (panelOpen) { buildPanel(); panelFor = id; positionPanel(); }
  announce();
}

/**
 * Canvas'ın içeriği ekran okuyucuya görünmüyor; seçili öğenin durumunu
 * sesli bildiren tek yer burası. Sürükleme sırasında saniyede onlarca kez
 * konuşmasın diye geciktiriliyor.
 */
let announceTimer = null;
function announce() {
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    if (!state || !el.srStatus) return;
    if (selectedId === 'hpf' || selectedId === 'lpf') {
      const cfg = state[selectedId];
      el.srStatus.textContent = `${selectedId.toUpperCase()}, ${cfg.enabled ? 'devrede' : 'devre dışı'}, ` +
        `${fmtHz(cfg.freq)}, ${cfg.slope} desibel bölü oktav`;
      return;
    }
    const n = state.nodes[selectedNode];
    const ty = n.type === 'peaking' ? 'bell' : n.type === 'lowshelf' ? 'low shelf' : 'high shelf';
    el.srStatus.textContent = n.enabled
      ? `Nokta ${selectedNode + 1}, ${ty}, ${fmtHz(n.freq)}, ${fmtDb(n.gainDb)}, Q ${fmtQ(n.q)}`
      : `Nokta ${selectedNode + 1}, devre dışı`;
  }, 400);
}

/* ------------------------------------------------------------------ */
/* Klavye                                                             */
/* ------------------------------------------------------------------ */

const FINE_F = Math.pow(2, 1 / 24);
const COARSE_F = Math.pow(2, 1 / 6);

document.addEventListener('keydown', (ev) => {
  const tag = ev.target.tagName;
  // BUTTON da dışarıda: odaklı bir butonda Space/Enter kendi işini yapmalı,
  // hem butonu tetikleyip hem kısayolu çalıştırmamalı.
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
  if (!state) return;

  if (ev.key === 'Escape' && panelOpen) {
    closePanel();
    el.curve.focus();
    ev.preventDefault();
    return;
  }

  const isSection = selectedId === 'hpf' || selectedId === 'lpf';

  const n = state.nodes[selectedNode];

  /** Frekans hem noktalarda hem HPF/LPF'de çalışır; gain yalnızca noktalarda. */
  const step = (mul) => {
    if (isSection) {
      const range = selectedId === 'hpf' ? HPF : LPF;
      const f = Math.min(range.max, Math.max(range.min, state[selectedId].freq * mul));
      state[selectedId].freq = f;
      if (panelOpen && ui.panel.freq && document.activeElement !== ui.panel.freq.input) {
        ui.panel.freq.set(f);
      }
      sendParam(selectedId + 'f', { kind: selectedId, patch: { freq: f } });
      requestReposition();
      announce();
      return;
    }
    const f = Math.min(NODES.freqMax, Math.max(NODES.freqMin, n.freq * mul));
    applyLocalNode(selectedNode, { freq: f });
    sendParam('n' + selectedNode, { kind: 'node', index: selectedNode, patch: { freq: f } });
    requestReposition();
  };
  const gain = (d) => {
    if (isSection) return;
    const g = Math.min(NODES.gainMax, Math.max(NODES.gainMin, n.gainDb + d));
    applyLocalNode(selectedNode, { gainDb: g });
    sendParam('n' + selectedNode, { kind: 'node', index: selectedNode, patch: { gainDb: g } });
    requestReposition();
  };

  switch (ev.key) {
    case '1': case '2': case '3': selectTarget('n' + (Number(ev.key) - 1)); break;
    case 'h': case 'H': selectTarget('hpf'); break;
    case 'l': case 'L': selectTarget('lpf'); break;
    case 'ArrowLeft': step(1 / (ev.shiftKey ? COARSE_F : FINE_F)); break;
    case 'ArrowRight': step(ev.shiftKey ? COARSE_F : FINE_F); break;
    case 'ArrowUp': gain(ev.shiftKey ? 1 : 0.1); break;
    case 'ArrowDown': gain(ev.shiftKey ? -1 : -0.1); break;
    case 'b': case 'B':
      state.bypass = !state.bypass;
      ui.master.bypass.setChecked(state.bypass);
      sendParam('bp', { kind: 'bypass', value: state.bypass });
      break;
    case 'Enter':
      openPanel();
      break;
    case ' ':
      if (isSection) {
        const on = !state[selectedId].enabled;
        state[selectedId].enabled = on;
        if (panelOpen && ui.panel.led) ui.panel.led.setChecked(on);
        sendParam(selectedId + 'e', { kind: selectedId, patch: { enabled: on } });
      } else {
        state.nodes[selectedNode].enabled = !n.enabled;
        if (panelOpen && ui.panel.led) ui.panel.led.setChecked(n.enabled);
        sendParam('n' + selectedNode, { kind: 'node', index: selectedNode, patch: { enabled: n.enabled } });
      }
      announce();
      break;
    default: return;
  }
  ev.preventDefault();
});

/* ------------------------------------------------------------------ */
/* Power                                                              */
/* ------------------------------------------------------------------ */

function renderPower() {
  el.power.setAttribute('aria-checked', String(capturing));
  el.powerLabel.textContent = capturing ? 'DISABLE' : 'ENABLE';
  el.power.disabled = busy || !activeTab;
}

el.power.addEventListener('click', async () => {
  if (busy || !activeTab) return;
  busy = true; renderPower(); clearError();
  try {
    const type = capturing ? 'capture:stop' : 'capture:start';
    // Sekme adı ENABLE anında geçiriliyor: activeTab izni tam burada geçerli.
    const label = (activeTab.title || el.site.textContent || 'Sekme').slice(0, 60);
    const res = await toBg(type, { tabId: activeTab.id, label });
    if (!res || !res.ok) throw new Error((res && res.error) || 'İşlem başarısız.');
    // Durumu toggle ETME: yanıttaki kesin listeden oku. Toggle, araya giren
    // 'tabs' yayınıyla ters düşüp butonu gerçek durumdan koparıyordu.
    if (Array.isArray(res.tabs)) capturedTabs = res.tabs;
    renderTabs();
  } catch (err) {
    showError(err.message || String(err));
  } finally {
    busy = false;
    syncPowerFromTabs();
  }
});

el.clear.addEventListener('click', () => {
  if (!port) return;
  // Tam sıfırlama: 3 nokta 0 dB, HPF/LPF OUT, bypass kapalı, trim 0.
  // Dönen state syncControls() ile tüm kontrollere yayılır.
  port.postMessage({ t: 'param', payload: { kind: 'reset' } });
});

/* ------------------------------------------------------------------ */

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) {
    activeTab = tab;
    let host = tab.url;
    try { host = new URL(tab.url).host || tab.url; } catch { /* about:blank vb. */ }
    el.site.textContent = host;
    if (!isCapturableUrl(tab.url)) {
      activeTab = null;
      showError('Bu sayfanın sesi yakalanamaz. Ayarları yine de düzenleyebilirsin.');
    }
  } else {
    el.site.textContent = 'Aktif sekme yok';
  }

  // Port bağlanmadan önce offscreen dokümanın var olması şart.
  await toBg('capture:ensure-offscreen', {});
  connectPort(tab ? tab.id : null);

  const status = await toBg('capture:status', { tabId: tab ? tab.id : -1 });
  if (status && status.ok) {
    capturing = Boolean(status.capturing);
    capturedTabs = Array.isArray(status.activeTabs) ? status.activeTabs : [];
    renderTabs();
  }
  renderPower();

  curve.setSpectrumEnabled(spectrumOn);
  curve.start();
  meter.start();
}

/**
 * Sistem teması popup açıkken değişebilir. Canvas renkleri CSS token'larından
 * okunduğu için yeniden okunup yeniden çizilmeleri gerekiyor; gövde CSS'i
 * kendiliğinden güncelleniyor.
 */
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  curve.refreshTheme();
  meter.refreshTheme();
});

/** Popup gizlenince çizim döngüleri de dursun. */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { curve.stop(); meter.stop(); }
  else { curve.start(); meter.start(); }
});

init().catch((err) => showError(err.message || String(err)));
