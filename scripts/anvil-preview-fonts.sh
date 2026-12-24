#!/bin/bash
# Cache the Google Fonts used by apps/web for ANVIL preview builds (the preview has no internet).
# Reads URLs from <fonts>/missing.txt (written by services/anvil-runner/preview-fonts.cjs) plus
# any given as arguments; stores <sha256(url)[:16]>.css with url() pointing at local woff2 files.
# Run on the Contabo host (needs internet): bash scripts/anvil-preview-fonts.sh [url...]
set -eu
VOL="$(docker volume inspect -f '{{.Mountpoint}}' infra_anvil_runner_data)"
DIR="$VOL/preview-fonts"
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36'
mkdir -p "$DIR/files"
{ [ -f "$DIR/missing.txt" ] && cat "$DIR/missing.txt"; for u in "$@"; do echo "$u"; done; } | sort -u | while read -r url; do
  [ -n "$url" ] || continue
  key="$(printf '%s' "$url" | sha256sum | cut -c1-16)"
  css="$(curl -fsS -m 30 -A "$UA" "$url")"
  for f in $(printf '%s' "$css" | grep -oE 'https://fonts\.gstatic\.com/[^)]+' | sort -u); do
    name="$(printf '%s' "$f" | sha256sum | cut -c1-16).woff2"
    [ -s "$DIR/files/$name" ] || curl -fsS -m 60 -o "$DIR/files/$name" "$f"
    css="${css//"$f"//data/preview-fonts/files/$name}"
  done
  printf '%s\n' "$css" > "$DIR/$key.css"
  echo "cached $key  $url"
done
rm -f "$DIR/missing.txt"
chown -R 10001:10001 "$DIR"
