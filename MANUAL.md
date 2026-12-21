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
| **Estado del motor WASM** | Muestra si el motor `clock.wasm` está cargando, listo o activo (p. ej. `Detenido · Motor WASM listo`). |
| **COMPÁS / PULSO · 4/4** | Contador de posición (`01.01`) que avanza durante la reproducción, el clock o la grabación. |
| **TEMPO BPM** | Define el tempo del clock externo y del mapa de tempo de la sesión (rango `30` a `300`, paso `0.1`). |
| **▶ Iniciar clock** | Envía MIDI Clock (`24 PPQN`) y mensaje **Start** (`0xFA`) por todas las salidas de reloj marcadas. |
| **■ Detener clock** | Detiene el reloj y envía **Stop** (`0xFC`). |
| **● Grabar toma** | Inicia una toma sincronizada de notas MIDI y audio de línea (máximo **5 minutos** por toma). |
| **■ Detener toma** | Finaliza la grabación actual y deja la toma lista para editar y exportar. |

## 3. Barra de herramientas del arreglo y edición de clips

![Barra de herramientas del arreglo y edición de clips](./docs/screenshots/interzone-herramientas-clips.png)

Ubicada encima de la línea de tiempo, permite cargar una demo, reproducir el audio local, ajustar el zoom y editar de forma no destructiva el clip seleccionado.

| Elemento | Uso |
| --- | --- |
| **Cargar demo** | Carga una toma de ejemplo (MIDI + audio) para probar el arreglo, la edición y la exportación sin hardware. |
| **▶ Escuchar audio / ❚❚ Pausar audio** | Reproduce o pausa el audio local de la línea de tiempo. **No** envía notas MIDI ni inicia el clock externo. |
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

El área central contiene la línea de tiempo desplazable horizontalmente con dos pistas independientes:

| Elemento | Uso |
| --- | --- |
| **Regla de compases (`PISTAS`)** | Muestra la numeración de compases. Haz clic para posicionar el cabezal de reproducción. |
| **Cabezal de reproducción** | Línea vertical que indica la posición actual durante la reproducción o grabación. |
| **Pista 01 / MIDI** (azul) | Muestra las notas MIDI grabadas o de la demo. Su cabecera incluye la entrada seleccionada y un **LCD** con el total de notas visibles, posición y duración del clip. |
| **Pista 02 / AUDIO** (rojo) | Muestra la forma de onda capturada o de la demo. Su cabecera incluye la entrada seleccionada, un **LCD** con frecuencia de muestreo, mono/estéreo, posición y duración, y un **medidor de nivel** en tiempo real. |
| **Estado de sesión (pie del arreglo)** | Resume la toma actual (`Sin grabación`, demo o toma grabada) y recuerda que la sesión es 100 % local (sin subir archivos). |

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

### Sección Audio (derecha)

1. Conecta las salidas de línea de tus sintetizadores a tu interfaz de audio.
2. Pulsa **Habilitar audio** y acepta el permiso del navegador.
3. Elige tu interfaz en **Entrada de la interfaz**.
4. Verifica el nivel en el medidor de la pista **02 / AUDIO** y en la lectura de pico en dBFS (la línea inferior muestra `Sin señal` cuando no hay entrada activa).
5. La señal capturada **no** se envía de vuelta a los altavoces para evitar acoples.

## 6. Sesión y exportación

![Panel Sesión y exportación con botones de descarga e importación](./docs/screenshots/interzone-exportacion.png)

Este bloque permite descargar el resultado de la toma o guardar y restaurar la sesión completa de trabajo:

| Botón | Uso |
| --- | --- |
| **↓ MIDI** | Exporta la pista MIDI editada en formato `.mid`, conservando el desplazamiento y el mapa de tempo. |
| **↓ WAV** | Exporta la pista de audio editada en formato `.wav` (incluyendo el silencio inicial si el clip está adelantado). |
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
| `8+N..` | `Float32 LE` | Audio PCM (solo si `take.frames > 0`): canal izquierdo (`frames * 4` bytes) y, si `take.channels === 2`, canal derecho (`frames * 4` bytes). En mono, al importar se duplica el canal izquierdo. |

### Metadatos de la cabecera JSON

| Campo | Tipo | Descripción |
| --- | --- | --- |
| `version` | `number` | Versión del formato (`1`). |
| `name` | `string` | Nombre de la sesión (por defecto `"Sesión INTERZONE"`). |
| `savedAt` | `string` | Fecha y hora de guardado en formato ISO-8601 (`new Date().toISOString()`). |
| `bpm` | `number` | Tempo actual de la sesión (por defecto `120`). |
| `take` | `object \| null` | Toma de audio/MIDI (`null` si la sesión no tiene toma). |
| `take.demo` | `boolean` | `true` si la toma proviene de la demo simulada. |
| `take.duration` | `number` | Duración total de la toma en milisegundos. |
| `take.rate` | `number` | Frecuencia de muestreo en Hz (por defecto `48000`). |
| `take.channels` | `1 \| 2` | Número de canales de audio (`1` mono, `2` estéreo). |
| `take.events` | `{ ms, bytes }[]` | Eventos MIDI originales con marca de tiempo relativa en ms y bytes MIDI. |
| `take.tempos` | `{ ms, bpm }[]` | Mapa de tempos de la toma. |
| `take.frames` | `number` | Cantidad de muestras por canal en el bloque PCM (`0` si no hay audio). |
| `clips` | `object[]` | Clips del arreglo: `{ id, kind: "midi" \| "audio", start, srcStart, srcEnd }`, donde `start` está en negras (*beats*) y `srcStart`/`srcEnd` en ms de la toma fuente. |

## 9. Checklist de hardware (SMK‑37 Pro y dos FM‑1)

> Nota: la detección, grabación de notas MIDI y forma de onda fueron observadas con un **FM‑1** físico. El checklist completo con la **SMK‑37 Pro** y los **dos FM‑1** sigue pendiente de verificación.

- [ ] **Detección**: conectar SMK‑37 Pro y los dos FM‑1 por USB MIDI, pulsar **Detectar dispositivos** y conceder permiso. Verificar que aparecen las tres entradas/salidas con nombres distinguibles.
- [ ] **Clock externo**: marcar las salidas de los tres equipos y pulsar **Iniciar clock** a 120 BPM. Confirmar que siguen el reloj externo.
- [ ] **Cambio 100 → 120 BPM**: con el clock activo, cambiar el BPM a 100 y luego a 120 sin perder fase ni duplicar pulsos.
- [ ] **Start/Stop**: comprobar que **Iniciar clock** envía `0xFA`, **Detener clock** envía `0xFC` y que ocultar la pestaña o desconectar una salida detiene el clock con aviso.
- [ ] **Toma MIDI + audio**: habilitar audio (interfaz de línea), elegir la entrada MIDI, grabar ~30 s y detener. Verificar alineación, exportar `.wav`/`.mid` y probar guardar/reabrir la sesión `.zone`.
- [ ] **Edición de la toma real**: mover el audio al compás 2, recortar un borde, escuchar desde la regla con `Space`/`Enter`, deshacer y exportar; repetir en la pista MIDI.
- [ ] Confirmar que escuchar la línea de tiempo **no** envía notas ni arranca ninguno de los equipos.
