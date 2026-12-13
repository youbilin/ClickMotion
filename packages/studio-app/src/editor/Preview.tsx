import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { studio, useStore, useTransport } from '../state';
import { editorTimeline, formatTime, outputTimeForSource, sourceTimeForOutput } from '../core';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/ui';

type NormRect = { x: number; y: number; w: number; h: number };

export function Preview({ muted = false }: { muted?: boolean }) {
  const project = useStore((state) => state.project)!;
  const selection = useStore((state) => state.selection);
  const { timeMs, playing } = useTransport();
  const iframe = useRef<HTMLIFrameElement>(null);
  const stageFrameRef = useRef<HTMLDivElement>(null);
  const session = useRef<any>(null);
  const sessionRevision = useRef<number>(0);
  const audio = useRef<HTMLAudioElement>(null);

  const [src, setSrc] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [ready, setReady] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [drawBox, setDrawBox] = useState<NormRect | null>(null);
  const [noteDraft, setNoteDraft] = useState<{ rect: NormRect | null; timeMs: number; sceneId: string | null } | null>(null);
  const [noteText, setNoteText] = useState('');

  const timeline = useMemo(() => editorTimeline(project), [project]);
  const durationMs = timeline.totalMs;
  const id = project.projectId;

  const structuralKey = useMemo(() => JSON.stringify([
    id,
    project.canvas.width,
    project.canvas.height,
    project.tracks.visual.map((s) => [s.id, s.type, s.entry || null, s.src || null, s.frame?.before || null, s.frame?.after || null]),
  ]), [id, project.canvas.width, project.canvas.height, project.tracks.visual]);

  const audioKey = useMemo(() => JSON.stringify([
    id,
    project.tracks.audio,
    project.director?.timelineCuts || [],
  ]), [id, project.tracks.audio, project.director?.timelineCuts]);

  useEffect(() => {
    if (!project.tracks.visual.length) {
      session.current = null;
      sessionRevision.current = 0;
      setSrc('');
      setReady(false);
      return;
    }
    let alive = true;
    let current: any = null;
    session.current = null;
    sessionRevision.current = 0;
    setSrc('');
    setReady(false);
    setPreviewError('');
    api.request(`/v1/projects/${id}/stage-session`, { method: 'POST', body: JSON.stringify({ width: 1280 }) }).then((result) => {
      current = result;
      if (!alive) {
        api.request(`/v1/stage-sessions/${result.id}`, { method: 'DELETE' }).catch(() => {});
        return;
      }
      session.current = result;
      sessionRevision.current = result.revision || project.revision;
      setSrc(result.stageUrl);
    }).catch((error) => { if (alive) setPreviewError(error.message); });
    return () => {
      alive = false;
      if (current) api.request(`/v1/stage-sessions/${current.id}`, { method: 'DELETE' }).catch(() => {});
    };
  }, [structuralKey, id, project.tracks.visual.length]);

  useEffect(() => {
    if (!ready || !session.current || sessionRevision.current === project.revision) return;
    let alive = true;
    api.syncStageSession(session.current.id).then((res) => {
      if (!alive || !session.current) return;
      sessionRevision.current = res.revision;
      iframe.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.patch', timeMs: studio.transport.timeMs }, session.current.origin);
    }).catch(() => {});
    return () => { alive = false; };
  }, [project.revision, ready, structuralKey]);

  useEffect(() => {
    if (!project.tracks.visual.length) { setAudioUrl(''); return; }
    let alive = true;
    let objectUrl = '';
    const controller = new AbortController();
    setAudioUrl('');
    api.blob(`/v1/projects/${id}/audio-preview`, controller.signal).then((blob) => {
      if (alive) {
        objectUrl = URL.createObjectURL(blob);
        setAudioUrl(objectUrl);
      }
    }).catch(() => { if (alive) setAudioUrl(''); });
    return () => {
      alive = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [audioKey, id, project.tracks.visual.length]);

  useEffect(() => {
    const message = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow || event.origin !== session.current?.origin) return;
      if (event.data?.type === 'clickvideo.stage.ready') {
        setPreviewError('');
        setReady(true);
        iframe.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.seek', timeMs: studio.transport.timeMs }, event.origin);
        if (session.current && sessionRevision.current !== project.revision) {
          api.syncStageSession(session.current.id).then((res) => {
            sessionRevision.current = res.revision;
            iframe.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.patch', timeMs: studio.transport.timeMs }, session.current.origin);
          }).catch(() => {});
        }
      }
      if (event.data?.type === 'clickvideo.stage.patched') {
        setPreviewError('');
      }
      if (event.data?.type === 'clickvideo.stage.error') setPreviewError(event.data.message);
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [project.revision]);

  useEffect(() => { if (ready) iframe.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.seek', timeMs }, session.current?.origin); }, [timeMs, ready]);
  useEffect(() => { if (!playing && audio.current && Math.abs(audio.current.currentTime * 1000 - timeMs) > 30) audio.current.currentTime = timeMs / 1000; }, [timeMs, playing]);
  useEffect(() => {
    const sound = audio.current;
    if (!playing || !ready) { sound?.pause(); return; }
    if (sound && audioUrl) { sound.currentTime = studio.transport.timeMs / 1000; sound.play().catch(() => {}); }
    let frame = 0, start = performance.now(), initial = studio.transport.timeMs;
    const tick = (now: number) => {
      const elapsed = sound && audioUrl && !sound.paused && !muted ? sound.currentTime * 1000 : initial + now - start;
      if (elapsed >= durationMs) { studio.play(false); studio.seek(durationMs); return; }
      studio.seek(elapsed);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); sound?.pause(); };
  }, [playing, ready, durationMs, audioUrl, muted]);

  const previous = () => {
    const starts = timeline.scenes.map((scene: any) => outputTimeForSource(scene.startMs, timeline.cuts));
    studio.seek(starts.filter((start: number) => start < timeMs - 2).at(-1) || 0);
  };

  const sourceMs = sourceTimeForOutput(timeMs, timeline.cuts);
  const activeSceneMeta = timeline.scenes.find((s: any) => sourceMs >= s.startMs && sourceMs < s.endMs) || timeline.scenes[0];
  const activeVisualScene = project.tracks.visual.find((s) => s.id === activeSceneMeta?.id);
  const selectedCaptureScene = selection?.track === 'visual'
    ? project.tracks.visual.find((s) => s.id === selection.id && s.type === 'capture-step')
    : (activeVisualScene?.type === 'capture-step' ? activeVisualScene : undefined);
  const openSceneNotes = (project.reviewNotes || []).filter((n) => n.status !== 'resolved' && (!n.sceneId || n.sceneId === activeVisualScene?.id));

  const toNorm = (clientX: number, clientY: number) => {
    const rect = stageFrameRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return { nx: 0.5, ny: 0.5 };
    return {
      nx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const startRegionDrag = (event: React.PointerEvent, index: number, mode: 'move' | 'resize') => {
    if (!selectedCaptureScene) return;
    const region = selectedCaptureScene.regions?.[index];
    if (!region) return;
    event.preventDefault();
    event.stopPropagation();
    const startPt = toNorm(event.clientX, event.clientY);
    const orig = { x: region.x, y: region.y, w: region.w, h: region.h };
    let latest = orig;
    const move = (ev: PointerEvent) => {
      const cur = toNorm(ev.clientX, ev.clientY);
      const dx = cur.nx - startPt.nx;
      const dy = cur.ny - startPt.ny;
      if (mode === 'move') {
        latest = {
          ...orig,
          x: Math.round(Math.max(0, Math.min(1 - orig.w, orig.x + dx)) * 1000) / 1000,
          y: Math.round(Math.max(0, Math.min(1 - orig.h, orig.y + dy)) * 1000) / 1000,
        };
      } else {
        latest = {
          ...orig,
          w: Math.round(Math.max(0.02, Math.min(1 - orig.x, orig.w + dx)) * 1000) / 1000,
          h: Math.round(Math.max(0.02, Math.min(1 - orig.y, orig.h + dy)) * 1000) / 1000,
        };
      }
      const boxEl = stageFrameRef.current?.querySelector(`[data-region-idx="${index}"]`) as HTMLElement | null;
      if (boxEl) {
        boxEl.style.left = `${latest.x * 100}%`;
        boxEl.style.top = `${latest.y * 100}%`;
        boxEl.style.width = `${latest.w * 100}%`;
        boxEl.style.height = `${latest.h * 100}%`;
      }
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      if (latest.x === orig.x && latest.y === orig.y && latest.w === orig.w && latest.h === orig.h) return;
      studio.edit((draft) => {
        const target = draft.tracks.visual.find((s) => s.id === selectedCaptureScene.id);
        if (target?.regions?.[index]) Object.assign(target.regions[index], latest);
        return draft;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
  };

  const handleOverlayPointerDown = (event: React.PointerEvent) => {
    if (muted || !ready || event.button !== 0) return;
    const allowDrawRedact = Boolean(!annotateMode && selectedCaptureScene && event.shiftKey);
    if (!annotateMode && !allowDrawRedact) return;
    event.preventDefault();
    const startPt = toNorm(event.clientX, event.clientY);
    let latestBox: NormRect = { x: startPt.nx, y: startPt.ny, w: 0, h: 0 };
    setDrawBox(latestBox);

    const move = (ev: PointerEvent) => {
      const cur = toNorm(ev.clientX, ev.clientY);
      latestBox = {
        x: Math.round(Math.min(startPt.nx, cur.nx) * 1000) / 1000,
        y: Math.round(Math.min(startPt.ny, cur.ny) * 1000) / 1000,
        w: Math.round(Math.abs(cur.nx - startPt.nx) * 1000) / 1000,
        h: Math.round(Math.abs(cur.ny - startPt.ny) * 1000) / 1000,
      };
      setDrawBox(latestBox);
    };

    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      setDrawBox(null);
      if (allowDrawRedact && selectedCaptureScene) {
        if (latestBox.w < 0.02 || latestBox.h < 0.02) return;
        studio.edit((draft) => {
          const target = draft.tracks.visual.find((s) => s.id === selectedCaptureScene.id);
          if (!target) return draft;
          target.regions = [...(target.regions || []), { id: `reg_${Date.now()}`, ...latestBox, mode: 'blur', source: 'manual' }];
          return draft;
        });
        return;
      }
      if (annotateMode) {
        const rect = latestBox.w >= 0.02 && latestBox.h >= 0.02
          ? latestBox
          : { x: Math.max(0, Math.min(0.92, startPt.nx - 0.04)), y: Math.max(0, Math.min(0.92, startPt.ny - 0.04)), w: 0.08, h: 0.08 };
        setNoteDraft({ rect, timeMs: Math.round(timeMs), sceneId: activeVisualScene?.id || null });
        setNoteText('');
      }
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
  };

  const saveCanvasNote = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!noteDraft || !noteText.trim()) return;
    await studio.action('add_review_note', {
      sceneId: noteDraft.sceneId,
      timeMs: noteDraft.timeMs,
      rect: noteDraft.rect,
      text: noteText.trim(),
    });
    setNoteDraft(null);
    setNoteText('');
    studio.set({ tab: 'review', notice: '画布批注已保存' });
  };

  return <section className="preview-pane" aria-label="视频预览">
    <div className="stage-meta">
      <span><i className="preview-dot"/>实时预览</span>
      {!muted ? <div className="stage-overlay-tools">
        <button type="button" className={showSafeZone ? 'active' : ''} title="切换 0.82H 字幕安全参考线" onClick={() => setShowSafeZone((v) => !v)}>安全线 0.82H</button>
        <button type="button" className={annotateMode ? 'active' : ''} title="点击或框选画面添加时间点批注" onClick={() => { setAnnotateMode((v) => !v); setNoteDraft(null); }}>批注模式</button>
      </div> : null}
      <small>{project.canvas.width} × {project.canvas.height} / {project.canvas.fps} fps</small>
    </div>
    <div className="stage-area">
      <div ref={stageFrameRef} className="stage-frame" style={{ aspectRatio: `${project.canvas.width}/${project.canvas.height}` }}>
        {src ? <iframe ref={iframe} title="统一视频舞台" src={src} className="stage-iframe" allow="autoplay"/> : <div className="stage-empty"><Icon name="film" size={42}/><h3>先添加一个场景</h3><p>录制操作或拖入视觉场景，开始编排你的作品。</p><button className="secondary" onClick={() => studio.set({ tab: 'scenes' })}>打开场景库</button></div>}
        {src && ready && !muted && (showSafeZone || annotateMode || selectedCaptureScene || openSceneNotes.length > 0) ? (
          <div
            className={`stage-canvas-overlay${annotateMode ? ' annotating' : ''}`}
            onPointerDown={handleOverlayPointerDown}
            title={annotateMode ? '点击或拖框添加画布批注' : selectedCaptureScene ? '拖框移动/调整遮挡，按住 Shift 拖框新增遮挡' : undefined}
          >
            {showSafeZone ? <div className="safe-zone-guide"><span>0.82H 字幕安全边界</span></div> : null}
            {!annotateMode && selectedCaptureScene ? (selectedCaptureScene.regions || []).map((region: any, idx: number) => (
              <div
                key={region.id || idx}
                data-region-idx={idx}
                className="canvas-redact-box"
                style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.w * 100}%`, height: `${region.h * 100}%` }}
                onPointerDown={(ev) => startRegionDrag(ev, idx, 'move')}
              >
                <span className="canvas-box-tag">遮挡 {idx + 1}</span>
                <span className="canvas-resize-handle" onPointerDown={(ev) => startRegionDrag(ev, idx, 'resize')}/>
              </div>
            )) : null}
            {openSceneNotes.map((note, idx) => note.rect ? (
              <button
                key={note.id}
                type="button"
                className="canvas-review-pin"
                style={{ left: `${note.rect.x * 100}%`, top: `${note.rect.y * 100}%`, width: `${note.rect.w * 100}%`, height: `${note.rect.h * 100}%` }}
                title={`${formatTime(note.timeMs, true)} · ${note.text}`}
                onPointerDown={(ev) => ev.stopPropagation()}
                onClick={() => { studio.seek(note.timeMs); studio.set({ tab: 'review' }); }}
              >
                <span>#{idx + 1}</span>
              </button>
            ) : null)}
            {drawBox ? <div className="canvas-draw-box" style={{ left: `${drawBox.x * 100}%`, top: `${drawBox.y * 100}%`, width: `${drawBox.w * 100}%`, height: `${drawBox.h * 100}%` }}/> : null}
          </div>
        ) : null}
        {noteDraft ? <form className="canvas-note-popover" onSubmit={saveCanvasNote}>
          <strong>在 {formatTime(noteDraft.timeMs, true)} 添加批注</strong>
          <textarea autoFocus rows={2} value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="写下修改建议（例如：放大左侧按钮，或放慢停顿）"/>
          <div className="parallel-actions">
            <button type="button" className="secondary" onClick={() => setNoteDraft(null)}>取消</button>
            <button type="submit" className="primary" disabled={!noteText.trim()}>保存批注</button>
          </div>
        </form> : null}
        {src && !ready && !previewError ? <div className="stage-loading"><span className="spinner"/>正在准备预览</div> : null}
        {previewError ? <div className="stage-loading error-text">{previewError}</div> : null}
      </div>
    </div>
    <div className="preview-transport">
      <span className="aspect-tag">{project.canvas.aspectRatio === 'auto' ? '原始画幅' : project.canvas.aspectRatio}</span>
      <div className="play-controls">
        <IconButton icon="arrow" label="上一镜" onClick={previous}/>
        <button className="play-button" aria-label={playing ? '暂停预览' : '播放预览'} onClick={() => studio.play()} disabled={!ready}><Icon name={playing ? 'pause' : 'play'} size={19}/></button>
        <IconButton icon="refresh" label="从头播放" onClick={() => studio.seek(0)}/>
      </div>
      <span className="timecode">{formatTime(timeMs, true)} <small>/ {formatTime(durationMs)}</small></span>
      <IconButton icon="volume" label="静音 / 开启预听" disabled={muted} onClick={() => { if (audio.current) audio.current.muted = !audio.current.muted; }}/>
    </div>
    <audio ref={audio} src={audioUrl || undefined} preload="auto" muted={muted}/>
  </section>;
}
