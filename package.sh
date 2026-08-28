#!/bin/sh
# Chrome Web Store paketi. Geliştirme dosyaları dahil edilmez.
set -e
NAME="graphic-equalizer"
VERSION=$(node -p "require('./manifest.json').version")
OUT="$NAME-$VERSION.zip"

rm -f "$OUT"
zip -r -q "$OUT" \
  manifest.json \
  config.js dsp.js presets.js background.js offscreen.js popup.js \
  offscreen.html popup.html popup.css \
  ui/ icons/ \
  -x '*.DS_Store'

echo "$OUT  ($(du -h "$OUT" | cut -f1))"
unzip -l "$OUT" | tail -n 1
