# Manual de INTERZONE

Documentación completa de **Interstation / INTERZONE**, estación web local (estilo DAW) para controlar sintetizadores por MIDI y grabar audio en tiempo real usando ES Modules, Web Audio (`AudioWorklet`), Web MIDI y WebAssembly.

![Vista principal de INTERZONE con tema oscuro](./docs/screenshots/interzone-inicio.png)

## 1. Ejecutar en local

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Abre <http://localhost:8000> en **Chrome o Chromium de escritorio** (Web MIDI y la captura de audio requieren `localhost` o `HTTPS`).

- **Pruebas automatizadas**: `node --test test.mjs`
- **Regenerar el motor WASM del clock**: `node build-wasm.mjs`

## 2. Cabecera y barra de transporte

![Cabecera y barra de transporte de INTERZONE](./docs/screenshots/interzone-cabecera-transporte.png)

La franja superior reúne la identidad de la estación, el estado del motor de reloj en WebAssembly y los controles principales de sincronía y grabación.

| Elemento | Uso |
| --- | --- |
| **IZ / INTERZONE** | Marca de la estación local de MIDI y audio. |
| **Estado del motor WASM y Rendimiento** | Muestra si `clock.wasm` está listo/activo y, justo debajo, el medidor de rendimiento en tiempo real (**coste de UI**, **jitter p99** del planificador, **lookahead** adaptable, **xruns** del `AudioWorklet` y consumo de **RAM** frente al presupuesto). |
| **COMPÁS / PULSO · 4/4** | Contador de posición (`01.01`) que avanza durante la reproducción, el clock o la grabación. |
| **TEMPO BPM** | Define el tempo del transporte unificado (`dist/transport.mjs`), actualizando en vivo tanto el MIDI Clock como el metrónomo y el mapa de tempo (rango `30` a `300`, paso `0.1`). |
| **▶ Iniciar clock** | Envía MIDI Clock (`24 PPQN`) y mensaje **Start** (`0xFA`) por todas las salidas de reloj marcadas. |
| **■ Detener clock** | Detiene el reloj y envía **Stop** (`0xFC`). |
| **! Pánico** | Envía **All Sound Off** (`CC 120`) y **All Notes Off** (`CC 123`) en los 16 canales a todas las salidas MIDI conectadas. |
| **● Grabar toma** | Inicia una toma multipista sincronizada de MIDI expresivo (notas, Sustain `CC 64`, CCs, Pitch Bend, Aftertouch, Program Change) y audio por pista (máximo **5 minutos** por toma). |
| **■ Detener toma** | Finaliza la grabación actual (o cancela la cuenta regresiva) y autoguarda la sesión localmente. |
| **♩ Metrónomo** | Activa o desactiva un clic Web Audio sincronizado al reloj de `24 PPQN` (acentuado en el pulso 1 de cada compás y adaptable en vivo a cambios de BPM). |
| **Cuenta 1c** | Si está marcado, reproduce una cuenta regresiva de 1 compás (`1/4` a `4/4`) gobernada por el transporte antes de iniciar la grabación. |

## 3. Rack Multi-Instrumento y Barra de herramientas de clips

![Rack Multi-Instrumento (MIDIs activos) y pistas consecutivas MIDI 01 / AUDIO 01 y MIDI 02 / AUDIO 02](./docs/screenshots/interzone-multipista.png)

### Rack de MIDIs activos (hasta 10 instrumentos con pistas consecutivas)

Sobre el arreglo se encuentra el panel **MIDIs activos** (`01 · RACK MULTI-INSTRUMENTO`), conectado directamente al motor multipista ([`dist/instruments.mjs`](./dist/instruments.mjs)):

