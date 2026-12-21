# Interstation / INTERZONE

Estación web local (estilo DAW) para controlar sintetizadores por MIDI y grabar audio en tiempo real. **Sin npm, sin backend**: ES Modules, Web Audio (`AudioWorklet`), Web MIDI y WebAssembly.

![Vista principal de INTERZONE](./docs/screenshots/interzone-inicio.png)

## Inicio rápido

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Abre <http://localhost:8000> en Chrome o Chromium de escritorio.

- **Pruebas:** `node --test test.mjs`
- **Reconstruir reloj WASM:** `node build-wasm.mjs`

## Documentación completa

Consulta [**MANUAL.md**](./MANUAL.md) para la guía detallada con capturas de pantalla:

- Conexión de dispositivos MIDI y audio
- Arreglo, LCDs por pista y Mapa de sesión
- Edición no destructiva de clips y atajos (`Space` / `Enter`, flechas, deshacer/rehacer)
- Estructura binaria y metadatos exactos del formato `.zone`
- Checklist de pruebas con hardware físico (SMK‑37 Pro y dos FM‑1)
