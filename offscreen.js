/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Offscreen doküman — audio motorunun tamamı burada yaşar.
 *
 * KRİTİK: Bir sekmeden MediaStream alındığı anda o sekmenin sesi kullanıcıya
 * çalınmayı bırakır. destination'a bağlanmazsa sekme tamamen sessizleşir.
 */

import { NODES, HPF, LPF, SLOPE, OUTPUT, SMOOTHING, UI, logFreqGrid } from './config.js';
import {
  buildChain,
  createDefaultState,
  applyState,
  applySection,
  applyNode,
  setNodeType,
  applyMaster,
  applyOutputTrim,
  getCompositeResponse,
  getSectionResponse,
  sanitizeState
} from './dsp.js';
import { FACTORY_PRESETS, PRESET_VERSION } from './presets.js';

let ctx = null;

/** tabId -> { stream, source, chain, fadeGain } */
const chains = new Map();

/** Açık popup portları — durum değişikliklerini yayınlamak için. */
const ports = new Set();

function broadcast(msg) {
  ports.forEach((p) => {
    try { p.postMessage(msg); } catch { /* port kapanmış olabilir */ }
  });
}

/** Yakalı sekmelerin popup'a gösterilecek listesi. */
function tabList() {
  return [...chains.entries()].map(([tabId, e]) => ({ tabId, label: e.label || 'Sekme' }));
}

/**
 * Referans zinciri: sese bağlı DEĞİL, yalnızca getFrequencyResponse için var.
 * Böylece hiçbir sekme yakalanmamışken bile popup gerçek eğriyi çizebiliyor ve
 * eğri hesabının tek kaynağı Web Audio olarak kalıyor (kendi biquad matematiğimizi
 * ikinci kez yazmıyoruz — Q'nun dB olması gibi tuzaklar tekrar edilmesin).
 */
let refChain = null;

/** Tüm aktif sekmeler aynı state'i paylaşır. */
let state = createDefaultState();

/**
 * Kalıcılık.
 *
 * DİKKAT: chrome.storage offscreen dokümanda YOK — offscreen yalnızca
 * chrome.runtime'a erişebiliyor. Bütün okuma/yazma service worker'a
 * mesajla devrediliyor.
 */
async function askStorage(type, payload) {
  const res = await chrome.runtime.sendMessage({ target: 'background', type, payload });
  if (!res || !res.ok) throw new Error((res && res.error) || 'Storage erişilemedi.');
  return res;
}

/**
 * Offscreen doküman her kapanıp açıldığında state'i diskten geri yükler.
 * Mesajlar bu söz beklenmeden işlenirse ilk zincir varsayılanlarla kurulur,
 * o yüzden hem handleMessage hem port bunu bekliyor.
 */
/** Seçili preset'in id'si — DSP state'in parçası değil, arayüz bilgisi. */
let activePresetId = '';

const ready = (async () => {
  try {
    const res = await askStorage('storage:load-live', {});
    if (res.state) state = sanitizeState(res.state);
    activePresetId = res.presetId || '';
  } catch (err) {
    console.warn('Kayıtlı ayar okunamadı, varsayılanla devam:', err);
  }
})();

let persistTimer = null;
function persistLive() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    askStorage('storage:save-live', {
      state: structuredClone(state),
      presetId: activePresetId
    }).catch((err) => {
      console.warn('Ayar yazılamadı:', err);
    });
  }, UI.storageDebounceMs);
}

const CURVE_FREQS = logFreqGrid(UI.curvePoints);
const SPECTRUM_FREQS = logFreqGrid(UI.spectrumBins);

function getContext() {
  if (!ctx) {
    // 'interactive': senkron kritik. Zincirde buffer'lı/lookahead'li
    // node yok, bu yüzden kalan tek gecikme capture→playback boru hattınınki.
    ctx = new AudioContext({ latencyHint: 'interactive' });

    // Context kendiliğinden askıya alınabiliyor (sistem uykusu, cihaz değişimi).
    // O anda yakalı sekme varsa ses tamamen kesilir — sessizce kalmasın.
    ctx.onstatechange = () => {
      if (!ctx || ctx.state !== 'suspended' || chains.size === 0) return;
      ctx.resume().catch(() => {
        broadcast({
          t: 'notice',
          level: 'error',
          message: 'Ses motoru askıya alındı ve geri döndürülemedi. DISABLE/ENABLE ile yeniden başlat.'
        });
      });
    };
  }
  return ctx;
}

