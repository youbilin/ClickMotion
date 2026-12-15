//! Offline PP-HumanSeg for a decoded camera track. No inference on the recording thread.
use crate::gpu::pip::SIDE;
use crate::model_store::{self, directory, Asset, Mirror};
use ort::{session::Session, value::TensorRef};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter};

const MODEL: Asset = Asset {
    source: "opencv/human_segmentation_pphumanseg/resolve/e876e63603f6c65c1a22576bfd5fc7c07ecf9eb9/human_segmentation_pphumanseg_2023mar.onnx",
    local: "pphumanseg-2023mar.onnx",
    size: 6163938,
    sha256: "552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24",
};
const N: usize = 192;
const PLANE: usize = N * N;
const W: usize = SIDE as usize;
static DOWNLOAD: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn capture_portrait_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        Ok(json!({
            "modelReady": MODEL.valid(&directory()?),
            "downloading": DOWNLOAD.try_lock().is_err(),
            "sizeBytes": MODEL.size
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn capture_download_portrait_model(app: AppHandle, mirror: Mirror) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = DOWNLOAD.try_lock().map_err(|_| "人像模型正在下载")?;
        model_store::download(&[MODEL], &directory()?, mirror, |percent| {
            let _ = app.emit(
                "clickcapture://portrait-progress",
                json!({"percent":percent}),
            );
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn init_runtime() -> Result<(), String> {
    static INIT: OnceLock<Result<(), String>> = OnceLock::new();
    INIT.get_or_init(|| {
        let dll = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("onnxruntime.dll");
        ort::init_from(dll).map_err(|e| e.to_string())?.commit();
        Ok(())
    })
    .clone()
}

// Pixel-center mapping shared by RGB downsampling and mask upsampling.
fn axis(src: usize, dst: usize) -> Vec<(usize, usize, f32)> {
    (0..dst)
        .map(|d| {
            let p = ((d as f32 + 0.5) * src as f32 / dst as f32 - 0.5).clamp(0., (src - 1) as f32);
            (p as usize, (p as usize + 1).min(src - 1), p.fract())
        })
        .collect()
}

fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn preprocess(rgba: &[u8], input: &mut [f32]) {
    let map = axis(W, N);
    for (y, &(top, bottom, fy)) in map.iter().enumerate() {
        for (x, &(left, right, fx)) in map.iter().enumerate() {
            for channel in 0..3 {
                let row = |r| {
                    let at = |col| rgba[(r * W + col) * 4 + channel] as f32;
                    mix(at(left), at(right), fx)
                };
                input[channel * PLANE + y * N + x] = mix(row(top), row(bottom), fy) / 127.5 - 1.;
            }
        }
    }
}

// Smooth only small prediction changes on adjacent frames. A hard cut or a
// clearly moving silhouette must not inherit an opaque trail from the past.
fn refine(
    scores: &[f32],
    history: &mut [f32],
    adjacent: bool,
    blurred: &mut [f32],
) -> Result<(), String> {
    if scores.len() != PLANE
        || scores
            .iter()
            .any(|v| !v.is_finite() || !(-0.001..=1.001).contains(v))
    {
        return Err("人像模型输出异常".into());
    }
    for (&p, old) in scores.iter().zip(history.iter_mut()) {
        let weight = if adjacent {
            (0.4 - (p - *old).abs()).max(0.)
        } else {
            0.
        };
        *old = mix(p, *old, weight);
    }
    // A 3x3 binomial filter at mask resolution, followed by a smooth transition.
    for y in 0..N {
        for x in 0..N {
            let row = |r: usize| {
                let a = &history[r * N..(r + 1) * N];
                a[x.saturating_sub(1)] + 2. * a[x] + a[(x + 1).min(N - 1)]
            };
            let v = (row(y.saturating_sub(1)) + 2. * row(y) + row((y + 1).min(N - 1))) / 16.;
            let t = ((v - 0.2) / 0.6).clamp(0., 1.);
            blurred[y * N + x] = t * t * (3. - 2. * t);
        }
    }
    Ok(())
}

// Premultiply before the GPU's linear sampler sees the texture. Fully
// transparent texels never carry the original background into the compositor.
fn matte(rgba: &[u8], mask: &[f32], output: &mut [u8]) {
    let map = axis(N, W);
    for (y, &(top, bottom, fy)) in map.iter().enumerate() {
        for (x, &(left, right, fx)) in map.iter().enumerate() {
            let row = |r: usize| mix(mask[r * N + left], mask[r * N + right], fx);
            let alpha = (mix(row(top), row(bottom), fy) * 255.).round() as u16;
            let i = (y * W + x) * 4;
            for c in i..i + 3 {
                output[c] = ((rgba[c] as u16 * alpha + 127) / 255) as u8;
            }
            output[i + 3] = alpha as u8;
        }
    }
}

pub struct Portrait {
    session: Session,
    input: Vec<f32>,
    history: Vec<f32>,
    filtered: Vec<f32>,
    last: Option<u64>,
    pixels: Vec<u8>,
}

impl Portrait {
    pub fn open() -> Result<Self, String> {
        #[cfg(test)]
        if let Some(path) = std::env::var_os("CLICKCAPTURE_TEST_MODELS") {
            return Self::from_dir(Path::new(&path));
        }
        Self::from_dir(&directory()?)
    }

    fn from_dir(dir: &Path) -> Result<Self, String> {
        // Hash the exact bytes passed to ORT, even if the cache is replaced concurrently.
        let model = MODEL.verified_bytes(dir)?;
        init_runtime()?;
        let session = Session::builder()
            .map_err(|e| e.to_string())?
            .with_intra_threads(2)
            .map_err(|e| e.to_string())?
            .commit_from_memory(&model)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            session,
            input: vec![0.; 3 * PLANE],
            history: vec![0.; PLANE],
            filtered: vec![0.; PLANE],
            last: None,
            pixels: vec![0; W * W * 4],
        })
    }

    pub fn reset(&mut self) {
        self.last = None;
    }

    pub fn frame(&mut self, index: u64, rgba: &[u8]) -> Result<&[u8], String> {
        if rgba.len() != W * W * 4 {
            return Err("摄像头图像尺寸不匹配".into());
        }
        if self.last != Some(index) {
            let adjacent = self
                .last
                .take()
                .is_some_and(|prev| prev.checked_add(1) == Some(index));
            preprocess(rgba, &mut self.input);
            let tensor = TensorRef::from_array_view(([1usize, 3, N, N], self.input.as_slice()))
                .map_err(|e| e.to_string())?;
            let outputs = self
                .session
                .run(ort::inputs![tensor])
                .map_err(|e| e.to_string())?;
            if outputs.len() != 1 {
                return Err("人像模型输出数量异常".into());
            }
            let (shape, values) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?;
            if &shape[..] != [1, 2, N as i64, N as i64] || values.len() != PLANE * 2 {
                return Err("人像模型输出尺寸异常".into());
            }
            refine(
                &values[PLANE..],
                &mut self.history,
                adjacent,
                &mut self.filtered,
            )?;
            matte(rgba, &self.filtered, &mut self.pixels);
            self.last = Some(index);
        }
        Ok(&self.pixels)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portrait_input_is_rgb_planar_and_inference_is_local() {
        let dir = tempfile::tempdir().unwrap();
        assert!(Portrait::from_dir(dir.path()).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        std::fs::write(dir.path().join(MODEL.local), vec![0; MODEL.size as usize]).unwrap();
        assert!(Portrait::from_dir(dir.path()).is_err());
        let mut input = vec![0.; PLANE * 3];
        preprocess(&[255, 0, 127, 255].repeat(W * W), &mut input);
        assert!(input[..PLANE].iter().all(|v| *v == 1.));
        assert!(input[PLANE..2 * PLANE].iter().all(|v| *v == -1.));
        assert!(input[2 * PLANE..].iter().all(|v| v.abs() < 0.004));
    }

    #[test]
    fn portrait_feather_blends_edges_without_ghosting_across_cuts() {
        let mut scores: Vec<f32> = (0..PLANE).map(|i| (i % N >= N / 2) as u8 as f32).collect();
        let mut history = vec![0.; PLANE];
        let mut mask = vec![0.; PLANE];
        refine(&scores, &mut history, false, &mut mask).unwrap();
        let mut result = vec![0; W * W * 4];
        matte(&[255, 80, 0, 255].repeat(W * W), &mask, &mut result);
        assert_eq!(&result[..4], &[0; 4]);
        assert_eq!(&result[W * 4 - 4..W * 4], &[255, 80, 0, 255]);
        let row = &result[..W * 4];
        assert!(row
            .chunks_exact(4)
            .any(|p| (1..255).contains(&p[3]) && p[0] == p[3]));
        assert!(row.chunks_exact(4).map(|p| p[3]).is_sorted());
        scores.fill(0.5);
        refine(&scores, &mut history, false, &mut mask).unwrap();
        scores.fill(0.6);
        refine(&scores, &mut history, true, &mut mask).unwrap();
        assert!(history[0] > 0.5 && history[0] < 0.6);
        refine(&scores, &mut history, false, &mut mask).unwrap();
        assert_eq!(history[0], 0.6);
        scores.fill(0.);
        refine(&scores, &mut history, true, &mut mask).unwrap();
        assert!(mask.iter().all(|&x| x == 0.));
        for value in [f32::NAN, f32::INFINITY, -0.2, 2.] {
            scores[0] = value;
            assert!(refine(&scores, &mut history, true, &mut mask).is_err());
        }
    }

    #[test]
    #[ignore = "needs pinned PP-HumanSeg model and scikit-image astronaut.png"]
    fn portrait_onnx_reference() {
        let dir = std::path::PathBuf::from(std::env::var_os("CLICKCAPTURE_TEST_MODELS").unwrap());
        let rgba = image::open(dir.join("astronaut.png")).unwrap().into_rgba8();
        let mut segmenter = Portrait::from_dir(&dir).unwrap();
        let first = segmenter.frame(0, &rgba).unwrap().to_vec();
        let alpha = |x: usize, y: usize| first[(y * W + x) * 4 + 3];
        let opaque = first.chunks_exact(4).filter(|p| p[3] == 255).count();
        let clear = first.chunks_exact(4).filter(|p| p[3] == 0).count();
        eprintln!(
            "foreground={opaque}, background={clear}, feather={}",
            W * W - opaque - clear
        );
        assert!(opaque > W * W / 8 && clear > W * W / 8 && opaque + clear < W * W);
        assert_eq!(alpha(225, 110), 255);
        assert_eq!(alpha(480, 32), 0);
        assert_eq!(segmenter.frame(0, &rgba).unwrap(), first);
        let mut times = Vec::new();
        for i in 1..=60 {
            let start = std::time::Instant::now();
            segmenter.frame(i, &rgba).unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.);
        }
        times.sort_by(f64::total_cmp);
        eprintln!(
            "portrait 512x512 CPU, 60 frames, mean={:.2}ms p95={:.2}ms",
            times.iter().sum::<f64>() / 60.,
            times[56]
        );
        assert_eq!(segmenter.frame(0, &rgba).unwrap(), first);
    }
}
