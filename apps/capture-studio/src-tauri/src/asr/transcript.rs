use super::{audio, models::Model};
use cvcap::{CutEntry, EditRecipe};
use serde::Serialize;
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineRecognizerResult};
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    id: String,
    word: String,
    start_ms: u64,
    end_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Gap {
    start_ms: u64,
    end_ms: u64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    cues: Vec<Cue>,
    silences: Vec<Gap>,
    segment_count_without_timestamps: usize,
}

impl Transcript {
    fn add_gap(&mut self, previous: Option<u64>, start: u64, threshold: u64) {
        // Only trim between two speech segments. Preserve intros, outros and silent videos.
        if let Some(end) = previous {
            if start.saturating_sub(end) >= threshold {
                self.silences.push(Gap {
                    start_ms: end,
                    end_ms: start,
                });
            }
        }
    }

    pub fn trim(self, mut edit: EditRecipe) -> EditRecipe {
        edit.cuts.retain(|cut| cut.reason != "silence");
        for gap in self.silences {
            // Keep a little room for breaths and trailing consonants.
            edit.cuts.push(CutEntry {
                id: format!("silence_{}_{}", gap.start_ms, gap.end_ms),
                start_ms: gap.start_ms + 100,
                end_ms: gap.end_ms - 100,
                reason: "silence".into(),
            });
        }
        edit
    }

    fn add_caption(&mut self, start: u64, end: u64, result: OfflineRecognizerResult, model: Model) {
        let text = result.text.trim();
        if text.is_empty() || start >= end {
            return;
        }
        let ts = result.timestamps.as_deref().unwrap_or_default();
        let mut words: Vec<(u64, String)> = vec![];
        if !ts.is_empty()
            && ts.len() == result.tokens.len()
            && ts.iter().all(|s| s.is_finite() && *s >= 0.0)
            && ts.windows(2).all(|w| w[0] <= w[1])
        {
            let mut continues = false;
            for (token, &seconds) in result.tokens.iter().zip(ts) {
                let time = start.saturating_add((seconds * 1000.0).round() as u64);
                let raw = token.trim_start_matches('▁').trim();
                if raw.is_empty() || (raw.starts_with('<') && raw.ends_with('>')) {
                    continues = false;
                    continue;
                }
                let word = raw.trim_end_matches("@@");
                if word.is_empty() {
                    continue;
                }
                let append = match model {
                    Model::SenseVoice => {
                        !token.starts_with(['▁', ' '])
                            && ((word.is_ascii()
                                && words.last().is_some_and(|(_, w)| w.is_ascii()))
                                || word.chars().all(|c| "，。！？、：；".contains(c)))
                    }
                    _ => continues,
                };
                if let Some((_, last)) = words
                    .last_mut()
                    .filter(|(t, _)| append || time <= *t || time >= end)
                {
                    last.push_str(word);
                } else if time < end {
                    words.push((time, word.to_string()));
                }
                continues = raw.ends_with("@@");
            }
        }
        // Missing alignment must never produce made-up word cut points.
        if words.is_empty() {
            self.segment_count_without_timestamps += 1;
            words.push((start, text.to_string()));
        }
        let mut iter = words.into_iter().peekable();
        while let Some((start_ms, word)) = iter.next() {
            let end_ms = iter.peek().map_or(end, |(at, _)| *at);
            self.cues.push(Cue {
                id: format!("asr_{start_ms}_{end_ms}"),
                word,
                start_ms,
                end_ms,
            });
        }
    }
}

fn recognizer(dir: &Path, model: Model) -> Result<OfflineRecognizer, String> {
    let mut config = OfflineRecognizerConfig::default();
    let cfg = &mut config.model_config;
    cfg.num_threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(4)) as i32;
    cfg.provider = Some("cpu".into());
    match model {
        Model::Paraformer => cfg.paraformer.model = Some(model.path(dir, 1)),
        Model::SenseVoice => {
            cfg.sense_voice.model = Some(model.path(dir, 1));
            cfg.sense_voice.language = Some("auto".into());
            cfg.sense_voice.use_itn = true;
        }
        Model::Vad => return Err("请选择语音识别模型".into()),
    }
    cfg.tokens = Some(model.path(dir, 2));
    OfflineRecognizer::create(&config).ok_or_else(|| "无法加载语音识别模型".into())
}

