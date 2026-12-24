# INTERZONE Desktop (Tauri v2 + Rust `cpal` / `midir`)

Versión de escritorio nativa de **INTERZONE** manteniendo su arquitectura **100% zero-npm**: el frontend sigue viviendo en [`../dist/`](../dist/) como ES Modules puros (compartido sin duplicación entre navegador web y escritorio), mientras [`../src-tauri/`](../src-tauri/) aporta un motor nativo en tiempo real escrito en Rust.

## Arquitectura híbrida (Web vs. Desktop)

```mermaid
flowchart LR
  UI["dist/app.mjs + Módulos Puros (ES Modules Zero-NPM)"]
  Bridge["dist/desktop-bridge.mjs"]
  Web["Modo Web: Web MIDI + AudioWorklet + IndexedDB"]
  Midi["src-tauri/src/midi_clock.rs (midir + hilo 24 PPQN spin-sleep)"]
  Audio["src-tauri/src/audio_engine.rs (cpal lock-free + WAV 32-bit directo a disco)"]
  Disk["src-tauri/src/storage.rs (Escritura atómica .tmp + fsync + rename)"]

  UI --> Bridge
  Bridge -- "Navegador (Chrome)" --> Web
  Bridge -- "Tauri v2 IPC (withGlobalTauri)" --> Midi
  Bridge -- "Tauri v2 IPC" --> Audio
  Bridge -- "Tauri v2 IPC" --> Disk
```

### Mejoras respecto a la versión Web

1. **Reloj MIDI `24 PPQN` en hilo nativo dedicado (`iz-midi-clock`)**:
   - Corre con planificador híbrido `sleep` + `spin_loop` sub-milisegundo sobre `ALSA` (Linux), `CoreMIDI` (macOS) y `WinMM` (Windows).
   - **Inmune a minimizar o cambiar de ventana** (en Desktop `visibilitychange` no corta el reloj).
   - Cambios de BPM en vivo (`30..300`) mediante `AtomicU64` *lock-free* y envío garantizado de `0xFC` (MIDI Stop) al salir (`RunEvent::Exit`).
2. **Captura de audio `cpal` en tiempo real + *streaming* directo a disco**:
   - Soporta **PipeWire / ALSA / JACK** (`--features jack`) en Linux, **CoreAudio** en macOS y **WASAPI / ASIO** (`--features asio`) en Windows.
   - El callback de audio usa un pool de bloques `Vec<f32>` reciclados por dos canales `crossbeam_channel` acotados (**cero `Mutex`, cero I/O y cero alocaciones en régimen estacionario**).
   - Escribe el audio entrante en vivo como WAV IEEE Float de 32 bits en `<app_data_dir>/live_takes/` y eleva el límite de grabación de **5 minutos a 60 minutos**.
3. **Persistencia atómica en disco**:
   - Autoguardado `.zone` y exportación directa a `~/Documents/INTERZONE/{Sessions,Audio,MIDI}` mediante archivo temporal + `sync_all()` (`fsync`) + `rename` atómico, sin límites de cuota de `IndexedDB`.

---

## Instalación y compilación en openSUSE Tumbleweed

Ejecuta el script incluido para instalar el compilador Rust, cabeceras de `ALSA`/`WebKitGTK 4.1` (`webkitgtk3-devel`), `OpenSSL` y `tauri-cli`:

```bash
./scripts/setup-desktop-opensuse.sh
export PATH="$HOME/.cargo/bin:$PATH"
```

### Ejecutar en desarrollo

```bash
cargo tauri dev
```

### Generar paquete nativo de escritorio (`.rpm`, `.deb`, `.AppImage`)

```bash
cargo tauri build
```

Para habilitar soporte nativo **JACK** en Linux (o **PipeWire-JACK**):

```bash
cargo tauri build -- --features jack
```

*(En Windows con Steinberg ASIO SDK configurado: `cargo tauri build -- --features asio`).*
