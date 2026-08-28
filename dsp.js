/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Audio graph kurulumu ve parametre güncellemeleri.
 *
 * Buradaki tek kural: hiçbir AudioParam'a `.value = x` ile dokunulmaz.
 * Kurulum anındaki ilk değerler hariç — orada henüz sinyal akmıyor.
 */

import { NODES, HPF, LPF, SLOPE, OUTPUT, SMOOTHING } from './config.js';

const dbToGain = (db) => Math.pow(10, db / 20);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** config.js'teki varsayılanlardan taze bir state üretir. */
export function createDefaultState() {
  return {
    bypass: false,
    hpf: { enabled: HPF.enabledDefault, freq: HPF.default, slope: SLOPE.default },
    lpf: { enabled: LPF.enabledDefault, freq: LPF.default, slope: SLOPE.default },
    nodes: NODES.defaults.map((d) => ({ ...d })),
    outputTrimDb: OUTPUT.trimDefault
  };
}

const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/**
 * Dışarıdan gelen state'i (storage, preset) güvenli hale getirir.
 * Varsayılanın üstüne yazar, aralık dışını kırpar, tanımadığı alanı yok sayar.
 * Böylece bozuk kayıt veya eski şema zinciri patlatmaz — sessizce düzelir.
 */
export function sanitizeState(raw) {
  const s = createDefaultState();
  if (!raw || typeof raw !== 'object') return s;

  if (typeof raw.bypass === 'boolean') s.bypass = raw.bypass;
  s.outputTrimDb = clampNum(raw.outputTrimDb, OUTPUT.trimMin, OUTPUT.trimMax, s.outputTrimDb);

  [['hpf', HPF], ['lpf', LPF]].forEach(([key, range]) => {
    const src = raw[key];
    if (!src || typeof src !== 'object') return;
    if (typeof src.enabled === 'boolean') s[key].enabled = src.enabled;
    s[key].freq = clampNum(src.freq, range.min, range.max, s[key].freq);
    if (SLOPE.options.includes(src.slope)) s[key].slope = src.slope;
  });

  if (Array.isArray(raw.nodes)) {
    raw.nodes.slice(0, NODES.count).forEach((src, i) => {
      if (!src || typeof src !== 'object') return;
      const n = s.nodes[i];
      if (NODES.types.includes(src.type)) n.type = src.type;
      n.freq = clampNum(src.freq, NODES.freqMin, NODES.freqMax, n.freq);
      n.gainDb = clampNum(src.gainDb, NODES.gainMin, NODES.gainMax, n.gainDb);
      n.q = clampNum(src.q, NODES.qMin, NODES.qMax, n.q);
      if (typeof src.enabled === 'boolean') n.enabled = src.enabled;
    });
  }

  return s;
}

/**
 * HPF/LPF bölümü. Üç yol PARALEL kurulur ve aralarında crossfade yapılır:
 *
 *   input ─┬→ dry ─────────────────────┐
 *          ├→ f12 ────────→ wet12 ─────┤→ output
 *          └→ f24a → f24b → wet24 ─────┘
 *
 * Neden 12 ve 24 için ayrı yollar: slope değiştirmek filtre SAYISINI değiştirir.
 * Tek yol üzerinde node ekleyip çıkarmak disconnect/connect demek, o da tık üretir.
 * Biquad'ın `.type`'ını değiştirmek de katsayıları anında sıfırlar, transient yapar.
 * Paralel yol + gain crossfade yapı olarak tıksızdır; bedeli bölüm başına
 * fazladan bir biquad, yani ölçülemeyecek kadar az CPU.
 */
function createFilterSection(ctx, filterType) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet12 = ctx.createGain();
  const wet24 = ctx.createGain();

  // Q burada dB'dir: Web Audio lowpass/highpass için Q'yu dB olarak yorumlar.
  // Değerler config.js'te lineer Butterworth Q'larından dönüştürülmüş halde.
  const make = (qDb) => {
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.Q.value = qDb;
    return f;
  };

  const f12 = make(SLOPE.qDb[12][0]);
  const f24a = make(SLOPE.qDb[24][0]);
  const f24b = make(SLOPE.qDb[24][1]);

  input.connect(dry).connect(output);
  input.connect(f12).connect(wet12).connect(output);
  input.connect(f24a).connect(f24b).connect(wet24).connect(output);

  // Varsayılan OUT.
  dry.gain.value = 1;
  wet12.gain.value = 0;
  wet24.gain.value = 0;

  return { input, output, dry, wet12, wet24, f12, f24a, f24b };
}

/** Belirli bir slope'ta gerçekten sinyal taşıyan filtreler (eğri hesabı için). */
export function activeSectionFilters(section, slope) {
  return slope === 24 ? [section.f24a, section.f24b] : [section.f12];
}

