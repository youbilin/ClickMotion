//! Loopback HTTP and CVF transport shared by ClickCapture and its browser tests.
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

mod socket;

#[derive(Clone)]
pub struct AssetServer {
    port: u16,
    packages: Arc<Mutex<HashMap<String, PathBuf>>>,
}

impl AssetServer {
    pub fn start() -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Failed to bind local cvcap asset server: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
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
    stream
        .set_read_timeout(Some(Duration::from_secs(15)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(15)))
        .map_err(|e| e.to_string())?;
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
    if let Some(id) = raw_path.strip_prefix("/ws/cvcap/") {
        let root = packages.lock().ok().and_then(|map| map.get(id).cloned());
        if let Some(root) = root.filter(|_| !id.is_empty() && !id.contains(['/', '?', '\\'])) {
            return socket::serve(stream, raw_buf, &root).map_err(|e| e.to_string());
        }
        return write_response(&mut stream, 404, "text/plain", b"Unknown package");
    }
    let range = lines.clone().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("range").then(|| value.trim())
    });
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
    if rel_path.contains("..") || rel_path.starts_with('/') || rel_path.contains(['\\', ':']) {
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
    let Ok(target) = package_file(&root_dir, &rel_path) else {
        return write_response(&mut stream, 403, "text/plain", b"Forbidden");
    };
    stream_file(&mut stream, &target, range).map_err(|e| e.to_string())
}

fn package_file(root: &Path, rel: &str) -> io::Result<PathBuf> {
    let root = root.canonicalize()?;
    let file = root.join(rel).canonicalize()?;
    if !file.starts_with(root) || !file.is_file() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(file)
}

// A single byte range, inclusive at both ends. CVF offsets can exceed 4 GiB.
fn byte_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let (start, end) = value.split_once('-')?;
    let number = |s: &str| {
        if s.bytes().all(|b| b.is_ascii_digit()) {
            s.parse::<u64>().ok()
        } else {
            None
        }
    };
    if start.is_empty() {
        let suffix = number(end)?;
        return (suffix > 0).then_some((size.saturating_sub(suffix), last));
    }
    let start = number(start)?;
    let end = if end.is_empty() {
        last
    } else {
        number(end)?.min(last)
    };
    (start <= end).then_some((start, end))
}

fn stream_file(stream: &mut TcpStream, path: &Path, range: Option<&str>) -> io::Result<()> {
    let mut file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let mime = mime_for_path(path);
    // Ignore unknown range units and multipart requests, serving the usual full response.
    let single = range
        .and_then(|v| v.split_once('='))
        .and_then(|(unit, value)| {
            (unit.eq_ignore_ascii_case("bytes") && !value.contains(',')).then_some(value)
        });
    let length = if let Some(value) = single {
        let Some((start, end)) = byte_range(value, size) else {
            return write_head(
                stream,
                416,
                mime,
                0,
                &format!("Content-Range: bytes */{size}\r\n"),
            );
        };
        let length = end - start + 1;
        file.seek(SeekFrom::Start(start))?;
        write_head(
            stream,
            206,
            mime,
            length,
            &format!("Accept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{size}\r\n"),
        )?;
        length
    } else {
        write_head(stream, 200, mime, size, "Accept-Ranges: bytes\r\n")?;
        size
    };
    io::copy(&mut file.take(length), stream)?;
    Ok(())
}

fn mime_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "json" | "jsonl" => "application/json; charset=utf-8",
        "wav" => "audio/wav",
        "webm" => "video/webm",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    write_head(stream, status, content_type, body.len() as u64, "")
        .and_then(|_| stream.write_all(body))
        .map_err(|e| e.to_string())
}

fn write_head(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    length: u64,
    extra: &str,
) -> io::Result<()> {
    let status_text = match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        403 => "Forbidden",
        404 => "Not Found",
        416 => "Range Not Satisfiable",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {status_text}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, PUT, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type, Range\r\n\
         Access-Control-Expose-Headers: Accept-Ranges, Content-Range, X-CVCap-WebSocket\r\n\
         X-CVCap-WebSocket: 1\r\n\
         Cross-Origin-Opener-Policy: same-origin\r\n\
         Cross-Origin-Embedder-Policy: require-corp\r\n\
         Cross-Origin-Resource-Policy: cross-origin\r\n\
         {extra}Content-Type: {content_type}\r\n\
         Content-Length: {length}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_include_last_byte_and_support_large_offsets() {
        assert_eq!(byte_range("5-", 10), Some((5, 9)));
        assert_eq!(byte_range("9-15", 10), Some((9, 9)));
        assert_eq!(byte_range("-4", 10), Some((6, 9)));
        assert_eq!(byte_range("-100", 10), Some((0, 9)));
        assert_eq!(
            byte_range("4294967296-", 4294967300),
            Some((4294967296, 4294967299))
        );
        assert_eq!(byte_range("0-", 0), None);
        for value in ["10-", "8-7", "-", "-0", "xyz", "1--1", "+1-2"] {
            assert_eq!(byte_range(value, 10), None, "{value}");
        }
    }

    #[test]
    fn asset_http_serves_exact_ranges_and_full_get() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("screen.cvf"), b"0123456789").unwrap();
        let server = AssetServer::start().unwrap();
        server.register_package("demo", dir.path().to_owned());
        let get = |header: &str| {
            let mut conn = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
            write!(
                conn,
                "GET /pkg/demo/screen.cvf HTTP/1.1\r\nHost: localhost\r\n{header}\r\n"
            )
            .unwrap();
            let mut response = String::new();
            conn.read_to_string(&mut response).unwrap();
            response
        };
        let partial = get("rAnGe: bytes=2-4\r\n");
        assert!(partial.starts_with("HTTP/1.1 206 "));
        assert!(partial.contains(
            "Access-Control-Expose-Headers: Accept-Ranges, Content-Range, X-CVCap-WebSocket\r\n"
        ));
        assert!(partial.contains("Cross-Origin-Opener-Policy: same-origin\r\n"));
        assert!(partial.contains("Cross-Origin-Embedder-Policy: require-corp\r\n"));
        assert!(partial.contains("Cross-Origin-Resource-Policy: cross-origin\r\n"));
        assert!(partial.contains("Content-Range: bytes 2-4/10\r\n"));
        assert!(partial.contains("Content-Length: 3\r\n"));
        assert!(partial.ends_with("\r\n\r\n234"));
        let full = get("");
        assert!(full.starts_with("HTTP/1.1 200 "));
        assert!(full.ends_with("\r\n\r\n0123456789"));
        let invalid = get("Range: bytes=10-\r\n");
        assert!(invalid.starts_with("HTTP/1.1 416 "));
        assert!(invalid.contains("Content-Range: bytes */10\r\n"));
        assert!(invalid.ends_with("\r\n\r\n"));
    }
}
