/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Tüm varsayılanlar, aralıklar ve zaman sabitleri burada yaşar.
 * Koda başka hiçbir yerde sayı gömülmez.
 */

/** Eğri üzerindeki 3 EQ noktası. Sayı sabittir; ekle/çıkar yok. */
export const NODES = {
  count: 3,
  freqMin: 20,
  freqMax: 20000,
  // Asimetrik: kesme yönünde iki kat alan. Pratikte düzeltme neredeyse hep
  // aşağı yönde yapılıyor; +12 boost için fazlasıyla yeterli.
  gainMin: -24,
  gainMax: 12,
  qMin: 0.3,
  qMax: 6.0,
  qDefault: 0.9,
  types: ['lowshelf', 'peaking', 'highshelf'],
  // Üçü de bell olarak açılır. Shelf tipleri seçicide duruyor ama varsayılan
  // değil: uç bantlarda da cerrahi müdahale isteniyor, tilt değil.
  defaults: [
    { type: 'peaking', freq: 100, gainDb: 0, q: 0.9, enabled: true },
    { type: 'peaking', freq: 1000, gainDb: 0, q: 0.9, enabled: true },
    { type: 'peaking', freq: 6300, gainDb: 0, q: 0.9, enabled: true }
  ]
};

export const HPF = { min: 20, max: 1000, default: 80, enabledDefault: false };
export const LPF = { min: 1000, max: 20000, default: 18000, enabledDefault: false };

/**
 * Butterworth kutup Q'ları — DİKKAT: Web Audio'da birim tuzağı var.
 *
 * BiquadFilterNode.Q'yu `lowpass` ve `highpass` için **dB olarak** yorumlar
 * (alpha = sin(w0) / (2 * 10^(Q/20))), `peaking` için ise lineer alır.
 * Bu yüzden buradaki değerler lineer Butterworth Q'larının dB karşılığıdır:
 *
 *   lineer 0.70710678  ->  -3.01029996 dB   (2. derece Butterworth)
 *   lineer 0.54119610  ->  -5.33290683 dB   (4. derece, kutup çifti 1)
 *   lineer 1.30656296  ->  +2.32260684 dB   (4. derece, kutup çifti 2)
 *
 * Lineer değerleri doğrudan yazmak kesim frekansında maximally-flat -3.01 dB
 * yerine rezonans tepesi üretiyordu (12 dB/oct'ta +0.71 dB, 24'te +1.85 dB).
 * Tarayıcıda getFrequencyResponse ile doğrulandı.
 *
 * NODES.qMin/qMax ise `peaking` içindir ve LİNEERDİR — dönüştürme yok.
 */
export const SLOPE = {
  options: [12, 24],
  default: 12,
  qDb: {
    12: [-3.01029996],
    24: [-5.33290683, 2.32260684]
  }
};

export const OUTPUT = {
  trimMin: -12,
  trimMax: 12,
  trimDefault: 0,
  autoGainDefault: false
};

/**
 * Zamanlama sabitleri. `.value = x` hiçbir yerde kullanılmaz — zipper noise yapar.
 *
 * paramTau / crossfadeTau ~10 ms: kulağa anlık gelir ama tık üretmez.
 * Sürekli değişen parametreler (slider hareketi, bypass crossfade) için
 * setTargetAtTime doğru araç.
 *
 * Power fade'leri ise setTargetAtTime ile YAPILMAZ: üstel eğri sıfıra asla
 * ulaşmaz, fade sonunda hâlâ duyulur bir seviyede kalır ve track.stop() orada
 * çağrılınca tık olur. Tek atımlık sessizliğe iniş için linearRampToValueAtTime
 * kullanılır — tam olarak 0'a varır.
 *
 * Fade-in de zorunlu: capture dalga formunun ortasından başlar, gain doğrudan
 * 1.0 olursa sıfırdan mid-waveform'a sıçrama duyulur.
 */
export const SMOOTHING = {
  paramTau: 0.010,
  crossfadeTau: 0.010,
  powerFadeInMs: 30,
  powerFadeOutMs: 40,
  // Ramp bittikten sonra track.stop() öncesi güvenlik payı: zamanlayıcı
  // jitter'ı yüzünden ramp tam bitmeden kesmeyelim.
  powerStopMarginMs: 15
};

export const UI = {
  // Eksen gain aralığıyla hizalı ve asimetrik: -24 dB'lik nokta tabana
  // yapışmasın diye her iki uçta 3 dB pay bırakıldı.
  curveDbMax: 15,
  curveDbMin: -27,
  curveFreqMin: 20,
  curveFreqMax: 20000,
  curvePoints: 240,
  spectrumBins: 128,
  spectrumFloorDb: -90,
  paramMsgHz: 60,
  meterPushHz: 30,
  meterHoldMs: 1200,
  clipDb: -0.1,
  storageDebounceMs: 300
};

/**
 * Eğri ve spektrum aynı log ızgarayı kullanır. Popup ile offscreen bu
 * fonksiyonu paylaştığı için indeksler garanti olarak hizalı kalır.
 */
export function logFreqGrid(n, fMin = UI.curveFreqMin, fMax = UI.curveFreqMax) {
  const a = new Float32Array(n);
  const ratio = fMax / fMin;
  for (let i = 0; i < n; i++) a[i] = fMin * Math.pow(ratio, i / (n - 1));
  return a;
}

/** Chrome'un yakalamaya izin vermediği şemalar. */
export const BLOCKED_URL_PATTERNS = [
  /^chrome:\/\//i,
  /^chrome-extension:\/\//i,
  /^chrome-untrusted:\/\//i,
  /^devtools:\/\//i,
  /^about:/i,
  /^edge:\/\//i,
  /^view-source:/i,
  /^https:\/\/chrome\.google\.com\/webstore/i,
  /^https:\/\/chromewebstore\.google\.com/i
];

/** Yakalanamayan sayfalarda sessizce patlamak yerine anlaşılır mesaj vermek için. */
export function isCapturableUrl(url) {
  if (!url) return false;
  return !BLOCKED_URL_PATTERNS.some((re) => re.test(url));
}