pub fn analyze(
    dir: &Path,
    path: &Path,
    duration: u64,
    model: Model,
    threshold: u64,
    progress: impl FnMut(u8),
) -> Result<Transcript, String> {
    if threshold < 250 {
        return Err("静音门限至少为 250 毫秒".into());
    }
    if !model.ready(dir) {
        return Err("模型缺失或校验失败，请重新下载".into());
    }
    let engine = if model == Model::Vad {
        None
    } else {
        Some(recognizer(dir, model)?)
    };
    let mut output = Transcript::default();
    let mut previous = None;
    audio::speech(
        dir,
        path,
        duration,
        |start, end, samples| {
            output.add_gap(previous, start, threshold);
            let boundary = previous.unwrap_or(0).max(start);
            previous = Some(end.max(boundary));
            if let Some(engine) = &engine {
                if end > boundary {
                    let stream = engine.create_stream();
                    stream.accept_waveform(
                        audio::RATE,
                        &samples[((boundary - start) * 16) as usize..],
                    );
                    engine.decode(&stream);
                    let result = stream.get_result().ok_or("读取转写结果失败")?;
                    output.add_caption(boundary, end, result, model);
                }
            }
            Ok(())
        },
        progress,
    )?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internal_gaps_only_and_repeat_trim_preserves_manual_edits() {
        let mut edit = EditRecipe::default();
        edit.cuts.push(CutEntry {
            id: "custom".into(),
            start_ms: 0,
            end_ms: 400,
            reason: "transcript".into(),
        });
        for _ in 0..2 {
            let mut t = Transcript::default();
            t.add_gap(None, 1500, 600);
            t.add_gap(Some(1600), 2199, 600);
            t.add_gap(Some(3000), 3600, 600);
            edit = t.trim(edit);
            assert_eq!(edit.cuts.len(), 2);
            assert_eq!(edit.cuts[0].id, "custom");
            assert_eq!((edit.cuts[1].start_ms, edit.cuts[1].end_ms), (3100, 3500));
        }
    }

    #[test]
    fn merge_subwords_and_keep_unaligned_speech_as_one_segment() {
        let mut t = Transcript::default();
        let result: OfflineRecognizerResult = serde_json::from_value(serde_json::json!({
            "text":"看 video", "tokens":["看","vi@@","deo"], "timestamps":[0.1,0.4,0.5],
            "lang":"", "lang_probs":[]
        }))
        .unwrap();
        t.add_caption(1000, 1800, result.clone(), Model::Paraformer);
        assert_eq!(t.cues.len(), 2);
        assert_eq!(t.cues[0].start_ms, 1100);
        assert_eq!(t.cues[0].end_ms, 1400);
        assert_eq!(t.cues[1].word, "video");
        t.add_caption(
            2500,
            3500,
            OfflineRecognizerResult {
                timestamps: None,
                ..result
            },
            Model::Paraformer,
        );
        assert_eq!(t.cues[2].word, "看 video");
        assert_eq!(t.segment_count_without_timestamps, 1);
    }

    #[test]
    #[ignore = "requires cached models and CLICKCAPTURE_ASR_WAV (60 s speech with gaps)"]
    fn real_asr_60s() {
        let dir = super::super::models::directory().unwrap();
        let wav = std::path::PathBuf::from(std::env::var_os("CLICKCAPTURE_ASR_WAV").unwrap());
        assert_eq!(wav.metadata().unwrap().len(), 44 + 60000 * 192);
        for model in [Model::Paraformer, Model::SenseVoice, Model::Vad] {
            let start = std::time::Instant::now();
            let output = analyze(&dir, &wav, 60000, model, 600, |_| {}).unwrap();
            eprintln!(
                "{model:?} {:?}, {} gaps, {} cues, {} unaligned",
                start.elapsed(),
                output.silences.len(),
                output.cues.len(),
                output.segment_count_without_timestamps
            );
            assert!(!output.silences.is_empty());
            if model != Model::Vad {
                eprintln!(
                    "{:?}",
                    output
                        .cues
                        .iter()
                        .take(30)
                        .map(|c| &c.word)
                        .collect::<Vec<_>>()
                );
                assert!(output.cues.len() > 10);
                assert!(output
                    .cues
                    .iter()
                    .all(|c| c.start_ms < c.end_ms && c.end_ms <= 60000));
                assert!(output.cues.windows(2).all(|p| p[0].end_ms <= p[1].start_ms));
            }
        }
    }
}
