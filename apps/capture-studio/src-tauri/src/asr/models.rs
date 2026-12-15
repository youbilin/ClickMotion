use crate::model_store::{self, Asset};
pub use crate::model_store::{directory, Mirror};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    #[default]
    Paraformer,
    SenseVoice,
    Vad,
}

const VAD: Asset = Asset {
    source: "csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad_v5.onnx",
    local: "silero_vad_v5.onnx",
    size: 2313101,
    sha256: "6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396",
};

const PARA: [Asset; 3] = [
    VAD,
    Asset {
        source: "csukuangfj/sherpa-onnx-paraformer-zh-2023-09-14/resolve/def027084691107096b5ebba69785756d63de6c5/model.int8.onnx",
        local: "paraformer.int8.onnx",
        size: 243371218,
        sha256: "f36a0433bcf096bd6d6f11b80a3ac8bed110bdca632fe0d731df8d1a84475945",
    },
    Asset {
        source: "csukuangfj/sherpa-onnx-paraformer-zh-2023-09-14/resolve/def027084691107096b5ebba69785756d63de6c5/tokens.txt",
        local: "paraformer.tokens.txt",
        size: 75756,
        sha256: "59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6",
    },
];
const SENSE: [Asset; 3] = [
    VAD,
    Asset {
        source: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
        local: "sensevoice.int8.onnx",
        size: 239233841,
        sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    },
    Asset {
        source: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
        local: "sensevoice.tokens.txt",
        size: 315894,
        sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    },
];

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
        progress: impl FnMut(u8),
    ) -> Result<(), String> {
        model_store::download(self.assets(), dir, mirror, progress)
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
