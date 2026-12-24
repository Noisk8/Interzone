pub mod audio_engine;
pub mod midi_clock;
pub mod storage;

use audio_engine::{AudioEngine, SharedAudioEngine};
use midi_clock::{MidiEngine, SharedMidiEngine};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage::<SharedMidiEngine>(Mutex::new(MidiEngine::new()))
        .manage::<SharedAudioEngine>(Mutex::new(AudioEngine::new()))
        .invoke_handler(tauri::generate_handler![
            midi_clock::midi_list_ports,
            midi_clock::midi_open_input,
            midi_clock::midi_open_output,
            midi_clock::midi_send,
            midi_clock::midi_clock_start,
            midi_clock::midi_clock_set_bpm,
            midi_clock::midi_clock_stop,
            midi_clock::midi_panic,
            audio_engine::audio_list_inputs,
            audio_engine::audio_open_input,
            audio_engine::audio_start_take,
            audio_engine::audio_stop_take,
            audio_engine::audio_close_input,
            storage::storage_autosave_write,
            storage::storage_autosave_read,
            storage::storage_export_file,
        ])
        .build(tauri::generate_context!())
        .expect("Error al inicializar INTERZONE Desktop (Tauri v2)");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            // Detiene limpiamente el reloj MIDI (enviando 0xFC Stop) y finaliza streams WAV en curso.
            if let Ok(mut midi) = app_handle.state::<SharedMidiEngine>().lock() {
                midi.shutdown();
            }
            if let Ok(mut audio) = app_handle.state::<SharedAudioEngine>().lock() {
                audio.shutdown();
            }
        }
    });
}
