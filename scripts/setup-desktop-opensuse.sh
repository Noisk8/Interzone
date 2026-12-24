#!/usr/bin/env bash
# Aprovisionamiento de toolchain nativo para INTERZONE Desktop (Tauri v2 + Rust cpal/midir)
# Optimizado para openSUSE Tumbleweed (PipeWire / JACK / ALSA + WebKitGTK 4.1).
set -euo pipefail

echo "==> [1/3] Instalando dependencias del sistema en openSUSE Tumbleweed..."
sudo zypper --non-interactive install \
  gcc gcc-c++ make pkgconf-pkg-config \
  curl wget file patchelf \
  rust cargo \
  alsa-devel \
  webkitgtk3-devel gtk3-devel libsoup-devel \
  libopenssl-devel \
  libayatana-appindicator3-devel librsvg-devel

export PATH="$HOME/.cargo/bin:$PATH"

echo "==> [2/3] Verificando CLI de Tauri v2 (cargo-tauri)..."
if ! cargo tauri --version >/dev/null 2>&1; then
  cargo install tauri-cli --version "^2.0.0" --locked
fi

echo "==> [3/3] Listo. Si ~/.cargo/bin no está en tu PATH, ejecuta:"
echo "  export PATH=\"\$HOME/.cargo/bin:\$PATH\""
echo ""
echo "Comandos disponibles:"
echo "  - Modo desarrollo:  cargo tauri dev"
echo "  - Build producción: cargo tauri build"
echo "  - Build con JACK:   cargo tauri build -- --features jack"
