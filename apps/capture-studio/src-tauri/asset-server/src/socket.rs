use super::package_file;
use std::fs::File;
use std::io::{self, Cursor, Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use std::path::Path;
use std::time::Duration;
use tungstenite::handshake::server::{Request, Response};
use tungstenite::{accept_hdr_with_config, protocol::WebSocketConfig, Message};

const MAX_PART: u64 = 1024 * 1024;

// The HTTP router has already consumed the handshake. Replay it exactly once,
// including any bytes received immediately after the header.
struct Connection {
    prefix: Cursor<Vec<u8>>,
    socket: TcpStream,
}

impl Read for Connection {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.prefix.read(buf)?;
        if n == 0 {
            self.socket.read(buf)
        } else {
            Ok(n)
        }
    }
}

impl Write for Connection {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.socket.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.socket.flush()
    }
}

fn allowed_origin(origin: &str) -> bool {
    matches!(
        origin,
        "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
    ) || (cfg!(debug_assertions)
        && origin
            .strip_prefix("http://127.0.0.1:")
            .is_some_and(|s| s.parse::<u16>().is_ok()))
}

pub(super) fn serve(
    socket: TcpStream,
    prefix: Vec<u8>,
    root: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let host = socket.local_addr()?.to_string();
    let check = |req: &Request, res: Response| {
        let origin = req
            .headers()
            .get("origin")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if req
            .headers()
            .get("host")
            .is_some_and(|v| v == host.as_str())
            && allowed_origin(origin)
        {
            Ok(res)
        } else {
            Err(tungstenite::http::Response::builder()
                .status(403)
                .body(None)
                .unwrap())
        }
    };
    socket.set_nodelay(true)?;
    let config = WebSocketConfig::default()
        .read_buffer_size(4096)
        .max_message_size(Some(24))
        .max_frame_size(Some(125));
    let mut ws = accept_hdr_with_config(
        Connection {
            prefix: Cursor::new(prefix),
            socket,
        },
        check,
        Some(config),
    )
    .map_err(|e| io::Error::other(e.to_string()))?;
    ws.get_mut()
        .socket
        .set_read_timeout(Some(Duration::from_secs(300)))?;
    let mut index = File::open(package_file(root, "screen/frames.idx")?)?;
    let mut stream = File::open(package_file(root, "screen/screen.cvf")?)?;
    loop {
        match ws.read()? {
            Message::Binary(request) => {
                let data = read_part(&request, &mut index, &mut stream)?;
                ws.send(Message::Binary(data.into()))?;
            }
            Message::Close(_) => {
                let _ = ws.flush();
                break;
            }
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => {
                ws.close(None)?;
                break;
            }
        }
    }
    Ok(())
}

// Little endian CVS1, request ID, track, length, offset. Echo all fields
// and the file size before the payload so concurrent reads can be verified.
fn read_part(request: &[u8], index: &mut File, stream: &mut File) -> io::Result<Vec<u8>> {
    let invalid = || io::Error::from(io::ErrorKind::InvalidInput);
    if request.len() != 24 || &request[..4] != b"CVS1" {
        return Err(invalid());
    }
    let track = u32::from_le_bytes(request[8..12].try_into().unwrap());
    let length = u32::from_le_bytes(request[12..16].try_into().unwrap()) as u64;
    let offset = u64::from_le_bytes(request[16..24].try_into().unwrap());
    let file = match track {
        0 => index,
        1 => stream,
        _ => return Err(invalid()),
    };
    let size = file.metadata()?.len();
    let len = if track == 0 && offset == 0 && length == 0 {
        size.min(MAX_PART)
    } else {
        if length == 0 || length > MAX_PART || length > size.saturating_sub(offset) {
            return Err(invalid());
        }
        length
    };
    let mut data = vec![0; 32 + len as usize];
    data[..24].copy_from_slice(request);
    data[24..32].copy_from_slice(&size.to_le_bytes());
    file.seek(SeekFrom::Start(offset))?;
    file.read_exact(&mut data[32..])?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tungstenite::client::IntoClientRequest;

    fn request(track: u32, start: u64, len: u32) -> Vec<u8> {
        let mut bytes = b"CVS1\x2a\0\0\0".to_vec();
        bytes.extend(track.to_le_bytes());
        bytes.extend(len.to_le_bytes());
        bytes.extend(start.to_le_bytes());
        bytes
    }

    #[test]
    fn binary_reads_bound_memory_and_preserve_offsets() {
        let mut idx = tempfile::tempfile().unwrap();
        idx.set_len(MAX_PART + 1).unwrap();
        let mut cvf = tempfile::tempfile().unwrap();
        // Unix creates a sparse file. Avoid physically writing 4 GiB on Windows.
        let start = if cfg!(windows) { 32 } else { 1u64 << 32 };
        cvf.seek(SeekFrom::Start(start)).unwrap();
        cvf.write_all(b"abc").unwrap();
        let mut read =
            |track, offset, len| read_part(&request(track, offset, len), &mut idx, &mut cvf);
        assert_eq!(read(0, 0, 0).unwrap().len(), 32 + MAX_PART as usize);
        assert_eq!(read(0, MAX_PART, 1).unwrap().len(), 33);
        let data = read(1, start, 3).unwrap();
        assert_eq!(&data[..24], request(1, start, 3));
        assert_eq!(&data[24..32], &(start + 3).to_le_bytes());
        assert_eq!(&data[32..], b"abc");
        for args in [
            (1, 0, 0),
            (2, 0, 1),
            (1, u64::MAX, 1),
            (1, start, 4),
            (1, 0, u32::MAX),
        ] {
            assert!(read(args.0, args.1, args.2).is_err());
        }
    }

    #[test]
    fn upgrade_requires_registered_package_and_allowed_origin() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("screen")).unwrap();
        std::fs::write(dir.path().join("screen/frames.idx"), b"idx").unwrap();
        std::fs::write(dir.path().join("screen/screen.cvf"), b"cvf").unwrap();
        let server = crate::AssetServer::start().unwrap();
        server.register_package("sample", dir.path().to_owned());
        let connect = |id: &str, origin: &str| {
            let url = format!("ws://127.0.0.1:{}/ws/cvcap/{id}", server.port);
            let mut req = url.into_client_request().unwrap();
            req.headers_mut().insert("Origin", origin.parse().unwrap());
            tungstenite::connect(req)
        };
        assert!(connect("unknown", "http://tauri.localhost").is_err());
        assert!(connect("sample", "https://example.org").is_err());
        let (mut ws, _) = connect("sample", "http://tauri.localhost").unwrap();
        for (track, expected) in [(0, b"idx"), (1, b"cvf")] {
            ws.send(Message::Binary(request(track, 0, 3).into()))
                .unwrap();
            assert_eq!(&ws.read().unwrap().into_data()[32..], expected);
        }
        ws.close(None).unwrap();
    }
}
