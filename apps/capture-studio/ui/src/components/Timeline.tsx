import React, { useState } from 'react';
import type { EditRecipe, ZoomEntry } from '../types';

interface TimelineProps {
  durationMs: number;
  currentTimeMs: number;
  recipe: EditRecipe;
  selectedZoomId: string | null;
  hasAudioOrCaptions: boolean;
  onSeek: (timeMs: number) => void;
  onSelectZoom: (id: string) => void;
  onAddZoomAt: (timeMs: number) => void;
  onUpdateZoom: (zoom: ZoomEntry) => void;
}

export const Timeline: React.FC<TimelineProps> = ({
  durationMs,
  currentTimeMs,
  recipe,
  selectedZoomId,
  hasAudioOrCaptions,
  onSeek,
  onSelectZoom,
  onAddZoomAt,
  onUpdateZoom,
}) => {
  const [showAudioStrip, setShowAudioStrip] = useState(false);
  const safeDuration = Math.max(400, durationMs);
  const playheadPct = Math.max(0, Math.min(100, (currentTimeMs / safeDuration) * 100));

  const timeFromLaneEvent = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(u * safeDuration);
  };

  return (
    <section className={`timeline ${hasAudioOrCaptions && showAudioStrip ? 'has-extra' : ''}`} aria-label="时间轴">
      <div className="track-row">
        <div className="track-label">画面轨</div>
        <div
          className="track-lane"
          onClick={(e) => onSeek(timeFromLaneEvent(e))}
        >
          <div className="clip-bar">
            {recipe.speedRamps.map((sr) => (
              <div
                key={sr.id}
                className="speed-band"
                style={{
                  left: `${(sr.startMs / safeDuration) * 100}%`,
                  width: `${Math.max(1, ((sr.endMs - sr.startMs) / safeDuration) * 100)}%`,
                }}
                title={`${sr.rate}x`}
              />
            ))}
            {recipe.cuts.map((cut) => (
              <div
                key={cut.id}
                className="cut-band"
                style={{
                  left: `${(cut.startMs / safeDuration) * 100}%`,
                  width: `${Math.max(0.8, ((cut.endMs - cut.startMs) / safeDuration) * 100)}%`,
                }}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="track-row">
        <div className="track-label">镜头轨</div>
        <div
          className="track-lane"
          title="点击空白处添加缩放点"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('.zoom-capsule')) return;
            onAddZoomAt(timeFromLaneEvent(e));
          }}
        >
          {recipe.zooms.map((z) => {
            const left = (z.startMs / safeDuration) * 100;
            const width = Math.max(4, ((z.endMs - z.startMs) / safeDuration) * 100);
            return (
              <button
                key={z.id}
                type="button"
                className={`zoom-capsule tabular ${selectedZoomId === z.id ? 'is-selected' : ''}`}
                style={{ left: `${left}%`, width: `${width}%` }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectZoom(z.id);
                  onSeek(Math.round((z.startMs + z.endMs) / 2));
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onUpdateZoom({
                    ...z,
                    endMs: Math.min(safeDuration, z.endMs + 400),
                  });
                }}
              >
                {z.scale.toFixed(2)}×
              </button>
            );
          })}
        </div>
      </div>

      {hasAudioOrCaptions && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            className="btn-ghost"
            style={{ padding: '2px 8px', fontSize: 12 }}
            onClick={() => setShowAudioStrip((v) => !v)}
          >
            {showAudioStrip ? '收起声音/文字条' : '展开声音/文字条'}
          </button>
          {showAudioStrip && (
            <div
              className="track-lane"
              style={{ height: 24, display: 'flex', alignItems: 'center', padding: '0 8px', fontSize: 12, color: 'var(--text-secondary)' }}
              onClick={(e) => onSeek(timeFromLaneEvent(e))}
            >
              <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                {recipe.captions.cues.length > 0
                  ? `字幕词条（${recipe.captions.cues.length}） ${recipe.captions.cues.slice(0, 100).map((c) => c.word).join(' ')}`
                  : '已录制独立音轨（WAV）'}
              </span>
            </div>
          )}
        </div>
      )}

      <div className="playhead-line" style={{ left: `calc(84px + (100% - 100px) * ${playheadPct / 100})` }} />
    </section>
  );
};