- Pulsa **`+ Añadir instrumento`** para agregar hasta **10 instrumentos** (`10/10`), asignando automáticamente el siguiente puerto MIDI libre y un **color único**.
- Cada instrumento genera en el arreglo **su par consecutivo de pistas con el mismo código de color**: **`MIDI 01` + `AUDIO 01`**, **`MIDI 02` + `AUDIO 02`**, …, hasta **`MIDI 10` + `AUDIO 10`**.
- Controles reales por tarjeta (vinculados por **identificador permanente `instId`** en [`dist/project.mjs`](./dist/project.mjs) y [`dist/rack.mjs`](./dist/rack.mjs), de modo que reordenar o eliminar instrumentos nunca mezcla ni intercambia grabaciones):
  - **LED en vivo y monitor de mensajes**: parpadea con el color del instrumento al recibir notas, `CC 64` (Sustain), Pitch Bend, Aftertouch o Program Change.
  - **`●` Armar / `M` Mute / `S` Solo / `VOL` / `↑` `↓`**: arma la grabación por instrumento, controla la mezcla y permite **reordenar visualmente** las pistas sin perder identidad.
  - **`MIDI N · Entrada` + `Canal`**: escucha simultáneamente **múltiples puertos USB MIDI** (o `Todas (*)`) con filtro opcional por canal (`Todos` o `Ch 1`–`Ch 16`).
  - **`AUDIO N · Interfaz` + `Entrada`**: selecciona la interfaz física de audio (`Interfaz predeterminada`, dispositivo específico o `Sin pista de audio`) y el canal (`L+R Est`, `Canal L` o `Canal R`, compartiendo buffers en memoria *zero-copy* cuando varias pistas usan la misma interfaz).
  - **`↓MID` / `↓WAV`**: exporta el *stem* individual (MIDI o WAV) perteneciente al `instId` de ese instrumento.

![Barra de herramientas del arreglo y edición de clips](./docs/screenshots/interzone-herramientas-clips.png)

Ubicada encima de la línea de tiempo, permite cargar una demo, reproducir el audio local, ajustar el zoom y editar de forma no destructiva el clip seleccionado.

| Elemento | Uso |
| --- | --- |
| **Cargar demo** | Carga una toma de ejemplo (MIDI + audio) para probar el arreglo, la edición y la exportación sin hardware. |
| **▶ Escuchar audio / ❚❚ Pausar audio** | Reproduce o pausa el audio local de la línea de tiempo. **No** envía notas MIDI ni inicia el clock externo. |
| **↻ Bucle** | Activa o desactiva la reproducción continua en bucle del audio del arreglo. |
| **Zoom** | Deslizador para acercar o alejar la escala horizontal de compases (`52` a `164` px por compás). |
| **Ajustar a negra** | Activa o desactiva el ajuste magnético (*snap*) a la cuadrícula. Desactivado, el teclado mueve/recorta en pasos de `1/16` de negra. |
| **↶ Deshacer / ↷ Rehacer** | Revierte o rehace ediciones sobre los clips (`Ctrl+Z` / `Ctrl+Y`). |
| **Restablecer recorte** | Devuelve el clip seleccionado a sus límites originales sin afectar la toma fuente. |
| **◀ Mover / Mover ▶** | Desplaza el clip seleccionado hacia atrás o adelante en el arreglo. |
| **⟦− Inicio / Inicio +⟧** | Amplía o acorta el borde inicial del clip (recorte no destructivo). |
| **⟦− Fin / Fin +⟧** | Acorta o amplía el borde final del clip. |
| **Barra de estado del clip** | Muestra el clip seleccionado, sus tiempos y un recordatorio rápido de los atajos de teclado. |

### Atajos de teclado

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

- La reproducción y exportación **WAV** incluyen el silencio inicial cuando un clip se adelanta.
- La exportación **MIDI** conserva el desplazamiento y el mapa de tempo de la sesión. Al recortar MIDI, las notas que cruzan un borde se abren con un *Note On* en el inicio o se cierran con un *Note Off* en el final.

## 4. Arreglo, pistas y LCDs

![Arreglo de INTERZONE con la demo cargada, LCDs por pista y Mapa de sesión](./docs/screenshots/interzone-arreglo.png)

El área central contiene la línea de tiempo desplazable horizontalmente con **parejas consecutivas `MIDI N` / `AUDIO N`** por cada instrumento activo:

| Elemento | Uso |
| --- | --- |
| **Regla de compases (`PISTAS`)** | Muestra la numeración de compases. Haz clic para posicionar el cabezal de reproducción. |
| **Cabezal de reproducción** | Línea vertical que indica la posición actual gobernada por el transporte unificado. |
| **Pistas `MIDI 01..10`** | Muestran las notas y marcadores de controladores (CC / Sustain / Pitch Bend) con el **color del instrumento**. Su LCD indica notas visibles, eventos CC, posición y duración del clip. |
| **Pistas `AUDIO 01..10`** | Ubicadas inmediatamente debajo de su `MIDI N` correspondiente y con **el mismo color de instrumento**. Incluyen medidor de nivel en vivo, forma de onda coloreada, LCD de frecuencia/canales e indicador **CLIP** de saturación (`>= 0.99`). |
| **Estado de sesión y autoguardado** | Resume la toma multipista actual e indica la hora real del último guardado en **IndexedDB** ([`dist/autosave.mjs`](./dist/autosave.mjs)), incluyendo un **diario incremental en vivo cada 2 s** durante la grabación para recuperar tomas interrumpidas y avisos explícitos si se agota el almacenamiento local. |

**Recuperación local.** Al abrir la aplicación en el mismo navegador y origen se restaura también una sesión con un solo instrumento y sin toma. Durante la grabación, «pendiente de autoguardado» significa que todavía no hay una escritura confirmada. «Grabación protegida» cubre los datos guardados hasta la hora indicada, no los segundos posteriores.

Si falla una escritura, el siguiente intento incluye el audio y los eventos MIDI pendientes. Al detener, se intenta guardar el último tramo antes de reemplazar el diario por la sesión completa. Si aparece **fallo de autoguardado**, no cierres la pestaña: detén la toma y exporta un archivo `.zone` antes de seguir. Si se interrumpe la grabación, solo se puede recuperar lo que llegó a guardarse.

## 5. Conectar dispositivos (Dispositivos y ruteo)

![Panel Dispositivos y ruteo con las secciones MIDI y Audio desplegadas](./docs/screenshots/interzone-dispositivos.png)

El panel desplegable **Dispositivos y ruteo** está debajo del arreglo y agrupa la configuración de hardware MIDI y audio en dos columnas.

### Sección MIDI (izquierda)

1. Conecta tus sintetizadores o controladores por USB MIDI (o mediante una interfaz MIDI).
2. Pulsa **Detectar dispositivos** y concede el permiso de Web MIDI en Chrome/Chromium.
3. En **Entrada de notas**, selecciona el puerto desde el que quieres grabar notas MIDI.
4. En **Salidas de reloj**, marca una o varias salidas para enviar el clock externo (24 PPQN) con **Start** (`0xFA`) y **Stop** (`0xFC`).
5. El indicador inferior muestra la última actividad MIDI recibida o `Sin actividad MIDI`.
6. Mantén la pestaña visible mientras envías clock: si se oculta o se desconecta una salida, el reloj se detiene automáticamente.

Durante el envío, el navegador programa pulsos con una ventana mínima de 180 ms para tolerar pausas breves de la interfaz. Los cambios de tempo no modifican pulsos ya enviados a la cola. Un bloqueo más largo aún puede detener el reloj. El indicador de jitter de la interfaz mide el retraso del planificador, no el del cable MIDI.

### Sección Audio (derecha)

1. Conecta las salidas de línea de tus sintetizadores a tu interfaz de audio.
2. Pulsa **Habilitar audio** y acepta el permiso del navegador.
3. Elige tu interfaz en **Entrada de la interfaz**.
4. Ajusta opcionalmente **Compensación de latencia (ms)** (`-250` a `+250` ms) para alinear de forma no destructiva el audio de tus sintetizadores externos respecto al reloj MIDI y al inicio exacto por muestra (`delayFrames` en [`dist/capture.js`](./dist/capture.js)).
5. Verifica el nivel en el medidor de la pista **AUDIO 01** y en la lectura de pico en dBFS (la línea inferior muestra `Sin señal` cuando no hay entrada activa).
6. La señal capturada **no** se envía de vuelta a los altavoces para evitar acoples. Al restaurar una sesión guardada, se respetan las interfaces configuradas por instrumento (incluido `Sin pista de audio`).

## 6. Sesión y exportación

![Panel Sesión y exportación con botones de descarga e importación](./docs/screenshots/interzone-exportacion.png)

Este bloque permite descargar el resultado de la toma o guardar y restaurar la sesión completa de trabajo:

