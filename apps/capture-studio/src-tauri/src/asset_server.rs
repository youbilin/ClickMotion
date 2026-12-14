use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;

#[derive(Clone)]
pub struct AssetServer {
    port: u16,
    packages: Arc<Mutex<HashMap<String, PathBuf>>>,
}

impl AssetServer {
    pub fn start() -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Failed to bind local cvcap asset server: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port();
        let packages: Arc<Mutex<HashMap<String, PathBuf>>> = Arc::new(Mutex::new(HashMap::new()));
        let map_clone = Arc::clone(&packages);

        thread::Builder::new()
            .name("clickcapture-asset-http".to_string())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let map = Arc::clone(&map_clone);
                    thread::spawn(move || {
                        let _ = handle_connection(stream, map);
                    });
                }
            })
            .map_err(|e| format!("Failed to spawn asset HTTP thread: {e}"))?;

        Ok(Self { port, packages })
    }

    pub fn register_package(&self, pkg_id: &str, dir: PathBuf) -> String {
        if let Ok(mut guard) = self.packages.lock() {
            guard.insert(pkg_id.to_string(), dir);
        }
        format!("http://127.0.0.1:{}/pkg/{pkg_id}", self.port)
    }
}

fn handle_connection(
    mut stream: TcpStream,
    packages: Arc<Mutex<HashMap<String, PathBuf>>>,
) -> Result<(), String> {
    let mut raw_buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end = None;
    loop {
        let n = stream.read(&mut chunk).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        raw_buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw_buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = Some(pos + 4);
            break;
        }
        if raw_buf.len() > 65536 {
            return Err("HTTP header too large".to_string());
        }
    }
    let Some(body_start) = header_end else {
        return Ok(());
    };
    let raw_head = String::from_utf8_lossy(&raw_buf[..body_start]).to_string();
    let mut lines = raw_head.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let clean_path = raw_path.split('?').next().unwrap_or("/");
    let content_length = lines
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.trim()
                .eq_ignore_ascii_case("content-length")
                .then(|| v.trim().parse::<usize>().ok())?
        })
        .unwrap_or(0);

    if method == "OPTIONS" {
        write_response(&mut stream, 204, "text/plain", b"")?;
        return Ok(());
    }

    let segs: Vec<&str> = clean_path.trim_start_matches('/').split('/').collect();
    if segs.len() < 3 || segs[0] != "pkg" {
        write_response(&mut stream, 404, "text/plain", b"Not found")?;
        return Ok(());
    }
    let pkg_id = segs[1];
    let rel_path = segs[2..].join("/");
    if rel_path.contains("..") || rel_path.starts_with('/') {
        write_response(&mut stream, 403, "text/plain", b"Forbidden")?;
        return Ok(());
    }

    let root = packages
        .lock()
        .ok()
        .and_then(|g| g.get(pkg_id).cloned())
        .ok_or_else(|| "Unknown package".to_string());
    let Ok(root_dir) = root else {
        write_response(&mut stream, 404, "text/plain", b"Unknown package")?;
        return Ok(());
    };

    let target = root_dir.join(&rel_path);
    if method == "PUT" && rel_path == "edit.json" {
        while raw_buf.len() - body_start < content_length {
            let n = stream.read(&mut chunk).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            raw_buf.extend_from_slice(&chunk[..n]);
        }
        let available = raw_buf.len().saturating_sub(body_start);
        let take = if content_length > 0 {
            content_length.min(available)
        } else {
            available
        };
        let body = &raw_buf[body_start..body_start + take];
        let tmp = target.with_extension("json.tmp");
        fs::write(&tmp, body).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
        write_response(&mut stream, 200, "application/json", b"{\"ok\":true}")?;
        return Ok(());
    }

    if method != "GET" || !target.is_file() {
        write_response(&mut stream, 404, "text/plain", b"File not found")?;
        return Ok(());
    }
    let bytes = fs::read(&target).map_err(|e| e.to_string())?;
    let mime = mime_for_path(&target);
    write_response(&mut stream, 200, mime, &bytes)?;
    Ok(())
}

fn mime_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "json" | "jsonl" => "application/json; charset=utf-8",
        "wav" => "audio/wav",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    let status_text = match status {
        200 => "OK",
        204 => "No Content",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {status_text}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, PUT, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).map_err(|e| e.to_string())?;
    if !body.is_empty() {
        stream.write_all(body).map_err(|e| e.to_string())?;
    }
    Ok(())
}
