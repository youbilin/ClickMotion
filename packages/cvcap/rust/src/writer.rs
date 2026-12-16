use crate::format::{
    plan_smart_zooms, CursorSample, CvfHeader, CvcapManifest, EditRecipe, EventRecord,
    DirtyRect, FrameKind, IndexRecord, ManifestSource, ManifestTracks, ManifestVideo, RedactionEntry,
    TileEncoding, CVCAP_SCHEMA, CVCF_VERSION, DEFAULT_KEYFRAME_INTERVAL_MS, DEFAULT_TILE_SIZE,
    DELTA_TILE_RATIO_LIMIT,
};
use crate::qoi::encode_qoi_rgba;
use crate::webp::encode_webp_rgba;
use crate::zpng::encode_zpng;
use crate::lz4::encode_lz4;
use serde::Serialize;
use rayon::prelude::*;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct CvcapWriterConfig {
    pub id: String,
    pub shot_id: Option<String>,
    pub created_at: u64,
    pub mode: String,
    pub app_name: String,
    pub window_title: String,
    pub os: String,
    pub width: u32,
    pub height: u32,
    pub dpi_scale: f64,
    pub nominal_fps: u32,
    pub encoding: TileEncoding,
    pub tile_size: u32,
    pub keyframe_interval_ms: u32,
}

impl Default for CvcapWriterConfig {
    fn default() -> Self {
        Self {
            id: "cap_1".to_string(),
            shot_id: None,
            created_at: 0,
            mode: "window".to_string(),
            app_name: String::new(),
            window_title: String::new(),
            os: "windows".to_string(),
            width: 1920,
            height: 1080,
            dpi_scale: 1.0,
            nominal_fps: 60,
            encoding: TileEncoding::Webp,
            tile_size: DEFAULT_TILE_SIZE,
            keyframe_interval_ms: DEFAULT_KEYFRAME_INTERVAL_MS,
        }
    }
}

pub struct CvcapWriter {
    package_dir: PathBuf,
    config: CvcapWriterConfig,
    capture_source: Option<(String, String)>,
    cvf_writer: BufWriter<File>,
    idx_writer: BufWriter<File>,
    cvf_offset: u64,
    prev_rgba: Option<Vec<u8>>,
    zpng_keyframe: crate::zpng::Encoder,
    frame_count: usize,
    has_mkv: bool,
    sidecar_counts: Option<(usize, usize)>,
    last_keyframe_idx: u32,
    last_keyframe_ms: Option<u32>,
    last_t_ms: u32,
    cursor_samples: Vec<CursorSample>,
    events: Vec<EventRecord>,
    mic_audio_rel: Option<String>,
    system_audio_rel: Option<String>,
    camera_rel: Option<String>,
    edit_recipe: EditRecipe,
    finished: bool,
    ffv1: Option<crate::ffv1::Track>,
}

struct DirtyTile {
    col: u16,
    row: u16,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

impl DirtyTile {
    fn row_ranges(&self, width: u32) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
        (self.y..self.y + self.h).map(move |y| {
            let start = (y as usize * width as usize + self.x as usize) * 4;
            start..start + self.w as usize * 4
        })
    }
}

