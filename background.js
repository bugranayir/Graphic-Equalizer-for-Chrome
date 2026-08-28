/*
 * Graphic Equalizer for Chrome — Copyright (C) 2026 fatbird Studios
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version. See the LICENSE file for the full text.
 */

/**
 * Service worker — yalnızca yönlendirici.
 * Burada audio state TUTULMAZ: MV3'te SW istediği an uykuya geçer ve DOM'u yoktur.
 * Tek gerçek kaynak offscreen dokümandaki chains Map'idir; SW her seferinde ona sorar.
 */

const OFFSCREEN_PATH = 'offscreen.html';

/**
 * Storage burada yaşar, offscreen'de DEĞİL: offscreen dokümanların yalnızca
 * chrome.runtime erişimi var, chrome.storage orada undefined. Offscreen
 * okuma/yazma için buraya mesaj atar.
 *
 * Canlı ayar local'de (sık yazılıyor, sync'in dakika/saat limitine takılmasın).
 * Preset'ler sync'te ve HER BİRİ AYRI ANAHTARDA: sync'in 8 KB/öğe sınırı tek
 * bir diziyi birkaç preset sonra doldururdu.
 */
const LIVE_KEY = 'liveState';
const PRESET_PREFIX = 'p_';

/**
 * Eklenti başına tek offscreen doküman olabilir. Eşzamanlı iki createDocument
 * çağrısı "Only a single offscreen document may be created" hatası verir.
 * Hatayı try/catch ile yutmak yerine oluşturma sözünü tek değişkende tutup
 * ikinci çağıranı aynı söze bağlıyoruz.
 */
let creatingOffscreen = null;

async function hasOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    // USER_MEDIA, AUDIO_PLAYBACK değil: AUDIO_PLAYBACK 30 sn ses çalmazsa dokümanı
    // kapatır ve kullanıcı videoyu duraklattığında EQ ölürdü.
    reasons: ['USER_MEDIA'],
    justification: 'Sekme sesini Web Audio ile işlemek için MediaStream tutulur.'
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function closeOffscreenDocumentIfIdle(remaining) {
  if (remaining > 0) return;
  if (!(await hasOffscreenDocument())) return;
  await chrome.offscreen.closeDocument();
}

function sendToOffscreen(type, payload) {
  return chrome.runtime.sendMessage({ target: 'offscreen', type, payload });
}

async function setBadge(tabId, on) {
  // Sekmeye özel badge: hangi sekmelerin yakalı olduğu tek bakışta görünsün.
  await chrome.action.setBadgeText({ tabId, text: on ? 'ON' : '' });
  if (on) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#1DB954' });
  }
}

/**
 * Sekme adını belirle. Popup ENABLE anında activeTab iznine sahip olduğu için
 * adı oradan geçirir; gelmezse burada chrome.tabs.get ile denenir ve son çare
 * sekmenin penceredeki sırası olur. Ham tabId anlamsız bir sayı, gösterilmez.
 */
async function resolveLabel(tabId, label) {
  const clean = (label || '').trim();
  if (clean) return clean.slice(0, 60);
  try {
    const tab = await chrome.tabs.get(tabId);
    const title = (tab.title || '').trim();
    if (title) return title.slice(0, 60);
    if (tab.url) {
      try { return new URL(tab.url).host; } catch { /* URL değilse geç */ }
    }
    if (typeof tab.index === 'number') return 'Sekme ' + (tab.index + 1);
  } catch {
    // tabs izni yok ve activeTab grant'i geçmiş olabilir; sessizce düş.
  }
  return 'Sekme';
}

async function startCapture(tabId, label) {
  await ensureOffscreenDocument();

  // Bu çağrı user gesture gerektirir; popup'ın açılmış olması bunu sağlar.
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (err) {
    // Chrome'un ham mesajları teşhis için yeterli değil; ne yapılacağını söyle.
    const raw = err && err.message ? err.message : String(err);
    if (/gesture/i.test(raw)) {
      throw new Error('Chrome bu işlem için doğrudan bir tıklama istiyor. Popup\'ı kapatıp ENABLE\'a tekrar bas.');
    }
    // Bu kontrol generic "cannot" dalından ÖNCE gelmeli: Chrome zaten yakalı
    // bir sekme için "Cannot capture a tab with an active stream" diyor ve
    // aşağıdaki dal onu yanlışlıkla "yakalanamayan sayfa" sanıyordu.
    if (/active stream|already|in use|being captured/i.test(raw)) {
      throw new Error('Bu sekme zaten yakalanmış durumda. Popup\'ı kapatıp yeniden aç.');
    }
    if (/cannot|not.*captur|invalid/i.test(raw)) {
      throw new Error('Bu sekmenin sesi yakalanamıyor. Chrome iç sayfaları ve Web Store yakalanamaz.');
    }
    throw new Error('Yakalama başlatılamadı: ' + raw);
  }

  // Sekme adı yakalama anında geçiriliyor: popup o an activeTab iznine sahip
  // ve başlığı okuyabiliyor. Sonradan chrome.tabs.get ile okumak "tabs" izni
  // ister, o da Store'da tarama geçmişi uyarısı çıkarır — kaçınıldı.
  const res = await sendToOffscreen('offscreen:start', {
    tabId,
    streamId,
    label: await resolveLabel(tabId, label)
  });
  if (!res || !res.ok) {
    throw new Error((res && res.error) || 'Offscreen doküman yanıt vermedi.');
  }
  await setBadge(tabId, true);
  return res;
}

