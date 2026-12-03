#!/bin/bash
# Runs ON the SiteGround server (piped over SSH by the deploy workflow).
# Turns on the shared event store: writes the SHA-256 hash of the store
# passphrase where public/hnib-store.php looks for it, in a folder BESIDE the
# website's public_html (hnib-tournament-data/), which no URL can reach.
# Usage: sg-store-setup.sh <deploy folder> <sha256 hex>
set -eu
target=$(realpath -m -- "$1")
hash="$2"
case "$hash" in
  *[!0-9a-f]* | "") echo "Bad hash"; exit 3 ;;
esac
[ ${#hash} -eq 64 ] || { echo "Bad hash"; exit 3; }

# Same rule as hnib-store.php: the nearest public_html above the tool's folder.
d="$target"
while [ "$d" != "/" ] && [ "$(basename "$d")" != "public_html" ]; do d=$(dirname "$d"); done
[ "$(basename "$d")" = "public_html" ] || { echo "No public_html above $target"; exit 3; }

store="$(dirname "$d")/hnib-tournament-data"
mkdir -p "$store/events"
chmod 700 "$store" "$store/events"
umask 077
printf '%s\n' "$hash" > "$store/store-key.sha256.tmp"
mv -f "$store/store-key.sha256.tmp" "$store/store-key.sha256"
echo "OK $store"
