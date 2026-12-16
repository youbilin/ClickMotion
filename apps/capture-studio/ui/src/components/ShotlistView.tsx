import React, { useEffect, useState } from 'react';
import { ResolutionSelector } from './ResolutionSelector';
import type { CaptureResolution, LoadedShotlist, OpenedPackage } from '../types';
import {
  approveShot,
  openPackageByDir,
  openSelectorForRecording,
  rejectShot,
  revertShot,
  showShotGuideOverlay,
} from '../bridge';

interface ShotlistViewProps {
  loaded: LoadedShotlist;
  activePackage: OpenedPackage | null;
  onUpdateShotlist: (next: LoadedShotlist) => void;
  onOpenForPolish: (pkg: OpenedPackage, shotIndex: number, shotTotal: number) => void;
  onBackHome: () => void;
}

export const ShotlistView: React.FC<ShotlistViewProps> = ({
  loaded,
  activePackage,
  onUpdateShotlist,
  onOpenForPolish,
  onBackHome,
}) => {
  const { shotlist } = loaded;
  const firstPending = Math.max(
    0,
    shotlist.shots.findIndex((s) => s.status === 'pending'),
  );
  const [activeIdx, setActiveIdx] = useState(firstPending);
  const [mic, setMic] = useState(Boolean(shotlist.shots[firstPending]?.teleprompter));
  const [systemAudio, setSystemAudio] = useState(true);
  const [camera, setCamera] = useState(false);
  const [resolution, setResolution] = useState<CaptureResolution>('standard');
  const [notice, setNotice] = useState('');

  const currentShot = shotlist.shots[activeIdx] || shotlist.shots[0];
  const allRecorded = shotlist.shots.every((s) => s.status !== 'pending');

  useEffect(() => {
    if (!currentShot) return;
    showShotGuideOverlay({
      projectTitle: shotlist.projectTitle,
      shotIndex: activeIdx,
      shotTotal: shotlist.shots.length,
      shotId: currentShot.shotId,
      title: currentShot.title,
      appHint: currentShot.appHint,
      steps: currentShot.steps,
      expectedEndState: currentShot.expectedEndState,
      teleprompter: currentShot.teleprompter || '',
    }).catch(() => {});
  }, [activeIdx, currentShot, shotlist]);

  const handleStartShot = async () => {
    if (!currentShot) return;
    setNotice('');
    try {
      const result = await openSelectorForRecording({
        mode: currentShot.captureMode,
        resolution,
        mic,
        systemAudio,
        camera,
        shotId: currentShot.shotId,
      });
      if (!result?.ok) throw new Error(result?.message || '无法打开录屏选择器');
    } catch (err: any) {
      setNotice(err?.message || '无法打开录屏选择器');
    }
  };

  const handleApproveAndNext = async () => {
    if (!activePackage || !currentShot) return;
    setNotice('');
    try {
      const updated = await approveShot(
        loaded.filePath,
        currentShot.shotId,
        activePackage.packageDir,
      );
      onUpdateShotlist(updated);
      const nextPending = updated.shotlist.shots.findIndex((s) => s.status === 'pending');
      if (nextPending >= 0) {
        setActiveIdx(nextPending);
      } else {
        setNotice('全部镜头已就绪，可返回动画引擎合成终版成片。');
      }
    } catch (err: any) {
      setNotice(err?.message || '回填采录单失败');
    }
  };

  const handleRetake = async () => {
    if (activePackage && activePackage.packageDir !== currentShot?.cvcapPath) {
      await rejectShot(activePackage.packageDir);
    }
    await handleStartShot();
  };

  const handleRevertShot = async () => {
    if (!currentShot) return;
    setNotice('');
    try {
      const updated = await revertShot(loaded.filePath, currentShot.shotId);
      onUpdateShotlist(updated);
      setNotice(`已恢复镜头 ${currentShot.shotId} 的上一版本。`);
    } catch (err: any) {
      setNotice(err?.message || '恢复上一版本失败');
    }
  };

  const handleOpenRecordedTake = async () => {
    if (!currentShot?.cvcapPath) return;
    setNotice('');
    try {
      const baseDir = loaded.filePath.replace(/[\\/][^\\/]+$/, '');
      const rawPath = currentShot.cvcapPath;
      const isAbs = /^(?:[a-zA-Z]:[\\/]|\/)/.test(rawPath);
      const resolved = isAbs ? rawPath : `${baseDir}/${rawPath.replace(/^\.\//, '')}`;
      const pkg = await openPackageByDir(resolved);
      onOpenForPolish(pkg, activeIdx, shotlist.shots.length);
    } catch (err: any) {
      setNotice(err?.message || '无法打开已录素材');
    }
  };

  return (
    <div className="shotlist-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button type="button" className="btn-ghost" onClick={onBackHome}>
            ← 返回首页
          </button>
          <span className="project-name">{shotlist.projectTitle}</span>
          <span className="shotlist-badge tabular">
            镜头 {activeIdx + 1} / {shotlist.shots.length}
          </span>
        </div>
        <div className="topbar-right">
          {allRecorded && (
            <span style={{ color: 'var(--success)', fontSize: 13, fontWeight: 600 }}>
              全部镜头已就绪
            </span>
          )}
        </div>
      </header>

      <div className="shotlist-body">
        <aside className="shot-list-col">
          {shotlist.shots.map((shot, idx) => (
            <button
              key={shot.shotId}
              type="button"
              className={`shot-nav-item ${idx === activeIdx ? 'is-active' : ''}`}
              onClick={() => setActiveIdx(idx)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <span className="tabular">{shot.shotId}</span>
                <span style={{ color: shot.status === 'pending' ? 'var(--text-secondary)' : 'var(--success)' }}>
                  {shot.status === 'pending' ? '待录制' : '已录制'}
                </span>
              </div>
              <strong style={{ fontSize: 13 }}>{shot.title}</strong>
            </button>
          ))}
        </aside>

        {currentShot && (
          <main className="shot-stage-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 12, color: '#93c5fd', marginBottom: 4 }}>
                  目标软件：{currentShot.appHint} · 建议时长 {currentShot.durationTargetSec}s
                </div>
                <h2 style={{ margin: 0, fontSize: 18 }}>{currentShot.title}</h2>
              </div>
              <div className="device-pills">
                <ResolutionSelector value={resolution} onChange={setResolution} />
                <button
                  type="button"
                  className={`pill-toggle ${mic ? 'is-on' : ''}`}
                  onClick={() => setMic((v) => !v)}
                >
                  麦克风
                </button>
                <button
                  type="button"
                  className={`pill-toggle ${systemAudio ? 'is-on' : ''}`}
                  onClick={() => setSystemAudio((v) => !v)}
                >
                  系统音
                </button>
                <button type="button" className={camera ? 'pill-toggle is-on' : 'pill-toggle'}
                  aria-pressed={camera} onClick={() => setCamera(v => !v)}>摄像头</button>
              </div>
            </div>

            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                操作清单
              </div>
              <ol className="shot-steps">
                {currentShot.steps.slice(0, 4).map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </div>

            <div style={{ fontSize: 13, color: '#86efac' }}>
              完成标志：{currentShot.expectedEndState}
            </div>

            {currentShot.teleprompter && (
              <div className="shot-teleprompter">
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>
                  隐身提词（录屏不可见）
                </div>
                {currentShot.teleprompter}
              </div>
            )}

            <div className="action-row" style={{ marginTop: 8 }}>
              <button type="button" className="btn-primary" onClick={handleStartShot}>
                {activePackage || currentShot.status !== 'pending' ? '重录本镜' : '开始本镜'}
              </button>
              {!activePackage && currentShot.cvcapPath && (
                <button type="button" className="btn-secondary" onClick={handleOpenRecordedTake}>
                  查看已录素材
                </button>
              )}
              {currentShot.status !== 'pending' && (
                <button type="button" className="btn-secondary" onClick={handleRevertShot}>
                  恢复上一版
                </button>
              )}
              {activePackage && (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => onOpenForPolish(activePackage, activeIdx, shotlist.shots.length)}
                  >
                    进入工作台预览 / 微调
                  </button>
                  <button type="button" className="btn-secondary" onClick={handleRetake}>
                    放弃重录
                  </button>
                  <button type="button" className="btn-primary" onClick={handleApproveAndNext}>
                    通过并下一镜
                  </button>
                </>
              )}
            </div>
            {activePackage?.cameraFailed && <div role="status" className="speech-status is-error">摄像头录制失败，已保留录屏</div>}
            {activePackage?.reader.manifest.tracks.camera && <div className="speech-status">回填的素材包包含摄像头原片和完整背景。</div>}
            {notice && <div style={{ color: '#93c5fd', fontSize: 13 }}>{notice}</div>}
          </main>
        )}
      </div>
    </div>
  );
};
