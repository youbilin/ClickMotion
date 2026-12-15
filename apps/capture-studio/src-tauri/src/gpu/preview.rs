//! A single off-screen compositor per workbench. The webview supplies the
//! same source-clock pose it uses for pointer hit testing and Canvas fallback.
use super::{physics::Pose, pipeline::Compositor};
use cvcap::{CvcapReader, EditRecipe};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::ipc::Response;

#[derive(Default)]
pub struct Preview(pub Arc<Mutex<Option<Session>>>);

pub struct Session {
    dir: PathBuf,
    output: (u32, u32),
    reader: CvcapReader,
    gpu: Compositor,
    camera: super::pip::Camera,
    camera_path: Option<PathBuf>,
}

fn dimensions(aspect: &str) -> (u32, u32) {
    match aspect {
        "9:16" => (720, 1280),
        "1:1" => (960, 960),
        _ => (1280, 720),
    }
}

impl Session {
    fn new(dir: PathBuf, output: (u32, u32)) -> Result<Self, String> {
        let reader = CvcapReader::open(&dir, 4)?;
        let v = &reader.manifest.video;
        let gpu = Compositor::new((v.width, v.height), output)?;
        let camera_path = super::pip::track(&dir, reader.manifest.tracks.camera.as_deref());
        Ok(Self {
            camera_path,
            camera: Default::default(),
            dir,
            reader,
            gpu,
            output,
        })
    }

    fn frame(
        &mut self,
        edit: &EditRecipe,
        ms: u64,
        pose: &Pose,
        previous: &Pose,
    ) -> Result<Vec<u8>, String> {
        let ms = ms.min(self.reader.manifest.video.duration_ms);
        let raw = self.reader.get_frame_update_at(ms as u32)?;
        let pip = self
            .camera
            .layer(self.camera_path.as_deref(), edit, ms, self.output)?;
        self.gpu.render(
            &raw,
            edit,
            pose,
            previous,
            ms,
            self.reader.events(),
            pip.as_ref(),
            |pixels| pixels.into_owned(),
        )
    }
}

#[tauri::command]
pub async fn capture_preview_frame(
    state: tauri::State<'_, Preview>,
    package_dir: PathBuf,
    edit: EditRecipe,
    ms: u64,
    pose: Pose,
    previous: Pose,
) -> Result<Response, String> {
    if std::env::var("CLICKCAPTURE_COMPOSITOR").as_deref() == Ok("cpu") {
        return Err("Software preview requested".into());
    }
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = shared.lock().map_err(|e| e.to_string())?;
        let output = dimensions(&edit.aspect_ratio);
        if !slot
            .as_ref()
            .is_some_and(|s| s.dir == package_dir && s.output == output)
        {
            *slot = None;
            *slot = Some(Session::new(package_dir, output)?);
        }
        let session = slot.as_mut().ok_or("Missing preview")?;
        session
            .frame(&edit, ms, &pose, &previous)
            .map(Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn capture_read_ffv1_frame(package_dir: PathBuf, ms: u32) -> Result<Response, String> {
    // Canvas fallback and still-frame consumers. The live GPU preview owns a persistent reader.
    tauri::async_runtime::spawn_blocking(move || {
        let mut reader = CvcapReader::open(&package_dir, 4)?;
        if reader.manifest.video.encoding != "mkv-ffv1" {
            return Err("Expected an FFV1 package".into());
        }
        reader.get_frame_at(ms).map(Response::new)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn capture_close_preview(
    state: tauri::State<'_, Preview>,
    package_dir: PathBuf,
) -> Result<(), String> {
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = shared.lock().map_err(|e| e.to_string())?;
        if slot.as_ref().is_some_and(|s| s.dir == package_dir) {
            *slot = None;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CvcapWriter, CvcapWriterConfig, TileEncoding};

    #[test]
    fn preview_seeks_and_applies_unsaved_edits() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("test.cvcap");
        let mut writer = CvcapWriter::create(
            &dir,
            CvcapWriterConfig {
                id: "preview".into(),
                width: 80,
                height: 80,
                nominal_fps: 30,
                encoding: TileEncoding::Qoi,
                ..Default::default()
            },
        )
        .unwrap();
        writer
            .write_frame_rgba(0, &[0u8, 0, 0, 255].repeat(6400))
            .unwrap();
        writer
            .write_frame_rgba(500, &[255u8; 4].repeat(6400))
            .unwrap();
        writer.finish(Some(1000), false).unwrap();
        let mut preview = match Session::new(dir, dimensions("9:16")) {
            Ok(p) => p,
            Err(e) if e.contains("Adapter unavailable") => return,
            Err(e) => panic!("{e}"),
        };
        let mut edit = EditRecipe::default();
        let pose = Pose {
            fx: 0.5,
            fy: 0.5,
            scale: 1.0,
            cursor: preview.reader.get_cursor_at(0),
            press: 1.0,
            tilt: 0.0,
        };
        let center = (640 * 720 + 360) * 4;
        let frame = preview.frame(&edit, 700, &pose, &pose).unwrap();
        assert_eq!(frame.len(), 720 * 1280 * 4);
        assert_eq!(frame[center], 255);
        assert_eq!(preview.frame(&edit, 0, &pose, &pose).unwrap()[center], 0);
        edit.redactions.push(cvcap::RedactionEntry {
            id: "r".into(),
            mode: "solid".into(),
            x: 0.2,
            y: 0.2,
            w: 0.6,
            h: 0.6,
            start_ms: 0,
            end_ms: 900,
        });
        assert_eq!(preview.frame(&edit, 700, &pose, &pose).unwrap()[center], 15);
        edit.redactions.clear();
        assert_eq!(preview.frame(&edit, 700, &pose, &pose).unwrap(), frame);
    }
}