impl CvcapWriter {
    pub fn create(package_dir: &Path, config: CvcapWriterConfig) -> Result<Self, String> {
        if config.width < 2 || config.height < 2 {
            return Err("Capture dimensions must be at least 2x2".to_string());
        }
        fs::create_dir_all(package_dir.join("screen"))
            .map_err(|e| format!("Failed to create screen dir: {e}"))?;
        fs::create_dir_all(package_dir.join("audio"))
            .map_err(|e| format!("Failed to create audio dir: {e}"))?;

        let cvf_path = package_dir.join("screen/screen.cvf");
        let idx_path = package_dir.join("screen/frames.idx");
        let mut cvf_writer = BufWriter::with_capacity(
            256 * 1024,
            File::create(&cvf_path).map_err(|e| format!("Failed to create screen.cvf: {e}"))?,
        );
        let idx_writer = BufWriter::new(
            File::create(&idx_path).map_err(|e| format!("Failed to create frames.idx: {e}"))?,
        );

        let header = CvfHeader {
            version: CVCF_VERSION,
            codec: config.encoding.codec_id(),
            width: config.width,
            height: config.height,
        }
        .encode();
        cvf_writer
            .write_all(&header)
            .map_err(|e| format!("Failed to write CVF header: {e}"))?;

        Ok(Self {
            package_dir: package_dir.to_path_buf(),
            config,
            capture_source: None,
            cvf_writer,
            idx_writer,
            cvf_offset: header.len() as u64,
            prev_rgba: None,
            zpng_keyframe: Default::default(),
            frame_count: 0,
            has_mkv: false,
            sidecar_counts: None,
            last_keyframe_idx: 0,
            last_keyframe_ms: None,
            last_t_ms: 0,
            cursor_samples: Vec::new(),
            events: Vec::new(),
            mic_audio_rel: None,
            system_audio_rel: None,
            camera_rel: None,
            edit_recipe: EditRecipe::default(),
            finished: false,
            ffv1: None,
        })
    }

    /// Configure before the first sample. Forced mode also stores the first frame in MKV.
    pub fn enable_ffv1(&mut self, binary: PathBuf, force: bool) -> Result<(), String> {
        if self.frame_count != 0 || self.config.nominal_fps == 0 {
            return Err("FFV1 requires a new writer and nonzero frame rate".into());
        }
        self.ffv1 = Some(crate::ffv1::Track::new(binary, force));
        Ok(())
    }

    pub fn package_dir(&self) -> &Path {
        &self.package_dir
    }

    /// Optional V3 attribution for recordings with a single capture backend.
    pub fn set_capture_source(&mut self, compositor: &str, dirty_source: &str) {
        self.capture_source = Some((compositor.to_owned(), dirty_source.to_owned()));
    }

