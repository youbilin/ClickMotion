use cvcap::{ShotItem, Shotlist, SHOTLIST_SCHEMA};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static TAKE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedShotlist {
    pub file_path: String,
    pub resolved_output_dir: String,
    pub shotlist: Shotlist,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotTakeHistoryEntry {
    pub shot_id: String,
    pub previous_status: String,
    pub previous_cvcap_path: Option<String>,
    pub new_cvcap_path: String,
    pub approved_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotlistHistory {
    pub revision: u64,
    pub entries: Vec<ShotTakeHistoryEntry>,
}

fn is_safe_shot_id(shot_id: &str) -> bool {
    let trimmed = shot_id.trim();
    !trimmed.is_empty()
        && !trimmed.contains("..")
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains(':')
        && !trimmed.contains('\0')
}

pub fn validate_shotlist_struct(sl: &Shotlist) -> Result<(), String> {
    if sl.schema != SHOTLIST_SCHEMA {
        return Err(format!("Invalid shotlist schema: {}", sl.schema));
    }
    if sl.project_id.trim().is_empty() || sl.project_title.trim().is_empty() {
        return Err("shotlist projectId and projectTitle must be non-empty".to_string());
    }
    if sl.output_dir.trim().is_empty() {
        return Err("shotlist outputDir must be non-empty".to_string());
    }
    if sl.shots.is_empty() {
        return Err("shotlist must contain at least 1 shot".to_string());
    }
    let mut seen_ids = HashSet::new();
    for shot in &sl.shots {
        if shot.shot_id.trim().is_empty() || shot.title.trim().is_empty() {
            return Err("Each shot must have shotId and title".to_string());
        }
        if !is_safe_shot_id(&shot.shot_id) {
            return Err(format!("Unsafe shotId: {}", shot.shot_id));
        }
        if !seen_ids.insert(shot.shot_id.as_str()) {
            return Err(format!("Duplicate shotId in shotlist: {}", shot.shot_id));
        }
        if shot.steps.is_empty() {
            return Err(format!("Shot {} must have at least 1 step", shot.shot_id));
        }
    }
    Ok(())
}

pub fn resolve_output_dir(shotlist_path: &Path, output_dir: &str) -> PathBuf {
    let p = Path::new(output_dir);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        shotlist_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(p)
    }
}

pub fn load_shotlist_file(path: &Path) -> Result<LoadedShotlist, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("Failed to read shotlist.json: {e}"))?;
    let shotlist: Shotlist =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid shotlist JSON: {e}"))?;
    validate_shotlist_struct(&shotlist)?;
    let resolved_output_dir = resolve_output_dir(path, &shotlist.output_dir);
    Ok(LoadedShotlist {
        file_path: path.to_string_lossy().to_string(),
        resolved_output_dir: resolved_output_dir.to_string_lossy().to_string(),
        shotlist,
    })
}

fn history_path_for(shotlist_path: &Path) -> PathBuf {
    let stem = shotlist_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("shotlist");
    shotlist_path.with_file_name(format!("{stem}.history.json"))
}

pub fn load_shotlist_history(shotlist_path: &Path) -> ShotlistHistory {
    load_shotlist_history_strict(shotlist_path).unwrap_or_default()
}

fn load_shotlist_history_strict(shotlist_path: &Path) -> Result<ShotlistHistory, String> {
    let path = history_path_for(shotlist_path);
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw)
            .map_err(|e| format!("Corrupt shotlist history {}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ShotlistHistory::default()),
        Err(e) => Err(format!("Failed to read shotlist history {}: {e}", path.display())),
    }
}

fn save_shotlist_history(shotlist_path: &Path, history: &ShotlistHistory) -> Result<(), String> {
    let path = history_path_for(shotlist_path);
    let seq = TAKE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{seq}.tmp"));
    let bytes = serde_json::to_vec_pretty(history).map_err(|e| e.to_string())?;
    fs::write(&tmp, bytes).map_err(|e| format!("Failed to write shotlist history tmp: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to update shotlist history: {e}")
    })
}