async function stopCapture(tabId) {
  if (!(await hasOffscreenDocument())) {
    await setBadge(tabId, false);
    return [];
  }
  const res = await sendToOffscreen('offscreen:stop', { tabId });
  await setBadge(tabId, false);
  await closeOffscreenDocumentIfIdle(res ? res.remaining : 0);
  return (res && res.tabs) || [];
}

async function getStatus(tabId) {
  if (!(await hasOffscreenDocument())) return { capturing: false, offscreenExists: false };
  const res = await sendToOffscreen('offscreen:status', { tabId });
  return { ...(res || { capturing: false }), offscreenExists: true };
}

async function handleMessage(type, payload) {
  switch (type) {
    case 'capture:start': {
      const res = await startCapture(payload.tabId, payload.label);
      return { ok: true, diagnostics: res.diagnostics, tabs: res.tabs };
    }
    case 'capture:stop': {
      const tabs = await stopCapture(payload.tabId);
      return { ok: true, tabs };
    }
    case 'capture:status': {
      const status = await getStatus(payload.tabId);
      return { ok: true, ...status };
    }
    case 'capture:ensure-offscreen': {
      // Test paneli sekme yakalamadan da çalışır; doküman yine de gerekli.
      await ensureOffscreenDocument();
      return { ok: true };
    }
    case 'storage:load-live': {
      const got = await chrome.storage.local.get(LIVE_KEY);
      const rec = got[LIVE_KEY];
      if (!rec) return { ok: true, state: null, presetId: '' };
      // Eski kayıt biçimi (düz state) da okunabilsin.
      const isWrapped = rec && typeof rec === 'object' && 'state' in rec;
      return {
        ok: true,
        state: isWrapped ? rec.state : rec,
        presetId: isWrapped ? rec.presetId || '' : ''
      };
    }
    case 'storage:save-live': {
      await chrome.storage.local.set({
        [LIVE_KEY]: { state: payload.state, presetId: payload.presetId || '' }
      });
      return { ok: true };
    }
    case 'storage:list-presets': {
      const all = await chrome.storage.sync.get(null);
      const user = Object.keys(all)
        .filter((k) => k.startsWith(PRESET_PREFIX))
        .map((k) => all[k])
        .filter((p) => p && p.id && p.name);
      return { ok: true, user };
    }
    case 'storage:get-preset': {
      const key = PRESET_PREFIX + payload.id;
      const got = await chrome.storage.sync.get(key);
      return { ok: true, entry: got[key] || null };
    }
    case 'storage:save-preset': {
      await chrome.storage.sync.set({ [PRESET_PREFIX + payload.entry.id]: payload.entry });
      return { ok: true };
    }
    case 'storage:delete-preset': {
      await chrome.storage.sync.remove(PRESET_PREFIX + payload.id);
      return { ok: true };
    }
    case 'capture:idle': {
      await closeOffscreenDocumentIfIdle(0);
      return { ok: true };
    }
    case 'capture:ended': {
      // Offscreen'den gelen "stream kendiliğinden bitti" bildirimi (sekme kapandı,
      // kullanıcı paylaşımı durdurdu vb.). Burada yalnızca badge temizlenir.
      await setBadge(payload.tabId, false);
      await closeOffscreenDocumentIfIdle(payload.remaining || 0);
      return { ok: true };
    }
    default:
      return { ok: false, error: 'Bilinmeyen mesaj tipi: ' + type };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== 'background') return;

  // Hatalar yutulmaz: her zaman { ok, error } ile popup'a döner.
  handleMessage(message.type, message.payload || {})
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));

  return true; // async yanıt
});

/** Sekme kapanınca stream'i bırak; ölü stream birikmesini önler. */
chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (!(await hasOffscreenDocument())) return;
  const status = await getStatus(tabId);
  if (status.capturing) await stopCapture(tabId);
});
