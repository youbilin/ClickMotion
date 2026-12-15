//! Only the fixed, revision-pinned files below ever go over the network.
//! Inference has a separate, strictly local entry point.
use reqwest::blocking::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mirror {
    Huggingface,
    China,
}

pub struct Asset {
    pub source: &'static str,
    pub local: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

pub fn directory() -> Result<PathBuf, String> {
    Ok(dirs::data_local_dir()
        .ok_or("无法定位本地应用目录")?
        .join("ClickCapture")
        .join("models"))
}

fn hash_stream(
    mut input: impl Read,
    mut output: impl Write,
    size: u64,
    mut progress: impl FnMut(u64),
) -> io::Result<String> {
    let mut buf = [0; 65536];
    let mut digest = Sha256::new();
    let mut count = 0;
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > size {
            return Err(io::Error::other("模型文件超出预期大小"));
        }
        digest.update(&buf[..n]);
        output.write_all(&buf[..n])?;
        progress(count);
    }
    if count != size {
        return Err(io::Error::other("模型文件不完整"));
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

impl Asset {
    pub fn valid(&self, dir: &Path) -> bool {
        let path = dir.join(self.local);
        if !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == self.size)
        {
            return false;
        }
        File::open(path)
            .and_then(|file| hash_stream(file, io::sink(), self.size, |_| {}))
            .is_ok_and(|hash| hash == self.sha256)
    }

    fn install(&self, dir: &Path, input: impl Read, progress: impl FnMut(u64)) -> io::Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        if hash_stream(input, &mut temp, self.size, progress)? != self.sha256 {
            return Err(io::Error::other("模型 SHA-256 校验失败，请切换下载源重试"));
        }
        temp.as_file().sync_all()?;
        temp.persist(dir.join(self.local))?;
        Ok(())
    }

    pub fn verified_bytes(&self, dir: &Path) -> Result<Vec<u8>, String> {
        let file = File::open(dir.join(self.local)).map_err(|_| "请先下载人像分割模型")?;
        let mut bytes = Vec::with_capacity(self.size as usize);
        let hash = hash_stream(file, &mut bytes, self.size, |_| {}).map_err(|e| e.to_string())?;
        if hash != self.sha256 {
            return Err("模型 SHA-256 校验失败，请重新下载".into());
        }
        Ok(bytes)
    }
}

pub fn download(
    assets: &[Asset],
    dir: &Path,
    mirror: Mirror,
    mut progress: impl FnMut(u8),
) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let base = match mirror {
        Mirror::Huggingface => "https://huggingface.co",
        Mirror::China => "https://hf-mirror.com",
    };
    let missing: Vec<_> = assets.iter().filter(|a| !a.valid(dir)).collect();
    if missing.is_empty() {
        progress(100);
        return Ok(());
    }
    let client = Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|e| e.to_string())?;
    let total: u64 = missing.iter().map(|a| a.size).sum();
    let mut done = 0;
    let mut last = 0;
    progress(0);
    for asset in missing {
        let url = format!("{base}/{}", asset.source);
        let response = client
            .get(url)
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|e| {
                format!(
                    "下载 {} 失败，请切换下载源重试 ({})",
                    asset.local,
                    e.without_url()
                )
            })?;
        asset
            .install(dir, response, |bytes| {
                let pct = ((done + bytes) * 100 / total).min(99) as u8;
                if pct > last {
                    progress(pct);
                    last = pct;
                }
            })
            .map_err(|e| format!("{} 文件写入失败，{e}", asset.local))?;
        done += asset.size;
    }
    progress(100);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn corrupt_or_incomplete_download_never_replaces_installed_file() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        let asset = Asset {
            local: "model.onnx",
            source: "",
            size: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        asset.install(dir, &b"abc"[..], |_| {}).unwrap();
        for bytes in [&b"ab"[..], b"bad", b"abcd"] {
            assert!(asset.install(dir, bytes, |_| {}).is_err());
            assert!(asset.valid(dir));
            assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        }
        fs::write(dir.join(asset.local), b"bad").unwrap();
        assert!(!asset.valid(dir));
        asset.install(dir, &b"abc"[..], |_| {}).unwrap();
        assert!(asset.valid(dir));
    }
}