fn verify_cvcap_dir(dir: &Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(format!("Recorded CVCap path is not a directory: {}", dir.display()));
    }
    let manifest_path = dir.join("manifest.json");
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Missing or unreadable manifest.json in {}: {e}", dir.display()))?;
    let parsed: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid manifest.json in {}: {e}", dir.display()))?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| format!("manifest.json in {} must be a JSON object", dir.display()))?;
    let schema_ok = obj
        .get("schema")
        .and_then(|v| v.as_str())
        .map(|s| s.contains("cvcap/"))
        .unwrap_or(false);
    if !schema_ok {
        return Err(format!("manifest.json in {} missing valid cvcap schema", dir.display()));
    }
    if !obj.get("video").map(|v| v.is_object()).unwrap_or(false) {
        return Err(format!("manifest.json in {} missing video metadata", dir.display()));
    }
    let tracks = obj
        .get("tracks")
        .and_then(|v| v.as_object())
        .ok_or_else(|| format!("manifest.json in {} missing tracks metadata", dir.display()))?;
    if let Some(frames_idx) = tracks.get("framesIndex").and_then(|v| v.as_str()) {
        if !dir.join(frames_idx).is_file() {
            return Err(format!("Missing framesIndex \"{frames_idx}\" in {}", dir.display()));
        }
    }
    Ok(())
}

fn write_shotlist_atomic(shotlist_path: &Path, shotlist: &Shotlist) -> Result<(), String> {
    let seq = TAKE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = shotlist_path.with_extension(format!("json.{seq}.tmp"));
    let bytes = serde_json::to_vec_pretty(shotlist).map_err(|e| e.to_string())?;
    fs::write(&tmp, bytes).map_err(|e| format!("Failed to write shotlist tmp: {e}"))?;
    fs::rename(&tmp, shotlist_path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed to update shotlist.json: {e}")
    })
}

pub fn approve_shot_recording(
    shotlist_path: &Path,
    shot_id: &str,
    recorded_cvcap_dir: &Path,
) -> Result<LoadedShotlist, String> {
    if !is_safe_shot_id(shot_id) {
        return Err(format!("Unsafe shotId: \"{shot_id}\""));
    }

    let mut loaded = load_shotlist_file(shotlist_path)?;

    // 1. Verify target shot exists BEFORE touching any files on disk.
    let target_idx = loaded
        .shotlist
        .shots
        .iter()
        .position(|s| s.shot_id == shot_id)
        .ok_or_else(|| format!("Shot \"{shot_id}\" not found in shotlist.json"))?;

    // 2. Validate source CVCap directory integrity before staging.
    verify_cvcap_dir(recorded_cvcap_dir)?;

    let out_root = PathBuf::from(&loaded.resolved_output_dir);
    fs::create_dir_all(&out_root).map_err(|e| format!("Failed to create outputDir: {e}"))?;

    // 3. Stage into a unique temporary directory on the same volume, then atomically promote
    //    to an immutable take directory so previous approved takes are NEVER overwritten.
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let seq = TAKE_SEQ.fetch_add(1, Ordering::Relaxed);
    let take_dir_name = format!("{shot_id}.take-{now_ms}-{seq}.cvcap");
    let staging_dir = out_root.join(format!(".{shot_id}.staging-{now_ms}-{seq}.tmp"));
    let dest_dir = out_root.join(&take_dir_name);

    if let Err(err) = copy_dir_recursive(recorded_cvcap_dir, &staging_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }
    if let Err(err) = verify_cvcap_dir(&staging_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(format!("Staged CVCap verification failed: {err}"));
    }
    fs::rename(&staging_dir, &dest_dir).map_err(|e| {
        let _ = fs::remove_dir_all(&staging_dir);
        format!("Failed to finalize immutable take dir: {e}")
    })?;

    let base_dir = shotlist_path.parent().unwrap_or_else(|| Path::new("."));
    let stored_path = match dest_dir.strip_prefix(base_dir) {
        Ok(rel) => format!("./{}", rel.to_string_lossy().replace('\\', "/")),
        Err(_) => dest_dir.to_string_lossy().to_string(),
    };

    let mut history = load_shotlist_history_strict(shotlist_path)?;
    let previous_shotlist = loaded.shotlist.clone();

    let previous_status = loaded.shotlist.shots[target_idx].status.clone();
    let previous_cvcap_path = loaded.shotlist.shots[target_idx].cvcap_path.clone();

    loaded.shotlist.shots[target_idx].status = "recorded".to_string();
    loaded.shotlist.shots[target_idx].cvcap_path = Some(stored_path.clone());

    // 4. Atomically write shotlist.json and record take history for undo/rollback.
    //    If history persistence fails, roll back shotlist.json to preserve consistency.
    write_shotlist_atomic(shotlist_path, &loaded.shotlist)?;

    history.revision += 1;
    history.entries.push(ShotTakeHistoryEntry {
        shot_id: shot_id.to_string(),
        previous_status,
        previous_cvcap_path,
        new_cvcap_path: stored_path,
        approved_at_ms: now_ms,
    });
    if let Err(err) = save_shotlist_history(shotlist_path, &history) {
        let _ = write_shotlist_atomic(shotlist_path, &previous_shotlist);
        return Err(err);
    }

    Ok(loaded)
}