function createEqNode(ctx, def) {
  const f = ctx.createBiquadFilter();
  f.type = def.type;
  f.frequency.value = def.freq;
  f.Q.value = def.q;
  // 0 dB'de peaking/lowshelf/highshelf matematiksel olarak birim filtredir,
  // bu yüzden nokta bypass'ı için ayrı crossfade gerekmiyor.
  f.gain.value = 0;
  return f;
}

/**
 * Tüm graph tek yerde kurulur.
 * Dönen nesne: `input`'a kaynağı, `output`'u hedefe bağla.
 */
export function buildChain(ctx) {
  const inputTrim = ctx.createGain();
  const outputTrim = ctx.createGain();

  const hpf = createFilterSection(ctx, 'highpass');
  const lpf = createFilterSection(ctx, 'lowpass');
  const eqNodes = NODES.defaults.map((d) => createEqNode(ctx, d));

  const masterDry = ctx.createGain();
  const masterWet = ctx.createGain();

  // İşlenen yol
  inputTrim.connect(hpf.input);
  let last = hpf.output;
  eqNodes.forEach((n) => {
    last.connect(n);
    last = n;
  });
  last.connect(lpf.input);
  lpf.output.connect(masterWet).connect(outputTrim);

  // Master bypass yolu. outputTrim'i ATLAMAZ: A/B'de makeup gain'in iki tarafta
  // da aynı kalması gerekir.
  inputTrim.connect(masterDry).connect(outputTrim);

  masterDry.gain.value = 0;
  masterWet.gain.value = 1;

  return {
    input: inputTrim,
    output: outputTrim,
    inputTrim,
    outputTrim,
    hpf,
    lpf,
    eqNodes,
    masterDry,
    masterWet
  };
}

/* ------------------------------------------------------------------ */
/* Parametre güncellemeleri — kurulumdan ayrı tutulur                 */
/* ------------------------------------------------------------------ */

/**
 * Parametre yazma. `immediate` yalnızca REFERANS zinciri için kullanılır:
 * o zincir hiçbir zaman destination'a bağlanmaz, ses üretmez, dolayısıyla
 * zipper noise üretmesi mümkün değil ve `.value` ataması güvenlidir.
 *
 * Referans zincirinde rampa KULLANILAMAZ. Sebep: bir zincir destination'a
 * bağlı değilse render graph'ına girmez, dolayısıyla AudioParam automation'ı
 * hiç işlenmez. setTargetAtTime yazılsa bile `.value` ve getFrequencyResponse
 * eski değeri okumaya devam eder ve eğri donar. Tarayıcıda doğrulandı:
 * bağlı olmayan bir biquad'da setTargetAtTime(12) 300 ms sonra hâlâ 0 dB
 * gösteriyor, `.value = 12` ise anında 12 dB veriyor.
 */
function writeParam(param, value, ctx, tau, immediate) {
  if (immediate) param.value = value;
  else param.setTargetAtTime(value, ctx.currentTime, tau);
}

export function applySection(section, cfg, ctx, immediate = false) {
  const { paramTau, crossfadeTau } = SMOOTHING;

  // Frekans her üç yola da yazılır: kullanılmayan yol sessiz olsa bile
  // slope değiştiğinde doğru frekansta hazır bulunsun.
  [section.f12, section.f24a, section.f24b].forEach((f) =>
    writeParam(f.frequency, cfg.freq, ctx, paramTau, immediate)
  );

  const on12 = cfg.enabled && cfg.slope === 12;
  const on24 = cfg.enabled && cfg.slope === 24;

  writeParam(section.dry.gain, cfg.enabled ? 0 : 1, ctx, crossfadeTau, immediate);
  writeParam(section.wet12.gain, on12 ? 1 : 0, ctx, crossfadeTau, immediate);
  writeParam(section.wet24.gain, on24 ? 1 : 0, ctx, crossfadeTau, immediate);
}

export function applyNode(chain, index, node, ctx, immediate = false) {
  const f = chain.eqNodes[index];
  const tau = SMOOTHING.paramTau;

  writeParam(f.frequency, node.freq, ctx, tau, immediate);
  writeParam(f.Q, node.q, ctx, tau, immediate);
  // Devre dışı nokta = 0 dB = birim filtre. Kullanıcının gain'i state'te durur.
  writeParam(f.gain, node.enabled ? node.gainDb : 0, ctx, tau, immediate);
}

/**
 * Nokta tipini değiştirir. `.type` ataması katsayıları anında değiştirir; gain
 * 0 dB değilse bu transient üretir. Üç tip de 0 dB'de birim filtre olduğu için
 * önce gain'i 0'a indirip tipi orada değiştirmek tamamen sessizdir.
 */
