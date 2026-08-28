# Privacy Policy — Graphic Equalizer

**Last updated:** 27 August 2026

## Summary

This extension collects no data, stores no data on any server, and sends
nothing anywhere. All audio processing happens inside your browser, in real
time.

## Tab audio

When you press **Enable** on a tab, that tab's audio stream is taken through
Chrome's `tabCapture` API, processed with Web Audio, and played back at the
same moment.

- Audio is **not recorded**, not written to disk, not buffered and kept.
- Audio is **not transmitted anywhere**. The extension makes no network
  requests at all.
- Processing happens only on your machine, in browser memory.
- When you disable the extension or release the tab, the stream ends
  immediately.

Capture starts **only after you explicitly press Enable**. There is no
automatic start; Chrome does not permit capture without user interaction.

## What is stored

Only the settings you make:

| Data | Where | Why |
|---|---|---|
| Live EQ settings (point frequency/gain/Q, filters, trim) | `chrome.storage.local` — this computer only | So your settings survive a browser restart |
| Presets you save | `chrome.storage.sync` — synced across your devices via your Chrome account | So your presets are available on your other machines |

This data consists of numeric setting values and the preset names you type. It
contains no personal information, no browsing history, no page content and no
audio content.

`chrome.storage.sync` data travels through Google's Chrome sync
infrastructure and is subject to Google's privacy policy. This extension's
access to it is limited to your own browser.

When you uninstall the extension, Chrome deletes this data.

## What is never collected

- Browsing history
- The content of pages you visit
- Personal or financial information
- Usage statistics, analytics, crash reports
- Any identifier or cookie

## Permissions and why

| Permission | Reason |
|---|---|
| `tabCapture` | To take the audio stream of the tab you want to equalize. Used only after you press Enable. |
| `offscreen` | Web Audio requires a DOM document, and Manifest V3 service workers have no DOM. The audio engine runs in an invisible offscreen document. |
| `storage` | To save your settings and presets. |
| `activeTab` | To read the current tab's title and address at the moment you press Enable — to show which tab is being processed and to warn on pages that cannot be captured. The broader `tabs` permission is deliberately not requested. |

The extension requests **no host permissions** and injects no scripts into any
site.

## Third-party code

The extension contains no external libraries, CDNs, analytics SDKs or remotely
loaded code. All code ships inside the package and can be inspected.

## Contact

Questions, reports or privacy requests: open an issue at

https://github.com/bugranayir/Graphic-Equalizer-for-Chrome/issues

---

# Gizlilik Politikası — Graphic Equalizer

Bu eklenti hiçbir veri toplamaz, hiçbir sunucuda saklamaz ve hiçbir yere
göndermez. Ses işleme tamamen tarayıcının içinde, gerçek zamanlı yapılır.

Bir sekmede **Enable**'a bastığında o sekmenin ses akışı Chrome'un
`tabCapture` API'si üzerinden alınır, Web Audio ile işlenir ve aynı anda
tekrar çalınır. Ses kaydedilmez, diske yazılmaz, hiçbir yere gönderilmez.
Eklenti hiçbir ağ isteği yapmaz.

Yalnızca senin yaptığın ayarlar saklanır: canlı EQ ayarların bu bilgisayarda
(`chrome.storage.local`), kaydettiğin preset'ler Chrome hesabınla cihazların
arasında (`chrome.storage.sync`). Bunlar sayısal ayar değerleri ve senin
yazdığın preset adlarından ibarettir. Gezinme geçmişi, sayfa içeriği veya ses
içeriği içermez. Eklentiyi kaldırdığında Chrome bu verileri siler.

Eklenti hiçbir siteye erişim izni istemez, hiçbir sayfaya script enjekte
etmez ve harici kod içermez.

İletişim: https://github.com/bugranayir/Graphic-Equalizer-for-Chrome/issues
