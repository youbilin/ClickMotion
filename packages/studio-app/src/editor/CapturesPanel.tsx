import { useEffect, useState, type MouseEvent } from 'react';
import { studio, useStore } from '../state';
import { AssetImage } from '../components/Asset';
import { Icon } from '../components/Icon';
import type { CaptureInteraction, WebCapture } from '../types';

export function CapturesPanel({ preferredCaptureId }: { preferredCaptureId?: string } = {}) {
  const project = useStore((state) => state.project)!;
  const busy = useStore((state) => state.busy);
  const captures = (project.captures || []) as WebCapture[];
  const hasCaptureSteps = project.tracks.visual.some((s) => s.type === 'capture-step');

  const [selectedId, setSelectedId] = useState(preferredCaptureId || captures[0]?.id || '');
  const [selectedInteractionId, setSelectedInteractionId] = useState('');
  const [showAfter, setShowAfter] = useState(false);

  useEffect(() => {
    if (preferredCaptureId && captures.some((c) => c.id === preferredCaptureId)) {
      setSelectedId(preferredCaptureId);
    } else if (!captures.some((c) => c.id === selectedId)) {
      setSelectedId(captures[0]?.id || '');
    }
  }, [preferredCaptureId, captures.length, selectedId]);

  const activeCap = captures.find((c) => c.id === selectedId) || captures[0] || null;
  const interactions = (activeCap?.interactions || []) as CaptureInteraction[];

  useEffect(() => {
    if (!interactions.some((i) => i.id === selectedInteractionId)) {
      setSelectedInteractionId(interactions[0]?.id || '');
    }
  }, [activeCap?.id, interactions.length, selectedInteractionId]);

  const activeInteraction = interactions.find((i) => i.id === selectedInteractionId) || interactions[0] || null;
  const afterSrc = (showAfter && (activeInteraction?.afterSrc || activeCap?.afterSrc)) || '';
  const previewSrc = afterSrc || activeInteraction?.beforeSrc || activeCap?.src || '';

  const pickPoint = (event: MouseEvent<HTMLDivElement>) => {
    if (!activeCap) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.round(Math.max(0.02, Math.min(0.98, (event.clientX - rect.left) / rect.width)) * 1000) / 1000;
    const ny = Math.round(Math.max(0.02, Math.min(0.98, (event.clientY - rect.top) / rect.height)) * 1000) / 1000;

    studio.edit((draft) => {
      const cap = draft.captures?.find((c) => c.id === activeCap.id);
      if (!cap) return draft;
      cap.interactions = Array.isArray(cap.interactions) ? [...cap.interactions] : [];
      const targetIdx = activeInteraction
        ? cap.interactions.findIndex((i) => i.id === activeInteraction.id)
        : 0;
      if (targetIdx >= 0 && cap.interactions[targetIdx]) {
        cap.interactions[targetIdx] = { ...cap.interactions[targetIdx], point: { nx, ny } };
      } else {
        cap.interactions.push({ id: 'click_1', kind: 'click', label: '点击目标', point: { nx, ny } });
      }
      return draft;
    });
  };

  return (
    <section>
      <div className="property-heading">
        <h3>V9/V10 网页实景素材</h3>
        <span>{captures.length} 组</span>
      </div>

      {hasCaptureSteps ? (
        <button
          className="secondary full"
          style={{ marginBottom: 10 }}
          disabled={Boolean(busy)}
          onClick={() => studio.action('promote_steps', {})}
        >
          <Icon name="spark" size={14} />升级录屏步骤为 V9 素材
        </button>
      ) : null}

      {!captures.length ? (
        <p className="muted">通过 MCP web_capture 或点击上方按钮升级录屏步骤，即可可视化拾取点击落点。</p>
      ) : (
        <div className="capture-card">
          <div className="capture-tabs">
            {captures.map((cap) => (
              <button
                key={cap.id}
                className={cap.id === activeCap?.id ? 'selected' : ''}
                onClick={() => { setSelectedId(cap.id); setShowAfter(false); }}
              >
                {cap.label || cap.title || cap.id}
              </button>
            ))}
          </div>

          {activeCap ? (
            <>
              <div
                className="capture-stage-picker"
                title="点击画面可重定向鼠标交互落点 (nx, ny)"
                onClick={pickPoint}
              >
                <AssetImage
                  projectId={project.projectId}
                  src={previewSrc}
                  alt={activeCap.label || activeCap.id}
                />
                {Object.entries(activeCap.regions || {}).map(([key, box]) => (
                  <div
                    key={key}
                    className="capture-region-box"
                    style={{
                      left: `${(box.x || 0) * 100}%`,
                      top: `${(box.y || 0) * 100}%`,
                      width: `${(box.w || 0) * 100}%`,
                      height: `${(box.h || 0) * 100}%`,
                    }}
                    title={key}
                  />
                ))}
                {interactions.map((it) =>
                  it.point ? (
                    <span
                      key={it.id}
                      className={`capture-pin${it.id === activeInteraction?.id ? ' active' : ''}`}
                      style={{ left: `${it.point.nx * 100}%`, top: `${it.point.ny * 100}%` }}
                      title={`${it.label || it.id} (${Math.round(it.point.nx * 100)}%, ${Math.round(it.point.ny * 100)}%)`}
                    />
                  ) : null,
                )}
              </div>

              <div className="capture-meta-bar">
                <span>
                  {activeCap.width || 1440}×{activeCap.height || 810} · {Object.keys(activeCap.crops || {}).length} 裁切 · {interactions.length} 交互
                </span>
                {(activeInteraction?.afterSrc || activeCap.afterSrc) ? (
                  <button
                    className="text-button"
                    onClick={() => setShowAfter((prev) => !prev)}
                  >
                    {showAfter ? '看操作前' : '看操作后'}
                  </button>
                ) : null}
              </div>

              {interactions.length > 0 ? (
                <div className="capture-tabs" style={{ marginTop: 6 }}>
                  {interactions.map((it) => (
                    <button
                      key={it.id}
                      className={it.id === activeInteraction?.id ? 'selected' : ''}
                      onClick={() => setSelectedInteractionId(it.id)}
                    >
                      {it.label || it.id} ({Math.round((it.point?.nx ?? 0.5) * 100)}%, {Math.round((it.point?.ny ?? 0.5) * 100)}%)
                    </button>
                  ))}
                </div>
              ) : (
                <p className="muted" style={{ marginTop: 6, fontSize: 10 }}>
                  直接点击预览图任意位置可创建鼠标点击坐标点。
                </p>
              )}
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
