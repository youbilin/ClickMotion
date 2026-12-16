use serde::{Deserialize, Serialize};

pub const CVCAP_SCHEMA: &str = "clickvideo.cvcap/1";
pub const EDIT_SCHEMA: &str = "clickvideo.edit/1";
pub const SHOTLIST_SCHEMA: &str = "clickvideo.shotlist/1";

pub const CVCF_MAGIC: &[u8; 4] = b"CVCF";
pub const CVCF_VERSION: u16 = 1;
pub const CVCF_HEADER_BYTES: usize = 16;
pub const INDEX_RECORD_BYTES: usize = 24;

pub const CODEC_WEBP: u16 = 1;
pub const CODEC_QOI: u16 = 2;
pub const CODEC_ZPNG: u16 = 3;
pub const CODEC_LZ4: u16 = 4;

pub const DEFAULT_TILE_SIZE: u32 = 128;
pub const DEFAULT_KEYFRAME_INTERVAL_MS: u32 = 2000;
pub const DELTA_TILE_RATIO_LIMIT: f64 = 0.60;

/// A source-frame rectangle reported by a capture backend. The writer expands
/// these rectangles to the configured tile grid before encoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirtyRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum FrameKind {
    Skip = 0,
    DeltaTiles = 1,
    Keyframe = 2,
}

