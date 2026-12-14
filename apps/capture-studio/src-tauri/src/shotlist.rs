use cvcap::{ShotItem, Shotlist, SHOTLIST_SCHEMA};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedShotlist {
    pub file_path: String,
    pub resolved_output_dir: String,
    pub shotlist: Shotlist,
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
    for shot in &sl.shots {
        if shot.shot_id.trim().is_empty() || shot.title.trim().is_empty() {
            return Err("Each shot must have shotId and title".to_string());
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

pub fn approve_shot_recording(
    shotlist_path: &Path,
    shot_id: &str,
    recorded_cvcap_dir: &Path,
) -> Result<LoadedShotlist, String> {
    let mut loaded = load_shotlist_file(shotlist_path)?;
    let out_root = PathBuf::from(&loaded.resolved_output_dir);
    fs::create_dir_all(&out_root).map_err(|e| format!("Failed to create outputDir: {e}"))?;

    let target_name = format!("{shot_id}.cvcap");
    let dest_dir = out_root.join(&target_name);
    if recorded_cvcap_dir != dest_dir {
        if dest_dir.exists() {
            fs::remove_dir_all(&dest_dir)
                .map_err(|e| format!("Failed to replace existing shot dir: {e}"))?;
        }
        copy_dir_recursive(recorded_cvcap_dir, &dest_dir)?;
    }

    let base_dir = shotlist_path.parent().unwrap_or_else(|| Path::new("."));
    let stored_path = match dest_dir.strip_prefix(base_dir) {
        Ok(rel) => format!("./{}", rel.to_string_lossy().replace('\\', "/")),
        Err(_) => dest_dir.to_string_lossy().to_string(),
    };

    let mut found = false;
    for shot in &mut loaded.shotlist.shots {
        if shot.shot_id == shot_id {
            shot.status = "recorded".to_string();
            shot.cvcap_path = Some(stored_path.clone());
            found = true;
            break;
        }
    }
    if !found {
        return Err(format!("Shot \"{shot_id}\" not found in shotlist.json"));
    }

    let tmp = shotlist_path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&loaded.shotlist).map_err(|e| e.to_string())?;
    fs::write(&tmp, bytes).map_err(|e| format!("Failed to write shotlist tmp: {e}"))?;
    fs::rename(&tmp, shotlist_path).map_err(|e| format!("Failed to update shotlist.json: {e}"))?;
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
            assert_eq!(shot.cvcap_path.as_deref(), Some(format!("./captures/{id}.cvcap").as_str()));
            assert!(root.join(format!("captures/{id}.cvcap/manifest.json")).is_file());
        }

        let final_loaded = load_shotlist_file(&shotlist_path).unwrap();
        assert!(next_pending_shot(&final_loaded.shotlist).is_none());
        let _ = fs::remove_dir_all(root);
    }
}
