import React, { useRef, useState } from 'react';
import { ResolutionSelector } from './ResolutionSelector';
import type { CaptureResolution, CaptureScope, OpenedPackage, RecentCaptureItem, LoadedShotlist } from '../types';
import {
  createBrowserDemoPackage,
  isTauriRuntime,
  openCvcapFromFileList,
  openPackageByDir,
  openSelectorForRecording,
  parseShotlistFromFile,
  pickCvcapFolder,
  pickShotlistFile,
} from '../bridge';

interface HomeViewProps {
  recent: RecentCaptureItem[];
  onOpenPackage: (pkg: OpenedPackage) => void;
  onOpenShotlist: (loaded: LoadedShotlist) => void;
  onRefreshRecent: () => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  recent,
  onOpenPackage,
  onOpenShotlist,
  onRefreshRecent,
}) => {
  const [scope, setScope] = useState<CaptureScope>('window');
  const [resolution, setResolution] = useState<CaptureResolution>('standard');
  const [mic, setMic] = useState(false);
  const [systemAudio, setSystemAudio] = useState(true);
  const [camera, setCamera] = useState(false);
  const [notice, setNotice] = useState('');
  const cvcapInputRef = useRef<HTMLInputElement>(null);
  const shotlistInputRef = useRef<HTMLInputElement>(null);

  const handleStartRecording = async () => {
    setNotice('');
    try {
      const result = await openSelectorForRecording({ mode: scope, mic, systemAudio, camera, resolution });
      if (!result?.ok) throw new Error(result?.message || '无法启动录制');
    } catch (err: any) {
      setNotice(err?.message || '无法启动录制');
    }
  };

  const handleImportCvcap = async () => {
    setNotice('');
    try {
      if (isTauriRuntime()) {
        const opened = await pickCvcapFolder();
        if (opened) onOpenPackage(opened);
      } else {
        cvcapInputRef.current?.click();
      }
    } catch (err: any) {
      setNotice(err?.message || '导入 .cvcap 失败');
    }
  };

  const handleImportShotlist = async () => {
    setNotice('');
    try {
      if (isTauriRuntime()) {
        const loaded = await pickShotlistFile();
        if (loaded) onOpenShotlist(loaded);
      } else {
        shotlistInputRef.current?.click();
      }
    } catch (err: any) {
      setNotice(err?.message || '导入采录单失败');
    }
  };

  const formatDuration = (ms: number) => `${Math.max(0.1, ms / 1000).toFixed(1)}s`;

  return (
    <div className="home-shell">
      <header className="home-header">
        <div className="home-title-group">
          <h1>ClickCapture</h1>
          <p>无损分层桌面录屏与极简后期工作台</p>
        </div>
        <div className="action-row">
          <button type="button" className="btn-secondary" onClick={handleImportCvcap}>
            导入 .cvcap
          </button>
          <button type="button" className="btn-secondary" onClick={handleImportShotlist}>
            接单 shotlist.json
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onOpenPackage(createBrowserDemoPackage())}
          >
            打开示例素材
          </button>
        </div>
      </header>

      <section className="capture-launcher">
        <div className="scope-grid">
          <button
            type="button"
            className={`scope-btn ${scope === 'window' ? 'is-active' : ''}`}
            onClick={() => setScope('window')}
          >
            <strong>锁定窗口</strong>
            <span>自动剔除系统鼠标与捕获边框</span>
          </button>
          <button
            type="button"
            className={`scope-btn ${scope === 'region' ? 'is-active' : ''}`}
            onClick={() => setScope('region')}
          >
            <strong>框选区域</strong>
            <span>自由拖拽划定精准录制范围</span>
          </button>
          <button
            type="button"
            className={`scope-btn ${scope === 'display' ? 'is-active' : ''}`}
            onClick={() => setScope('display')}
          >
            <strong>全屏</strong>
            <span>跨窗口切换与完整桌面演示</span>
          </button>
        </div>

        <div className="device-row">
          <div className="device-pills">
            <ResolutionSelector value={resolution} onChange={setResolution} />
            <button
              type="button"
              className={`pill-toggle ${mic ? 'is-on' : ''}`}
              onClick={() => setMic((v) => !v)}
            >
              麦克风：{mic ? '开' : '关'}
            </button>
            <button
              type="button"
              className={`pill-toggle ${systemAudio ? 'is-on' : ''}`}
              onClick={() => setSystemAudio((v) => !v)}
            >
              系统声音：{systemAudio ? '开' : '关'}
            </button>
            <button
              type="button"
              className={`pill-toggle ${camera ? 'is-on' : ''}`}
              aria-pressed={camera}
              onClick={() => setCamera((v) => !v)}
            >
              出镜摄像头：{camera ? '开' : '关'}
            </button>
          </div>
          <button type="button" className="btn-primary" onClick={handleStartRecording}>
            开始录制
          </button>
        </div>
        {notice && <div style={{ color: '#f59e0b', fontSize: 13 }}>{notice}</div>}
      </section>

      <section>
        <div className="section-header">
          <h2>最近录制</h2>
          <button type="button" className="btn-ghost" onClick={onRefreshRecent}>
            刷新
          </button>
        </div>
        {recent.length === 0 ? (
          <div
            style={{
              background: 'var(--bg-panel)',
              borderRadius: 12,
              padding: 24,
              color: 'var(--text-secondary)',
              border: '1px solid var(--hairline)',
            }}
          >
            暂无本地 .cvcap 录制包。点击上方「开始录制」、导入已有 .cvcap 文件夹，或点击「打开示例素材」体验无损润色工作台。
          </div>
        ) : (
          <div className="recent-grid">
            {recent.map((item) => (
              <button
                key={item.path}
                type="button"
                className="recent-card"
                onClick={async () => {
                  try {
                    const pkg = await openPackageByDir(item.path);
                    onOpenPackage(pkg);
                  } catch (err: any) {
                    setNotice(err?.message || '打开录制包失败');
                  }
                }}
              >
                <div className="recent-card-title">{item.title || item.id}</div>
                <div className="recent-card-meta tabular">
                  <span>{item.width}×{item.height}</span>
                  <span>{formatDuration(item.durationMs)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      <details className="home-notices">
        <summary>关于 ClickCapture 与第三方许可</summary>
        <p>Windows 安装版使用 FFmpeg 8.1.2（LGPL 2.1 或更高版本）。可替换安装目录 resources/bin 下的兼容动态库。</p>
        <p>完整许可、源码地址和校验值见安装目录下的 THIRD_PARTY_NOTICES.md 和 licenses 文件夹。</p>
      </details>

      <input
        ref={cvcapInputRef}
        type="file"
        hidden
        {...({ webkitdirectory: '', directory: '' } as any)}
        onChange={async (e) => {
          const files = e.target.files;
          if (!files || files.length === 0) return;
          try {
            const pkg = await openCvcapFromFileList(files);
            onOpenPackage(pkg);
          } catch (err: any) {
            setNotice(err?.message || '导入失败');
          }
        }}
      />
      <input
        ref={shotlistInputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          try {
            const loaded = await parseShotlistFromFile(file);
            onOpenShotlist(loaded);
          } catch (err: any) {
            setNotice(err?.message || '采录单解析失败');
          }
        }}
      />
    </div>
  );
};
