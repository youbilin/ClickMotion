import React, { useState } from 'react';
import type { EditRecipe, ModelMirror, OpenedPackage, SpeechModel, ZoomEntry } from '../types';
import { toggleWord, wordCutState } from '../speech.js';
import { useSpeech, type EditChange } from './useSpeech';

export type InspectorTab = 'frame' | 'camera' | 'audio';

interface InspectorProps {
  recipe: EditRecipe;
  pkg: OpenedPackage;
  selectedZoomId: string | null;
  selectedRedactionId: string | null;
  redactionMode: boolean;
  pickingFocus: boolean;
  hasMicAudio: boolean;
  hasSystemAudio: boolean;
  onChangeRecipe: (next: EditChange) => void;
  onReclusterZooms: () => void;
  onTogglePickingFocus: () => void;
  onToggleRedactionMode: () => void;
  onDeleteSelectedZoom: () => void;
  onDeleteSelectedRedaction: () => void;
}

const BACKGROUND_PRESETS: Array<{ label: string; bg: EditRecipe['frame']['background'] }> = [
  { label: '深海蓝', bg: { type: 'gradient', from: '#161B26', to: '#0B0D12' } },
  { label: '石墨灰', bg: { type: 'gradient', from: '#242731', to: '#12141A' } },
  { label: '靛蓝紫', bg: { type: 'gradient', from: '#2E1A47', to: '#111827' } },
  { label: '墨绿青', bg: { type: 'gradient', from: '#12302B', to: '#0B1316' } },
  { label: '暖砂金', bg: { type: 'gradient', from: '#3B2B1E', to: '#151210' } },
  { label: '纯白哑光', bg: { type: 'solid', color: '#E5E7EB' } },
];

