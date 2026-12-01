#!/bin/bash
# Runs ON the SiteGround server (piped over SSH by the deploy workflow).
# Resolves the deploy folder and confirms it sits inside a website's
# public_html, so files never land somewhere the web server does not serve.
# Prints "OK <absolute path>" on success; otherwise explains and exits 3.
set -u
cd ~ || exit 3
target=$(realpath -m -- "$1")

roots=()
for r in ~/www/*/public_html; do
  [ -d "$r" ] && roots+=("$(realpath -- "$r")")
done

for r in "${roots[@]}"; do
  case "$target/" in
    "$r"/?*) mkdir -p "$target/assets" && echo "OK $target" && exit 0 ;;
  esac
  if [ "$target" = "$r" ]; then
    echo "REFUSED: $target is the website root itself; use a subfolder such as $r/tournament"
    exit 3
  fi
done

echo "NOT SERVED: $target is not inside any website's public_html, so a browser can never reach it."
echo "Web roots on this account (SG_DEPLOY_PATH should be one of these plus /tournament):"
for r in "${roots[@]}"; do echo "  ${r#"$HOME"/}"; done
[ ${#roots[@]} -eq 0 ] && echo "  (none found under ~/www/*/public_html)"
exit 3