| Botón | Uso |
| --- | --- |
| **↓ MIDI** | Exporta la pista MIDI editada en formato `.mid`, conservando el desplazamiento y el mapa de tempo. |
| **↓ WAV** | Exporta la pista de audio editada en formato `.wav` (con silencio inicial si el clip está adelantado y *fade in/out* automático de `5 ms` para evitar clics en los bordes). |
| **Norm. -1 dB** | Si está marcado, normaliza el pico máximo del audio exportado a `-1 dBFS` sin modificar la toma original. |
| **↓ Guardar .zone** | Descarga un archivo binario sin pérdida con toda la sesión (metadatos, eventos MIDI, audio PCM y edición de clips). |
| **↑ Importar .zone** | Abre el selector de archivos para validar y restaurar una sesión `.zone` guardada previamente. |

## 7. Mapa de sesión

![Bloque Mapa de sesión con diagrama de 16 bits y tabla de direcciones](./docs/screenshots/interzone-mapa-sesion.png)

El **Mapa de sesión** ofrece una vista técnica compacta del estado en tiempo real, inspirada en un mapa de registros de 16 bits (`CLK 15:12`, `PISTA 11:8`, `CLIP 7:0`).

| Dirección | Capítulo | Contiene |
| --- | --- | --- |
| `0x0000` | `00 Transporte` | Estado del motor WASM, posición y tempo. |
| `0x1000` | `01 MIDI` | Puerto de entrada, salidas de reloj y conteo de eventos. |
| `0x2000` | `02 Audio` | Estado de la interfaz de audio, frecuencia de muestreo y nivel. |
| `0x3000` | `03 Clips` | Cantidad y estado de edición de los clips del arreglo. |
| `0x4000` | `04 Toma` | Duración y origen de la toma cargada (demo o real). |

En el pie de página de la aplicación se recuerdan tres reglas clave: el máximo de **5 min por toma**, mantener la pestaña visible mientras se envía clock y **descargar la toma** antes de cerrar el navegador.

## 8. Formato de sesión `.zone`

El botón **↓ Guardar .zone** descarga un archivo binario (versión `1`) sin pérdida definido en [`dist/session.mjs`](./dist/session.mjs), y **↑ Importar .zone** lo valida y restaura:

### Estructura binaria

| Offset (bytes) | Tipo | Contenido |
| --- | --- | --- |
| `0..3` | ASCII (4 bytes) | Magic `"ZONE"` (`0x5A 0x4F 0x4E 0x45`) |
| `4..7` | `uint32 LE` | Longitud `N` en bytes de la cabecera JSON |
| `8..8+N` | UTF-8 | Cabecera JSON con los metadatos de la sesión |
| `8+N..` | `Float32 LE` | Bloques de audio PCM concatenados sin pérdida (uno por cada `pcmIndex` único con `frames > 0`): canal izquierdo (`frames * 4` bytes) y, si `channels === 2`, canal derecho (`frames * 4` bytes). En mono o pistas que comparten interfaz, los bloques PCM idénticos se deduplican mediante `pcmIndex` y al importar se restauran en memoria *zero-copy*. |

### Metadatos de la cabecera JSON

| Campo | Tipo | Descripción |
| --- | --- | --- |
| `version` | `number` | Versión del formato (`1`). |
| `name` | `string` | Nombre de la sesión (por defecto `"Sesión INTERZONE"`). |
| `savedAt` | `string` | Fecha y hora de guardado en formato ISO-8601 (`new Date().toISOString()`). |
| `bpm` | `number` | Tempo actual de la sesión (`30` a `300`, por defecto `120`). |
| `latencyMs` | `number` | Compensación no destructiva de latencia de audio en ms (`-250` a `+250`, por defecto `0`). |
| `instruments` | `object[]` |Configuración del rack multipista (hasta 10 instrumentos con `id` permanente `instId`, `name`, `portId`, `midiChannel`, `audioDeviceId`, `audioChannel`, `latencyMs`, `armed`, `mute`, `solo`, `volume`, `color`). |
| `take` | `object \| null` | Toma de audio/MIDI (`null` si la sesión no tiene toma). |
| `take.demo` | `boolean` | `true` si la toma proviene de la demo simulada. |
| `take.duration` | `number` | Duración total de la toma en milisegundos. |
| `take.rate` | `number` | Frecuencia de muestreo base en Hz (por defecto `48000`). |
| `take.channels` | `1 \| 2` | Número de canales del bloque primario (`1` mono, `2` estéreo). |
| `take.events` | `{ ms, bytes }[]` | Eventos MIDI de la pista primaria con marca de tiempo relativa en ms y bytes MIDI. |
| `take.tempos` | `{ ms, bpm }[]` | Mapa de tempos de la toma. |
| `take.frames` | `number` | Cantidad de muestras por canal en el bloque PCM primario (`0` si la pista 0 no tiene audio). |
| `take.tracks` | `object[]` | Pistas multipista grabadas vinculadas por `instId`, incluyendo `rate`, `channels`, `frames`, `pcmIndex` (`-1` sin audio, o índice al bloque PCM deduplicado), `events`, mezcla (`mute`, `solo`, `volume`) y ruteo. |
| `clips` | `object[]` | Clips no destructivos del arreglo: `{ id, kind: "midi" \| "audio", instId?, track?, start, srcStart, srcEnd }`, donde `instId` vincula el clip permanentemente a su instrumento, `start` está en negras (*beats*) y `srcStart`/`srcEnd` en ms de la toma fuente. |

