use crate::format::{
    CursorSample, CvfHeader, CvcapManifest, EditRecipe, EventRecord, FrameKind, IndexRecord,
    TileEncoding, CVCF_HEADER_BYTES, DEFAULT_TILE_SIZE, INDEX_RECORD_BYTES,
};
use crate::qoi::decode_qoi_rgba;
use crate::webp::decode_webp_rgba;
use crate::zpng::decode_zpng;
use crate::lz4::decode_lz4;
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;

struct FrameLru {
    cap: usize,
    order: VecDeque<usize>,
    map: HashMap<usize, Vec<u8>>,
}

impl FrameLru {
    fn new(cap: usize) -> Self {
        Self {
            cap: cap.max(4),
            order: VecDeque::new(),
            map: HashMap::new(),
        }
    }

    fn get(&mut self, idx: usize) -> Option<&Vec<u8>> {
        if self.map.contains_key(&idx) {
            if let Some(pos) = self.order.iter().position(|&k| k == idx) {
                self.order.remove(pos);
                self.order.push_back(idx);
            }
            return self.map.get(&idx);
        }
        None
    }

    fn insert(&mut self, idx: usize, buf: Vec<u8>) {
        if let Some(pos) = self.order.iter().position(|&k| k == idx) {
            self.order.remove(pos);
        }
        self.order.push_back(idx);
        self.map.insert(idx, buf);
        while self.order.len() > self.cap {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            }
        }
    }
}

pub struct CvcapReader {
    package_dir: PathBuf,
    pub manifest: CvcapManifest,
    cvf_file: Option<File>,
    encoding: Option<TileEncoding>,
    mkv_path: Option<PathBuf>,
    entries: Vec<IndexRecord>,
    cursor_samples: Vec<CursorSample>,
    events: Vec<EventRecord>,
    cache: FrameLru,
}

impl CvcapReader {
    pub fn open(package_dir: &Path, cache_frames: usize) -> Result<Self, String> {
        let manifest_raw = fs::read_to_string(package_dir.join("manifest.json"))
            .map_err(|e| format!("Read manifest.json failed: {e}"))?;
        let manifest: CvcapManifest =
            serde_json::from_str(&manifest_raw).map_err(|e| format!("Invalid manifest.json: {e}"))?;

        let is_ffv1 = manifest.video.encoding == "mkv-ffv1";
        let (entries, cvf_file, encoding, mkv_path) = if is_ffv1 {
            let rel = manifest.tracks.screen_mkv.as_deref()
                .or(manifest.tracks.screen_stream.as_deref())
                .unwrap_or("screen/screen.mkv");
            let path = package_dir.join(rel);
            if !path.is_file() { return Err(format!("Missing mkv-ffv1 screen stream: {}", path.display())); }
            (Vec::new(), None, None, Some(path))
        } else {
            let idx_rel = manifest.tracks.frames_index.as_deref().unwrap_or("screen/frames.idx");
            let cvf_rel = manifest.tracks.screen_stream.as_deref().unwrap_or("screen/screen.cvf");
            let idx_bytes = fs::read(package_dir.join(idx_rel)).map_err(|e| format!("Read frames.idx failed: {e}"))?;
            if idx_bytes.len() % INDEX_RECORD_BYTES != 0 { return Err(format!("Corrupt frames.idx size {}", idx_bytes.len())); }
            let mut entries = Vec::with_capacity(idx_bytes.len() / INDEX_RECORD_BYTES);
            for chunk in idx_bytes.chunks_exact(INDEX_RECORD_BYTES) { entries.push(IndexRecord::decode(chunk)?); }
            let mut cvf_file = File::open(package_dir.join(cvf_rel)).map_err(|e| format!("Open screen.cvf failed: {e}"))?;
            let mut hdr_buf = [0u8; CVCF_HEADER_BYTES];
            cvf_file.read_exact(&mut hdr_buf).map_err(|e| format!("Read screen.cvf header failed: {e}"))?;
            let header = CvfHeader::decode(&hdr_buf)?;
            let encoding = TileEncoding::from_codec_id(header.codec)?;
            (entries, Some(cvf_file), Some(encoding), None)
        };

        let mut cursor_samples = if let Some(ref rel) = manifest.tracks.cursor {
            parse_jsonl::<CursorSample>(&package_dir.join(rel))?
        } else {
            Vec::new()
        };
        cursor_samples.sort_by_key(|c| c.t);

        let mut events = if let Some(ref rel) = manifest.tracks.events {
            parse_jsonl::<EventRecord>(&package_dir.join(rel))?
        } else {
            Vec::new()
        };
        events.sort_by_key(|e| e.t);

        Ok(Self {
            package_dir: package_dir.to_path_buf(),
            manifest,
            cvf_file,
            encoding,
            mkv_path,
            entries,
            cursor_samples,
            events,
            cache: FrameLru::new(cache_frames),
        })
    }

    pub fn entries(&self) -> &[IndexRecord] {
        &self.entries
    }

    pub fn events(&self) -> &[EventRecord] {
        &self.events
    }

