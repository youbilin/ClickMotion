use crate::format::{
    CursorSample, CvfHeader, CvcapManifest, DirtyRect, EditRecipe, EventRecord, FrameKind,
    IndexRecord, TileEncoding, CVCF_HEADER_BYTES, INDEX_RECORD_BYTES,
};
use crate::qoi::decode_qoi_rgba;
use crate::webp::decode_webp_rgba;
use crate::zpng::decode_zpng;
use crate::lz4::decode_lz4;
use rayon::prelude::*;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
#[cfg(feature = "seek-profile")]
use std::time::Duration;

/// Wall time for the last shared seek. Only built for the package benchmark.
#[cfg(feature = "seek-profile")]
#[derive(Default, Clone, Copy)]
pub struct SeekProfile {
    pub key_read: Duration,
    pub key_decode: Duration,
    pub key_rows: Duration,
    pub base_copy: Duration,
    pub delta_read: Duration,
    pub delta_apply: Duration,
}

macro_rules! timed {
    ($reader:expr, $stage:ident, $work:expr) => {{
        #[cfg(feature = "seek-profile")]
        let start = std::time::Instant::now();
        let result = $work;
        #[cfg(feature = "seek-profile")]
        {
            $reader.seek_profile.$stage += start.elapsed();
        }
        result
    }};
}

struct FrameLru {
    cap: usize,
    order: VecDeque<usize>,
    map: HashMap<usize, Arc<Vec<u8>>>,
}

impl FrameLru {
    fn new(cap: usize) -> Self {
        Self {
            cap: cap.max(4),
            order: VecDeque::new(),
            map: HashMap::new(),
        }
    }

    fn get(&mut self, idx: usize) -> Option<Arc<Vec<u8>>> {
        let hit = self.map.get(&idx)?;
        if let Some(pos) = self.order.iter().position(|&k| k == idx) {
            self.order.remove(pos);
            self.order.push_back(idx);
        }
        Some(Arc::clone(hit))
    }

