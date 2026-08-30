# Graphic Equalizer

A real parametric EQ for whatever is playing in your browser tab.

Chrome gives you one volume slider. This starts where that ends.

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/aimaiajbcklekcopdmkeigdpgjpnbpkd)**

![Graphic Equalizer](screenshot.png)

---

Three points sit directly on the frequency response curve. Drag horizontally
for frequency, vertically for gain. Click a point and its settings open right
next to it — filter shape, frequency, gain, Q. Double-click and it snaps back
to flat.

High-pass and low-pass live on the same curve. While they're off, their
response sits there as a faint dashed line, so you can see where the cut will
land before you commit to it. One click and it joins the curve.

## Controls

**Points 1 2 3** — The EQ bands. Drag for frequency and gain, click for the
settings panel. Shape buttons switch between bell, low shelf and high shelf;
the active one glows. Gain runs -24 to +12 dB, Q from 0.3 to 6.

**H and L** — High-pass and low-pass, always on the curve. Horizontal drag
only; they have no gain. 12 or 24 dB/oct, both true Butterworth.

**Bypass** — Takes the whole EQ out of the path. Crossfaded, so A/B is instant
and silent.

**Spectrum** — Live analyser behind the curve. Turn it off when you would
rather trust your ears.

**Trim** — Output level, sitting as a fader over the meter. The control to
reach for when matching against bypass. Double-click returns it to 0 dB.

**Preset** — Five to start with: Flat, Speech/Podcast, Bass Boost, Late Night,
Laptop Speakers. Save your own and they follow your Chrome account across
machines.

## Keyboard

| Key | Action |
|---|---|
| `1` `2` `3` | Select a point |
| `H` / `L` | Select high-pass / low-pass |
| `←` `→` | Frequency, fine (1/24 octave) |
| `↑` `↓` | Gain, fine (0.1 dB) |
| `Shift` + arrow | Coarse step |
| `Enter` | Open the settings panel |
| `Space` | Enable / disable the selected point |
| `Esc` | Close the panel |
| `B` | Master bypass |

## Under the hood

Coefficients were verified against the browser's own frequency response, not
assumed:

- 12 and 24 dB/oct both land at exactly -3.01 dB at the cutoff. Real
  Butterworth pole values, not approximations.
- A disabled band passes signal through a mathematically unity filter. Phase
  response does not change.
- Bypass and slope changes are crossfaded. No clicks.
- Every parameter move is ramped. No zipper noise.
- No lookahead and no buffering in the chain. The EQ adds no latency of its own.

## Privacy

Audio never leaves your browser. Nothing is recorded, nothing is uploaded. The
extension makes no network requests, ships no external code, and asks for no
access to any website.

Full policy: [PRIVACY.md](PRIVACY.md)

## Good to know

- Chrome's own pages (`chrome://`, the Web Store) cannot be captured. Chrome
  does not allow it.
- DRM-protected content may come through silent.
- You press Enable once per tab. Chrome does not allow automatic capture.

## Building

No build step — the extension is plain ES modules.

```
git clone https://github.com/bugranayir/Graphic-Equalizer-for-Chrome.git
```

In Chrome: open `chrome://extensions`, turn on **Developer mode**, choose
**Load unpacked** and select the folder.

To produce a Web Store package:

```
./package.sh
```

Requires Chrome 116 or newer.

## License

GNU General Public License v3.0 — see [LICENSE](LICENSE).

---

Graphic Equalizer is free.

If it earns a place in your listening, supporting the Patreon is what keeps the
next one coming.

**[fatbird Studios](https://fatbird-studios.com)**