impl FrameKind {
    pub fn from_u8(val: u8) -> Result<Self, String> {
        match val {
            0 => Ok(FrameKind::Skip),
            1 => Ok(FrameKind::DeltaTiles),
            2 => Ok(FrameKind::Keyframe),
            _ => Err(format!("Unknown CVF frame kind: {val}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TileEncoding {
    Webp,
    Qoi,
    Zpng,
    Lz4,
}

impl TileEncoding {
    pub fn as_str(&self) -> &'static str {
        match self {
            TileEncoding::Webp => "cvf-tile-webp",
            TileEncoding::Qoi => "cvf-tile-qoi",
            TileEncoding::Zpng => "cvf-tile-zpng",
            TileEncoding::Lz4 => "cvf-tile-lz4",
        }
    }

    pub fn codec_id(&self) -> u16 {
        match self {
            TileEncoding::Webp => CODEC_WEBP,
            TileEncoding::Qoi => CODEC_QOI,
            TileEncoding::Zpng => CODEC_ZPNG,
            TileEncoding::Lz4 => CODEC_LZ4,
        }
    }

    pub fn from_str(raw: &str) -> Result<Self, String> {
        match raw {
            "cvf-tile-webp" => Ok(TileEncoding::Webp),
            "cvf-tile-qoi" => Ok(TileEncoding::Qoi),
            "cvf-tile-zpng" => Ok(TileEncoding::Zpng),
            "cvf-tile-lz4" => Ok(TileEncoding::Lz4),
            _ => Err(format!("Unsupported tile encoding: {raw}")),
        }
    }

    pub fn from_codec_id(id: u16) -> Result<Self, String> {
        match id {
            CODEC_WEBP => Ok(TileEncoding::Webp),
            CODEC_QOI => Ok(TileEncoding::Qoi),
            CODEC_ZPNG => Ok(TileEncoding::Zpng),
            CODEC_LZ4 => Ok(TileEncoding::Lz4),
            _ => Err(format!("Unsupported codec id: {id}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CvfHeader {
    pub version: u16,
    pub codec: u16,
    pub width: u32,
    pub height: u32,
}

impl CvfHeader {
    pub fn encode(&self) -> [u8; CVCF_HEADER_BYTES] {
        let mut out = [0u8; CVCF_HEADER_BYTES];
        out[0..4].copy_from_slice(CVCF_MAGIC);
        out[4..6].copy_from_slice(&self.version.to_le_bytes());
        out[6..8].copy_from_slice(&self.codec.to_le_bytes());
        out[8..12].copy_from_slice(&self.width.to_le_bytes());
        out[12..16].copy_from_slice(&self.height.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < CVCF_HEADER_BYTES {
            return Err("screen.cvf header too short".to_string());
        }
        if &bytes[0..4] != CVCF_MAGIC {
            return Err("Invalid screen.cvf magic bytes".to_string());
        }
        let version = u16::from_le_bytes([bytes[4], bytes[5]]);
        if version != CVCF_VERSION {
            return Err(format!("Unsupported screen.cvf version {version}"));
        }
        let codec = u16::from_le_bytes([bytes[6], bytes[7]]);
        let width = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        let height = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        Ok(Self {
            version,
            codec,
            width,
            height,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexRecord {
    pub t_ms: u32,
    pub kind: FrameKind,
    pub keyframe_index: u32,
    pub offset: u64,
    pub length: u32,
}

impl IndexRecord {
    pub fn encode(&self) -> [u8; INDEX_RECORD_BYTES] {
        let mut out = [0u8; INDEX_RECORD_BYTES];
        out[0..4].copy_from_slice(&self.t_ms.to_le_bytes());
        out[4] = self.kind as u8;
        out[8..12].copy_from_slice(&self.keyframe_index.to_le_bytes());
        out[12..20].copy_from_slice(&self.offset.to_le_bytes());
        out[20..24].copy_from_slice(&self.length.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < INDEX_RECORD_BYTES {
            return Err("IndexRecord slice too short".to_string());
        }
        let t_ms = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let kind = FrameKind::from_u8(bytes[4])?;
        let keyframe_index = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        let offset = u64::from_le_bytes([
            bytes[12], bytes[13], bytes[14], bytes[15], bytes[16], bytes[17], bytes[18], bytes[19],
        ]);
        let length = u32::from_le_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        Ok(Self {
            t_ms,
            kind,
            keyframe_index,
            offset,
            length,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSource {
    pub mode: String,
    pub app_name: String,
    pub window_title: String,
    pub os: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compositor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestVideo {
    pub width: u32,
    pub height: u32,
    pub dpi_scale: f64,
    pub nominal_fps: u32,
    pub duration_ms: u64,
    pub encoding: String,
    pub tile_size: u32,
    pub keyframe_interval_ms: u32,
    pub frame_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dirty_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestTracks {
    pub frames_index: Option<String>,
    pub screen_stream: Option<String>,
    pub screen_mkv: Option<String>,
    pub cursor: Option<String>,
    pub events: Option<String>,
    pub mic_audio: Option<String>,
    pub system_audio: Option<String>,
    pub camera: Option<String>,
    pub edit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CvcapManifest {
    pub schema: String,
    pub id: String,
    pub shot_id: Option<String>,
    pub created_at: u64,
    pub source: ManifestSource,
    pub video: ManifestVideo,
    pub tracks: ManifestTracks,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorSample {
    pub t: u64,
    pub nx: f64,
    pub ny: f64,
    pub visible: bool,
    pub shape: String,
    pub down: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventTarget {
    pub name: String,
    pub control_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bbox: Option<NormRect>,
    pub source: String,
    #[serde(alias = "is_password")]
    pub is_password: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventRecord {
    pub t: u64,
    pub kind: String,
    pub nx: f64,
    pub ny: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keys: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<EventTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditBackground {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditFrame {
    pub background: EditBackground,
    pub padding: u32,
    pub radius: u32,
    pub shadow: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditCursor {
    pub scale: f64,
    pub smoothing: f64,
    pub hide_when_idle_ms: u64,
    pub click_ripple: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spring_omega: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spring_zeta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub velocity_tilt: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusPoint {
    pub t: u64,
    pub fx: f64,
    pub fy: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraPhysics {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stiffness_omega: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damping_zeta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion_blur_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion_blur_threshold_px: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion_blur_samples: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeystrokeHud {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraPip {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_ratio: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(alias = "backgroundMode", skip_serializing_if = "Option::is_none")]
    pub background_removal: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoomEntry {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub focus_points: Vec<FocusPoint>,
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub fx: f64,
    pub fy: f64,
    pub scale: f64,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SuppressedZoomRange {
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedRamp {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutEntry {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionEntry {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub mode: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditCaptions {
    pub style: String,
    pub cues: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditAudio {
    pub mic_volume: f64,
    pub system_volume: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditRecipe {
    pub schema: String,
    pub aspect_ratio: String,
    pub frame: EditFrame,
    pub cursor: EditCursor,
    pub zooms: Vec<ZoomEntry>,
    pub speed_ramps: Vec<SpeedRamp>,
    pub cuts: Vec<CutEntry>,
    pub redactions: Vec<RedactionEntry>,
    pub captions: EditCaptions,
    pub audio: EditAudio,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_physics: Option<CameraPhysics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_pip: Option<CameraPip>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keystroke_hud: Option<KeystrokeHud>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suppressed_zoom_ranges: Option<Vec<SuppressedZoomRange>>,
}

impl EditRecipe {
    // Keep in sync with validateEditRecipe in src/schema.js. A reversed
    // interval or an empty mask could otherwise disappear during rendering.
    pub(crate) fn validate_for_editing(&self) -> Result<(), String> {
        if self.schema != EDIT_SCHEMA || !matches!(self.aspect_ratio.as_str(), "16:9" | "9:16" | "1:1") {
            return Err("Invalid edit.json: unsupported schema or aspect ratio".into());
        }
        if self.cuts.iter().any(|c| c.end_ms <= c.start_ms) {
            return Err("Invalid edit.json: invalid cut interval".into());
        }
        if self.redactions.iter().any(|r| {
            r.end_ms < r.start_ms
                || !(0.0..1.0).contains(&r.x)
                || !(0.0..1.0).contains(&r.y)
                || !(r.w > 0.0 && r.w <= 1.0 && r.h > 0.0 && r.h <= 1.0)
                || !matches!(r.mode.as_str(), "blur" | "gaussian-blur" | "mosaic" | "solid")
        }) {
            return Err("Invalid edit.json: invalid redaction mask".into());
        }
        Ok(())
    }
}

impl Default for EditRecipe {
    fn default() -> Self {
        Self {
            schema: EDIT_SCHEMA.to_string(),
            aspect_ratio: "16:9".to_string(),
            camera_physics: None,
            camera_pip: None,
            keystroke_hud: None,
            theme_id: None,
            suppressed_zoom_ranges: None,
            frame: EditFrame {
                background: EditBackground {
                    kind: "gradient".to_string(),
                    from: Some("#161B26".to_string()),
                    to: Some("#0B0D12".to_string()),
                    color: None,
                },
                padding: 48,
                radius: 16,
                shadow: 0.65,
            },
            cursor: EditCursor {
                scale: 1.15,
                smoothing: 0.82,
                hide_when_idle_ms: 2200,
                click_ripple: true,
                spring_omega: None,
                spring_zeta: None,
                velocity_tilt: None,
            },
            zooms: Vec::new(),
            speed_ramps: Vec::new(),
            cuts: Vec::new(),
            redactions: Vec::new(),
            captions: EditCaptions {
                style: "editorial-serif".to_string(),
                cues: Vec::new(),
            },
            audio: EditAudio {
                mic_volume: 1.0,
                system_volume: 0.75,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotItem {
    pub shot_id: String,
    pub title: String,
    pub app_hint: String,
    pub capture_mode: String,
    pub duration_target_sec: f64,
    pub steps: Vec<String>,
    pub expected_end_state: String,
    #[serde(default)]
    pub teleprompter: Option<String>,
    pub status: String,
    #[serde(default)]
    pub cvcap_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shotlist {
    pub schema: String,
    pub project_id: String,
    pub project_title: String,
    pub output_dir: String,
    pub shots: Vec<ShotItem>,
}

pub fn cluster_events_to_zooms(events: &[EventRecord], duration_ms: u64) -> Vec<ZoomEntry> {
    basic_zooms(events, duration_ms, false)
}

fn basic_zooms(events: &[EventRecord], duration_ms: u64, exclude_password_clicks: bool) -> Vec<ZoomEntry> {
    const MIN_HOLD: u64 = 1400;
    if duration_ms < MIN_HOLD {
        return Vec::new();
    }
    let mut events: Vec<_> = events
        .iter()
        .filter(|e| {
            matches!(e.kind.as_str(), "click" | "dblclick" | "typing-burst")
                && e.t < duration_ms
                && !((exclude_password_clicks || e.kind == "typing-burst") && e.target.as_ref().is_some_and(|t| t.is_password))
                && (0.0..=1.0).contains(&e.nx)
                && (0.0..=1.0).contains(&e.ny)
        })
        .collect();
    events.sort_by_key(|e| e.t);
    let mut zooms: Vec<ZoomEntry> = Vec::new();
    let mut previous_t = 0;
    let mut last_box: Option<NormRect> = None;
    for e in events {
        let bbox = e
            .target
            .as_ref()
            .and_then(|t| t.bbox)
            .filter(|b| b.w > 0.0 && b.h > 0.0);
        let end_ms = e.t.saturating_add(MIN_HOLD).min(duration_ms);
        if let Some(z) = zooms.last_mut().filter(|_| e.t - previous_t < 1800) {
            previous_t = e.t;
            z.end_ms = end_ms;
            let (x, y) = z.focus_points.last().map_or((z.fx, z.fy), |p| (p.fx, p.fy));
            let half = 0.5 / z.scale;
            let dx = (e.nx - x.clamp(half, 1.0 - half)).abs();
            let dy = (e.ny - y.clamp(half, 1.0 - half)).abs();
            let same_box = last_box.is_some_and(|b| {
                e.nx >= b.x && e.nx <= b.x + b.w && e.ny >= b.y && e.ny <= b.y + b.h
            });
            if dx.max(dy) > half * 0.55 && !same_box {
                z.focus_points.push(FocusPoint {
                    t: e.t,
                    fx: e.nx,
                    fy: e.ny,
                });
                last_box = bbox;
            }
            continue;
        }
        let start_ms = e.t.saturating_sub(280).min(end_ms - MIN_HOLD);
        // A click at EOF may require borrowing time from the preceding hold.
        if let Some(prev) = zooms.last_mut() {
            if start_ms <= previous_t || start_ms < prev.start_ms + MIN_HOLD {
                continue;
            }
            prev.end_ms = prev.end_ms.min(start_ms);
        }
        let scale = match bbox.map(|b| b.w * b.h) {
            Some(a) if a < 0.015 => 1.95,
            Some(a) if a < 0.05 => 1.75,
            Some(a) if a < 0.16 => 1.45,
            Some(_) => 1.25,
            None => 1.65,
        };
        zooms.push(ZoomEntry {
            id: format!("z{}", zooms.len() + 1),
            start_ms,
            end_ms,
            fx: e.nx,
            fy: e.ny,
            scale,
            source: "auto".into(),
            focus_points: vec![],
            locked: None,
        });
        previous_t = e.t;
        last_box = bbox;
    }
    zooms
}

/// Source-compatible entry point. The SDK generates only basic clusters.
/// Readers always preserve explicit zooms and focus points from the producer.
pub fn plan_smart_zooms(events: &[EventRecord], duration_ms: u64) -> Vec<ZoomEntry> {
    basic_zooms(events, duration_ms, true)
}

#[cfg(test)]
mod focus_tests {
    use super::*;
    use serde_json::{from_value, to_value, Value};

    #[test]
    fn v2_and_v3_recipe_round_trip() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../fixtures/focus.json")).unwrap();
        let events: Vec<EventRecord> = from_value(fixture["events"].clone()).unwrap();
        let zooms = cluster_events_to_zooms(&events, fixture["durationMs"].as_u64().unwrap());
        assert_eq!(to_value(zooms).unwrap(), fixture["zooms"]);
        assert!(cluster_events_to_zooms(&events, 1399).is_empty());
        let mut edit = to_value(EditRecipe::default()).unwrap();
        assert!(edit.get("cameraPhysics").is_none());
        edit.as_object_mut()
            .unwrap()
            .extend(fixture["settings"].as_object().unwrap().clone());
        edit["zooms"] = fixture["zooms"].clone();
        edit["cursor"]["velocityTilt"] = false.into();
        let parsed: EditRecipe = from_value(edit.clone()).unwrap();
        assert_eq!(to_value(parsed).unwrap(), edit);
    }

    #[test]
    fn explicit_zoom_protection_survives_round_trip() {
        let mut recipe = EditRecipe::default();
        recipe.zooms.push(ZoomEntry {
            id: "z1".into(),
            start_ms: 500,
            end_ms: 2500,
            fx: 0.5,
            fy: 0.5,
            scale: 1.65,
            source: "auto".into(),
            focus_points: vec![],
            locked: Some(true),
        });
        recipe.suppressed_zoom_ranges = Some(vec![SuppressedZoomRange {
            start_ms: 3000,
            end_ms: 4500,
        }]);
        let roundtrip: EditRecipe = from_value(to_value(&recipe).unwrap()).unwrap();
        assert_eq!(roundtrip.zooms[0].locked, Some(true));
        assert_eq!(
            roundtrip.suppressed_zoom_ranges,
            Some(vec![SuppressedZoomRange {
                start_ms: 3000,
                end_ms: 4500,
            }])
        );
    }
}
