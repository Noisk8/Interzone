# Interstation / INTERZONE

Estación web local (estilo DAW) con estética oscura de plano técnico para controlar sintetizadores por MIDI y grabar audio en tiempo real. **Sin npm, sin backend**: todo se ejecuta en el navegador usando ES Modules, Web Audio (`AudioWorklet`), Web MIDI y WebAssembly.

![Vista principal de INTERZONE con tema oscuro](./docs/screenshots/interzone-inicio.png)

## Funcionalidades principales

- **Transporte y reloj MIDI con WebAssembly**: envío de MIDI Clock (24 PPQN) con marcas de tiempo, Start (`0xFA`) y Stop (`0xFC`) a múltiples salidas simultáneas usando `dist/clock.wasm`.
- **Grabación local MIDI + Audio**: captura simultánea de eventos MIDI y audio estéreo/mono mediante `AudioWorklet` (`dist/capture.js`), con medidor de nivel en tiempo real.
- **Arreglo con edición no destructiva de clips**: pista MIDI (azul) y pista de audio (rojo) con forma de onda, regla en 4/4, zoom, ajuste a negra y deshacer/rehacer (`dist/clips.mjs`).
- **Paneles LCD por pista y Mapa de sesión**: cada cabecera muestra un resumen en tiempo real (notas visibles o frecuencia/canales, posición y duración del clip). Debajo del arreglo, la tabla **Mapa de sesión** resume el estado de transporte, MIDI, audio, clips y toma.
- **Sesiones `.zone` y exportación estándar**: guarda e importa el proyecto completo en formato binario `.zone` (`dist/session.mjs`), o exporta audio en `.wav` y secuencias en `.mid` (`dist/codec.mjs`).

![Arreglo de INTERZONE con la demo cargada, LCDs por pista y Mapa de sesión](./docs/screenshots/interzone-arreglo.png)

## Ejecutar en local

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Abre <http://localhost:8000> en **Chrome o Chromium de escritorio** (Web MIDI y la captura de audio requieren `localhost` o `HTTPS`).

- **Pruebas automatizadas**: `node --test test.mjs`
- **Regenerar el motor WASM del clock**: `node build-wasm.mjs`

## Conectar dispositivos MIDI y audio

Abre el panel **Dispositivos y ruteo** debajo del arreglo:

### MIDI (entrada de notas y reloj externo)

1. Conecta tus sintetizadores o controladores por USB MIDI (o mediante una interfaz MIDI).
2. Pulsa **Detectar dispositivos** y concede el permiso de Web MIDI en Chrome/Chromium.
3. En **Entrada de notas**, selecciona el puerto desde el que quieres grabar notas MIDI.
4. En **Salidas de reloj**, marca una o varias salidas para enviar el clock externo (24 PPQN) con **Start** (`0xFA`) y **Stop** (`0xFC`).
5. Mantén la pestaña visible mientras envías clock: si se oculta o se desconecta una salida, el reloj se detiene automáticamente.

### Audio (entrada de línea)

1. Conecta las salidas de línea de tus sintetizadores a tu interfaz de audio.
2. Pulsa **Habilitar audio** y acepta el permiso del navegador.
3. Elige tu interfaz en **Entrada de la interfaz**.
4. Verifica el nivel en el medidor de la pista **02 / AUDIO** y en la lectura en dBFS (la señal capturada no se envía de vuelta a los altavoces para evitar acoples).

## Edición de clips y atajos

Cada pista (MIDI y audio) tiene un clip que guarda únicamente sus datos de edición: posición en el arreglo (en negras sobre el mapa de tempo) y tramo de la toma fuente que reproduce. Los buffers PCM y los eventos MIDI originales nunca se modifican.

| Acción | Ratón | Teclado |
| --- | --- | --- |
| Reproducir / pausar línea de tiempo | botones `▶ Escuchar audio` / `❚❚ Pausar audio` | `Space` o `Enter` |
| Seleccionar clip | clic en el clip | `Tab` hasta la pista |
| Mover clip | arrastrar el cuerpo | `←` / `→` (con la pista enfocada) |
| Recortar inicio | arrastrar borde izquierdo | `Alt` + `←` / `→` |
| Recortar fin | arrastrar borde derecho | `Mayús` + `←` / `→` |
| Deshacer / rehacer | botones | `Ctrl+Z` / `Ctrl+Y` (o `Ctrl+Mayús+Z`) |
| Cancelar arrastre | — | `Esc` |

También hay botones equivalentes en la barra de herramientas (**Mover**, **Inicio**, **Fin**, **Restablecer recorte**). Con **Ajustar a negra** activo, los movimientos y bordes se alinean a la cuadrícula; al desactivarlo, el teclado avanza en pasos de `1/16` de negra.

- La reproducción y exportación **WAV** incluyen el silencio inicial cuando un clip se adelanta.
- La exportación **MIDI** conserva el desplazamiento y el mapa de tempo de la sesión. Al recortar MIDI, las notas que cruzan un borde se abren con un *Note On* en el inicio o se cierran con un *Note Off* en el final.
- La reproducción de la línea de tiempo solo reproduce audio local en el navegador: **no** envía notas MIDI ni inicia el clock externo.

## Formato de sesión `.zone`

El botón **↓ Guardar .zone** descarga un archivo binario (versión 1) sin pérdida que conserva el proyecto completo, y **↑ Importar .zone** lo restaura:

1. `[0..3]` Magic ASCII `"ZONE"`.
2. `[4..7]` `uint32 LE` con la longitud de la cabecera JSON.
3. `[8..8+N)` JSON UTF-8 con `version`, `name`, `savedAt`, `bpm`, metadatos de `take` (`duration`, `rate`, `channels`, `events`, `tempos`, `frames`) y `clips`.
4. `[8+N..)` Audio PCM `Float32` LE (canal izquierdo y, si es estéreo, canal derecho).

## Checklist de hardware (SMK‑37 Pro y dos FM‑1)

> Nota: la detección, grabación de notas MIDI y forma de onda fueron observadas con un **FM‑1** físico. El checklist completo con la **SMK‑37 Pro** y los **dos FM‑1** sigue pendiente de verificación.

- [ ] **Detección**: conectar SMK‑37 Pro y los dos FM‑1 por USB MIDI, pulsar **Detectar dispositivos** y conceder permiso. Verificar que aparecen las tres entradas/salidas con nombres distinguibles.
- [ ] **Clock externo**: marcar las salidas de los tres equipos y pulsar **Iniciar clock** a 120 BPM. Confirmar que siguen el reloj externo.
- [ ] **Cambio 100 → 120 BPM**: con el clock activo, cambiar el BPM a 100 y luego a 120 sin perder fase ni duplicar pulsos.
- [ ] **Start/Stop**: comprobar que **Iniciar clock** envía `0xFA`, **Detener clock** envía `0xFC` y que ocultar la pestaña o desconectar una salida detiene el clock con aviso.
- [ ] **Toma MIDI + audio**: habilitar audio (interfaz de línea), elegir la entrada MIDI, grabar ~30 s y detener. Verificar alineación, exportar `.wav`/`.mid` y probar guardar/reabrir la sesión `.zone`.
- [ ] **Edición de la toma real**: mover el audio al compás 2, recortar un borde, escuchar desde la regla con `Space`/`Enter`, deshacer y exportar; repetir en la pista MIDI.
- [ ] Confirmar que escuchar la línea de tiempo **no** envía notas ni arranca ninguno de los equipos.
