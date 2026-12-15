import React, { useState } from 'react';
import { exportGif, exportMp4, handoffCvcap, isTauriRuntime, revealPath } from '../bridge';

interface ExportModalProps {
  packageDir: string;
  hasCamera: boolean;
  isShotlistMode: boolean;
  onApproveShotlist?: () => Promise<void>;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  packageDir,
  hasCamera,
  isShotlistMode,
  onApproveShotlist,
  onClose,
}) => {
  const [resolution, setResolution] = useState<'1080p' | '4k'>('1080p');
  const [fps, setFps] = useState<30 | 60>(60);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const runAction = async (fn: () => Promise<string | null | void>) => {
    setBusy(true);
    setStatus('');
    try {
      const outPath = await fn();
      if (typeof outPath === 'string' && outPath) {
        setStatus(`导出成功：${outPath}`);
        await revealPath(outPath);
      }
    } catch (err: any) {
      setStatus(err?.message || '导出失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="导出">
      <div className="modal-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>导出成片或素材包</h2>
          <button type="button" className="btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="export-option">
          <div className="export-option-head">
            <strong>导出 MP4</strong>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !isTauriRuntime()}
              onClick={() => runAction(() => exportMp4(packageDir, resolution, fps))}
            >
              导出 MP4
            </button>
          </div>
          <div className="export-option-desc">
            根据当前背景、跟焦镜头、打码与声音配方一次性编码成片。
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`pill-toggle ${resolution === '1080p' ? 'is-on' : ''}`}
              onClick={() => setResolution('1080p')}
            >
              1080p
            </button>
            <button
              type="button"
              className={`pill-toggle ${resolution === '4k' ? 'is-on' : ''}`}
              onClick={() => setResolution('4k')}
            >
              4K
            </button>
            <button
              type="button"
              className={`pill-toggle ${fps === 30 ? 'is-on' : ''}`}
              onClick={() => setFps(30)}
            >
              30fps
            </button>
            <button
              type="button"
              className={`pill-toggle ${fps === 60 ? 'is-on' : ''}`}
              onClick={() => setFps(60)}
            >
              60fps
            </button>
          </div>
        </div>

        <div className="export-option">
          <div className="export-option-head">
            <strong>导出 GIF</strong>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !isTauriRuntime()}
              onClick={() => runAction(() => exportGif(packageDir))}
            >
              导出 GIF
            </button>
          </div>
          <div className="export-option-desc">轻量动图，适合贴入文档、Issue 与 README。</div>
        </div>

        <div className="export-option">
          <div className="export-option-head">
            <strong>{isShotlistMode ? '完成并回填采录单' : '保存 / 交回 .cvcap 素材包'}</strong>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  if (isShotlistMode && onApproveShotlist) {
                    await onApproveShotlist();
                    setStatus('已回填采录单并保存 .cvcap 素材包');
                    return null;
                  }
                  if (isTauriRuntime()) return handoffCvcap(packageDir);
                  setStatus('浏览器示例模式：edit.json 已保存在内存会话中');
                  return null;
                })
              }
            >
              {isShotlistMode ? '完成并回填' : '导出 .cvcap'}
            </button>
          </div>
          <div className="export-option-desc">
            {hasCamera ? '素材包包含摄像头原片和完整背景，即使已关闭出镜画面。只想分享成片时，请导出 MP4 或 GIF。'
              : '保留无损分层素材，供动画引擎挂载与二次运镜。'}
          </div>
        </div>

        {status && <div style={{ fontSize: 13, color: '#93c5fd' }}>{status}</div>}
      </div>
    </div>
  );
};