## 9. Checklist de hardware (SMK‑37 Pro y dos FM‑1)

> Nota: estado actual de las pruebas en hardware real con la **SMK‑37 Pro** y los **dos FM‑1** (los puntos marcados `[x]` ya fueron verificados; queda pendiente confirmar el último punto `[ ]`).

- [x] **Detección**: conectar SMK‑37 Pro y los dos FM‑1 por USB MIDI, pulsar **Detectar dispositivos** y conceder permiso. Verificar que aparecen las tres entradas/salidas con nombres distinguibles.
- [x] **Clock externo**: marcar las salidas de los tres equipos y pulsar **Iniciar clock** a 120 BPM. Confirmar que siguen el reloj externo.
- [x] **Cambio de  BPM**: con el clock activo, cambiar el BPM a 100 y luego a 120 sin perder fase ni duplicar pulsos.
- [x] **Start/Stop**: comprobar que **Iniciar clock** envía `0xFA`, **Detener clock** envía `0xFC` y que ocultar la pestaña o desconectar una salida detiene el clock con aviso.
- [x] **Toma MIDI + audio**: habilitar audio (interfaz de línea), elegir la entrada MIDI, grabar ~30 s y detener. Verificar alineación, exportar `.wav`/`.mid` y probar guardar/reabrir la sesión `.zone`.
- [x] **Edición de la toma real**: mover el audio al compás 2, recortar un borde, escuchar desde la regla con `Space`/`Enter`, deshacer y exportar; repetir en la pista MIDI.
- [ ] Confirmar que escuchar la línea de tiempo **no** envía notas ni arranca ninguno de los equipos.

### Pruebas locales sin hardware

- `node --test test.mjs`: pruebas de módulos, incluidas escrituras fallidas y reintentos.
- `node stress-test.mjs`: cinco minutos simulados a 48 kHz en dos pistas, con diez fallos de escritura. Compara las muestras y los eventos recuperados con los originales. No mide el tiempo real de captura.
- `node browser-test.mjs`: requiere Playwright disponible para Node y Chromium instalado (opcionalmente, indica su ejecutable con `CHROME_BIN`). Usa un perfil temporal y dispositivos simulados. Comprueba la reapertura con IndexedDB, incluso después de abortar transacciones. No accede a las sesiones personales.

### Medición opcional con retorno MIDI físico

Conecta por cable una salida MIDI a una entrada libre de la interfaz. Usa puertos dedicados, sin eco, secuenciadores ni otras fuentes de reloj. Cierra otras sesiones de Interzone antes de medir. En un entorno gráfico con Playwright y Chromium completo, sustituye los nombres por los que muestra Web MIDI:

```sh
node --test-name-pattern="Retorno MIDI físico" browser-test.mjs --loopback "Nombre de salida" "Nombre de entrada"
```

Concede el permiso MIDI en la ventana de Chromium y mantenla visible. La prueba requiere una coincidencia exacta y única por puerto. Envía 241 pulsos de reloj a 120 BPM durante unos 5 s, sin mensajes de inicio, parada ni notas. Compara la hora de envío programada con la marca de tiempo del retorno. Informa mediana, percentil 99 y máximo en ms de la latencia de ida y vuelta (`roundTripMs`) y del error absoluto de intervalo (`intervalErrorMs`). Si faltan o sobran pulsos, descarta la medición. No mide la latencia de audio ni la de un sintetizador.
