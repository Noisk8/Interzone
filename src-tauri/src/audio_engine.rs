// Motor de captura de audio nativo en tiempo real (cpal + streaming directo a disco WAV 32-bit float).
// - El callback de audio real-time de cpal NO usa Mutex, NO hace I/O y NO aloca en régimen estacionario:
//   recicla bloques preasignados (Vec<f32>) mediante dos canales acotados crossbeam_channel.
// - Cada cpal::Stream vive en su propio hilo propietario para garantizar Send + Sync en ALSA/PipeWire/JACK/CoreAudio/WASAPI/ASIO.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, StreamConfig};
use crossbeam_channel::{bounded, Receiver, Sender};
use hound::{SampleFormat as WavSampleFormat, WavSpec, WavWriter};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const CHUNK_FRAMES: usize = 2048;
const POOL_SLABS: usize = 32;
const SLAB_CAPACITY: usize = 4096;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioInputDto {
    pub id: String,
    pub name: String,
    pub sample_rate: u32,
    pub channels: u16,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOpenInfoDto {
    pub device_key: String,
    pub label: String,
    pub sample_rate: u32,
    pub base_latency_ms: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioMeterPayload {
    device_key: String,
    peak: f32,
    xruns: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioChunkPayload {
    device_key: String,
    id: i64,
    channels: u16,
    left: Vec<f32>,
    right: Option<Vec<f32>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioStoppedPayload {
    device_key: String,
    id: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioErrorPayload {
    device_key: String,
    message: String,
}

enum CaptureCmd {
    StartTake { take_id: i64, delay_frames: usize },
    StopTake { take_id: i64 },
    Close,
}

struct DeviceHandle {
    info: AudioOpenInfoDto,
    cmd_tx: Sender<CaptureCmd>,
}

pub struct AudioEngine {
    devices: HashMap<String, DeviceHandle>,
}

impl AudioEngine {
    pub fn new() -> Self {
        Self {
            devices: HashMap::new(),
        }
    }

    pub fn shutdown(&mut self) {
        for (_, dev) in self.devices.drain() {
            let _ = dev.cmd_tx.send(CaptureCmd::Close);
        }
    }
}

pub type SharedAudioEngine = Mutex<AudioEngine>;

fn resolve_input_device(device_id: &str) -> Result<(cpal::Device, String), String> {
    let host = cpal::default_host();
    if !device_id.is_empty() {
        if let Ok(devices) = host.input_devices() {
            for (idx, dev) in devices.enumerate() {
                let name = dev.name().unwrap_or_else(|_| format!("Entrada {}", idx + 1));
                let id = format!("cpal-{}-{}", idx, name.trim());
                if id == device_id || name == device_id {
                    return Ok((dev, name));
                }
            }
        }
    }
    let dev = host
        .default_input_device()
        .ok_or_else(|| "No se encontró ninguna interfaz de entrada de audio activa.".to_string())?;
    let name = dev.name().unwrap_or_else(|_| "Interfaz predeterminada".to_string());
    Ok((dev, name))
}

#[tauri::command]
pub fn audio_list_inputs() -> Result<Vec<AudioInputDto>, String> {
    let host = cpal::default_host();
    let devices = host.input_devices().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for (idx, dev) in devices.enumerate() {
        let name = dev.name().unwrap_or_else(|_| format!("Entrada {}", idx + 1));
        if let Ok(cfg) = dev.default_input_config() {
            out.push(AudioInputDto {
                id: format!("cpal-{}-{}", idx, name.trim()),
                name,
                sample_rate: cfg.sample_rate().0,
                channels: cfg.channels().min(2),
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn audio_open_input(
    app: AppHandle,
    state: tauri::State<'_, SharedAudioEngine>,
    #[allow(non_snake_case)] deviceId: String,
) -> Result<AudioOpenInfoDto, String> {
    let mut guard = state.lock().map_err(|_| "Mutex de audio envenenado".to_string())?;
    if let Some(existing) = guard.devices.get(&deviceId) {
        return Ok(existing.info.clone());
    }

    let (device, label) = resolve_input_device(&deviceId)?;
    let supported = device.default_input_config().map_err(|e| e.to_string())?;
    let sample_rate = supported.sample_rate().0;
    let hw_channels = supported.channels().max(1);
    let out_channels = hw_channels.min(2);
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();

    let (ready_tx, ready_rx) = bounded::<Result<(), String>>(1);
    let (cmd_tx, cmd_rx) = bounded::<CaptureCmd>(32);

    let key_for_thread = deviceId.clone();
    let label_for_thread = label.clone();
    let takes_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("live_takes");
    let _ = fs::create_dir_all(&takes_dir);

    thread::Builder::new()
        .name(format!("iz-cpal-{}", label_for_thread))
        .spawn(move || {
            let (free_tx, free_rx) = bounded::<Vec<f32>>(POOL_SLABS);
            let (data_tx, data_rx) = bounded::<Vec<f32>>(POOL_SLABS);
            for _ in 0..POOL_SLABS {
                let _ = free_tx.send(Vec::with_capacity(SLAB_CAPACITY));
            }
            let xruns = Arc::new(AtomicU64::new(0));
            let err_xruns = Arc::clone(&xruns);
            let err_app = app.clone();
            let err_key = key_for_thread.clone();

            let err_fn = move |err: cpal::StreamError| {
                err_xruns.fetch_add(1, Ordering::Relaxed);
                let _ = err_app.emit(
                    "iz://audio-error",
                    AudioErrorPayload {
                        device_key: err_key.clone(),
                        message: err.to_string(),
                    },
                );
            };

            let cb_xruns = Arc::clone(&xruns);
            let push_f32 = move |interleaved: &[f32],
                                 free_rx: &Receiver<Vec<f32>>,
                                 data_tx: &Sender<Vec<f32>>| {
                if let Ok(mut slab) = free_rx.try_recv() {
                    slab.clear();
                    let ch = hw_channels as usize;
                    for frame in interleaved.chunks(ch) {
                        let l = frame[0];
                        slab.push(if l.is_finite() { l } else { 0.0 });
                        if out_channels == 2 {
                            let r = if frame.len() > 1 { frame[1] } else { l };
                            slab.push(if r.is_finite() { r } else { 0.0 });
                        }
                    }
                    if data_tx.try_send(slab).is_err() {
                        cb_xruns.fetch_add(1, Ordering::Relaxed);
                    }
                } else {
                    cb_xruns.fetch_add(1, Ordering::Relaxed);
                }
            };

            let stream_res = match sample_format {
                SampleFormat::F32 => {
                    let f_rx = free_rx.clone();
                    let d_tx = data_tx.clone();
                    device.build_input_stream(
                        &config,
                        move |data: &[f32], _| push_f32(data, &f_rx, &d_tx),
                        err_fn,
                        None,
                    )
                }
                SampleFormat::I16 => {
                    let f_rx = free_rx.clone();
                    let d_tx = data_tx.clone();
                    let x_ref = Arc::clone(&xruns);
                    device.build_input_stream(
                        &config,
                        move |data: &[i16], _| {
                            if let Ok(mut slab) = f_rx.try_recv() {
                                slab.clear();
                                let ch = hw_channels as usize;
                                for frame in data.chunks(ch) {
                                    let l = (frame[0] as f32) / 32768.0;
                                    slab.push(l);
                                    if out_channels == 2 {
                                        let r = if frame.len() > 1 {
                                            (frame[1] as f32) / 32768.0
                                        } else {
                                            l
                                        };
                                        slab.push(r);
                                    }
                                }
                                if d_tx.try_send(slab).is_err() {
                                    x_ref.fetch_add(1, Ordering::Relaxed);
                                }
                            } else {
                                x_ref.fetch_add(1, Ordering::Relaxed);
                            }
                        },
                        err_fn,
                        None,
                    )
                }
                _ => {
                    let f_rx = free_rx.clone();
                    let d_tx = data_tx.clone();
                    let x_ref = Arc::clone(&xruns);
                    device.build_input_stream(
                        &config,
                        move |data: &[u16], _| {
                            if let Ok(mut slab) = f_rx.try_recv() {
                                slab.clear();
                                let ch = hw_channels as usize;
                                for frame in data.chunks(ch) {
                                    let l = ((frame[0] as f32) - 32768.0) / 32768.0;
                                    slab.push(l);
                                    if out_channels == 2 {
                                        let r = if frame.len() > 1 {
                                            ((frame[1] as f32) - 32768.0) / 32768.0
                                        } else {
                                            l
                                        };
                                        slab.push(r);
                                    }
                                }
                                if d_tx.try_send(slab).is_err() {
                                    x_ref.fetch_add(1, Ordering::Relaxed);
                                }
                            } else {
                                x_ref.fetch_add(1, Ordering::Relaxed);
                            }
                        },
                        err_fn,
                        None,
                    )
                }
            };

            let stream = match stream_res
                .map_err(|e| e.to_string())
                .and_then(|s| s.play().map(|_| s).map_err(|e| e.to_string()))
            {
                Ok(s) => {
                    let _ = ready_tx.send(Ok(()));
                    s
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };

            run_disk_and_ipc_worker(
                app,
                key_for_thread,
                sample_rate,
                out_channels,
                takes_dir,
                cmd_rx,
                data_rx,
                free_tx,
                xruns,
            );
            drop(stream);
        })
        .map_err(|e| e.to_string())?;

    ready_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Tiempo de espera agotado al abrir la interfaz de audio.".to_string())??;

    let info = AudioOpenInfoDto {
        device_key: deviceId.clone(),
        label,
        sample_rate,
        base_latency_ms: (256.0 / (sample_rate as f64)) * 1000.0,
    };
    guard.devices.insert(
        deviceId,
        DeviceHandle {
            info: info.clone(),
            cmd_tx,
        },
    );
    Ok(info)
}

#[allow(clippy::too_many_arguments)]
fn run_disk_and_ipc_worker(
    app: AppHandle,
    device_key: String,
    sample_rate: u32,
    channels: u16,
    takes_dir: PathBuf,
    cmd_rx: Receiver<CaptureCmd>,
    data_rx: Receiver<Vec<f32>>,
    free_tx: Sender<Vec<f32>>,
    xruns: Arc<AtomicU64>,
) {
    let mut active_take: Option<i64> = None;
    let mut skip_frames: usize = 0;
    let mut writer: Option<WavWriter<BufWriter<File>>> = None;
    let mut left_acc = Vec::with_capacity(CHUNK_FRAMES);
    let mut right_acc = Vec::with_capacity(CHUNK_FRAMES);
    let mut peak: f32 = 0.0;
    let mut last_meter = Instant::now();
    let stride = channels as usize;

    let flush_chunk = |app: &AppHandle,
                       key: &str,
                       take_id: i64,
                       ch: u16,
                       l: &mut Vec<f32>,
                       r: &mut Vec<f32>| {
        if l.is_empty() {
            return;
        }
        let payload = AudioChunkPayload {
            device_key: key.to_string(),
            id: take_id,
            channels: ch,
            left: std::mem::replace(l, Vec::with_capacity(CHUNK_FRAMES)),
            right: if ch == 2 {
                Some(std::mem::replace(r, Vec::with_capacity(CHUNK_FRAMES)))
            } else {
                r.clear();
                None
            },
        };
        let _ = app.emit("iz://audio-chunk", payload);
    };

    loop {
        while let Ok(cmd) = cmd_rx.try_recv() {
            match cmd {
                CaptureCmd::StartTake {
                    take_id,
                    delay_frames,
                } => {
                    if let Some(w) = writer.take() {
                        let _ = w.finalize();
                    }
                    left_acc.clear();
                    right_acc.clear();
                    active_take = Some(take_id);
                    skip_frames = delay_frames;
                    let safe_key: String = device_key
                        .chars()
                        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                        .collect();
                    let wav_path = takes_dir.join(format!("take-{}-{}.wav", take_id, safe_key));
                    let spec = WavSpec {
                        channels,
                        sample_rate,
                        bits_per_sample: 32,
                        sample_format: WavSampleFormat::Float,
                    };
                    writer = WavWriter::create(wav_path, spec).ok();
                }
                CaptureCmd::StopTake { take_id } => {
                    if active_take == Some(take_id) {
                        flush_chunk(
                            &app,
                            &device_key,
                            take_id,
                            channels,
                            &mut left_acc,
                            &mut right_acc,
                        );
                        if let Some(w) = writer.take() {
                            let _ = w.finalize();
                        }
                        active_take = None;
                        skip_frames = 0;
                        let _ = app.emit(
                            "iz://audio-stopped",
                            AudioStoppedPayload {
                                device_key: device_key.clone(),
                                id: take_id,
                            },
                        );
                    }
                }
                CaptureCmd::Close => {
                    if let Some(w) = writer.take() {
                        let _ = w.finalize();
                    }
                    return;
                }
            }
        }

        match data_rx.recv_timeout(Duration::from_millis(15)) {
            Ok(mut slab) => {
                for frame in slab.chunks(stride) {
                    let l = frame[0];
                    let r = if stride == 2 && frame.len() > 1 {
                        frame[1]
                    } else {
                        l
                    };
                    let m = l.abs().max(r.abs());
                    if m > peak {
                        peak = m;
                    }
                    if let Some(take_id) = active_take {
                        if skip_frames > 0 {
                            skip_frames -= 1;
                            continue;
                        }
                        if let Some(w) = writer.as_mut() {
                            let _ = w.write_sample(l);
                            if channels == 2 {
                                let _ = w.write_sample(r);
                            }
                        }
                        left_acc.push(l);
                        if channels == 2 {
                            right_acc.push(r);
                        }
                        if left_acc.len() >= CHUNK_FRAMES {
                            flush_chunk(
                                &app,
                                &device_key,
                                take_id,
                                channels,
                                &mut left_acc,
                                &mut right_acc,
                            );
                        }
                    }
                }
                slab.clear();
                let _ = free_tx.try_send(slab);

                if last_meter.elapsed() >= Duration::from_millis(50) {
                    let _ = app.emit(
                        "iz://audio-meter",
                        AudioMeterPayload {
                            device_key: device_key.clone(),
                            peak,
                            xruns: xruns.load(Ordering::Relaxed),
                        },
                    );
                    peak = 0.0;
                    last_meter = Instant::now();
                }
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
        }
    }
}

#[tauri::command]
pub fn audio_start_take(
    state: tauri::State<'_, SharedAudioEngine>,
    #[allow(non_snake_case)] deviceId: String,
    #[allow(non_snake_case)] takeId: i64,
    #[allow(non_snake_case)] delayFrames: usize,
) -> Result<(), String> {
    let guard = state.lock().map_err(|_| "Mutex de audio envenenado".to_string())?;
    if let Some(dev) = guard.devices.get(&deviceId) {
        dev.cmd_tx
            .send(CaptureCmd::StartTake {
                take_id: takeId,
                delay_frames: delayFrames,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn audio_stop_take(
    state: tauri::State<'_, SharedAudioEngine>,
    #[allow(non_snake_case)] deviceId: String,
    #[allow(non_snake_case)] takeId: i64,
) -> Result<(), String> {
    let guard = state.lock().map_err(|_| "Mutex de audio envenenado".to_string())?;
    if let Some(dev) = guard.devices.get(&deviceId) {
        dev.cmd_tx
            .send(CaptureCmd::StopTake { take_id: takeId })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn audio_close_input(
    state: tauri::State<'_, SharedAudioEngine>,
    #[allow(non_snake_case)] deviceId: String,
) -> Result<(), String> {
    let mut guard = state.lock().map_err(|_| "Mutex de audio envenenado".to_string())?;
    if let Some(dev) = guard.devices.remove(&deviceId) {
        let _ = dev.cmd_tx.send(CaptureCmd::Close);
    }
    Ok(())
}
