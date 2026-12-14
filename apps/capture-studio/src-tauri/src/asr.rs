mod models;

use models::{directory, Mirror, Model};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const EVENT: &str = "clickcapture://asr-progress";
static DOWNLOAD: Mutex<Option<(Model, u8)>> = Mutex::new(None);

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
