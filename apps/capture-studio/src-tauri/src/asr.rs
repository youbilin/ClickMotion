mod audio;
mod models;
mod transcript;

use cvcap::{CvcapReader, EditRecipe};
use models::{directory, Mirror, Model};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use transcript::Transcript;

const EVENT: &str = "clickcapture://asr-progress";
static DOWNLOAD: Mutex<Option<(Model, u8)>> = Mutex::new(None);
static INFERENCE: Mutex<()> = Mutex::new(());

fn analyze(
    app: AppHandle,
    pkg_path: PathBuf,
    model: Model,
    threshold: u64,
) -> Result<(CvcapReader, Transcript), String> {
    let _guard = INFERENCE
        .try_lock()
        .map_err(|_| "已有语音任务正在运行，请稍后重试")?;
    let reader = CvcapReader::open(&pkg_path, 1)?;
    let track = audio::track(&pkg_path, &reader.manifest.tracks)?;
    let result = transcript::analyze(
        &directory()?,
        &track,
        reader.manifest.video.duration_ms,
        model,
        threshold,
        |percent| {
            let _ = app.emit(EVENT, json!({"modelId": model, "stage": "analyze", "percent": percent, "pkgPath": pkg_path}));
        },
    )?;
    Ok((reader, result))
}

#[tauri::command]
pub async fn capture_transcribe_audio(
    app: AppHandle,
    pkg_path: PathBuf,
    model_id: Model,
) -> Result<Transcript, String> {
    if model_id == Model::Vad {
        return Err("请选择语音识别模型".into());
    }
    background(move || analyze(app, pkg_path, model_id, 600).map(|(_, transcript)| transcript))
        .await
}

#[tauri::command]
pub async fn capture_auto_trim_silences(
    app: AppHandle,
    pkg_path: PathBuf,
    min_silence_ms: u64,
) -> Result<EditRecipe, String> {
    background(move || {
        let (reader, result) = analyze(app, pkg_path, Model::Vad, min_silence_ms)?;
        Ok(result.trim(reader.get_edit_recipe()?))
    })
    .await
}

async fn background<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn capture_asr_status(model_id: Option<Model>) -> Result<Value, String> {
    background(move || {
        let download = *DOWNLOAD.lock().map_err(|e| e.to_string())?;
        let model = model_id.or(download.map(|d| d.0)).unwrap_or_default();
        Ok(json!({
            "modelReady": model.ready(&directory()?),
            "activeModel": model,
            "downloadingProgress": download.filter(|d| d.0 == model).map(|d| d.1)
        }))
    })
    .await
}

#[tauri::command]
pub async fn capture_download_asr_model(
    app: AppHandle,
    model_id: Model,
    mirror: Mirror,
) -> Result<(), String> {
    background(move || {
        let dir = directory()?;
        {
            let mut download = DOWNLOAD.lock().map_err(|e| e.to_string())?;
            if download.is_some() {
                return Err("已有模型正在下载，请稍后重试".into());
            }
            *download = Some((model_id, 0));
        }
        let result = model_id.download(&dir, mirror, |percent| {
            if let Ok(mut download) = DOWNLOAD.lock() {
                *download = Some((model_id, percent));
            }
            let _ = app.emit(
                EVENT,
                json!({"modelId": model_id, "stage": "download", "percent": percent}),
            );
        });
        *DOWNLOAD.lock().map_err(|e| e.to_string())? = None;
        result
    })
    .await
}