    fn insert(&mut self, idx: usize, buf: Arc<Vec<u8>>) {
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

/// An immutable snapshot plus optional damage relative to the *actual* cached
/// decode base. No additional frame data is retained by the damage list.
pub struct FrameUpdate {
    rgba: Arc<Vec<u8>>,
    delta: Option<FrameDelta>,
}

struct FrameDelta {
    base: Weak<Vec<u8>>,
    tiles: Vec<DirtyRect>,
}

// Limit the optional rectangle list to 64 KiB per snapshot.
const MAX_DAMAGE_TILES: usize = 4096;

impl From<Arc<Vec<u8>>> for FrameUpdate {
    fn from(rgba: Arc<Vec<u8>>) -> Self {
        Self { rgba, delta: None }
    }
}

impl FrameUpdate {
    pub fn rgba(&self) -> &Arc<Vec<u8>> {
        &self.rgba
    }

    /// Return replacement tiles for this exact prior snapshot. None means the
    /// consumer must refresh the entire image. Tiles may overlap or repeat.
    pub fn dirty_since(&self, prior: &Weak<Vec<u8>>) -> Option<&[DirtyRect]> {
        if prior.as_ptr() == Arc::as_ptr(&self.rgba) {
            return Some(&[]);
        }
        let delta = self.delta.as_ref()?;
        delta.base.ptr_eq(prior).then_some(&delta.tiles)
    }
}

pub struct CvcapReader {
    package_dir: PathBuf,
    pub manifest: CvcapManifest,
    cvf_file: Option<File>,
    encoding: Option<TileEncoding>,
    mkv_path: Option<PathBuf>,
    ffv1: crate::ffv1::Decoder,
    entries: Vec<IndexRecord>,
    cursor_samples: Vec<CursorSample>,
    events: Vec<EventRecord>,
    cache: FrameLru,
    #[cfg(feature = "seek-profile")]
    pub seek_profile: SeekProfile,
}

impl CvcapReader {
    pub fn open(package_dir: &Path, cache_frames: usize) -> Result<Self, String> {
        let manifest_raw = fs::read_to_string(package_dir.join("manifest.json"))
            .map_err(|e| format!("Read manifest.json failed: {e}"))?;
        let manifest: CvcapManifest =
            serde_json::from_str(&manifest_raw).map_err(|e| format!("Invalid manifest.json: {e}"))?;

        let is_ffv1 = manifest.video.encoding == "mkv-ffv1";
        let mkv_path = if is_ffv1 {
            let rel = manifest.tracks.screen_mkv.as_deref()
                .or(manifest.tracks.screen_stream.as_deref()).unwrap_or("screen/screen.mkv");
            let path = package_dir.join(rel);
            if !path.is_file() { return Err(format!("Missing mkv-ffv1 screen stream: {}", path.display())); }
            Some(path)
        } else { None };
        let (entries, cvf_file, encoding) = if is_ffv1 && manifest.tracks.frames_index.is_none() {
            (Vec::new(), None, None)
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
            if is_ffv1 {
                let mut next = 0;
                for (i, e) in entries.iter().enumerate() {
                    if e.kind == FrameKind::Keyframe && e.length == 0 {
                        if e.offset != next || e.keyframe_index as usize != i {
                            return Err(format!("Invalid MKV picture index at frame {i}"));
                        }
                        next += 1;
                    } else if e.kind == FrameKind::DeltaTiles
                        && entries.get(e.keyframe_index as usize).is_none_or(|k| k.length == 0) {
                        return Err(format!("Tile frame {i} cannot reference MKV"));
                    }
                }
                if next == 0 || entries.len() != manifest.video.frame_count {
                    return Err("Incomplete indexed FFV1 track".into());
                }
            }
            (entries, Some(cvf_file), Some(encoding))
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
            ffv1: Default::default(),
            entries,
            cursor_samples,
            events,
            cache: FrameLru::new(cache_frames),
            #[cfg(feature = "seek-profile")]
            seek_profile: SeekProfile::default(),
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
        if self.manifest.tracks.edit.is_none() && !path.try_exists().map_err(|e| e.to_string())? {
            return Ok(EditRecipe::default());
        }
        let raw = fs::read_to_string(path).map_err(|e| format!("Read edit.json failed: {e}"))?;
        let recipe: EditRecipe = serde_json::from_str(&raw).map_err(|e| format!("Invalid edit.json: {e}"))?;
        recipe.validate_for_editing()?;
        Ok(recipe)
    }

    pub fn save_edit_recipe(&self, recipe: &EditRecipe) -> Result<(), String> {
        recipe.validate_for_editing()?;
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
        self.get_frame_shared_at(time_ms).map(Arc::unwrap_or_clone)
    }

    /// Immutable RGBA snapshot. It remains valid across seeks and cache evictions.
    pub fn get_frame_shared_at(&mut self, time_ms: u32) -> Result<Arc<Vec<u8>>, String> {
        self.read_frame(time_ms, false).map(|frame| frame.rgba)
    }

    /// Like get_frame_shared_at, but track changed cells during delta replay.
    pub fn get_frame_update_at(&mut self, time_ms: u32) -> Result<FrameUpdate, String> {
        self.read_frame(time_ms, true)
    }

    fn read_frame(&mut self, time_ms: u32, track_changes: bool) -> Result<FrameUpdate, String> {
        #[cfg(feature = "seek-profile")]
        {
            self.seek_profile = SeekProfile::default();
        }
        if self.mkv_path.is_some() && self.entries.is_empty() {
            let v = &self.manifest.video;
            let index = ((time_ms as u64 * v.nominal_fps as u64 + 500) / 1000)
                .min(v.frame_count.saturating_sub(1) as u64);
            return self.decode_ffv1_frame(index as usize, index);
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
            return Ok(hit.into());
        }

        let entry = self.entries[render_idx];
        if self.mkv_path.is_some() && entry.kind == FrameKind::Keyframe && entry.length == 0 {
            return self.decode_ffv1_frame(render_idx, entry.offset);
        }
        let kf_idx = if entry.kind == FrameKind::Keyframe {
            render_idx
        } else {
            entry.keyframe_index as usize
        };

        if kf_idx > render_idx || self.entries[kf_idx].kind != FrameKind::Keyframe {
            return Err(format!(
                "Invalid keyframe index {kf_idx} for frame {render_idx}"
            ));
        }
        let cached = (kf_idx..render_idx)
            .rev()
            .find_map(|i| self.cache.get(i).map(|frame| (i, frame)));
        let mut delta = cached
            .as_ref()
            .filter(|_| track_changes)
            .map(|(_, base)| FrameDelta {
                base: Arc::downgrade(base),
                tiles: Vec::new(),
            });
        let independent_tiles = matches!(self.encoding, Some(TileEncoding::Zpng | TileEncoding::Lz4));
        // A streaming GPU consumer keeps only a Weak identity after upload.
        // Release the LRU's redundant reference to the latest delta. make_mut
        // then moves the Vec to a fresh Arc without copying 32 MiB. Retained
        // snapshots and keyframes stay immutable and available for seeking.
        if let Some((idx, base)) = &cached {
            if track_changes && independent_tiles && *idx != kf_idx && base.len() >= 8 * 1024 * 1024
                && self.cache.order.back() == Some(idx) && Arc::strong_count(base) == 2
            {
                self.cache.order.pop_back();
                self.cache.map.remove(idx);
            }
        }
        let (start_idx, mut buf) = match cached {
            Some(base) => base,
            None => {
                let frame = Arc::new(self.decode_keyframe(self.entries[kf_idx])?);
                // Keep a private cold base until the requested snapshot is ready.
                // Caching this intermediate frame forces a full copy on the first
                // delta. Retain the historical cache policy for slower V2 codecs.
                if !independent_tiles && kf_idx != render_idx {
                    self.cache.insert(kf_idx, Arc::clone(&frame));
                }
                (kf_idx, frame)
            }
        };

        // Every tile replaces a whole grid cell. Visit newer deltas first so
        // repeated scrolling only writes each cell once. Fall back to ordered
        // replay if an older index points across an intervening keyframe.
        let depth = render_idx - start_idx;
        let reverse = independent_tiles && depth > 1
            && !self.entries[start_idx + 1..render_idx].iter().any(|e| e.kind == FrameKind::Keyframe);
        let mut covered = reverse.then(HashSet::new);
        // Coalesce scroll history before scheduling workers. Do not keep
        // unbounded compressed history or wait for one dispatch per frame.
        let mut chunks = Vec::new();
        let mut bytes = 0;
        let mut cells = 0;
        for step in 0..depth {
            let i = if reverse { render_idx - step } else { start_idx + 1 + step };
            let cur = self.entries[i];
            match cur.kind {
                FrameKind::Skip => {}
                FrameKind::Keyframe => {
                    delta = None;
                    buf = Arc::new(self.decode_keyframe(cur)?);
                    self.cache.insert(i, Arc::clone(&buf));
                }
                FrameKind::DeltaTiles => {
                    let mut chunk = Vec::new();
                    timed!(self, delta_read, self.read_chunk(cur, &mut chunk))?;
                    if chunk.len() < 8 || chunk[0] != FrameKind::DeltaTiles as u8 {
                        return Err(format!("Corrupt delta chunk at index {i}"));
                    }
                    bytes += chunk.len();
                    cells += u16::from_le_bytes([chunk[1],chunk[2]]) as usize;
                    chunks.push(chunk);
                }
            }
            if !chunks.is_empty() && (!reverse || step + 1 == depth || bytes >= 8*1024*1024 || cells >= 4096) {
                let frame = timed!(self, base_copy, Arc::make_mut(&mut buf));
                timed!(self, delta_apply, self.apply_delta(frame, &chunks, covered.as_mut(), &mut delta))?;
                chunks.clear();
                bytes = 0;
                cells = 0;
            }
        }

        self.cache.insert(render_idx, Arc::clone(&buf));
        Ok(FrameUpdate { rgba: buf, delta })
    }

    fn apply_delta(
        &self,
        frame: &mut [u8],
        chunks: &[Vec<u8>],
        covered: Option<&mut HashSet<(u32, u32)>>,
        delta: &mut Option<FrameDelta>,
    ) -> Result<(), String> {
        let video = &self.manifest.video;
        let (width, height, size) = (video.width, video.height, video.tile_size.max(16));
        let mut tiles = Vec::new();
        // Reverse batches arrive newest first. Mark the winner from the end
        // of chronological order, including duplicate cells within a frame.
        for chunk in chunks.iter().rev() {
            let count = u16::from_le_bytes([chunk[1], chunk[2]]) as usize;
            let len = u32::from_le_bytes(chunk[4..8].try_into().unwrap()) as usize;
            let mut bytes = chunk[8..].get(..len).ok_or("Corrupt delta length")?;
            tiles.reserve(count.min(bytes.len() / 8));
            for _ in 0..count {
                let header = bytes.get(..8).ok_or("Corrupt delta tile header")?;
                let col = u16::from_le_bytes([header[0], header[1]]) as u32;
                let row = u16::from_le_bytes([header[2], header[3]]) as u32;
                let n = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
                bytes = &bytes[8..];
                let data = bytes.get(..n).ok_or("Corrupt delta tile payload")?;
                bytes = &bytes[n..];
                if col >= width.div_ceil(size) || row >= height.div_ceil(size) {
                    return Err("Delta tile outside frame".into());
                }
                tiles.push((col * size, row * size, data, true));
            }
        }

        if let Some(cells) = covered {
            for (x, y, _, visible) in tiles.iter_mut().rev() {
                *visible = cells.insert((*x, *y));
            }
        }
        // Bound optional metadata on long seeks. Never return a truncated
        // damage list, even if the last tile exceeds the budget by just one.
        if let Some(changes) = delta {
            for &(x, y, _, visible) in &tiles {
                if !visible {
                    continue;
                }
                if changes.tiles.len() == MAX_DAMAGE_TILES {
                    *delta = None;
                    break;
                }
                changes.tiles.push(DirtyRect {
                    x,
                    y,
                    width: size.min(width - x),
                    height: size.min(height - y),
                });
            }
        }
        let fixed_header = matches!(self.encoding, Some(TileEncoding::Zpng | TileEncoding::Lz4));
        let decode = |&(x, y, data, visible): &(u32, u32, &[u8], bool)| {
            let (w, h) = (size.min(width - x), size.min(height - y));
            // Check declared dimensions before allocating in parallel workers.
            if fixed_header
                && (data.len() < 4
                    || u16::from_le_bytes([data[0], data[1]]) as u32 != w
                    || u16::from_le_bytes([data[2], data[3]]) as u32 != h)
            {
                return Err("Tile size mismatch".into());
            }
            // Covered data must still pass all format and compression checks.
            if !visible && self.encoding == Some(TileEncoding::Zpng) {
                crate::zpng::validate_rows(data)?;
                return Ok(None);
            }
            let (rgba, tw, th) = self.decode_tile(data)?;
            if (tw, th) != (w, h) {
                return Err(format!("Tile size mismatch {tw}x{th} != {w}x{h}"));
            }
            Ok(visible.then_some((rgba, x, y, w, h)))
        };
        let count = tiles.len();
        if fixed_header && count >= 32 && size <= 256 {
            // Workers own disjoint full-width bands. Decode and copy each tile
            // immediately, so no extra frame-sized batch allocation is needed.
            let mut bands = vec![Vec::new(); height.div_ceil(size) as usize];
            for tile in tiles {
                bands[(tile.1 / size) as usize].push(tile);
            }
            return frame.par_chunks_mut(width as usize * size as usize * 4)
                .zip(bands).try_for_each(|(band, cells)| -> Result<(), String> {
                    for cell in cells {
                        if let Some((rgba, x, _, w, h)) = decode(&cell)? {
                            blit_tile_rgba(band, width, &rgba, x, 0, w, h);
                        }
                    }
                    Ok(())
                });
        }
        // At most 8 MiB of decoded RGBA per parallel batch. Preserve wire order
        // when applying results, including duplicate tiles in older packages.
        let batch = if fixed_header && size <= 256 && count >= 8 {
            (8 * 1024 * 1024 / (size * size * 4)) as usize
        } else {
            1
        };
        for group in tiles.chunks(batch) {
            if group.len() < 8 {
                for tile in group {
                    if let Some((rgba, x, y, w, h)) = decode(tile)? {
                        blit_tile_rgba(frame, width, &rgba, x, y, w, h);
                    }
                }
            } else {
                let decoded: Result<Vec<_>, String> = group.par_iter().map(decode).collect();
                for (rgba, x, y, w, h) in decoded?.into_iter().flatten() {
                    blit_tile_rgba(frame, width, &rgba, x, y, w, h);
                }
            }
        }
        Ok(())
    }

    fn read_chunk(&mut self, entry: IndexRecord, buf: &mut Vec<u8>) -> Result<(), String> {
        let file = self.cvf_file.as_mut().ok_or("CVF stream is unavailable for this reader")?;
        file.seek(SeekFrom::Start(entry.offset))
            .map_err(|e| format!("Seek screen.cvf failed: {e}"))?;
        buf.resize(entry.length as usize, 0);
        file.read_exact(buf).map_err(|e| format!("Read chunk failed: {e}"))
    }

    fn decode_keyframe(&mut self, entry: IndexRecord) -> Result<Vec<u8>, String> {
        let mut chunk = Vec::new();
        timed!(self, key_read, self.read_chunk(entry, &mut chunk))?;
        if chunk.len() < 8 || chunk[0] != FrameKind::Keyframe as u8 {
            return Err("Corrupt keyframe chunk".to_string());
        }
        let payload_len = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as usize;
        if 8 + payload_len > chunk.len() {
            return Err("Keyframe payload out of bounds".to_string());
        }
        let payload = &chunk[8..8 + payload_len];
        let (rgba, w, h) = if self.encoding == Some(TileEncoding::Zpng) {
            let rows = timed!(self, key_decode, crate::zpng::inflate_rows(payload))?;
            timed!(self, key_rows, crate::zpng::restore_rows(rows))?
        } else {
            timed!(self, key_decode, self.decode_tile(payload))?
        };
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

    fn decode_ffv1_frame(&mut self, key: usize, picture: u64) -> Result<FrameUpdate, String> {
        if let Some(hit) = self.cache.get(key) { return Ok(hit.into()); }
        let v = &self.manifest.video;
        let path = self.mkv_path.as_deref().ok_or("Missing FFV1 stream")?;
        let frame = Arc::new(self.ffv1.read(path, picture, v.nominal_fps, v.width, v.height)?);
        self.cache.insert(key, Arc::clone(&frame));
        Ok(frame.into())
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
