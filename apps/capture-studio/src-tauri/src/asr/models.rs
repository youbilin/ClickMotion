//! Only the fixed, revision-pinned files below ever go over the network.
//! Inference has a separate, strictly local entry point.
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    #[default]
    Paraformer,
    SenseVoice,
    Vad,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mirror {
    Huggingface,
    China,
}

struct Asset {
    source: &'static str,
    local: &'static str,
    size: u64,
    sha256: &'static str,
}

const VAD: Asset = Asset {
    source: "vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad_v5.onnx",
    local: "silero_vad_v5.onnx",
    size: 2313101,
    sha256: "6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396",
};

const PARA: [Asset; 3] = [
    VAD,
    Asset {
        source: "sherpa-onnx-paraformer-zh-2023-09-14/resolve/def027084691107096b5ebba69785756d63de6c5/model.int8.onnx",
        local: "paraformer.int8.onnx",
        size: 243371218,
        sha256: "f36a0433bcf096bd6d6f11b80a3ac8bed110bdca632fe0d731df8d1a84475945",
    },
    Asset {
        source: "sherpa-onnx-paraformer-zh-2023-09-14/resolve/def027084691107096b5ebba69785756d63de6c5/tokens.txt",
        local: "paraformer.tokens.txt",
        size: 75756,
        sha256: "59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6",
    },
];
const SENSE: [Asset; 3] = [
    VAD,
    Asset {
        source: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
        local: "sensevoice.int8.onnx",
        size: 239233841,
        sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    },
    Asset {
        source: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
        local: "sensevoice.tokens.txt",
        size: 315894,
        sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    },
];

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
    fn valid(&self, dir: &Path) -> bool {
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
}

impl Model {
    pub fn path(self, dir: &Path, index: usize) -> String {
        dir.join(self.assets()[index].local)
            .to_string_lossy()
            .into_owned()
    }

    fn assets(self) -> &'static [Asset] {
        match self {
            Self::Paraformer => &PARA,
            Self::SenseVoice => &SENSE,
            Self::Vad => &[VAD],
        }
    }

    pub fn ready(self, dir: &Path) -> bool {
        self.assets().iter().all(|a| a.valid(dir))
    }

    pub fn download(
        self,
        dir: &Path,
        mirror: Mirror,
        mut progress: impl FnMut(u8),
    ) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let base = match mirror {
            Mirror::Huggingface => "https://huggingface.co",
            Mirror::China => "https://hf-mirror.com",
        };
        let missing: Vec<_> = self.assets().iter().filter(|a| !a.valid(dir)).collect();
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
            let url = format!("{base}/csukuangfj/{}", asset.source);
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_runtime_loads_without_models() {
        assert!(sherpa_onnx::version().contains("2.0.4"));
        assert!(sherpa_onnx::onnxruntime_version().starts_with("1.28."));
    }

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

    #[test]
    #[ignore = "explicit download of both ASR models and Silero VAD"]
    fn fetch_asr_models() {
        let dir = directory().unwrap();
        for model in [Model::Paraformer, Model::SenseVoice] {
            model
                .download(&dir, Mirror::Huggingface, |pct| {
                    if pct % 10 == 0 {
                        eprintln!("{model:?} {pct}%");
                    }
                })
                .unwrap();
            assert!(model.ready(&dir));
        }
    }
}