export async function setNodeType(chain, index, node, ctx, immediate = false) {
  const f = chain.eqNodes[index];
  if (f.type === node.type || immediate) {
    // Referans zinciri sessiz: dip gerekmez, tip doğrudan değişir.
    f.type = node.type;
    applyNode(chain, index, node, ctx, immediate);
    return;
  }

  const tau = SMOOTHING.paramTau;
  f.gain.setTargetAtTime(0, ctx.currentTime, tau);
  // setTargetAtTime üsteldir; ~5 zaman sabiti sonrası 0'a pratikte inmiş olur.
  await delay(tau * 5 * 1000);

  f.type = node.type;
  applyNode(chain, index, node, ctx);
}

export function applyMaster(chain, bypass, ctx, immediate = false) {
  const tau = SMOOTHING.crossfadeTau;
  writeParam(chain.masterDry.gain, bypass ? 1 : 0, ctx, tau, immediate);
  writeParam(chain.masterWet.gain, bypass ? 0 : 1, ctx, tau, immediate);
}

export function applyOutputTrim(chain, db, ctx, immediate = false) {
  writeParam(chain.outputTrim.gain, dbToGain(db), ctx, SMOOTHING.paramTau, immediate);
}

/** State'in tamamını zincire yazar (ilk kurulum ve preset yüklemede). */
export function applyState(chain, state, ctx, immediate = false) {
  applySection(chain.hpf, state.hpf, ctx, immediate);
  applySection(chain.lpf, state.lpf, ctx, immediate);
  state.nodes.forEach((n, i) => {
    // Tip farklıysa doğrudan atanır: bu yol yalnızca kurulum ve preset
    // yüklemede kullanılır, canlı tip değişimi setNodeType() üzerinden gider.
    if (chain.eqNodes[i].type !== n.type) chain.eqNodes[i].type = n.type;
    applyNode(chain, i, n, ctx, immediate);
  });
  applyMaster(chain, state.bypass, ctx, immediate);
  applyOutputTrim(chain, state.outputTrimDb, ctx, immediate);
}

/* ------------------------------------------------------------------ */
/* Kompozit frekans cevabı                                             */
/* ------------------------------------------------------------------ */

/**
 * Aktif filtrelerin magnitude'unu çarparak (dB'de toplayarak) kompozit eğriyi
 * üretir. Bypass edilen bölümler dahil edilmez.
 */
export function getCompositeResponse(chain, state, freqs) {
  const f32 = freqs instanceof Float32Array ? freqs : new Float32Array(freqs);
  const mag = new Float32Array(f32.length);
  const phase = new Float32Array(f32.length);
  const acc = new Float32Array(f32.length).fill(1);

  const multiply = (filter) => {
    filter.getFrequencyResponse(f32, mag, phase);
    for (let i = 0; i < acc.length; i++) acc[i] *= mag[i];
  };

  if (!state.bypass) {
    if (state.hpf.enabled) activeSectionFilters(chain.hpf, state.hpf.slope).forEach(multiply);
    // Devre dışı nokta zaten 0 dB'de, yani eğriyi etkilemez — ayrıca elemeye gerek yok.
    chain.eqNodes.forEach(multiply);
    if (state.lpf.enabled) activeSectionFilters(chain.lpf, state.lpf.slope).forEach(multiply);
  }

  const out = new Float32Array(f32.length);
  // outputTrim eğriye DAHİL EDİLMEZ: eğri EQ'nun şeklini gösterir, makeup
  // gain'i değil. Trim'i eklemek tüm çizgiyi yukarı aşağı kaydırıyordu.
  for (let i = 0; i < acc.length; i++) {
    out[i] = 20 * Math.log10(acc[i]);
  }
  return out;
}

/**
 * Tek bir HPF/LPF bölümünün cevabı — bölüm devre dışıyken eğri üzerinde
 * soluk önizleme çizgisi çizmek için. Filtreler her durumda kurulu olduğu
 * için devre dışı bölümün cevabı da okunabiliyor.
 */
export function getSectionResponse(section, slope, freqs) {
  const f32 = freqs instanceof Float32Array ? freqs : new Float32Array(freqs);
  const mag = new Float32Array(f32.length);
  const phase = new Float32Array(f32.length);
  const acc = new Float32Array(f32.length).fill(1);

  activeSectionFilters(section, slope).forEach((filter) => {
    filter.getFrequencyResponse(f32, mag, phase);
    for (let i = 0; i < acc.length; i++) acc[i] *= mag[i];
  });

  const out = new Float32Array(f32.length);
  for (let i = 0; i < acc.length; i++) out[i] = 20 * Math.log10(acc[i]);
  return out;
}