/** Metre ve spektrum için tap analyser. Zincire girmez, sinyale dokunmaz. */
function createAnalyser(audioCtx, fftSize) {
  const a = audioCtx.createAnalyser();
  a.fftSize = fftSize;
  // Yumuşatma kapalı: spektrumun görsel yumuşatmasını popup yapıyor,
  // metre ise gerçek anlık tepeyi görmeli.
  a.smoothingTimeConstant = 0;
  return a;
}

function diagnostics() {
  const c = getContext();
  return {
    sampleRate: c.sampleRate,
    baseLatencyMs: c.baseLatency * 1000,
    outputLatencyMs: (c.outputLatency || 0) * 1000,
    outputLatencyReported: typeof c.outputLatency === 'number' && c.outputLatency > 0,
    state: c.state
  };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Açık popup portu sayısı. */
let openPorts = 0;

/**
 * Background offscreen'i kapatıp kapatmayacağına buna bakar.
 * Açık port SAYILIR: popup açıkken son sekme DISABLE edilince doküman
 * kapanıyordu ve popup'ın altından port, referans zinciri ve state gidiyordu.
 */
const liveCount = () => chains.size + openPorts;

/**
 * Tek atımlık fade. setTargetAtTime BİLEREK kullanılmıyor: üstel eğri sıfıra
 * asla ulaşmaz, fade sonunda hâlâ duyulur bir seviyede kalır ve orada
 * track.stop() çağrılınca tık olur. linearRampToValueAtTime tam 0'a varır.
 */
function rampGain(param, target, seconds, now) {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(target, now + seconds);
}

/* ------------------------------------------------------------------ */
/* Sekme yakalama                                                      */
/* ------------------------------------------------------------------ */

async function startTab(tabId, streamId, label) {
  if (chains.has(tabId)) {
    return { ok: true, alreadyRunning: true, diagnostics: diagnostics(), tabs: tabList() };
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });

  const audioCtx = getContext();
  if (audioCtx.state === 'suspended') await audioCtx.resume();

  const source = audioCtx.createMediaStreamSource(stream);
  const chain = buildChain(audioCtx);

  // Power fade kancası zincirin EN SONUNDA: kapanırken dry yolu dahil her şeyi
  // birlikte söndürmesi gerekiyor.
  const fadeGain = audioCtx.createGain();
  fadeGain.gain.value = 0;

  // Metre ve spektrum için tap — zincirde değil, paralel.
  const analyser = createAnalyser(audioCtx, 2048);

  source.connect(chain.input);
  chain.output.connect(fadeGain);
  chain.output.connect(analyser);
  fadeGain.connect(audioCtx.destination);

  applyState(chain, state, audioCtx, true);
  rampGain(fadeGain.gain, 1, SMOOTHING.powerFadeInMs / 1000, audioCtx.currentTime);

  const track = stream.getAudioTracks()[0];
  if (track) {
    // Sekme kapandı, kullanıcı paylaşımı durdurdu veya kaynak değişti.
    track.onended = () => {
      const gone = chains.get(tabId);
      const name = gone && gone.label ? gone.label : 'Sekme';
      teardown(tabId);
      broadcast({ t: 'tabs', list: tabList() });
      broadcast({ t: 'notice', level: 'info', message: name + ' için yakalama sona erdi.' });
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'capture:ended',
        payload: { tabId, reason: 'track-ended', remaining: liveCount() }
      });
    };
  }

  chains.set(tabId, { stream, source, chain, fadeGain, analyser, label });
  broadcast({ t: 'tabs', list: tabList() });
  // Yanıtta da dönüyor: popup durumu yayın yarışına bırakmadan kesin olarak
  // buradan okusun (buton bir yayın, bir de kendi toggle'ıyla ters düşüyordu).
  return { ok: true, diagnostics: diagnostics(), tabs: tabList() };
}

