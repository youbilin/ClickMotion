use cvcap::CvcapManifest;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureConfig {
    pub workspace_dir: String,
    pub record_shortcut: String,
    pub lang: String,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        let docs = dirs::document_dir().unwrap_or_else(|| PathBuf::from("."));
        Self {
            workspace_dir: docs.join("ClickCapture").to_string_lossy().to_string(),
            record_shortcut: "Alt+Shift+R".to_string(),
            lang: "zh".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentCaptureItem {
    pub id: String,
    pub path: String,
    pub title: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub created_at: u64,
    pub shot_id: Option<String>,
}

pub struct WorkspaceStore {
    config_path: PathBuf,
    config: CaptureConfig,
}

impl WorkspaceStore {
    pub fn load() -> Self {
        let base = dirs::config_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ClickCapture");
        let _ = fs::create_dir_all(&base);
        let config_path = base.join("config.json");
        let mut config = fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<CaptureConfig>(&s).ok())
            .unwrap_or_default();
        if config.workspace_dir.trim().is_empty() {
            config.workspace_dir = CaptureConfig::default().workspace_dir;
        }
        let _ = fs::create_dir_all(&config.workspace_dir);
        Self {
            config_path,
            config,
        }
    }

    pub fn config(&self) -> CaptureConfig {
        self.config.clone()
    }

    pub fn workspace_path(&self) -> PathBuf {
        PathBuf::from(&self.config.workspace_dir)
    }

    pub fn update_config(
        &mut self,
        workspace_dir: Option<String>,
        record_shortcut: Option<String>,
        lang: Option<String>,
    ) -> Result<CaptureConfig, String> {
        if let Some(dir) = workspace_dir {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                fs::create_dir_all(trimmed).map_err(|e| format!("Invalid workspace dir: {e}"))?;
                self.config.workspace_dir = trimmed.to_string();
            }
        }
        if let Some(shortcut) = record_shortcut {
            if !shortcut.trim().is_empty() {
                self.config.record_shortcut = shortcut.trim().to_string();
            }
        }
        if let Some(l) = lang {
            if l == "zh" || l == "en" {
                self.config.lang = l;
            }
        }
        let raw = serde_json::to_vec_pretty(&self.config).map_err(|e| e.to_string())?;
        fs::write(&self.config_path, raw).map_err(|e| format!("Save config failed: {e}"))?;
        Ok(self.config.clone())
    }

    pub fn list_recent_packages(&self) -> Vec<RecentCaptureItem> {
        let root = self.workspace_path();
        if !root.is_dir() {
            return Vec::new();
        }
        let mut items = Vec::new();
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() || p.extension().and_then(|e| e.to_str()) != Some("cvcap") {
                    continue;
                }
                if let Some(item) = inspect_cvcap_summary(&p) {
                    items.push(item);
                }
            }
        }
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items.truncate(24);
        items
    }
}

pub fn inspect_cvcap_summary(dir: &Path) -> Option<RecentCaptureItem> {
    let manifest_raw = fs::read_to_string(dir.join("manifest.json")).ok()?;
    let m: CvcapManifest = serde_json::from_str(&manifest_raw).ok()?;
    let title = if !m.source.window_title.trim().is_empty() {
        m.source.window_title.clone()
    } else if !m.source.app_name.trim().is_empty() {
        m.source.app_name.clone()
    } else {
        m.id.clone()
    };
    Some(RecentCaptureItem {
        id: m.id,
        path: dir.to_string_lossy().to_string(),
        title,
        duration_ms: m.video.duration_ms,
        width: m.video.width,
        height: m.video.height,
        created_at: m.created_at,
        shot_id: m.shot_id,
    })
}