    pub fn write_frame_bgra(&mut self, t_ms: u32, bgra: &[u8]) -> Result<FrameKind, String> {
        let expected = (self.config.width as usize) * (self.config.height as usize) * 4;
        if bgra.len() < expected {
            return Err(format!("BGRA frame too small: {} < {expected}", bgra.len()));
        }
        let mut rgba = vec![0u8; expected];
        for (src, dst) in bgra[..expected].chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = 255;
        }
        self.write_frame_rgba(t_ms, &rgba)
    }

    pub fn write_frame_rgba(&mut self, t_ms: u32, rgba: &[u8]) -> Result<FrameKind, String> {
        self.write_frame_rgba_with_dirty_regions(t_ms, rgba, None)
    }

    /// Writes a frame using capture-provided dirty rectangles when they are trustworthy.
    /// `Some(&[])` means unchanged. `None` keeps the existing pixel-diff path.
    pub fn write_frame_rgba_with_dirty_regions(
        &mut self,
        t_ms: u32,
        rgba: &[u8],
        dirty_regions: Option<&[DirtyRect]>,
    ) -> Result<FrameKind, String> {
        if self.finished {
            return Err("CvcapWriter already finished".to_string());
        }
        let expected = (self.config.width as usize) * (self.config.height as usize) * 4;
        if rgba.len() < expected {
            return Err(format!("RGBA frame too small: {} < {expected}", rgba.len()));
        }
        let curr = &rgba[..expected];
        let tile_size = self.config.tile_size.max(16);
        let cols = self.config.width.div_ceil(tile_size);
        let rows = self.config.height.div_ceil(tile_size);
        let total_tiles = (cols * rows) as usize;

        let dirty_tiles = if let Some(prev) = self.prev_rgba.as_deref() {
            let (width, height) = (self.config.width, self.config.height);
            if let Some(mut tiles) = dirty_regions
                .and_then(|regions| dirty_tiles_from_regions(regions, width, height, tile_size))
            {
                // Move sources and coalesced rectangles can include unchanged tiles.
                // Check only these candidates before deciding to emit a keyframe.
                tiles.retain(|tile| tile.row_ranges(width).any(|r| prev[r.clone()] != curr[r]));
                tiles
            } else {
                compute_dirty_tiles(prev, curr, width, height, tile_size)
            }
        } else {
            Vec::new()
        };

        let frame_idx = self.frame_count as u32;
        let skip = self.prev_rgba.is_some() && dirty_tiles.is_empty();
        let mut mkv = None;
        if let Some(track) = self.ffv1.as_mut() {
            if track.choose(dirty_tiles.len(), total_tiles) && !skip {
                mkv = track.write(&self.package_dir, self.config.width, self.config.height,
                                  self.config.nominal_fps, curr)?;
            }
        }
        let (kind, offset, length) = if let Some(index) = mkv {
            // The first changed tile frame after an MKV run must stand alone.
            self.has_mkv = true;
            self.last_keyframe_ms = None;
            self.last_keyframe_idx = frame_idx;
            match &mut self.prev_rgba {
                Some(prev) => prev.copy_from_slice(curr),
                None => self.prev_rgba = Some(curr.to_vec()),
            }
            (FrameKind::Keyframe, index, 0)
        } else if skip {
            (FrameKind::Skip, 0u64, 0u32)
        } else {
            let max_delta = (total_tiles as f64 * DELTA_TILE_RATIO_LIMIT).floor() as usize;
            let needs_kf = self.prev_rgba.is_none()
                || dirty_tiles.len() > max_delta
                || match self.last_keyframe_ms {
                    Some(prev_kf) => t_ms.saturating_sub(prev_kf) >= self.config.keyframe_interval_ms,
                    None => true,
                };

            if needs_kf {
                let (w, h) = (self.config.width, self.config.height);
                let owned;
                // Keep at most a 4K pair of scratch buffers for this recording.
                let payload =
                    if self.config.encoding == TileEncoding::Zpng && expected <= 32 * 1024 * 1024 {
                        self.zpng_keyframe.encode(curr, w, h, true)?
                    } else {
                        owned = self.encode_tile(curr, w, h)?;
                        &owned
                    };
                let payload_len = payload.len() as u32;
                let mut header = [0u8; 8];
                header[0] = FrameKind::Keyframe as u8;
                header[1..3].copy_from_slice(&1u16.to_le_bytes());
                header[3] = 0;
                header[4..8].copy_from_slice(&payload_len.to_le_bytes());
                self.cvf_writer
                    .write_all(&header)
                    .map_err(|e| format!("Write keyframe header failed: {e}"))?;
                self.cvf_writer
                    .write_all(payload)
                    .map_err(|e| format!("Write keyframe payload failed: {e}"))?;
                let off = self.cvf_offset;
                let total_len = 8 + payload_len;
                self.cvf_offset += total_len as u64;
                self.last_keyframe_idx = frame_idx;
                self.last_keyframe_ms = Some(t_ms);
                if let Some(prev) = &mut self.prev_rgba {
                    prev.copy_from_slice(curr);
                } else {
                    self.prev_rgba = Some(curr.to_vec());
                }
                (FrameKind::Keyframe, off, total_len)
            } else {
                let encoded_tiles: Result<Vec<(u16, u16, Vec<u8>)>, String> = dirty_tiles
                    .par_iter()
                    .map(|tile| {
                        let tile_rgba = extract_tile_rgba(
                            curr,
                            self.config.width,
                            tile.x,
                            tile.y,
                            tile.w,
                            tile.h,
                        );
                        let encoded = self.encode_tile(&tile_rgba, tile.w, tile.h)?;
                        Ok((tile.col, tile.row, encoded))
                    })
                    .collect();
                let encoded_tiles = encoded_tiles?;
                let payload_len = encoded_tiles
                    .iter()
                    .map(|(_, _, data)| 8 + data.len())
                    .sum::<usize>() as u32;
                let tile_count = dirty_tiles.len() as u16;
                let mut header = [0u8; 8];
                header[0] = FrameKind::DeltaTiles as u8;
                header[1..3].copy_from_slice(&tile_count.to_le_bytes());
                header[3] = 0;
                header[4..8].copy_from_slice(&payload_len.to_le_bytes());
                self.cvf_writer
                    .write_all(&header)
                    .map_err(|e| format!("Write delta header failed: {e}"))?;
                for (col, row, encoded) in encoded_tiles {
                    let mut tile_header = [0u8; 8];
                    tile_header[..2].copy_from_slice(&col.to_le_bytes());
                    tile_header[2..4].copy_from_slice(&row.to_le_bytes());
                    tile_header[4..].copy_from_slice(&(encoded.len() as u32).to_le_bytes());
                    self.cvf_writer
                        .write_all(&tile_header)
                        .and_then(|_| self.cvf_writer.write_all(&encoded))
                        .map_err(|e| format!("Write delta body failed: {e}"))?;
                }
                let off = self.cvf_offset;
                let total_len = 8 + payload_len;
                self.cvf_offset += total_len as u64;
                let previous = self.prev_rgba.as_mut().expect("delta requires a reference");
                for tile in &dirty_tiles {
                    for row in tile.row_ranges(self.config.width) {
                        previous[row.clone()].copy_from_slice(&curr[row]);
                    }
                }
                (FrameKind::DeltaTiles, off, total_len)
            }
        };

        let rec = IndexRecord {
            t_ms,
            kind,
            keyframe_index: self.last_keyframe_idx,
            offset,
            length,
        }
        .encode();
        self.idx_writer
            .write_all(&rec)
            .map_err(|e| format!("Write frames.idx record failed: {e}"))?;

        self.frame_count += 1;
        if t_ms > self.last_t_ms {
            self.last_t_ms = t_ms;
        }
        Ok(kind)
    }

    fn encode_tile(&self, rgba: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
        match self.config.encoding {
            TileEncoding::Webp => encode_webp_rgba(rgba, w, h),
            TileEncoding::Qoi => encode_qoi_rgba(rgba, w, h),
            TileEncoding::Zpng => encode_zpng(rgba, w, h),
            TileEncoding::Lz4 => encode_lz4(rgba, w, h),
        }
    }

    pub fn push_cursor(&mut self, sample: CursorSample) {
        self.cursor_samples.push(sample);
    }

    pub fn push_event(&mut self, event: EventRecord) {
        self.events.push(event);
    }

    pub fn set_mic_audio_rel(&mut self, rel: Option<String>) {
        self.mic_audio_rel = rel;
    }

    pub fn set_system_audio_rel(&mut self, rel: Option<String>) {
        self.system_audio_rel = rel;
    }

    /// Only advertise a camera file after its recorder has finalized it.
    pub fn set_camera_rel(&mut self, rel: Option<String>) {
        self.camera_rel = rel;
    }

    /// Read the recording events before committing a producer-supplied edit recipe.
    pub fn events(&self) -> &[EventRecord] {
        &self.events
    }

    pub fn edit_recipe_mut(&mut self) -> &mut EditRecipe {
        &mut self.edit_recipe
    }

    /// Flush a consistent prefix without publishing a finished manifest.
    /// The caller records the corresponding byte lengths in its own journal.
    pub fn checkpoint(&mut self) -> Result<CvcapManifest, String> {
        if self.frame_count == 0 { return Err("No captured frames".into()); }
        self.flush_prefix()?;
        Ok(self.manifest(u64::from(self.last_t_ms) + 1, self.has_mkv))
    }

    fn flush_prefix(&mut self) -> Result<(), String> {
        self.cvf_writer
            .flush()
            .map_err(|e| format!("Flush screen.cvf failed: {e}"))?;
        self.idx_writer
            .flush()
            .map_err(|e| format!("Flush frames.idx failed: {e}"))?;

        let (cursor, events) = self.sidecar_counts.unwrap_or_default();
        let create = self.sidecar_counts.is_none();
        write_records(&self.package_dir.join("cursor.jsonl"), &self.cursor_samples[cursor..], create)?;
        write_records(&self.package_dir.join("events.jsonl"), &self.events[events..], create)?;
        self.sidecar_counts = Some((self.cursor_samples.len(), self.events.len()));
        Ok(())
    }

    pub fn finish(mut self, duration_ms: Option<u64>, auto_zoom: bool) -> Result<CvcapManifest, String> {
        self.finished = true;
        let mkv = self.ffv1.take().map(crate::ffv1::Track::finish).transpose()?.unwrap_or(false);
        self.flush_prefix()?;
        let frame_step_ms = (1000 / self.config.nominal_fps.max(1)) as u64;
        let total_duration = duration_ms.unwrap_or_else(|| {
            (self.last_t_ms as u64) + if self.frame_count > 0 { frame_step_ms } else { 0 }
        });

        apply_recording_edits(&mut self.edit_recipe, &self.events, total_duration, auto_zoom);
        let manifest = self.manifest(total_duration, mkv);
        // Only a published manifest makes a package visible to other applications.
        atomic_write_json(&self.package_dir.join("edit.json"), &self.edit_recipe)?;
        atomic_write_json(&self.package_dir.join("manifest.json"), &manifest)?;
        Ok(manifest)
    }

    fn manifest(&self, total_duration: u64, mkv: bool) -> CvcapManifest {
        CvcapManifest {
            schema: CVCAP_SCHEMA.to_string(),
            id: self.config.id.clone(),
            shot_id: self.config.shot_id.clone(),
            created_at: self.config.created_at,
            source: ManifestSource {
                mode: self.config.mode.clone(),
                app_name: self.config.app_name.clone(),
                window_title: self.config.window_title.clone(),
                os: self.config.os.clone(),
                compositor: self.capture_source.as_ref().map(|(name, _)| name.clone()),
            },
            video: ManifestVideo {
                width: self.config.width,
                height: self.config.height,
                dpi_scale: self.config.dpi_scale,
                nominal_fps: self.config.nominal_fps,
                duration_ms: total_duration,
                encoding: if mkv { "mkv-ffv1" } else { self.config.encoding.as_str() }.to_string(),
                tile_size: self.config.tile_size,
                keyframe_interval_ms: self.config.keyframe_interval_ms,
                frame_count: self.frame_count,
                dirty_source: self.capture_source.as_ref().map(|(_, source)| source.clone()),
            },
            tracks: ManifestTracks {
                frames_index: Some("screen/frames.idx".to_string()),
                screen_stream: Some("screen/screen.cvf".to_string()),
                screen_mkv: mkv.then(|| "screen/screen.mkv".to_string()),
                cursor: Some("cursor.jsonl".to_string()),
                events: Some("events.jsonl".to_string()),
                mic_audio: self.mic_audio_rel.clone().or_else(|| {
                    self.package_dir
                        .join("audio/mic.wav")
                        .is_file()
                        .then(|| "audio/mic.wav".to_string())
                }),
                system_audio: self.system_audio_rel.clone().or_else(|| {
                    self.package_dir
                        .join("audio/system.wav")
                        .is_file()
                        .then(|| "audio/system.wav".to_string())
                }),
                camera: self.camera_rel.clone(),
                edit: Some("edit.json".to_string()),
            },
        }
    }
}

