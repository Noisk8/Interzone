# Recording reliability — recoverable multitrack recording under load
Branch: fix/recording-reliability from 694844e · ask-on-risk · forecast ~380 lines; implementation 665 (464 + 39 + 162).
Checks: node --test test.mjs; node browser-test.mjs; node stress-test.mjs.

## Specs
- S1 “Garantizar la integridad de las grabaciones ante errores de almacenamiento.” Retry uncommitted audio/MIDI exactly once on recovery; never claim a failed checkpoint is protected.
- S2 “Corregir la restauración completa de sesiones.” Reload one audio instrument without a take; preserve settings.
- S3 “Estabilidad del reloj MIDI” / “Medir jitter y latencia MIDI con hardware real.” Exercise queued clock through UI stalls and measure only on a real loopback if available.
- S4 “Ejecutar pruebas de estrés con grabaciones multipista prolongadas.” Exercise a full five-minute take with synthetic tracks (not hardware proof).
- S5 “Automatizar pruebas completas en navegador, no solamente de módulos individuales.” Drive browser recording, reload and recovery using isolated storage.

## Tasks
- T1 S1,S2,S4,S5 inline (shared recovery path and browser fixture, mapped audit), verified; Risk: items 1,4 (journal lifetime and write ordering); 0a09bc9 + 3414c80.
- T2 S3,S5 inline (reuse T1 browser harness), software verified, hardware blocked; Risk: item 4 (clock scheduling); aea2c50.

## Log
L1 2026-12-22:
> beuno impolementa los cambios para Interzone avanzó considerablemente. Ya tiene una arquitectura multipista más sólida, pero todavía no lo consideraría listo para grabaciones profesionales críticas.
>
> ### Comparativa con la auditoría anterior
>
> | Componente | Antes | Ahora |
> |---|---|---|
> | Identidad de pistas | 🔴 | 🟢 Corregido |
> | Sincronización de grabación | 🔴 | 🟡 Mejorado |
> | Autoguardado durante grabación | 🔴 | 🟡 Implementado con fallos |
> | Recuperación de sesiones | 🔴 | 🟡 Parcial |
> | Rendimiento gráfico | 🟡 | 🟢 Caché incremental |
> | Exportación WAV | 🟡 | 🟢 Worker dedicado |
> | Monitor de rendimiento | 🔴 | 🟢 Implementado |
> | Integración continua | 🔴 | 🟢 Implementada |
> | Pruebas automatizadas | 25 | 45/45 aprobadas |
>
> ## Problemas que siguen pendientes
>
> ### 🔴 1. Posible pérdida de grabaciones
>
> Confirmado mediante una prueba de fallo inducido.
>
> El autoguardado marca los datos como guardados antes de confirmar que se escribieron correctamente.
>
> Resultado de la prueba:
>
> - Primera escritura: falla.
> - Segundo intento: informa éxito.
> - Recuperación: ninguna grabación recuperada.
>
> La interfaz puede mostrar «Grabación protegida» cuando realmente no lo está.
>
> autosave.mjs:245-250
>
> ### 🟠 2. Restauración incompleta
>
> Una sesión con un único instrumento de audio y sin grabación puede perder su configuración al reiniciar.
>
> El problema está en la condición que determina si se restaura la sesión.
>
> app.mjs:1174
>
> ### 🟠 3. Estabilidad del reloj MIDI
>
> El nuevo Worker mejora la arquitectura, pero el procesamiento del transporte y el envío MIDI todavía dependen del hilo principal.
>
> Un bloqueo prolongado de la interfaz puede afectar la sincronización.
>
> heartbeat.mjs:47
>
> ## Qué falta para considerarlo profesional
>
> En orden de prioridad:
>
> 1. Garantizar la integridad de las grabaciones ante errores de almacenamiento.
> 2. Corregir la restauración completa de sesiones.
> 3. Medir jitter y latencia MIDI con hardware real.
> 4. Ejecutar pruebas de estrés con grabaciones multipista prolongadas.
> 5. Automatizar pruebas completas en navegador, no solamente de módulos individuales.
>
> ## Veredicto
>
> Estado actual: beta avanzada.
>
> El salto arquitectónico es real. Ya no priorizaría incorporar funcionalidades nuevas. Me concentraría en la confiabilidad, la recuperación de datos y la estabilidad temporal.
>
> Un músico puede tolerar que falte una herramienta de edición. Lo que no puede tolerar es perder una toma irrepetible.
>
> Auditoría realizada sobr

L2 Baseline: 45 Node cases pass. ALSA has no /dev/snd/seq, amidi reports no sound card. No physical measurement possible here.
L3 T1 RED: dropped note and missing header after put failure; Chromium reopened 120 instead of 139 BPM and no take after transaction abort. GREEN: node test.mjs 48/48; node --test test.mjs and focused Diario: pass. Playwright Chromium with simulated audio and MIDI 3/3, including aborted final snapshot. Accelerated 300 s x 2 mono tracks at 48 kHz, 4800 events, 10 write failures: exact recovery. Independent differential: baseline [60], candidate [60,61]. No new UI feature or format. Rollback: revert recovery unit with app, autosave, tests and manual together.
L4 0a09bc9 high risk RDD granted; correction 3414c80 RED then GREEN: cancelled count-in persists 19 ms setting. Chromium 4/4; Node 48/48. Review approved, acknowledged. Shared journal is for one active tab only; injected storage backends lack the default IndexedDB atomicity. Extra lines reflect integration tests and this log.
L5 T2 starting. Reuse isolated browser, simulated timestamps only. Physical loopback requires an attached MIDI interface.
L6 T2 RED Chromium: 120 ms UI stall stopped the clock. GREEN: five Chromium scenarios plus one stats test pass; Node 49/49, node --test test.mjs and stress check pass. Independent differential verifies 120 ms continuity, 400 ms safe stop. Rollback: revert clock, harness and manual together.
L7 Physical timing not measured. No ALSA device; headless Web MIDI permission denied during missing-port probe. Optional --loopback now requires visible Chromium and manual permission with a dedicated cable; not run here. Next: collect real measurements per MANUAL.md.
L8 aea2c50 high risk RDD granted, approved and acknowledged. Advisory: committed test covers early stall only. Extra isolated Chromium check after 160 messages passed with 190 scheduled pulses and 180 ms lookahead; no physical timing inferred. No source changes after approval. Hardware loopback remains pending.
