import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { EditRecipe, OpenedPackage, ZoomEntry } from '../types';
import { reclusterZooms, saveEditRecipe } from '../bridge';
import { nextOutputStepMs, framePoint } from '../renderer/motion.js';
import { recalculateSmartZoomsWithProtection } from '../renderer/smart-zoom.js';
import { renderCvcapFrameToCanvas } from '../renderer/canvasCompositor';
import { WebGpuPreview } from '../renderer/webGpuPreview';
import { CameraPreview } from '../renderer/cameraPreview';
import { Inspector } from './Inspector';
import type { EditChange } from './useSpeech';
import { Timeline } from './Timeline';
import { ExportModal } from './ExportModal';

interface WorkbenchProps {
  pkg: OpenedPackage;
  shotBadge?: string | null;
  onApproveShotlist?: () => Promise<void>;
  onBack: () => void;
}

export const Workbench: React.FC<WorkbenchProps> = ({
  pkg,
  shotBadge,
  onApproveShotlist,
  onBack,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRectRef = useRef({ x: 0, y: 0, w: 1, h: 1, fx: 0.5, fy: 0.5, scale: 1 });
  const [recipe, setRecipe] = useState<EditRecipe | null>(null);
  const latest = useRef<EditRecipe | null>(null);
  const saves = useRef(Promise.resolve());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [undoStack, setUndoStack] = useState<EditRecipe[]>([]);
  const [redoStack, setRedoStack] = useState<EditRecipe[]>([]);
  const [playing, setPlaying] = useState(false);
  const [timeMs, setTimeMs] = useState(0);
  const [selectedZoomId, setSelectedZoomId] = useState<string | null>(null);
  const [selectedRedactionId, setSelectedRedactionId] = useState<string | null>(null);
  const [redactionMode, setRedactionMode] = useState(false);
  const [pickingFocus, setPickingFocus] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const dragBoxRef = useRef<{ startX: number; startY: number } | null>(null);

  const durationMs = Math.max(400, pkg.reader.durationMs);
  const mediaPaths = pkg.reader.getMediaPaths();

  useEffect(() => {
    let active = true;
    latest.current = null;
    setRecipe(null);
    setUndoStack([]);
    setRedoStack([]);
    setSaveError('');
    pkg.reader.getEditRecipe().then((loaded) => {
      if (!active) return;
      latest.current = loaded;
      setRecipe(loaded);
      setSelectedZoomId(loaded.zooms[0]?.id || null);
    });
    return () => {
      active = false;
    };
  }, [pkg]);

  const applyRecipe = useCallback(
    (next: EditRecipe) => {
      latest.current = next;
      setRecipe(next);
      setSaving(true);
      const pending = saves.current.then(() => saveEditRecipe(pkg, next)).then(
        () => { if (saves.current === pending) setSaveError(''); },
        (error) => { if (saves.current === pending) setSaveError(String(error)); },
      ).finally(() => { if (saves.current === pending) setSaving(false); });
      saves.current = pending;
    },
    [pkg],
  );

  const commitRecipe = useCallback((change: EditChange) => {
    const current = latest.current;
    if (!current) return;
    const next = typeof change === 'function' ? change(current) : change;
    if (next === current) return;
    setUndoStack((st) => [...st.slice(-24), current]);
    setRedoStack([]);
    applyRecipe(next);
  }, [applyRecipe]);

  const handleUndo = () => {
    if (!undoStack.length || !recipe) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((st) => st.slice(0, -1));
    setRedoStack((st) => [...st, recipe]);
    applyRecipe(prev);
  };

  const handleRedo = () => {
    if (!redoStack.length || !recipe) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((st) => st.slice(0, -1));
    setUndoStack((st) => [...st, recipe]);
    applyRecipe(next);
  };

  const preview = useRef<{ busy: boolean; next?: () => Promise<unknown> }>({ busy: false });
  const webGpu = useRef<WebGpuPreview | null>(null);
  const camera = useRef<CameraPreview | null>(null);
  const [cameraWarning, setCameraWarning] = useState('');
  useEffect(() => {
    const session = new WebGpuPreview(pkg.reader);
    const face = new CameraPreview(pkg.reader.getMediaPaths().camera, setCameraWarning);
    setCameraWarning('');
    camera.current = face;
    webGpu.current = session;
    return () => {
      preview.current.next = undefined;
      face.close();
      camera.current = null;
      session.close();
      webGpu.current = null;
      if (pkg.baseUrl) {
        window.__TAURI__?.core.invoke('capture_close_preview', { packageDir: pkg.packageDir }).catch(console.warn);
      }
    };
  }, [pkg]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !recipe) return;
    const queue = preview.current;
    // Keep one in-flight and one pending frame. Cancelling every in-flight
    // result on a slow machine would leave the canvas empty during playback.
    queue.next = () => renderCvcapFrameToCanvas(canvas, pkg.reader, recipe, timeMs, {
      webGpu: webGpu.current,
      camera: camera.current,
      selectedRedactionId,
      packageDir: pkg.baseUrl ? pkg.packageDir : undefined,
      drawFrameRectOut: frameRectRef.current,
    });
    if (queue.busy) return;
    queue.busy = true;
    void (async () => {
      try {
        while (queue.next) {
          const draw = queue.next;
          queue.next = undefined;
          await draw().catch(console.warn);
        }
      } finally {
        queue.busy = false;
      }
    })();
  }, [pkg, recipe, timeMs, selectedRedactionId]);

  useEffect(() => {
    if (!playing || !recipe) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      setTimeMs((cur) => {
        const next = nextOutputStepMs(recipe, cur, dt);
        if (next >= durationMs) {
          setPlaying(false);
          return 0;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, recipe, durationMs]);

  const toNormalizedFrameCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { nx: 0.5, ny: 0.5 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const cx = (clientX - rect.left) * scaleX;
    const cy = (clientY - rect.top) * scaleY;
    return framePoint(frameRectRef.current, cx, cy);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!recipe) return;
    const pt = toNormalizedFrameCoords(e.clientX, e.clientY);

    if (pickingFocus) {
      const targetZoom = recipe.zooms.find((z) => z.id === selectedZoomId) || recipe.zooms[0];
      if (targetZoom) {
        commitRecipe({
          ...recipe,
          zooms: recipe.zooms.map((z) =>
            z.id === targetZoom.id ? { ...z, fx: pt.nx, fy: pt.ny, focusPoints: undefined, source: 'manual' } : z,
          ),
        });
      }
      setPickingFocus(false);
      return;
    }

    if (redactionMode) {
      dragBoxRef.current = { startX: pt.nx, startY: pt.ny };
      return;
    }

    // Select an existing redaction box if clicked
    const hit = [...recipe.redactions].reverse().find(
      (r) => pt.nx >= r.x && pt.nx <= r.x + r.w && pt.ny >= r.y && pt.ny <= r.y + r.h,
    );
    setSelectedRedactionId(hit ? hit.id : null);
  };

  const handleCanvasMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!recipe || !dragBoxRef.current) return;
    const start = dragBoxRef.current;
    dragBoxRef.current = null;
    const end = toNormalizedFrameCoords(e.clientX, e.clientY);
    const x = Math.min(start.startX, end.nx);
    const y = Math.min(start.startY, end.ny);
    const w = Math.abs(end.nx - start.startX);
    const h = Math.abs(end.ny - start.startY);
    if (w < 0.02 || h < 0.02) return;
    const newId = `red_${Date.now()}`;
    commitRecipe({
      ...recipe,
      redactions: [
        ...recipe.redactions,
        { id: newId, x, y, w, h, mode: 'blur', startMs: 0, endMs: durationMs },
      ],
    });
    setSelectedRedactionId(newId);
    setRedactionMode(false);
  };

  const formatTime = (ms: number) => {
    const s = ms / 1000;
    const min = Math.floor(s / 60);
    const sec = (s % 60).toFixed(1).padStart(4, '0');
    return `${String(min).padStart(2, '0')}:${sec}`;
  };

  if (!recipe) {
    return (
      <div className="workbench-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: 'var(--text-secondary)' }}>正在加载无损采集包...</div>
      </div>
    );
  }

  return (
    <div className="workbench-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button type="button" className="btn-ghost" onClick={onBack}>
            ←
          </button>
          <span className="project-name">
            {pkg.reader.manifest.source.windowTitle || pkg.packageId}.cvcap
          </span>
          {shotBadge && <span className="shotlist-badge">{shotBadge}</span>}
        </div>
        <div className="topbar-right">
          {saveError && <button type="button" className="btn-ghost save-error" title={saveError}
            onClick={() => applyRecipe(recipe)}>保存失败，重试</button>}
          <button type="button" className="btn-ghost" disabled={!undoStack.length} onClick={handleUndo}>
            撤销
          </button>
          <button type="button" className="btn-ghost" disabled={!redoStack.length} onClick={handleRedo}>
            重做
          </button>
          <button type="button" className="btn-primary" disabled={saving || !!saveError} onClick={() => setShowExport(true)}>
            导出
          </button>
        </div>
      </header>

      <div className="workbench-main">
        <main className="stage-pane">
          <div className="canvas-wrap">
            <canvas
              ref={canvasRef}
              className={`stage-canvas ${redactionMode || pickingFocus ? 'is-crosshair' : ''}`}
              onMouseDown={handleCanvasMouseDown}
              onMouseUp={handleCanvasMouseUp}
            />
          </div>
          <div className="transport-bar">
            <button
              type="button"
              className="play-btn"
              aria-label={playing ? '暂停' : '播放'}
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? '❚❚' : '▶'}
            </button>
            <span className="timecode tabular">
              {formatTime(timeMs)} / {formatTime(durationMs)}
            </span>
            <span className="aspect-pill">{recipe.aspectRatio}</span>
            {(pkg.cameraFailed || cameraWarning) && <span role="status" className="speech-status is-error">
              {pkg.cameraFailed ? '摄像头录制失败，已保留录屏' : cameraWarning}
            </span>}
          </div>
        </main>

        <Inspector
          pkg={pkg}
          recipe={recipe}
          selectedZoomId={selectedZoomId}
          selectedRedactionId={selectedRedactionId}
          redactionMode={redactionMode}
          pickingFocus={pickingFocus}
          hasMicAudio={Boolean(mediaPaths.micAudio)}
          hasSystemAudio={Boolean(mediaPaths.systemAudio)}
          onChangeRecipe={commitRecipe}
          onReclusterZooms={async () => {
            const events = await pkg.reader.getEvents();
            if (Array.isArray(events) && events.length > 0) {
              let nextSelected: string | null = null;
              commitRecipe((current) => {
                const zooms = recalculateSmartZoomsWithProtection(
                  events,
                  durationMs,
                  current.zooms,
                  { suppressedRanges: current.suppressedZoomRanges ?? [] },
                ) as ZoomEntry[];
                nextSelected = zooms[0]?.id || null;
                return { ...current, zooms };
              });
              setSelectedZoomId(nextSelected);
              return;
            }
            const zooms = await reclusterZooms(pkg);
            commitRecipe(current => ({ ...current, zooms }));
            setSelectedZoomId(zooms[0]?.id || null);
          }}
          onTogglePickingFocus={() => {
            setPickingFocus((v) => !v);
            setRedactionMode(false);
          }}
          onToggleRedactionMode={() => {
            setRedactionMode((v) => !v);
            setPickingFocus(false);
          }}
          onDeleteSelectedZoom={() => {
            if (!selectedZoomId) return;
            const deleted = recipe.zooms.find((z) => z.id === selectedZoomId);
            const nextSuppressed =
              deleted && deleted.source === 'auto'
                ? [
                    ...(recipe.suppressedZoomRanges ?? []),
                    { startMs: deleted.startMs, endMs: deleted.endMs },
                  ]
                : recipe.suppressedZoomRanges;
            const nextZooms = recipe.zooms.filter((z) => z.id !== selectedZoomId);
            commitRecipe({
              ...recipe,
              zooms: nextZooms,
              ...(nextSuppressed ? { suppressedZoomRanges: nextSuppressed } : {}),
            });
            setSelectedZoomId(nextZooms[0]?.id || null);
          }}
          onDeleteSelectedRedaction={() => {
            if (!selectedRedactionId) return;
            commitRecipe({
              ...recipe,
              redactions: recipe.redactions.filter((r) => r.id !== selectedRedactionId),
            });
            setSelectedRedactionId(null);
          }}
        />
      </div>

      <Timeline
        durationMs={durationMs}
        currentTimeMs={timeMs}
        recipe={recipe}
        selectedZoomId={selectedZoomId}
        hasAudioOrCaptions={
          Boolean(mediaPaths.micAudio || mediaPaths.systemAudio || recipe.captions.cues.length > 0)
        }
        onSeek={(ms) => {
          setPlaying(false);
          setTimeMs(ms);
        }}
        onSelectZoom={(id) => setSelectedZoomId(id)}
        onAddZoomAt={(ms) => {
          const z: ZoomEntry = {
            id: `z_${Date.now()}`,
            startMs: Math.max(0, ms - 400),
            endMs: Math.min(durationMs, ms + 1400),
            fx: 0.5,
            fy: 0.5,
            scale: 1.65,
            source: 'manual',
          };
          commitRecipe({ ...recipe, zooms: [...recipe.zooms, z].sort((a, b) => a.startMs - b.startMs) });
          setSelectedZoomId(z.id);
        }}
        onUpdateZoom={(updated) => {
          commitRecipe({
            ...recipe,
            zooms: recipe.zooms.map((z) => (z.id === updated.id ? updated : z)),
          });
        }}
      />

      {showExport && (
        <ExportModal
          packageDir={pkg.packageDir}
          hasCamera={Boolean(pkg.reader.manifest.tracks.camera)}
          isShotlistMode={Boolean(shotBadge)}
          onApproveShotlist={onApproveShotlist}
          onClose={() => setShowExport(false)}
        />
      )}
    </div>
  );
};