fn write_records<T: Serialize>(path: &Path, records: &[T], create: bool) -> Result<(), String> {
    if !create && records.is_empty() { return Ok(()); }
    let file = if create { File::create(path) } else { File::options().append(true).open(path) }
        .map_err(|e| format!("Open {}: {e}", path.display()))?;
    let mut out = BufWriter::new(file);
    for record in records {
        serde_json::to_writer(&mut out, record).map_err(|e| e.to_string())?;
        out.write_all(b"\n").map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| format!("Flush {}: {e}", path.display()))
}

/// Use the same automatic zoom and password masks on completed and recovered takes.
pub fn apply_recording_edits(recipe: &mut EditRecipe, events: &[EventRecord], total_duration: u64, auto_zoom: bool) {
    if auto_zoom && recipe.zooms.is_empty() && !events.is_empty() {
        recipe.zooms = plan_smart_zooms(events, total_duration);
    }

    for ev in events {
        if let Some(ref target) = ev.target {
            if target.is_password {
                if let Some(b) = target.bbox {
                    let dup = recipe.redactions.iter().any(|r| {
                        (r.x - b.x).abs() < 0.01 && (r.y - b.y).abs() < 0.01
                    });
                    if !dup {
                        let idx = recipe.redactions.len() + 1;
                        recipe.redactions.push(RedactionEntry {
                            id: format!("red_pwd_{idx}"),
                            x: b.x,
                            y: b.y,
                            w: b.w,
                            h: b.h,
                            mode: "blur".to_string(),
                            start_ms: 0,
                            end_ms: total_duration,
                        });
                    }
                }
            }
        }
    }
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("Write temp JSON failed: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("Rename temp JSON failed: {e}"))?;
    Ok(())
}

fn compute_dirty_tiles(prev: &[u8], curr: &[u8], width: u32, height: u32, tile_size: u32) -> Vec<DirtyTile> {
    let cols = width.div_ceil(tile_size);
    let rows = height.div_ceil(tile_size);
    let mut dirty = Vec::new();
    let stride = (width as usize) * 4;

    for row in 0..rows {
        let y0 = row * tile_size;
        let h = tile_size.min(height - y0);
        for col in 0..cols {
            let x0 = col * tile_size;
            let w = tile_size.min(width - x0);
            let row_bytes = (w as usize) * 4;
            let mut changed = false;
            for dy in 0..h {
                let start = ((y0 + dy) as usize) * stride + ((x0 as usize) * 4);
                let end = start + row_bytes;
                if prev[start..end] != curr[start..end] {
                    changed = true;
                    break;
                }
            }
            if changed {
                dirty.push(DirtyTile {
                    col: col as u16,
                    row: row as u16,
                    x: x0,
                    y: y0,
                    w,
                    h,
                });
            }
        }
    }
    dirty
}

fn dirty_tiles_from_regions(
    regions: &[DirtyRect],
    width: u32,
    height: u32,
    tile_size: u32,
) -> Option<Vec<DirtyTile>> {
    if regions.is_empty() {
        return Some(Vec::new());
    }
    let cols = width.div_ceil(tile_size);
    let rows = height.div_ceil(tile_size);
    let mut covered = vec![false; (cols * rows) as usize];

    for region in regions {
        let right = region.x.checked_add(region.width)?;
        let bottom = region.y.checked_add(region.height)?;
        let x0 = region.x.min(width);
        let y0 = region.y.min(height);
        let x1 = right.min(width);
        let y1 = bottom.min(height);
        if x1 <= x0 || y1 <= y0 {
            return None;
        }
        let first_col = x0 / tile_size;
        let last_col = (x1 - 1) / tile_size;
        let first_row = y0 / tile_size;
        let last_row = (y1 - 1) / tile_size;
        for row in first_row..=last_row {
            for col in first_col..=last_col {
                covered[(row * cols + col) as usize] = true;
            }
        }
    }

    let mut dirty = Vec::new();
    for row in 0..rows {
        for col in 0..cols {
            if !covered[(row * cols + col) as usize] {
                continue;
            }
            let x = col * tile_size;
            let y = row * tile_size;
            dirty.push(DirtyTile {
                col: col as u16,
                row: row as u16,
                x,
                y,
                w: tile_size.min(width - x),
                h: tile_size.min(height - y),
            });
        }
    }
    Some(dirty)
}

fn extract_tile_rgba(rgba: &[u8], full_w: u32, x: u32, y: u32, w: u32, h: u32) -> Vec<u8> {
    let row_bytes = (w as usize) * 4;
    let stride = (full_w as usize) * 4;
    let mut out = vec![0u8; row_bytes * (h as usize)];
    for dy in 0..h {
        let src = ((y + dy) as usize) * stride + ((x as usize) * 4);
        let dst = (dy as usize) * row_bytes;
        out[dst..dst + row_bytes].copy_from_slice(&rgba[src..src + row_bytes]);
    }
    out
}
