import { useEffect, useState } from 'react';
import { api } from '../api';
import { studio, useStore } from '../state';
import { Icon } from '../components/Icon';
import type { DeliveredQaReport, ScriptAuditReport } from '../types';

export function QaReview() {
  const project = useStore((state) => state.project)!;
  const jobs = useStore((state) => state.jobs);
  const [pixelQa, setPixelQa] = useState<DeliveredQaReport | null>(null);
  const [audioQa, setAudioQa] = useState<any>(null);
  const [scriptQa, setScriptQa] = useState<ScriptAuditReport | null>(null);
  const [loading, setLoading] = useState<Record<string, boolean>>({});

  const openNotes = (project.reviewNotes || []).filter((n) => n.status !== 'resolved');
  const latestQaJob = jobs.filter((j) => j.projectId === project.projectId && j.kind === 'delivered_qa').at(-1);
  const qaRunning = latestQaJob?.status === 'running' || latestQaJob?.status === 'queued';

  const loadExisting = async () => {
    setLoading((s) => ({ ...s, init: true }));
    try {
      const [px, sc] = await Promise.all([
        api.deliveredQa(project.projectId, false).catch(() => null),
        api.scriptAudit(project.projectId).catch(() => null),
      ]);
      if (px) setPixelQa(px);
      if (sc) setScriptQa(sc);
    } finally {
      setLoading((s) => ({ ...s, init: false }));
    }
  };

  useEffect(() => { loadExisting(); }, [project.projectId, project.revision]);
  useEffect(() => { if (latestQaJob?.status === 'complete') loadExisting(); }, [latestQaJob?.id, latestQaJob?.status]);

  const runPixelQaNow = async () => {
    setLoading((s) => ({ ...s, pixel: true }));
    try {
      const res = await api.deliveredQa(project.projectId, true);
      setPixelQa(res);
    } catch (error) {
      studio.error(error);
    } finally {
      setLoading((s) => ({ ...s, pixel: false }));
    }
  };

  const runAudioQaNow = async () => {
    setLoading((s) => ({ ...s, audio: true }));
    try {
      const res = await api.auditAudio(project.projectId);
      setAudioQa(res);
    } catch (error) {
      studio.error(error);
    } finally {
      setLoading((s) => ({ ...s, audio: false }));
    }
  };

  const copyPrompt = async () => {
    const res = await api.reviewPrompt(project.projectId);
    await navigator.clipboard.writeText(res.prompt);
    studio.set({ notice: `已复制 ${res.openCount} 条待改批注派单指令` });
  };

  const summary = pixelQa?.criticPack?.summary || pixelQa?.report?.summary || null;
  const dynamics = audioQa?.metrics?.dynamics || null;

  return (
    <main className="qa-workspace">
      <header className="qa-header">
        <div>
          <h2>V12 成片质检与人机审片工作台</h2>
          <p className="muted">统一检查真像素接触表（0–3s Hook 与 360px 移动端）、100ms 音频呼吸动力学、脚本防漂移与待改批注。</p>
        </div>
        <div className="parallel-actions" style={{ marginTop: 0 }}>
          <button type="button" className="secondary" disabled={loading.pixel || qaRunning} onClick={runPixelQaNow}>
            <Icon name="zoom" size={14}/>{loading.pixel || qaRunning ? '正在扫描像素…' : '运行真像素验收'}
          </button>
          <button type="button" className="secondary" disabled={loading.audio} onClick={runAudioQaNow}>
            <Icon name="volume" size={14}/>{loading.audio ? '正在分析频谱…' : '运行 100ms 音频体检'}
          </button>
          <button type="button" className="primary" onClick={() => copyPrompt().catch(studio.error)}>
            <Icon name="copy" size={14}/>复制 Agent 派单指令 ({openNotes.length})
          </button>
        </div>
      </header>

      <div className="qa-grid">
        <section className="qa-card qa-span-2">
          <div className="qa-card-head">
            <strong>1. 真像素成片验收 (Delivered Pixel QA)</strong>
            <span className={`v12-pill ${summary?.ok ? 'ok' : summary ? 'fail' : ''}`}>
              {summary ? (summary.ok ? '像素扫描通过' : '发现视觉告警') : pixelQa?.videoSrc ? `待扫描 (${pixelQa.videoSrc})` : '请先导出 MP4'}
            </span>
          </div>
          {summary ? (
            <div className="qa-metrics-row">
              <span>首帧黑屏/空白: <b>{summary.blankFrame0 ? '异常' : '正常'}</b></span>
              <span>黑帧数: <b>{summary.blackFrames ?? 0}</b></span>
              <span>单帧闪烁: <b>{summary.flashFrames ?? 0}</b></span>
              <span>非预期冻结: <b>{summary.unplannedFreezes ?? 0}</b></span>
            </div>
          ) : null}
          <div className="qa-sheets">
            <div className="qa-sheet-box">
              <small>0–3s 信息流 Hook Readability (`hook_sheet.png`)</small>
              {pixelQa?.hookSheetDataUrl ? <img className="qa-sheet-img" src={pixelQa.hookSheetDataUrl} alt="Hook 0-3s Sheet"/> : <div className="qa-empty">暂无 Hook 接触表，点击上方「运行真像素验收」生成。</div>}
            </div>
            <div className="qa-sheet-box">
              <small>360px 手机端窄屏可读性 (`phone_360_sheet.png`)</small>
              {pixelQa?.phone360SheetDataUrl ? <img className="qa-sheet-img" src={pixelQa.phone360SheetDataUrl} alt="Mobile 360px Sheet"/> : <div className="qa-empty">暂无 360px 预览条，点击上方「运行真像素验收」生成。</div>}
            </div>
          </div>
        </section>

        <section className="qa-card">
          <div className="qa-card-head">
            <strong>2. 100ms 音频呼吸与响度体检</strong>
            <span className={`v12-pill ${audioQa ? (audioQa.ok ? 'ok' : 'fail') : ''}`}>
              {audioQa ? (audioQa.ok ? '达标' : '需调整') : '未检测'}
            </span>
          </div>
          {audioQa ? <>
            <div className="qa-metrics-row">
              <span>响度: <b>{audioQa.integratedLufs?.toFixed?.(1) ?? audioQa.integratedLufs} LUFS</b></span>
              <span>真峰值: <b>{audioQa.truePeakDbtp?.toFixed?.(1) ?? audioQa.truePeakDbtp} dBTP</b></span>
              <span>人声信噪比: <b>{audioQa.voiceToBgmSnrDb ?? '—'} dB</b></span>
              {dynamics ? <span>动态范围: <b>{dynamics.dynamicSpreadDb} dB</b></span> : null}
              {dynamics ? <span>高潮前呼吸留白: <b>{dynamics.hasPreHeroBreath ? '有' : '无'}</b></span> : null}
            </div>
            {audioQa.warnings?.map((w: any, i: number) => <p key={i} className="muted">⚠ {typeof w === 'string' ? w : w.message}</p>)}
            {audioQa.errors?.map((e: any, i: number) => <p key={i} className="error-text">• {typeof e === 'string' ? e : e.message}</p>)}
            {audioQa.spectrogramDataUrl ? <img className="qa-sheet-img" style={{ marginTop: 10 }} src={audioQa.spectrogramDataUrl} alt="Audio Spectrogram"/> : null}
          </> : <div className="qa-empty">点击「运行 100ms 音频体检」查看响度、人声闪避与频谱图。</div>}
        </section>

        <section className="qa-card">
          <div className="qa-card-head">
            <strong>3. 脚本反漂移审计 & 待处理批注</strong>
            <span className={`v12-pill ${scriptQa?.ok ? 'ok' : scriptQa ? 'fail' : ''}`}>
              {scriptQa ? (scriptQa.ok ? '0 阻断项' : `${scriptQa.errors.length} 阻断项`) : '检查中'}
            </span>
          </div>
          {scriptQa ? <div className="qa-metrics-row">
            <span>分镜数: <b>{scriptQa.metrics?.totalBlocks ?? 0}</b></span>
            <span>平均语速: <b>{(scriptQa.metrics?.avgCharsPerSec ?? 0).toFixed(1)} 字/秒</b></span>
            <span>最长单句: <b>{scriptQa.metrics?.maxClauseChars ?? 0} 字</b></span>
          </div> : null}
          {scriptQa?.errors?.map((e, i) => <p key={i} className="error-text">• {e}</p>)}
          {scriptQa?.warnings?.slice(0, 4).map((w, i) => <p key={i} className="muted">⚠ {w}</p>)}
          <div className="nav-divider"/>
          <div className="qa-card-head">
            <strong>待解决画面批注 ({openNotes.length})</strong>
            <button type="button" className="text-button" onClick={() => studio.set({ view: 'editor', tab: 'review' })}>前往批注面板</button>
          </div>
          {openNotes.length ? openNotes.slice(0, 5).map((n) => (
            <div key={n.id} className="qa-note-row">
              <span>{n.sceneId || '全局'} @ {(n.timeMs / 1000).toFixed(1)}s</span>
              <p>{n.text}</p>
            </div>
          )) : <p className="muted">当前无待解决批注。</p>}
        </section>
      </div>
    </main>
  );
}