function teardown(tabId) {
  const entry = chains.get(tabId);
  if (!entry) return;
  entry.stream.getTracks().forEach((t) => t.stop());
  entry.source.disconnect();
  entry.chain.input.disconnect();
  entry.chain.output.disconnect();
  entry.fadeGain.disconnect();
  entry.analyser.disconnect();
  chains.delete(tabId);
}

async function maybeCloseContext() {
  if (liveCount() === 0 && ctx) {
    refChain = null;
    await ctx.close();
    ctx = null;
  }
}

function ensureRefChain() {
  if (refChain) return refChain;
  const audioCtx = getContext();
  refChain = buildChain(audioCtx);
  applyState(refChain, state, audioCtx, true);
  return refChain;
}

async function stopTab(tabId) {
  const entry = chains.get(tabId);
  if (!entry) return { ok: true, remaining: liveCount(), tabs: tabList() };

  const audioCtx = getContext();
  rampGain(entry.fadeGain.gain, 0, SMOOTHING.powerFadeOutMs / 1000, audioCtx.currentTime);
  await delay(SMOOTHING.powerFadeOutMs + SMOOTHING.powerStopMarginMs);

  teardown(tabId);
  broadcast({ t: 'tabs', list: tabList() });
  await maybeCloseContext();
  return { ok: true, remaining: liveCount(), tabs: tabList() };
}

/* ------------------------------------------------------------------ */
/* Parametre API'si — hem __eq hem popup mesajları bunu kullanır        */
/* ------------------------------------------------------------------ */

/**
 * fn(chain, ctx, immediate). Referans zinciri sessiz olduğu için parametreleri
 * rampasız alır — AudioContext suspended olsa bile eğri doğru hesaplansın.
 */
function eachChain(fn) {
  const audioCtx = getContext();
  chains.forEach((entry) => fn(entry.chain, audioCtx, false));
  if (refChain) fn(refChain, audioCtx, true);
}