pub fn revert_shot_recording(
    shotlist_path: &Path,
    shot_id: &str,
) -> Result<LoadedShotlist, String> {
    if !is_safe_shot_id(shot_id) {
        return Err(format!("Unsafe shotId: \"{shot_id}\""));
    }

    let mut loaded = load_shotlist_file(shotlist_path)?;
    let target_idx = loaded
        .shotlist
        .shots
        .iter()
        .position(|s| s.shot_id == shot_id)
        .ok_or_else(|| format!("Shot \"{shot_id}\" not found in shotlist.json"))?;

    let mut history = load_shotlist_history_strict(shotlist_path)?;
    let entry_idx = history
        .entries
        .iter()
        .rposition(|e| e.shot_id == shot_id)
        .ok_or_else(|| format!("No previous take history found for shot \"{shot_id}\""))?;

    let entry = history.entries[entry_idx].clone();
    if let Some(prev_path) = &entry.previous_cvcap_path {
        let base_dir = shotlist_path.parent().unwrap_or_else(|| Path::new("."));
        let resolved = if Path::new(prev_path).is_absolute() {
            PathBuf::from(prev_path)
        } else {
            base_dir.join(prev_path)
        };
        verify_cvcap_dir(&resolved)?;
    }

    let previous_shotlist = loaded.shotlist.clone();
    loaded.shotlist.shots[target_idx].status = entry.previous_status;
    loaded.shotlist.shots[target_idx].cvcap_path = entry.previous_cvcap_path;
    write_shotlist_atomic(shotlist_path, &loaded.shotlist)?;

    history.entries.remove(entry_idx);
    history.revision += 1;
    if let Err(err) = save_shotlist_history(shotlist_path, &history) {
        let _ = write_shotlist_atomic(shotlist_path, &previous_shotlist);
        return Err(err);
    }

    Ok(loaded)
}

pub fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Create dir {} failed: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("Read dir {} failed: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir_recursive(&path, &target)?;
        } else {
            fs::copy(&path, &target).map_err(|e| format!("Copy {} failed: {e}", path.display()))?;
        }
    }
    Ok(())
}

pub fn parse_shotlist_from_args<'a, I>(args: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = &'a str>,
{
    let list: Vec<&str> = args.into_iter().collect();
    for (idx, arg) in list.iter().enumerate() {
        if *arg == "--shotlist" {
            if let Some(p) = list.get(idx + 1) {
                return Some(PathBuf::from(p));
            }
        } else if let Some(rest) = arg.strip_prefix("--shotlist=") {
            return Some(PathBuf::from(rest));
        } else if arg.starts_with("cvcap://shoot") {
            if let Some(decoded) = parse_cvcap_deeplink(arg) {
                return Some(PathBuf::from(decoded));
            }
        }
    }
    None
}