    pub fn get_edit_recipe(&self) -> Result<EditRecipe, String> {
        let rel = self.manifest.tracks.edit.as_deref().unwrap_or("edit.json");
        let path = self.package_dir.join(rel);
        if !path.is_file() {
            return Ok(EditRecipe::default());
        }
        let raw = fs::read_to_string(path).map_err(|e| format!("Read edit.json failed: {e}"))?;
        serde_json::from_str(&raw).map_err(|e| format!("Invalid edit.json: {e}"))
    }

    pub fn save_edit_recipe(&self, recipe: &EditRecipe) -> Result<(), String> {
        let rel = self.manifest.tracks.edit.as_deref().unwrap_or("edit.json");
        let path = self.package_dir.join(rel);
        let bytes = serde_json::to_vec_pretty(recipe).map_err(|e| e.to_string())?;
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, bytes).map_err(|e| format!("Write edit.json.tmp failed: {e}"))?;
        fs::rename(&tmp, path).map_err(|e| format!("Rename edit.json failed: {e}"))?;
        Ok(())
    }

    pub fn get_cursor_at(&self, time_ms: u64) -> CursorSample {
        if self.cursor_samples.is_empty() {
            return CursorSample {
                t: time_ms,
                nx: 0.5,
                ny: 0.5,
                visible: false,
                shape: "arrow".to_string(),
                down: false,
            };
        }
        if time_ms <= self.cursor_samples[0].t {
            let mut out = self.cursor_samples[0].clone();
            out.t = time_ms;
            return out;
        }
        let last = self.cursor_samples.last().unwrap();
        if time_ms >= last.t {
            let mut out = last.clone();
            out.t = time_ms;
            return out;
        }
        let idx = self.cursor_samples.partition_point(|s| s.t <= time_ms);
        let a = &self.cursor_samples[idx.saturating_sub(1)];
        let b = &self.cursor_samples[idx.min(self.cursor_samples.len() - 1)];
        let span = b.t.saturating_sub(a.t);
        if span == 0 || !a.visible || !b.visible {
            let mut out = a.clone();
            out.t = time_ms;
            return out;
        }
        let u = (time_ms - a.t) as f64 / span as f64;
        CursorSample {
            t: time_ms,
            nx: a.nx + (b.nx - a.nx) * u,
            ny: a.ny + (b.ny - a.ny) * u,
            visible: a.visible,
            shape: a.shape.clone(),
            down: a.down,
        }
    }

    pub fn get_frame_at(&mut self, time_ms: u32) -> Result<Vec<u8>, String> {
        if self.manifest.video.encoding == "mkv-ffv1" {
            return self.decode_ffv1_frame(time_ms);
        }
        if self.entries.is_empty() {
            return Err("frames.idx is empty".to_string());
        }
        let pos = self.entries.partition_point(|e| e.t_ms <= time_ms);
        let raw_idx = pos.saturating_sub(1);
        let mut render_idx = raw_idx;
        while render_idx > 0 && self.entries[render_idx].kind == FrameKind::Skip {
            render_idx -= 1;
        }

        if let Some(hit) = self.cache.get(render_idx) {
            return Ok(hit.clone());
        }

        let entry = self.entries[render_idx];
        let kf_idx = if entry.kind == FrameKind::Keyframe {
            render_idx
        } else {
            entry.keyframe_index as usize
        };

        let mut base_idx = None;
        let mut work_buf: Option<Vec<u8>> = None;
        for j in (kf_idx..=render_idx).rev() {
            if let Some(hit) = self.cache.get(j) {
                base_idx = Some(j);
                work_buf = Some(hit.clone());
                break;
            }
        }

        let (start_idx, mut buf) = match (base_idx, work_buf) {
            (Some(b), Some(w)) => (b, w),
            _ => {
                let kf_entry = self.entries[kf_idx];
                let kf_buf = self.decode_keyframe(kf_entry)?;
                self.cache.insert(kf_idx, kf_buf.clone());
                (kf_idx, kf_buf)
            }
        };

        let width = self.manifest.video.width;
        let height = self.manifest.video.height;
        let tile_size = self.manifest.video.tile_size.max(16).max(DEFAULT_TILE_SIZE.min(16));

        for i in (start_idx + 1)..=render_idx {
            let cur = self.entries[i];
            match cur.kind {
                FrameKind::Skip => {}
                FrameKind::Keyframe => {
                    buf = self.decode_keyframe(cur)?;
                    self.cache.insert(i, buf.clone());
                }
                FrameKind::DeltaTiles => {
                    let chunk = self.read_chunk(cur.offset, cur.length)?;
                    if chunk.len() < 8 || chunk[0] != FrameKind::DeltaTiles as u8 {
                        return Err(format!("Corrupt delta chunk at index {i}"));
                    }
                    let tile_count = u16::from_le_bytes([chunk[1], chunk[2]]) as usize;
                    let payload_len = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as usize;
                    let mut p = 8usize;
                    let end = (8 + payload_len).min(chunk.len());
                    for _ in 0..tile_count {
                        if p + 8 > end {
                            return Err("Corrupt delta tile header".to_string());
                        }
                        let col = u16::from_le_bytes([chunk[p], chunk[p + 1]]) as u32;
                        let row = u16::from_le_bytes([chunk[p + 2], chunk[p + 3]]) as u32;
                        let tlen = u32::from_le_bytes([chunk[p + 4], chunk[p + 5], chunk[p + 6], chunk[p + 7]]) as usize;
                        p += 8;
                        if p + tlen > end {
                            return Err("Corrupt delta tile payload".to_string());
                        }
                        let (tile_rgba, tw, th) = self.decode_tile(&chunk[p..p + tlen])?;
                        p += tlen;
                        let x = col * tile_size;
                        let y = row * tile_size;
                        let expected_w = tile_size.min(width.saturating_sub(x));
                        let expected_h = tile_size.min(height.saturating_sub(y));
                        if tw != expected_w || th != expected_h {
                            return Err(format!("Tile size mismatch {tw}x{th} != {expected_w}x{expected_h}"));
                        }
                        blit_tile_rgba(&mut buf, width, &tile_rgba, x, y, tw, th);
                    }
                }
            }
        }

        self.cache.insert(render_idx, buf.clone());
        Ok(buf)
    }

    fn read_chunk(&mut self, offset: u64, length: u32) -> Result<Vec<u8>, String> {
        self.cvf_file.as_mut().ok_or_else(|| "CVF stream is unavailable for this reader".to_string())?
            .seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Seek screen.cvf failed: {e}"))?;
        let mut buf = vec![0u8; length as usize];
        self.cvf_file.as_mut().ok_or_else(|| "CVF stream is unavailable for this reader".to_string())?
            .read_exact(&mut buf)
            .map_err(|e| format!("Read chunk failed: {e}"))?;
        Ok(buf)
    }

    fn decode_keyframe(&mut self, entry: IndexRecord) -> Result<Vec<u8>, String> {
        let chunk = self.read_chunk(entry.offset, entry.length)?;
        if chunk.len() < 8 || chunk[0] != FrameKind::Keyframe as u8 {
            return Err("Corrupt keyframe chunk".to_string());
        }
        let payload_len = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as usize;
        if 8 + payload_len > chunk.len() {
            return Err("Keyframe payload out of bounds".to_string());
        }
        let (rgba, w, h) = self.decode_tile(&chunk[8..8 + payload_len])?;
        if (w, h) != (self.manifest.video.width, self.manifest.video.height) {
            return Err(format!("Keyframe dimensions {w}x{h} mismatch stream"));
        }
        Ok(rgba)
    }

    fn decode_tile(&self, payload: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
        match self.encoding.ok_or_else(|| "Tile encoding is unavailable for this reader".to_string())? {
            TileEncoding::Webp => decode_webp_rgba(payload),
            TileEncoding::Qoi => decode_qoi_rgba(payload),
            TileEncoding::Zpng => decode_zpng(payload),
            TileEncoding::Lz4 => decode_lz4(payload),
        }
    }

    fn decode_ffv1_frame(&self, time_ms: u32) -> Result<Vec<u8>, String> {
        let path = self.mkv_path.as_ref().ok_or_else(|| "FFV1 stream path is unavailable".to_string())?;
        let ffmpeg = std::env::var("CLICKVIDEO_FFMPEG_PATH").unwrap_or_else(|_| "ffmpeg".to_string());
        let sec = format!("{:.6}", time_ms as f64 / 1000.0);
        let output = Command::new(ffmpeg)
            .args([
                "-v", "error", "-ss", &sec, "-i", path.to_string_lossy().as_ref(),
                "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
            ])
            .output()
            .map_err(|e| format!("Launch FFV1 decoder failed: {e}"))?;
        if !output.status.success() {
            return Err(format!("FFV1 seek failed: {}", String::from_utf8_lossy(&output.stderr).trim()));
        }
        let expected = (self.manifest.video.width as usize)
            .checked_mul(self.manifest.video.height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| "FFV1 frame dimensions overflow".to_string())?;
        if output.stdout.len() < expected {
            return Err(format!("Incomplete FFV1 frame buffer: {} < {expected}", output.stdout.len()));
        }
        Ok(output.stdout[..expected].to_vec())
    }
}

fn blit_tile_rgba(dst: &mut [u8], dst_w: u32, tile: &[u8], x: u32, y: u32, w: u32, h: u32) {
    let row_bytes = (w as usize) * 4;
    let dst_stride = (dst_w as usize) * 4;
    for dy in 0..h {
        let src = (dy as usize) * row_bytes;
        let dst_off = ((y + dy) as usize) * dst_stride + ((x as usize) * 4);
        dst[dst_off..dst_off + row_bytes].copy_from_slice(&tile[src..src + row_bytes]);
    }
}

fn parse_jsonl<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Vec<T>, String> {
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("Read {} failed: {e}", path.display()))?;
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let item: T = serde_json::from_str(trimmed)
            .map_err(|e| format!("Parse JSONL line in {} failed: {e}", path.display()))?;
        out.push(item);
    }
    Ok(out)
}