function clamp(value, min, max, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${label} sayı olmalı, gelen: ${value}`);
  const c = Math.min(max, Math.max(min, n));
  if (c !== n) console.warn(`${label}: ${n} → ${c} (aralık ${min}…${max})`);
  return c;
}

const api = {
  node(index, patch = {}) {
    const i = clamp(index, 0, NODES.count - 1, 'node index');
    const n = state.nodes[i];
    if ('freq' in patch) n.freq = clamp(patch.freq, NODES.freqMin, NODES.freqMax, 'freq');
    if ('gainDb' in patch) n.gainDb = clamp(patch.gainDb, NODES.gainMin, NODES.gainMax, 'gainDb');
    if ('q' in patch) n.q = clamp(patch.q, NODES.qMin, NODES.qMax, 'q');
    if ('enabled' in patch) n.enabled = Boolean(patch.enabled);
    eachChain((chain, c, imm) => applyNode(chain, i, n, c, imm));
    return structuredClone(n);
  },

  async type(index, type) {
    const i = clamp(index, 0, NODES.count - 1, 'node index');
    if (!NODES.types.includes(type)) {
      throw new Error(`Geçersiz tip "${type}". Geçerli: ${NODES.types.join(', ')}`);
    }
    state.nodes[i].type = type;
    const audioCtx = getContext();
    const targets = [...chains.values()].map((e) => ({ chain: e.chain, immediate: false }));
    if (refChain) targets.push({ chain: refChain, immediate: true });
    await Promise.all(
      targets.map((t) => setNodeType(t.chain, i, state.nodes[i], audioCtx, t.immediate))
    );
    return structuredClone(state.nodes[i]);
  },

  section(which, patch = {}) {
    const cfg = state[which];
    const range = which === 'hpf' ? HPF : LPF;
    if ('freq' in patch) cfg.freq = clamp(patch.freq, range.min, range.max, `${which}.freq`);
    if ('slope' in patch) {
      if (!SLOPE.options.includes(patch.slope)) {
        throw new Error(`slope ${SLOPE.options.join(' veya ')} olmalı.`);
      }
      cfg.slope = patch.slope;
    }
    if ('enabled' in patch) cfg.enabled = Boolean(patch.enabled);
    eachChain((chain, c, imm) => applySection(chain[which], cfg, c, imm));
    return structuredClone(cfg);
  },

  hpf(patch) { return api.section('hpf', patch); },
  lpf(patch) { return api.section('lpf', patch); },

  bypass(value) {
    state.bypass = Boolean(value);
    eachChain((chain, c, imm) => applyMaster(chain, state.bypass, c, imm));
    return state.bypass;
  },

  trim(db) {
    state.outputTrimDb = clamp(db, OUTPUT.trimMin, OUTPUT.trimMax, 'outputTrimDb');
    eachChain((chain, c, imm) => applyOutputTrim(chain, state.outputTrimDb, c, imm));
    return state.outputTrimDb;
  },

  reset() {
    state = createDefaultState();
    eachChain((chain, c, imm) => applyState(chain, state, c, imm));
    return structuredClone(state);
  }
};

/* ------------------------------------------------------------------ */
/* Mesajlaşma                                                          */
/* ------------------------------------------------------------------ */

async function listPresets() {
  const { user } = await askStorage('storage:list-presets', {});
  return {
    factory: FACTORY_PRESETS.map((p) => ({ id: p.id, name: p.name })),
    user: [...user]
      .sort((a, b) => a.name.localeCompare(b.name, 'tr'))
      .map((p) => ({ id: p.id, name: p.name }))
  };
}

async function loadPreset(id) {
  const factory = FACTORY_PRESETS.find((p) => p.id === id);
  if (factory) {
    // Fabrika preset'i tam state değil, varsayılan üstüne yamadır;
    // sanitizeState eksik alanları varsayılandan tamamlar.
    state = sanitizeState(factory.patch);
  } else {
    const { entry } = await askStorage('storage:get-preset', { id });
    if (!entry) throw new Error('Preset bulunamadı.');
    state = sanitizeState(entry.state);
  }
  eachChain((chain, c, imm) => applyState(chain, state, c, imm));
  activePresetId = id;
  persistLive();
}

async function savePreset(name) {
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) throw new Error('Preset adı boş olamaz.');
  if (FACTORY_PRESETS.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error('Bu ad fabrika preset\'ine ait, başka bir ad seç.');
  }
  const { user } = await askStorage('storage:list-presets', {});
  const existing = user.find((p) => p.name && p.name.toLowerCase() === clean.toLowerCase());

  const id = existing ? existing.id : Date.now().toString(36);
  const entry = { id, name: clean, version: PRESET_VERSION, state: structuredClone(state) };
  await askStorage('storage:save-preset', { entry });
  activePresetId = id;
  persistLive();
  return id;
}

async function deletePreset(id) {
  if (FACTORY_PRESETS.some((p) => p.id === id)) {
    throw new Error('Fabrika preset\'i silinemez.');
  }
  await askStorage('storage:delete-preset', { id });
  if (activePresetId === id) {
    activePresetId = '';
    persistLive();
  }
}

async function handleParam(p) {
  switch (p.kind) {
    case 'node': api.node(p.index, p.patch); break;
    case 'nodeType': await api.type(p.index, p.type); break;
    case 'hpf': api.hpf(p.patch); break;
    case 'lpf': api.lpf(p.patch); break;
    case 'bypass': api.bypass(p.value); break;
    case 'trim': api.trim(p.value); break;
    case 'reset': api.reset(); break;
    default: throw new Error('Bilinmeyen parametre tipi: ' + p.kind);
  }
  // reset varsayılana döner, o da Flat preset'inin ta kendisi.
  // Diğer her elle değişiklikte preset seçimi düşer.
  activePresetId = p.kind === 'reset' ? 'flat' : '';
  persistLive();
  return { ok: true, state: structuredClone(state) };
}

async function handleMessage(type, payload) {
  await ready;
  switch (type) {
    case 'offscreen:start': return startTab(payload.tabId, payload.streamId, payload.label);
    case 'offscreen:stop': return stopTab(payload.tabId);
    case 'offscreen:status':
      return {
        ok: true,
        capturing: chains.has(payload.tabId),
        activeTabs: tabList(),
        diagnostics: ctx ? diagnostics() : null
      };
    case 'offscreen:state': return { ok: true, state: structuredClone(state) };
    case 'offscreen:param': return handleParam(payload);
    default: return { ok: false, error: 'Offscreen bilinmeyen mesaj tipi: ' + type };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return;
  handleMessage(message.type, message.payload || {})
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
  return true;
});

/* ------------------------------------------------------------------ */
/* Port kanalı — parametre akışı, metre ve spektrum                     */
/*                                                                      */
/* Neden Port: parametreler sürükleme sırasında ~60 Hz akıyor.          */
/* sendMessage kullanılsa her mesaj service worker'ı uyandırırdı.       */
/* Port bir kez kurulur, sonraki mesajlar SW'a hiç uğramaz.             */
/* Popup kapanınca port düşer, metre ve spektrum kendiliğinden durur;   */
/* böylece arayüz kapalıyken CPU harcanmıyor.                           */
/* ------------------------------------------------------------------ */

/** FFT bin'lerini log ızgaraya indirger: 1024 bin yerine 128 değer gider. */
function downsampleSpectrum(freqData, sampleRate, fftSize) {
  const binHz = sampleRate / fftSize;
  const n = SPECTRUM_FREQS.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = SPECTRUM_FREQS[i];
    // Komşularla geometrik orta nokta: bant kenarları log eksende simetrik olsun.
    const lo = i === 0 ? f : Math.sqrt(f * SPECTRUM_FREQS[i - 1]);
    const hi = i === n - 1 ? f : Math.sqrt(f * SPECTRUM_FREQS[i + 1]);
    let a = Math.max(0, Math.floor(lo / binHz));
    let b = Math.min(freqData.length - 1, Math.ceil(hi / binHz));
    if (b < a) b = a;
    let m = -Infinity;
    for (let k = a; k <= b; k++) if (freqData[k] > m) m = freqData[k];
    out[i] = Number.isFinite(m) ? m : UI.spectrumFloorDb;
  }
  return out;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'eq-stream') return;
  openPorts++;
  ports.add(port);

  let subscribedTab = null;
  let spectrumOn = false;
  let timer = null;
  let freqBuf = null;
  const timeBuf = new Float32Array(2048);

  const post = (msg) => {
    try { port.postMessage(msg); } catch { /* port kapanmış olabilir */ }
  };

  /**
   * Ana eğri + iki bölüm önizlemesi. Popup, devre dışı HPF/LPF'yi soluk
   * çizgi olarak gösteriyor; devredeyken zaten ana eğrinin içinde.
   */
  function curvePayload() {
    const chain = ensureRefChain();
    return {
      db: Array.from(getCompositeResponse(chain, state, CURVE_FREQS)),
      hpf: Array.from(getSectionResponse(chain.hpf, state.hpf.slope, CURVE_FREQS)),
      lpf: Array.from(getSectionResponse(chain.lpf, state.lpf.slope, CURVE_FREQS))
    };
  }

  /** Metrenin bakacağı analyser: abone olunan sekme, yoksa ilk yakalı sekme. */
  function monitoredAnalyser() {
    if (subscribedTab != null && chains.has(subscribedTab)) return chains.get(subscribedTab).analyser;
    const first = chains.values().next().value;
    if (first) return first.analyser;
    return null;
  }

  let sentSilence = false;
  let lastPeak;          // undefined: ilk tick her zaman gönderilsin
  let lastClip = false;

  function tick() {
    const a = monitoredAnalyser();
    if (!a || !ctx) {
      // Ölçülecek bir şey yokken 30 Hz boş mesaj göndermenin anlamı yok;
      // bir kez sessizlik bildir, sonra sus.
      if (!sentSilence) {
        sentSilence = true;
        post({ t: 'meter', peakDb: null, clip: false });
      }
      return;
    }
    sentSilence = false;
    a.getFloatTimeDomainData(timeBuf);
    let peak = 0;
    for (let i = 0; i < timeBuf.length; i++) {
      const v = Math.abs(timeBuf[i]);
      if (v > peak) peak = v;
    }
    const peakDb = peak > 0 ? 20 * Math.log10(peak) : null;
    const clip = peakDb !== null && peakDb >= UI.clipDb;

    // Kayda değer bir değişim yoksa mesaj gönderme. Sessiz veya sabit
    // seviyeli bir sekmede 30 Hz mesaj trafiği boşuna CPU yakıyordu.
    const a0 = peakDb === null ? -120 : peakDb;
    const b0 = lastPeak === null ? -120 : lastPeak;
    if (lastPeak === undefined || Math.abs(a0 - b0) > 0.5 || clip !== lastClip) {
      lastPeak = peakDb;
      lastClip = clip;
      post({ t: 'meter', peakDb, clip });
    }

    if (spectrumOn) {
      if (!freqBuf || freqBuf.length !== a.frequencyBinCount) {
        freqBuf = new Float32Array(a.frequencyBinCount);
      }
      a.getFloatFrequencyData(freqBuf);
      post({ t: 'spectrum', bins: downsampleSpectrum(freqBuf, ctx.sampleRate, a.fftSize) });
    }
  }

  const postStateAndCurve = () => {
    post({ t: 'state', state: structuredClone(state) });
    post({ t: 'curve', ...curvePayload() });
  };

  const postPresets = async () => post({ t: 'presets', ...(await listPresets()) });

  port.onMessage.addListener(async (msg) => {
    try {
      // Kayıtlı ayar diskten yüklenmeden hiçbir mesaj işlenmemeli, yoksa
      // popup varsayılanları görür ve onları geri yazar.
      await ready;

      switch (msg.t) {
        case 'sub':
          subscribedTab = typeof msg.tabId === 'number' ? msg.tabId : null;
          spectrumOn = Boolean(msg.spectrum);
          ensureRefChain();
          postStateAndCurve();
          // Metre/spektrum zamanlayıcısı ÖNCE kurulur: preset listesi bir
          // nedenle hata verirse switch orada kesiliyor ve metre hiç
          // başlamıyordu.
          if (!timer) timer = setInterval(tick, Math.round(1000 / UI.meterPushHz));
          post({ t: 'preset-active', id: activePresetId });
          post({ t: 'tabs', list: tabList() });
          postPresets().catch((err) => post({ t: 'error', message: 'Preset listesi okunamadı: ' + err.message }));
          break;
        case 'param':
          await handleParam(msg.payload);
          postStateAndCurve();
          post({ t: 'preset-active', id: activePresetId });
          break;
        case 'spectrum':
          spectrumOn = Boolean(msg.on);
          break;
        case 'curve':
          post({ t: 'curve', ...curvePayload() });
          break;
        case 'presets':
          await postPresets();
          break;
        case 'preset-load':
          await loadPreset(msg.id);
          postStateAndCurve();
          post({ t: 'preset-active', id: msg.id });
          break;
        case 'preset-save': {
          const id = await savePreset(msg.name);
          await postPresets();
          post({ t: 'preset-active', id });
          break;
        }
        case 'preset-delete':
          await deletePreset(msg.id);
          await postPresets();
          post({ t: 'preset-active', id: '' });
          break;
      }
    } catch (err) {
      post({ t: 'error', message: err && err.message ? err.message : String(err) });
    }
  });

  port.onDisconnect.addListener(() => {
    if (timer) clearInterval(timer);
    timer = null;
    ports.delete(port);
    openPorts = Math.max(0, openPorts - 1);
    // Popup kapandı ve yakalı sekme yoksa offscreen dokümanı boşuna durmasın.
    if (liveCount() === 0) {
      chrome.runtime.sendMessage({ target: 'background', type: 'capture:idle' }).catch(() => {});
    }
  });
});

/* Konsol erişimi de kalsın — panelden bağımsız hızlı denemeler için. */
self.__eq = {
  get state() { return structuredClone(state); },
  ...api,
  /** Kompozit cevabı dB olarak döndürür — konsoldan hızlı kontrol için. */
  response(freqs) {
    return Array.from(getCompositeResponse(ensureRefChain(), state, freqs));
  }
};