export const Inspector: React.FC<InspectorProps> = ({
  recipe,
  pkg,
  selectedZoomId,
  selectedRedactionId,
  redactionMode,
  pickingFocus,
  hasMicAudio,
  hasSystemAudio,
  onChangeRecipe,
  onReclusterZooms,
  onTogglePickingFocus,
  onToggleRedactionMode,
  onDeleteSelectedZoom,
  onDeleteSelectedRedaction,
}) => {
  const [tab, setTab] = useState<InspectorTab>('frame');
  const [wordCutMode, setWordCutMode] = useState(true);
  const speech = useSpeech(pkg, onChangeRecipe);
  const { busy, unavailable, notice, run } = speech;

  const selectedZoom: ZoomEntry | undefined = recipe.zooms.find((z) => z.id === selectedZoomId) || recipe.zooms[0];
  const autoZoomEnabled = recipe.zooms.length > 0;
  const pip = recipe.cameraPip;
  const updateCamera = (patch: NonNullable<EditRecipe['cameraPip']>) =>
    onChangeRecipe(current => ({ ...current, cameraPip: { ...current.cameraPip, ...patch } }));

  const isBgSelected = (bg: EditRecipe['frame']['background']) => {
    if (bg.type !== recipe.frame.background.type) return false;
    if (bg.type === 'solid' && recipe.frame.background.type === 'solid') {
      return bg.color.toLowerCase() === recipe.frame.background.color.toLowerCase();
    }
    if (bg.type === 'gradient' && recipe.frame.background.type === 'gradient') {
      return bg.from === recipe.frame.background.from && bg.to === recipe.frame.background.to;
    }
    return false;
  };

  return (
    <aside className="inspector" aria-label="属性面板">
      <div className="inspector-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'frame'} className={`tab-btn ${tab === 'frame' ? 'is-active' : ''}`} onClick={() => setTab('frame')}>
          画面
        </button>
        <button type="button" role="tab" aria-selected={tab === 'camera'} className={`tab-btn ${tab === 'camera' ? 'is-active' : ''}`} onClick={() => setTab('camera')}>
          镜头
        </button>
        <button type="button" role="tab" aria-selected={tab === 'audio'} className={`tab-btn ${tab === 'audio' ? 'is-active' : ''}`} onClick={() => setTab('audio')}>
          字幕与声音
        </button>
      </div>

      <div className="inspector-body">
        {tab === 'frame' && (
          <>
            {/* 1. 画幅比例 */}
            <div className="control-group" data-control-item="aspectRatio">
              <div className="control-label"><span>画幅比例</span></div>
              <div className="segmented">
                {(['16:9', '9:16', '1:1'] as const).map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    className={`seg-btn ${recipe.aspectRatio === ratio ? 'is-active' : ''}`}
                    onClick={() => onChangeRecipe({ ...recipe, aspectRatio: ratio })}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            {/* 2. 背景预设 + 自定义纯色 */}
            <div className="control-group" data-control-item="background">
              <div className="control-label"><span>背景底色</span></div>
              <div className="bg-swatches">
                {BACKGROUND_PRESETS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    title={p.label}
                    className={`swatch-btn ${isBgSelected(p.bg) ? 'is-active' : ''}`}
                    style={{
                      background: p.bg.type === 'solid'
                        ? p.bg.color
                        : `linear-gradient(135deg, ${p.bg.from}, ${p.bg.to})`,
                    }}
                    onClick={() => onChangeRecipe({ ...recipe, frame: { ...recipe.frame, background: p.bg } })}
                  />
                ))}
                <input
                  type="color"
                  aria-label="自定义纯色"
                  className="swatch-btn"
                  value={recipe.frame.background.type === 'solid' ? recipe.frame.background.color : '#161B26'}
                  onChange={(e) =>
                    onChangeRecipe({
                      ...recipe,
                      frame: { ...recipe.frame, background: { type: 'solid', color: e.target.value } },
                    })
                  }
                />
              </div>
            </div>

            {/* 3. 窗口圆角 */}
            <div className="control-group" data-control-item="radius">
              <div className="control-label">
                <span>窗口圆角</span>
                <span className="control-value tabular">{recipe.frame.radius}px</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={36}
                step={2}
                value={recipe.frame.radius}
                onChange={(e) =>
                  onChangeRecipe({ ...recipe, frame: { ...recipe.frame, radius: Number(e.target.value) } })
                }
              />
            </div>

            {/* 4. 留白边距 */}
            <div className="control-group" data-control-item="padding">
              <div className="control-label">
                <span>留白边距</span>
                <span className="control-value tabular">{recipe.frame.padding}px</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={120}
                step={4}
                value={recipe.frame.padding}
                onChange={(e) =>
                  onChangeRecipe({ ...recipe, frame: { ...recipe.frame, padding: Number(e.target.value) } })
                }
              />
            </div>

            {/* 5. 窗口阴影 */}
            <div className="control-group" data-control-item="shadow">
              <div className="control-label">
                <span>窗口阴影</span>
                <span className="control-value tabular">{Math.round(recipe.frame.shadow * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={1}
                step={0.05}
                value={recipe.frame.shadow}
                onChange={(e) =>
                  onChangeRecipe({ ...recipe, frame: { ...recipe.frame, shadow: Number(e.target.value) } })
                }
              />
            </div>

            {/* 6. 光标尺寸与静止自动隐藏 */}
            <div className="control-group" data-control-item="cursor">
              <div className="control-label">
                <span>光标尺寸与平滑</span>
                <span className="control-value tabular">{recipe.cursor.scale.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0.7}
                max={2.0}
                step={0.05}
                value={recipe.cursor.scale}
                onChange={(e) =>
                  onChangeRecipe({ ...recipe, cursor: { ...recipe.cursor, scale: Number(e.target.value) } })
                }
              />
              <input
                type="range"
                aria-label="光标平滑度"
                className="range-input"
                min={0}
                max={1}
                step={0.05}
                value={recipe.cursor.smoothing}
                onChange={(e) =>
                  onChangeRecipe({ ...recipe, cursor: { ...recipe.cursor, smoothing: Number(e.target.value) } })
                }
              />
              <div className="switch-row">
                <span>静止自动隐藏</span>
                <button
                  type="button"
                  className={`switch-btn ${recipe.cursor.hideWhenIdleMs > 0 ? 'is-on' : ''}`}
                  onClick={() =>
                    onChangeRecipe({
                      ...recipe,
                      cursor: { ...recipe.cursor, hideWhenIdleMs: recipe.cursor.hideWhenIdleMs > 0 ? 0 : 2200 },
                    })
                  }
                >
                  {recipe.cursor.hideWhenIdleMs > 0 ? '开' : '关'}
                </button>
              </div>
            </div>
          </>
        )}

        {tab === 'camera' && (
          <>
            {(pkg.reader.manifest.tracks.camera || pip?.enabled) && (
              <div className="control-group camera-settings" data-control-item="cameraPip">
                <label className="control-label">出镜画面
                  <select aria-label="出镜画面位置" value={pip?.enabled ? pip.corner ?? 'bottom-right' : 'off'}
                    onChange={e => {
                      const corner = e.target.value as NonNullable<typeof pip>['corner'] | 'off';
                      updateCamera(corner === 'off' ? { enabled: false } : { enabled: true, corner });
                    }}>
                    <option value="off">关闭</option>
                    <option value="top-left">左上角</option>
                    <option value="top-right">右上角</option>
                    <option value="bottom-left">左下角</option>
                    <option value="bottom-right">右下角</option>
                  </select>
                </label>
                {pip?.enabled && <>
                  <div className="segmented" aria-label="出镜画面大小">
                    {([['小', 0.12], ['中', 0.18], ['大', 0.26]] as const).map(([label, ratio]) => (
                      <button type="button" key={label} aria-pressed={(pip.sizeRatio ?? 0.18) === ratio}
                        className={(pip.sizeRatio ?? 0.18) === ratio ? 'seg-btn is-active' : 'seg-btn'}
                        onClick={() => updateCamera({ sizeRatio: ratio })}>{label}</button>
                    ))}
                  </div>
                  <label className="control-label">形状
                    <select aria-label="出镜画面形状" value={pip.radius == null ? 'circle' : pip.radius === 0 ? 'square' : 'rounded'}
                      onChange={e => updateCamera({ radius: e.target.value === 'circle' ? undefined : e.target.value === 'square' ? 0 : 24 })}>
                      <option value="circle">圆形</option>
                      <option value="rounded">圆角方形</option>
                      <option value="square">方形</option>
                    </select>
                  </label>
                </>}
              </div>
            )}
            {/* 7. 自动跟焦缩放 */}
            <div className="control-group" data-control-item="autoZoom">
              <div className="switch-row">
                <span>自动跟焦缩放</span>
                <button
                  type="button"
                  className={`switch-btn ${autoZoomEnabled ? 'is-on' : ''}`}
                  onClick={() => {
                    if (autoZoomEnabled) onChangeRecipe({ ...recipe, zooms: [] });
                    else onReclusterZooms();
                  }}
                >
                  {autoZoomEnabled ? '开' : '关'}
                </button>
              </div>
              <button type="button" className="btn-secondary" onClick={onReclusterZooms}>
                重新识别交互焦点
              </button>
            </div>

            {/* 8. 当前缩放点倍率与焦点拾取 */}
            <div className="control-group" data-control-item="zoomScale">
              <div className="control-label">
                <span>当前缩放倍率</span>
                <span className="control-value tabular">
                  {selectedZoom ? `${selectedZoom.scale.toFixed(2)}×` : '未选中'}
                </span>
              </div>
              <input
                type="range"
                className="range-input"
                min={1.1}
                max={2.5}
                step={0.05}
                disabled={!selectedZoom}
                value={selectedZoom?.scale || 1.65}
                onChange={(e) => {
                  if (!selectedZoom) return;
                  const scale = Number(e.target.value);
                  onChangeRecipe({
                    ...recipe,
                    zooms: recipe.zooms.map((z) => (z.id === selectedZoom.id ? { ...z, scale } : z)),
                  });
                }}
              />
              <button
                type="button"
                className={`btn-secondary ${pickingFocus ? 'btn-primary' : ''}`}
                disabled={!selectedZoom}
                onClick={onTogglePickingFocus}
              >
                {pickingFocus ? '请在画布点击目标焦点' : '在画布拾取焦点'}
              </button>
              {selectedZoom && <button type="button" className="btn-secondary" onClick={onDeleteSelectedZoom}>删除缩放点</button>}
            </div>

            {/* 9. 隐私打码模式 */}
            <div className="control-group" data-control-item="redaction">
              <div className="switch-row">
                <span>隐私打码模式</span>
                <button
                  type="button"
                  className={`switch-btn ${redactionMode ? 'is-on' : ''}`}
                  onClick={onToggleRedactionMode}
                >
                  {redactionMode ? '框选中' : '开启'}
                </button>
              </div>
              {recipe.redactions.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  已添加 {recipe.redactions.length} 处打码区域，点击画布框即可选中删除。
                </div>
              )}
              {selectedRedactionId && <button type="button" className="btn-secondary" onClick={onDeleteSelectedRedaction}>删除打码框</button>}
            </div>
          </>
        )}

        {tab === 'audio' && (
          <>
            {/* 11. 语音转字幕与点字删剪 */}
            <div className="control-group" data-control-item="transcript">
              <div className="speech-actions">
                <button type="button" className="btn-secondary" disabled={busy || !!unavailable} onClick={() => run('transcribe')}>
                  {recipe.captions.cues.length ? '重新转写字幕' : '一键语音转字幕'}
                </button>
                <button type="button" className="btn-secondary" disabled={busy || !!unavailable} onClick={() => run('trim')}>
                  自动去气口
                </button>
              </div>
              {!unavailable && (
                <details className="speech-settings">
                  <summary>{speech.model === 'paraformer' ? '中英混读' : '多语言'} · 停顿 ≥ {speech.threshold / 1000} 秒</summary>
                  <label>转写模型
                    <select value={speech.model} disabled={busy} onChange={e => speech.setModel(e.target.value as SpeechModel)}>
                      <option value="paraformer">Paraformer · 中英</option>
                      <option value="sensevoice">SenseVoice · 多语言</option>
                    </select>
                  </label>
                  <label>最短停顿
                    <select value={speech.threshold} disabled={busy} onChange={e => speech.setThreshold(Number(e.target.value))}>
                      {[400, 600, 1000, 1500, 2000].map(ms => <option key={ms} value={ms}>{ms / 1000} 秒</option>)}
                    </select>
                  </label>
                  <label>模型下载源
                    <select value={speech.mirror} disabled={busy} onChange={e => speech.setMirror(e.target.value as ModelMirror)}>
                      <option value="huggingface">Hugging Face</option>
                      <option value="china">国内镜像 · HF Mirror</option>
                    </select>
                  </label>
                  <p>首次转写下载约 {speech.model === 'paraformer' ? 246 : 242} MB。仅去气口约 2.3 MB，保留片头、片尾和停顿两侧各 0.1 秒。</p>
                </details>
              )}
              <div className={`speech-status ${notice.retry ? 'is-error' : ''}`} role="status">
                {unavailable || notice.message || `本地处理${hasMicAudio ? '麦克风' : '系统'}音轨，音频不会上传。首次使用需下载模型。`}
                {notice.percent != null && <>
                  <span className="tabular">{notice.percent}%</span>
                  <progress max={100} value={notice.percent} aria-label={notice.message} />
                </>}
                {notice.retry && <button type="button" className="btn-ghost" onClick={() => notice.retry && run(notice.retry)}>重试</button>}
              </div>
            </div>

            {/* 12. 可交互词级删剪列表 */}
            {recipe.captions.cues.length > 0 && (
              <div className="control-group" data-control-item="captionWords">
                <div className="control-label">
                  <span>点字删剪 · {recipe.captions.cues.length} 词</span>
                  <button type="button" aria-label="点字删剪模式" aria-pressed={wordCutMode}
                    className={`switch-btn ${wordCutMode ? 'is-on' : ''}`} onClick={() => setWordCutMode(v => !v)}>
                    {wordCutMode ? '开' : '关'}
                  </button>
                </div>
                <div className="transcript-words">
                  {recipe.captions.cues.map(cue => {
                    const state = wordCutState(recipe.cuts, cue);
                    return (
                      <button key={cue.id} type="button" aria-pressed={state !== 'active'}
                        disabled={!wordCutMode || state === 'covered'}
                        title={state === 'covered' ? '已被其他剪辑覆盖' : `${cue.startMs}–${cue.endMs} ms · ${state === 'cut' ? '恢复' : '跳过'}`}
                        className={`word-chip ${state !== 'active' ? 'is-cut' : ''}`}
                        onClick={() => onChangeRecipe(current => toggleWord(current, cue))}>
                        {cue.word}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 13. 字幕样式 3 选 1 */}
            <div className="control-group" data-control-item="captionStyle">
              <div className="control-label"><span>字幕样式</span></div>
              <div className="segmented">
                {([
                  { id: 'cinema-subtitle', label: '电影描边' },
                  { id: 'apple-glass', label: '磨砂玻璃' },
                  { id: 'minimal-outline', label: '高亮重点' },
                ] as const).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`seg-btn ${recipe.captions.style === s.id ? 'is-active' : ''}`}
                    onClick={() =>
                      onChangeRecipe({ ...recipe, captions: { ...recipe.captions, style: s.id } })
                    }
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 14. 麦克风音量（无音轨则自动隐藏） */}
            {hasMicAudio && (
              <div className="control-group" data-control-item="micVolume">
                <div className="control-label">
                  <span>麦克风音量</span>
                  <span className="control-value tabular">{Math.round(recipe.audio.micVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={recipe.audio.micVolume}
                  onChange={(e) =>
                    onChangeRecipe({
                      ...recipe,
                      audio: { ...recipe.audio, micVolume: Number(e.target.value) },
                    })
                  }
                />
              </div>
            )}

            {/* 15. 系统声音音量（无音轨则自动隐藏） */}
            {hasSystemAudio && (
              <div className="control-group" data-control-item="systemVolume">
                <div className="control-label">
                  <span>系统声音音量</span>
                  <span className="control-value tabular">{Math.round(recipe.audio.systemVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={recipe.audio.systemVolume}
                  onChange={(e) =>
                    onChangeRecipe({
                      ...recipe,
                      audio: { ...recipe.audio, systemVolume: Number(e.target.value) },
                    })
                  }
                />
              </div>
            )}

          </>
        )}
      </div>
    </aside>
  );
};
