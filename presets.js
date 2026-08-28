/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Hazır preset'ler.
 *
 * Her preset tam bir state değil, varsayılanın üstüne yazılan bir yamadır;
 * yükleme sırasında sanitizeState() ile tamamlanır. Böylece şemaya ileride
 * alan eklenince eski preset'ler kırılmaz.
 */

export const PRESET_VERSION = 1;

export const FACTORY_PRESETS = [
  {
    id: 'flat',
    name: 'Flat',
    // Aynı zamanda "sıfırla" görevi görür.
    patch: {}
  },
  {
    id: 'speech',
    name: 'Speech / Podcast',
    patch: {
      // 100 Hz HPF: konuşmada bu bölgenin altı yalnızca gürültü ve pat sesi.
      hpf: { enabled: true, freq: 100, slope: 12 },
      nodes: [
        { type: 'peaking', freq: 250, gainDb: -3, q: 1.2, enabled: true },  // çamur
        { type: 'peaking', freq: 2500, gainDb: 3, q: 1.0, enabled: true },  // anlaşılırlık
        // 8 kHz'de boost tizleri açıyor ama s/t seslerini patlatıyor.
        // Hafif kesme sibilansı dizginliyor, anlaşılırlık 2.5 kHz'den geliyor.
        { type: 'peaking', freq: 8000, gainDb: -1, q: 0.8, enabled: true }
      ]
    }
  },
  {
    id: 'bass',
    name: 'Bass Boost',
    patch: {
      // 25 Hz HPF: duyulmayan subsonic enerjiyi atıp headroom'u boost'a bırakır.
      hpf: { enabled: true, freq: 25, slope: 12 },
      nodes: [
        { type: 'peaking', freq: 70, gainDb: 6, q: 0.8, enabled: true },
        { type: 'peaking', freq: 300, gainDb: -2, q: 1.0, enabled: true },  // boost çamura dönmesin
        { type: 'peaking', freq: 6300, gainDb: 0, q: 0.9, enabled: false }
      ],
      // Boost'un clip'e itmemesi için: limiter yok, headroom elle açılıyor.
      outputTrimDb: -3
    }
  },
  {
    id: 'latenight',
    name: 'Late Night',
    patch: {
      // Basları kısıp orta bandı öne alır: düşük seviyede anlaşılırlık artar,
      // komşuyu rahatsız eden bölge (bas ve keskin tiz) geri çekilir.
      hpf: { enabled: true, freq: 90, slope: 12 },
      lpf: { enabled: true, freq: 12000, slope: 12 },
      nodes: [
        { type: 'peaking', freq: 150, gainDb: -4, q: 0.9, enabled: true },
        { type: 'peaking', freq: 1600, gainDb: 4, q: 0.8, enabled: true },
        { type: 'peaking', freq: 6300, gainDb: -2, q: 0.8, enabled: true }
      ]
    }
  },
  {
    id: 'laptop',
    name: 'Laptop Speakers',
    patch: {
      // 180 Hz HPF: laptop hoparlörü bu bölgenin altını üretemez; beslemek
      // sadece bozulma ve kabin titremesi yaratır.
      hpf: { enabled: true, freq: 180, slope: 24 },
      nodes: [
        { type: 'peaking', freq: 400, gainDb: -3, q: 1.2, enabled: true },  // kutu
        { type: 'peaking', freq: 1200, gainDb: 2, q: 0.7, enabled: true },  // gövde
        { type: 'peaking', freq: 5000, gainDb: 4, q: 0.9, enabled: true }   // netlik
      ],
      outputTrimDb: -1
    }
  }
];