pub fn parse_cvcap_deeplink(url: &str) -> Option<String> {
    let query = url.split('?').nth(1)?;
    for pair in query.split('&') {
        let mut kv = pair.splitn(2, '=');
        if kv.next() == Some("list") {
            let raw = kv.next()?;
            return Some(percent_decode(raw));
        }
    }
    None
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[allow(dead_code)]
pub fn next_pending_shot(shotlist: &Shotlist) -> Option<&ShotItem> {
    shotlist.shots.iter().find(|s| s.status == "pending")
}

#[cfg(test)]
mod tests {
    use super::*;
    use cvcap::{CvcapWriter, CvcapWriterConfig, TileEncoding};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn parses_deeplink_and_completes_three_shot_shotlist_roundtrip() {
        let parsed = parse_shotlist_from_args([
            "clickcapture.exe",
            "cvcap://shoot?list=D%3A%5Ccaptures%5Cshotlist.json",
        ]);
        assert_eq!(parsed, Some(PathBuf::from("D:\\captures\\shotlist.json")));

        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("clickcapture-shotlist-{nanos}"));
        fs::create_dir_all(&root).unwrap();
        let shotlist_path = root.join("shotlist.json");

        let make_shot = |id: &str| ShotItem {
            shot_id: id.to_string(),
            title: format!("Record {id}"),
            app_hint: "Code.exe".to_string(),
            capture_mode: "window".to_string(),
            duration_target_sec: 5.0,
            steps: vec!["Open settings".to_string(), "Save file".to_string()],
            expected_end_state: "Updated indicator".to_string(),
            teleprompter: Some("Watch the status bar update.".to_string()),
            status: "pending".to_string(),
            cvcap_path: None,
        };
        let shotlist = Shotlist {
            schema: SHOTLIST_SCHEMA.to_string(),
            project_id: "proj_demo".to_string(),
            project_title: "Demo Project".to_string(),
            output_dir: "./captures".to_string(),
            shots: vec![make_shot("shot_01"), make_shot("shot_02"), make_shot("shot_03")],
        };
        fs::write(&shotlist_path, serde_json::to_vec_pretty(&shotlist).unwrap()).unwrap();

        for id in ["shot_01", "shot_02", "shot_03"] {
            let temp_cap = root.join(format!("tmp_{id}.cvcap"));
            let mut w = CvcapWriter::create(
                &temp_cap,
                CvcapWriterConfig {
                    id: id.to_string(),
                    shot_id: Some(id.to_string()),
                    width: 64,
                    height: 64,
                    nominal_fps: 30,
                    encoding: TileEncoding::Qoi,
                    ..Default::default()
                },
            )
            .unwrap();
            let frame = vec![128u8; 64 * 64 * 4];
            w.write_frame_rgba(0, &frame).unwrap();
            w.finish(Some(500), false).unwrap();

            let updated = approve_shot_recording(&shotlist_path, id, &temp_cap).unwrap();
            let shot = updated.shotlist.shots.iter().find(|s| s.shot_id == id).unwrap();
            assert_eq!(shot.status, "recorded");
            let rel_path = shot.cvcap_path.as_deref().unwrap();
            assert!(
                rel_path.starts_with(&format!("./captures/{id}.take-")) && rel_path.ends_with(".cvcap"),
                "unexpected immutable take path: {rel_path}"
            );
            assert!(root.join(rel_path).join("manifest.json").is_file());
        }

        let final_loaded = load_shotlist_file(&shotlist_path).unwrap();
        assert!(next_pending_shot(&final_loaded.shotlist).is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn preserves_previous_takes_and_supports_revert_and_failure_isolation() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("clickcapture-shotlist-v4-{nanos}"));
        fs::create_dir_all(&root).unwrap();
        let shotlist_path = root.join("shotlist.json");

        let make_shot = |id: &str| ShotItem {
            shot_id: id.to_string(),
            title: format!("Record {id}"),
            app_hint: "Dayboard.exe".to_string(),
            capture_mode: "window".to_string(),
            duration_target_sec: 20.0,
            steps: vec!["Open settings".to_string()],
            expected_end_state: "Saved".to_string(),
            teleprompter: None,
            status: "pending".to_string(),
            cvcap_path: None,
        };
        let shotlist = Shotlist {
            schema: SHOTLIST_SCHEMA.to_string(),
            project_id: "proj_dayboard".to_string(),
            project_title: "Dayboard".to_string(),
            output_dir: "./captures".to_string(),
            shots: vec![make_shot("shot_03")],
        };
        fs::write(&shotlist_path, serde_json::to_vec_pretty(&shotlist).unwrap()).unwrap();

        let make_cap = |name: &str, fill: u8| {
            let cap_dir = root.join(name);
            let mut w = CvcapWriter::create(
                &cap_dir,
                CvcapWriterConfig {
                    id: name.to_string(),
                    shot_id: Some("shot_03".to_string()),
                    width: 32,
                    height: 32,
                    nominal_fps: 30,
                    encoding: TileEncoding::Qoi,
                    ..Default::default()
                },
            )
            .unwrap();
            let frame = vec![fill; 32 * 32 * 4];
            w.write_frame_rgba(0, &frame).unwrap();
            w.finish(Some(500), false).unwrap();
            cap_dir
        };

        // 1. Approve take 1
        let take1_src = make_cap("take1.cvcap", 64);
        let after_t1 = approve_shot_recording(&shotlist_path, "shot_03", &take1_src).unwrap();
        let take1_path = after_t1.shotlist.shots[0].cvcap_path.clone().unwrap();
        assert!(root.join(&take1_path).join("manifest.json").is_file());

        // 2. Unknown shot must fail WITHOUT deleting or modifying take 1
        let unknown_err = approve_shot_recording(&shotlist_path, "shot_999", &take1_src).unwrap_err();
        assert!(unknown_err.contains("not found"));
        assert!(root.join(&take1_path).join("manifest.json").is_file());

        // 3. Unsafe shotId must be rejected
        let unsafe_err = approve_shot_recording(&shotlist_path, "../escape", &take1_src).unwrap_err();
        assert!(unsafe_err.contains("Unsafe shotId"));

        // 4. Corrupt source (missing manifest.json) must fail WITHOUT touching take 1
        let bad_dir = root.join("bad_take.cvcap");
        fs::create_dir_all(&bad_dir).unwrap();
        let bad_err = approve_shot_recording(&shotlist_path, "shot_03", &bad_dir).unwrap_err();
        assert!(bad_err.contains("manifest.json"));
        let reloaded = load_shotlist_file(&shotlist_path).unwrap();
        assert_eq!(reloaded.shotlist.shots[0].cvcap_path.as_deref(), Some(take1_path.as_str()));

        // 5. Approve take 2 — take 1 MUST remain intact on disk
        let take2_src = make_cap("take2.cvcap", 200);
        let after_t2 = approve_shot_recording(&shotlist_path, "shot_03", &take2_src).unwrap();
        let take2_path = after_t2.shotlist.shots[0].cvcap_path.clone().unwrap();
        assert_ne!(take1_path, take2_path);
        assert!(root.join(&take1_path).join("manifest.json").is_file());
        assert!(root.join(&take2_path).join("manifest.json").is_file());

        // 6. Revert back to take 1
        let reverted = revert_shot_recording(&shotlist_path, "shot_03").unwrap();
        assert_eq!(reverted.shotlist.shots[0].cvcap_path.as_deref(), Some(take1_path.as_str()));
        assert_eq!(reverted.shotlist.shots[0].status, "recorded");
        assert!(root.join(&take2_path).join("manifest.json").is_file());

        // 7. Duplicate shotId in shotlist must be rejected
        let dup_shotlist = Shotlist {
            schema: SHOTLIST_SCHEMA.to_string(),
            project_id: "proj_dup".to_string(),
            project_title: "Dup".to_string(),
            output_dir: "./captures".to_string(),
            shots: vec![make_shot("shot_03"), make_shot("shot_03")],
        };
        assert!(validate_shotlist_struct(&dup_shotlist).unwrap_err().contains("Duplicate shotId"));

        let _ = fs::remove_dir_all(root);
    }
}
