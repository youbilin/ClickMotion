import { useEffect, useRef, useState } from 'react';
import { autoTrimSilences, downloadModel, isTauriRuntime, listenToSpeech, modelStatus, transcribeAudio } from '../bridge';
import { applyPauses, applyTranscript } from '../speech.js';
import type { EditRecipe, ModelMirror, OpenedPackage, SpeechModel } from '../types';

type Operation = 'transcribe' | 'trim';
type Notice = { message: string; percent?: number; retry?: Operation };
export type EditChange = EditRecipe | ((current: EditRecipe) => EditRecipe);

export function useSpeech(pkg: OpenedPackage, commit: (change: EditChange) => void) {
  const [model, setModel] = useState<SpeechModel>('paraformer');
  const [mirror, setMirror] = useState<ModelMirror>('huggingface');
  const [threshold, setThreshold] = useState(600);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>({ message: '' });
  const job = useRef<symbol | null>(null);
  const media = pkg.reader.getMediaPaths();
  const unavailable = !isTauriRuntime() || !pkg.baseUrl
    ? '请在 ClickCapture 桌面端打开录制包来使用本地转写。'
    : !media.micAudio && !media.systemAudio ? '此录制包没有可识别的音轨。' : '';

  useEffect(() => {
    setBusy(false);
    setNotice({ message: '' });
    return () => { job.current = null; };
  }, [pkg]);

  const run = async (op: Operation) => {
    if (job.current || unavailable) return;
    const id = Symbol();
    job.current = id;
    const active = () => job.current === id;
    const modelId = op === 'trim' ? 'vad' : model;
    const action = op === 'trim' ? '正在检测停顿' : '正在本地转写';
    let unlisten: (() => void) | undefined;
    setBusy(true);
    setNotice({ message: '正在校验本地模型…' });
    try {
      unlisten = await listenToSpeech((p) => {
        if (!active() || p.modelId !== modelId || (p.pkgPath && p.pkgPath !== pkg.packageDir)) return;
        setNotice({ message: p.stage === 'download' ? '正在下载模型' : action, percent: p.percent });
      });
      if (!active()) return;
      const status = await modelStatus(modelId);
      if (!active()) return;
      if (!status.modelReady) {
        setNotice({ message: '正在下载模型', percent: 0 });
        await downloadModel(modelId, mirror);
        if (!active()) return;
      }
      setNotice({ message: action, percent: 0 });
      if (op === 'trim') {
        const { cuts } = await autoTrimSilences(pkg.packageDir, threshold);
        if (!active()) return;
        const gaps = cuts.filter(c => c.reason === 'silence');
        const seconds = gaps.reduce((total, c) => total + c.endMs - c.startMs, 0) / 1000;
        commit(current => applyPauses(current, gaps));
        setNotice({ message: gaps.length
          ? `已跳过 ${gaps.length} 处停顿，共 ${seconds.toFixed(1)} 秒`
          : '没有符合条件的停顿，已保留全部语音。' });
      } else {
        const result = await transcribeAudio(pkg.packageDir, model);
        if (!active()) return;
        commit(current => applyTranscript(current, result.cues));
        const fallback = result.segmentCountWithoutTimestamps;
        setNotice({ message: result.cues.length
          ? `已生成 ${result.cues.length} 个字幕词条${fallback ? `，其中 ${fallback} 段仅支持整段剪辑` : ''}`
          : '未识别到语音，已保留原有字幕。' });
      }
    } catch (error) {
      if (active()) setNotice({ message: error instanceof Error ? error.message : String(error), retry: op });
    } finally {
      unlisten?.();
      if (active()) {
        job.current = null;
        setBusy(false);
      }
    }
  };
  return { busy, unavailable, notice, model, setModel, mirror, setMirror, threshold, setThreshold, run };
}
