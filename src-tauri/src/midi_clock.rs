// Motor MIDI nativo de INTERZONE Desktop (midir + hilo dedicado 24 PPQN spin-sleep).
// - Jitter sub-milisegundo independiente del WebView y sin corte al minimizar ventana.
// - BPM atómico lock-free (AtomicU64) para cambios de tempo en vivo sin pérdida de fase.
// - Garantía de hardware: envía siempre 0xFC (MIDI Stop) al detener o cerrar la aplicación.

use midir::{Ignore, MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const PPQN: f64 = 24.0;
const MIN_BPM: f64 = 30.0;
const MAX_BPM: f64 = 300.0;

#[derive(Clone, Serialize)]
pub struct MidiPortDto {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Serialize)]
pub struct MidiPortListDto {
    pub inputs: Vec<MidiPortDto>,
    pub outputs: Vec<MidiPortDto>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MidiInPayload {
    port_id: String,
    time_stamp_ms: f64,
    bytes: Vec<u8>,
}

struct ClockHandle {
    running: Arc<AtomicBool>,
    bpm_bits: Arc<AtomicU64>,
    join: Option<JoinHandle<()>>,
}

impl ClockHandle {
    fn stop(&mut self) {
        self.running.store(false, Ordering::Release);
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

pub struct MidiEngine {
    origin: Instant,
    inputs: HashMap<String, MidiInputConnection<()>>,
    outputs: HashMap<String, MidiOutputConnection>,
    clock: Option<ClockHandle>,
}

impl MidiEngine {
    pub fn new() -> Self {
        Self {
            origin: Instant::now(),
            inputs: HashMap::new(),
            outputs: HashMap::new(),
            clock: None,
        }
    }

    pub fn shutdown(&mut self) {
        if let Some(mut clk) = self.clock.take() {
            clk.stop();
        }
        for (_, conn) in self.outputs.iter_mut() {
            let _ = conn.send(&[0xFC]);
        }
        self.outputs.clear();
        self.inputs.clear();
    }
}

pub type SharedMidiEngine = Mutex<MidiEngine>;

fn clamp_bpm(bpm: f64) -> f64 {
    if bpm.is_finite() {
        bpm.clamp(MIN_BPM, MAX_BPM)
    } else {
        120.0
    }
}

fn port_id(prefix: &str, idx: usize, name: &str) -> String {
    format!("{}-{}-{}", prefix, idx, name.trim())
}

#[tauri::command]
pub fn midi_list_ports() -> Result<MidiPortListDto, String> {
    let midi_in = MidiInput::new("interzone-probe-in").map_err(|e| e.to_string())?;
    let midi_out = MidiOutput::new("interzone-probe-out").map_err(|e| e.to_string())?;

    let mut inputs = Vec::new();
    for (idx, p) in midi_in.ports().iter().enumerate() {
        if let Ok(name) = midi_in.port_name(p) {
            inputs.push(MidiPortDto {
                id: port_id("in", idx, &name),
                name,
            });
        }
    }

    let mut outputs = Vec::new();
    for (idx, p) in midi_out.ports().iter().enumerate() {
        if let Ok(name) = midi_out.port_name(p) {
            outputs.push(MidiPortDto {
                id: port_id("out", idx, &name),
                name,
            });
        }
    }

    Ok(MidiPortListDto { inputs, outputs })
}

#[tauri::command]
pub fn midi_open_input(
    app: AppHandle,
    state: tauri::State<'_, SharedMidiEngine>,
    port_id_arg: Option<String>,
    #[allow(non_snake_case)] portId: Option<String>,
) -> Result<(), String> {
    let target_id = portId.or(port_id_arg).unwrap_or_default();
    if target_id.is_empty() {
        return Ok(());
    }
    let mut guard = state.lock().map_err(|_| "Mutex MIDI envenenado".to_string())?;
    if guard.inputs.contains_key(&target_id) {
        return Ok(());
    }

    let mut midi_in = MidiInput::new("interzone-input").map_err(|e| e.to_string())?;
    midi_in.ignore(Ignore::None);
    let ports = midi_in.ports();
    let matched = ports.iter().enumerate().find(|(idx, p)| {
        midi_in
            .port_name(p)
            .map(|n| port_id("in", *idx, &n) == target_id)
            .unwrap_or(false)
    });

    let Some((_, port)) = matched else {
        return Err(format!("Puerto de entrada MIDI no encontrado: {}", target_id));
    };

    let origin = guard.origin;
    let id_clone = target_id.clone();
    let conn = midi_in
        .connect(
            port,
            "interzone-in-conn",
            move |_stamp_us, message, _| {
                if message.is_empty() {
                    return;
                }
                let elapsed_ms = origin.elapsed().as_secs_f64() * 1000.0;
                let _ = app.emit(
                    "iz://midi-in",
                    MidiInPayload {
                        port_id: id_clone.clone(),
                        time_stamp_ms: elapsed_ms,
                        bytes: message.to_vec(),
                    },
                );
            },
            (),
        )
        .map_err(|e| e.to_string())?;

    guard.inputs.insert(target_id, conn);
    Ok(())
}

fn open_output_connection(target_id: &str) -> Result<MidiOutputConnection, String> {
    let midi_out = MidiOutput::new("interzone-output").map_err(|e| e.to_string())?;
    let ports = midi_out.ports();
    let matched = ports.iter().enumerate().find(|(idx, p)| {
        midi_out
            .port_name(p)
            .map(|n| port_id("out", *idx, &n) == target_id)
            .unwrap_or(false)
    });
    let Some((_, port)) = matched else {
        return Err(format!("Puerto de salida MIDI no encontrado: {}", target_id));
    };
    midi_out
        .connect(port, "interzone-out-conn")
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn midi_open_output(
    state: tauri::State<'_, SharedMidiEngine>,
    #[allow(non_snake_case)] portId: String,
) -> Result<(), String> {
    let mut guard = state.lock().map_err(|_| "Mutex MIDI envenenado".to_string())?;
    if !guard.outputs.contains_key(&portId) {
        let conn = open_output_connection(&portId)?;
        guard.outputs.insert(portId, conn);
    }
    Ok(())
}

#[tauri::command]
pub fn midi_send(
    state: tauri::State<'_, SharedMidiEngine>,
    #[allow(non_snake_case)] portId: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    if bytes.is_empty() {
        return Ok(());
    }
    let mut guard = state.lock().map_err(|_| "Mutex MIDI envenenado".to_string())?;
    if !guard.outputs.contains_key(&portId) {
        let conn = open_output_connection(&portId)?;
        guard.outputs.insert(portId.clone(), conn);
    }
    if let Some(conn) = guard.outputs.get_mut(&portId) {
        conn.send(&bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn midi_clock_start(
    state: tauri::State<'_, SharedMidiEngine>,
    bpm: f64,
    #[allow(non_snake_case)] outputIds: Vec<String>,
) -> Result<(), String> {
    if outputIds.is_empty() {
        return Err("Selecciona al menos una salida MIDI para el reloj.".to_string());
    }
    let mut guard = state.lock().map_err(|_| "Mutex MIDI envenenado".to_string())?;
    if let Some(mut prev) = guard.clock.take() {
        prev.stop();
    }

    // Abre conexiones exclusivas para el hilo de tiempo real (cero contención de Mutex en cada 0xF8).
    let mut clock_conns = Vec::with_capacity(outputIds.len());
    for id in &outputIds {
        clock_conns.push(open_output_connection(id)?);
    }

    let clean_bpm = clamp_bpm(bpm);
    let running = Arc::new(AtomicBool::new(true));
    let bpm_bits = Arc::new(AtomicU64::new(clean_bpm.to_bits()));
    let run_flag = Arc::clone(&running);
    let bpm_ref = Arc::clone(&bpm_bits);

    let join = thread::Builder::new()
        .name("iz-midi-clock".to_string())
        .spawn(move || {
            for conn in clock_conns.iter_mut() {
                let _ = conn.send(&[0xFA]); // MIDI Start antes del primer pulso
            }
            let mut next_tick = Instant::now();
            while run_flag.load(Ordering::Acquire) {
                for conn in clock_conns.iter_mut() {
                    let _ = conn.send(&[0xF8]);
                }
                let cur_bpm = clamp_bpm(f64::from_bits(bpm_ref.load(Ordering::Relaxed)));
                let step = Duration::from_secs_f64(60.0 / (cur_bpm * PPQN));
                next_tick += step;

                let now = Instant::now();
                if next_tick > now {
                    let rem = next_tick - now;
                    if rem > Duration::from_micros(1500) {
                        thread::sleep(rem - Duration::from_micros(1200));
                    }
                    while Instant::now() < next_tick {
                        if !run_flag.load(Ordering::Relaxed) {
                            break;
                        }
                        std::hint::spin_loop();
                    }
                } else if now - next_tick > Duration::from_millis(24) {
                    // Evita enviar ráfagas aceleradas de pulsos vencidos si el SO se suspendió.
                    next_tick = now;
                }
            }
            // Invariante de seguridad: Stop (0xFC) es siempre el último mensaje entregado.
            for conn in clock_conns.iter_mut() {
                let _ = conn.send(&[0xFC]);
            }
        })
        .map_err(|e| e.to_string())?;

    guard.clock = Some(ClockHandle {
        running,
        bpm_bits,
        join: Some(join),
    });
    Ok(())
}

#[tauri::command]
pub fn midi_clock_set_bpm(
    state: tauri::State<'_, SharedMidiEngine>,
    bpm: f64,
) -> Result<(), String> {
    let guard = state.lock().map_err(|_| "Mutex MIDI envenenado".to_string())?;
    if let Some(clk) = &guard.clock {
        clk.bpm_bits
            .store(clamp_bpm(bpm).to_bits(), Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub fn midi_clock_stop(state: tauri::State<'_, SharedMidiEngine>) -> Result<(), String> {
    let mut guard = state.lock().map_err(|_| "Mutex MIDI envenenado".to_string())?;
    if let Some(mut clk) = guard.clock.take() {
        clk.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn midi_panic() -> Result<(), String> {
    let probe = MidiOutput::new("interzone-panic-probe").map_err(|e| e.to_string())?;
    let count = probe.ports().len();
    for idx in 0..count {
        if let Ok(midi_out) = MidiOutput::new("interzone-panic") {
            let ports = midi_out.ports();
            if let Some(port) = ports.get(idx) {
                if let Ok(mut conn) = midi_out.connect(port, "interzone-panic-conn") {
                    for ch in 0..16u8 {
                        let _ = conn.send(&[0xB0 | ch, 120, 0]); // All Sound Off
                        let _ = conn.send(&[0xB0 | ch, 123, 0]); // All Notes Off
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_bpm_and_computes_24_ppqn_step() {
        assert_eq!(clamp_bpm(10.0), 30.0);
        assert_eq!(clamp_bpm(999.0), 300.0);
        assert_eq!(clamp_bpm(f64::NAN), 120.0);
        assert_eq!(clamp_bpm(128.5), 128.5);
        let step_ms = 60_000.0 / (clamp_bpm(120.0) * PPQN);
        assert!((step_ms * 24.0 - 500.0).abs() < 1e-9);
    }

    #[test]
    fn engine_shutdown_is_idempotent() {
        let mut engine = MidiEngine::new();
        engine.shutdown();
        engine.shutdown();
    }
}
