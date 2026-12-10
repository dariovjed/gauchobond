#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -m) != aarch64 ]]; then
  printf '%s\n' 'This private runtime recipe targets the ARM64 Ubuntu demo VM.' >&2
  exit 1
fi

mkdir -p .browser-runtime/packages .browser-runtime/font-cache
cd .browser-runtime/packages
apt-get download \
  libatk1.0-0t64:arm64 libatspi2.0-0t64:arm64 libasound2t64:arm64 libgbm1:arm64 \
  libxcomposite1:arm64 libxdamage1:arm64 libxfixes3:arm64 libxrandr2:arm64 \
  libxrender1:arm64 libxi6:arm64 libxres1:arm64 fonts-liberation
for package in ./*.deb; do
  dpkg-deb --extract "$package" ..
done
cat > ../fonts.conf <<'EOF'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir prefix="relative">usr/share/fonts/truetype</dir>
  <cachedir prefix="xdg">font-cache</cachedir>
</fontconfig>
EOF
